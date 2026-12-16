// Project instruction files for the coder (2026-11-16, coder vs Claude Code): the first time a task touches a
// folder inside a project, the project's AGENTS.md / CLAUDE.md / .github/copilot-instructions.md is shown with the
// tool result, nearest folder first, up to the repository root. Each file is shown once per task.
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { repoKeySymbols } from './coderintel.js';
import { isSecretPath } from './tools.js';

const WORKSPACES = path.resolve(fileURLToPath(new URL('../workspaces', import.meta.url)));

export const SCRATCHPAD_REL = path.join('.agent', 'notes.md');
export const REPO_MEMORY_REL = path.join('.agent', 'repo-memory.md');

export async function readRepoMemory(workspace, maxChars = 1500) {
  if (!workspace) return '';
  const text = (await fs.readFile(path.join(workspace, REPO_MEMORY_REL), 'utf8').catch(() => { /* missing repo memory */ return ''; })).trim();
  if (!text) return '';
  return text.length > maxChars ? `${text.slice(0, maxChars)}\n[... cut]` : text;
}

export async function recordRepoMemory(workspace, rule) {
  const clean = String(rule || '').replace(/\s+/g, ' ').replace(/^-\s*/, '').trim().slice(0, 180);
  if (!workspace || !clean) return false;
  try {
    const abs = path.join(workspace, REPO_MEMORY_REL);
    const existing = (await fs.readFile(abs, 'utf8').catch(() => { /* new repo memory */ return ''; }))
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l.startsWith('- '));
    const entry = `- ${clean}`;
    const low = entry.toLowerCase();
    const deduped = [...existing.filter((l) => l.toLowerCase() !== low), entry].slice(-15);
    await fs.mkdir(path.dirname(abs), { recursive: true });
    await fs.writeFile(abs, `${deduped.join('\n')}\n`, 'utf8');
    await excludeAgentDir(workspace);
    return true;
  } catch { /* best-effort repo invariant persistence */
    return false;
  }
}

