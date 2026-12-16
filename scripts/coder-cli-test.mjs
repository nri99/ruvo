// Unit, negative, and mock-WebSocket integration tests for scripts/coder-cli.mjs and scripts/coder-cli-ui.mjs.
// Zero live server or GPU required; exercises all CLI UX, approval, multi-line, resume, JSON, and error paths.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
import {
  appendHistory,
  completeCliInput,
  completeSlashWithDescriptions,
  createBusySpinner,
  createCheckpoint,
  createMultiLineBuffer,
  createPlanPanel,
  createUsageTracker,
  defaultHistoryFile,
  draftRuvoMd,
  estimateCloudSavings,
  expandCustomCommand,
  extractInlineDiff,
  findLatestWorkspaceSession,
  formatApprovalBox,
  formatBanner,
  formatBestOfResult,
  formatBusyStatus,
  formatCheckpointList,
  formatCommandCompletions,
  formatConnectionError,
  formatContextMeter,
  formatDiffBlock,
  formatHintLine,
  formatHookResult,
  formatInputBox,
  formatJsonEvent,
  formatModelPicker,
  formatPickerMenu,
  formatPlan,
  formatPlanPanel,
  formatSessionList,
  formatStatusLine,
  formatToolCall,
  formatToolDetail,
  formatTurnSummary,
  formatUsage,
  helpText,
  initRuvoMd,
  isDirectCliInvocation,
  listCheckpoints,
  listCoderSessions,
  listInstructionFiles,
  loadCustomCommands,
  loadHistory,
  loadHooks,
  nextPermissionMode,
  normalizePermissionMode,
  parseCliArgs,
  parseSlashCommand,
  pickModelChoice,
  projectNotes,
  recordAgentCreatedFile,
  recordUsageEvent,
  rewindCheckpoint,
  runCli,
  runHooks,
  shouldUseColor,
  SPINNER_VERBS,
  stripAnsi,
  stripToolStatusBlocks,
} from './coder-cli.mjs';

