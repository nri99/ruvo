#!/usr/bin/env node
// Claude Code-style thin terminal interface for Ruvo's Coder role (`asc` / `ruvo-coder`).
// Talks to Ruvo's unified server backend via WebSocket (sessions, instructions, permission modes,
// checkpoints/rewind, hooks, compaction, custom commands, Best-of-N) and supports both interactive REPL
// and -p / --json / --stream-json one-shot runs.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';
import { approvalDecision } from './ask-approvals.mjs';
import { configuredPort } from '../server/startupcheck.js';
import { DEFAULT_CLOUD_REF, estimateCloudSavings } from '../server/cost.js';
import { listInstructionFiles, projectNotes } from '../server/projectnotes.js';
import {
  BUILTIN_COMMAND_DOCS,
  PERMISSION_MODES,
  createCheckpoint,
  draftRuvoMd,
  expandAtFiles,
  expandCustomCommand,
  findLatestWorkspaceSession,
  initRuvoMd,
  listCheckpoints,
  listWorkspaceFiles,
  loadCustomCommands,
  loadHooks,
  nextPermissionMode,
  normalizePermissionMode,
  normalizeWorkspaceKey,
  recordAgentCreatedFile,
  resolveCopyCheckpointRoot,
  rewindCheckpoint,
  runHooks,
} from '../server/coderworkspace.js';
import {
  appendHistory,
  completeSlashWithDescriptions,
  createBusySpinner,
  createMultiLineBuffer,
  createPlanPanel,
  createUsageTracker,
  defaultHistoryFile,
  displayWidth,
  extractInlineDiff,
  formatBestOfResult,
  formatBoxTop,
  formatBusyStatus,
  formatCheckpointList,
  formatCommandCompletions,
  formatCompactTokens,
  formatConnectionError,
  formatContextMeter,
  formatDiffBlock,
  formatHintLine,
  formatHookResult,
  formatInputBox,
  formatJsonEvent,
  formatModelPicker,
  formatPickerMenu,
  formatPlanPanel,
  formatSessionList,
  formatStatusLine,
  formatToolDetail,
  formatTurnSummary,
  formatUsage,
  listCoderSessions,
  loadHistory,
  makeStyle,
  middleTruncatePath,
  padDisplayRight,
  pickModelChoice,
  recordUsageEvent,
  shouldUseColor,
  sliceDisplayCols,
  sortModelsForPicker,
  SPINNER_VERBS,
  stripAnsi,
  stripToolStatusBlocks,
  wrapAnsiLines,
  approvalPreviewLines,
} from './coder-cli-ui.mjs';
import {
  createEditorState,
  createInputDecoder,
  createScreenRenderer,
  createTuiController,
  createTuiState,
  reduceEditor,
  renderTuiFrame,
} from './coder-cli-tui.mjs';

export {
  BUILTIN_COMMAND_DOCS,
  DEFAULT_CLOUD_REF,
  PERMISSION_MODES,
  SPINNER_VERBS,
  appendHistory,
  completeSlashWithDescriptions,
  createBusySpinner,
  createCheckpoint,
  createEditorState,
  createInputDecoder,
  createMultiLineBuffer,
  createPlanPanel,
  createScreenRenderer,
  createTuiController,
  createTuiState,
  createUsageTracker,
  defaultHistoryFile,
  displayWidth,
  draftRuvoMd,
  estimateCloudSavings,
  expandAtFiles,
  expandCustomCommand,
  extractInlineDiff,
  findLatestWorkspaceSession,
  formatBestOfResult,
  formatBoxTop,
  formatBusyStatus,
  formatCheckpointList,
  formatCommandCompletions,
  formatCompactTokens,
  formatConnectionError,
  formatContextMeter,
  formatDiffBlock,
  formatHintLine,
  formatHookResult,
  formatInputBox,
  formatJsonEvent,
  formatModelPicker,
  formatPickerMenu,
  formatPlanPanel,
  formatSessionList,
  formatStatusLine,
  formatToolDetail,
  formatTurnSummary,
  formatUsage,
  initRuvoMd,
  listCheckpoints,
  listCoderSessions,
  listInstructionFiles,
  listWorkspaceFiles,
  loadCustomCommands,
  loadHistory,
  loadHooks,
  nextPermissionMode,
  normalizePermissionMode,
  normalizeWorkspaceKey,
  padDisplayRight,
  pickModelChoice,
  projectNotes,
  recordAgentCreatedFile,
  recordUsageEvent,
  reduceEditor,
  renderTuiFrame,
  resolveCopyCheckpointRoot,
  rewindCheckpoint,
  runHooks,
  shouldUseColor,
  sliceDisplayCols,
  sortModelsForPicker,
  stripAnsi,
  stripToolStatusBlocks,
  wrapAnsiLines,
};

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const TOOL_LABELS = {
  read_file: ['Read', 'path'],
  edit_file: ['Edit', 'path'],
  write_file: ['Write', 'path'],
  list_dir: ['List', 'path'],
  search_files: ['Search', 'query'],
  run_command: ['Bash', 'command'],
  run_python: ['Python', 'code'],
  web_search: ['WebSearch', 'query'],
  fetch_url: ['Fetch', 'url'],
  update_plan: ['Update Todos', 'steps'],
  delegate: ['Delegate', 'task'],
  sandbox_window: ['Sandbox', 'action'],
  remember: ['Remember', 'fact'],
  recall: ['Recall', 'query'],
  ask_user: ['AskUser', 'question'],
};

export function parseCliArgs(argv = []) {
  const out = {
    prompt: '',
    model: '',
    workspace: process.cwd(),
    autoApprove: false,
    permissionMode: 'ask',
    think: 'auto',
    selfCheck: true,
    showThinking: false,
    keep: false,
    resume: '',
    continueSession: false,
    bestOf: 1,
    timeoutMin: 20,
    port: 0,
    json: false,
    streamJson: false,
    plain: false,
    color: shouldUseColor({ argv, env: process.env, isTTY: !!process.stdout.isTTY }),
    help: false,
  };
  let explicitPermissionMode = false;
  const rest = [];
  for (let i = 0; i < argv.length; i++) {
    const a = String(argv[i] || '');
    const next = () => (i + 1 < argv.length ? String(argv[++i]) : '');
    if (a === '-h' || a === '--help') out.help = true;
    else if (a === '-p' || a === '--prompt') out.prompt = next();
    else if (a === '-m' || a === '--model') out.model = next();
    else if (a === '-w' || a === '--workspace' || a === '--cwd') out.workspace = path.resolve(next() || '.');
    else if (a === '--auto' || a === '--yolo') {
      out.autoApprove = true;
      if (!explicitPermissionMode) out.permissionMode = 'auto';
    } else if (a === '--permission-mode') {
      out.permissionMode = normalizePermissionMode(next(), 'ask');
      explicitPermissionMode = true;
      if (out.permissionMode === 'auto') out.autoApprove = true;
    } else if (a === '--think') {
      const v = next().toLowerCase();
      if (['auto', 'on', 'off'].includes(v)) out.think = v;
    } else if (a === '--no-selfcheck') out.selfCheck = false;
    else if (a === '--show-thinking') out.showThinking = true;
    else if (a === '--keep') out.keep = true;
    else if (a === '-c' || a === '--continue') out.continueSession = true;
    else if (a === '--resume') out.resume = next();
    else if (a === '--best-of') out.bestOf = Math.min(3, Math.max(1, Number(next()) || 1));
    else if (a === '--timeout') out.timeoutMin = Math.max(1, Number(next()) || 20);
    else if (a === '--port') out.port = Math.max(1, Math.min(65535, Number(next()) || 0));
    else if (a === '--json') out.json = true;
    else if (a === '--stream-json') out.streamJson = true;
    else if (a === '--plain' || a === '--no-alt-screen') out.plain = true;
    else if (a === '--no-color' || a === '--color') { /* handled by shouldUseColor */ }
    else if (!a.startsWith('-')) rest.push(a);
  }
  if (!out.prompt && rest.length) out.prompt = rest.join(' ');
  return out;
}

export function parseSlashCommand(line = '') {
  const trimmed = String(line || '').trim();
  if (!trimmed.startsWith('/')) return null;
  const sp = trimmed.search(/\s/);
  const cmd = (sp < 0 ? trimmed.slice(1) : trimmed.slice(1, sp)).toLowerCase();
  const arg = sp < 0 ? '' : trimmed.slice(sp + 1).trim();
  return { cmd, arg };
}

