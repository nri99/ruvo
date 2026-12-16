// Shared Coder workspace capabilities for Web UI & CLI: permission-mode rules, RUVO.md init,
// custom .ruvo/commands/*.md prompts, @file discovery/expansion, git + non-git checkpoints/rewind,
// trusted .ruvo/hooks.json execution under agentEnv + safety.js, and workspace session matching.
import { execFileSync, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { agentEnv } from './cloud.js';
import { readJsonForUpdate, writeFileAtomic } from './savefile.js';
import { highImpactReason, isReadOnlyCommand } from './safety.js';
import { isSecretPath } from './tools.js';

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DATA_DIR = path.join(ROOT_DIR, 'data');

export const PERMISSION_MODES = ['ask', 'accept-edits', 'plan', 'auto'];
export const CYCLE_PERMISSION_MODES = ['ask', 'accept-edits', 'plan'];
export const PLAN_HIDDEN_TOOLS = new Set([
  'write_file', 'edit_file', 'create_document', 'run_python', 'sandbox_window', 'save_tool',
  'browser_click', 'browser_type', 'fill_form', 'browser_upload',
  'desktop_click', 'desktop_type', 'desktop_keys', 'desktop_launch',
  'records', 'schedule', 'watch_price', 'backup', 'delegate',
]);

const SKIP_DIRS = new Set([
  '.git', 'node_modules', 'dist', 'build', '.next', '.cache', 'coverage',
  'data', 'workspaces', '.agent', '__pycache__', '.venv', 'venv', 'target',
]);

const HOOK_SECRET_RE = /(?:browser-state|agent-profile|initial-password|sessions\.json|auth\.json|email\.json|push\.json|cloud-consent\.json|chatgpt-auth|cloud-keys|hook-trust\.json|transactions\.json|finance\.json|master\.key|Login Data|Cookies|credential|\bdpapi\b)/i;

// ---------------------------------------------------------------------------
// 1. Permission modes (server-enforced semantics)
// ---------------------------------------------------------------------------

export function normalizePermissionMode(val = '', fallback = 'ask') {
  const v = String(val || '').trim().toLowerCase().replace(/_/g, '-');
  if (v === 'ask' || v === 'default') return 'ask';
  if (v === 'accept-edits' || v === 'acceptedits' || v === 'edits') return 'accept-edits';
  if (v === 'plan' || v === 'readonly' || v === 'read-only') return 'plan';
  if (v === 'auto' || v === 'yolo') return 'auto';
  return fallback;
}

export function nextPermissionMode(cur = 'ask') {
  const norm = normalizePermissionMode(cur, 'ask');
  if (norm === 'auto') return 'ask';
  const idx = CYCLE_PERMISSION_MODES.indexOf(norm);
  return CYCLE_PERMISSION_MODES[(idx + 1) % CYCLE_PERMISSION_MODES.length];
}

export function isToolBlockedInPlanMode(name, args = {}) {
  const toolName = String(name || '');
  if (PLAN_HIDDEN_TOOLS.has(toolName)) {
    return `Plan mode is active (read-only): "${toolName}" cannot modify files or state. Propose a plan instead.`;
  }
  if (toolName === 'email') {
    const action = String(args?.action || '').toLowerCase();
    if (!['search', 'read', 'triage', 'list', 'accounts'].includes(action)) {
      return 'Plan mode is active (read-only): email sending/drafting is disabled. Propose a plan instead.';
    }
    return '';
  }
  if (toolName === 'run_command') {
    if (!args?.command && args?.job_id && !args?.stop) return '';
    const cmd = String(args?.command || '').trim();
    if (cmd && isReadOnlyCommand(cmd) && !highImpactReason(cmd) && !HOOK_SECRET_RE.test(cmd)) return '';
    return 'Plan mode is active (read-only): mutating shell commands are disabled. Only read-only inspections are allowed.';
  }
  return '';
}

// ---------------------------------------------------------------------------
// 2. RUVO.md drafting & /init
// ---------------------------------------------------------------------------

export function draftRuvoMd(workspace = process.cwd()) {
  const root = path.resolve(workspace);
  const name = path.basename(root) || 'project';
  const stacks = [];
  const commands = [];
  let pkgDesc = '';

  const pkgPath = path.join(root, 'package.json');
  if (fs.existsSync(pkgPath)) {
    try {
      const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
      if (pkg.description) pkgDesc = String(pkg.description).trim();
      stacks.push(`Node.js (${pkg.type === 'module' ? 'ESM' : 'CommonJS'})`);
      const scripts = pkg.scripts && typeof pkg.scripts === 'object' ? pkg.scripts : {};
      for (const [k, v] of Object.entries(scripts).slice(0, 8)) {
        commands.push(`- \`npm run ${k}\` — \`${String(v).slice(0, 80)}\``);
      }
    } catch { /* ignore unreadable or invalid package.json */ }
  }
  if (fs.existsSync(path.join(root, 'Cargo.toml'))) {
    stacks.push('Rust (Cargo)');
    commands.push('- `cargo check` / `cargo test`');
  }
  if (fs.existsSync(path.join(root, 'pyproject.toml')) || fs.existsSync(path.join(root, 'requirements.txt'))) {
    stacks.push('Python');
    commands.push('- `pytest`');
  }
  if (fs.existsSync(path.join(root, 'go.mod'))) {
    stacks.push('Go');
    commands.push('- `go test ./...`');
  }
  if (fs.existsSync(path.join(root, 'tsconfig.json'))) {
    stacks.push('TypeScript');
    commands.push('- `npx tsc --noEmit`');
  }

  let topEntries = [];
  try {
    topEntries = fs.readdirSync(root, { withFileTypes: true })
      .filter((e) => !SKIP_DIRS.has(e.name) && !e.name.startsWith('.') && !isSecretPath(path.join(root, e.name)))
      .slice(0, 14)
      .map((e) => `- \`${e.name}${e.isDirectory() ? '/' : ''}\``);
  } catch { /* ignore unreadable workspace */ }

  return [
    `# RUVO.md — ${name}`,
    '',
    ...(pkgDesc ? [pkgDesc, ''] : []),
    '## Stack',
    stacks.length ? stacks.map((s) => `- ${s}`).join('\n') : '- (Add language/runtime details here)',
    '',
    '## Key commands',
    commands.length ? commands.join('\n') : '- (Add build, lint, and test commands here)',
    '',
    ...(topEntries.length ? ['## Workspace layout', topEntries.join('\n'), ''] : []),
    '## Working conventions',
    '- Read files before editing and make targeted, minimal diffs.',
    '- Run relevant tests after edits and report exact pass/fail output.',
    '- Never commit secrets, credentials, or private local state.',
    '',
  ].join('\n');
}

export function initRuvoMd(workspace = process.cwd(), { force = false } = {}) {
  const root = path.resolve(workspace);
  const target = path.join(root, 'RUVO.md');
  if (isSecretPath(target)) {
    return { ok: false, exists: false, path: target, reason: 'Refused to write inside protected data folder.' };
  }
  if (fs.existsSync(target) && !force) {
    return { ok: false, exists: true, path: target, reason: 'RUVO.md already exists. Run /init --force to overwrite.' };
  }
  const content = draftRuvoMd(root);
  fs.writeFileSync(target, content, 'utf8');
  return { ok: true, path: target, bytes: Buffer.byteLength(content, 'utf8'), content };
}

// ---------------------------------------------------------------------------
// 3. Built-in command catalog & Custom slash commands (.ruvo/commands/*.md)
// ---------------------------------------------------------------------------

export const BUILTIN_COMMAND_DOCS = [
  { name: '/help', desc: 'Show commands, shortcuts, and custom prompts' },
  { name: '/init', desc: 'Draft a RUVO.md project guide (--force to overwrite)' },
  { name: '/mode', desc: 'Show or switch permission mode (ask | accept-edits | plan | auto)' },
  { name: '/resume', desc: 'List recent Coder sessions or attach by # / id' },
  { name: '/model', desc: 'Pick a local or cloud model (numbered picker or name)' },
  { name: '/models', desc: 'List all available tool-capable models with billing tags' },
  { name: '/usage', desc: 'Show session duration, tokens, tok/s, context, and savings' },
  { name: '/cost', desc: 'Show token usage and estimated savings vs cloud pricing' },
  { name: '/status', desc: 'Show compact status bar for current session' },
  { name: '/expand', desc: 'Expand full output/diff of recent tool call [#]' },
  { name: '/compact', desc: 'Compact agent conversation notes on server [focus]' },
  { name: '/bestof', desc: 'Run N parallel worktree attempts: /bestof <2|3> <prompt>' },
  { name: '/finish', desc: 'Ask the running agent to wrap up now and write its report' },
  { name: '/effort', desc: 'Set reasoning effort: /effort low|medium|high|auto' },
  { name: '/ctx', desc: 'Set context window limit: /ctx 0|8192|16384|32768' },
  { name: '/budget', desc: 'Set autonomous work budget in minutes: /budget <0-240>' },
  { name: '/retry', desc: 'Retry the last prompt (or /retry <model> to switch model)' },
  { name: '/compare', desc: 'Compare the last answer against another model: /compare <model>' },
  { name: '/feedback', desc: 'Record feedback on last answer: /feedback up|down [note]' },
  { name: '/auto', desc: 'Toggle full auto-approve mode for tool calls' },
  { name: '/think', desc: 'Set reasoning mode: /think auto|on|off' },
  { name: '/selfcheck', desc: 'Toggle post-turn self-check verification' },
  { name: '/plan', desc: 'Render the current Coder task checklist' },
  { name: '/diff', desc: 'Show colored git status and diff [file]' },
  { name: '/test', desc: 'Auto-detect and run workspace tests' },
  { name: '/undo', desc: 'Restore a file from git HEAD: /undo <file>' },
  { name: '/checkpoint', desc: 'Save a workspace checkpoint snapshot [label]' },
  { name: '/rewind', desc: 'List or restore checkpoints without losing user files' },
  { name: '/clear', desc: 'Clear current conversation context' },
  { name: '/stop', desc: 'Interrupt the active agent turn' },
  { name: '/exit', desc: 'Exit Ruvo Coder CLI' },
];

function parseCommandMarkdown(raw = '') {
  const normalized = String(raw || '').replace(/\r\n/g, '\n');
  let body = normalized;
  let description = '';
  const fm = normalized.match(/^---\n([\s\S]*?)\n---\n?([\s\S]*)$/);
  if (fm) {
    const descMatch = fm[1].match(/^description:\s*(.+)$/im);
    if (descMatch) description = descMatch[1].trim().replace(/^["']|["']$/g, '');
    body = fm[2];
  }
  const trimmedBody = body.trim();
  if (!description) {
    const firstLine = trimmedBody.split('\n').map((l) => l.trim()).find(Boolean) || '';
    description = firstLine.replace(/^#+\s*/, '').trim();
  }
  return {
    description: (description || 'Custom prompt command').slice(0, 72),
    template: trimmedBody,
  };
}

export function loadCustomCommands(workspace = process.cwd(), { homedir = os.homedir(), maxBytes = 32768 } = {}) {
  const dirs = [];
  if (homedir) dirs.push({ dir: path.join(homedir, '.ruvo', 'commands'), scope: 'user' });
  if (workspace) dirs.push({ dir: path.join(path.resolve(workspace), '.ruvo', 'commands'), scope: 'project' });

  const byCmd = new Map();
  for (const { dir, scope } of dirs) {
    let entries = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { /* absent commands directory */ continue; }
    for (const ent of entries) {
      if (!ent.isFile() || !/\.md$/i.test(ent.name)) continue;
      const stem = ent.name.replace(/\.md$/i, '').toLowerCase().replace(/[^a-z0-9_-]/g, '-').replace(/^-+|-+$/g, '');
      if (!stem) continue;
      const abs = path.join(dir, ent.name);
      if (isSecretPath(abs)) continue;
      try {
        const st = fs.lstatSync(abs);
        if (!st.isFile() || st.isSymbolicLink() || st.size > maxBytes) continue;
        const parsed = parseCommandMarkdown(fs.readFileSync(abs, 'utf8'));
        if (!parsed.template) continue;
        byCmd.set(stem, {
          name: `/${stem}`,
          cmd: stem,
          description: parsed.description,
          template: parsed.template,
          scope,
          filePath: abs,
        });
      } catch { /* unreadable custom command */ }
    }
  }
  return Array.from(byCmd.values()).sort((a, b) => a.name.localeCompare(b.name));
}

export function expandCustomCommand(command, args = '') {
  const tpl = String(command?.template || '');
  const cleanArgs = String(args || '').trim();
  if (tpl.includes('$ARGUMENTS')) return tpl.replace(/\$ARGUMENTS/g, cleanArgs);
  return cleanArgs ? `${tpl}\n\n${cleanArgs}` : tpl;
}

export function resolveCustomSlashPrompt(text = '', workspace = process.cwd(), opts = {}) {
  const trimmed = String(text || '').trim();
  if (!trimmed.startsWith('/')) return null;
  const sp = trimmed.search(/\s/);
  const cmd = (sp < 0 ? trimmed.slice(1) : trimmed.slice(1, sp)).toLowerCase();
  if (!cmd || BUILTIN_COMMAND_DOCS.some((b) => b.name === `/${cmd}`)) return null;
  const arg = sp < 0 ? '' : trimmed.slice(sp + 1).trim();
  const found = loadCustomCommands(workspace, opts).find((c) => c.cmd === cmd);
  if (!found) return null;
  return { command: found, arg, text: expandCustomCommand(found, arg) };
}

export function commandCatalog(workspace = process.cwd(), opts = {}) {
  const seen = new Set(BUILTIN_COMMAND_DOCS.map((b) => b.name));
  const builtin = BUILTIN_COMMAND_DOCS.map((b) => ({ name: b.name, desc: b.desc, scope: 'builtin' }));
  const custom = loadCustomCommands(workspace, opts)
    .filter((cc) => !seen.has(cc.name))
    .map((cc) => ({ name: cc.name, desc: cc.description, scope: cc.scope, template: cc.template }));
  return { builtin, custom };
}

// ---------------------------------------------------------------------------
// 4. Workspace file listing & @file expansion (secret-safe)
// ---------------------------------------------------------------------------

export function listWorkspaceFiles(workspace = process.cwd(), { maxFiles = 1000, query = '' } = {}) {
  if (!workspace) return [];
  const root = path.resolve(workspace);
  let files = [];
  try {
    const tracked = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard'], {
      cwd: root,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    files = tracked
      .split(/\r?\n/)
      .map((l) => l.trim().replace(/\\/g, '/'))
      .filter((rel) => {
        if (!rel || /^(?:data|workspaces|\.agent|node_modules|\.git|dist|build)\//i.test(rel)) return false;
        return !isSecretPath(path.resolve(root, rel));
      });
  } catch { /* fallback to directory walk outside git repos */ }

  if (!files.length) {
    const queue = [root];
    while (queue.length && files.length < maxFiles * 2) {
      const dir = queue.shift();
      let entries = [];
      try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { /* unreadable dir */ continue; }
      for (const ent of entries) {
        if (files.length >= maxFiles * 2) break;
        if (SKIP_DIRS.has(ent.name) || ent.isSymbolicLink()) continue;
        const abs = path.join(dir, ent.name);
        if (isSecretPath(abs)) continue;
        if (ent.isDirectory()) queue.push(abs);
        else if (ent.isFile()) files.push(path.relative(root, abs).replace(/\\/g, '/'));
      }
    }
  }

  const low = String(query || '').trim().toLowerCase();
  if (!low) return files.slice(0, maxFiles);
  return files
    .filter((f) => f.toLowerCase().includes(low))
    .sort((a, b) => Number(b.toLowerCase().startsWith(low)) - Number(a.toLowerCase().startsWith(low)) || a.length - b.length || a.localeCompare(b))
    .slice(0, maxFiles);
}

export function expandAtFiles(promptText = '', workspace = process.cwd()) {
  const text = String(promptText || '');
  if (!text.includes('@') || !workspace || text.includes('[Referenced workspace files]')) return text;
  const root = path.resolve(workspace);
  const refs = [];
  const seen = new Set();
  for (const m of text.matchAll(/(?:^|[\s(\['"])@([^\s)\]'"]+)/g)) {
    const raw = m[1].replace(/[.,:;!?]+$/, '');
    if (!raw || raw.includes('..') || path.isAbsolute(raw) || HOOK_SECRET_RE.test(raw)) continue;
    const abs = path.resolve(root, raw);
    if (isSecretPath(abs)) continue;
    const rel = path.relative(root, abs).replace(/\\/g, '/');
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel) || seen.has(rel)) continue;
    try {
      const st = fs.lstatSync(abs);
      if (!st.isFile() || st.isSymbolicLink() || st.size > 262144) continue;
      const body = fs.readFileSync(abs, 'utf8').replace(/\r\n/g, '\n');
      const lines = body.split('\n');
      seen.add(rel);
      if (lines.length <= 80 && body.length <= 3000) {
        refs.push(`--- @${rel} (${lines.length} lines) ---\n${body}`);
      } else {
        refs.push(`--- @${rel} (${lines.length} lines; call read_file on ${rel}) ---`);
      }
      if (refs.length >= 6) break;
    } catch { /* skip missing or unreadable @file */ }
  }
  return refs.length ? `${text}\n\n[Referenced workspace files]\n${refs.join('\n\n')}` : text;
}

// ---------------------------------------------------------------------------
// 5. Checkpoints & /rewind (git stash-create + non-git copy store, untracked-safe)
// ---------------------------------------------------------------------------

function normalizeRelPosix(rel) {
  return String(rel || '').replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, '');
}

function resolveInsideWorkspace(workspace, targetPath) {
  const raw = String(targetPath || '').trim();
  if (!raw || !workspace) return null;
  const root = path.resolve(workspace);
  const abs = path.resolve(root, raw);
  if (isSecretPath(abs)) return null;
  const rel = path.relative(root, abs);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return null;
  return { root, abs, rel: normalizeRelPosix(rel) };
}

function resolveGitContext(workspace) {
  try {
    const gitDirRaw = execFileSync('git', ['rev-parse', '--git-dir'], { cwd: workspace, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    const headHash = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: workspace, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    if (!gitDirRaw || !headHash) return { isGit: false };
    return { isGit: true, gitDir: path.resolve(workspace, gitDirRaw), headHash };
  } catch { /* not a git repo with HEAD */
    return { isGit: false };
  }
}

export function resolveCopyCheckpointRoot(workspace, { storeRoot = '' } = {}) {
  const base = storeRoot || process.env.RUVO_CHECKPOINT_DIR || path.join(DATA_DIR, 'checkpoints');
  const norm = process.platform === 'win32' ? path.resolve(workspace).toLowerCase() : path.resolve(workspace);
  const digest = crypto.createHash('sha256').update(norm).digest('hex').slice(0, 16);
  return path.join(base, digest);
}

function resolveCheckpointStore(workspace, opts = {}) {
  const git = resolveGitContext(workspace);
  if (git.isGit) {
    const primary = path.join(git.gitDir, 'ruvo-checkpoints.json');
    const legacy = path.join(git.gitDir, 'agy-checkpoints.json');
    const metaFile = (!fs.existsSync(primary) && fs.existsSync(legacy)) ? legacy : primary;
    return { kind: 'git', gitDir: git.gitDir, headHash: git.headHash, metaFile, writeFile: primary };
  }
  const copyRoot = resolveCopyCheckpointRoot(workspace, opts);
  const metaFile = path.join(copyRoot, 'checkpoints.json');
  return { kind: 'copy', copyRoot, metaFile, writeFile: metaFile };
}

function writeCheckpointList(store, list) {
  const dest = store.writeFile || store.metaFile;
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  const kept = list.slice(-30);
  if (store.kind === 'copy') {
    const keptIds = new Set(kept.map((x) => x.id));
    for (const old of list) {
      if (!keptIds.has(old.id)) {
        fs.rmSync(path.join(store.copyRoot, old.id), { recursive: true, force: true });
      }
    }
  }
  fs.writeFileSync(dest, JSON.stringify(kept, null, 2), 'utf8');
  return kept;
}

function listCopyableWorkspaceFiles(workspace, maxFiles = 2000, maxFileBytes = 524288) {
  const root = path.resolve(workspace);
  const out = [];
  const queue = [root];
  while (queue.length && out.length < maxFiles) {
    const dir = queue.shift();
    let entries = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { /* unreadable dir */ continue; }
    for (const ent of entries) {
      if (out.length >= maxFiles) break;
      if (SKIP_DIRS.has(ent.name) || ent.isSymbolicLink()) continue;
      const abs = path.join(dir, ent.name);
      if (isSecretPath(abs)) continue;
      const rel = normalizeRelPosix(path.relative(root, abs));
      if (!rel || HOOK_SECRET_RE.test(rel)) continue;
      if (ent.isDirectory()) {
        queue.push(abs);
      } else if (ent.isFile()) {
        try {
          const st = fs.statSync(abs);
          if (st.size <= maxFileBytes) out.push(rel);
        } catch { /* skip unstatable file */ }
      }
    }
  }
  return out.sort();
}

export function listCheckpoints(workspace, opts = {}) {
  try {
    const store = resolveCheckpointStore(workspace, opts);
    if (!fs.existsSync(store.metaFile)) return [];
    const data = JSON.parse(fs.readFileSync(store.metaFile, 'utf8'));
    return Array.isArray(data) ? data : [];
  } catch { /* missing or corrupt checkpoint index */
    return [];
  }
}

export function createCheckpoint(workspace, label = '', opts = {}) {
  try {
    const root = path.resolve(workspace);
    const store = resolveCheckpointStore(root, opts);
    const list = listCheckpoints(root, opts);
    const maxNum = list.reduce((m, x) => Math.max(m, Number(String(x.id || '').replace(/^cp-/, '')) || 0), 0);
    const id = `cp-${maxNum + 1}`;
    const cleanLabel = String(label || '').trim().slice(0, 60);

    if (store.kind === 'git') {
      const stashHash = execFileSync('git', ['stash', 'create'], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
      const hash = stashHash || store.headHash;
      if (!hash) return null;
      const untrackedRaw = execFileSync('git', ['ls-files', '--others', '--exclude-standard'], {
        cwd: root,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
      });
      const untrackedBefore = untrackedRaw.split(/\r?\n/).map(normalizeRelPosix).filter(Boolean);
      const cp = {
        id,
        kind: 'git',
        label: cleanLabel || (stashHash ? 'working-tree' : 'clean-head'),
        hash,
        dirty: Boolean(stashHash),
        untrackedBefore,
        agentCreatedFiles: [],
        ...(opts.isSafety ? { isSafety: true } : {}),
        time: new Date().toISOString(),
      };
      writeCheckpointList(store, [...list, cp]);
      return cp;
    }

    const files = listCopyableWorkspaceFiles(root);
    const snapDir = path.join(store.copyRoot, id, 'files');
    fs.mkdirSync(snapDir, { recursive: true });
    const hasher = crypto.createHash('sha256');
    for (const rel of files) {
      const src = path.join(root, rel);
      const dst = path.join(snapDir, rel);
      fs.mkdirSync(path.dirname(dst), { recursive: true });
      const buf = fs.readFileSync(src);
      fs.writeFileSync(dst, buf);
      hasher.update(rel).update('\0').update(buf);
    }
    const cp = {
      id,
      kind: 'copy',
      label: cleanLabel || 'snapshot',
      hash: hasher.digest('hex').slice(0, 12),
      dirty: true,
      files,
      agentCreatedFiles: [],
      ...(opts.isSafety ? { isSafety: true } : {}),
      time: new Date().toISOString(),
    };
    writeCheckpointList(store, [...list, cp]);
    return cp;
  } catch { /* failed to snapshot workspace */
    return null;
  }
}

export function recordAgentCreatedFile(workspace, cpId, filePath, opts = {}) {
  const safe = resolveInsideWorkspace(workspace, filePath);
  if (!safe) return false;
  const store = resolveCheckpointStore(safe.root, opts);
  const list = listCheckpoints(safe.root, opts);
  if (!list.length) return false;
  const idx = cpId ? list.findIndex((x) => x.id === cpId) : (list.length - 1);
  if (idx < 0) return false;
  const cp = list[idx];
  const existingSet = new Set([...(cp.untrackedBefore || []), ...(cp.files || [])].map(normalizeRelPosix));
  if (existingSet.has(safe.rel)) return false;
  const created = Array.isArray(cp.agentCreatedFiles) ? [...cp.agentCreatedFiles] : [];
  if (!created.includes(safe.rel)) created.push(safe.rel);
  list[idx] = { ...cp, agentCreatedFiles: created };
  writeCheckpointList(store, list);
  return true;
}

function pruneEmptyParentDirs(startDir, stopRoot) {
  let dir = startDir;
  while (dir && dir !== stopRoot && dir.startsWith(stopRoot)) {
    try {
      if (fs.readdirSync(dir).length > 0) break;
      fs.rmdirSync(dir);
      dir = path.dirname(dir);
    } catch { /* non-empty or protected directory */ break; }
  }
}

export function rewindCheckpoint(workspace, targetId = '', { saveSafety = true, storeRoot = '' } = {}) {
  const root = path.resolve(workspace);
  const store = resolveCheckpointStore(root, { storeRoot });
  const list = listCheckpoints(root, { storeRoot });
  if (!list.length) return { ok: false, reason: 'No checkpoints saved yet.' };

  const needle = String(targetId || '').trim();
  let targetIdx = -1;
  if (!needle || needle.toLowerCase() === 'latest') {
    for (let i = list.length - 1; i >= 0; i--) {
      if (!list[i].isSafety) { targetIdx = i; break; }
    }
    if (targetIdx < 0) targetIdx = list.length - 1;
  } else if (/^\d+$/.test(needle)) {
    const n = Number(needle) - 1;
    if (n >= 0 && n < list.length) targetIdx = n;
  } else {
    targetIdx = list.findIndex((x) => x.id === needle || String(x.hash || '').startsWith(needle));
  }
  if (targetIdx < 0) return { ok: false, reason: `Checkpoint "${targetId}" not found.` };
  const cp = list[targetIdx];

  let safetyCheckpoint = null;
  if (saveSafety) {
    safetyCheckpoint = createCheckpoint(root, `pre-rewind:${cp.id}`, { storeRoot, isSafety: true });
  }

  const agentCreated = new Set();
  for (let i = targetIdx; i < list.length; i++) {
    const item = list[i];
    if (item.isSafety) continue;
    for (const rel of (item.agentCreatedFiles || [])) agentCreated.add(normalizeRelPosix(rel));
  }

  try {
    const removedAgentFiles = [];
    if (cp.kind === 'copy' || store.kind === 'copy') {
      const snapDir = path.join(store.copyRoot, cp.id, 'files');
      const snapSet = new Set((cp.files || []).map(normalizeRelPosix));
      for (const rel of (cp.files || [])) {
        const src = path.join(snapDir, rel);
        const dst = resolveInsideWorkspace(root, rel);
        if (!dst || !fs.existsSync(src)) continue;
        fs.mkdirSync(path.dirname(dst.abs), { recursive: true });
        fs.copyFileSync(src, dst.abs);
      }
      for (const rel of agentCreated) {
        if (snapSet.has(rel)) continue;
        const dst = resolveInsideWorkspace(root, rel);
        if (!dst || !fs.existsSync(dst.abs)) continue;
        fs.rmSync(dst.abs, { force: true });
        pruneEmptyParentDirs(path.dirname(dst.abs), root);
        removedAgentFiles.push(rel);
      }
      return { ok: true, checkpoint: cp, safetyCheckpoint, removedAgentFiles };
    }

    execFileSync('git', ['checkout', cp.hash, '--', '.'], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    const trackedAtCp = new Set(
      execFileSync('git', ['ls-tree', '-r', '--name-only', cp.hash], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
        .split(/\r?\n/).map(normalizeRelPosix).filter(Boolean),
    );
    const untrackedBefore = new Set((cp.untrackedBefore || []).map(normalizeRelPosix));
    for (const rel of agentCreated) {
      if (untrackedBefore.has(rel) || trackedAtCp.has(rel)) continue;
      const dst = resolveInsideWorkspace(root, rel);
      if (!dst || !fs.existsSync(dst.abs)) continue;
      fs.rmSync(dst.abs, { force: true });
      pruneEmptyParentDirs(path.dirname(dst.abs), root);
      removedAgentFiles.push(rel);
    }
    return { ok: true, checkpoint: cp, safetyCheckpoint, removedAgentFiles };
  } catch (e) {
    return { ok: false, reason: String(e.stderr || e.message).trim() };
  }
}

// ---------------------------------------------------------------------------
// 6. Hooks-lite (.ruvo/hooks.json) with SHA-256 trust ledger + safety checks
// ---------------------------------------------------------------------------

export function normalizeWorkspaceKey(p = '') {
  if (!p) return '';
  const clean = path.resolve(String(p)).replace(/\\/g, '/').replace(/\/+$/, '');
  return process.platform === 'win32' ? clean.toLowerCase() : clean;
}

export const HOOK_TRUST_FILE = () => process.env.RUVO_HOOK_TRUST_FILE || path.join(DATA_DIR, 'hook-trust.json');

function normalizeHookEntries(raw) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  for (const item of raw) {
    if (typeof item === 'string' && item.trim()) {
      out.push({ match: '', command: item.trim(), timeoutMs: 0 });
    } else if (item && typeof item === 'object' && typeof item.command === 'string' && item.command.trim()) {
      out.push({
        match: typeof item.match === 'string' ? item.match.trim() : '',
        command: item.command.trim(),
        timeoutMs: Number(item.timeoutMs) > 0 ? Number(item.timeoutMs) : 0,
      });
    }
  }
  return out;
}

export function loadHooks(workspace = process.cwd()) {
  const filePath = workspace ? path.join(path.resolve(workspace), '.ruvo', 'hooks.json') : '';
  if (!filePath || !fs.existsSync(filePath)) {
    return { postEdit: [], preFinish: [], filePath, digest: '', error: '' };
  }
  try {
    const raw = fs.readFileSync(filePath, 'utf8');
    const digest = crypto.createHash('sha256').update(raw).digest('hex');
    const parsed = JSON.parse(raw);
    return {
      postEdit: normalizeHookEntries(parsed?.postEdit),
      preFinish: normalizeHookEntries(parsed?.preFinish),
      filePath,
      digest,
      error: '',
    };
  } catch (e) {
    return { postEdit: [], preFinish: [], filePath, digest: '', error: `Invalid .ruvo/hooks.json: ${e.message}` };
  }
}

export function isHooksTrusted(workspace, digest, { trustFile = HOOK_TRUST_FILE() } = {}) {
  if (!workspace || !digest) return false;
  try {
    const key = normalizeWorkspaceKey(workspace);
    const data = JSON.parse(fs.readFileSync(trustFile, 'utf8'));
    return data?.[key] === digest;
  } catch { /* no trust record yet */
    return false;
  }
}

export function trustHooks(workspace, digest, { trustFile = HOOK_TRUST_FILE() } = {}) {
  if (!workspace || !digest) return false;
  const key = normalizeWorkspaceKey(workspace);
  fs.mkdirSync(path.dirname(trustFile), { recursive: true });
  let cur = {};
  try { cur = readJsonForUpdate(trustFile) || {}; } catch { /* missing trust file on first write */ cur = {}; }
  cur[key] = digest;
  writeFileAtomic(trustFile, JSON.stringify(cur, null, 2));
  return true;
}

export function hookCommandSafety(command = '') {
  const cmd = String(command || '').trim();
  if (!cmd) return { safe: false, critical: true, reason: 'Empty hook command' };
  if (HOOK_SECRET_RE.test(cmd)) {
    return { safe: false, critical: true, reason: 'Hook references private credential/session store' };
  }
  const hi = highImpactReason(cmd) || (/\brm\b[^|;]*-[a-z]*r/i.test(cmd) ? 'deletes a folder and everything in it' : '');
  if (hi) return { safe: false, critical: true, reason: `High-impact hook command: it ${hi}` };
  return { safe: true, critical: false, reason: '' };
}

function tryParseDirectNodeCommand(command) {
  const s = String(command || '').trim();
  const tokens = [];
  let cur = '';
  let quote = '';
  let hasCur = false;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (quote) {
      if (ch === '\\' && quote === '"' && i + 1 < s.length && (s[i + 1] === '"' || s[i + 1] === '\\')) {
        cur += s[++i];
        hasCur = true;
      } else if (ch === quote) {
        quote = '';
      } else {
        cur += ch;
        hasCur = true;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      hasCur = true;
      continue;
    }
    if (/\s/.test(ch)) {
      if (hasCur) { tokens.push(cur); cur = ''; hasCur = false; }
      continue;
    }
    if ('|&;<>$`%'.includes(ch)) return null;
    cur += ch;
    hasCur = true;
  }
  if (quote) return null;
  if (hasCur) tokens.push(cur);
  if (!tokens.length || !/^(?:node|node\.exe)$/i.test(tokens[0])) return null;
  return { cmd: process.execPath, args: tokens.slice(1) };
}

function killHookTree(child) {
  if (!child?.pid) return;
  if (process.platform === 'win32') {
    try {
      execFileSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
      return;
    } catch { /* fallback to direct signal */ }
  }
  try { child.kill('SIGKILL'); } catch { /* process already exited */ }
}

function execHookCommand(command, { cwd, env, timeoutMs }) {
  return new Promise((resolve) => {
    const started = Date.now();
    const direct = tryParseDirectNodeCommand(command);
    const child = direct
      ? spawn(direct.cmd, direct.args, { cwd, shell: false, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })
      : spawn(command, { cwd, shell: true, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    let output = '';
    const append = (chunk) => {
      if (output.length < 16384) output += chunk.toString('utf8');
    };
    child.stdout?.on('data', append);
    child.stderr?.on('data', append);

    let timedOut = false;
    let settled = false;
    const finish = (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { child.stdout?.destroy(); } catch { /* closing stdout */ }
      try { child.stderr?.destroy(); } catch { /* closing stderr */ }
      resolve({
        command,
        ok: !timedOut && code === 0,
        exitCode: code,
        timedOut,
        output: output.trim(),
        durationMs: Date.now() - started,
      });
    };

    const timer = setTimeout(() => {
      timedOut = true;
      if (direct) {
        try { child.kill('SIGKILL'); } catch { /* process already exited */ }
      } else {
        killHookTree(child);
      }
      setTimeout(() => finish(124), 150).unref?.();
    }, timeoutMs);
    timer.unref?.();

    child.on('error', (err) => {
      output = `${output}\n${err.message}`.trim();
      finish(1);
    });
    child.on('close', (code) => finish(code ?? 1));
  });
}

export function matchingHooksForEvent(hooks, eventName, { workspace = process.cwd(), file = '' } = {}) {
  const entries = Array.isArray(hooks?.[eventName]) ? hooks[eventName] : [];
  if (!entries.length) return [];
  const root = path.resolve(workspace);
  const relFile = file ? normalizeRelPosix(path.isAbsolute(file) ? path.relative(root, file) : file) : '';
  return entries.filter((entry) => {
    if (!entry.match) return true;
    if (!relFile) return false;
    try { return new RegExp(entry.match).test(relFile); } catch { /* invalid regex safely skipped */ return false; }
  });
}

export async function runHooks(hooks, eventName, { workspace = process.cwd(), file = '', defaultTimeoutMs = 10000, maxTimeoutMs = 30000, allowUnsafe = false } = {}) {
  const entries = matchingHooksForEvent(hooks, eventName, { workspace, file });
  if (!entries.length) return [];
  const root = path.resolve(workspace);
  const relFile = file ? normalizeRelPosix(path.isAbsolute(file) ? path.relative(root, file) : file) : '';
  const quotedFile = /\s/.test(relFile) ? `"${relFile}"` : relFile;
  const cleanEnv = agentEnv({
    ...process.env,
    RUVO_HOOK_EVENT: eventName,
    RUVO_HOOK_FILE: relFile,
    RUVO_WORKSPACE: root,
  });

  const results = [];
  for (const entry of entries) {
    const cmd = entry.command.includes('{file}') ? entry.command.replace(/\{file\}/g, quotedFile) : entry.command;
    const safety = hookCommandSafety(cmd);
    if (!safety.safe && !allowUnsafe) {
      results.push({ command: cmd, ok: false, blocked: true, critical: safety.critical, reason: safety.reason, exitCode: 126, timedOut: false, output: safety.reason, durationMs: 0 });
      continue;
    }
    const timeoutMs = Math.min(maxTimeoutMs, Math.max(200, Number(entry.timeoutMs) || defaultTimeoutMs));
    const res = await execHookCommand(cmd, { cwd: root, timeoutMs, env: cleanEnv });
    results.push(res);
  }
  return results;
}

// ---------------------------------------------------------------------------
// 7. Workspace session matching (-c / --continue & Web UI resume)
// ---------------------------------------------------------------------------

export function listCoderAgents(agents = [], { excludeEval = true } = {}) {
  return (Array.isArray(agents) ? agents : [])
    .filter((a) => a && a.id && a.role === 'coder' && (!excludeEval || !/^eval /i.test(String(a.name || ''))))
    .sort((a, b) => (Number(b.updatedAt) || 0) - (Number(a.updatedAt) || 0));
}

export function findLatestWorkspaceSession(agents = [], workspace = process.cwd()) {
  const target = normalizeWorkspaceKey(workspace);
  if (!target) return null;
  return listCoderAgents(agents).find((a) => normalizeWorkspaceKey(a.workspace) === target) || null;
}

// ---------------------------------------------------------------------------
// 8. Shared prompt expansion & server WebSocket handlers (one backend)
// ---------------------------------------------------------------------------

export function expandUserPromptText(text, agentOrOpts = {}) {
  const raw = String(text || '');
  if (!raw.trim()) return raw;
  const role = agentOrOpts?.role || 'general';
  const ws = agentOrOpts?.workspace || '';
  if (role !== 'coder' || !ws) return raw;
  const custom = resolveCustomSlashPrompt(raw, ws);
  const afterCmd = custom ? custom.text : raw;
  return expandAtFiles(afterCmd, ws);
}

export function createCoderWsHandlers({ agents, hub, createAgent, deleteAgent, runBestOfAttempts } = {}) {
  const getAgent = (id) => (typeof id === 'string' && id ? agents.get(id) : null);
  const safeWsPath = (rawWs, a) => {
    if (typeof rawWs === 'string' && rawWs.trim()) {
      const abs = path.resolve(rawWs.trim());
      return isSecretPath(abs) ? '' : abs;
    }
    return a?.workspace || '';
  };
  const sendTo = (ws, obj) => {
    try { ws?.send?.(JSON.stringify(obj)); } catch { /* closing socket */ }
  };

  const obj = (rawMsg) => (rawMsg && typeof rawMsg === 'object' ? rawMsg : {});

  return {
    async compact_agent(ws, rawMsg) {
      const { id, focus } = obj(rawMsg);
      const a = getAgent(id);
      if (!a) return;
      const res = await a.compactManual({ focus: typeof focus === 'string' ? focus.slice(0, 400) : '' });
      if (!res.ok) sendTo(ws, { type: 'toast', level: 'error', message: res.reason });
      else if (!res.compacted) sendTo(ws, { type: 'toast', level: 'info', message: res.reason });
    },

    coder_init_ruvo_md(ws, rawMsg) {
      const { id, workspace, force } = obj(rawMsg);
      const a = getAgent(id);
      const targetWs = safeWsPath(workspace, a);
      if (!targetWs || !fs.existsSync(targetWs)) {
        sendTo(ws, { type: 'toast', level: 'error', message: 'Valid workspace folder required for RUVO.md.' });
        return;
      }
      const res = initRuvoMd(targetWs, { force: force === true });
      if (res.ok && a) {
        a.refreshProjectInstructions?.();
        a.addEvent?.({ type: 'notice', content: `Created RUVO.md (${res.bytes} bytes).` });
      }
      sendTo(ws, { type: 'coder_init_result', agentId: a?.id || '', ...res });
      if (!res.ok) sendTo(ws, { type: 'toast', level: 'info', message: res.reason });
    },

    coder_commands(ws, rawMsg) {
      const { id, workspace } = obj(rawMsg);
      const a = getAgent(id);
      const targetWs = safeWsPath(workspace, a);
      const cat = commandCatalog(targetWs);
      sendTo(ws, { type: 'coder_commands_list', agentId: a?.id || '', ...cat });
    },

    coder_files(ws, rawMsg) {
      const { id, workspace, query } = obj(rawMsg);
      const a = getAgent(id);
      const targetWs = safeWsPath(workspace, a);
      const files = targetWs && fs.existsSync(targetWs)
        ? listWorkspaceFiles(targetWs, { maxFiles: 100, query: typeof query === 'string' ? query : '' })
        : [];
      sendTo(ws, { type: 'coder_files_list', agentId: a?.id || '', files });
    },

    coder_checkpoint(ws, rawMsg) {
      const { id, label } = obj(rawMsg);
      const a = getAgent(id);
      if (!a?.workspace) return;
      const cp = createCheckpoint(a.workspace, typeof label === 'string' ? label : 'manual');
      if (!cp) {
        sendTo(ws, { type: 'toast', level: 'error', message: 'Could not save checkpoint for this workspace.' });
        return;
      }
      a.activeCheckpointId = cp.id;
      a.touch?.();
      const checkpoints = listCheckpoints(a.workspace);
      sendTo(ws, { type: 'coder_checkpoints_list', agentId: a.id, checkpoints, created: cp });
      hub?.broadcast?.({ type: 'coder_checkpoints_list', agentId: a.id, checkpoints });
    },

    coder_checkpoints(ws, rawMsg) {
      const { id } = obj(rawMsg);
      const a = getAgent(id);
      const checkpoints = a?.workspace ? listCheckpoints(a.workspace) : [];
      sendTo(ws, { type: 'coder_checkpoints_list', agentId: a?.id || '', checkpoints });
    },

    coder_rewind(ws, rawMsg) {
      const { id, targetId } = obj(rawMsg);
      const a = getAgent(id);
      if (!a?.workspace) return;
      const target = typeof targetId === 'string' || typeof targetId === 'number' ? String(targetId) : '';
      const res = rewindCheckpoint(a.workspace, target);
      if (!res.ok) {
        sendTo(ws, { type: 'toast', level: 'error', message: res.reason });
        return;
      }
      const extra = res.removedAgentFiles?.length ? `; removed ${res.removedAgentFiles.length} agent file(s)` : '';
      const backup = res.safetyCheckpoint ? ` (safety backup: ${res.safetyCheckpoint.id})` : '';
      a.addEvent?.({ type: 'notice', content: `Rewound workspace to ${res.checkpoint.id} (${res.checkpoint.label}, ${String(res.checkpoint.hash).slice(0, 7)})${extra}${backup}.` });
      const checkpoints = listCheckpoints(a.workspace);
      const payload = { type: 'coder_checkpoints_list', agentId: a.id, checkpoints, rewound: res };
      sendTo(ws, payload);
      hub?.broadcast?.(payload);
    },

    coder_latest_session(ws, rawMsg) {
      const { workspace } = obj(rawMsg);
      const targetWs = safeWsPath(workspace, null);
      const match = targetWs ? findLatestWorkspaceSession([...agents.values()].map((a) => a.summary()), targetWs) : null;
      sendTo(ws, { type: 'coder_latest_session_result', workspace: targetWs, agent: match || null });
    },

    async coder_bestof(ws, rawMsg) {
      const { id, prompt, count } = obj(rawMsg);
      const a = getAgent(id);
      const cleanPrompt = typeof prompt === 'string' ? prompt.trim() : '';
      if (!a || a.role !== 'coder' || !a.workspace || !cleanPrompt) {
        sendTo(ws, { type: 'toast', level: 'error', message: 'Best-of-N requires a Coder agent workspace and a non-empty prompt.' });
        return;
      }
      if (!runBestOfAttempts || !createAgent) {
        sendTo(ws, { type: 'toast', level: 'error', message: 'Best-of-N runner unavailable on this server.' });
        return;
      }
      const n = Math.min(3, Math.max(2, Number(count) || 2));
      const basePrompt = expandUserPromptText(cleanPrompt, a);
      const suffixes = [
        '',
        '\n\n[Focus] Double-check edge cases, input validation, order preservation, and write thorough tests before editing.',
        '\n\n[Focus] Prefer the smallest surgical edit possible and verify with tests immediately.',
      ];
      const attempts = Array.from({ length: n }, (_, idx) => ({
        label: `attempt-${idx + 1}`,
        prompt: `${basePrompt}${suffixes[idx] || ''}`,
      }));
      sendTo(ws, { type: 'bestof_progress', agentId: a.id, status: 'started', count: n });
      try {
        const res = await runBestOfAttempts(a.workspace, {
          attempts,
          runAttempt: async (attempt, wt) => {
            const child = createAgent({
              name: `${a.name} · ${attempt.label}`.slice(0, 60),
              model: a.model,
              workspace: wt.wtDir,
              role: 'coder',
              think: a.think,
              effort: a.effort,
              permissionMode: a.permissionMode === 'plan' ? 'accept-edits' : a.permissionMode,
              autoApprove: true,
              pinModel: a.pinModel,
              autoVerify: a.autoVerify,
              parentId: a.id,
            });
            child.selfCheck = a.selfCheck;
            try {
              const done = child.waitForIdle();
              child.send(attempt.prompt);
              return await done;
            } finally {
              if (deleteAgent) await deleteAgent(null, { id: child.id }).catch(() => { /* cleanup temporary best-of agent */ });
            }
          },
        });
        const ok = !res.conflicts?.length && Boolean(res.merged?.length) && Boolean(res.winner?.testsPassed);
        a.addEvent?.({
          type: 'notice',
          content: res.winner && res.merged?.length
            ? `Best-of-${n} merged ${res.winner.label} (${res.merged.join(', ')}).`
            : (res.conflicts?.length ? `Best-of-${n} conflicts: ${res.conflicts.join(', ')}` : `Best-of-${n}: no passing changes to merge.`),
        });
        const resultMsg = {
          type: 'bestof_result',
          agentId: a.id,
          ok,
          count: n,
          candidates: res.candidates.map((c) => ({
            label: c.label,
            score: c.score,
            testsPassed: c.testsPassed,
            diagnosticsOk: c.diagnosticsOk,
            changedFiles: c.changedFiles,
            diffLines: c.diffLines,
          })),
          winner: res.winner ? { label: res.winner.label, score: res.winner.score, testsPassed: res.winner.testsPassed } : null,
          merged: res.merged || [],
          conflicts: res.conflicts || [],
        };
        sendTo(ws, resultMsg);
        hub?.broadcast?.(resultMsg);
      } catch (e) {
        sendTo(ws, { type: 'bestof_result', agentId: a.id, ok: false, error: e.message, candidates: [], merged: [], conflicts: [] });
        sendTo(ws, { type: 'toast', level: 'error', message: `Best-of-${n} failed: ${e.message}` });
      }
    },
  };
}
