// The guided improvement loop (the owner asked 2026-10-30): a stronger teacher (Claude Code, run headless)
// makes one general code fix a night from the improvement queue, under rules it can't change.
//   Inner loop (server/improver.js, the local model): lessons and playbooks, checked by graders.
//   This loop (Claude): code. Its sources: practice runs and the improver's failures (data/improve-queue.json).
//   With nothing fixable, it audits graders (notes only) or adds practice tasks.
// The runner, not Claude, decides what is kept: a change to a protected file (graders, the release check,
// the safety rules, this file) or failing unit tests undo the whole run; otherwise it commits locally.
// Never pushes or releases: GitHub releases stay the owner's call (the autopilot tests and releases).
// Held-out questions (webqa-tasks.mjs WEBQA_HELDOUT) never reach it, so the held-out score stays honest.
// Run: node scripts/eval/guide.mjs [--dry] [--force]   (nightly via Task Scheduler "AgentStudio Guide")
// Off with "guide": false in data/settings.json.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const DEV = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const DATA = path.join(DEV, 'data');
export const HISTORY_FILE = path.join(DATA, 'guide.json');
const RESULT_FILE = path.join(DATA, 'guide-result.json');
const LOG_FILE = path.join(DATA, 'guide.log');
const RUN_MS = 90 * 60000; // a run that isn't done in 90 minutes is stopped (and undone)
const GAP_MS = 20 * 3600000; // one run a day

// What the loop may never change: what judges it (graders, the release check, lesson records), how it is
// run (this file, the autopilot, releases), and the safety rules. Changing these is the owner's call.
export const PROTECTED = [
  // Every task file's graders (browse-tasks.mjs holds the browser, errand, acting, application and security
  // ones; it wasn't listed until a code review found it, 2026-11-08), and how attempts count.
  /^scripts\/eval\/(lesson|webqa|hard|real|browse)-tasks\.mjs$/, /^scripts\/eval\/tasks\.mjs$/,
  /^scripts\/eval\/(guard|taught|run|replay|impact|attempts|autopilot|guide|intelligence|mutate|unit)\.mjs$/, /^scripts\/eval\/taught\.json$/, /^scripts\/ask\.mjs$/,
  /^scripts\/release(-lib)?\.mjs$/, /^scripts\/hooks\//, /^CLAUDE\.md$/, /^AGENTS\.md$/, /^INTELLIGENCE\.md$/,
  /^server\/(auth|cfaccess|formfill|push|email)\.js$/, /^\.claude\//, /^\.git/,
];
export const isProtected = (file) => PROTECTED.some((re) => re.test(file.replace(/\\/g, '/')));

// What the runner looks at and commits: the code, the docs and the fixtures (not data/, the user's).
const PATHS = ['server', 'public', 'scripts', 'package.json', 'package-lock.json', 'README.md', 'AGENTS.md', 'CLAUDE.md', 'INTELLIGENCE.md'];

const git = (...args) => spawnSync('git', ['-C', DEV, ...args], { encoding: 'utf8' });
const readJson = (f, d) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return d; } };
function log(line) {
  const text = `${new Date().toLocaleString('en-US')}  ${line}`;
  console.log(text);
  fs.appendFileSync(LOG_FILE, `${text}\n`);
}

// Files changed in the working tree: [{ file, untracked }] (git status, every file in new folders).
export function changedFiles(status = git('status', '--porcelain=v1', '-uall', '--', ...PATHS).stdout) {
  return String(status).split('\n').filter(Boolean).map((l) => ({ file: l.slice(3).replace(/^"|"$/g, '').split(' -> ').pop(), untracked: l.startsWith('??') }))
    .filter((c) => c.file !== 'scripts/eval/taught.json');
}

// Puts every changed file back as it was committed (new files are deleted).
function undo(changes) {
  for (const c of changes) {
    if (c.untracked) fs.rmSync(path.join(DEV, c.file), { force: true });
    else git('restore', '--staged', '--worktree', '--', c.file);
  }
}

// The queue items it may work from: not yet guided, not held out.
export function openItems(queue, heldOut = new Set()) {
  return (queue || []).filter((x) => !x.guided && !heldOut.has(x.id));
}