let failed = 0;
const check = (name, ok, info = '') => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : ` (${info})`}`);
  if (!ok) failed++;
};

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'coder-cli-test-'));
const prevCpDir = process.env.RUVO_CHECKPOINT_DIR;
const prevHistEnv = process.env.RUVO_CODER_HISTORY;
process.env.RUVO_CHECKPOINT_DIR = path.join(tmp, 'cp-store');
const testEnvHist = path.join(tmp, 'default-hist');
process.env.RUVO_CODER_HISTORY = testEnvHist;

try {
  // 1. parseCliArgs flags & positional prompt (preserving existing CLI behavior)
  const p1 = parseCliArgs(['-m', 'Qwen3.5-9B-IQ4_XS', '-w', '.', '--auto', '--think', 'off', '--no-selfcheck', '--keep', '--resume', 'abc123', '--no-color', '-p', 'Fix bug']);
  check('parseCliArgs parses all CLI options cleanly',
    p1.model === 'Qwen3.5-9B-IQ4_XS'
    && p1.autoApprove === true
    && p1.think === 'off'
    && p1.selfCheck === false
    && p1.keep === true
    && p1.resume === 'abc123'
    && p1.color === false
    && p1.prompt === 'Fix bug'
    && path.isAbsolute(p1.workspace),
    JSON.stringify(p1));

  const p2 = parseCliArgs(['Refactor', 'utils.js']);
  check('parseCliArgs joins positional prompt words', p2.prompt === 'Refactor utils.js' && p2.autoApprove === false && p2.selfCheck === true);

  const p3 = parseCliArgs(['--json', '--stream-json', '--port', '4888', '-p', 'Test']);
  check('parseCliArgs parses --json, --stream-json, and --port',
    p3.json === true && p3.streamJson === true && p3.port === 4888 && p3.color === false, JSON.stringify(p3));

  // 2. parseSlashCommand
  check('parseSlashCommand parses commands and skips normal prompts',
    parseSlashCommand('/model Qwen3.5-9B')?.cmd === 'model'
    && parseSlashCommand('/model Qwen3.5-9B')?.arg === 'Qwen3.5-9B'
    && parseSlashCommand('/resume 2')?.cmd === 'resume'
    && parseSlashCommand('/resume 2')?.arg === '2'
    && parseSlashCommand('/usage')?.cmd === 'usage'
    && parseSlashCommand('/cost')?.cmd === 'cost'
    && parseSlashCommand('/compact auth')?.arg === 'auth'
    && parseSlashCommand('/expand 1')?.arg === '1'
    && parseSlashCommand('/exit')?.cmd === 'exit'
    && parseSlashCommand('fix invoice.js') === null);

  // 3. shouldUseColor (TTY, NO_COLOR, dumb, --json, --color)
  check('shouldUseColor handles TTY, non-TTY, NO_COLOR, TERM=dumb, --json, and --color',
    shouldUseColor({ argv: [], env: {}, isTTY: true }) === true
    && shouldUseColor({ argv: [], env: {}, isTTY: false }) === false
    && shouldUseColor({ argv: [], env: { NO_COLOR: '1' }, isTTY: true }) === false
    && shouldUseColor({ argv: [], env: { TERM: 'dumb' }, isTTY: true }) === false
    && shouldUseColor({ argv: ['--json'], env: { FORCE_COLOR: '1' }, isTTY: true }) === false
    && shouldUseColor({ argv: ['--stream-json'], env: {}, isTTY: true }) === false
    && shouldUseColor({ argv: ['--color'], env: {}, isTTY: false }) === true);

  // 4. formatBanner (local/cloud, truncation, session id, no color)
  const bLocal = stripAnsi(formatBanner({ version: '0.29.0', model: 'Qwen3.5-9B-IQ4_XS', workspace: 'C:\\demo', branch: 'main', dirtyCount: 2, autoApprove: true, port: 4778, selfCheck: false, sessionId: 'ag1234', color: true }));
  const bCloud = formatBanner({ version: '0.29.0', model: 'cloud:chatgpt/gpt-6.1-terra', workspace: '/app/very/long/nested/workspace/directory/path/here', branch: 'feat', dirtyCount: 0, autoApprove: false, port: 4778, selfCheck: true, color: false });
  check('formatBanner renders Claude-style compact welcome box with local/cloud badges, git metadata, session id, and respects color: false',
    bLocal.includes('✻ Welcome to Ruvo Coder!') && bLocal.includes('/help for help') && bLocal.includes('cwd:') && bLocal.includes('local · free · private') && bLocal.includes('main *2') && bLocal.includes('auto-approve ON') && bLocal.includes('id: ag1234')
    && bCloud.includes('(cloud)') && bCloud.includes('feat clean') && bCloud.includes('...') && !/\x1b\[/.test(bCloud),
    bLocal);

  // 5. formatToolCall + inline bg-colored numbered diff + formatToolDetail
  const tRead = formatToolCall({ name: 'read_file', status: 'done', args: { path: 'invoice.js' }, result: 'File: invoice.js\nexport function calc() {}' }, { color: false });
  const tEdit = formatToolCall({ name: 'edit_file', status: 'done', args: { path: 'invoice.js' }, result: 'Edited invoice.js (+1 -1 lines)\nDiff preview (L4):\n- 4| return a;\n+ 4| return b;' }, { color: false });
  const tEditColored = formatToolCall({ name: 'edit_file', status: 'done', args: { path: 'invoice.js' }, result: 'Edited invoice.js (+1 -1 lines)\nDiff preview (L4):\n- 4| return a;\n+ 4| return b;' }, { color: true });
  const tCmd = formatToolCall({ name: 'run_command', status: 'error', args: { command: 'node invoice.test.mjs' }, result: '[exit code 1]\nAssertionError' }, { color: false });
  check('formatToolCall renders ● Read/Edit/Bash bullets, numbered bg-colored diff, and ⎿ error preview',
    tRead.startsWith('● Read(invoice.js)') && tRead.includes('⎿  export function calc() {}')
    && tEdit.startsWith('● Edit(invoice.js)') && tEdit.includes('4 - return a;') && tEdit.includes('4 + return b;')
    && /\x1b\[48;5;52m/.test(tEditColored) && /\x1b\[48;5;22m/.test(tEditColored)
    && tCmd.startsWith('● Bash(node invoice.test.mjs)'),
    [tRead, tEdit, tCmd].join(' | '));

  const manyDiffs = `Edited big.js (+15 -1 lines)\nDiff preview (L1):\n${Array.from({ length: 14 }, (_, i) => `+ ${i + 1}| line ${i + 1}`).join('\n')}`;
  const diffExtract = extractInlineDiff(manyDiffs, 8);
  const tBigEdit = formatToolCall({ name: 'edit_file', status: 'done', args: { path: 'big.js' }, result: manyDiffs }, { color: false });
  check('extractInlineDiff & formatToolCall collapse long diffs with ctrl+o expand hint',
    diffExtract.lines.length === 8 && diffExtract.hiddenCount === 6 && tBigEdit.includes('… +6 lines (ctrl+o to expand)'), tBigEdit);

  const detail = formatToolDetail({ name: 'edit_file', args: { path: 'a.js' }, result: 'line1\n+ added\n- removed' }, { color: false });
  check('formatToolDetail shows full tool args and body',
    detail.includes('edit_file({"path":"a.js"})') && detail.includes('+ added') && detail.includes('- removed'));

  // 6. formatPlan & formatApprovalBox
  const planTxt = formatPlan([{ step: 'Read bug', status: 'done' }, { step: 'Run tests', status: 'in_progress' }], { color: false });
  const appTxt = formatApprovalBox({ name: 'run_command', args: { command: 'npm test' }, approval: 'Run npm test' }, { color: false });
  check('formatPlan & formatApprovalBox render Update Todos and bordered numbered approval choices',
    planTxt.includes('● Update Todos') && planTxt.includes('☒ Read bug') && planTxt.includes('☐ Run tests')
    && appTxt.includes('Allow Bash?') && appTxt.includes('1. Yes') && appTxt.includes('2. Yes, and don\'t ask again') && appTxt.includes('3. No, and tell Ruvo what to do differently (esc)'),
    `${planTxt}\n${appTxt}`);

  // 7. formatConnectionError
  const connWin = formatConnectionError({ base: 'http://127.0.0.1:4777', err: Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' }), platform: 'win32' });
  const connAuth = formatConnectionError({ base: 'http://127.0.0.1:4777', status: 401 });
  check('formatConnectionError gives start command on ECONNREFUSED and auth hint on 401',
    connWin.includes('npm start') && connWin.includes('start.bat') && connWin.includes('ECONNREFUSED')
    && connAuth.includes('HTTP 401') && connAuth.includes('initial-password.txt'));

  // 8. Busy spinner & status formatting (TTY vs non-TTY safety)
  const busyTxt = formatBusyStatus({ frame: 1, phase: 'Running Read…', elapsedMs: 65000, promptTokens: 1200, outputTokens: 250, tokensPerSec: 18.4, color: false, ascii: true });
  const busyStarTxt = formatBusyStatus({ frame: 0, phase: 'Thinking…', elapsedMs: 12400, outputTokens: 1200, color: false, ascii: false });
  const busyRotated = formatBusyStatus({ frame: 16, phase: 'Thinking…', elapsedMs: 12400, outputTokens: 1200, color: false, ascii: false });
  check('formatBusyStatus formats Claude-style star spinner, elapsed time, ↓ tokens, rotating verbs, tok/s, and esc hint',
    busyTxt.startsWith('+ Running Read…') && busyTxt.includes('1m 05s') && busyTxt.includes('↓ 250 tokens') && busyTxt.includes('18.4 tok/s') && busyTxt.includes('esc to interrupt')
    && busyStarTxt.startsWith('✻ Thinking… (12s · ↓ 1.2k tokens · esc to interrupt)')
    && busyRotated.includes(SPINNER_VERBS[1]),
    `${busyTxt} || ${busyStarTxt} || ${busyRotated}`);

  const nonTtyWrites = [];
  const nonTtySpin = createBusySpinner({ write: (s) => nonTtyWrites.push(s), isTTY: false });
  nonTtySpin.start('Thinking…');
  nonTtySpin.setPhase('Editing…');
  nonTtySpin.pause();
  nonTtySpin.stop();
  check('createBusySpinner emits zero \\r control sequences when isTTY=false', nonTtyWrites.length === 0 && !nonTtySpin.isActive());

  const ttyWrites = [];
  let fakeNow = 1000;
  const ttySpin = createBusySpinner({ write: (s) => ttyWrites.push(s), isTTY: true, color: false, ascii: true, intervalMs: 5000, now: () => fakeNow });
  ttySpin.start('Thinking…');
  fakeNow = 2500;
  ttySpin.updateStats({ promptTokens: 500, outputTokens: 40, tokensPerSec: 22.5 });
  ttySpin.setPhase('Streaming…');
  ttySpin.stop();
  check('createBusySpinner renders updates and clears line on stop when isTTY=true',
    ttyWrites.some((w) => w.includes('Thinking…')) && ttyWrites.some((w) => w.includes('22.5 tok/s')) && ttyWrites.at(-1) === '\r\x1b[2K',
    JSON.stringify(ttyWrites));

  const pauseWrites = [];
  const pauseSpin = createBusySpinner({ write: (s) => pauseWrites.push(s), isTTY: true, color: false, ascii: true, intervalMs: 20, now: () => fakeNow });
  pauseSpin.start('Working…');
  pauseSpin.pause();
  const countAtPause = pauseWrites.length;
  await new Promise((r) => setTimeout(r, 85));
  const countAfterWait = pauseWrites.length;
  pauseSpin.resume();
  await new Promise((r) => setTimeout(r, 35));
  pauseSpin.stop();
  check('createBusySpinner pause stops interval overwrites until resume',
    countAfterWait === countAtPause && pauseSpin.isPaused() === false && pauseWrites.length > countAfterWait,
    JSON.stringify({ countAtPause, countAfterWait, finalCount: pauseWrites.length }));

  // 9. Usage tracker & status line
  const tracker = createUsageTracker('Qwen3.6-35B-A3B-UD-IQ3_S', 1000);
  const added1 = recordUsageEvent(tracker, { id: 'ev1', stats: { promptTokens: 1000, cachedTokens: 3000, outputTokens: 200, tokensPerSec: 19.5 } });
  const addedDup = recordUsageEvent(tracker, { id: 'ev1', stats: { promptTokens: 9999, cachedTokens: 0, outputTokens: 999 } });
  tracker.toolCalls = 3;
  tracker.toolErrors = 1;
  const usageTxt = formatUsage(tracker, { now: 16000, color: false });
  const statusTxt = formatStatusLine({ model: 'Qwen3.6-35B-A3B-UD-IQ3_S', agentId: 'a1b2c3d4', branch: 'main', dirtyCount: 1, usage: tracker, autoApprove: false, think: 'auto', color: false });
  check('usage tracker deduplicates events, computes cache %, and formats /usage and status line',
    added1 === true && addedDup === false && tracker.promptTokens === 1000
    && usageTxt.includes('15.0s') && usageTxt.includes('75% cache') && usageTxt.includes('19.5 tok/s') && usageTxt.includes('free · local')
    && statusTxt.includes('Qwen3.6-35B-A3B-UD-IQ3_S') && statusTxt.includes('id:a1b2c3d4') && statusTxt.includes('main*1'),
    `${usageTxt}\n${statusTxt}`);

  // 10. Session list for /resume
  const sessions = listCoderSessions([
    { id: 'gen1', role: 'general', name: 'Chat', updatedAt: 999 },
    { id: 'ev1', role: 'coder', name: 'eval c-fix-bug', updatedAt: 950 },
    { id: 'c1', role: 'coder', name: 'CLI: repo', model: 'Qwen3.5-9B-IQ4_XS', workspace: 'C:\\repo', status: 'idle', updatedAt: 100, lastTask: 'Old task' },
    { id: 'c2', role: 'coder', name: 'CLI: app', model: 'Qwen3.6-35B-A3B-UD-IQ3_S', workspace: 'C:\\app', status: 'idle', updatedAt: 500, lastTask: 'New task' },
  ]);
  const sessTxt = formatSessionList(sessions, { currentId: 'c2', color: false });
  check('listCoderSessions filters non-coder/eval agents, sorts newest first, and formats table',
    sessions.length === 2 && sessions[0].id === 'c2' && sessions[1].id === 'c1'
    && sessTxt.includes('* [1] c2') && sessTxt.includes('  [2] c1'),
    sessTxt);

  // 11. Multi-line input buffer
  const mb = createMultiLineBuffer();
  check('createMultiLineBuffer passes single line immediately',
    mb.push('fix app.js').ready === true && !mb.isPending());
  const ml1 = mb.push('first line\\');
  const ml2 = mb.push('second line\\');
  const ml3 = mb.push('third line');
  check('createMultiLineBuffer buffers trailing backslash continuations',
    !ml1.ready && ml1.prompt === '… ' && !ml2.ready && ml3.ready && ml3.text === 'first line\nsecond line\nthird line');
  const fq1 = mb.push('"""line one');
  const fq2 = mb.push('line two"""');
  check('createMultiLineBuffer buffers triple-quote multi-line blocks',
    !fq1.ready && fq2.ready && fq2.text === 'line one\nline two' && !mb.isPending());
  mb.push('incomplete\\');
  mb.reset();
  check('createMultiLineBuffer.reset clears pending lines', !mb.isPending());
  const escapedBs = mb.push('C:\\\\temp\\\\');
  check('createMultiLineBuffer treats double backslash at EOL as literal (not continuation)',
    escapedBs.ready === true && escapedBs.text === 'C:\\\\temp\\\\' && !mb.isPending());
  check('extractInlineDiff returns empty on non-diff output',
    extractInlineDiff('plain output\nno diff here').lines.length === 0);

  // 12. Persistent input history
  const histFile = path.join(tmp, 'nested', '.ruvo-coder-history');
  check('defaultHistoryFile uses RUVO_CODER_HISTORY override',
    defaultHistoryFile({ RUVO_CODER_HISTORY: histFile }, tmp) === histFile
    && defaultHistoryFile({}, tmp) === path.join(tmp, '.ruvo-coder-history'));
  check('loadHistory returns [] when file is missing', loadHistory(histFile).length === 0);
  const blankHist = path.join(tmp, 'blank-hist');
  fs.writeFileSync(blankHist, '\n  \n\n');
  check('loadHistory ignores blank/whitespace lines and returns []', loadHistory(blankHist).length === 0);
  fs.mkdirSync(path.dirname(histFile), { recursive: true });
  fs.writeFileSync(histFile, 'old-1\nold-2\nold-3\nold-4', 'utf8'); // pre-existing >max lines without trailing newline
  appendHistory(histFile, 'first prompt', 3);
  appendHistory(histFile, 'first prompt', 3); // consecutive duplicate ignored
  appendHistory(histFile, 'second prompt', 3);
  appendHistory(histFile, 'third prompt', 3);
  appendHistory(histFile, 'fourth prompt', 3);
  const rawHistLines = fs.readFileSync(histFile, 'utf8').split(/\r?\n/).filter(Boolean);
  const loadedHist = loadHistory(histFile, 3);
  check('appendHistory appends without truncating existing lines and skips consecutive duplicates',
    JSON.stringify(rawHistLines) === JSON.stringify(['old-1', 'old-2', 'old-3', 'old-4', 'first prompt', 'second prompt', 'third prompt', 'fourth prompt']),
    JSON.stringify(rawHistLines));
  check('loadHistory deduplicates, caps max entries, and reverses for readline',
    JSON.stringify(loadedHist) === JSON.stringify(['fourth prompt', 'third prompt', 'second prompt']),
    JSON.stringify(loadedHist));

  // 13. --help subprocess check
  const cliPath = path.join(path.dirname(fileURLToPath(import.meta.url)), 'coder-cli.mjs');
  const helpOut = execFileSync(process.execPath, [cliPath, '--help'], { encoding: 'utf8', env: { ...process.env, RUVO_CODER_HISTORY: testEnvHist } });
  check('--help prints usage, new flags, and new slash commands',
    helpOut.includes('Usage: asc') && helpOut.includes('--stream-json') && helpOut.includes('/resume') && helpOut.includes('/usage') && helpOut.includes('/compact'));

  // 14. formatJsonEvent
  const jLine = JSON.parse(formatJsonEvent('tool', { name: 'edit_file', status: 'done' }));
  check('formatJsonEvent emits valid JSON with type and ISO timestamp',
    jLine.type === 'tool' && jLine.name === 'edit_file' && /^\d{4}-\d{2}-\d{2}T/.test(jLine.ts));

  // 15. End-to-end mock HTTP + WebSocket server integration tests for runCli()
  const mockWs = path.join(tmp, 'mockws');
  fs.mkdirSync(mockWs, { recursive: true });
  fs.writeFileSync(path.join(mockWs, 'app.js'), 'export const x = 1;\n');

  let scenario = 'ok';
  const serverSent = [];
  const server = http.createServer((req, res) => {
    if (req.url === '/api/login' && req.method === 'POST') {
      let body = '';
      req.on('data', (d) => { body += d; });
      req.on('end', () => {
        const parsed = JSON.parse(body || '{}');
        if (parsed.password === 'badpass') {
          res.writeHead(401, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ error: 'unauthorized' }));
          return;
        }
        res.writeHead(200, { 'set-cookie': 'sid=mock; Path=/' });
        res.end(JSON.stringify({ ok: true }));
      });
      return;
    }
    res.writeHead(404);
    res.end();
  });
  const wss = new WebSocketServer({ server });
  wss.on('connection', (ws) => {
    ws.send(JSON.stringify({
      type: 'init',
      version: '0.29.0',
      models: [{ name: 'Qwen3.5-9B-IQ4_XS', tools: true }],
      agents: [
        { id: 'old-99', role: 'coder', name: 'CLI: old', model: 'Qwen3.5-9B-IQ4_XS', workspace: mockWs, status: 'idle', updatedAt: 500, lastTask: 'Earlier fix' },
      ],
    }));
    ws.on('message', (raw) => {
      const m = JSON.parse(raw);
      serverSent.push(m);
      if (m.type === 'create_agent') {
        const id = 'sess-42';
        ws.send(JSON.stringify({ type: 'agent_created', id, name: m.name, model: m.model }));
        if (m.task) {
          setTimeout(() => runMockTurn(ws, id, m.task), 20);
        }
      } else if (m.type === 'send') {
        setTimeout(() => runMockTurn(ws, m.id, m.text), 20);
      } else if (m.type === 'stop') {
        ws.send(JSON.stringify({ type: 'agent_summary', agent: { id: m.id, role: 'coder', model: 'Qwen3.5-9B-IQ4_XS', status: 'idle', lastTask: 'stopped', pendingApprovals: 0, updatedAt: Date.now() } }));
      } else if (m.type === 'approve') {
        ws.send(JSON.stringify({
          type: 'event_update',
          agentId: m.id,
          event: { id: m.eventId, type: 'tool', name: 'edit_file', status: 'done', args: { path: 'app.js' }, result: 'Edited app.js (+1 -1 lines)\nDiff preview (L1):\n- 1| export const x = 1;\n+ 1| export const x = 2;' },
        }));
        setTimeout(() => {
          ws.send(JSON.stringify({ type: 'event_delta', agentId: m.id, field: 'content', eventId: 'asst-2', text: `Decision:${m.decision}` }));
          ws.send(JSON.stringify({ type: 'event_update', agentId: m.id, event: { id: 'asst-2', type: 'assistant', streaming: false, content: `Decision:${m.decision}`, stats: { promptTokens: 400, cachedTokens: 200, outputTokens: 12, tokensPerSec: 25.0 } } }));
          ws.send(JSON.stringify({ type: 'agent_summary', agent: { id: m.id, role: 'coder', model: 'Qwen3.5-9B-IQ4_XS', status: 'idle', lastTask: 'interactive', pendingApprovals: 0, updatedAt: Date.now() } }));
        }, 15);
      } else if (m.type === 'compact_agent') {
        ws.send(JSON.stringify({ type: 'toast', level: 'info', message: `Compacted ${m.focus || 'conversation'}.` }));
      } else if (m.type === 'get_agent') {
        ws.send(JSON.stringify({
          type: 'agent_full',
          agentId: m.id,
          agent: { id: m.id, role: 'coder', model: 'Qwen3.6-35B-A3B-UD-IQ3_S', status: 'idle', plan: [{ step: 'Done step', status: 'done' }] },
        }));
      }
    });
  });

  function runMockTurn(ws, id, task) {
    ws.send(JSON.stringify({ type: 'agent_summary', agent: { id, role: 'coder', model: 'Qwen3.5-9B-IQ4_XS', status: 'running', lastTask: task, pendingApprovals: 0, updatedAt: Date.now() } }));
    if (scenario === 'hang') return;
    if (scenario === 'fail') {
      ws.send(JSON.stringify({ type: 'event_add', agentId: id, event: { id: 'err-1', type: 'error', content: 'Engine blew up' } }));
      ws.send(JSON.stringify({ type: 'agent_summary', agent: { id, role: 'coder', model: 'Qwen3.5-9B-IQ4_XS', status: 'error', lastTask: task, pendingApprovals: 0, updatedAt: Date.now() } }));
      return;
    }
    if (scenario === 'approval') {
      ws.send(JSON.stringify({ type: 'event_update', agentId: id, event: { id: 'tool-ap', type: 'tool', name: 'edit_file', status: 'awaiting_approval', args: { path: 'app.js' }, approval: 'Edit app.js' } }));
      return;
    }
    ws.send(JSON.stringify({ type: 'event_update', agentId: id, event: { id: 't-1', type: 'tool', name: 'edit_file', status: 'done', args: { path: 'app.js' }, result: 'Edited app.js (+1 -1 lines)\nDiff preview (L1):\n- 1| export const x = 1;\n+ 1| export const x = 2;' } }));
    ws.send(JSON.stringify({ type: 'event_delta', agentId: id, field: 'content', eventId: 'a-1', text: 'Updated x.' }));
    ws.send(JSON.stringify({ type: 'event_update', agentId: id, event: { id: 'a-1', type: 'assistant', streaming: false, content: 'Updated x.', stats: { promptTokens: 320, cachedTokens: 640, outputTokens: 8, tokensPerSec: 20.5 } } }));
    ws.send(JSON.stringify({ type: 'agent_summary', agent: { id, role: 'coder', model: 'Qwen3.5-9B-IQ4_XS', status: 'idle', lastTask: task, pendingApprovals: 0, updatedAt: Date.now() } }));
  }

  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const mockPort = server.address().port;
  const mockUrl = `http://127.0.0.1:${mockPort}`;

  const runBuffered = async (args, extraIo = {}) => {
    const outChunks = [];
    const errChunks = [];
    const stdin = new PassThrough();
    const stdout = new PassThrough();
    const stderr = new PassThrough();
    stdout.on('data', (d) => outChunks.push(d.toString('utf8')));
    stderr.on('data', (d) => errChunks.push(d.toString('utf8')));
    const code = await runCli(args, {
      stdin, stdout, stderr, isTTY: false, password: 'ok', historyFile: path.join(tmp, 'cli-hist'), ...extraIo,
    });
    return { code, out: outChunks.join(''), err: errChunks.join('') };
  };

  // 15a. Unreachable server returns exit code 2 with clear start instructions
  const closedSrv = http.createServer();
  await new Promise((r) => closedSrv.listen(0, '127.0.0.1', r));
  const deadPort = closedSrv.address().port;
  await new Promise((r) => closedSrv.close(r));
  const unreachable = await runBuffered(['--port', String(deadPort), '-p', 'hi'], { baseUrl: `http://127.0.0.1:${deadPort}` });
  check('unreachable Ruvo exits 2 with start instructions',
    unreachable.code === 2 && unreachable.err.includes('Could not connect to Ruvo') && unreachable.err.includes('npm start'),
    JSON.stringify(unreachable));

  // 15b. Bad password returns exit code 2 with auth hint
  const badAuth = await runBuffered(['--port', String(mockPort), '-p', 'hi'], { baseUrl: mockUrl, password: 'badpass' });
  check('401 auth rejection exits 2 with password hint',
    badAuth.code === 2 && badAuth.err.includes('HTTP 401') && badAuth.err.includes('AGENT_STUDIO_PASSWORD'),
    JSON.stringify(badAuth));

  // 15c. One-shot -p success with @file attachment & inline diff
  scenario = 'ok';
  const oneOk = await runBuffered(['--port', String(mockPort), '-w', mockWs, '--no-color', '-p', 'Fix @app.js'], { baseUrl: mockUrl });
  check('one-shot -p exits 0, prints Session id, inline diff, and streamed answer',
    oneOk.code === 0 && oneOk.out.includes('Session: sess-42') && oneOk.out.includes('1 + export const x = 2;') && oneOk.out.includes('Updated x.'),
    JSON.stringify(oneOk));

  // 15d. One-shot -p failure exits non-zero (1)
  scenario = 'fail';
  const oneFail = await runBuffered(['--port', String(mockPort), '-w', mockWs, '--no-color', '-p', 'Break'], { baseUrl: mockUrl });
  check('one-shot -p exits 1 when agent fails',
    oneFail.code === 1 && oneFail.err.includes('Engine blew up'),
    JSON.stringify(oneFail));

  // 15e. One-shot --json mode emits single valid JSON object (success & failure)
  scenario = 'ok';
  const jsonOk = await runBuffered(['--port', String(mockPort), '-w', mockWs, '--json', '-p', 'Fix it'], { baseUrl: mockUrl });
  let parsedJson = null;
  try { parsedJson = JSON.parse(jsonOk.out); } catch { /* captured below */ }
  check('one-shot --json emits single valid JSON summary with usage & tools',
    jsonOk.code === 0 && parsedJson?.ok === true && parsedJson?.agentId === 'sess-42' && parsedJson?.answer === 'Updated x.' && parsedJson?.usage?.promptTokens === 320 && parsedJson?.tools?.length === 1 && !/\x1b\[/.test(jsonOk.out),
    jsonOk.out);

  scenario = 'fail';
  const jsonFail = await runBuffered(['--port', String(mockPort), '-w', mockWs, '--json', '-p', 'Fail it'], { baseUrl: mockUrl });
  let parsedFailJson = null;
  try { parsedFailJson = JSON.parse(jsonFail.out); } catch { /* captured below */ }
  check('one-shot --json failure exits 1 and emits ok:false JSON with error',
    jsonFail.code === 1 && parsedFailJson?.ok === false && parsedFailJson?.exitCode === 1 && parsedFailJson?.error === 'Engine blew up' && !/\x1b\[/.test(jsonFail.out),
    jsonFail.out);
  scenario = 'ok';

  // 15f. One-shot --stream-json mode emits NDJSON events
  const streamOk = await runBuffered(['--port', String(mockPort), '-w', mockWs, '--stream-json', '-p', 'Stream it'], { baseUrl: mockUrl });
  const ndjsonLines = streamOk.out.trim().split('\n').filter(Boolean);
  let ndjson = [];
  try { ndjson = ndjsonLines.map((l) => JSON.parse(l)); } catch (e) { console.log('NDJSON ERR:', JSON.stringify(streamOk), e.message); }
  check('one-shot --stream-json emits session, tool, delta, and done NDJSON events',
    streamOk.code === 0 && ndjson.some((e) => e.type === 'session') && ndjson.some((e) => e.type === 'tool') && ndjson.some((e) => e.type === 'delta') && ndjson.at(-1)?.type === 'done' && ndjson.at(-1)?.ok === true,
    JSON.stringify(streamOk));

  // 15g. Interactive REPL: approval (herdr send-keys line input), multi-line \, /usage, /resume, /expand, /compact, exit session id
  scenario = 'approval';
  serverSent.length = 0;
  const replHist = path.join(tmp, 'repl-hist');
  const replIn = new PassThrough();
  const replOutChunks = [];
  const replOut = new PassThrough();
  replOut.on('data', (d) => replOutChunks.push(d.toString('utf8')));
  const replPromise = runCli(['--port', String(mockPort), '-w', mockWs, '--no-color', '--keep'], {
    stdin: replIn, stdout: replOut, stderr: replOut, isTTY: false, password: 'ok', historyFile: replHist, baseUrl: mockUrl,
  });
  const waitForOut = async (re, timeoutMs = 4000) => {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      if (re.test(replOutChunks.join(''))) return true;
      await new Promise((r) => setTimeout(r, 20));
    }
    return false;
  };
  await waitForOut(/❯ /);
  // Multi-line prompt with trailing \ + approval response 'a'
  replIn.write('Fix part one\\\n');
  await waitForOut(/… /);
  replIn.write('and part two\n');
  await waitForOut(/Choice \[1-3\]/);
  replIn.write('a\n');
  await waitForOut(/Decision:always/);
  // Slash commands: /usage, /expand, /status, /resume, /resume 2, /compact focus, /exit
  replIn.write('/usage\n');
  await waitForOut(/Session usage/);
  replIn.write('/expand 1\n');
  await waitForOut(/edit_file\(/);
  replIn.write('/status\n');
  await waitForOut(/id:sess-42/);
  replIn.write('/resume\n');
  await waitForOut(/\[2\] old-99/);
  replIn.write('/resume 2\n');
  await waitForOut(/Session: old-99/);
  scenario = 'ok';
  replIn.write('/compact auth flow\n');
  await waitForOut(/Compacted auth flow/);
  replIn.write('/exit\n');
  const replCode = await replPromise;
  const replAll = replOutChunks.join('');
  const sentMessages = serverSent.filter((m) => m.type === 'send').map((m) => m.text);
  check('interactive REPL handles multi-line, approval, /usage, /expand, /status, /resume, /compact, and prints session id on exit',
    replCode === 0
    && replAll.includes('Session: sess-42')
    && replAll.includes('Session saved: old-99')
    && sentMessages.some((t) => t === 'Fix part one\nand part two')
    && serverSent.some((m) => m.type === 'compact_agent' && m.focus === 'auth flow')
    && loadHistory(replHist).includes('/compact auth flow'),
    replAll.slice(-500));

  // 15h. Negative approval ('n') + Esc interrupt during active turn + double Ctrl+C exit
  scenario = 'approval';
  serverSent.length = 0;
  const negIn = new PassThrough();
  const negOutChunks = [];
  const negOut = new PassThrough();
  negOut.on('data', (d) => negOutChunks.push(d.toString('utf8')));
  const negPromise = runCli(['--port', String(mockPort), '-w', mockWs, '--no-color'], {
    stdin: negIn, stdout: negOut, stderr: negOut, isTTY: true, plain: true, password: 'ok', historyFile: path.join(tmp, 'neg-hist'), baseUrl: mockUrl,
  });
  const waitForNeg = async (re, timeoutMs = 4000) => {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      if (re.test(negOutChunks.join(''))) return true;
      await new Promise((r) => setTimeout(r, 20));
    }
    return false;
  };
  await waitForNeg(/❯ /);
  negIn.write('Try edit\n');
  await waitForNeg(/Choice \[1-3\]/);
  negIn.write('n\n');
  await waitForNeg(/Decision:deny/);
  // Trigger a running turn then interrupt with Esc (0x1b), then double Ctrl+C (0x03) when idle
  scenario = 'hang';
  negIn.write('Long task\n');
  await new Promise((r) => setTimeout(r, 70));
  negIn.write('\x1b');
  await waitForNeg(/Interrupting turn \(Esc\)/);
  await new Promise((r) => setTimeout(r, 50));
  negIn.write('\x03');
  await waitForNeg(/Press Ctrl\+C again/);
  negIn.write('\x03');
  const negCode = await negPromise;
  const stopSent = serverSent.some((m) => m.type === 'stop');
  const denySent = serverSent.some((m) => m.type === 'approve' && m.decision === 'deny');
  check('REPL denies approval with n, interrupts active turn on Esc without quitting, and exits 0',
    negCode === 0 && denySent && stopSent,
    `negCode=${negCode}, denySent=${denySent}, stopSent=${stopSent}`);

  wss.close();
  await new Promise((r) => server.close(r));

  // === Round 2 Feature Tests ===

  // 16. Project instructions (RUVO.md + AGENTS.md + CLAUDE.md, parent walk capped at git root, size cap, secret skip) & /init
  const parentOutside = path.join(tmp, 'outside-parent');
  const repoRoot = path.join(parentOutside, 'repo');
  const subPkg = path.join(repoRoot, 'packages', 'sub');
  fs.mkdirSync(path.join(repoRoot, '.git'), { recursive: true });
  fs.mkdirSync(subPkg, { recursive: true });
  fs.writeFileSync(path.join(parentOutside, 'CLAUDE.md'), 'SHOULD_NOT_LEAK_ABOVE_GIT_ROOT\n');
  fs.writeFileSync(path.join(repoRoot, 'RUVO.md'), 'Root Ruvo guide.\n');
  fs.writeFileSync(path.join(repoRoot, 'CLAUDE.md'), 'Root Claude rules.\n');
  fs.writeFileSync(path.join(subPkg, 'AGENTS.md'), `Sub package agents. ${'A'.repeat(400)}\n`);

  const instrNames = listInstructionFiles(subPkg);
  const instrText = await projectNotes(subPkg, new Set(), { maxChars: 120 });
  check('listInstructionFiles + projectNotes collect RUVO/AGENTS/CLAUDE up to git root, enforce caps, and stop above .git',
    instrNames.some((n) => n.endsWith('AGENTS.md'))
    && instrNames.some((n) => n.endsWith('RUVO.md'))
    && instrText.includes('[... cut; read the file for the rest]')
    && instrText.includes('Root Ruvo guide')
    && !instrText.includes('SHOULD_NOT_LEAK_ABOVE_GIT_ROOT'),
    JSON.stringify({ instrNames, len: instrText.length }));

  // Negative check: empty dir has zero instructions
  const emptyWs = path.join(tmp, 'empty-ws');
  fs.mkdirSync(emptyWs, { recursive: true });
  check('listInstructionFiles + projectNotes return empty when no instruction files exist',
    (await projectNotes(emptyWs)) === '' && listInstructionFiles(emptyWs).length === 0);

  // /init & draftRuvoMd
  const initWs = path.join(tmp, 'init-ws');
  fs.mkdirSync(path.join(initWs, 'src'), { recursive: true });
  fs.writeFileSync(path.join(initWs, 'package.json'), JSON.stringify({
    name: 'sample-app', type: 'module', description: 'Demo widget engine', scripts: { test: 'node --test', lint: 'eslint .' },
  }));
  const drafted = draftRuvoMd(initWs);
  const init1 = initRuvoMd(initWs);
  const initNoForce = initRuvoMd(initWs);
  fs.writeFileSync(path.join(initWs, 'Cargo.toml'), '[package]\nname = "demo"\n');
  const initForce = initRuvoMd(initWs, { force: true });
  check('draftRuvoMd + initRuvoMd drafts Node/Rust commands, protects existing RUVO.md unless --force',
    drafted.includes('Node.js (ESM)') && drafted.includes('npm run test') && drafted.includes('Demo widget engine')
    && init1.ok === true && initNoForce.ok === false && initNoForce.exists === true
    && initForce.ok === true && initForce.content.includes('Rust (Cargo)'),
    JSON.stringify({ init1: init1.ok, initNoForce, initForce: initForce.ok }));

  // 17. Custom slash commands (.ruvo/commands/*.md & ~/.ruvo/commands/*.md) + $ARGUMENTS + Tab descriptions
  const fakeHome = path.join(tmp, 'fake-home');
  const userCmdDir = path.join(fakeHome, '.ruvo', 'commands');
  const projCmdWs = path.join(tmp, 'custom-cmd-ws');
  const projCmdDir = path.join(projCmdWs, '.ruvo', 'commands');
  fs.mkdirSync(userCmdDir, { recursive: true });
  fs.mkdirSync(projCmdDir, { recursive: true });
  fs.writeFileSync(path.join(userCmdDir, 'review.md'), '---\ndescription: User personal review\n---\nUser review $ARGUMENTS');
  fs.writeFileSync(path.join(userCmdDir, 'explain.md'), '# Explain selected files clearly\nExplain how this module works:');
  fs.writeFileSync(path.join(projCmdDir, 'review.md'), '---\ndescription: Project security review\n---\nInspect $ARGUMENTS for vulnerabilities and run tests on $ARGUMENTS.');

  const customCmds = loadCustomCommands(projCmdWs, { homedir: fakeHome });
  const revCmd = customCmds.find((c) => c.cmd === 'review');
  const expCmd = customCmds.find((c) => c.cmd === 'explain');
  const expandedRev = expandCustomCommand(revCmd, 'server/auth.js');
  const expandedExp = expandCustomCommand(expCmd, 'src/index.js');
  const customHelp = helpText({ customCommands: customCmds });
  check('loadCustomCommands merges project/user .md commands (project overrides user), substitutes $ARGUMENTS, and updates /help',
    customCmds.length === 2
    && revCmd?.scope === 'project' && revCmd?.description === 'Project security review'
    && expCmd?.scope === 'user' && expCmd?.description === 'Explain selected files clearly'
    && expandedRev === 'Inspect server/auth.js for vulnerabilities and run tests on server/auth.js.'
    && expandedExp.includes('src/index.js')
    && customHelp.includes('/review') && customHelp.includes('Project security review'),
    JSON.stringify({ customCmds, expandedRev, expandedExp }));

  // 18. Slash command autocomplete + Tab descriptions
  const [cliSlashHits, cliSlashMatch] = completeCliInput('/mo', projCmdWs, { customCommands: customCmds });
  const [customHit] = completeCliInput('/rev', projCmdWs, { customCommands: customCmds });
  const slashDescs = completeSlashWithDescriptions('/rev', { workspace: projCmdWs, customCommands: customCmds });
  const formattedDesc = formatCommandCompletions(completeSlashWithDescriptions('/mo', { workspace: projCmdWs }), { color: false });
  check('completeCliInput preserves [hits, match] for built-in + custom commands and formats descriptions cleanly',
    cliSlashMatch === '/mo' && cliSlashHits.includes('/mode') && cliSlashHits.includes('/model') && cliSlashHits.includes('/models')
    && customHit.includes('/review')
    && slashDescs.length === 1 && slashDescs[0].desc === 'Project security review'
    && formattedDesc.includes('/model') && formattedDesc.includes('Pick a local or cloud model'),
    JSON.stringify({ cliSlashHits, customHit, formattedDesc }));

  // 19. Permission modes (ask, accept-edits, plan) & --permission-mode flag
  const pmArgs1 = parseCliArgs(['-c', '--permission-mode', 'accept-edits', '-p', 'hi']);
  const pmArgs2 = parseCliArgs(['--continue', '--permission-mode', 'plan']);
  const cycle1 = nextPermissionMode('ask');
  const cycle2 = nextPermissionMode(cycle1);
  const cycle3 = nextPermissionMode(cycle2);

  check('permission modes parse CLI flags, cycle cleanly, and normalize unknown values',
    pmArgs1.continueSession === true && pmArgs1.permissionMode === 'accept-edits'
    && pmArgs2.continueSession === true && pmArgs2.permissionMode === 'plan'
    && cycle1 === 'accept-edits' && cycle2 === 'plan' && cycle3 === 'ask'
    && normalizePermissionMode('accept_edits') === 'accept-edits'
    && normalizePermissionMode('readonly') === 'plan'
    && normalizePermissionMode('unknown', 'ask') === 'ask',
    JSON.stringify({ pmArgs1, pmArgs2, cycle: [cycle1, cycle2, cycle3] }));

  // 20. HEAVY Checkpoint & /rewind tests (git + non-git, untracked-safe, safety backup, path-escape negative check)
  // 20a. Git repo: pre-existing untracked file + post-checkpoint user untracked file + dirty tracked edit + agent-created file
  const gitCpRepo = path.join(tmp, 'git-cp-repo');
  fs.mkdirSync(path.join(gitCpRepo, 'src'), { recursive: true });
  const gitExec = (...a) => execFileSync('git', a, { cwd: gitCpRepo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  gitExec('init', '-q', '-b', 'main');
  gitExec('config', 'user.email', 'test@example.com');
  gitExec('config', 'user.name', 'Test User');
  fs.writeFileSync(path.join(gitCpRepo, 'src', 'index.js'), 'export const v = 1;\n');
  gitExec('add', '.');
  gitExec('commit', '-q', '-m', 'initial');

  // Dirty tracked change + user's pre-existing untracked scratch file BEFORE checkpoint
  fs.writeFileSync(path.join(gitCpRepo, 'src', 'index.js'), 'export const v = 2; // user wip\n');
  fs.writeFileSync(path.join(gitCpRepo, 'user-pre-untracked.txt'), 'keep me pre\n');
  const cpGit = createCheckpoint(gitCpRepo, 'before-agent-turn');

  // Agent mutates tracked file AND creates new file; user also creates another untracked file
  fs.writeFileSync(path.join(gitCpRepo, 'src', 'index.js'), 'export const v = 999; // broken agent edit\n');
  fs.mkdirSync(path.join(gitCpRepo, 'agent-dir'), { recursive: true });
  fs.writeFileSync(path.join(gitCpRepo, 'agent-dir', 'generated.js'), 'export const bad = true;\n');
  fs.writeFileSync(path.join(gitCpRepo, 'user-post-untracked.txt'), 'keep me post\n');
  const escapeOutside = path.join(tmp, 'outside-must-survive.txt');
  fs.writeFileSync(escapeOutside, 'safe outside\n');
  const recOk = recordAgentCreatedFile(gitCpRepo, cpGit.id, 'agent-dir/generated.js');
  const recPreBlocked = recordAgentCreatedFile(gitCpRepo, cpGit.id, 'user-pre-untracked.txt');
  const recEscapeBlocked = recordAgentCreatedFile(gitCpRepo, cpGit.id, '../outside-must-survive.txt');

  const rewGit = rewindCheckpoint(gitCpRepo, cpGit.id);
  const afterRewGitIdx = fs.readFileSync(path.join(gitCpRepo, 'src', 'index.js'), 'utf8').trim();
  const afterRewGitGenExists = fs.existsSync(path.join(gitCpRepo, 'agent-dir', 'generated.js'));
  const afterRewGitDirExists = fs.existsSync(path.join(gitCpRepo, 'agent-dir'));
  const cpListTxt = formatCheckpointList(listCheckpoints(gitCpRepo), { color: false });
  // Negative check: rewind to non-existent id returns ok: false
  const rewMissing = rewindCheckpoint(gitCpRepo, 'cp-999');
  // Rewind to the pre-rewind safety checkpoint to verify user never loses work!
  const rewSafety = rewindCheckpoint(gitCpRepo, rewGit.safetyCheckpoint?.id);

  check('git checkpoint/rewind restores dirty tracked state, removes ONLY agent-created files, preserves ALL user untracked files, blocks traversal, and creates safety backup',
    Boolean(cpGit) && cpGit.kind === 'git' && cpGit.dirty === true
    && recOk === true && recPreBlocked === false && recEscapeBlocked === false
    && rewGit.ok === true
    && afterRewGitIdx === 'export const v = 2; // user wip'
    && !afterRewGitGenExists
    && !afterRewGitDirExists
    && fs.readFileSync(path.join(gitCpRepo, 'user-pre-untracked.txt'), 'utf8').trim() === 'keep me pre'
    && fs.readFileSync(path.join(gitCpRepo, 'user-post-untracked.txt'), 'utf8').trim() === 'keep me post'
    && fs.readFileSync(escapeOutside, 'utf8').trim() === 'safe outside'
    && cpListTxt.includes('before-agent-turn') && cpListTxt.includes('[safety]')
    && rewMissing.ok === false
    && rewSafety.ok === true && fs.readFileSync(path.join(gitCpRepo, 'src', 'index.js'), 'utf8').includes('v = 999'),
    JSON.stringify({ rewGit, rewSafety, afterRewGitIdx, idxNow: fs.readFileSync(path.join(gitCpRepo, 'src', 'index.js'), 'utf8') }));

  // 20b. Non-git workspace checkpoint/rewind (file-copy snapshots + untracked safety)
  const nonGitWs = path.join(tmp, 'nongit-cp-ws');
  fs.mkdirSync(path.join(nonGitWs, 'lib'), { recursive: true });
  fs.writeFileSync(path.join(nonGitWs, 'lib', 'math.js'), 'export const add = (a, b) => a + b;\n');
  const cpCopy = createCheckpoint(nonGitWs, 'copy-snap-1');
  fs.writeFileSync(path.join(nonGitWs, 'lib', 'math.js'), 'export const add = (a, b) => a - b; // bug\n');
  fs.writeFileSync(path.join(nonGitWs, 'agent-created.txt'), 'temp artifact\n');
  fs.writeFileSync(path.join(nonGitWs, 'user-notes.txt'), 'do not delete my notes\n');
  recordAgentCreatedFile(nonGitWs, cpCopy.id, 'agent-created.txt');
  const rewCopy = rewindCheckpoint(nonGitWs, '1');
  check('non-git checkpoint/rewind snapshots & restores files via copy store, cleans agent-created files, and preserves user files',
    Boolean(cpCopy) && cpCopy.kind === 'copy'
    && rewCopy.ok === true
    && fs.readFileSync(path.join(nonGitWs, 'lib', 'math.js'), 'utf8').includes('a + b')
    && !fs.existsSync(path.join(nonGitWs, 'agent-created.txt'))
    && fs.readFileSync(path.join(nonGitWs, 'user-notes.txt'), 'utf8').trim() === 'do not delete my notes',
    JSON.stringify({ cpCopy, rewCopy }));

  // 21. Live todo/plan panel (in-place TTY redraw vs breakInPlace vs plain output)
  const panelPlain = formatPlanPanel([
    { step: 'Inspect bug', status: 'done' },
    { step: 'Patch parser', status: 'in_progress' },
    { step: 'Run suite', status: 'pending' },
  ], { color: false });
  const ttyPanelWrites = [];
  const ttyPanel = createPlanPanel({ write: (s) => ttyPanelWrites.push(s), isTTY: true, color: false });
  ttyPanel.update([{ step: 'One', status: 'in_progress' }]);
  ttyPanel.update([{ step: 'One', status: 'done' }]);
  ttyPanel.breakInPlace();
  ttyPanel.update([{ step: 'One', status: 'done' }, { step: 'Two', status: 'in_progress' }]);
  const plainPanelWrites = [];
  const nonTtyPanel = createPlanPanel({ write: (s) => plainPanelWrites.push(s), isTTY: false, color: false });
  nonTtyPanel.update([{ step: 'One', status: 'done' }]);
  nonTtyPanel.update([{ step: 'One', status: 'done' }]);
  check('formatPlanPanel & createPlanPanel redraw in place on TTY, respect breakInPlace, and stay clean on non-TTY',
    panelPlain.includes('● Update Todos (1/3 done)') && panelPlain.includes('☒ Inspect bug') && panelPlain.includes('☐ Patch parser') && panelPlain.includes('  ⎿  ')
    && !/\x1b\[/.test(ttyPanelWrites[0])
    && /\x1b\[\d+A\r\x1b\[J/.test(ttyPanelWrites[1])
    && !/\x1b\[/.test(ttyPanelWrites[2])
    && !/\x1b\[/.test(plainPanelWrites.join('')),
    JSON.stringify({ ttyPanelWrites }));

  // 22. -c / --continue workspace session matching & /model picker
  const targetWs = path.join(tmp, 'ProjectA');
  const otherWs = path.join(tmp, 'ProjectB');
  const latestA = findLatestWorkspaceSession([
    { id: 'eval-1', role: 'coder', name: 'eval task', workspace: targetWs, updatedAt: 9999 },
    { id: 'b-new', role: 'coder', name: 'CLI: ProjectB', workspace: otherWs, updatedAt: 8000 },
    { id: 'a-old', role: 'coder', name: 'CLI: ProjectA', workspace: targetWs, updatedAt: 1000 },
    { id: 'a-new', role: 'coder', name: 'CLI: ProjectA', workspace: `${targetWs}${path.sep}`, updatedAt: 5000 },
  ], targetWs);
  const sampleModels = [
    { name: 'cloud:anthropic/claude-sonnet', tools: true, ctx: 200000 },
    { name: 'no-tools-model', tools: false, ctx: 8192 },
    { name: 'Qwen3.5-9B-IQ4_XS', tools: true, ctx: 32768 },
    { name: 'Qwen3.6-35B-A3B-UD-IQ3_S', tools: true, ctx: 65536 },
  ];
  const pickerTxt = formatModelPicker(sampleModels, { activeModel: 'Qwen3.5-9B-IQ4_XS', color: false });
  check('findLatestWorkspaceSession picks newest matching workspace coder session; model picker ranks local free models first',
    latestA?.id === 'a-new'
    && pickerTxt.indexOf('Qwen3.5-9B-IQ4_XS') < pickerTxt.indexOf('cloud:anthropic/claude-sonnet')
    && !pickerTxt.includes('no-tools-model')
    && pickerTxt.includes('local · free') && pickerTxt.includes('* [1] Qwen3.5-9B-IQ4_XS')
    && pickModelChoice(sampleModels, '2') === 'Qwen3.6-35B-A3B-UD-IQ3_S'
    && pickModelChoice(sampleModels, 'sonnet') === 'cloud:anthropic/claude-sonnet'
    && pickModelChoice(sampleModels, 'missing-xyz') === null,
    JSON.stringify({ latestA, pickerTxt }));

  // 23. Hooks-lite (.ruvo/hooks.json): postEdit regex filter + {file}, preFinish, malformed JSON, timeout enforcement
  const hookWs = path.join(tmp, 'hook-ws');
  fs.mkdirSync(path.join(hookWs, '.ruvo'), { recursive: true });
  fs.writeFileSync(path.join(hookWs, '.ruvo', 'hooks.json'), '{ bad json');
  const badHooks = loadHooks(hookWs);
  fs.writeFileSync(path.join(hookWs, '.ruvo', 'hooks.json'), JSON.stringify({
    postEdit: [
      { match: '\\.js$', command: 'node -e "console.log(\'fmt:\' + process.env.RUVO_HOOK_FILE)"' },
      { match: '\\.py$', command: 'node -e "console.log(\'should-not-run\')"' },
    ],
    preFinish: [
      { command: 'node -e "console.log(\'pre-finish-ok\')"' },
      { command: 'node -e "setTimeout(() => {}, 5000)"', timeoutMs: 220 },
    ],
  }));
  const loadedHooks = loadHooks(hookWs);
  const postRes = await runHooks(loadedHooks, 'postEdit', { workspace: hookWs, file: 'src/app.js' });
  const finishRes = await runHooks(loadedHooks, 'preFinish', { workspace: hookWs });
  const hookFmtOk = formatHookResult(postRes[0], { color: false });
  const hookFmtTimeout = formatHookResult(finishRes[1], { color: false });
  check('loadHooks + runHooks filters by regex, passes RUVO_HOOK_FILE, handles invalid JSON, and kills timed-out hooks',
    badHooks.error.includes('Invalid .ruvo/hooks.json')
    && postRes.length === 1 && postRes[0].ok === true && postRes[0].output.includes('fmt:src/app.js')
    && finishRes.length === 2 && finishRes[0].ok === true && finishRes[0].output.includes('pre-finish-ok')
    && finishRes[1].ok === false && finishRes[1].timedOut === true
    && hookFmtOk.includes('✓ Hook') && hookFmtTimeout.includes('[timeout]'),
    JSON.stringify({ postRes, finishRes }));

  // 24. Context meter + live tok/s + cloud price savings (/cost)
  const meterLow = formatContextMeter(4200, 32768, { color: false });
  const meterHighAnsi = formatContextMeter(29000, 32768, { color: true });
  const trackerR2 = createUsageTracker('Qwen3.6-35B-A3B-UD-IQ3_S', 1000);
  recordUsageEvent(trackerR2, { id: 'r2-1', stats: { promptTokens: 4000, cachedTokens: 6000, outputTokens: 1000, tokensPerSec: 31.4, ctxSize: 32768 } });
  const busyWithCtx = formatBusyStatus({ frame: 0, phase: 'Streaming…', elapsedMs: 3200, promptTokens: 4000, outputTokens: 200, tokensPerSec: 31.4, usedTokens: 10000, ctxSize: 32768, color: false, ascii: true });
  const statusWithCtx = formatStatusLine({ model: 'Qwen3.6-35B-A3B-UD-IQ3_S', agentId: 'ag1', usage: trackerR2, permissionMode: 'accept-edits', color: false });
  const localSav = estimateCloudSavings(trackerR2, { prices: { 'claude-sonnet': { in: 3, out: 15 } } });
  const fallbackSav = estimateCloudSavings(trackerR2, { prices: {} });
  const cloudSav = estimateCloudSavings({ model: 'cloud:anthropic/claude-sonnet', promptTokens: 1000000, cachedTokens: 0, outputTokens: 100000 }, { prices: { 'claude-sonnet': { in: 3, out: 15 } } });
  const costTxt = formatUsage(trackerR2, { now: 6000, color: false, savings: localSav });
  check('context meter, permission status badge, and estimateCloudSavings report local $0 cost vs cloud savings',
    meterLow === 'ctx 4.2k/33k (13%)' && /\x1b\[31m/.test(meterHighAnsi) && formatContextMeter(100, 0) === ''
    && busyWithCtx.includes('31.4 tok/s') && busyWithCtx.includes('ctx 10k/33k')
    && statusWithCtx.includes('accept-edits') && statusWithCtx.includes('31.4t/s') && statusWithCtx.includes('ctx 10k/33k')
    && localSav.isLocal === true && localSav.actualUsd === 0 && Math.abs(localSav.savedUsd - 0.0288) < 1e-6 && localSav.refLabel === 'claude-sonnet'
    && fallbackSav.savedUsd > 0 && fallbackSav.refLabel.includes('cloud ref')
    && cloudSav.isLocal === false && Math.abs(cloudSav.actualUsd - 4.5) < 1e-6
    && costTxt.includes('Cost:       $0.0000 (saved ~$0.0288 vs claude-sonnet)'),
    JSON.stringify({ meterLow, busyWithCtx, statusWithCtx, localSav, cloudSav }));

  // 25. End-to-end thin-client mock WebSocket integration tests
  const r2Ws = path.join(tmp, 'r2-mock-ws');
  fs.mkdirSync(path.join(r2Ws, '.ruvo', 'commands'), { recursive: true });
  fs.writeFileSync(path.join(r2Ws, 'main.js'), 'export const ans = 1;\n');
  fs.writeFileSync(path.join(r2Ws, 'AGENTS.md'), 'Always preserve exports cleanly.\n');
  fs.writeFileSync(path.join(r2Ws, '.ruvo', 'commands', 'greet.md'), '---\ndescription: Custom hello prompt\n---\nSay hello to $ARGUMENTS and inspect main.js.');

  const r2Sent = [];
  let r2ToolMode = 'edit';
  const r2Checkpoints = [
    { id: 'cp-1', label: 'initial', kind: 'git', hash: '1234567abcdef', time: '2026-12-15T12:00:00Z' },
  ];
  const r2Server = http.createServer((req, res) => {
    if (req.url === '/api/login' && req.method === 'POST') {
      res.writeHead(200, { 'set-cookie': 'sid=r2; Path=/' });
      res.end(JSON.stringify({ ok: true }));
      return;
    }
    res.writeHead(404);
    res.end();
  });
  const r2Wss = new WebSocketServer({ server: r2Server });
  r2Wss.on('connection', (ws) => {
    ws.send(JSON.stringify({
      type: 'init',
      version: '0.30.0',
      models: [
        { name: 'Qwen3.5-9B-IQ4_XS', tools: true, ctx: 32768 },
        { name: 'Qwen3.6-35B-A3B-UD-IQ3_S', tools: true, ctx: 65536 },
      ],
      agents: [
        { id: 'ws-other', role: 'coder', name: 'CLI: other', model: 'Qwen3.5-9B-IQ4_XS', workspace: path.join(tmp, 'elsewhere'), status: 'idle', updatedAt: 9999 },
        { id: 'ws-latest', role: 'coder', name: 'CLI: r2', model: 'Qwen3.5-9B-IQ4_XS', workspace: r2Ws, status: 'idle', updatedAt: 5000 },
      ],
    }));
    ws.on('message', (raw) => {
      const m = JSON.parse(raw);
      r2Sent.push(m);
      if (m.type === 'coder_latest_session') {
        ws.send(JSON.stringify({
          type: 'coder_latest_session_result',
          workspace: m.workspace,
          agent: { id: 'ws-latest', role: 'coder', name: 'CLI: r2', model: 'Qwen3.5-9B-IQ4_XS', workspace: r2Ws, status: 'idle', updatedAt: 5000 },
        }));
      } else if (m.type === 'coder_commands') {
        ws.send(JSON.stringify({
          type: 'coder_commands_list',
          agentId: m.id,
          builtin: [],
          custom: [{ name: '/greet', desc: 'Custom hello prompt', scope: 'project', template: 'Say hello to $ARGUMENTS and inspect main.js.' }],
        }));
      } else if (m.type === 'coder_init_ruvo_md') {
        const outFile = path.join(r2Ws, 'RUVO.md');
        const created = initRuvoMd(r2Ws, { force: !!m.force });
        ws.send(JSON.stringify({ type: 'coder_init_result', agentId: m.id, ...created, path: outFile }));
      } else if (m.type === 'compact_agent') {
        ws.send(JSON.stringify({ type: 'toast', level: 'info', message: `Compacted conversation${m.focus ? ` (${m.focus})` : ''}.` }));
      } else if (m.type === 'coder_checkpoint') {
        const cp = { id: `cp-${r2Checkpoints.length + 1}`, label: m.label || 'manual', kind: 'git', hash: 'abcdef1234567', time: '2026-12-15T12:05:00Z' };
        r2Checkpoints.push(cp);
        ws.send(JSON.stringify({ type: 'coder_checkpoints_list', agentId: m.id, checkpoints: r2Checkpoints, created: cp }));
      } else if (m.type === 'coder_checkpoints') {
        ws.send(JSON.stringify({ type: 'coder_checkpoints_list', agentId: m.id, checkpoints: r2Checkpoints }));
      } else if (m.type === 'coder_rewind') {
        const target = r2Checkpoints.find((c) => c.id === m.targetId) || r2Checkpoints[0];
        ws.send(JSON.stringify({ type: 'coder_checkpoints_list', agentId: m.id, checkpoints: r2Checkpoints, rewound: { ok: true, checkpoint: target, removedAgentFiles: [] } }));
      } else if (m.type === 'coder_bestof') {
        ws.send(JSON.stringify({ type: 'bestof_progress', agentId: m.id, status: 'started', count: m.count }));
        ws.send(JSON.stringify({
          type: 'bestof_result',
          agentId: m.id,
          ok: true,
          count: m.count,
          candidates: [{ label: 'attempt-1', score: 100, testsPassed: true, diagnosticsOk: true, changedFiles: ['main.js'], diffLines: 2 }],
          winner: { label: 'attempt-1', score: 100, testsPassed: true },
          merged: ['main.js'],
          conflicts: [],
        }));
      } else if (m.type === 'create_agent') {
        const id = 'r2-new';
        ws.send(JSON.stringify({ type: 'agent_created', id, name: m.name, model: m.model, permissionMode: m.permissionMode }));
        if (m.task) setTimeout(() => triggerR2Turn(ws, id, m.task), 15);
      } else if (m.type === 'get_agent') {
        ws.send(JSON.stringify({
          type: 'agent_full',
          agentId: m.id,
          agent: { id: m.id, role: 'coder', model: 'Qwen3.6-35B-A3B-UD-IQ3_S', permissionMode: 'ask', ctxSize: 65536, status: 'idle', plan: [] },
        }));
      } else if (m.type === 'send' || m.type === 'retry' || m.type === 'switch_model_retry') {
        if (r2ToolMode === 'tty-stream') {
          setTimeout(() => triggerTtyStreamTurn(ws, m.id, m.text), 15);
        } else if (r2ToolMode === 'queued-repl') {
          handleQueuedReplSend(ws, m.id, m.text);
        } else {
          setTimeout(() => triggerR2Turn(ws, m.id, m.text || 'retry'), 15);
        }
      } else if (m.type === 'approve') {
        if (m.decision === 'approve') {
          ws.send(JSON.stringify({
            type: 'event_update',
            agentId: m.id,
            event: { id: m.eventId, type: 'tool', name: 'edit_file', status: 'done', args: { path: 'main.js' }, result: 'Edited main.js' },
          }));
        } else {
          ws.send(JSON.stringify({
            type: 'event_update',
            agentId: m.id,
            event: { id: m.eventId, type: 'tool', name: 'edit_file', status: 'error', args: { path: 'main.js' }, result: m.note || 'denied' },
          }));
        }
        setTimeout(() => {
          ws.send(JSON.stringify({
            type: 'event_update',
            agentId: m.id,
            event: { id: `asst-${Date.now()}`, type: 'assistant', streaming: false, content: `Handled:${m.decision}`, stats: { promptTokens: 2000, cachedTokens: 1000, outputTokens: 150, tokensPerSec: 28.0, ctxSize: 65536 } },
          }));
          ws.send(JSON.stringify({ type: 'agent_summary', agent: { id: m.id, role: 'coder', model: 'Qwen3.6-35B-A3B-UD-IQ3_S', status: 'idle', updatedAt: Date.now() } }));
        }, 15);
      }
    });
  });

  let queuedReplQueue = [];
  let queuedReplBusy = false;
  function triggerTtyStreamTurn(ws, id, text) {
    ws.send(JSON.stringify({ type: 'agent_summary', agent: { id, role: 'coder', status: 'running', lastTask: text, updatedAt: Date.now() } }));
    if (text.includes('no-delta')) {
      ws.send(JSON.stringify({
        type: 'event_update',
        agentId: id,
        event: {
          id: 'asst-nodelta',
          type: 'assistant',
          streaming: false,
          content: 'Non-delta answer body.\n\n<!-- tool-status-start:read_file -->\n**Status:**\n<!-- tool-status:1234567890abcdef -->',
          stats: { promptTokens: 400, cachedTokens: 200, outputTokens: 20, tokensPerSec: 24.0, ctxSize: 32768 },
        },
      }));
      ws.send(JSON.stringify({ type: 'agent_summary', agent: { id, role: 'coder', model: 'Qwen3.6-35B-A3B-UD-IQ3_S', status: 'idle', updatedAt: Date.now() } }));
      return;
    }
    ws.send(JSON.stringify({ type: 'event_update', agentId: id, event: { id: 't-rd', type: 'tool', name: 'read_file', status: 'done', args: { path: 'main.js' }, result: 'ok' } }));
    ws.send(JSON.stringify({ type: 'event_delta', agentId: id, eventId: 'asst-tty', field: 'content', text: 'First bullet answer ' }));
    setTimeout(() => {
      ws.send(JSON.stringify({ type: 'event_delta', agentId: id, eventId: 'asst-tty', field: 'content', text: 'continues cleanly across spinner tick.' }));
      ws.send(JSON.stringify({
        type: 'event_update',
        agentId: id,
        event: {
          id: 'asst-tty',
          type: 'assistant',
          streaming: false,
          content: 'First bullet answer continues cleanly across spinner tick.\n\n<!-- tool-status-start:read_file -->\n**Status from the tool (read file):**\n978 lines outside view.\n<!-- tool-status:abcdef1234567890 -->',
          stats: { promptTokens: 1400, cachedTokens: 2000, outputTokens: 128, tokensPerSec: 24.1, ctxSize: 32768 },
        },
      }));
      ws.send(JSON.stringify({ type: 'event_add', agentId: id, event: { id: 'n-rev', type: 'notice', content: 'Self-check: reviewing the work against the request…' } }));
      setTimeout(() => {
        ws.send(JSON.stringify({ type: 'event_update', agentId: id, event: { id: 'n-rev', type: 'notice', content: 'Self-check passed (0.5s).' } }));
        ws.send(JSON.stringify({ type: 'agent_summary', agent: { id, role: 'coder', model: 'Qwen3.6-35B-A3B-UD-IQ3_S', status: 'idle', updatedAt: Date.now() } }));
      }, 40);
    }, 180);
  }

  function handleQueuedReplSend(ws, id, text) {
    if (queuedReplBusy) {
      queuedReplQueue.push(text);
      return;
    }
    queuedReplBusy = true;
    ws.send(JSON.stringify({ type: 'agent_summary', agent: { id, role: 'coder', status: 'running', lastTask: text, updatedAt: Date.now() } }));
    setTimeout(() => {
      ws.send(JSON.stringify({ type: 'event_delta', agentId: id, eventId: `asst-q-${Date.now()}`, field: 'content', text: `Reply to: ${text}` }));
      ws.send(JSON.stringify({ type: 'event_update', agentId: id, event: { id: `asst-q-${Date.now()}`, type: 'assistant', streaming: false, content: `Reply to: ${text}`, stats: { promptTokens: 500, cachedTokens: 0, outputTokens: 30, tokensPerSec: 20.0, ctxSize: 32768 } } }));
      queuedReplBusy = false;
      ws.send(JSON.stringify({ type: 'agent_summary', agent: { id, role: 'coder', model: 'Qwen3.6-35B-A3B-UD-IQ3_S', status: 'idle', updatedAt: Date.now() } }));
      if (queuedReplQueue.length) {
        const nextText = queuedReplQueue.shift();
        setTimeout(() => handleQueuedReplSend(ws, id, nextText), 20);
      }
    }, 140);
  }

  function triggerR2Turn(ws, id, text) {
    ws.send(JSON.stringify({ type: 'agent_summary', agent: { id, role: 'coder', status: 'running', lastTask: text, updatedAt: Date.now() } }));
    if (r2ToolMode === 'approval-edit') {
      ws.send(JSON.stringify({ type: 'event_update', agentId: id, event: { id: 't-ap', type: 'tool', name: 'edit_file', status: 'awaiting_approval', args: { path: 'main.js' }, approval: 'Edit main.js' } }));
      return;
    }
    ws.send(JSON.stringify({ type: 'plan', agentId: id, plan: [{ step: 'Edit main', status: 'done' }] }));
    ws.send(JSON.stringify({ type: 'event_delta', agentId: id, eventId: 't-ed', field: 'output', text: 'streamed-tool-line\n' }));
    ws.send(JSON.stringify({ type: 'event_update', agentId: id, event: { id: 't-ed', type: 'tool', name: 'edit_file', status: 'done', args: { path: 'main.js' }, result: 'Edited main.js' } }));
    ws.send(JSON.stringify({ type: 'event_add', agentId: id, event: { id: `hk-1-${Date.now()}`, type: 'hook', event: 'postEdit', file: 'main.js', command: 'echo hook-post', ok: true, exitCode: 0, output: 'hook-post:main.js', durationMs: 5 } }));
    ws.send(JSON.stringify({ type: 'event_add', agentId: id, event: { id: `hk-2-${Date.now()}`, type: 'hook', event: 'preFinish', command: 'echo hook-done', ok: true, exitCode: 0, output: 'hook-done', durationMs: 4 } }));
    const isRetry = text === 'retry';
    ws.send(JSON.stringify({ type: 'event_update', agentId: id, event: { id: isRetry ? 'a-retry' : 'a-ok', type: 'assistant', streaming: false, content: isRetry ? 'Turn complete: retry.' : 'Turn complete.', stats: { promptTokens: 2500, cachedTokens: 500, outputTokens: 100, tokensPerSec: 24.5, ctxSize: 65536 } } }));
    ws.send(JSON.stringify({ type: 'agent_summary', agent: { id, role: 'coder', model: 'Qwen3.6-35B-A3B-UD-IQ3_S', status: 'idle', updatedAt: Date.now(), savings: { isLocal: true, actualUsd: 0, cloudEstimateUsd: 0.015, savedUsd: 0.015, refLabel: 'claude-sonnet' } } }));
  }

  await new Promise((r) => r2Server.listen(0, '127.0.0.1', r));
  const r2Port = r2Server.address().port;
  const r2Url = `http://127.0.0.1:${r2Port}`;

  // 25a. -c / --continue uses coder_latest_session & renders server-pushed hook events
  r2ToolMode = 'edit';
  r2Sent.length = 0;
  const contRes = await runBuffered(['--port', String(r2Port), '-w', r2Ws, '-c', '--stream-json', '--no-color', '-p', 'Finish refactor'], { baseUrl: r2Url });
  const latestReq = r2Sent.find((m) => m.type === 'coder_latest_session');
  const getAgentMsg = r2Sent.find((m) => m.type === 'get_agent');
  check('runCli -c queries coder_latest_session, resumes ws-latest, streams tool_output and renders server hook events',
    contRes.code === 0
    && Boolean(latestReq)
    && getAgentMsg?.id === 'ws-latest'
    && contRes.out.includes('"type":"tool_output"')
    && contRes.out.includes('streamed-tool-line')
    && contRes.out.includes('hook-post:main.js')
    && contRes.out.includes('hook-done'),
    JSON.stringify({ latestReq, getAgentMsg, out: contRes.out.slice(-500) }));

  // 25b. Thin-client prompt transmission: sends permissionMode in create_agent and leaves RUVO.md / Plan-mode / @file expansion to server
  r2ToolMode = 'approval-edit';
  r2Sent.length = 0;
  const acceptRes = await runBuffered(['--port', String(r2Port), '-w', r2Ws, '--permission-mode', 'accept-edits', '--no-selfcheck', '--no-color', '-p', 'Apply edit'], { baseUrl: r2Url });
  const acceptCreate = r2Sent.find((m) => m.type === 'create_agent');
  const acceptSendText = r2Sent.find((m) => m.type === 'send')?.text || '';

  r2Sent.length = 0;
  const planRes = await runBuffered(['--port', String(r2Port), '-w', r2Ws, '--permission-mode', 'plan', '--no-selfcheck', '--no-color', '-p', 'Design fix'], { baseUrl: r2Url });
  const planCreate = r2Sent.find((m) => m.type === 'create_agent');
  const planSendText = r2Sent.find((m) => m.type === 'send')?.text || '';
  check('CLI sends permissionMode to server and does NOT duplicate [Project instructions] or [Plan mode prompts client-side',
    acceptRes.code === 0 && acceptCreate?.permissionMode === 'accept-edits'
    && acceptSendText === 'Apply edit' && !acceptSendText.includes('[Project instructions]')
    && planRes.code === 0 && planCreate?.permissionMode === 'plan'
    && planSendText === 'Design fix' && !planSendText.includes('[Plan mode'),
    JSON.stringify({ acceptCreate, acceptSendText, planCreate, planSendText }));

  // 25c. Interactive REPL exercises thin server commands + new Web UI catch-up slash commands
  r2ToolMode = 'edit';
  r2Sent.length = 0;
  const r2In = new PassThrough();
  const r2OutChunks = [];
  const r2Out = new PassThrough();
  r2Out.on('data', (d) => r2OutChunks.push(d.toString('utf8')));
  const r2ReplPromise = runCli(['--port', String(r2Port), '-w', r2Ws, '--no-color'], {
    stdin: r2In, stdout: r2Out, stderr: r2Out, isTTY: false, password: 'ok', historyFile: path.join(tmp, 'r2-hist'), baseUrl: r2Url,
  });
  const waitForR2 = async (re, timeoutMs = 4000) => {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      if (re.test(r2OutChunks.join(''))) return true;
      await new Promise((r) => setTimeout(r, 20));
    }
    return false;
  };
  await waitForR2(/❯ /);
  r2In.write('/init\n');
  await waitForR2(/Created RUVO\.md/);
  r2In.write('/mode accept-edits\n');
  await waitForR2(/Permission mode: accept-edits/);
  r2In.write('/model\n');
  await waitForR2(/Pick model/);
  r2In.write('2\n');
  await waitForR2(/Switched model to Qwen3\.6-35B-A3B-UD-IQ3_S/);
  r2In.write('/greet Ada\n');
  await waitForR2(/id:r2-new/);
  r2In.write('/compact keep tests\n');
  await waitForR2(/Compacted conversation/);
  r2In.write('/checkpoint snap1\n');
  await waitForR2(/Saved cp-2/);
  r2In.write('/rewind cp-1\n');
  await waitForR2(/Rewound workspace to cp-1/);
  r2In.write('/finish\n');
  await waitForR2(/Finishing after current tool step/);
  r2In.write('/effort high\n');
  await waitForR2(/Effort: high/);
  r2In.write('/ctx 32768\n');
  await waitForR2(/Context size requested: 32768/);
  r2In.write('/budget 15\n');
  await waitForR2(/Work budget: 15/);
  r2In.write('/retry\n');
  await waitForR2(/Turn complete: retry/);
  await new Promise((r) => setTimeout(r, 30));
  r2In.write('/compare Qwen3.6-35B-A3B-UD-IQ3_S\n');
  await waitForR2(/Comparing answer/);
  r2In.write('/feedback good nice fix\n');
  await waitForR2(/Recorded up feedback/);
  r2In.write('/cost\n');
  await waitForR2(/saved ~\$0\./);
  r2In.write('/bestof 2 improve error handling\n');
  await waitForR2(/Best-of-2 merged attempt-1/);
  r2In.write('/exit\n');
  const r2ReplCode = await r2ReplPromise;
  const r2AllOut = r2OutChunks.join('');
  const r2SentMsgs = r2Sent.filter((m) => m.type === 'send').map((m) => m.text);
  check('interactive REPL routes /init, /mode, /model, /greet, /compact, /checkpoint, /rewind, /finish, /effort, /ctx, /budget, /retry, /compare, /feedback, /cost, /bestof through server WS',
    r2ReplCode === 0
    && fs.existsSync(path.join(r2Ws, 'RUVO.md'))
    && r2Sent.some((m) => m.type === 'coder_init_ruvo_md')
    && r2Sent.some((m) => m.type === 'update_agent' && m.patch?.permissionMode === 'accept-edits')
    && r2SentMsgs.includes('/greet Ada')
    && r2Sent.some((m) => m.type === 'compact_agent' && m.focus === 'keep tests')
    && r2Sent.some((m) => m.type === 'coder_checkpoint' && m.label === 'snap1')
    && r2Sent.some((m) => m.type === 'coder_rewind' && m.targetId === 'cp-1')
    && r2Sent.some((m) => m.type === 'finish')
    && r2Sent.some((m) => m.type === 'update_agent' && m.patch?.effort === 'high')
    && r2Sent.some((m) => m.type === 'update_agent' && m.patch?.numCtx === 32768)
    && r2Sent.some((m) => m.type === 'update_agent' && m.patch?.workBudget === 15)
    && r2Sent.some((m) => m.type === 'retry')
    && r2Sent.some((m) => m.type === 'compare_run' && m.eventId === 'a-retry')
    && r2Sent.some((m) => m.type === 'rate' && m.rating === 'up' && m.note === 'nice fix' && m.eventId === 'a-retry')
    && r2Sent.some((m) => m.type === 'coder_bestof' && m.count === 2 && m.prompt === 'improve error handling')
    && r2AllOut.includes('Switched model to Qwen3.6-35B-A3B-UD-IQ3_S')
    && r2AllOut.includes('Update Todos (1/1 done)')
    && r2AllOut.includes('saved ~$'),
    r2AllOut.slice(-700));

  // 25d. TTY Shift+Tab & Ctrl+G permission-mode cycling + Tab command descriptions
  const ttyIn = new PassThrough();
  const ttyChunks = [];
  const ttyOut = new PassThrough();
  ttyOut.on('data', (d) => ttyChunks.push(d.toString('utf8')));
  const ttyPromise = runCli(['--port', String(r2Port), '-w', r2Ws, '--no-color'], {
    stdin: ttyIn, stdout: ttyOut, stderr: ttyOut, isTTY: true, plain: true, password: 'ok', historyFile: path.join(tmp, 'tty-hist'), baseUrl: r2Url,
  });
  const waitForTty = async (re, timeoutMs = 4000) => {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      if (re.test(ttyChunks.join(''))) return true;
      await new Promise((r) => setTimeout(r, 20));
    }
    return false;
  };
  await waitForTty(/❯ /);
  ttyIn.write('\x1b[Z'); // Shift+Tab -> accept-edits
  await waitForTty(/accept edits on \(shift\+tab to cycle\)/);
  ttyIn.write('\x07'); // Ctrl+G fallback -> plan
  await waitForTty(/plan mode on \(shift\+tab to cycle\)/);
  ttyIn.write('/mo');
  await waitForTty(/Pick a local or cloud model/);
  ttyIn.write('\x1b');
  await new Promise((r) => setTimeout(r, 180));
  ttyIn.write('\x15/exit\n');
  const ttyCode = await ttyPromise;
  const ttyAll = ttyChunks.join('');
  check('TTY REPL cycles permission mode live in hint line with Shift+Tab & Ctrl+G and renders /command menu while typing',
    ttyCode === 0 && ttyAll.includes('accept edits on (shift+tab to cycle)') && ttyAll.includes('plan mode on (shift+tab to cycle)') && ttyAll.includes('Pick a local or cloud model'),
    ttyAll.slice(-500));

  // 25e. Bug (1): TTY streamed answer isn't overwritten by spinner ticks & falls back cleanly on non-delta updates
  r2ToolMode = 'tty-stream';
  const streamIn = new PassThrough();
  const streamChunks = [];
  const streamOut = new PassThrough();
  streamOut.on('data', (d) => streamChunks.push(d.toString('utf8')));
  const streamPromise = runCli(['--port', String(r2Port), '-w', r2Ws, '--no-color'], {
    stdin: streamIn, stdout: streamOut, stderr: streamOut, isTTY: true, plain: true, password: 'ok', historyFile: path.join(tmp, 'stream-hist'), baseUrl: r2Url,
  });
  const waitForStream = async (re, timeoutMs = 4000) => {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      if (re.test(streamChunks.join(''))) return true;
      await new Promise((r) => setTimeout(r, 20));
    }
    return false;
  };
  await waitForStream(/❯ /);
  streamIn.write('explain coderworkspace\n');
  await waitForStream(/Self-check passed/);
  await waitForStream(/❯ /);
  streamIn.write('check no-delta fallback\n');
  await waitForStream(/Non-delta answer body\./);
  await waitForStream(/❯ /);
  streamIn.write('/exit\n');
  const streamCode = await streamPromise;
  const streamAll = streamChunks.join('');
  const firstAnswerPos = streamAll.indexOf('● First bullet answer');
  const endAnswerPos = streamAll.indexOf('continues cleanly across spinner tick.');
  const betweenAnswer = firstAnswerPos >= 0 && endAnswerPos > firstAnswerPos ? streamAll.slice(firstAnswerPos, endAnswerPos) : '\r\x1b[2K';
  check('TTY streamed answer preserves all tokens across spinner intervals, strips internal comments, and prints non-delta fallback answers',
    streamCode === 0
    && !betweenAnswer.includes('\r\x1b[2K')
    && streamAll.includes('First bullet answer continues cleanly across spinner tick.')
    && streamAll.includes('Self-check: reviewing the work against the request…')
    && streamAll.includes('Self-check passed (0.5s).')
    && streamAll.includes('Non-delta answer body.')
    && !streamAll.includes('<!-- tool-status'),
    JSON.stringify({ streamCode, betweenAnswer, tail: streamAll.slice(-400) }));

  // 25e2. Full-screen TUI mode (the default on a real terminal): while the alternate screen is up, every
  // write must be a whole synchronized frame. A stray direct write (banner, "Session:" line, streamed
  // tokens) draws over the frame, which is how the first live run looked garbled.
  {
    const writes = [];
    const tIn = new PassThrough();
    const tOut = new PassThrough();
    tOut.columns = 100;
    tOut.rows = 30;
    tOut.isTTY = true;
    tOut.on('data', (d) => writes.push(d.toString('utf8')));
    const tPromise = runCli(['--port', String(r2Port), '-w', r2Ws, '--no-color'], {
      stdin: tIn, stdout: tOut, stderr: tOut, isTTY: true, password: 'ok', historyFile: path.join(tmp, 'tui-hist'), baseUrl: r2Url,
    });
    // Rebuild the visible screen from the frame writes (cursor moves + text), like a terminal would.
    const screen = () => {
      const grid = Array.from({ length: 30 }, () => []);
      let row = 0;
      let col = 0;
      const all = writes.join('');
      const start = all.lastIndexOf('\x1b[?1049h');
      const re = /\x1b\[(\d+);(\d+)H|\x1b\[2?K|\x1b\[[0-9;?<>]*[A-Za-z~]|\x1b[()][0-9A-Za-z]|\r|\n|([^\x1b\r\n])/gu;
      for (const m of all.slice(Math.max(0, start)).matchAll(re)) {
        if (m[1]) { row = Number(m[1]) - 1; col = Number(m[2]) - 1; } else if (m[0] === '\x1b[2K') { if (grid[row]) grid[row] = []; } else if (m[0] === '\x1b[K') grid[row]?.splice(col);
        else if (m[0] === '\n') row = Math.min(29, row + 1);
        else if (m[0] === '\r') col = 0;
        else if (m[3] && grid[row]) { grid[row][col] = m[3]; col += 1; }
      }
      return grid.map((r) => Array.from(r, (ch) => ch || ' ').join('').trimEnd());
    };
    const waitScreen = async (re, timeoutMs = 5000) => {
      const t0 = Date.now();
      while (Date.now() - t0 < timeoutMs) {
        if (re.test(screen().join('\n'))) return true;
        await new Promise((r) => setTimeout(r, 25));
      }
      return false;
    };
    const ready = await waitScreen(/Welcome to Ruvo Coder/);
    tIn.write('explain coderworkspace');
    tIn.write('\r');
    const answered = await waitScreen(/First bullet answer continues cleanly across spinner tick\./);
    const shown = screen();
    // /model opens the arrow-key picker in full-screen mode (it printed a long list before, 2026-12-16);
    // Esc closes it without switching.
    tIn.write('/model');
    tIn.write('\r');
    const pickerShown = await waitScreen(/Pick Model[\s\S]*Qwen3\.6-35B-A3B-UD-IQ3_S/);
    const printedList = /Pick model \(# or name/.test(screen().join('\n'));
    tIn.write('\x1b');
    await new Promise((r) => setTimeout(r, 150));
    const pickerClosed = !/Pick Model/.test(screen().join('\n'));
    check('full-screen TUI: /model opens the picker (not a printed list) and Esc closes it', pickerShown && !printedList && pickerClosed,
      JSON.stringify({ pickerShown, printedList, pickerClosed, screen: screen() }));
    tIn.write('/exit');
    tIn.write('\r');
    const tCode = await Promise.race([tPromise, new Promise((r) => setTimeout(() => r('timeout'), 5000))]);
    const all = writes.join('');
    const enter = all.indexOf('\x1b[?1049h');
    const exit = all.lastIndexOf('\x1b[?1049l');
    // Inside the alternate screen, only frames (wrapped in ?2026h … ?2026l) and bare mode switches may appear.
    const inside = enter >= 0 && exit > enter ? all.slice(enter + 8, exit) : '';
    const stray = inside.replace(/\x1b\[\?2026h[\s\S]*?\x1b\[\?2026l/g, '').replace(/\x1b\[[0-9;?<>]*[A-Za-z~]/g, '');
    check('full-screen TUI: welcome, prompt echo and streamed answer appear inside frames, nothing is drawn over them, exit restores the screen',
      tCode === 0 && ready && answered && enter >= 0 && exit > enter && stray === ''
      && shown.some((l) => /❯ explain coderworkspace/.test(l))
      && shown.some((l) => /● First bullet answer/.test(l))
      && !inside.replace(/\x1b\[\?2026h[\s\S]*?\x1b\[\?2026l/g, '').includes('Session:'),
      JSON.stringify({ tCode, ready, answered, enter, exit, stray: stray.slice(0, 300), shown }));
  }

  // 25f. Bug (3): Interactive REPL stays open after mid-turn queued message and returns to prompt for follow-up
  r2ToolMode = 'queued-repl';
  queuedReplQueue = [];
  queuedReplBusy = false;
  const qIn = new PassThrough();
  const qChunks = [];
  const qOut = new PassThrough();
  qOut.on('data', (d) => qChunks.push(d.toString('utf8')));
  let qExited = false;
  const qPromise = runCli(['--port', String(r2Port), '-w', r2Ws, '--no-color'], {
    stdin: qIn, stdout: qOut, stderr: qOut, isTTY: false, password: 'ok', historyFile: path.join(tmp, 'queued-hist'), baseUrl: r2Url,
  }).then((code) => { qExited = true; return code; });
  const waitForQ = async (re, timeoutMs = 4000) => {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      if (re.test(qChunks.join(''))) return true;
      await new Promise((r) => setTimeout(r, 20));
    }
    return false;
  };
  await waitForQ(/❯ /);
  qIn.write('first question\n');
  await new Promise((r) => setTimeout(r, 50));
  qIn.write('queued follow-up\n');
  await waitForQ(/Queued message for the running agent…/);
  await waitForQ(/Reply to: queued follow-up/);
  await waitForQ(/id:r2-new/);
  await new Promise((r) => setTimeout(r, 60));
  const stayedOpenAfterQueue = !qExited;
  qIn.write('third follow-up\n');
  await waitForQ(/Reply to: third follow-up/);
  qIn.write('/exit\n');
  const qCode = await qPromise;
  const qAll = qChunks.join('');
  check('interactive REPL handles mid-turn queued messages and stays open at prompt until /exit',
    qCode === 0 && stayedOpenAfterQueue && qAll.includes('Reply to: first question') && qAll.includes('Reply to: queued follow-up') && qAll.includes('Reply to: third follow-up'),
    JSON.stringify({ qCode, stayedOpenAfterQueue, tail: qAll.slice(-400) }));

  // 25g. Issue (3) & (4): stripToolStatusBlocks + tool status kept off spinner/answer + late notice redrawn above ❯ prompt
  const strippedUnit = stripToolStatusBlocks('Answer line.\n\n<!-- tool-status-start:read_file -->\n**Status from the tool (read file):**\n978 lines outside view.\n<!-- tool-status:1234567890abcdef -->');
  const strippedBare = stripToolStatusBlocks('Answer line.\n\n**Status from the tool (read file):**\n978 lines outside view.');
  check('stripToolStatusBlocks strips both marked and bare Status-from-tool blocks while keeping answer text',
    strippedUnit === 'Answer line.' && strippedBare === 'Answer line.', JSON.stringify({ strippedUnit, strippedBare }));

  r2ToolMode = 'tty-stream';
  let activeMockWs = null;
  r2Wss.once('connection', (sock) => { activeMockWs = sock; });
  const lateIn = new PassThrough();
  const lateChunks = [];
  const lateOut = new PassThrough();
  lateOut.on('data', (d) => lateChunks.push(d.toString('utf8')));
  const latePromise = runCli(['--port', String(r2Port), '-w', r2Ws, '--no-color'], {
    stdin: lateIn, stdout: lateOut, stderr: lateOut, isTTY: true, plain: true, password: 'ok', historyFile: path.join(tmp, 'late-hist'), baseUrl: r2Url,
  });
  const waitForLate = async (re, timeoutMs = 4000) => {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      if (re.test(lateChunks.join(''))) return true;
      await new Promise((r) => setTimeout(r, 20));
    }
    return false;
  };
  await waitForLate(/❯ /);
  lateIn.write('explain coderworkspace\n');
  await waitForLate(/Self-check passed/);
  await waitForLate(/❯ /);
  // Server pushes a late background notice (e.g. lesson extraction) while the prompt is already displayed
  activeMockWs?.send(JSON.stringify({
    type: 'event_add',
    agentId: 'r2-new',
    event: { id: 'n-late', type: 'notice', content: 'Proposed 3 lessons for future tasks; they wait for review and aren\'t used until approved.' },
  }));
  await waitForLate(/Proposed 3 lessons for future tasks/);
  await new Promise((r) => setTimeout(r, 40));
  lateIn.write('/exit\n');
  const lateCode = await latePromise;
  const lateAll = lateChunks.join('');
  const noticePos = lateAll.indexOf('· Proposed 3 lessons for future tasks');
  const lastPromptAfterNotice = lateAll.lastIndexOf('❯ ');
  check('tool status stays out of streamed answer/spinner and late notice prints above redrawn ❯ prompt',
    lateCode === 0
    && !lateAll.includes('Status from the tool')
    && !lateAll.includes('lines outside view')
    && noticePos >= 0
    && /\x1b\[J/.test(lateAll.slice(Math.max(0, noticePos - 40), noticePos))
    && lastPromptAfterNotice > noticePos,
    JSON.stringify({ lateCode, noticePos, lastPromptAfterNotice, tail: lateAll.slice(-400) }));

  r2Wss.close();
  await new Promise((r) => r2Server.close(r));

  // 25h. Issue (1): Drop WS mid-turn -> auto-reconnect, re-attach same session, resend unaccepted message
  let recConnCount = 0;
  let recAgentCreated = false;
  const recHistory = [];
  const recReceived = [];
  const recServer = http.createServer((req, res) => {
    if (req.url === '/api/login' && req.method === 'POST') {
      res.writeHead(200, { 'set-cookie': 'sid=rec; Path=/' });
      res.end(JSON.stringify({ ok: true }));
      return;
    }
    res.writeHead(404);
    res.end();
  });
  const recWss = new WebSocketServer({ server: recServer });
  recWss.on('connection', (ws) => {
    recConnCount++;
    ws.send(JSON.stringify({
      type: 'init',
      version: '0.30.0',
      models: [{ name: 'Qwen3.6-35B-A3B-UD-IQ3_S', tools: true, ctx: 32768 }],
      agents: recAgentCreated ? [{ id: 'rec-1', role: 'coder', name: 'CLI: rec', model: 'Qwen3.6-35B-A3B-UD-IQ3_S', workspace: r2Ws, status: 'idle', updatedAt: Date.now() }] : [],
    }));
    ws.on('message', (raw) => {
      const m = JSON.parse(raw);
      recReceived.push(m);
      if (m.type === 'coder_commands') {
        ws.send(JSON.stringify({ type: 'coder_commands_list', agentId: m.id, builtin: [], custom: [] }));
      } else if (m.type === 'create_agent') {
        recAgentCreated = true;
        ws.send(JSON.stringify({ type: 'agent_created', id: 'rec-1', name: m.name, model: m.model, permissionMode: m.permissionMode }));
      } else if (m.type === 'get_agent') {
        ws.send(JSON.stringify({
          type: 'agent_full',
          agentId: m.id,
          agent: { id: m.id, role: 'coder', model: 'Qwen3.6-35B-A3B-UD-IQ3_S', permissionMode: 'ask', ctxSize: 32768, status: 'idle', plan: [], events: recHistory },
        }));
      } else if (m.type === 'send') {
        if (recConnCount === 1) {
          // Accept Turn 1, start running, then drop the socket mid-turn BEFORE acknowledging/answering Turn 1!
          recHistory.push({ id: 'u1', type: 'user', content: m.text });
          ws.send(JSON.stringify({ type: 'event_add', agentId: m.id, event: { id: 'u1', type: 'user', content: m.text } }));
          ws.send(JSON.stringify({ type: 'agent_summary', agent: { id: m.id, role: 'coder', status: 'running', lastTask: m.text, updatedAt: Date.now() } }));
          setTimeout(() => ws.terminate(), 40);
          return;
        }
        // Reconnected connection receives the queued/unaccepted follow-up message and answers it cleanly
        const uid = `u-${recHistory.length + 1}`;
        recHistory.push({ id: uid, type: 'user', content: m.text });
        ws.send(JSON.stringify({ type: 'event_add', agentId: m.id, event: { id: uid, type: 'user', content: m.text } }));
        ws.send(JSON.stringify({ type: 'agent_summary', agent: { id: m.id, role: 'coder', status: 'running', lastTask: m.text, updatedAt: Date.now() } }));
        setTimeout(() => {
          const ansText = `Recovered answer for: ${m.text}`;
          recHistory.push({ id: 'a-rec', type: 'assistant', streaming: false, content: ansText });
          ws.send(JSON.stringify({ type: 'event_update', agentId: m.id, event: { id: 'a-rec', type: 'assistant', streaming: false, content: ansText, stats: { promptTokens: 300, cachedTokens: 0, outputTokens: 20, tokensPerSec: 20, ctxSize: 32768 } } }));
          ws.send(JSON.stringify({ type: 'agent_summary', agent: { id: m.id, role: 'coder', model: 'Qwen3.6-35B-A3B-UD-IQ3_S', status: 'idle', updatedAt: Date.now() } }));
        }, 25);
      }
    });
  });
  await new Promise((r) => recServer.listen(0, '127.0.0.1', r));
  const recPort = recServer.address().port;
  const recUrl = `http://127.0.0.1:${recPort}`;
  const recIn = new PassThrough();
  const recChunks = [];
  const recOut = new PassThrough();
  recOut.on('data', (d) => recChunks.push(d.toString('utf8')));
  const recPromise = runCli(['--port', String(recPort), '-w', r2Ws, '--no-color'], {
    stdin: recIn, stdout: recOut, stderr: recOut, isTTY: false, password: 'ok', historyFile: path.join(tmp, 'rec-hist'), baseUrl: recUrl,
    heartbeatIntervalMs: 80, heartbeatTimeoutMs: 80, reconnectDelaysMs: [30, 60, 100], stopAckTimeoutMs: 60,
  });
  const waitForRec = async (re, timeoutMs = 4000) => {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      if (re.test(recChunks.join(''))) return true;
      await new Promise((r) => setTimeout(r, 20));
    }
    return false;
  };
  await waitForRec(/❯ /);
  recIn.write('first question before restart\n');
  await waitForRec(/Lost connection to Ruvo/);
  // User sends a message while socket is disconnected/reconnecting — it must be queued & sent after reattach
  recIn.write('message during drop\n');
  await waitForRec(/Recovered answer for: message during drop/);
  await waitForRec(/❯ /);
  recIn.write('/exit\n');
  const recCode = await recPromise;
  const recAll = recChunks.join('');
  check('mid-turn WS drop auto-reconnects with backoff, re-attaches same session, and resends unaccepted message',
    recCode === 0
    && recConnCount >= 2
    && recReceived.some((m) => m.type === 'get_agent' && m.id === 'rec-1')
    && recAll.includes('✓ Reconnected to Ruvo (session rec-1).')
    && recAll.includes('Recovered answer for: message during drop'),
    JSON.stringify({ recCode, recConnCount, recReceived, tail: recAll.slice(-450) }));
  recWss.close();
  await new Promise((r) => recServer.close(r));

  // 25i. Issue (1) heartbeat + permanent loss -> detects dead socket via ping timeout, emits clear error, returns to ❯ prompt
  let hbSock = null;
  const hbServer = http.createServer((req, res) => {
    if (req.url === '/api/login' && req.method === 'POST') {
      res.writeHead(200, { 'set-cookie': 'sid=hb; Path=/' });
      res.end(JSON.stringify({ ok: true }));
      return;
    }
    res.writeHead(404);
    res.end();
  });
  const hbWss = new WebSocketServer({ server: hbServer });
  hbWss.on('connection', (ws) => {
    hbSock = ws;
    ws.send(JSON.stringify({ type: 'init', version: '0.30.0', models: [{ name: 'Qwen3.6-35B-A3B-UD-IQ3_S', tools: true, ctx: 32768 }], agents: [] }));
    ws.on('message', (raw) => {
      const m = JSON.parse(raw);
      if (m.type === 'create_agent') ws.send(JSON.stringify({ type: 'agent_created', id: 'hb-1', name: m.name, model: m.model, permissionMode: 'ask' }));
      else if (m.type === 'coder_commands') ws.send(JSON.stringify({ type: 'coder_commands_list', agentId: m.id, builtin: [], custom: [] }));
      else if (m.type === 'send') {
        ws.send(JSON.stringify({ type: 'agent_summary', agent: { id: m.id, role: 'coder', status: 'running', updatedAt: Date.now() } }));
        // Simulate frozen/silently hung TCP connection so server never replies to pings, then shut server down
        setTimeout(() => {
          try { hbSock?._socket?.pause(); } catch { /* ignore */ }
          hbWss.clients.forEach((c) => { try { c.removeAllListeners(); } catch { /* ignore */ } });
          hbServer.close();
        }, 30);
      }
    });
  });
  await new Promise((r) => hbServer.listen(0, '127.0.0.1', r));
  const hbPort = hbServer.address().port;
  const hbUrl = `http://127.0.0.1:${hbPort}`;
  const hbIn = new PassThrough();
  const hbChunks = [];
  const hbOut = new PassThrough();
  hbOut.on('data', (d) => hbChunks.push(d.toString('utf8')));
  const hbPromise = runCli(['--port', String(hbPort), '-w', r2Ws, '--no-color'], {
    stdin: hbIn, stdout: hbOut, stderr: hbOut, isTTY: false, password: 'ok', historyFile: path.join(tmp, 'hb-hist'), baseUrl: hbUrl,
    heartbeatIntervalMs: 50, heartbeatTimeoutMs: 60, reconnectDelaysMs: [20, 30], stopAckTimeoutMs: 60,
  });
  const waitForHb = async (re, timeoutMs = 4000) => {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      if (re.test(hbChunks.join(''))) return true;
      await new Promise((r) => setTimeout(r, 20));
    }
    return false;
  };
  await waitForHb(/❯ /);
  hbIn.write('hanging question\n');
  await waitForHb(/✗ Lost connection to Ruvo/);
  await waitForHb(/❯ /);
  hbIn.write('/exit\n');
  const hbCode = await hbPromise;
  try { hbSock?.terminate(); } catch { /* ignore */ }
  hbWss.close();
  const hbAll = hbChunks.join('');
  check('heartbeat timeout detects dead socket, reports lost connection after backoff, and returns to ❯ prompt',
    hbCode === 0 && hbAll.includes('heartbeat timeout') && hbAll.includes('✗ Lost connection to Ruvo'),
    hbAll.slice(-450));

  // 25j. Issue (2): Double Ctrl+C exits non-zero (130) when socket is dead OR when stop is unacknowledged
  const ctrlServer = http.createServer((req, res) => {
    if (req.url === '/api/login' && req.method === 'POST') {
      res.writeHead(200, { 'set-cookie': 'sid=ctrl; Path=/' });
      res.end(JSON.stringify({ ok: true }));
      return;
    }
    res.writeHead(404);
    res.end();
  });
  const ctrlWss = new WebSocketServer({ server: ctrlServer });
  let ctrlMode = 'dead-drop';
  ctrlWss.on('connection', (ws) => {
    ws.send(JSON.stringify({ type: 'init', version: '0.30.0', models: [{ name: 'Qwen3.6-35B-A3B-UD-IQ3_S', tools: true, ctx: 32768 }], agents: [] }));
    ws.on('message', (raw) => {
      const m = JSON.parse(raw);
      if (m.type === 'create_agent') ws.send(JSON.stringify({ type: 'agent_created', id: 'ctrl-1', name: m.name, model: m.model, permissionMode: 'ask' }));
      else if (m.type === 'coder_commands') ws.send(JSON.stringify({ type: 'coder_commands_list', agentId: m.id, builtin: [], custom: [] }));
      else if (m.type === 'send') {
        ws.send(JSON.stringify({ type: 'agent_summary', agent: { id: m.id, role: 'coder', status: 'running', updatedAt: Date.now() } }));
        if (ctrlMode === 'dead-drop') setTimeout(() => ws.terminate(), 25);
        // in 'no-ack' mode, intentionally ignore `stop` and never send `agent_stop_checked`
      }
    });
  });
  await new Promise((r) => ctrlServer.listen(0, '127.0.0.1', r));
  const ctrlPort = ctrlServer.address().port;
  const ctrlUrl = `http://127.0.0.1:${ctrlPort}`;

  const c1In = new PassThrough();
  const c1Chunks = [];
  const c1Out = new PassThrough();
  c1Out.on('data', (d) => c1Chunks.push(d.toString('utf8')));
  const c1Promise = runCli(['--port', String(ctrlPort), '-w', r2Ws, '--no-color'], {
    stdin: c1In, stdout: c1Out, stderr: c1Out, isTTY: true, password: 'ok', historyFile: path.join(tmp, 'c1-hist'), baseUrl: ctrlUrl,
    heartbeatIntervalMs: 5000, heartbeatTimeoutMs: 5000, reconnectDelaysMs: [4000, 4000], stopAckTimeoutMs: 50,
  });
  const waitForC1 = async (re, timeoutMs = 4000) => {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      if (re.test(c1Chunks.join(''))) return true;
      await new Promise((r) => setTimeout(r, 20));
    }
    return false;
  };
  await waitForC1(/❯ /);
  c1In.write('start then die\n');
  await waitForC1(/Reconnecting to Ruvo|Lost connection to Ruvo/);
  c1In.write('\x03');
  await waitForC1(/press Ctrl\+C again to exit/);
  c1In.write('\x03');
  const c1Code = await c1Promise;

  ctrlMode = 'no-ack';
  const c2In = new PassThrough();
  const c2Chunks = [];
  const c2Out = new PassThrough();
  c2Out.on('data', (d) => c2Chunks.push(d.toString('utf8')));
  const c2Promise = runCli(['--port', String(ctrlPort), '-w', r2Ws, '--no-color'], {
    stdin: c2In, stdout: c2Out, stderr: c2Out, isTTY: true, password: 'ok', historyFile: path.join(tmp, 'c2-hist'), baseUrl: ctrlUrl,
    heartbeatIntervalMs: 5000, heartbeatTimeoutMs: 5000, reconnectDelaysMs: [4000], stopAckTimeoutMs: 50,
  });
  const waitForC2 = async (re, timeoutMs = 4000) => {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      if (re.test(c2Chunks.join(''))) return true;
      await new Promise((r) => setTimeout(r, 20));
    }
    return false;
  };
  await waitForC2(/❯ /);
  c2In.write('start then ignore stop\n');
  await new Promise((r) => setTimeout(r, 40));
  c2In.write('\x03');
  await waitForC2(/Stop not acknowledged by Ruvo/);
  c2In.write('\x03');
  const c2Code = await c2Promise;
  check('double Ctrl+C exits cleanly with code 130 when socket is dead or stop goes unacknowledged',
    c1Code === 130 && c2Code === 130,
    JSON.stringify({ c1Code, c2Code, c1Tail: c1Chunks.join('').slice(-250), c2Tail: c2Chunks.join('').slice(-250) }));

  ctrlWss.close();
  await new Promise((r) => ctrlServer.close(r));

  // 25k. Snapshot tests for Claude Code visual components (input box, hint line, picker menu, diff block, turn summary)
  const boxEmpty = formatInputBox({ lines: [''], width: 64, label: 'ruvo', color: false });
  const boxMulti = formatInputBox({ lines: ['first line', 'second line'], width: 64, color: false });
  check('formatInputBox renders closed box with workspace label, placeholder, and grows vertically for multi-line input',
    boxEmpty.split('\n').length === 3
    && boxEmpty.includes('╭') && boxEmpty.includes('ruvo ─╮') && boxEmpty.includes('╰')
    && boxEmpty.includes('│ ❯ Try "fix a bug" or type / for commands')
    && boxMulti.split('\n').length === 4
    && boxMulti.includes('│ ❯ first line') && boxMulti.includes('│   second line'),
    `${boxEmpty}\n---\n${boxMulti}`);

  const busyThought = formatBusyStatus({ frame: 0, phase: 'Thinking…', elapsedMs: 7000, thoughtMs: 5000, outputTokens: 493, color: false });
  const busyClamped = formatBusyStatus({ frame: 0, phase: 'Pondering…', elapsedMs: 14000, thoughtMs: 3000, outputTokens: 63, tokensPerSec: 18.9, usedTokens: 7500, ctxSize: 32768, maxWidth: 80, color: false });
  const summaryMorning = formatTurnSummary({ elapsedMs: 13000, outputTokens: 148, tokensPerSec: 24.4, now: new Date(2026, 11, 16, 8, 0, 0), verb: 'Baked', color: false });
  check('formatBusyStatus shows thought duration, clamps cleanly to maxWidth, and formatTurnSummary renders ✻ Worked/Baked · done clock line',
    busyThought === '✻ Thinking… (7s · ↓ 493 tokens · thought for 5s · esc to interrupt)'
    && busyClamped.length <= 80 && !busyClamped.includes('\n') && busyClamped.includes('↓ 63 tokens')
    && summaryMorning === '✻ Baked for 13s · ↓ 148 tokens · 24.4 tok/s · done 8:00 AM',
    `${busyThought}\n${busyClamped}\n${summaryMorning}`);

  const hintAsk = formatHintLine({ permissionMode: 'ask', model: 'Qwen3.6-35B-A3B-UD-IQ3_S', usedTokens: 8000, ctxSize: 32768, width: 76, color: false });
  const hintEdit = formatHintLine({ permissionMode: 'accept-edits', model: 'Qwen3.6-35B-A3B-UD-IQ3_S', usedTokens: 8000, ctxSize: 32768, width: 76, color: false });
  const hintPlan = formatHintLine({ permissionMode: 'plan', model: 'Qwen3.6-35B-A3B-UD-IQ3_S', usedTokens: 16384, ctxSize: 32768, width: 76, color: false });
  const hintAuto = formatHintLine({ permissionMode: 'auto', model: 'cloud:chatgpt/gpt-6.2', usedTokens: 0, ctxSize: 0, width: 76, color: false });
  check('formatHintLine renders ask/accept-edits/plan/auto left hints and right-aligned model + ctx %',
    hintAsk.includes('? for shortcuts') && hintAsk.includes('Qwen3.6-35B-A3B-UD-IQ3_S · ctx 24%')
    && hintEdit.includes('⏵⏵ accept edits on (shift+tab to cycle)')
    && hintPlan.includes('⏸ plan mode on (shift+tab to cycle)') && hintPlan.includes('ctx 50%')
    && hintAuto.includes('⏵⏵ auto mode on (shift+tab to cycle)') && hintAuto.endsWith('gpt-6.2'),
    [hintAsk, hintEdit, hintPlan, hintAuto].join('\n'));

  const menuSnap = formatPickerMenu([
    { name: '/mode', desc: 'Switch permission mode', scope: 'builtin' },
    { name: '/model', desc: 'Pick model', scope: 'builtin' },
    { name: '/greet', desc: 'Say hi', scope: 'project' },
  ], { selected: 1, width: 72, color: false });
  check('formatPickerMenu renders selection pointer, aligned descriptions, and custom scope tag',
    menuSnap.includes('  /mode') && menuSnap.includes('❯ /model') && menuSnap.includes('[project]'),
    menuSnap);

  const uniDiff = formatDiffBlock(['@@ -10,2 +10,2 @@', '-oldLine();', '+newLine();'], { color: true, hiddenCount: 2 }).join('\n');
  check('formatDiffBlock numbers unified diff lines with green/red backgrounds and expand footer',
    stripAnsi(uniDiff).includes('10 - oldLine();')
    && stripAnsi(uniDiff).includes('10 + newLine();')
    && /\x1b\[48;5;52m/.test(uniDiff) && /\x1b\[48;5;22m/.test(uniDiff)
    && uniDiff.includes('… +2 lines (ctrl+o to expand)'),
    uniDiff);

  // 25l. Interactive TTY check: Ctrl+O expand toggle, @file picker nav, numbered approvals (2 / 3+note), multi-line box
  const uxSent = [];
  const uxServer = http.createServer((req, res) => {
    if (req.url === '/api/login' && req.method === 'POST') {
      res.writeHead(200, { 'set-cookie': 'sid=ux; Path=/' });
      res.end(JSON.stringify({ ok: true }));
      return;
    }
    res.writeHead(404);
    res.end();
  });
  const uxWss = new WebSocketServer({ server: uxServer });
  let uxPhase = 'long-tool';
  uxWss.on('connection', (ws) => {
    ws.send(JSON.stringify({
      type: 'init',
      version: '0.30.0',
      models: [{ name: 'Qwen3.6-35B-A3B-UD-IQ3_S', tools: true, ctx: 32768 }],
      agents: [],
    }));
    ws.on('message', (raw) => {
      const m = JSON.parse(raw);
      uxSent.push(m);
      if (m.type === 'create_agent') ws.send(JSON.stringify({ type: 'agent_created', id: 'ux-1', name: m.name, model: m.model, permissionMode: 'ask' }));
      else if (m.type === 'coder_commands') ws.send(JSON.stringify({ type: 'coder_commands_list', agentId: m.id, builtin: [], custom: [] }));
      else if (m.type === 'send') {
        ws.send(JSON.stringify({ type: 'agent_summary', agent: { id: m.id, role: 'coder', status: 'running', updatedAt: Date.now() } }));
        if (uxPhase === 'long-tool') {
          const sixLines = 'line 1 alpha\nline 2 beta\nline 3 gamma\nline 4 delta\nline 5 epsilon\nline 6 zeta';
          ws.send(JSON.stringify({ type: 'event_update', agentId: m.id, event: { id: 't-long', type: 'tool', name: 'read_file', status: 'done', args: { path: 'main.js' }, result: sixLines } }));
          ws.send(JSON.stringify({ type: 'event_update', agentId: m.id, event: { id: 'a-long', type: 'assistant', streaming: false, content: 'Read 6 lines cleanly.', stats: { promptTokens: 400, cachedTokens: 100, outputTokens: 20, tokensPerSec: 25, ctxSize: 32768 } } }));
          ws.send(JSON.stringify({ type: 'agent_summary', agent: { id: m.id, role: 'coder', model: 'Qwen3.6-35B-A3B-UD-IQ3_S', status: 'idle', updatedAt: Date.now() } }));
        } else {
          ws.send(JSON.stringify({ type: 'event_update', agentId: m.id, event: { id: `ap-${uxSent.length}`, type: 'tool', name: 'run_command', status: 'awaiting_approval', args: { command: 'npm test' }, approval: 'Run npm test' } }));
        }
      } else if (m.type === 'approve') {
        ws.send(JSON.stringify({ type: 'event_update', agentId: m.id, event: { id: m.eventId, type: 'tool', name: 'run_command', status: m.decision === 'always' ? 'done' : 'error', args: { command: 'npm test' }, result: m.note || 'ok' } }));
        ws.send(JSON.stringify({ type: 'event_update', agentId: m.id, event: { id: `as-${Date.now()}`, type: 'assistant', streaming: false, content: `Approved:${m.decision}:${m.note || ''}`, stats: { promptTokens: 100, cachedTokens: 0, outputTokens: 10, tokensPerSec: 20, ctxSize: 32768 } } }));
        ws.send(JSON.stringify({ type: 'agent_summary', agent: { id: m.id, role: 'coder', model: 'Qwen3.6-35B-A3B-UD-IQ3_S', status: 'idle', updatedAt: Date.now() } }));
      }
    });
  });
  await new Promise((r) => uxServer.listen(0, '127.0.0.1', r));
  const uxPort = uxServer.address().port;
  const uxUrl = `http://127.0.0.1:${uxPort}`;
  const uxIn = new PassThrough();
  const uxChunks = [];
  const uxOut = new PassThrough();
  uxOut.columns = 82;
  uxOut.on('data', (d) => uxChunks.push(d.toString('utf8')));
  const uxPromise = runCli(['--port', String(uxPort), '-w', r2Ws, '--no-color'], {
    stdin: uxIn, stdout: uxOut, stderr: uxOut, isTTY: true, plain: true, password: 'ok', historyFile: path.join(tmp, 'ux-hist'), baseUrl: uxUrl,
  });
  const waitForUx = async (re, timeoutMs = 4000, fromLen = 0) => {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      if (re.test(uxChunks.join('').slice(fromLen))) return true;
      await new Promise((r) => setTimeout(r, 20));
    }
    return false;
  };
  await waitForUx(/\? for shortcuts/);
  // Test @ file picker navigation and completion
  uxIn.write('@ma');
  await waitForUx(/@main\.js/);
  uxIn.write('\tcheck\n');
  await waitForUx(/… \+3 lines \(ctrl\+o to expand\)/);
  await waitForUx(/● Read 6 lines cleanly\./);
  const workedMark = uxChunks.join('').length;
  await waitForUx(/✻ Worked for/);
  await waitForUx(/\? for shortcuts/, 4000, workedMark);
  // Up arrow recalls '@main.js check' from readline history inside the input box
  const histMark = uxChunks.join('').length;
  uxIn.write('\x1b[A');
  await waitForUx(/@main\.js check/, 4000, histMark);
  uxIn.write('\x15');
  // Press Ctrl+O (\x0f) to expand full 6 lines of Read(main.js)
  const expMark = uxChunks.join('').length;
  uxIn.write('\x0f');
  await waitForUx(/line 6 zeta/, 4000, expMark);
  // Multi-line continuation inside input box ('\\' + newline grows box) -> submits cleanly
  uxPhase = 'approval';
  uxIn.write('part one\\\n');
  await new Promise((r) => setTimeout(r, 30));
  const ap1Mark = uxChunks.join('').length;
  uxIn.write('part two\n');
  await waitForUx(/Choice \[1-3\]/, 4000, ap1Mark);
  uxIn.write('3 use node --test\n');
  const denyMark = uxChunks.join('').length;
  await waitForUx(/Approved:deny:use node --test/, 4000, denyMark);
  await waitForUx(/\? for shortcuts/, 4000, denyMark);
  // Numbered approval: 2 -> always
  const ap2Mark = uxChunks.join('').length;
  uxIn.write('run again\n');
  await waitForUx(/Choice \[1-3\]/, 4000, ap2Mark);
  uxIn.write('2\n');
  const alwaysMark = uxChunks.join('').length;
  await waitForUx(/Approved:always/, 4000, alwaysMark);
  await waitForUx(/\? for shortcuts/, 4000, alwaysMark);
  uxIn.write('/exit\n');
  const uxCode = await uxPromise;
  const uxAll = uxChunks.join('');
  check('interactive TTY supports input box, hint bar, @file picker, Up-arrow history, multi-line box, Ctrl+O expand, and numbered approvals',
    uxCode === 0
    && uxSent.some((m) => m.type === 'send' && m.text.includes('@main.js'))
    && uxSent.some((m) => m.type === 'send' && m.text === 'part one\npart two')
    && uxAll.includes('line 6 zeta')
    && uxAll.includes('\r\x1b[2A\x1b[J')
    && uxAll.includes('\r\x1b[3A\x1b[J')
    && uxSent.some((m) => m.type === 'approve' && m.decision === 'deny' && m.note === 'use node --test')
    && uxSent.some((m) => m.type === 'approve' && m.decision === 'always'),
    JSON.stringify({ uxCode, uxSent, tail: uxAll.slice(-450) }));

  uxWss.close();
  await new Promise((r) => uxServer.close(r));

  // 26. Direct invocation check works through symlink / Windows junction shims (npm link)
  const scriptsDir = path.dirname(fileURLToPath(import.meta.url));
  const realCliPath = path.join(scriptsDir, 'coder-cli.mjs');
  const junctionDir = path.join(tmp, 'shim-scripts');
  fs.symlinkSync(scriptsDir, junctionDir, process.platform === 'win32' ? 'junction' : 'dir');
  try {
    const linkedCliPath = path.join(junctionDir, 'coder-cli.mjs');
    const cliUrl = new URL('./coder-cli.mjs', import.meta.url).href;
    const altCase = process.platform === 'win32' ? linkedCliPath.toUpperCase() : linkedCliPath;
    const helpViaJunction = execFileSync(process.execPath, [linkedCliPath, '--help'], { encoding: 'utf8', env: { ...process.env, RUVO_CODER_HISTORY: testEnvHist } });
    check('isDirectCliInvocation & CLI execution work through symlink/junction shim paths (npm link)',
      isDirectCliInvocation(cliUrl, linkedCliPath) === true
      && isDirectCliInvocation(cliUrl, altCase, 'win32') === true
      && isDirectCliInvocation(cliUrl, realCliPath) === true
      && isDirectCliInvocation(cliUrl, '') === false
      && isDirectCliInvocation(cliUrl, path.join(scriptsDir, 'coder-cli-ui.mjs')) === false
      && helpViaJunction.includes('Usage: asc [options] [prompt]'),
      helpViaJunction.slice(0, 200));
  } finally {
    try { fs.unlinkSync(junctionDir); } catch { /* ignore */ }
  }
} finally {
  if (prevCpDir === undefined) delete process.env.RUVO_CHECKPOINT_DIR;
  else process.env.RUVO_CHECKPOINT_DIR = prevCpDir;
  if (prevHistEnv === undefined) delete process.env.RUVO_CODER_HISTORY;
  else process.env.RUVO_CODER_HISTORY = prevHistEnv;
  fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 8, retryDelay: 60 });
}

assert.equal(failed, 0);
console.log(failed ? `\n${failed} check(s) failed` : '\nall checks passed');
process.exitCode = failed ? 1 : 0;