export function formatBanner({
  version = '',
  model = '',
  workspace = '',
  branch = '',
  dirtyCount = 0,
  autoApprove = false,
  permissionMode = '',
  instructionFiles = [],
  port = 4777,
  selfCheck = true,
  sessionId = '',
  color = true,
} = {}) {
  const c = makeStyle(color);
  const scope = /^cloud:/i.test(model) ? c.yellow('cloud') : c.green('local · free · private');
  const shortModel = String(model || 'auto').replace(/^cloud:[^/]+\//, '');
  const gitInfo = branch ? `  ${c.dim('(')}${c.cyan(branch)}${dirtyCount ? c.yellow(` *${dirtyCount}`) : c.green(' clean')}${c.dim(')')}` : '';
  const wsShown = middleTruncatePath(workspace, 48);
  const modeNorm = permissionMode || (autoApprove ? 'auto' : 'ask');
  const modeBadge = modeNorm === 'auto'
    ? c.yellow('auto-approve ON')
    : modeNorm === 'accept-edits'
      ? c.green('accept-edits')
      : modeNorm === 'plan'
        ? c.magenta('plan mode')
        : '';
  const width = 76;
  const row = (txt) => {
    let shown = txt;
    // A long model name or path must never push the right border out: shorten (plain) instead.
    if (stripAnsi(shown).length > width - 4) shown = `${stripAnsi(shown).slice(0, width - 5)}…`;
    const pad = Math.max(0, width - 4 - stripAnsi(shown).length);
    return `${c.gray('│')} ${shown}${' '.repeat(pad)} ${c.gray('│')}`;
  };
  const top = `${c.gray(`╭${'─'.repeat(width - 2)}╮`)}`;
  const bot = `${c.gray(`╰${'─'.repeat(width - 2)}╯`)}`;
  const lines = [
    top,
    row(`${c.accent('✻')} ${c.bold('Welcome to Ruvo Coder!')}${version ? ` ${c.dim(`v${version}`)}` : ''}`),
    row(`  ${c.dim('/help for help, /status for your current setup')}`),
    row(`  ${c.dim('cwd:')} ${wsShown}${gitInfo}`),
    row(`  ${c.dim('model:')} ${c.bold(shortModel)} ${c.dim('(')}${scope}${c.dim(')')}${sessionId ? `  ${c.dim('id:')} ${c.cyan(sessionId)}` : ''}`),
  ];
  if (modeBadge) lines.push(row(`  ${c.dim('mode:')} ${modeBadge}`));
  if (Array.isArray(instructionFiles) && instructionFiles.length) {
    lines.push(row(`  ${c.dim('context:')} ${middleTruncatePath(instructionFiles.join(', '), 56)}`));
  }
  lines.push(row(`  ${c.dim(`server: 127.0.0.1:${port}${selfCheck ? '' : ' · self-check off'}`)}`));
  lines.push(bot);
  return lines.join('\n');
}

export function formatToolCall(ev = {}, { color = true, expanded = false } = {}) {
  const c = makeStyle(color);
  const name = String(ev.name || 'tool');
  const [label, primaryKey] = TOOL_LABELS[name] || [name, ''];
  const args = ev.args && typeof ev.args === 'object' ? ev.args : {};
  let summary = '';
  if (primaryKey && args[primaryKey] !== undefined) {
    if (Array.isArray(args[primaryKey])) summary = `${args[primaryKey].length} step(s)`;
    else summary = String(args[primaryKey]).replace(/\s+/g, ' ').trim();
  } else {
    const first = Object.values(args).find((v) => v !== undefined && v !== null && v !== '');
    if (first !== undefined) summary = String(first).replace(/\s+/g, ' ').trim();
  }
  if (summary.length > 74) summary = `${summary.slice(0, 71)}...`;

  const st = ev.status || 'running';
  const dot = st === 'error' ? c.red('●') : st === 'done' ? c.green('●') : st === 'awaiting_approval' ? c.yellow('●') : c.cyan('●');
  const head = `${dot} ${c.bold(label)}${summary ? `${c.dim('(')}${c.gray(summary)}${c.dim(')')}` : ''}`;

  if ((st === 'done' || st === 'error') && ev.result) {
    if (st === 'done' && (name === 'edit_file' || name === 'write_file')) {
      const diff = extractInlineDiff(ev.result, expanded ? 80 : 8);
      if (diff.lines.length) {
        const rendered = formatDiffBlock(diff.lines, { color, hiddenCount: expanded ? 0 : diff.hiddenCount });
        return `${head}\n${rendered.join('\n')}`;
      }
    }
    const rawLines = String(ev.result)
      .replace(/\r\n/g, '\n')
      .split('\n')
      .map((l) => l.trimEnd())
      // Internal headers meant for the model, not the person: file stats, and the provenance note on files
      // the agent wrote earlier (server/provenance.js recalledFile).
      .filter((l) => l.trim() && !/^(?:File:|Characters |COUNTS:|AGENT WORK PRODUCT \()/.test(l.trim()));
    if (rawLines.length) {
      const maxShown = expanded ? 40 : 3;
      const shown = rawLines.slice(0, maxShown).map((l, idx) => {
        const prefix = idx === 0 ? `  ${c.gray('⎿')}  ` : '     ';
        const lineText = expanded ? l : l.slice(0, 96);
        return `${prefix}${st === 'error' ? c.red(lineText) : c.dim(lineText)}`;
      });
      if (rawLines.length > maxShown) {
        shown.push(`     ${c.dim(`… +${rawLines.length - maxShown} lines (ctrl+o to ${expanded ? 'collapse' : 'expand'})`)}`);
      }
      return `${head}\n${shown.join('\n')}`;
    }
  }
  return head;
}

export function formatPlan(plan = [], { color = true } = {}) {
  return formatPlanPanel(plan, { color });
}

export function formatApprovalBox(ev = {}, { color = true } = {}) {
  const c = makeStyle(color);
  const name = String(ev.name || 'tool');
  const [label] = TOOL_LABELS[name] || [name];
  const args = ev.args && typeof ev.args === 'object' ? ev.args : {};
  const preview = approvalPreviewLines({ args }, { maxLines: 8 });
  const width = 76;
  const titleText = ` Allow ${label}? `;
  const fill = Math.max(4, width - 3 - titleText.length);
  const row = (txt) => {
    const shown = stripAnsi(txt).length > width - 4 ? `${stripAnsi(txt).slice(0, width - 7)}...` : txt;
    const pad = Math.max(0, width - 4 - stripAnsi(shown).length);
    return `${c.yellow('│')} ${shown}${' '.repeat(pad)} ${c.yellow('│')}`;
  };
  const lines = [
    `${c.yellow('╭─')}${c.bold(c.yellow(titleText))}${c.yellow(`${'─'.repeat(fill)}╮`)}`,
    ...preview.map((l) => row(c.bold(l))),
    ...(ev.approval ? [row(c.dim(String(ev.approval).replace(/\s+/g, ' ').trim()))] : []),
    row(''),
    row(`${c.cyan('❯')} ${c.bold('1. Yes')}`),
    row(`  ${c.bold('2.')} Yes, and don't ask again for this session`),
    row(`  ${c.bold('3.')} No, and tell Ruvo what to do differently ${c.dim('(esc)')}`),
    `${c.yellow(`╰${'─'.repeat(width - 2)}╯`)}`,
    `${c.cyan('Choice [1-3]:')} `,
  ];
  return lines.join('\n');
}

function readGitMeta(workspace) {
  try {
    const branch = execFileSync('git', ['rev-parse', '--abbrev-ref', 'HEAD'], { cwd: workspace, stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim();
    const st = execFileSync('git', ['status', '--short'], { cwd: workspace, stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim();
    return { branch, dirtyCount: st ? st.split('\n').length : 0 };
  } catch { return { branch: '', dirtyCount: 0 }; }
}

function loadSettingsSafe() {
  try {
    return JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'settings.json'), 'utf8'));
  } catch { return {}; } // no settings file yet (fresh install): defaults; the port comes from configuredPort()
}

async function resolvePassword(rlAsk) {
  if (process.env.AGENT_STUDIO_PASSWORD) return String(process.env.AGENT_STUDIO_PASSWORD).trim();
  const pwFile = path.join(ROOT, 'data', 'initial-password.txt');
  if (fs.existsSync(pwFile)) {
    const line = fs.readFileSync(pwFile, 'utf8').split('\n')[1]?.trim();
    if (line) return line;
  }
  return (await rlAsk('Ruvo password: ', { hidden: true })).trim();
}

export function helpText({ customCommands = [] } = {}) {
  const base = [
    'Usage: asc [options] [prompt]',
    '       ruvo-coder [options] [prompt]',
    '       npm run coder -- [options] [prompt]',
    '',
    'Options:',
    '  -p, --prompt <text>           Run a single coding prompt cleanly and exit',
    '  -w, --workspace <dir>         Working directory for edits and commands (default: cwd)',
    '  -m, --model <name>            Model override (default: local coder or everyday tier)',
    '  -c, --continue                Resume the most recent Coder session for this workspace',
    '  --resume <agentId>            Attach to a specific Coder agent id',
    '  --permission-mode <mode>      ask | accept-edits | plan (default: ask)',
    '  --auto                        Auto-approve tool actions (commands, file writes)',
    '  --think <auto|on|off>         Reasoning mode (default: auto)',
    '  --no-selfcheck                Skip post-turn self-check for faster local iterations',
    '  --show-thinking               Stream reasoning tokens to terminal',
    '  --keep                        Keep agent chat saved in Ruvo after exit',
    '  --best-of <1-3>               Run N parallel isolated worktree attempts on -p and merge winner',
    '  --timeout <min>               One-shot timeout in minutes (default: 20)',
    '  --port <port>                 Override Ruvo server port',
    '  --json                        Emit a single JSON summary object (with -p)',
    '  --stream-json                 Emit newline-delimited JSON events (with -p)',
    '  --plain, --no-alt-screen      Use inline line-REPL output instead of full-screen TUI',
    '  --no-color                    Disable ANSI colors',
    '  -h, --help                    Show help',
    '',
    'Slash commands (interactive mode):',
    '  /help  /init [--force]  /mode [ask|accept-edits|plan]  /resume [id|#]',
    '  /model [#|name]  /models  /usage  /cost  /status  /expand [#]  /compact [focus]',
    '  /bestof <2|3> <prompt>  /auto  /think [auto|on|off]  /effort [low|medium|high|auto]',
    '  /ctx [auto|<tokens>]  /budget [<min>|off]  /selfcheck  /finish  /retry [model]',
    '  /compare <model>  /feedback <good|bad> [note]  /plan  /diff [file]  /test',
    '  /undo [file]  /checkpoint [label]  /rewind [list|#|id]  /clear  /stop  /exit',
    '',
    'Tips: Tab completes /commands & @files; Shift+Tab or Ctrl+G cycles permission mode;',
    '      @path/to/file attaches files; end line with \\ or wrap with """ for multi-line;',
    '      Esc or Ctrl+C interrupts active turn; Ctrl+C twice when idle quits.',
  ];
  if (Array.isArray(customCommands) && customCommands.length) {
    base.push('', 'Custom commands (.ruvo/commands/*.md & ~/.ruvo/commands/*.md):');
    for (const cc of customCommands) {
      base.push(`  ${cc.name.padEnd(16)} ${cc.description} [${cc.scope}]`);
    }
  }
  return base.join('\n');
}

export function completeCliInput(line = '', workspace = process.cwd(), opts = {}) {
  const s = String(line || '');
  if (s.startsWith('/') && !/\s/.test(s)) {
    const matches = completeSlashWithDescriptions(s, { workspace, customCommands: opts.customCommands });
    return [matches.map((m) => m.name), s];
  }
  const at = s.match(/@([^\s]*)$/);
  if (at) {
    const prefix = at[1] || '';
    const files = listWorkspaceFiles(workspace, { maxFiles: 200, query: prefix });
    const hits = files.slice(0, 20).map((f) => `@${f}`);
    return [hits, `@${prefix}`];
  }
  return [[], s];
}

export function formatColorDiff(diffText = '', { color = true, maxLines = 120 } = {}) {
  const raw = String(diffText || '').trimEnd();
  if (!raw) return '';
  const c = makeStyle(color);
  const lines = raw.split(/\r?\n/);
  const truncated = lines.length > maxLines;
  const shown = (truncated ? lines.slice(0, maxLines) : lines).map((l) => {
    if (/^(?:diff --git|index |\+\+\+ |--- )/.test(l)) return c.bold(l);
    if (l.startsWith('@@')) return c.cyan(l);
    if (l.startsWith('+')) return c.green(l);
    if (l.startsWith('-')) return c.red(l);
    return l;
  });
  if (truncated) shown.push(c.dim(`... (${lines.length - maxLines} more diff lines omitted; run /diff <file>)`));
  return shown.join('\n');
}

async function executeBestOf({ prompt, count = 2, opts, io, color, quiet, outLine }) {
  const { runBestOfAttempts } = await import('../server/bestof.js');
  const expanded = expandAtFiles(prompt, opts.workspace);
  const suffixes = [
    '',
    '\n\n[Focus] Double-check edge cases, input validation, order preservation, and write thorough tests before editing.',
    '\n\n[Focus] Prefer the smallest surgical edit possible and verify with tests immediately.',
  ];
  const n = Math.min(3, Math.max(2, Number(count) || 2));
  const attempts = Array.from({ length: n }, (_, idx) => ({
    label: `attempt-${idx + 1}`,
    prompt: `${expanded}${suffixes[idx] || ''}`,
  }));
  const c = makeStyle(color);
  if (!quiet) outLine(c.cyan(`Running Best-of-${n} isolated worktree attempts...`));
  const res = await runBestOfAttempts(opts.workspace, {
    attempts,
    runAttempt: async (attempt, wt) => {
      const subArgs = [
        '-w', wt.wtDir,
        '--timeout', String(opts.timeoutMin),
        ...(opts.model ? ['-m', opts.model] : []),
        ...(opts.autoApprove ? ['--auto'] : []),
        ...(opts.permissionMode && opts.permissionMode !== 'ask' ? ['--permission-mode', opts.permissionMode] : []),
        ...(opts.think ? ['--think', opts.think] : []),
        ...(opts.selfCheck ? [] : ['--no-selfcheck']),
        ...(color ? ['--color'] : ['--no-color']),
        ...(opts.port ? ['--port', String(opts.port)] : []),
        '-p', attempt.prompt,
      ];
      return await runCli(subArgs, { ...io, stdin: undefined });
    },
  });
  if (!quiet) {
    for (const cand of res.candidates) {
      const badge = cand.testsPassed && cand.diagnosticsOk ? c.green('PASS') : c.yellow('FAIL');
      outLine(`  ${badge} ${cand.label}: score=${cand.score}, tests=${cand.testsPassed}, diag=${cand.diagnosticsOk}, files=${cand.changedFiles}, diff=${cand.diffLines}`);
    }
    if (res.winner && res.merged?.length) {
      outLine(c.green(`✓ Merged ${res.winner.label} (${res.merged.join(', ')})`));
    } else if (res.conflicts?.length) {
      outLine(c.red(`✗ Winner ${res.winner?.label} had merge conflicts: ${res.conflicts.join(', ')}`));
    } else {
      outLine(c.yellow('No winning file changes were merged.'));
    }
  }
  if (res.conflicts?.length || !res.merged?.length) return 1;
  return res.winner?.testsPassed ? 0 : 1;
}

export async function runCli(argv = process.argv.slice(2), io = {}) {
  const opts = parseCliArgs(argv);
  const stdin = io.stdin || process.stdin;
  const stdout = io.stdout || process.stdout;
  const stderr = io.stderr || process.stderr;
  const isTTY = io.isTTY !== undefined ? !!io.isTTY : !!stdout.isTTY;
  const color = io.color !== undefined
    ? !!io.color
    : (opts.json || opts.streamJson ? false : shouldUseColor({ argv, env: process.env, isTTY }));
  const quiet = opts.json || opts.streamJson;
  // While the full-screen TUI owns the terminal, nothing may write to it directly: lines go into the
  // transcript, and raw inline-mode writes (cursor moves, partial stream chunks) are dropped because
  // the TUI has its own paths for streamed text.
  let activeTuiRef = null;
  const outWrite = (s) => { if (!activeTuiRef) stdout.write(String(s)); };
  const outLine = (s = '') => {
    if (!activeTuiRef) { stdout.write(`${s}\n`); return; }
    const text = String(s).replace(/^\n+|\n+$/g, '');
    const clean = stripAnsi(text).trimStart();
    if (clean.startsWith('· ')) activeTuiRef.appendNotice(clean.slice(2));
    else activeTuiRef.appendText(text);
  };
  const errLine = (s = '') => {
    if (!activeTuiRef) { stderr.write(`${s}\n`); return; }
    activeTuiRef.appendError(stripAnsi(String(s)).replace(/^\n+|\n+$/g, ''));
  };
  const emitStream = (type, data = {}) => { if (opts.streamJson) outLine(formatJsonEvent(type, data)); };

  if (opts.help) { outLine(helpText({ customCommands: loadCustomCommands(opts.workspace) })); return 0; }

  const c = makeStyle(color);
  const cfg = loadSettingsSafe();
  const port = opts.port || configuredPort(); // the server's own choice: PORT, settings.json, else 4777
  const base = io.baseUrl || `http://127.0.0.1:${port}`;
  const isOneShot = Boolean(opts.prompt);
  const useTui = Boolean(isTTY && !isOneShot && !opts.json && !opts.streamJson && !opts.plain && io.plain !== true);
  const historyFile = io.historyFile !== undefined ? io.historyFile : defaultHistoryFile();

  if (opts.bestOf > 1 && isOneShot) {
    return await executeBestOf({ prompt: opts.prompt, count: opts.bestOf, opts, io, color, quiet, outLine });
  }

  const baseCustomCommands = loadCustomCommands(opts.workspace);
  let cachedCommands = baseCustomCommands;

  let rl = null;
  if (!isOneShot && !useTui) {
    // Node's readline downgrades _ttyWrite to _ttyWriteDumb when TERM === 'dumb', breaking Ctrl+U, Ctrl+O, and arrows in ConPTY/tests.
    const prevTerm = process.env.TERM;
    const overrideDumbTerm = isTTY && prevTerm === 'dumb' && (io.isTTY === true || process.platform === 'win32');
    if (overrideDumbTerm) process.env.TERM = 'xterm-256color';
    try {
      rl = readline.createInterface({
        input: stdin,
        output: stdout,
        prompt: c.bold(c.cyan('❯ ')),
        history: loadHistory(historyFile),
        historySize: 200,
        escapeCodeTimeout: 100,
        terminal: isTTY,
        completer: (line) => completeCliInput(line, opts.workspace, { customCommands: cachedCommands }),
      });
    } finally {
      if (overrideDumbTerm) {
        if (prevTerm === undefined) delete process.env.TERM;
        else process.env.TERM = prevTerm;
      }
    }
  }
  let pendingResolveLine = null;
  const askLine = (q, { hidden = false } = {}) => new Promise((resolve) => {
    if (activeTuiRef) {
      if (q) activeTuiRef.appendText(q);
      pendingResolveLine = (ans) => {
        pendingResolveLine = null;
        resolve(ans);
      };
      return;
    }
    if (!rl) {
      const tmpRl = readline.createInterface({ input: stdin, output: stdout, terminal: isTTY });
      tmpRl.question(q, (ans) => { tmpRl.close(); resolve(ans); });
      return;
    }
    outWrite(q);
    if (hidden) rl._writeToOutput = () => {};
    pendingResolveLine = (ans) => {
      if (hidden) delete rl._writeToOutput;
      pendingResolveLine = null;
      resolve(ans);
    };
  });

  const password = io.password !== undefined ? String(io.password) : await resolvePassword(askLine);
  const loginForCookie = async () => {
    const login = await fetch(`${base}/api/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ password }),
      signal: AbortSignal.timeout(4000),
    });
    if (!login?.ok) {
      const err = new Error(`HTTP ${login?.status || 0}`);
      err.status = login?.status || 0;
      throw err;
    }
    return login.headers.get('set-cookie')?.split(';')[0] || '';
  };

  let activeCookie = '';
  let loginErr = null;
  try {
    activeCookie = await loginForCookie();
  } catch (e) {
    loginErr = e;
  }
  if (loginErr) {
    const msg = formatConnectionError({ base, status: loginErr?.status || 0, err: loginErr });
    if (opts.json) outLine(JSON.stringify({ ok: false, exitCode: 2, error: msg }));
    else if (opts.streamJson) emitStream('error', { exitCode: 2, error: msg });
    else errLine(c.red(msg));
    rl?.close();
    return 2;
  }

  const instructionFiles = listInstructionFiles(opts.workspace);
  const heartbeatIntervalMs = Number(io.heartbeatIntervalMs) > 0 ? Number(io.heartbeatIntervalMs) : 10000;
  const heartbeatTimeoutMs = Number(io.heartbeatTimeoutMs) > 0 ? Number(io.heartbeatTimeoutMs) : 5000;
  const reconnectDelaysMs = Array.isArray(io.reconnectDelaysMs) ? io.reconnectDelaysMs : [500, 1000, 2000, 3000, 4000, 5000, 5000, 5000];
  const stopAckTimeoutMs = Number(io.stopAckTimeoutMs) > 0 ? Number(io.stopAckTimeoutMs) : 3000;

  return await new Promise((resolveExit) => {
    const wsUrl = base.replace(/^http/, 'ws');
    let ws = new WebSocket(wsUrl, { origin: `http://127.0.0.1:${port}`, headers: { cookie: activeCookie } });
    const isSocketAlive = () => Boolean(ws && ws.readyState === 1 && !reconnecting);
    const send = (obj) => {
      if (!ws || ws.readyState !== 1) return false;
      ws.send(JSON.stringify(obj));
      return true;
    };

    let agentId = opts.resume || '';
    let activeModel = opts.model;
    let permissionMode = opts.permissionMode || (opts.autoApprove ? 'auto' : 'ask');
    let cachedInstructionFiles = instructionFiles;
    let availableModels = [];
    let knownAgents = [];
    let currentPlan = [];
    let activeRun = false;
    let sawRunning = false;
    let awaitingPromptInput = false;
    let promptVisible = false;
    let boxTopPrinted = false;
    let boxRowsAbove = 0;
    let belowBoxRows = 0;
    let menuState = null;
    let menuSelectedMoved = false;
    let lastToolExpanded = false;
    let turnStartedAt = 0;
    let switchingSession = false;
    let connectedOnce = false;
    let bannerShown = false;
    let reconnecting = false;
    let reattaching = false;
    let heartbeatTimer = null;
    let pongTimer = null;
    let reconnectTimer = null;
    let stopRequestedAt = 0;
    let stopAcked = false;
    let stopAckTimer = null;
    let deadCtrlCAt = 0;
    let streamOpen = false;
    let thinkOpen = false;
    let toolOutputOpen = false;
    let lastSigInt = 0;
    let exited = false;
    let stdinClosed = false;
    let queuedCount = 0;
    let eofExitTimer = null;
    let oneShotOutcome = 0;
    let lastAnswer = '';
    let lastError = '';
    let lastAssistantEventId = '';
    let serverSavings = null;
    let modelGoneWarned = '';
    let pendingLatestResolve = null;
    let pendingInitResolve = null;
    let pendingCheckpointsResolve = null;
    let pendingBestOfResolve = null;
    let pendingUnaccepted = [];
    const seenUserEventIds = new Set();
    const seenTools = new Map();
    const seenNotices = new Map();
    const seenHooks = new Set();
    const streamedEventText = new Map();
    const toolHistory = [];
    const countedTools = new Set();
    const usage = createUsageTracker(activeModel);
    const multiBuf = createMultiLineBuffer();
    const initialHistory = useTui ? loadHistory(historyFile) : [];
    const planPanel = createPlanPanel({ write: outWrite, isTTY: isTTY && !quiet && !useTui, color });
    const inlineSpinner = createBusySpinner({
      write: outWrite,
      isTTY: isTTY && !quiet && !useTui,
      color,
      ascii: process.platform === 'win32' && !process.env.WT_SESSION && !process.env.TERM_PROGRAM,
      getWidth: () => (Number(stdout.columns) || 80),
    });

    let tui = null;
    if (useTui) {
      tui = createTuiController({
        stdin,
        stdout,
        workspace: opts.workspace,
        model: activeModel,
        permissionMode,
        autoApprove: opts.autoApprove,
        color,
        history: initialHistory,
        formatToolCall,
        listFiles: listWorkspaceFiles,
        customCommands: cachedCommands,
        onSubmit: (text) => {
          if (pendingResolveLine) { pendingResolveLine(text); return; }
          if (awaitingPromptInput) return;
          const shown = String(text || '').trim();
          if (shown) tui.appendUser(shown);
          void submitUserLine(text);
        },
        onInterrupt: (info) => {
          if (info?.escape && activeRun && agentId) {
            uiSpinner.setPhase('Interrupting…');
            send({ type: 'stop', id: agentId });
            tui.appendNotice('Interrupting turn (Esc)…');
            return;
          }
          handleInterruptSignal({ viaTui: true });
        },
        onModeCycle: () => {
          permissionMode = nextPermissionMode(permissionMode);
          opts.autoApprove = false;
          tui.setPermissionMode(permissionMode, false);
          if (agentId) send({ type: 'update_agent', id: agentId, patch: { permissionMode } });
        },
        onExitRequest: () => cleanupAndExit(0),
        onSelectModel: (picked) => {
          activeModel = picked;
          usage.model = activeModel;
          resolveModelCtx(activeModel);
          tui.setModel(activeModel);
          send({ type: 'update_agent', id: agentId, patch: { model: activeModel } });
          tui.appendText(c.green(`Switched model to ${activeModel}`));
        },
        onSelectResume: (target) => {
          agentId = target;
          switchingSession = true;
          send({ type: 'get_agent', id: target });
          tui.appendNotice(`Attaching to session ${target}…`);
        },
      });
      activeTuiRef = tui;
      tui.start();
    }

    const uiOutLine = (s = '') => {
      if (quiet) return;
      if (tui) tui.appendText(s);
      else outLine(s);
    };
    const uiErrLine = (s = '') => {
      if (quiet) return;
      if (tui) tui.appendError(stripAnsi(s));
      else errLine(s);
    };
    const uiSpinner = {
      start: (phase) => (tui ? tui.startSpinner(phase) : inlineSpinner.start(phase)),
      setPhase: (phase) => (tui ? tui.setSpinnerPhase(phase) : inlineSpinner.setPhase(phase)),
      markThinking: () => (tui ? tui.markThinking() : inlineSpinner.markThinking()),
      endThinking: () => (tui ? tui.endThinking() : inlineSpinner.endThinking()),
      pause: () => (tui ? undefined : inlineSpinner.pause()),
      stop: () => (tui ? tui.stopSpinner() : inlineSpinner.stop()),
      updateStats: (st) => {
        inlineSpinner.updateStats(st);
        if (tui) tui.setUsageStats({ ...st, lastPromptTokens: st.usedTokens ?? usage.lastPromptTokens, ctxSize: st.ctxSize ?? usage.ctxSize });
      },
    };

    const resolveModelCtx = (modelName) => {
      const mInfo = availableModels.find((x) => x.name === modelName);
      if (mInfo && Number(mInfo.ctx) > 0) {
        usage.ctxSize = Number(mInfo.ctx);
        uiSpinner.updateStats({ ctxSize: usage.ctxSize });
      }
      if (modelName && availableModels.length && !/^auto:/i.test(modelName)
        && !availableModels.some((x) => x.name === modelName) && modelGoneWarned !== modelName) {
        modelGoneWarned = modelName;
        if (!quiet) uiErrLine(c.yellow(`Warning: model "${modelName}" is not currently available on server; use /model to switch.`));
      }
    };

    const finishStream = () => {
      if (tui) {
        toolOutputOpen = false;
        thinkOpen = false;
        streamOpen = false;
        return;
      }
      if (toolOutputOpen) { outWrite('\n'); toolOutputOpen = false; }
      if (thinkOpen) { outWrite('\n'); thinkOpen = false; }
      if (streamOpen) { outWrite('\n'); streamOpen = false; }
    };

    const applyAgentSummaryState = (agent) => {
      if (!agent) return;
      if (agent.model) {
        activeModel = agent.model;
        usage.model = activeModel;
        tui?.setModel(activeModel);
      }
      if (agent.permissionMode) {
        permissionMode = normalizePermissionMode(agent.permissionMode, permissionMode);
        opts.autoApprove = permissionMode === 'auto';
        tui?.setPermissionMode(permissionMode, opts.autoApprove);
      }
      if (Array.isArray(agent.instructionFiles)) cachedInstructionFiles = agent.instructionFiles;
      if (agent.savings) serverSavings = agent.savings;
      if (agent.usage && Number(agent.usage.turns) > usage.turns) {
        usage.turns = Number(agent.usage.turns) || usage.turns;
        usage.promptTokens = Number(agent.usage.promptTokens) || usage.promptTokens;
        usage.cachedTokens = Number(agent.usage.cachedTokens) || usage.cachedTokens;
        usage.outputTokens = Number(agent.usage.outputTokens) || usage.outputTokens;
        usage.toolCalls = Number(agent.usage.toolCalls) || usage.toolCalls;
        usage.toolErrors = Number(agent.usage.toolErrors) || usage.toolErrors;
        if (Number(agent.usage.lastTps) > 0) usage.lastTps = Number(agent.usage.lastTps);
      }
      if (Number(agent.ctxSize) > 0) {
        usage.ctxSize = Number(agent.ctxSize);
        uiSpinner.updateStats({ ctxSize: usage.ctxSize });
      } else {
        resolveModelCtx(activeModel);
      }
      tui?.setUsageStats({ lastPromptTokens: usage.lastPromptTokens, ctxSize: usage.ctxSize, outputTokens: usage.outputTokens, tokensPerSec: usage.lastTps });
    };

    const requestServerList = (msgPayload, setter, timeoutMs = 1500) => new Promise((resolve) => {
      let settled = false;
      const done = (val) => {
        if (settled) return;
        settled = true;
        clearTimeout(t);
        setter(null);
        resolve(val);
      };
      const t = setTimeout(() => done(null), timeoutMs);
      t.unref?.();
      setter(done);
      send(msgPayload);
    });

    const boxWidth = () => Math.max(52, Math.min(Number(stdout.columns) || 80, 96));

    const renderInputRow = (text, isEmpty = false, w = boxWidth()) => {
      const placeholder = 'Try "fix a bug" or type / for commands';
      const display = isEmpty ? placeholder : String(text || '');
      const maxInner = w - 6;
      const clip = display.length > maxInner ? `...${display.slice(-(maxInner - 3))}` : display;
      const padRight = Math.max(0, maxInner - clip.length);
      const rendered = isEmpty ? c.dim(clip) : clip;
      return `${rendered}${display.length <= maxInner ? `${' '.repeat(padRight)} ${c.gray('│')}` : ''}\x1b[K`;
    };

    const renderInputChrome = () => {
      if (!isTTY || quiet || !rl || !promptVisible || activeRun || awaitingPromptInput || stdinClosed || exited) return;
      const w = boxWidth();
      const lineStr = String(rl.line || '');
      const cursorCol = Math.min(Math.max(0, Number(rl.cursor) || 0), w - 6);
      const isEmpty = lineStr === '' && !multiBuf.isPending();
      const below = [
        c.gray(`╰${'─'.repeat(w - 2)}╯`),
        formatHintLine({
          permissionMode,
          autoApprove: opts.autoApprove,
          model: activeModel,
          usedTokens: usage.lastPromptTokens,
          ctxSize: usage.ctxSize,
          width: w,
          color,
        }),
      ];
      if (menuState?.items?.length) {
        const menuTxt = formatPickerMenu(menuState.items, { selected: menuState.selected, width: w, color });
        if (menuTxt) below.push(...menuTxt.split('\n'));
      }
      outWrite(
        `\r\x1b[4C${renderInputRow(lineStr, isEmpty, w)}`
        + `\n\x1b[J${below.join('\n')}`
        + `\x1b[${below.length}A\r\x1b[${4 + cursorCol}C`,
      );
      belowBoxRows = below.length;
    };

    const showPrompt = () => {
      if (tui) {
        if (!exited && !stdinClosed) tui.scheduleRender();
        return;
      }
      if (!rl || exited || awaitingPromptInput || stdinClosed) return;
      planPanel.breakInPlace();
      try { stdin.resume?.(); rl.resume?.(); } catch { /* stream resume best-effort */ }
      if (isTTY && !quiet) {
        const w = boxWidth();
        if (!multiBuf.isPending()) {
          outWrite(`${formatBoxTop(w, path.basename(opts.workspace), color)}\n`);
          boxTopPrinted = true;
          boxRowsAbove = 1;
        }
        rl.setPrompt(`${c.gray('│ ')}${multiBuf.isPending() ? c.dim('… ') : c.bold(c.cyan('❯ '))}`);
        rl.prompt(true);
        promptVisible = true;
        renderInputChrome();
      } else {
        rl.setPrompt(multiBuf.isPending() ? c.dim('… ') : c.bold(c.cyan('❯ ')));
        rl.prompt();
        promptVisible = true;
      }
    };

    const printAbovePrompt = (line, { isErr = false } = {}) => {
      if (quiet) return;
      if (tui) {
        if (isErr) tui.appendError(stripAnsi(line));
        else {
          const clean = stripAnsi(line).trimStart();
          if (clean.startsWith('· ')) tui.appendNotice(clean.slice(2));
          else tui.appendText(line);
        }
        return;
      }
      planPanel.breakInPlace();
      uiSpinner.pause();
      finishStream();
      const redraw = Boolean(rl && promptVisible && !activeRun && !awaitingPromptInput && !stdinClosed && !exited);
      if (redraw) {
        if (isTTY) {
          outWrite(boxRowsAbove > 0 ? `\r\x1b[${boxRowsAbove}A\x1b[J` : '\r\x1b[J');
          boxTopPrinted = false;
          boxRowsAbove = 0;
          belowBoxRows = 0;
        } else {
          outWrite('\n');
        }
        promptVisible = false;
      }
      if (isErr) errLine(line);
      else outLine(line);
      if (redraw) {
        showPrompt();
      }
    };

    const clearStopTimers = () => {
      stopRequestedAt = 0;
      stopAcked = false;
      deadCtrlCAt = 0;
      if (stopAckTimer) { clearTimeout(stopAckTimer); stopAckTimer = null; }
    };

    const stopHeartbeat = () => {
      if (heartbeatTimer) { clearInterval(heartbeatTimer); heartbeatTimer = null; }
      if (pongTimer) { clearTimeout(pongTimer); pongTimer = null; }
    };

    let sigIntHandler = null;
    let tuiStdinEndHandler = null;

    const cleanupAndExit = (code = 0) => {
      if (exited) return;
      exited = true;
      promptVisible = false;
      stopHeartbeat();
      clearStopTimers();
      if (reconnectTimer) { clearTimeout(reconnectTimer); reconnectTimer = null; }
      if (eofExitTimer) { clearTimeout(eofExitTimer); eofExitTimer = null; }
      if (sigIntHandler) {
        process.off('SIGINT', sigIntHandler);
        process.removeListener('SIGINT', sigIntHandler);
        sigIntHandler = null;
      }
      if (tuiStdinEndHandler) {
        stdin?.off?.('end', tuiStdinEndHandler);
        stdin?.removeListener?.('end', tuiStdinEndHandler);
        tuiStdinEndHandler = null;
      }
      uiSpinner.stop();
      finishStream();
      tui?.destroy();
      activeTuiRef = null;
      const canSendDelete = Boolean(ws && ws.readyState === 1 && agentId && !opts.keep && !opts.resume);
      if (canSendDelete) send({ type: 'delete_agent', id: agentId });
      if (opts.json) {
        outLine(JSON.stringify({
          ok: code === 0,
          exitCode: code,
          agentId,
          model: activeModel,
          workspace: opts.workspace,
          answer: lastAnswer,
          ...(lastError ? { error: lastError } : {}),
          tools: toolHistory,
          usage: {
            turns: usage.turns,
            promptTokens: usage.promptTokens,
            cachedTokens: usage.cachedTokens,
            outputTokens: usage.outputTokens,
            toolCalls: usage.toolCalls,
            toolErrors: usage.toolErrors,
            lastTps: usage.lastTps,
          },
        }));
      } else if (opts.streamJson) {
        emitStream('done', { ok: code === 0, exitCode: code, agentId, answer: lastAnswer, ...(lastError ? { error: lastError } : {}) });
      } else if (!isOneShot && agentId) {
        const resumeMsg = (opts.keep || opts.resume)
          ? `Session saved: ${agentId}  (resume with: asc --resume ${agentId})`
          : `Session ended: ${agentId}  (pass --keep to save sessions for --resume)`;
        outLine(c.dim(resumeMsg));
      }
      const closeDelay = canSendDelete ? 120 : 10;
      setTimeout(() => { try { ws?.close(); } catch { /* closing socket */ } rl?.close(); resolveExit(code); }, closeDelay);
    };

    if (isOneShot) {
      setTimeout(() => {
        if (!exited) {
          uiSpinner.stop();
          lastError = `Timed out after ${opts.timeoutMin} minutes`;
          if (!quiet) errLine(c.yellow(`\n${lastError}; stopping run.`));
          if (agentId) send({ type: 'stop', id: agentId });
          cleanupAndExit(1);
        }
      }, opts.timeoutMin * 60000).unref();
    }

    const recordToolEntry = (ev) => {
      const idx = toolHistory.findIndex((x) => x.id === ev.id);
      const item = { id: ev.id, name: ev.name, status: ev.status, args: ev.args || {}, result: ev.result || '' };
      if (idx >= 0) toolHistory[idx] = item;
      else {
        toolHistory.push(item);
        if (toolHistory.length > 50) toolHistory.shift();
      }
      if (['done', 'error'].includes(ev.status) && !countedTools.has(ev.id)) {
        countedTools.add(ev.id);
        usage.toolCalls += 1;
        if (ev.status === 'error') usage.toolErrors += 1;
      }
    };

    const handleToolEvent = async (ev) => {
      if (!ev?.id) return;
      if (ev.status === 'awaiting_approval') {
        planPanel.breakInPlace();
        uiSpinner.pause();
        finishStream();
        if (isOneShot) {
          const p = approvalDecision(ev, { workspace: opts.workspace, mode: 'safe', allowTests: true });
          send({ type: 'approve', id: agentId, eventId: ev.id, decision: p.decision === 'approve' ? 'approve' : 'deny', ...(p.decision === 'approve' ? {} : { note: p.reason }) });
          return;
        }
        awaitingPromptInput = true;
        promptVisible = false;
        try {
          if (tui) {
            const res = await tui.openApproval(ev);
            send({ type: 'approve', id: agentId, eventId: ev.id, decision: res.decision, ...(res.note ? { note: res.note } : {}) });
            return;
          }
          const rawAns = (await askLine(formatApprovalBox(ev, { color }))).trim();
          const low = rawAns.toLowerCase();
          const mNote = rawAns.match(/^(?:3|n|no)\s+([\s\S]+)$/i);
          if (low === '2' || low === 'a' || low === 'always') {
            send({ type: 'approve', id: agentId, eventId: ev.id, decision: 'always' });
          } else if (rawAns === '' || low === '1' || low === 'y' || low === 'yes') {
            send({ type: 'approve', id: agentId, eventId: ev.id, decision: 'approve' });
          } else if (mNote) {
            send({ type: 'approve', id: agentId, eventId: ev.id, decision: 'deny', note: mNote[1].trim() });
          } else if (low === '3' || low === 'n' || low === 'no') {
            send({ type: 'approve', id: agentId, eventId: ev.id, decision: 'deny', note: 'Denied by user in CLI.' });
          } else {
            send({ type: 'approve', id: agentId, eventId: ev.id, decision: 'deny', note: rawAns });
          }
        } finally {
          awaitingPromptInput = false;
        }
        return;
      }
      const key = `${ev.status}|${String(ev.result || '').length}`;
      if (seenTools.get(ev.id) === key) return;
      seenTools.set(ev.id, key);
      recordToolEntry(ev);
      if (ev.status === 'running') {
        uiSpinner.endThinking();
        finishStream();
        const [label] = TOOL_LABELS[ev.name] || [ev.name || 'tool'];
        uiSpinner.setPhase(`Running ${label}…`);
        if (tui) {
          tui.upsertTool(ev);
        } else if (!quiet && !isTTY) {
          planPanel.breakInPlace();
          outLine(formatToolCall(ev, { color }));
        }
        return;
      }
      if (['done', 'error'].includes(ev.status)) {
        uiSpinner.endThinking();
        lastToolExpanded = false;
        planPanel.breakInPlace();
        uiSpinner.pause();
        finishStream();
        if (tui) tui.upsertTool(ev);
        else if (!quiet) outLine(formatToolCall(ev, { color, expanded: false }));
        emitStream('tool', { id: ev.id, name: ev.name, status: ev.status, args: ev.args || {}, result: String(ev.result || '').slice(0, 4000) });
      }
    };

    const handleQuestion = async (ev) => {
      uiSpinner.pause();
      finishStream();
      if (isOneShot) {
        if (!quiet) outLine(c.yellow(`? ${ev.question || 'Agent asked a question (auto-continuing in -p mode).'}`));
        send({ type: 'answer_question', id: agentId, eventId: ev.id, text: (ev.options && ev.options[0]) || 'Proceed with your best judgment.' });
        return;
      }
      awaitingPromptInput = true;
      promptVisible = false;
      const choices = Array.isArray(ev.options) ? ev.options : [];
      const qLines = [`\n${c.cyan('?')} ${c.bold(ev.question || '')}`, ...choices.map((o, i) => `  ${c.bold(`[${i + 1}]`)} ${o}`)];
      uiOutLine(qLines.join('\n'));
      const ans = (await askLine(c.cyan('Answer: '))).trim();
      awaitingPromptInput = false;
      const picked = /^\d+$/.test(ans) && choices[Number(ans) - 1] ? choices[Number(ans) - 1] : (ans || choices[0] || '');
      send({ type: 'answer_question', id: agentId, eventId: ev.id, text: picked });
    };

    const sendUserPrompt = (text, { sentWhileIdle = true } = {}) => {
      if (sentWhileIdle || !turnStartedAt) turnStartedAt = Date.now();
      pendingUnaccepted.push({ text, sentWhileIdle });
      if (!isSocketAlive()) {
        if (!reconnecting) handleDisconnect('socket closed');
        return false;
      }
      return send({ type: 'send', id: agentId, text });
    };

    const waitReconnectDelay = (ms) => new Promise((resolve) => {
      if (exited || ms <= 0) { resolve(); return; }
      reconnectTimer = setTimeout(() => { reconnectTimer = null; resolve(); }, ms);
      reconnectTimer.unref?.();
    });

    const connectReconnectSocket = (headers, timeoutMs = 4000) => new Promise((resolve, reject) => {
      const sock = new WebSocket(wsUrl, { origin: `http://127.0.0.1:${port}`, headers });
      let settled = false;
      const earlyMsgs = [];
      const onEarlyMsg = (raw) => { earlyMsgs.push(raw); };
      const cleanupPreOpen = () => {
        clearTimeout(timer);
        sock.removeListener('open', onOpen);
        sock.removeListener('error', onErr);
        sock.removeListener('close', onClose);
        sock.removeListener('message', onEarlyMsg);
      };
      const onOpen = () => {
        if (settled) return;
        settled = true;
        cleanupPreOpen();
        ws = sock;
        reconnecting = false;
        deadCtrlCAt = 0;
        attachSocket(sock, { alreadyOpen: true });
        for (const raw of earlyMsgs) {
          if (sock !== ws || exited) break;
          onWsMessage(raw);
        }
        resolve(sock);
      };
      const onErr = (e) => {
        if (settled) return;
        settled = true;
        cleanupPreOpen();
        try { sock.terminate(); } catch { /* ignore */ }
        reject(e);
      };
      const onClose = () => {
        if (settled) return;
        settled = true;
        cleanupPreOpen();
        reject(new Error('socket closed before open'));
      };
      sock.on('message', onEarlyMsg);
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        cleanupPreOpen();
        try { sock.terminate(); } catch { /* ignore */ }
        reject(new Error('connect timeout'));
      }, timeoutMs);
      timer.unref?.();
      sock.once('open', onOpen);
      sock.once('error', onErr);
      sock.once('close', onClose);
    });

    const startHeartbeat = (sock) => {
      stopHeartbeat();
      heartbeatTimer = setInterval(() => {
        if (exited || sock !== ws || sock.readyState !== 1) { stopHeartbeat(); return; }
        if (pongTimer) return;
        try {
          sock.ping();
        } catch {
          handleDisconnect('ping failed');
          return;
        }
        pongTimer = setTimeout(() => {
          pongTimer = null;
          if (exited || sock !== ws) return;
          try { sock.terminate(); } catch { /* closing dead socket */ }
          handleDisconnect('heartbeat timeout');
        }, heartbeatTimeoutMs);
        pongTimer.unref?.();
      }, heartbeatIntervalMs);
      heartbeatTimer.unref?.();
    };

    async function handleDisconnect(reason = 'disconnected') {
      if (exited || reconnecting) return;
      stopHeartbeat();
      const prevWs = ws;
      ws = null;
      try { prevWs?.removeAllListeners?.(); } catch { /* ignore */ }
      reconnecting = true;

      if (activeRun) {
        uiSpinner.setPhase('Reconnecting to Ruvo…');
        if (!quiet && !isTTY) errLine(c.yellow(`Lost connection to Ruvo (${reason}); reconnecting…`));
      } else {
        printAbovePrompt(c.yellow(`Lost connection to Ruvo (${reason}); reconnecting…`), { isErr: true });
      }

      for (const delay of reconnectDelaysMs) {
        await waitReconnectDelay(delay);
        if (exited) return;
        try {
          activeCookie = (await loginForCookie()) || activeCookie;
        } catch {
          continue;
        }
        try {
          await connectReconnectSocket({ cookie: activeCookie }, 4000);
          return;
        } catch {
          continue;
        }
      }

      reconnecting = false;
      activeRun = false;
      sawRunning = false;
      clearStopTimers();
      uiSpinner.stop();
      finishStream();
      planPanel.breakInPlace();
      lastError = 'Lost connection to Ruvo (could not reconnect).';
      if (!quiet) errLine(c.red('✗ Lost connection to Ruvo. Restart Ruvo and try again, or type /exit.'));
      emitStream('error', { message: lastError });
      if (isOneShot) cleanupAndExit(2);
      else showPrompt();
    }

    const onWsMessage = (raw) => {
      if (exited) return;
      let m;
      try { m = JSON.parse(raw); } catch { /* ignore malformed frame */ return; }

      if (m.type === 'agent_stop_checked') {
        clearStopTimers();
        return;
      }

      if (m.type === 'init') {
        availableModels = Array.isArray(m.models) ? m.models : [];
        knownAgents = Array.isArray(m.agents) ? m.agents : [];
        if (!activeModel) {
          const tiers = cfg.tiers || {};
          activeModel = tiers.coder || tiers.everyday || availableModels.find((x) => x.tools && !/^cloud:|^auto:/i.test(x.name))?.name || 'Qwen3.5-9B-IQ4_XS';
        }
        usage.model = activeModel;
        resolveModelCtx(activeModel);

        if (bannerShown) {
          if (agentId && knownAgents.some((a) => a.id === agentId)) {
            reattaching = true;
            send({ type: 'get_agent', id: agentId });
            send({ type: 'coder_commands', id: agentId, workspace: opts.workspace });
          } else {
            agentId = '';
            const baseName = `CLI: ${path.basename(opts.workspace)}`.slice(0, 42);
            send({
              type: 'create_agent',
              role: 'coder',
              name: baseName,
              model: activeModel,
              workspace: opts.workspace,
              think: opts.think,
              permissionMode,
              autoApprove: opts.autoApprove || permissionMode === 'auto',
            });
          }
          return;
        }

        const startSession = (resumeTarget = '') => {
          bannerShown = true;
          const { branch, dirtyCount } = readGitMeta(opts.workspace);
          if (!quiet) {
            outLine(formatBanner({
              version: m.version || '',
              model: activeModel,
              workspace: opts.workspace,
              branch,
              dirtyCount,
              autoApprove: opts.autoApprove,
              permissionMode,
              instructionFiles: cachedInstructionFiles,
              port,
              selfCheck: opts.selfCheck,
              sessionId: resumeTarget,
              color,
            }));
          }
          if (resumeTarget) {
            agentId = resumeTarget;
            opts.resume = resumeTarget;
            switchingSession = true;
            send({ type: 'get_agent', id: resumeTarget });
            send({ type: 'coder_commands', id: resumeTarget, workspace: opts.workspace });
          } else {
            if (opts.continueSession && !quiet) {
              outLine(c.dim('No previous Coder session found for this workspace; starting fresh.'));
            }
            const baseName = `CLI: ${path.basename(opts.workspace)}`.slice(0, 42);
            const oneShotText = isOneShot && opts.selfCheck ? opts.prompt : '';
            send({
              type: 'create_agent',
              role: 'coder',
              name: baseName,
              model: activeModel,
              workspace: opts.workspace,
              think: opts.think,
              permissionMode,
              autoApprove: opts.autoApprove || permissionMode === 'auto',
              ...(isOneShot && opts.selfCheck ? { task: oneShotText } : {}),
            });
            if (isOneShot && opts.selfCheck) {
              pendingUnaccepted.push({ text: oneShotText, sentWhileIdle: true });
              activeRun = true;
              sawRunning = false;
              uiSpinner.start('Thinking…');
            }
          }
        };

        if (opts.resume) {
          startSession(opts.resume);
        } else if (opts.continueSession) {
          const fallbackTimer = setTimeout(() => {
            if (!pendingLatestResolve) return;
            const fn = pendingLatestResolve;
            pendingLatestResolve = null;
            fn(findLatestWorkspaceSession(knownAgents, opts.workspace)?.id || '');
          }, 120);
          fallbackTimer.unref?.();
          pendingLatestResolve = (foundId) => {
            clearTimeout(fallbackTimer);
            startSession(foundId || '');
          };
          send({ type: 'coder_latest_session', workspace: opts.workspace });
        } else {
          startSession('');
        }
        return;
      }

      if (m.type === 'coder_latest_session_result') {
        if (pendingLatestResolve) {
          const fn = pendingLatestResolve;
          pendingLatestResolve = null;
          fn(m.agent?.id || '');
        }
        return;
      }

      if (m.type === 'coder_commands_list') {
        cachedCommands = Array.isArray(m.custom)
          ? m.custom.map((cc) => ({
            name: cc.name,
            cmd: String(cc.name || '').replace(/^\//, ''),
            description: cc.desc || cc.description || 'Custom prompt command',
            scope: cc.scope || 'project',
            template: cc.template || '',
          }))
          : cachedCommands;
        return;
      }

      if (m.type === 'coder_init_result') {
        if (pendingInitResolve) {
          const fn = pendingInitResolve;
          pendingInitResolve = null;
          fn(m);
        }
        if (m.ok) {
          cachedInstructionFiles = listInstructionFiles(opts.workspace);
          if (!quiet) outLine(c.green(`✓ Created RUVO.md (${m.bytes} bytes).`));
        } else if (m.reason && !quiet) {
          outLine(c.yellow(m.reason));
        }
        if (!isOneShot && !activeRun && !awaitingPromptInput) showPrompt();
        return;
      }

      if (m.type === 'coder_checkpoints_list') {
        if (pendingCheckpointsResolve) {
          const fn = pendingCheckpointsResolve;
          pendingCheckpointsResolve = null;
          fn(m);
          if (!m.created && !m.rewound) return;
        }
        if (m.created && !quiet) {
          outLine(c.green(`✓ Saved ${m.created.id} (${m.created.label}, ${m.created.kind}, ${String(m.created.hash || '').slice(0, 7)})`));
        } else if (m.rewound?.ok && !quiet) {
          const r = m.rewound;
          const extra = r.removedAgentFiles?.length ? `; removed ${r.removedAgentFiles.length} agent file(s)` : '';
          const backup = r.safetyCheckpoint ? ` (safety backup: ${r.safetyCheckpoint.id})` : '';
          outLine(c.green(`✓ Rewound workspace to ${r.checkpoint.id} (${r.checkpoint.label}, ${String(r.checkpoint.hash || '').slice(0, 7)})${extra}${backup}`));
        }
        if (!isOneShot && !activeRun && !awaitingPromptInput) showPrompt();
        return;
      }

      if (m.type === 'bestof_progress') {
        uiSpinner.setPhase(`Best-of-${m.count || 2}…`);
        if (!quiet) outLine(c.cyan(`Running Best-of-${m.count || 2} isolated worktree attempts...`));
        emitStream('bestof_progress', m);
        return;
      }

      if (m.type === 'bestof_result') {
        uiSpinner.stop();
        if (pendingBestOfResolve) {
          const fn = pendingBestOfResolve;
          pendingBestOfResolve = null;
          fn(m);
        }
        if (!quiet) outLine(formatBestOfResult(m, { color }));
        emitStream('bestof_result', m);
        if (!isOneShot && !activeRun && !awaitingPromptInput) showPrompt();
        return;
      }

      if (m.type === 'agent_summary' && m.agent?.id) {
        const idx = knownAgents.findIndex((x) => x.id === m.agent.id);
        if (idx >= 0) knownAgents[idx] = m.agent;
        else knownAgents.push(m.agent);
      }

      if (m.type === 'agent_created' && !agentId) {
        agentId = m.id;
        if (m.model) { activeModel = m.model; usage.model = activeModel; resolveModelCtx(activeModel); }
        send({ type: 'coder_commands', id: agentId, workspace: opts.workspace });
        if (!quiet) outLine(c.dim(`Session: ${agentId}  (resume with: asc --resume ${agentId})`));
        emitStream('session', { agentId, model: activeModel, workspace: opts.workspace });
        if (!opts.selfCheck) send({ type: 'update_agent', id: agentId, patch: { selfCheck: false } });
        if (pendingUnaccepted.length > 0) {
          const toResend = pendingUnaccepted.map((p) => p.text);
          pendingUnaccepted = [];
          activeRun = true;
          sawRunning = false;
          uiSpinner.start('Thinking…');
          for (const t of toResend) sendUserPrompt(t, { sentWhileIdle: true });
        } else if (isOneShot && !opts.selfCheck) {
          activeRun = true;
          sawRunning = false;
          uiSpinner.start('Thinking…');
          sendUserPrompt(opts.prompt, { sentWhileIdle: true });
        } else if (!isOneShot && !activeRun) {
          showPrompt();
        }
        return;
      }

      if (m.type === 'toast') {
        if (m.level === 'error') {
          lastError = String(m.message || 'Server error');
          if (!quiet) printAbovePrompt(c.red(`Error: ${lastError}`), { isErr: true });
          else { planPanel.breakInPlace(); uiSpinner.stop(); finishStream(); }
          uiSpinner.stop();
          emitStream('error', { message: lastError });
          if (pendingInitResolve) { pendingInitResolve({ ok: false, reason: lastError }); pendingInitResolve = null; }
          if (pendingCheckpointsResolve) { pendingCheckpointsResolve(null); pendingCheckpointsResolve = null; }
          if (pendingBestOfResolve) { pendingBestOfResolve({ ok: false, error: lastError }); pendingBestOfResolve = null; }
          if (isOneShot && !agentId) cleanupAndExit(2);
          else if (!isOneShot && !activeRun && !awaitingPromptInput && !promptVisible) showPrompt();
          return;
        }
        if (m.message && !quiet && !isOneShot) {
          printAbovePrompt(c.dim(`  · ${m.message}`));
          if (!activeRun && !awaitingPromptInput && !pendingInitResolve && !promptVisible) showPrompt();
        }
        return;
      }

      if (!agentId) return;
      if (m.agentId && m.agentId !== agentId) return;
      if (m.agent && m.agent.id !== agentId) return;

      if (m.type === 'agent_full' && (opts.resume || switchingSession || reattaching)) {
        const wasReattach = reattaching;
        const hadPendingUser = pendingUnaccepted.length > 0;
        reattaching = false;
        switchingSession = false;
        applyAgentSummaryState(m.agent);
        currentPlan = m.agent?.plan || [];
        send({ type: 'coder_commands', id: agentId, workspace: opts.workspace });
        const histEvents = Array.isArray(m.agent?.events) ? m.agent.events : [];
        if (wasReattach) {
          const unseenUsers = [];
          for (const hev of histEvents) {
            if (hev.type === 'user' && hev.id && !seenUserEventIds.has(hev.id)) {
              seenUserEventIds.add(hev.id);
              unseenUsers.push(String(hev.content || '').trim());
            }
            if (hev.type === 'tool' && hev.id) seenTools.set(hev.id, `${hev.status}|${String(hev.result || '').length}`);
            if (hev.type === 'notice' && hev.id && hev.content) seenNotices.set(hev.id, hev.content);
          }
          pendingUnaccepted = pendingUnaccepted.filter((p) => !unseenUsers.some((u) => u === p.text.trim() || u.startsWith(p.text.trim())));
          printAbovePrompt(c.green(`✓ Reconnected to Ruvo (session ${agentId}).`));
          const lastFinalAsst = [...histEvents].reverse().find((e) => e?.type === 'assistant' && !e.streaming && stripToolStatusBlocks(e.content || ''));
          if (lastFinalAsst && !streamedEventText.has(lastFinalAsst.id)) {
            const visible = stripToolStatusBlocks(lastFinalAsst.content || '');
            lastAnswer = visible;
            lastAssistantEventId = lastFinalAsst.id;
            streamedEventText.set(lastFinalAsst.id, visible);
            recordUsageEvent(usage, lastFinalAsst);
            printAbovePrompt(`\n${c.white('●')} ${visible.replace(/\n/g, '\n  ')}`);
            emitStream('delta', { text: visible });
          }
          if (pendingUnaccepted.length > 0) {
            const toResend = pendingUnaccepted.map((p) => p.text);
            pendingUnaccepted = [];
            activeRun = true;
            sawRunning = false;
            uiSpinner.start('Thinking…');
            for (const t of toResend) sendUserPrompt(t, { sentWhileIdle: true });
          } else if (m.agent?.status === 'running') {
            activeRun = true;
            sawRunning = true;
            uiSpinner.start('Thinking…');
          } else if (activeRun) {
            const turnElapsedMs = turnStartedAt ? Math.max(0, Date.now() - turnStartedAt) : 0;
            turnStartedAt = 0;
            activeRun = false;
            sawRunning = false;
            clearStopTimers();
            uiSpinner.stop();
            finishStream();
            if (m.agent?.status === 'error') {
              oneShotOutcome = 1;
              if (!lastError) lastError = 'Agent ended with error';
            }
            if (isOneShot) { cleanupAndExit(oneShotOutcome); return; }
            if (!lastFinalAsst && !hadPendingUser && !quiet) {
              outLine(c.dim('  · Turn ended during disconnect; send a follow-up to continue.'));
            }
            if (!quiet) {
              if (isTTY) {
                outLine(`\n${formatTurnSummary({ elapsedMs: turnElapsedMs, outputTokens: usage.outputTokens, tokensPerSec: usage.lastTps, color })}\n`);
              } else {
                const { branch, dirtyCount } = readGitMeta(opts.workspace);
                outLine(formatStatusLine({ model: activeModel, agentId, branch, dirtyCount, usage, autoApprove: opts.autoApprove, permissionMode, think: opts.think, color }));
              }
            }
            showPrompt();
          } else if (!isOneShot && !promptVisible) {
            showPrompt();
          }
          return;
        }
        for (const hev of histEvents) {
          if (hev.type === 'user' && hev.id) seenUserEventIds.add(hev.id);
        }
        if (!quiet) outLine(c.dim(`Session: ${agentId}  (resumed · ${activeModel})`));
        emitStream('session', { agentId, model: activeModel, workspace: opts.workspace, resumed: true });
        if (isOneShot) {
          activeRun = true;
          sawRunning = false;
          uiSpinner.start('Thinking…');
          sendUserPrompt(opts.prompt, { sentWhileIdle: true });
        } else {
          showPrompt();
        }
        return;
      }

      if (m.type === 'plan') {
        currentPlan = m.plan || [];
        uiSpinner.pause();
        finishStream();
        if (tui) tui.setPlan(currentPlan);
        else if (!quiet) planPanel.update(currentPlan);
        emitStream('plan', { plan: currentPlan });
        return;
      }

      if (m.type === 'event_delta' && m.field === 'thinking') {
        uiSpinner.markThinking();
        if (!streamOpen && !opts.showThinking) uiSpinner.setPhase('Thinking…');
        if (opts.showThinking && !quiet) {
          planPanel.breakInPlace();
          uiSpinner.pause();
          if (!thinkOpen) { outWrite(c.dim('[thinking] ')); thinkOpen = true; }
          outWrite(c.dim(m.text || ''));
        }
        return;
      }

      if (m.type === 'event_delta' && m.field === 'output') {
        const chunk = String(m.text || '');
        if (chunk) {
          if (tui) tui.appendToolOutputDelta(m.eventId || 'live', chunk);
          else if (!quiet && isTTY) {
            planPanel.breakInPlace();
            uiSpinner.pause();
            if (!toolOutputOpen) { outWrite(c.dim('  │ ')); toolOutputOpen = true; }
            outWrite(c.dim(chunk.replace(/\n/g, '\n  │ ')));
          }
          emitStream('tool_output', { eventId: m.eventId, text: chunk });
        }
        return;
      }

      if (m.type === 'event_delta' && m.field === 'content') {
        const chunk = String(m.text || '');
        if (!chunk) return;
        uiSpinner.endThinking();
        if (m.eventId) streamedEventText.set(m.eventId, (streamedEventText.get(m.eventId) || '') + chunk);
        if (tui) {
          lastAnswer += chunk;
          tui.appendAssistantDelta(m.eventId || 'live', chunk);
          emitStream('delta', { text: chunk });
          return;
        }
        planPanel.breakInPlace();
        uiSpinner.pause();
        if (toolOutputOpen) { outWrite('\n'); toolOutputOpen = false; }
        if (thinkOpen) { outWrite('\n'); thinkOpen = false; }
        if (!streamOpen) {
          if (!quiet) outWrite(`\n${c.white('●')} `);
          streamOpen = true;
        }
        lastAnswer += chunk;
        if (!quiet) outWrite(chunk.replace(/\n/g, '\n  '));
        emitStream('delta', { text: chunk });
        return;
      }

      const ev = m.event;
      if (ev?.type === 'user' && m.type === 'event_add') {
        if (ev.id) seenUserEventIds.add(ev.id);
        const uText = String(ev.content || '').trim();
        const idx = pendingUnaccepted.findIndex((p) => uText === p.text.trim() || uText.startsWith(p.text.trim()));
        if (idx >= 0) pendingUnaccepted.splice(idx, 1);
        return;
      }
      if (ev?.type === 'tool') { handleToolEvent(ev); return; }
      if (ev?.type === 'hook') {
        const hk = ev.id || `${ev.event}|${ev.command}|${ev.exitCode}|${ev.durationMs}`;
        if (!seenHooks.has(hk)) {
          seenHooks.add(hk);
          planPanel.breakInPlace();
          uiSpinner.pause();
          finishStream();
          if (!quiet) outLine(formatHookResult(ev, { color }));
          emitStream('hook', { event: ev.event, file: ev.file || '', ...ev });
        }
        return;
      }
      if (ev?.type === 'question' && m.type === 'event_add') { planPanel.breakInPlace(); handleQuestion(ev); return; }
      if (ev?.type === 'notice' && (m.type === 'event_add' || m.type === 'event_update') && ev.content && seenNotices.get(ev.id) !== ev.content) {
        seenNotices.set(ev.id, ev.content);
        if (ev.receipt) {
          // Ruvo's own account of the turn (coderTurnReceipt), not the model's: headline, then what ran.
          printAbovePrompt(`  ${(ev.receiptOk ? c.green : c.yellow)(`${ev.receiptOk ? '✓' : '!'} ${ev.content}`)}`);
          for (const line of String(ev.details || '').split('\n').filter(Boolean)) printAbovePrompt(c.dim(`    ${line}`));
          emitStream('notice', { content: ev.content, details: ev.details || '', receipt: true, ok: !!ev.receiptOk });
          return;
        }
        printAbovePrompt(c.dim(`  · ${ev.content}`));
        emitStream('notice', { content: ev.content });
        if (activeRun && m.type === 'event_add' && /reviewing|checking/i.test(ev.content) && ev.content.endsWith('…')) {
          uiSpinner.setPhase('Reviewing…');
        }
        return;
      }
      if (ev?.type === 'error' && m.type === 'event_add' && ev.content) {
        planPanel.breakInPlace();
        uiSpinner.stop();
        finishStream();
        lastError = String(ev.content);
        if (!quiet) errLine(c.red(`✗ ${lastError}`));
        emitStream('error', { message: lastError });
        oneShotOutcome = 1;
        return;
      }
      if (ev?.type === 'assistant' && !ev.streaming) {
        if (ev.id) lastAssistantEventId = ev.id;
        recordUsageEvent(usage, ev);
        if (ev.stats) {
          const used = (Number(ev.stats.promptTokens) || 0) + (Number(ev.stats.cachedTokens) || 0);
          uiSpinner.updateStats({ ...ev.stats, usedTokens: used, ctxSize: ev.stats.ctxSize || usage.ctxSize });
        }
        finishStream();
        const visible = stripToolStatusBlocks(ev.content || '');
        if (visible && tui) {
          lastAnswer = visible;
          if (!stripToolStatusBlocks(streamedEventText.get(ev.id) || '')) emitStream('delta', { text: visible });
          tui.finalizeAssistant(ev.id || 'live', visible);
          streamedEventText.set(ev.id, visible);
        } else if (visible) {
          lastAnswer = visible;
          const prevStreamed = stripToolStatusBlocks(streamedEventText.get(ev.id) || '');
          if (!prevStreamed) {
            planPanel.breakInPlace();
            uiSpinner.pause();
            if (!quiet) outLine(`\n${c.white('●')} ${visible.replace(/\n/g, '\n  ')}`);
            emitStream('delta', { text: visible });
          } else if (visible !== prevStreamed) {
            planPanel.breakInPlace();
            uiSpinner.pause();
            if (visible.startsWith(prevStreamed)) {
              const suffix = visible.slice(prevStreamed.length).trim();
              if (suffix && !quiet) outLine(suffix.replace(/\n/g, '\n  '));
              if (suffix) emitStream('delta', { text: suffix });
            } else {
              if (!quiet) outLine(`\n${c.white('●')} ${visible.replace(/\n/g, '\n  ')}`);
              emitStream('delta', { text: visible });
            }
          }
          streamedEventText.set(ev.id, visible);
        }
      }

      if (m.type === 'agent_summary' && m.agent) {
        applyAgentSummaryState(m.agent);
        if (m.agent.status === 'running') {
          if (eofExitTimer) { clearTimeout(eofExitTimer); eofExitTimer = null; }
          if (queuedCount > 0) queuedCount = Math.max(0, queuedCount - 1);
          pendingUnaccepted = pendingUnaccepted.filter((p) => !p.sentWhileIdle);
          if (!activeRun || !turnStartedAt) turnStartedAt = Date.now();
          activeRun = true;
          sawRunning = true;
          uiSpinner.start('Thinking…');
        }
        if (activeRun && sawRunning && ['idle', 'error'].includes(m.agent.status)) {
          const turnElapsedMs = turnStartedAt ? Math.max(0, Date.now() - turnStartedAt) : 0;
          turnStartedAt = 0;
          activeRun = false;
          sawRunning = false;
          clearStopTimers();
          uiSpinner.stop();
          finishStream();
          planPanel.breakInPlace();
          if (m.agent.status === 'error') {
            oneShotOutcome = 1;
            if (!lastError) lastError = 'Agent ended with error';
          }
          if (isOneShot) {
            cleanupAndExit(oneShotOutcome);
          } else {
            if (!quiet) {
              if (isTTY) {
                outLine(`\n${formatTurnSummary({ elapsedMs: turnElapsedMs, outputTokens: usage.outputTokens, tokensPerSec: usage.lastTps, color })}\n`);
              } else {
                const { branch, dirtyCount } = readGitMeta(opts.workspace);
                outLine(formatStatusLine({ model: activeModel, agentId, branch, dirtyCount, usage, autoApprove: opts.autoApprove, permissionMode, think: opts.think, color }));
              }
            }
            if (stdinClosed) {
              const graceMs = queuedCount > 0 ? 250 : 50;
              eofExitTimer = setTimeout(() => {
                eofExitTimer = null;
                if (!exited && !activeRun && !awaitingPromptInput) cleanupAndExit(m.agent.status === 'error' ? 1 : 0);
              }, graceMs);
              eofExitTimer.unref?.();
            } else {
              queuedCount = 0;
              showPrompt();
            }
          }
        }
      }
    };

    function attachSocket(sock, { alreadyOpen = false } = {}) {
      sock.on('open', () => {
        if (sock !== ws || exited) return;
        connectedOnce = true;
        deadCtrlCAt = 0;
        startHeartbeat(sock);
      });
      sock.on('pong', () => {
        if (pongTimer) { clearTimeout(pongTimer); pongTimer = null; }
      });
      sock.on('ping', () => {
        if (pongTimer) { clearTimeout(pongTimer); pongTimer = null; }
      });
      sock.on('error', (e) => {
        if (sock !== ws || exited) return;
        if (!connectedOnce) {
          uiSpinner.stop();
          lastError = `WebSocket error: ${e.message}`;
          if (!quiet) errLine(c.red(lastError));
          cleanupAndExit(2);
          return;
        }
        handleDisconnect(e.message || 'socket error');
      });
      sock.on('close', (code) => {
        if (sock !== ws || exited) return;
        handleDisconnect(`code ${code}`);
      });
      sock.on('message', (raw) => {
        if (sock !== ws || exited) return;
        if (pongTimer) { clearTimeout(pongTimer); pongTimer = null; }
        onWsMessage(raw);
      });
      if (alreadyOpen) {
        connectedOnce = true;
        deadCtrlCAt = 0;
        startHeartbeat(sock);
      }
    }
    attachSocket(ws);

    function handleInterruptSignal({ viaTui = false } = {}) {
    const now = Date.now();
    if (!isSocketAlive()) {
      if (deadCtrlCAt && now - deadCtrlCAt < 5000) { cleanupAndExit(130); return; }
      deadCtrlCAt = now;
      uiSpinner.pause();
      errLine(c.yellow('\nConnection to Ruvo is disconnected; press Ctrl+C again to exit.'));
      return;
    }
    if (activeRun) {
      if (stopRequestedAt > 0 && !stopAcked && (now - stopRequestedAt >= stopAckTimeoutMs || deadCtrlCAt > 0)) {
        cleanupAndExit(130);
        return;
      }
      if (stopRequestedAt === 0) {
        stopRequestedAt = now;
        stopAcked = false;
        uiSpinner.setPhase('Stopping…');
        const delivered = send({ type: 'stop', id: agentId });
        if (!delivered) {
          deadCtrlCAt = now;
          uiSpinner.pause();
          errLine(c.yellow('\nCould not send stop (socket closed); press Ctrl+C again to exit.'));
          return;
        }
        outLine(c.yellow('\nStopping active task (press Ctrl+C twice when idle, or again if unresponsive, to quit)…'));
        if (stopAckTimer) clearTimeout(stopAckTimer);
        stopAckTimer = setTimeout(() => {
          stopAckTimer = null;
          if (!exited && activeRun && !stopAcked) {
            deadCtrlCAt = Date.now();
            uiSpinner.pause();
            errLine(c.yellow('\nStop not acknowledged by Ruvo; press Ctrl+C again to exit.'));
          }
        }, stopAckTimeoutMs);
        stopAckTimer.unref?.();
        return;
      }
      outLine(c.yellow('\nWaiting for Ruvo to acknowledge stop… press Ctrl+C again in a moment to exit.'));
      return;
    }
    if (now - lastSigInt < 2000) { cleanupAndExit(0); return; }
    lastSigInt = now;
    outLine(c.dim('\nPress Ctrl+C again or type /exit to quit.'));
    showPrompt();
    }

    async function submitUserLine(line) {
    appendHistory(historyFile, line);
    planPanel.breakInPlace();

    const sc = parseSlashCommand(line);
    if (sc) {
      if (sc.cmd === 'exit' || sc.cmd === 'quit') { cleanupAndExit(0); return; }
      if (sc.cmd === 'help') {
        outLine(helpText({ customCommands: cachedCommands.length ? cachedCommands : loadCustomCommands(opts.workspace) }));
        showPrompt();
        return;
      }
      if (sc.cmd === 'init') {
        send({ type: 'coder_init_ruvo_md', id: agentId, workspace: opts.workspace, force: /\b--force\b/i.test(sc.arg) });
        return;
      }
      if (sc.cmd === 'mode') {
        if (!sc.arg) {
          outLine(`Permission mode: ${c.bold(permissionMode)}  ${c.dim('(usage: /mode ask|accept-edits|plan|auto|cycle, or press Shift+Tab / Ctrl+G)')}`);
        } else if (sc.arg.toLowerCase() === 'cycle') {
          permissionMode = nextPermissionMode(permissionMode);
          opts.autoApprove = false;
          send({ type: 'update_agent', id: agentId, patch: { permissionMode } });
          outLine(`Permission mode: ${c.bold(permissionMode)}`);
        } else {
          const target = normalizePermissionMode(sc.arg, '');
          if (!target) {
            outLine(c.yellow('Usage: /mode ask | accept-edits | plan | auto'));
          } else {
            permissionMode = target;
            opts.autoApprove = target === 'auto';
            send({ type: 'update_agent', id: agentId, patch: { permissionMode } });
            outLine(`Permission mode: ${c.bold(permissionMode)}`);
          }
        }
        showPrompt();
        return;
      }
      if (sc.cmd === 'stop') {
        send({ type: 'stop', id: agentId });
        outLine(c.yellow('Stopping current task…'));
        showPrompt();
        return;
      }
      if (sc.cmd === 'finish') {
        send({ type: 'finish', id: agentId });
        outLine(c.dim('Finishing after current tool step…'));
        showPrompt();
        return;
      }
      if (sc.cmd === 'clear') {
        send({ type: 'clear_agent', id: agentId });
        outLine(c.dim('Cleared conversation.'));
        showPrompt();
        return;
      }
      if (sc.cmd === 'plan') { outLine(formatPlanPanel(currentPlan, { color })); showPrompt(); return; }
      if (sc.cmd === 'usage' || sc.cmd === 'cost') {
        const savings = serverSavings || estimateCloudSavings(usage);
        outLine(formatUsage(usage, { color, savings }));
        showPrompt();
        return;
      }
      if (sc.cmd === 'status') {
        const { branch, dirtyCount } = readGitMeta(opts.workspace);
        outLine(formatStatusLine({ model: activeModel, agentId, branch, dirtyCount, usage, autoApprove: opts.autoApprove, permissionMode, think: opts.think, color }));
        showPrompt();
        return;
      }
      if (sc.cmd === 'expand') {
        if (!toolHistory.length) { outLine(c.dim('(no tool calls recorded in this session yet)')); showPrompt(); return; }
        const offset = sc.arg ? Math.max(1, Number(sc.arg) || 1) : 1;
        const entry = toolHistory[toolHistory.length - offset];
        outLine(entry ? formatToolDetail(entry, { color }) : c.yellow(`No tool call #${offset} from end.`));
        showPrompt();
        return;
      }
      if (sc.cmd === 'resume') {
        const sessions = listCoderSessions(knownAgents);
        if (!sc.arg && activeTuiRef && sessions.length) {
          // Full-screen mode: the arrow-key picker (Enter attaches, Esc closes) instead of a printed list.
          activeTuiRef.openResumePicker(sessions);
          return;
        }
        if (!sc.arg) {
          outLine(formatSessionList(sessions, { currentId: agentId, color }));
          showPrompt();
          return;
        }
        const idx = /^\d+$/.test(sc.arg) ? Number(sc.arg) - 1 : -1;
        const target = idx >= 0
          ? sessions[idx]?.id
          : (sessions.find((s) => s.id === sc.arg || s.id.startsWith(sc.arg))?.id || sc.arg);
        if (!target) { outLine(c.yellow(`No session matching "${sc.arg}".`)); showPrompt(); return; }
        agentId = target;
        switchingSession = true;
        send({ type: 'get_agent', id: target });
        outLine(c.dim(`Attaching to session ${target}…`));
        return;
      }
      if (sc.cmd === 'compact') {
        if (activeRun) { outLine(c.yellow('Wait for the current turn to finish before compacting.')); showPrompt(); return; }
        outLine(c.dim('Compacting conversation…'));
        send({ type: 'compact_agent', id: agentId, focus: sc.arg });
        return;
      }
      if (sc.cmd === 'bestof') {
        if (activeRun) { outLine(c.yellow('Wait for the current turn to finish before running /bestof.')); showPrompt(); return; }
        const mBest = sc.arg.match(/^([23])\s+([\s\S]+)$/);
        if (!mBest) {
          outLine('Usage: /bestof <2|3> <prompt>');
          showPrompt();
          return;
        }
        const count = Number(mBest[1]);
        const subPrompt = mBest[2].trim();
        uiSpinner.start(`Best-of-${count}…`);
        await requestServerList(
          { type: 'coder_bestof', id: agentId, count, prompt: subPrompt },
          (fn) => { pendingBestOfResolve = fn; },
          opts.timeoutMin * 60000,
        );
        uiSpinner.stop();
        return;
      }
      if (sc.cmd === 'auto') {
        opts.autoApprove = !opts.autoApprove;
        permissionMode = opts.autoApprove ? 'auto' : 'ask';
        send({ type: 'update_agent', id: agentId, patch: { permissionMode } });
        outLine(`Auto-approve: ${opts.autoApprove ? c.yellow('ON') : c.green('OFF')}`);
        showPrompt();
        return;
      }
      if (sc.cmd === 'selfcheck') {
        opts.selfCheck = !opts.selfCheck;
        send({ type: 'update_agent', id: agentId, patch: { selfCheck: opts.selfCheck } });
        outLine(`Self-check: ${opts.selfCheck ? 'ON' : 'OFF (fast)'}`);
        showPrompt();
        return;
      }
      if (sc.cmd === 'think') {
        if (!['auto', 'on', 'off'].includes(sc.arg)) { outLine('Usage: /think auto|on|off'); }
        else { opts.think = sc.arg; send({ type: 'update_agent', id: agentId, patch: { think: sc.arg } }); outLine(`Think: ${sc.arg}`); }
        showPrompt();
        return;
      }
      if (sc.cmd === 'effort') {
        const v = sc.arg.toLowerCase();
        if (!['low', 'medium', 'high', 'auto'].includes(v)) {
          outLine('Usage: /effort low|medium|high|auto');
        } else {
          send({ type: 'update_agent', id: agentId, patch: { effort: v === 'auto' ? '' : v } });
          outLine(`Effort: ${v}`);
        }
        showPrompt();
        return;
      }
      if (sc.cmd === 'ctx') {
        const v = sc.arg.toLowerCase();
        if (v === 'auto') {
          send({ type: 'update_agent', id: agentId, patch: { numCtx: 0 } });
          outLine('Context size: auto');
        } else if (/^\d+$/.test(v) && Number(v) >= 1024) {
          send({ type: 'update_agent', id: agentId, patch: { numCtx: Number(v) } });
          outLine(`Context size requested: ${v} tokens`);
        } else {
          outLine('Usage: /ctx auto|<tokens>=1024+');
        }
        showPrompt();
        return;
      }
      if (sc.cmd === 'budget') {
        const v = sc.arg.toLowerCase();
        if (v === 'off' || v === '0') {
          send({ type: 'update_agent', id: agentId, patch: { workBudget: 0 } });
          outLine('Work budget: off');
        } else if (/^\d+(?:\.\d+)?$/.test(v) && Number(v) > 0) {
          send({ type: 'update_agent', id: agentId, patch: { workBudget: Number(v) } });
          outLine(`Work budget: ${v} minutes`);
        } else {
          outLine('Usage: /budget <minutes>|off');
        }
        showPrompt();
        return;
      }
      if (sc.cmd === 'retry') {
        if (activeRun) { outLine(c.yellow('Wait for the current turn to finish before retrying.')); showPrompt(); return; }
        sawRunning = false;
        activeRun = true;
        lastAnswer = '';
        uiSpinner.start('Retrying…');
        if (sc.arg) {
          const target = pickModelChoice(availableModels, sc.arg) || sc.arg;
          activeModel = target;
          usage.model = target;
          resolveModelCtx(target);
          send({ type: 'switch_model_retry', id: agentId, model: target });
        } else {
          send({ type: 'retry', id: agentId });
        }
        return;
      }
      if (sc.cmd === 'compare') {
        if (!sc.arg) { outLine('Usage: /compare <model>'); showPrompt(); return; }
        if (!lastAssistantEventId) { outLine(c.yellow('No assistant answer to compare yet.')); showPrompt(); return; }
        const target = pickModelChoice(availableModels, sc.arg) || sc.arg;
        send({ type: 'compare_run', id: agentId, eventId: lastAssistantEventId, model: target });
        outLine(c.dim(`Comparing answer with ${target}…`));
        showPrompt();
        return;
      }
      if (sc.cmd === 'feedback') {
        const mFb = sc.arg.match(/^(good|up|bad|down)(?:\s+([\s\S]+))?$/i);
        if (!mFb) { outLine('Usage: /feedback <good|bad> [note]'); showPrompt(); return; }
        if (!lastAssistantEventId) { outLine(c.yellow('No assistant answer to rate yet.')); showPrompt(); return; }
        const rating = /good|up/i.test(mFb[1]) ? 'up' : 'down';
        send({ type: 'rate', id: agentId, eventId: lastAssistantEventId, rating, note: (mFb[2] || '').trim(), kind: 'answer' });
        outLine(c.dim(`Recorded ${rating} feedback.`));
        showPrompt();
        return;
      }
      if (sc.cmd === 'models') {
        outLine(formatModelPicker(availableModels, { activeModel, color }));
        showPrompt();
        return;
      }
      if (sc.cmd === 'model') {
        const toolModels = availableModels.filter((m) => m.tools);
        if (!sc.arg && activeTuiRef && toolModels.length) {
          // Full-screen mode: the arrow-key picker (type to filter, Enter switches, Esc keeps) instead of a
          // 50-line printed list the person had to scroll back through (2026-12-16).
          activeTuiRef.openModelPicker(toolModels);
          return;
        }
        if (!sc.arg) {
          outLine(`Active model: ${c.bold(activeModel)}`);
          const picker = formatModelPicker(availableModels, { activeModel, color });
          outLine(picker);
          if (availableModels.some((m) => m.tools)) {
            awaitingPromptInput = true;
            try {
              const ans = (await askLine(c.cyan('Pick model (# or name, Enter to keep): '))).trim();
              if (ans) {
                const picked = pickModelChoice(availableModels, ans);
                if (!picked) outLine(c.yellow(`No tool-capable model matching "${ans}".`));
                else {
                  activeModel = picked;
                  usage.model = activeModel;
                  resolveModelCtx(activeModel);
                  send({ type: 'update_agent', id: agentId, patch: { model: activeModel } });
                  outLine(c.green(`Switched model to ${activeModel}`));
                }
              }
            } finally {
              awaitingPromptInput = false;
            }
          }
        } else {
          const resolved = pickModelChoice(availableModels, sc.arg) || sc.arg;
          activeModel = resolved;
          usage.model = activeModel;
          resolveModelCtx(activeModel);
          send({ type: 'update_agent', id: agentId, patch: { model: activeModel } });
          outLine(c.green(`Switched model to ${activeModel}`));
        }
        showPrompt();
        return;
      }
      if (sc.cmd === 'diff') {
        try {
          const targetArgs = sc.arg ? ['--', sc.arg] : [];
          const st = execFileSync('git', ['status', '--short', ...targetArgs], { cwd: opts.workspace }).toString().trim();
          const stat = execFileSync('git', ['diff', '--stat', ...targetArgs], { cwd: opts.workspace }).toString().trim();
          const patch = execFileSync('git', ['diff', ...targetArgs], { cwd: opts.workspace }).toString();
          const colored = formatColorDiff(patch, { color });
          outLine([st || '(clean working tree)', stat, colored].filter(Boolean).join('\n\n'));
        } catch { outLine('(not a git repository)'); }
        showPrompt();
        return;
      }
      if (sc.cmd === 'checkpoint') {
        send({ type: 'coder_checkpoint', id: agentId, label: sc.arg || 'manual' });
        return;
      }
      if (sc.cmd === 'rewind') {
        if (sc.arg && sc.arg !== 'list') {
          send({ type: 'coder_rewind', id: agentId, targetId: sc.arg });
          return;
        }
        const cpRes = await requestServerList(
          { type: 'coder_checkpoints', id: agentId },
          (fn) => { pendingCheckpointsResolve = fn; },
        );
        const list = Array.isArray(cpRes?.checkpoints) ? cpRes.checkpoints : [];
        outLine(formatCheckpointList(list, { color }));
        if (sc.arg === 'list' || !list.length) {
          showPrompt();
          return;
        }
        let choice = '';
        awaitingPromptInput = true;
        try {
          choice = (await askLine(c.cyan('Rewind to (# or id, Enter to cancel): '))).trim();
        } finally {
          awaitingPromptInput = false;
        }
        if (!choice) {
          outLine(c.dim('Rewind cancelled.'));
          showPrompt();
          return;
        }
        send({ type: 'coder_rewind', id: agentId, targetId: choice });
        return;
      }
      if (sc.cmd === 'test') {
        let cmd = '';
        try {
          const pkgPath = path.join(opts.workspace, 'package.json');
          if (fs.existsSync(pkgPath)) {
            const scripts = JSON.parse(fs.readFileSync(pkgPath, 'utf8')).scripts || {};
            if (scripts.test) cmd = 'npm test';
          }
          if (!cmd && (fs.existsSync(path.join(opts.workspace, 'pyproject.toml')) || fs.existsSync(path.join(opts.workspace, 'pytest.ini')))) cmd = 'pytest';
          if (!cmd && fs.existsSync(path.join(opts.workspace, 'Cargo.toml'))) cmd = 'cargo test';
          if (!cmd && fs.existsSync(path.join(opts.workspace, 'go.mod'))) cmd = 'go test ./...';
          if (!cmd && fs.readdirSync(opts.workspace).some((f) => /\.test\.[cm]?js$/i.test(f))) cmd = 'node --test';
        } catch { /* fallback detection error ignored */ }
        if (!cmd) { outLine(c.yellow('No test command detected in this workspace.')); showPrompt(); return; }
        outLine(c.dim(`Running ${cmd}…`));
        try {
          const out = execFileSync(cmd, { cwd: opts.workspace, shell: true, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
          outLine(out.trim());
          outLine(c.green('✓ Tests passed'));
        } catch (e) {
          const out = `${e.stdout || ''}\n${e.stderr || ''}`.trim();
          if (out) outLine(out);
          outLine(c.red('✗ Tests failed'));
        }
        showPrompt();
        return;
      }
      if (sc.cmd === 'undo') {
        if (!sc.arg) {
          try {
            const st = execFileSync('git', ['status', '--short'], { cwd: opts.workspace }).toString().trim();
            outLine(st ? `Changed files:\n${st}\nUsage: /undo <file>` : '(clean working tree) Usage: /undo <file>');
          } catch { outLine('Usage: /undo <file>'); }
          showPrompt();
          return;
        }
        try {
          execFileSync('git', ['checkout', '--', sc.arg], { cwd: opts.workspace, stdio: ['ignore', 'pipe', 'pipe'] });
          outLine(c.green(`✓ Restored ${sc.arg} from git HEAD`));
        } catch (e) {
          outLine(c.red(`Could not restore ${sc.arg}: ${String(e.stderr || e.message).trim()}`));
        }
        showPrompt();
        return;
      }

      const allCustom = [...cachedCommands, ...loadCustomCommands(opts.workspace)];
      const customCmd = allCustom.find((cc) => cc.cmd === sc.cmd);
      if (customCmd) {
        if (eofExitTimer) { clearTimeout(eofExitTimer); eofExitTimer = null; }
        const wasIdle = !activeRun;
        if (activeRun) {
          queuedCount++;
          outLine(c.yellow('Queued custom command for the running agent…'));
        } else {
          sawRunning = false;
          lastAnswer = '';
          uiSpinner.start(`Running /${sc.cmd}…`);
        }
        activeRun = true;
        sendUserPrompt(line, { sentWhileIdle: wasIdle });
        return;
      }

      outLine(c.yellow(`Unknown command /${sc.cmd}. Type /help.`));
      showPrompt();
      return;
    }

    if (eofExitTimer) { clearTimeout(eofExitTimer); eofExitTimer = null; }
    const wasIdle = !activeRun;
    if (activeRun) {
      queuedCount++;
      outLine(c.yellow('Queued message for the running agent…'));
    } else {
      sawRunning = false;
      lastAnswer = '';
      uiSpinner.start('Thinking…');
    }
    activeRun = true;
    sendUserPrompt(line, { sentWhileIdle: wasIdle });
    }

    if (rl) {
      if (isTTY) {
        menuSelectedMoved = false;
        const refreshPickerMenu = () => {
          if (activeRun || awaitingPromptInput || !promptVisible || stdinClosed || exited) return;
          const cur = String(rl.line || '');
          if (cur.startsWith('/') && !/\s/.test(cur)) {
            const items = completeSlashWithDescriptions(cur, { workspace: opts.workspace, customCommands: cachedCommands });
            menuState = items.length ? { kind: 'cmd', items, selected: 0, inputLine: cur } : null;
          } else {
            const at = cur.match(/@([^\s]*)$/);
            if (at) {
              const files = listWorkspaceFiles(opts.workspace, { maxFiles: 120, query: at[1] || '' });
              const items = files.slice(0, 15).map((f) => ({ name: `@${f}`, desc: '' }));
              menuState = items.length ? { kind: 'file', items, selected: 0, inputLine: cur } : null;
            } else {
              menuState = null;
            }
          }
          menuSelectedMoved = false;
          renderInputChrome();
        };

        readline.emitKeypressEvents(stdin, rl);
        stdin.on('keypress', (_str, key) => {
          if (key?.name === 'escape') {
            if (pendingResolveLine && awaitingPromptInput) {
              outWrite('\n');
              pendingResolveLine('3');
              return;
            }
            if (menuState && !activeRun && !awaitingPromptInput) {
              menuState = null;
              menuSelectedMoved = false;
              renderInputChrome();
              return;
            }
            if (activeRun && !awaitingPromptInput && agentId) {
              uiSpinner.setPhase('Interrupting…');
              send({ type: 'stop', id: agentId });
              if (!quiet) outLine(c.yellow('\nInterrupting turn (Esc)…'));
              return;
            }
          }
          if (key?.ctrl && key?.name === 'o' && !awaitingPromptInput) {
            if (typeof rl.line === 'string' && rl.line.includes('\x0f')) {
              rl.line = rl.line.replace(/\x0f/g, '');
              rl.cursor = Math.min(rl.cursor, rl.line.length);
            }
            lastToolExpanded = !lastToolExpanded;
            if (toolHistory.length) {
              printAbovePrompt(formatToolCall(toolHistory.at(-1), { color, expanded: lastToolExpanded }));
            } else {
              printAbovePrompt(c.dim('(no tool output to expand yet)'));
            }
            return;
          }
          if (!awaitingPromptInput && ((key?.name === 'tab' && key?.shift) || (key?.ctrl && key?.name === 'g'))) {
            if (key?.ctrl && key?.name === 'g' && typeof rl.line === 'string' && rl.line.includes('\x07')) {
              rl.line = rl.line.replace(/\x07/g, '');
              rl.cursor = Math.min(rl.cursor, rl.line.length);
            }
            permissionMode = nextPermissionMode(permissionMode);
            opts.autoApprove = false;
            if (agentId) send({ type: 'update_agent', id: agentId, patch: { permissionMode } });
            if (!quiet) {
              if (!activeRun && promptVisible) renderInputChrome();
              else printAbovePrompt(`${c.cyan('Permission mode:')} ${c.bold(permissionMode)}`);
            }
            return;
          }
          if ((key?.name === 'up' || key?.name === 'down') && menuState?.items?.length && !activeRun && !awaitingPromptInput && promptVisible) {
            const len = menuState.items.length;
            rl.line = menuState.inputLine;
            rl.cursor = menuState.inputLine.length;
            menuState.selected = (menuState.selected + (key.name === 'down' ? 1 : -1) + len) % len;
            menuSelectedMoved = true;
            renderInputChrome();
            return;
          }
          if (key?.name === 'tab' && !key?.shift && !key?.ctrl && !activeRun && !awaitingPromptInput) {
            const rawCur = String(rl.line || '');
            const curLine = rawCur.replace(/\t+$/, '');
            if (menuState?.items?.length && (menuSelectedMoved || menuState.kind === 'file')) {
              const pick = menuState.items[menuState.selected]?.name || '';
              if (pick) {
                const updated = menuState.kind === 'cmd' ? `${pick} ` : menuState.inputLine.replace(/@[^\s]*$/, `${pick} `);
                rl.line = updated;
                rl.cursor = updated.length;
                menuState = null;
                menuSelectedMoved = false;
                renderInputChrome();
              }
              return;
            }
            if (curLine.startsWith('/') && !/\s/.test(curLine)) {
              if (rawCur !== curLine) {
                rl.line = curLine;
                rl.cursor = curLine.length;
              }
              const items = completeSlashWithDescriptions(curLine, { workspace: opts.workspace, customCommands: cachedCommands });
              if (items.length > 1) {
                menuState = { kind: 'cmd', items, selected: 0, inputLine: curLine };
                renderInputChrome();
              } else if (items.length === 1) {
                rl.line = `${items[0].name} `;
                rl.cursor = rl.line.length;
                menuState = null;
                renderInputChrome();
              }
              return;
            }
            setImmediate(refreshPickerMenu);
            return;
          }
          if (key?.name === 'return' || key?.name === 'enter') return;
          if (!activeRun && !awaitingPromptInput && promptVisible) {
            setImmediate(refreshPickerMenu);
          }
        });
      }

      rl.on('line', async (rawLine) => {
        if (pendingResolveLine) {
          pendingResolveLine(rawLine);
          return;
        }
        if (awaitingPromptInput) return;

        let effectiveLine = rawLine;
        const rawTrim = String(rawLine || '').trim();
        if (isTTY && menuState?.items?.length && String(rawLine || '') === menuState.inputLine
          && (menuSelectedMoved || menuState.kind === 'file' || (menuState.kind === 'cmd' && !menuState.items.some((x) => x.name === rawTrim)))) {
          const pick = menuState.items[menuState.selected]?.name;
          if (pick) {
            effectiveLine = menuState.kind === 'cmd' ? pick : String(rawLine || '').replace(/@[^\s]*$/, pick);
          }
        }
        menuState = null;

        const bufRes = multiBuf.push(effectiveLine);
        if (!bufRes.ready) {
          if (isTTY && !quiet) {
            const w = boxWidth();
            outWrite(`\x1b[1A\r\x1b[4C${renderInputRow(effectiveLine, false, w)}\n\r\x1b[J`);
            boxRowsAbove += 1;
            belowBoxRows = 0;
            rl.setPrompt(`${c.gray('│ ')}${c.dim('… ')}`);
            rl.prompt();
            promptVisible = true;
            renderInputChrome();
          } else {
            rl.setPrompt(c.dim(bufRes.prompt));
            rl.prompt();
            promptVisible = true;
          }
          return;
        }
        if (isTTY && !quiet && (belowBoxRows > 0 || boxTopPrinted || boxRowsAbove > 0)) {
          // rl.on('line') fires after Enter moved cursor down 1 row past boxRowsAbove, so move up boxRowsAbove + 1 to erase ╭─...─╮ too.
          outWrite(boxRowsAbove > 0 ? `\r\x1b[${boxRowsAbove + 1}A\x1b[J` : '\r\x1b[J');
          belowBoxRows = 0;
          boxRowsAbove = 0;
          boxTopPrinted = false;
          if (bufRes.text.trim()) outLine(`${c.bold(c.cyan('❯'))} ${bufRes.text.trim().replace(/\n/g, '\n  ')}`);
        }
        promptVisible = false;
        rl.setPrompt(c.bold(c.cyan('❯ ')));
        const line = bufRes.text.trim();
        if (!line) { showPrompt(); return; }
        await submitUserLine(line);
      });

      rl.on('SIGINT', () => {
        handleInterruptSignal();
      });

      rl.on('close', () => {
        stdinClosed = true;
        if (exited || activeRun || awaitingPromptInput || queuedCount > 0) return;
        cleanupAndExit(0);
      });
    } else {
      process.on('SIGINT', () => {
        if (agentId) send({ type: 'stop', id: agentId });
        cleanupAndExit(1);
      });
    }
  });
}

export function isDirectCliInvocation(metaUrl = import.meta.url, argv1 = process.argv[1], platform = process.platform) {
  if (!argv1) return false;
  const norm = (p) => {
    let real;
    try { real = fs.realpathSync(p); } catch { /* fallback if path cannot be resolved */ real = path.resolve(p); }
    return platform === 'win32' ? real.toLowerCase() : real;
  };
  return norm(fileURLToPath(metaUrl)) === norm(path.resolve(argv1));
}

if (isDirectCliInvocation()) {
  const code = await runCli(process.argv.slice(2));
  process.exit(code);
}