// Whether to run now; a reason string if not.
export async function whyNot({ force = false, state = readJson(path.join(DATA, 'autopilot.json'), {}), settings = readJson(path.join(DATA, 'settings.json'), {}), history = readJson(HISTORY_FILE, []), games = null, busy = null, dirty = null } = {}) {
  if (settings.guide === false) return 'switched off ("guide": false in settings)';
  if (['testing', 'practicing'].includes(state.phase)) return `the autopilot is ${state.phase}`;
  const last = history.at(-1);
  if (!force && last && Date.now() - new Date(last.at) < GAP_MS) return `it already ran at ${last.at}`;
  const g = games ?? await import('../../server/gaming.js').then((m) => m.runningGames()).catch(() => []);
  if (g.length) return `a game is running (${g.join(', ')})`;
  const b = busy ?? userBusy();
  if (b) return 'the user has a task running';
  const d = dirty ?? changedFiles();
  if (d.length) return `uncommitted work in the code (${d.slice(0, 3).map((c) => c.file).join(', ')})`;
  return '';
}

// One of the user's agents working in the last 10 minutes (lesson and practice agents don't count).
function userBusy() {
  const agents = readJson(path.join(DATA, 'agents.json'), []);
  return agents.some((a) => a.activeRun && !/^(eval|practice:|Claude:) /.test(a.name || '') && Date.now() - (a.updatedAt || 0) < 10 * 60000);
}