export function extractRepoLessonsFromTurn(turnMessages = []) {
  const toolOutputs = (turnMessages || [])
    .filter((m) => m?.role === 'tool' && (m.tool_name === 'run_command' || m.tool_name === 'run_python'))
    .map((m) => String(m.content || ''));
  const hadFail = toolOutputs.some((t) => /^\[exit code [1-9]/.test(t));
  const lastPassed = toolOutputs.length > 0 && /^\[exit code 0\]/.test(toolOutputs.at(-1));
  if (!hadFail || !lastPassed) return [];

  const failedText = toolOutputs.filter((t) => /^\[exit code [1-9]/.test(t)).join('\n');
  const rules = [];
  if (/silent-catch-test|silent catches?/i.test(failedText)) {
    rules.push('Every catch block in server/*.js must use the error or include a /* reason */ comment (silent-catch-test.mjs).');
  }
  if (/tool-list-test|takes every shared helper.*ctx/i.test(failedText)) {
    rules.push('Keep exact 67 tools in TOOL_ORDER and single-line ctx destructuring in server/tools/*.js (tool-list-test.mjs).');
  }
  if (/architecture-test|is missing from.*architecture/i.test(failedText)) {
    rules.push('Document every new server/*.js file in docs/architecture.md (architecture-test.mjs).');
  }
  if (/ERR_MODULE_NOT_FOUND/.test(failedText) && /Cannot find module ['"]\.{1,2}\//.test(failedText)) {
    rules.push('Node ESM relative imports in this repo require explicit file extensions (e.g. .js).');
  }
  if (/Cannot use import statement outside a module/i.test(failedText)) {
    rules.push('Use .mjs extension or --input-type=module for ESM scripts in this repo.');
  }
  if (/not a valid statement separator/i.test(failedText)) {
    rules.push('Shell is Windows PowerShell 5.1: chain commands with ; instead of &&.');
  }
  return [...new Set(rules)];
}

export async function readScratchpad(workspace, maxChars = 2500) {
  if (!workspace) return '';
  const text = (await fs.readFile(path.join(workspace, SCRATCHPAD_REL), 'utf8').catch(() => { /* missing or unreadable scratchpad */ return ''; })).trim();
  if (!text) return '';
  return text.length > maxChars ? `${text.slice(0, maxChars)}\n[... cut; read .agent/notes.md for the rest]` : text;
}

async function excludeAgentDir(workspace) {
  try {
    let dir = path.resolve(workspace);
    let repo = '';
    for (let i = 0; i < 6; i++) {
      if (dir.toLowerCase() === WORKSPACES.toLowerCase()) break;
      const st = await exists(path.join(dir, '.git'));
      if (st?.isDirectory()) { repo = dir; break; }
      const up = path.dirname(dir);
      if (up === dir) break;
      dir = up;
    }
    if (!repo) return;
    const infoDir = path.join(repo, '.git', 'info');
    const excludeFile = path.join(infoDir, 'exclude');
    await fs.mkdir(infoDir, { recursive: true });
    const cur = await fs.readFile(excludeFile, 'utf8').catch(() => { /* missing exclude file */ return ''; });
    if (/^\s*\.agent\/?\s*$/m.test(cur)) return;
    await fs.writeFile(excludeFile, `${cur}${cur && !cur.endsWith('\n') ? '\n' : ''}.agent/\n`, 'utf8');
  } catch { /* best-effort git exclude */ }
}

export async function writeScratchpad(workspace, content) {
  const clean = String(content || '').trim();
  if (!workspace || !clean) return false;
  try {
    await fs.mkdir(path.join(workspace, '.agent'), { recursive: true });
    await fs.writeFile(path.join(workspace, SCRATCHPAD_REL), `${clean}\n`, 'utf8');
    await excludeAgentDir(workspace);
    return true;
  } catch { /* scratchpad persistence is best-effort */
    return false;
  }
}

const NAMES = ['RUVO.md', 'AGENTS.md', 'CLAUDE.md', path.join('.github', 'copilot-instructions.md')];
const SKIP_DIRS = new Set(['.git', 'node_modules', 'dist', 'build', '.next', '__pycache__', '.venv', 'venv', 'coverage', 'target', '.cache']);
const exists = (p) => fs.stat(p).then((s) => s, () => { /* missing path */ return null; });

export function listInstructionFiles(target, { maxLevels = 8 } = {}) {
  if (!target) return [];
  let root;
  try {
    const st = fsSync.statSync(target);
    root = st.isDirectory() ? path.resolve(target) : path.dirname(path.resolve(target));
  } catch { /* missing target path */ return []; }
  const found = [];
  const seen = new Set();
  let dir = root;
  for (let level = 0; level < maxLevels; level++) {
    if (path.resolve(dir).toLowerCase() === WORKSPACES.toLowerCase()) break;
    for (const name of NAMES) {
      const abs = path.join(dir, name);
      if (seen.has(abs) || isSecretPath(abs)) continue;
      seen.add(abs);
      try {
        const s = fsSync.lstatSync(abs);
        if (s.isFile() && !s.isSymbolicLink()) {
          const rel = path.relative(root, abs).replace(/\\/g, '/');
          found.push(rel || name);
        }
      } catch { /* absent instruction file */ }
    }
    if (fsSync.existsSync(path.join(dir, '.git'))) break;
    const up = path.dirname(dir);
    if (up === dir) break;
    dir = up;
  }
  return found;
}
const git = (cwd, args) => new Promise((resolve) => {
  execFile('git', args, { cwd, timeout: 5000, windowsHide: true, maxBuffer: 1 << 20 }, (err, out) => resolve(err ? null : String(out).trim()));
});

export async function gitDiffStat(dir) {
  if (!dir) return '';
  const root = await git(dir, ['rev-parse', '--show-toplevel']);
  if (!root || path.resolve(root).toLowerCase() === WORKSPACES.toLowerCase()) return '';
  if (path.resolve(dir).toLowerCase().startsWith(`${WORKSPACES.toLowerCase()}${path.sep}`)) return '';
  const status = (await git(root, ['status', '--short'])) || '';
  const stat = (await git(root, ['diff', '--stat'])) || '';
  if (!status && !stat) return '';
  return [
    status ? `Status:\n${status.split('\n').slice(0, 25).join('\n')}` : '',
    stat ? `Diff stat:\n${stat}` : '',
  ].filter(Boolean).join('\n').slice(0, 1200);
}

export async function gitDiffPatch(dir, maxChars = 2400) {
  if (!dir) return '';
  const root = await git(dir, ['rev-parse', '--show-toplevel']);
  if (!root || path.resolve(root).toLowerCase() === WORKSPACES.toLowerCase()) return '';
  if (path.resolve(dir).toLowerCase().startsWith(`${WORKSPACES.toLowerCase()}${path.sep}`)) return '';
  const diff = (await git(root, ['diff', '--unified=2'])) || '';
  if (!diff) return '';
  return diff.length > maxChars ? `${diff.slice(0, maxChars)}\n... [diff cut]` : diff;
}

export async function repoMap(repo, { maxEntries = 36 } = {}) {
  const entries = await fs.readdir(repo, { withFileTypes: true }).catch(() => { /* unreadable repo dir */ return []; });
  const visible = entries.filter((e) => !SKIP_DIRS.has(e.name) && (!e.name.startsWith('.') || e.name === '.github'))
    .sort((a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || a.name.localeCompare(b.name));
  const layout = [];
  let count = 0;
  let dirsShown = 0;
  const topFiles = [];
  for (const ent of visible) {
    if (count >= maxEntries) break;
    if (ent.isDirectory() && dirsShown < 10) {
      dirsShown++;
      const sub = await fs.readdir(path.join(repo, ent.name), { withFileTypes: true }).catch(() => { /* unreadable subdir */ return []; });
      const children = sub.filter((c) => !SKIP_DIRS.has(c.name)).sort((a, b) => a.name.localeCompare(b.name));
      const shown = children.slice(0, 6).map((c) => (c.isDirectory() ? `${c.name}/` : c.name));
      count += 1 + shown.length;
      layout.push(`  ${ent.name}/${shown.length ? `: ${shown.join(', ')}${children.length > 6 ? ', ...' : ''}` : ''}`);
    } else if (!ent.isDirectory()) {
      topFiles.push(ent.name);
      count++;
    }
  }
  if (topFiles.length) layout.push(`  files: ${topFiles.slice(0, 12).join(', ')}${topFiles.length > 12 ? ', ...' : ''}`);

  const verify = [];
  const targeted = [];
  const pkgRaw = await fs.readFile(path.join(repo, 'package.json'), 'utf8').catch(() => { /* no package.json */ return ''; });
  if (pkgRaw) {
    try {
      const scripts = JSON.parse(pkgRaw).scripts || {};
      for (const k of ['test', 'lint', 'typecheck', 'check', 'build']) {
        if (scripts[k]) verify.push(`${k === 'test' ? 'npm test' : `npm run ${k}`} (${String(scripts[k]).slice(0, 60)})`);
      }
      const t = String(scripts.test || '').toLowerCase();
      if (/\bvitest\b/.test(t)) targeted.push('npx vitest run <file>');
      if (/\bjest\b/.test(t)) targeted.push('npx jest <file>');
      if (/\bnode\s+--test\b/.test(t)) targeted.push('node --test <file>');
      if (/\bmocha\b/.test(t)) targeted.push('npx mocha <file>');
    } catch { /* invalid package.json */ }
  }
  if (await exists(path.join(repo, 'pyproject.toml')) || await exists(path.join(repo, 'pytest.ini')) || await exists(path.join(repo, 'setup.py'))) {
    verify.push('pytest');
    targeted.push('pytest <file> -k <name>');
  }
  if (await exists(path.join(repo, 'Cargo.toml'))) {
    verify.push('cargo test', 'cargo check');
    targeted.push('cargo test <name>');
  }
  if (await exists(path.join(repo, 'go.mod'))) {
    verify.push('go test ./...');
    targeted.push('go test ./<pkg> -run <Name>');
  }
  if (await exists(path.join(repo, 'tsconfig.json')) && !verify.some((v) => /\btsc\b/i.test(v))) {
    verify.push('npx tsc --noEmit');
  }
  const makeRaw = await fs.readFile(path.join(repo, 'Makefile'), 'utf8').catch(() => { /* no Makefile */ return ''; });
  if (makeRaw && /^test:/m.test(makeRaw)) {
    verify.push('make test');
  }

  const symbols = repoKeySymbols(repo);
  if (!layout.length && !verify.length && !symbols) return '';
  const uniqTargeted = [...new Set(targeted)];
  return [
    `REPO MAP (${repo}):`,
    ...(layout.length ? layout : []),
    ...(verify.length ? [`Verify commands: ${verify.join(' | ')}`] : []),
    ...(uniqTargeted.length ? [`Targeted test: ${uniqTargeted.join(' | ')}`] : []),
    ...(symbols ? [symbols] : []),
  ].join('\n');
}

export async function gitSummary(repo) {
  const branch = await git(repo, ['rev-parse', '--abbrev-ref', 'HEAD']);
  if (branch == null) return '';
  const status = (await git(repo, ['status', '--short'])) || '';
  const log = (await git(repo, ['log', '--oneline', '-3'])) || '(no commits yet)';
  const lines = status ? status.split('\n') : [];
  const shown = lines.slice(0, 30).join('\n') + (lines.length > 30 ? `\n... and ${lines.length - 30} more` : '');
  return `GIT (${repo}): branch ${branch}; ${lines.length ? `${lines.length} uncommitted change${lines.length > 1 ? 's' : ''}:\n${shown}` : 'no uncommitted changes'}\nRecent commits:\n${log}`;
}

export async function projectNotes(target, seen = new Set(), { maxChars = 4000, maxLevels = 8 } = {}) {
  if (!target) return '';
  const st = await exists(target);
  let dir = st?.isDirectory() ? target : path.dirname(target);
  const found = [];
  let repo = null;
  for (let level = 0; level < maxLevels; level++) {
    // Task folders live inside Ruvo's own repository: a task there never gets Ruvo's CLAUDE.md or git.
    if (path.resolve(dir).toLowerCase() === WORKSPACES.toLowerCase()) break;
    for (const name of NAMES) {
      const file = path.join(dir, name);
      if (seen.has(file) || isSecretPath(file)) continue;
      const s = await exists(file);
      if (s?.isFile()) { seen.add(file); found.push(file); }
    }
    if (await exists(path.join(dir, '.git'))) { repo = dir; break; } // the repository root ends the walk
    const up = path.dirname(dir);
    if (up === dir) break;
    dir = up;
  }
  const parts = [];
  // The repository's state, once per repo per task, as Claude Code starts with it: branch, uncommitted changes,
  // recent commits (2026-11-16).
  const repoKey = repo && `git:${repo}`;
  if (repoKey && !seen.has(repoKey)) {
    seen.add(repoKey);
    const summary = await gitSummary(repo);
    if (summary) parts.push(summary);
    const map = await repoMap(repo);
    if (map) parts.push(map);
  }
  for (const file of found) {
    const text = (await fs.readFile(file, 'utf8').catch(() => '')).trim();
    if (!text) continue;
    parts.push(`PROJECT INSTRUCTIONS (${file}; follow them while working in this project):\n${text.length > maxChars ? `${text.slice(0, maxChars)}\n[... cut; read the file for the rest]` : text}`);
  }
  return parts.length ? `${parts.join('\n\n')}\n\n---\n` : '';
}