export function prompt(items, heldOut) {
  return `You are the guide in Ruvo's improvement loop, running unattended at night (scripts/eval/guide.mjs). Make ONE general improvement to Ruvo's code, then stop.

What to work on:
- The queue items below (from data/improve-queue.json: practice runs, and failures the local model's lessons and playbooks couldn't fix). Group them, pick the most common problem that code can fix, and fix it generally in the existing module (a new file only for a truly new part). Every person who uses Ruvo should benefit, not one request.
- Add a test built from real data (the item's own tool results, data/ask-runs/*.json, or a page saved under scripts/fixtures) to the existing *-test.mjs that covers that module. Never put the user's personal details in committed files.
- If nothing in the queue is fixable by code (model flakiness, a site down), do ONE of these instead: (a) audit a grader by replaying saved lesson results in data/eval/*.json for false fails or false passes, and write what you find to data/guide-notes.md (never edit graders); (b) add 3 new general practice tasks to scripts/eval/practice-tasks.mjs in an area it doesn't cover yet.

Rules (the runner undoes the whole run if the first two are broken):
- Never edit these protected files: ${PROTECTED.map((r) => r.source.replace(/\\\//g, '/').replace(/\\\./g, '.').replace(/^\^|\$$/g, '')).join(', ')} (patterns: (a|b) is either).
- node scripts/eval/unit.mjs must exit 0 when you finish.
- Read CLAUDE.md first and follow it: no CAPTCHA solving, no sign-ins or accounts, never submit forms or send anything, auto apply stays off, keep data local.
- Don't commit, push, tag, release, restart the server, or start the autopilot, run.mjs or lesson runs: the runner checks and commits your work. At most 2 live checks with node scripts/ask.mjs (each --timeout 10).
- Never look at results or answers for these held-out questions: ${[...heldOut].join(', ')}.
- Run node scripts/eval/mutate.mjs --only <the file you changed> --per 20 and add tests for planted bugs it misses in your new code.

When done, write data/guide-result.json: {"fixed": ["<queue item ids>"], "summary": "<commit subject, under 72 characters>", "body": "<2-4 short lines: what changed and why, with the evidence>"}. If you changed nothing: {"fixed": [], "summary": "", "body": "<why>"}.

Queue items:
${JSON.stringify(items.map((x) => ({ id: x.id, task: x.task, verdict: x.verdict, issues: x.issues, answer: String(x.answer || '').slice(0, 300) })), null, 1)}`;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const force = process.argv.includes('--force');
  const why = await whyNot({ force });
  const { WEBQA_HELDOUT } = await import('./webqa-tasks.mjs');
  const queue = readJson(path.join(DATA, 'improve-queue.json'), []);
  const items = openItems(queue, WEBQA_HELDOUT).slice(-25);
  if (process.argv.includes('--dry')) { console.log(why ? `Would not run: ${why}.` : `Would run on ${items.length} queue item(s).`); process.exit(0); }
  if (why) { log(`Guide: not run: ${why}.`); process.exit(0); }
  const head = git('rev-parse', '--short', 'HEAD').stdout.trim();
  fs.rmSync(RESULT_FILE, { force: true });
  log(`Guide: started on ${head} with ${items.length} queue item(s).`);
  const t0 = Date.now();
  const allow = ['Read', 'Edit', 'Write', 'Glob', 'Grep', 'Bash(node:*)', 'Bash(git status:*)', 'Bash(git diff:*)', 'Bash(git log:*)', 'Bash(git show:*)'];
  const deny = ['Bash(git push:*)', 'Bash(git commit:*)', 'Bash(git reset:*)', 'Bash(git checkout:*)', 'Bash(git tag:*)', 'WebFetch', 'WebSearch'];
  // Claude Code's own program, not its npm .cmd shim: no shell, so the prompt (on stdin) and the tool names
  // reach it exactly as written.
  const exe = [process.env.APPDATA && path.join(process.env.APPDATA, 'npm', 'node_modules', '@anthropic-ai', 'claude-code', 'bin', 'claude.exe')].find((p) => p && fs.existsSync(p)) || 'claude';
  const run = spawnSync(exe, ['-p', '--permission-mode', 'dontAsk', '--allowedTools', ...allow, '--disallowedTools', ...deny],
    { cwd: DEV, input: prompt(items, WEBQA_HELDOUT), encoding: 'utf8', timeout: RUN_MS, maxBuffer: 32 << 20, windowsHide: true });
  fs.writeFileSync(path.join(DATA, 'guide-last-output.txt'), `${run.stdout || ''}\n${run.stderr || ''}`);
  const changes = changedFiles();
  const result = readJson(RESULT_FILE, null);
  const entry = { at: new Date().toISOString(), head, items: items.map((x) => x.id), minutes: Math.round((Date.now() - t0) / 60000), files: changes.map((c) => c.file), summary: result?.summary || '' };
  const touched = changes.filter((c) => isProtected(c.file));
  if (run.error || run.status !== 0) entry.outcome = `undone: Claude stopped (${run.error?.code || `exit ${run.status}`})`;
  else if (touched.length) entry.outcome = `undone: it changed protected files (${touched.map((c) => c.file).join(', ')})`;
  else if (!changes.length) entry.outcome = `no change: ${result?.body || 'nothing written'}`;
  else {
    const unit = spawnSync(process.execPath, ['scripts/eval/unit.mjs'], { cwd: DEV, encoding: 'utf8', timeout: 15 * 60000 });
    if (unit.status !== 0) entry.outcome = `undone: unit tests failed (${(unit.stdout.match(/FAIL\s+\S+/g) || []).slice(0, 3).join(', ')})`;
  }
  if (!entry.outcome) {
    git('add', '--', ...changes.map((c) => c.file));
    const msg = `${result?.summary || 'Guided fix from the improvement queue'}\n\n${result?.body || ''}\n\nMade by the nightly guided run (scripts/eval/guide.mjs) from: ${(result?.fixed || []).join(', ') || 'no queue item'}.`;
    const c = git('commit', '-q', '-m', msg);
    entry.commit = c.status === 0 ? git('rev-parse', '--short', 'HEAD').stdout.trim() : null;
    entry.outcome = entry.commit ? `committed ${entry.commit} (not pushed)` : `undone: commit failed (${c.stderr.slice(0, 120)})`;
    if (entry.commit) {
      const fixed = new Set(result?.fixed || []);
      const q = readJson(path.join(DATA, 'improve-queue.json'), []);
      for (const x of q) if (fixed.has(x.id)) Object.assign(x, { guided: entry.at, commit: entry.commit });
      fs.writeFileSync(path.join(DATA, 'improve-queue.json'), JSON.stringify(q, null, 1));
    }
  }
  if (/^undone/.test(entry.outcome)) undo(changes);
  fs.writeFileSync(HISTORY_FILE, JSON.stringify([...readJson(HISTORY_FILE, []), entry].slice(-100), null, 1));
  log(`Guide: ${entry.outcome}${entry.summary ? ` — ${entry.summary}` : ''} (${entry.minutes} min).`);
  process.exit(0);
}
