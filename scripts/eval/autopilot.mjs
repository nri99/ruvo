// Continuous improvement without regressions (the user, 2026-10-24: "I just want continuous improvements
// over time that don't regress"). Started by the server (server/maintenance.js startAutopilot) when the PC is idle and the
// dev code has committed changes the running release doesn't have:
//   1. run Ruvo on the dev code and run the lessons the changes could affect (guard.mjs + impact)
//   2. all pass: a new version (bump, CHANGELOG, tag), installed and switched to, pushed to GitHub with
//      its tag, backed up to the personal Drive, and a snapshot added to INTELLIGENCE.md
//   3. any fail (after one retry for flaky ones): back to the last good version; the failure is kept in
//      data/autopilot.json and data/autopilot.log for the next session to fix, and that commit isn't tried again
// The server stops it when the user starts a task (their task comes first) and it resumes later from the
// results already recorded. Run by hand: node scripts/eval/autopilot.mjs [--dry]
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { loadCurrent } from '../release-lib.mjs';
import { loadTaught } from './taught.mjs';

const DEV = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
export const STATE_FILE = path.join(DEV, 'data', 'autopilot.json');
const LOG = path.join(DEV, 'data', 'autopilot.log');
// What counts as Ruvo's code for "has it changed": data/, playbooks/ and knowledge/ change while it runs.
// The lesson runner writes its results to scripts/eval/taught.json mid-test, so that file isn't code: counting
// it made every test end in "the code changed" and then blocked the next one as uncommitted work (2026-10-29).
export const CODE_PATHS = ['server', 'public', 'scripts', 'package.json', 'package-lock.json', ':(exclude)scripts/eval/taught.json'];

const git = (...a) => execFileSync('git', ['-C', DEV, ...a], { encoding: 'utf8' }).trim();
export const readState = () => { try { return JSON.parse(fs.readFileSync(STATE_FILE, 'utf8')); } catch { return {}; } };
const saveState = (s) => fs.writeFileSync(STATE_FILE, `${JSON.stringify(s, null, 1)}\n`);
const log = (msg) => { const line = `${new Date().toLocaleString('en-US')}  ${msg}`; console.log(line); fs.appendFileSync(LOG, `${line}\n`); };
const node = (args, opts = {}) => spawnSync(process.execPath, args, { cwd: DEV, encoding: 'utf8', maxBuffer: 64 << 20, ...opts });

// The newest installed version that isn't dev: what the user goes back to.
export function lastGood() {
  const cur = loadCurrent() || {};
  return cur.version && cur.version !== 'dev' ? cur.version : cur.previous?.version || null;
}

// Why there's nothing to do, or '' when the dev code has committed changes the last good version lacks.
export function nothingToDo(state = readState()) {
  if (git('status', '--porcelain', '--', ...CODE_PATHS)) return 'uncommitted code changes (work in progress)';
  const good = lastGood();
  if (!good) return 'no installed release to compare with';
  if (!spawnSync('git', ['-C', DEV, 'diff', '--quiet', good, 'HEAD', '--', ...CODE_PATHS]).status) return `the code is the same as ${good}`;
  const head = git('rev-parse', 'HEAD');
  if (state.failed?.commit === head) return `this commit already failed (${state.failed.lessons.join(', ')}); waiting for a fix`;
  return '';
}

async function waitForServer(ms = 6 * 60000) {
  const port = JSON.parse(fs.readFileSync(path.join(DEV, 'data', 'settings.json'), 'utf8')).port;
  for (const t0 = Date.now(); Date.now() - t0 < ms;) {
    await new Promise((r) => setTimeout(r, 5000));
    const code = await fetch(`http://127.0.0.1:${port}/`).then((r) => r.status).catch(() => 0);
    if (code) return true;
  }
  return false;
}
const useVersion = async (v) => { node(['scripts/release.mjs', 'use', v]); await new Promise((r) => setTimeout(r, 15000)); return waitForServer(); };

// "Run: node scripts/eval/run.mjs --set lessons --label guard --only a,b" -> ['a', 'b'] (null: guard passed).
const guard = () => { const g = node(['scripts/eval/guard.mjs']); return g.status === 0 ? null : (g.stdout.match(/--only (\S+)/) || [, ''])[1].split(',').filter(Boolean); };

// llama.cpp updates (the owner, 2026-12-17: "make sure llama gets updated and tested automatically with each
// ruvo build"). A newer build of the official engine (engine/llama.cpp, shared by every version) is tried along
// with a build under test, at most weekly (llama.cpp publishes several builds a day and each trial reruns every
// lesson): downloaded with its SHA-256 checked, measured against the current build on the same model, swapped in
// only if no slower, then every taught lesson runs on it. A lesson that regressed puts the old build back.
// Measured 2026-12-17 (b12098 -> b13435, Qwen3.6-35B-A3B on the RX 6650 XT): writing 17.5 -> 24.6 tok/s.
export const ENGINE_EVERY_MS = 7 * 86400000;
export function engineDue(state, installedTag, latestTag, buildNumber, now = Date.now()) {
  if (!buildNumber(latestTag) || buildNumber(latestTag) <= buildNumber(installedTag)) return false;
  if (state.engineRejected?.tag === latestTag) return false;
  return !state.engineTriedAt || now - new Date(state.engineTriedAt).getTime() >= ENGINE_EVERY_MS;
}
// Judged on a whole agent turn, assumed to read ~2,000 new tokens and write ~300: separate limits rejected b13435
// on the 9B, which read 15% slower (657 -> 558 tok/s; the old build itself measured 522-657) but wrote 53% faster
// (23.8 -> 36.5), a 15.7 s turn down to 11.8 s (2026-12-17). The turn may take at most 5% longer; no answer fails.
export const turnSeconds = (s) => 2000 / s.prompt + 300 / s.gen;
export const speedOk = (before, after) => !!after && after.gen > 0 && after.prompt > 0
  && (!(before?.gen > 0 && before?.prompt > 0) || turnSeconds(after) <= turnSeconds(before) * 1.05);
// "REGRESSION <id>" lines of a lesson run.
export const regressionsIn = (out) => [...String(out).matchAll(/^REGRESSION (\S+)/gm)].map((m) => m[1]);

const ENGINE = path.join(DEV, 'engine');
const FIT_CACHE = path.join(DEV, 'data', 'fit-cache.json');
const stopEngines = () => (process.platform === 'win32'
  ? spawnSync('taskkill', ['/IM', 'llama-server.exe', '/F'], { windowsHide: true })
  : spawnSync('pkill', ['-x', 'llama-server']));

// One request to a llama-server build on a spare port: { prompt, gen } tok/s, or null if it didn't load or answer.
export async function engineSpeed(dir) {
  const { listLlamaModels, moeTuningFor, flashAttn } = await import('../../server/llamacpp.js');
  const settings = JSON.parse(fs.readFileSync(path.join(DEV, 'data', 'settings.json'), 'utf8'));
  const models = await listLlamaModels();
  const want = settings.tiers?.everyday || settings.model;
  const model = models.find((m) => m.name === want) || models.find((m) => !m.lazyBytes);
  if (!model) return null;
  const moe = moeTuningFor(model.name);
  const args = ['-m', model.path, '-ngl', '99', '-c', '8192', '-fa', flashAttn(model), '--port', '4799', '--host', '127.0.0.1',
    ...(moe ? ['--n-cpu-moe', String(moe.cpuMoe), '--moe-cache-mib', String(moe.cacheMib)] : [])];
  const { spawn } = await import('node:child_process');
  stopEngines();
  const p = spawn(path.join(dir, process.platform === 'win32' ? 'llama-server.exe' : 'llama-server'), args, { stdio: 'ignore', windowsHide: true });
  try {
    let up = false;
    for (let i = 0; i < 300 && p.exitCode == null && !up; i++) {
      await new Promise((r) => setTimeout(r, 1000));
      up = await fetch('http://127.0.0.1:4799/health').then((r) => r.ok).catch(() => false);
    }
    if (!up) return null;
    const text = fs.readFileSync(path.join(DEV, 'server', 'llamacpp.js'), 'utf8').slice(0, 11000);
    const body = { messages: [{ role: 'user', content: `Explain what the first three exported functions in this code do.\n\n${text}` }], max_tokens: 256, temperature: 0, chat_template_kwargs: { enable_thinking: false } };
    const ask = (b) => fetch('http://127.0.0.1:4799/v1/chat/completions', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ...b, cache_prompt: false }), signal: AbortSignal.timeout(10 * 60000) }).then((x) => x.json()).then((r) => r.timings || {});
    // A fresh build compiles its GPU shaders on the first request: its prompt reading measured 273, 361 and 558 tok/s
    // in three cold runs (2026-12-17). One warm-up request first, then the best of two.
    await ask({ ...body, messages: [{ role: 'user', content: text.slice(0, 2000) }], max_tokens: 16 });
    const runs = [await ask(body), await ask(body)].filter((t) => t.predicted_n > 0);
    if (!runs.length) return null;
    const best = (k) => Math.round(Math.max(...runs.map((t) => t[k])) * 10) / 10;
    return { model: model.name, prompt: best('prompt_per_second'), gen: best('predicted_per_second') };
  } catch { return null; } finally { p.kill(); await new Promise((r) => setTimeout(r, 3000)); }
}

// Installs and measures a newer engine build if one is due; returns the trial ({ from, to, before, after }) once
// it is swapped in, or null.
async function engineTrial(state) {
  const se = await import('../setup-engine.mjs');
  const cur = path.join(ENGINE, 'llama.cpp'), next = path.join(ENGINE, 'llama.cpp-next'), prev = path.join(ENGINE, 'llama.cpp-prev');
  if (!se.PATTERN || !fs.existsSync(cur)) return null;
  const installed = se.installedBuild(cur);
  const { release, asset } = await se.fetchLlamaAsset(se.PATTERN);
  if (!engineDue(state, installed, release.tag_name, se.buildNumber)) return null;
  saveState({ ...readState(), engineTriedAt: new Date().toISOString() });
  log(`Trying llama.cpp ${release.tag_name} (installed: ${installed || 'unknown build'}).`);
  const reject = (why) => { fs.rmSync(next, { recursive: true, force: true }); saveState({ ...readState(), engineRejected: { tag: release.tag_name, why, at: new Date().toISOString() } }); log(`Kept llama.cpp ${installed}: ${release.tag_name} ${why}.`); return null; };
  try { await se.installEngine(next, { release, asset, requireDigest: true }); } catch (e) { return reject(`could not be installed (${e.message})`); }
  const before = await engineSpeed(cur), after = await engineSpeed(next);
  const fmt = (s) => (s ? `${s.prompt} tok/s reading, ${s.gen} writing` : 'no answer');
  log(`Engine speed on ${after?.model || before?.model || 'the everyday model'}: ${installed} ${fmt(before)}; ${release.tag_name} ${fmt(after)}.`);
  if (!speedOk(before, after)) return reject(after ? 'was slower' : 'did not load or answer');
  stopEngines();
  fs.rmSync(prev, { recursive: true, force: true });
  fs.renameSync(cur, prev);
  fs.renameSync(next, cur);
  // Context sizes were fitted with the old build; kept to restore on a rollback.
  if (fs.existsSync(FIT_CACHE)) fs.renameSync(FIT_CACHE, `${FIT_CACHE}.prev`);
  const trial = { from: installed, to: release.tag_name, before, after };
  saveState({ ...readState(), engineTrialActive: trial });
  return trial;
}

// Runs lessons, its output kept in the log; returns the ids that regressed.
function runLessons(ids, label) {
  const r = node(['scripts/eval/run.mjs', '--set', 'lessons', '--label', label, '--only', ids.join(',')]);
  fs.appendFileSync(LOG, `${r.stdout || ''}${r.stderr || ''}`);
  return regressionsIn(r.stdout);
}

// reject: don't try this build again (it regressed); otherwise it is tried with the next build tested.
// Lessons that fail on the new engine but also fail on the old one aren't the engine's doing: the first real trial
// (2026-12-17) found l3-drive-or-fly, l7-flight-fixed, l7-flexible-month and l9-cross-check failing the same way on
// b12098 two days earlier, and would have rolled back a faster engine for them. A lesson that passes once on the old
// build may only be flaky, so it counts only if it then fails a third time on the new one (`failedAgain`): the second
// trial (2026-12-18) rejected b13435 for l7-flexible-month, l7-flight-fixed and l9-cross-check, which had failed the
// same way on b12098 before (an ambiguous lesson, fixed since); b12098 passed them once by chance. Pure: which ids count.
export const engineRegressions = (failedOnNew, failedOnOld, failedAgain = failedOnNew) => failedOnNew.filter((id) => !failedOnOld.includes(id) && failedAgain.includes(id));

// The ids still failing after the retry, run once more on the old build (swapped in for the run, then back); those
// that pass there run a third time on the new build, and only the ones failing again are blamed.
async function engineBlame(trial, ids) {
  const cur = path.join(ENGINE, 'llama.cpp'), prev = path.join(ENGINE, 'llama.cpp-prev'), aside = path.join(ENGINE, 'llama.cpp-new');
  stopEngines();
  fs.renameSync(cur, aside); fs.renameSync(prev, cur);
  let failedOnOld;
  try {
    if (!(await useVersion('dev'))) throw new Error('Ruvo did not come back on the dev code');
    failedOnOld = runLessons(ids, `engine-${trial.from}-baseline`);
  } finally {
    stopEngines();
    fs.renameSync(cur, prev); fs.renameSync(aside, cur);
  }
  if (!(await useVersion('dev'))) throw new Error('Ruvo did not come back on the dev code');
  const suspects = engineRegressions(ids, failedOnOld);
  const old = ids.filter((id) => !suspects.includes(id));
  if (old.length) log(`Also failing on llama.cpp ${trial.from}, so not the engine: ${old.join(', ')}.`);
  if (!suspects.length) return [];
  const blamed = engineRegressions(suspects, failedOnOld, runLessons(suspects, `engine-${trial.to}-confirm`));
  const flaky = suspects.filter((id) => !blamed.includes(id));
  if (flaky.length) log(`Passed on a third try on llama.cpp ${trial.to}, so flaky, not the engine: ${flaky.join(', ')}.`);
  return blamed;
}

// A trial that never finished (the PC froze 30 minutes into the first real one, 2026-12-17, and came back with the new
// build in place and nothing to say so): the next run puts the old build back first. Tried again later, not rejected.
// Not while the run that started it is still alive (the server calls --dry every 5 minutes).
export const interruptedTrial = (state, prevExists, alive) => (state.engineTrialActive && prevExists && !(state.pid && alive(state.pid)) ? state.engineTrialActive : null);
const pidAlive = (pid) => { if (pid === process.pid) return false; try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
function recoverEngine() {
  const t = interruptedTrial(readState(), fs.existsSync(path.join(ENGINE, 'llama.cpp-prev')), pidAlive);
  if (t) engineRollback(t, 'was interrupted before its lessons finished (the run stopped or the PC restarted)', false);
  // Nothing left to undo (no old build kept): just drop the stale record.
  else if (readState().engineTrialActive && !fs.existsSync(path.join(ENGINE, 'llama.cpp-prev'))) saveState({ ...readState(), engineTrialActive: null });
}

function engineRollback(trial, why, reject = true) {
  stopEngines();
  const cur = path.join(ENGINE, 'llama.cpp'), prev = path.join(ENGINE, 'llama.cpp-prev');
  fs.rmSync(cur, { recursive: true, force: true });
  fs.renameSync(prev, cur);
  if (fs.existsSync(`${FIT_CACHE}.prev`)) fs.renameSync(`${FIT_CACHE}.prev`, FIT_CACHE);
  saveState({ ...readState(), engineTrialActive: null, ...(reject ? { engineRejected: { tag: trial.to, why, at: new Date().toISOString() } } : { engineTriedAt: null }) });
  log(`Put llama.cpp ${trial.from} back: ${trial.to} ${why}.`);
}

// Minor when a tool was added since the last version (a new ability), else patch.
export function nextVersion(current, toolsBefore, toolsNow) {
  const [a, b, c] = current.split('.').map(Number);
  return toolsNow > toolsBefore ? `${a}.${b + 1}.0` : `${a}.${b}.${c + 1}`;
}
const toolCount = (src) => (String(src).match(/schema: fn\('/g) || []).length;
// Tools live in tools.js and, since 2026-11-20, server/tools/<area>.js: count both (at a commit, or on disk).
const toolsAt = (commit) => toolCount([git('show', `${commit}:server/tools.js`), ...git('ls-tree', '--name-only', commit, 'server/tools/').split('\n').filter((f) => /\.js$/.test(f)).map((f) => git('show', `${commit}:${f}`))].join('\n'));
const toolsOnDisk = () => { const dir = path.join(DEV, 'server', 'tools'); const areas = fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => f.endsWith('.js')).map((f) => fs.readFileSync(path.join(dir, f), 'utf8')) : []; return toolCount([fs.readFileSync(path.join(DEV, 'server', 'tools.js'), 'utf8'), ...areas].join('\n')); };

// The CHANGELOG's "Unreleased" notes become the version's, with the commits' subjects under them.
export function changelogFor(text, version, date, subjects) {
  const body = subjects.map((s) => `- ${s}`).join('\n');
  const m = String(text).match(/## Unreleased\n([\s\S]*?)(?=\n## |$)/);
  const notes = m ? m[1].trim() : '';
  const section = `## v${version} (${date})\n\n${notes ? `${notes}\n\n` : ''}Changes:\n${body}\n`;
  return m ? text.replace(m[0], `## Unreleased\n\n${section}`) : text.replace(/\n## /, `\n## Unreleased\n\n${section}\n## `);
}

async function release() {
  const good = lastGood();
  const pkg = JSON.parse(fs.readFileSync(path.join(DEV, 'package.json'), 'utf8'));
  const version = nextVersion(pkg.version, toolsAt(good), toolsOnDisk());
  const subjects = git('log', '--format=%s', `${good}..HEAD`).split('\n').filter((s) => s && !/^Release v/.test(s));
  pkg.version = version;
  fs.writeFileSync(path.join(DEV, 'package.json'), `${JSON.stringify(pkg, null, 2)}\n`);
  const cl = path.join(DEV, 'CHANGELOG.md');
  fs.writeFileSync(cl, changelogFor(fs.readFileSync(cl, 'utf8'), version, new Date().toLocaleDateString('en-CA'), subjects));
  const lock = path.join(DEV, 'package-lock.json');
  if (fs.existsSync(lock)) { const l = JSON.parse(fs.readFileSync(lock, 'utf8')); l.version = version; if (l.packages?.['']) l.packages[''].version = version; fs.writeFileSync(lock, `${JSON.stringify(l, null, 2)}\n`); }
  git('add', 'package.json', 'CHANGELOG.md', ...(fs.existsSync(lock) ? ['package-lock.json'] : []));
  git('commit', '-q', '-m', `Release v${version}\n\nTested and released by the autopilot (scripts/eval/autopilot.mjs): every lesson passed on this code.`);
  git('tag', `v${version}`);
  const inst = node(['scripts/release.mjs', 'install', `v${version}`]);
  if (inst.status) throw new Error(`install failed: ${(inst.stderr || inst.stdout).slice(-400)}`);
  await useVersion(`v${version}`);
  log(`Released v${version} (${subjects.length} change${subjects.length === 1 ? '' : 's'}) and switched to it.`);
  // Outward: GitHub and the Drive backup (the user said yes to both, 2026-10-24).
  const branch = git('rev-parse', '--abbrev-ref', 'HEAD');
  const push = spawnSync('git', ['-C', DEV, 'push', 'origin', branch, '--follow-tags'], { encoding: 'utf8' });
  log(push.status ? `Push failed: ${(push.stderr || '').slice(-300)}` : `Pushed v${version} to GitHub.`);
  const { jobArgs } = await import('../../server/maintenance.js');
  const b = jobArgs('backup');
  if (Array.isArray(b)) { const r = node(b, { timeout: 30 * 60000 }); log(r.status ? `Backup failed: ${(r.stderr || r.stdout).slice(-200)}` : 'Backed up to the personal Drive.'); }
  // The tools themselves (tool-bench.mjs), then the snapshot that compares everything with last time.
  const bench = node(['scripts/eval/tool-bench.mjs'], { timeout: 60 * 60000 });
  log(bench.status ? 'Tool benchmark did not finish.' : `Tool benchmark: ${(bench.stdout.match(/(\d+\/\d+) tool tasks passed/) || [, '?'])[1]}.`);
  // How trustworthy the tests are (planted bugs caught), at most weekly: it takes a while.
  const lastMut = (await import('./mutate.mjs').then((m) => m.latestMutation()).catch(() => null));
  if (!lastMut || Date.now() - new Date(lastMut.at) > 7 * 86400000) {
    const mut = node(['scripts/eval/mutate.mjs', '--per', '6'], { timeout: 3 * 3600000 });
    log(mut.status ? 'Planted-bug check did not finish.' : (mut.stdout.match(/Tests caught .*?%\)/) || ['Planted-bug check done.'])[0]);
  }
  const intel = node(['scripts/eval/intelligence.mjs']);
  if (!intel.status) { git('add', 'INTELLIGENCE.md'); git('commit', '-q', '-m', `INTELLIGENCE.md: snapshot for v${version}`); spawnSync('git', ['-C', DEV, 'push', 'origin', branch], { encoding: 'utf8' }); }
  return version;
}

// Practice (the owner, 2026-10-29: "continuously run tasks through Ruvo's tools, and then use
// the output to improve Ruvo without regressions"): when there's nothing to test, the next few
// practice tasks run on the version in use, and what went wrong goes into the improvement queue
// (data/improve-queue.json) that code fixes are made from. Fixes then go through the test above, so
// nothing reaches the user that made the lessons worse.
export const QUEUE_FILE = path.join(DEV, 'data', 'improve-queue.json');
export function issuesOf(run) {
  const out = [];
  if (run.verdict === 'PROBLEM') out.push(`no good answer (${run.ended || 'problem'})`);
  for (const t of run.tools || []) if (t.status === 'error') out.push(`${t.name} failed: ${String(t.result).replace(/\s+/g, ' ').slice(0, 160)}`);
  for (const n of run.notices || []) if (/sent the agent back|fact check|not found in any source|looked stuck|asked the agent|Not finished|mistake/i.test(n)) out.push(`caught: ${n.slice(0, 200)}`);
  for (const e of run.errors || []) out.push(`error: ${String(e).slice(0, 160)}`);
  return [...new Set(out)].slice(0, 12);
}
async function practice(state, count = 3) {
  const { PRACTICE_TASKS } = await import('./practice-tasks.mjs');
  const start = (state.practiceNext || 0) % PRACTICE_TASKS.length;
  saveState({ ...state, pid: process.pid, phase: 'practicing', startedAt: new Date().toISOString() });
  let queue = [];
  try { queue = JSON.parse(fs.readFileSync(QUEUE_FILE, 'utf8')); } catch { /* first run */ }
  const workspace = path.join(DEV, 'workspaces', 'practice');
  fs.mkdirSync(workspace, { recursive: true });
  for (let k = 0; k < count; k++) {
    const t = PRACTICE_TASKS[(start + k) % PRACTICE_TASKS.length];
    const r = node(['scripts/ask.mjs', t.task, '--practice', '--timeout', '15', '--workspace', workspace], { timeout: 20 * 60000 });
    const file = (r.stdout.match(/Full run: (\S+\.json)/) || [])[1];
    let run = null;
    try { run = JSON.parse(fs.readFileSync(path.join(DEV, file), 'utf8')); } catch { /* not started */ }
    const issues = run ? issuesOf(run) : ['the run did not start'];
    queue.push({ id: t.id, task: t.task, at: new Date().toISOString(), verdict: run?.verdict || 'NOT RUN', seconds: run?.seconds, issues, answer: String(run?.answer || '').slice(0, 600), version: lastGood() });
    log(`Practice ${t.id}: ${run?.verdict || 'not run'}${issues.length ? ` (${issues.length} issue${issues.length > 1 ? 's' : ''})` : ''}.`);
  }
  fs.writeFileSync(QUEUE_FILE, JSON.stringify(queue.slice(-300), null, 1));
  saveState({ ...readState(), pid: null, phase: 'idle', practiceNext: (start + count) % PRACTICE_TASKS.length, lastPractice: new Date().toISOString() });
}

// The engine trial alone, never a release: node scripts/eval/autopilot.mjs --engine [--force]. For a hand-run test
// and while the autopilot is paused (settings "autopilot": false, 2026-10-30). --force ignores the weekly limit and an
// earlier rejection of the same build. Lessons run on the dev code; Ruvo goes back to the version it was on.
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url) && process.argv.includes('--engine')) {
  recoverEngine();
  const state = readState();
  if (state.phase === 'testing' && state.pid) { console.log(`The autopilot is testing (pid ${state.pid}); try later.`); process.exit(1); }
  const back = loadCurrent()?.version || lastGood();
  saveState({ ...state, pid: process.pid, phase: 'testing', startedAt: new Date().toISOString() });
  let trial = null, switched = false;
  try {
    trial = await engineTrial(process.argv.includes('--force') ? {} : state);
    if (!trial) log('Engine trial: nothing to try (no newer build, tried this week, or rejected).');
    else {
      switched = true;
      if (!(await useVersion('dev'))) throw new Error('Ruvo did not come back on the dev code');
      let regressed = runLessons(Object.keys(loadTaught()), `engine-${trial.to}`);
      if (regressed.length) regressed = runLessons(regressed, `engine-${trial.to}-retry`);
      if (regressed.length) regressed = await engineBlame(trial, regressed);
      if (regressed.length) engineRollback(trial, `regressed ${regressed.join(', ')}`);
      else { saveState({ ...readState(), engineTrialActive: null }); log(`llama.cpp ${trial.to} kept: every taught lesson passed on it.`); }
    }
  } catch (e) {
    log(`Engine trial stopped: ${e.message}.`);
    if (trial) { try { engineRollback(trial, 'was tested by a run that stopped', false); } catch (e2) { log(`Engine rollback failed: ${e2.message}`); } }
  }
  saveState({ ...readState(), pid: null, phase: 'idle' });
  if (switched && back) await useVersion(back).catch(() => {});
  process.exit(0);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url) && process.argv.includes('--practice')) {
  await practice(readState());
  process.exit(0);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  recoverEngine();
  const state = readState();
  const why = nothingToDo(state);
  if (why || process.argv.includes('--dry')) { console.log(why ? `Nothing to do: ${why}.` : `Would test ${git('rev-parse', '--short', 'HEAD')} against ${lastGood()}.`); process.exit(0); }
  const head = git('rev-parse', 'HEAD');
  const good = lastGood();
  saveState({ ...state, pid: process.pid, phase: 'testing', commit: head, lastGood: good, startedAt: new Date().toISOString(), returnTo: null });
  log(`Testing ${head.slice(0, 7)} (changes since ${good}).`);
  let outcome = 'failed';
  let trial = null;
  try {
    trial = await engineTrial(state).catch((e) => { log(`Engine check skipped: ${e.message}`); return null; });
    if (!(await useVersion('dev'))) throw new Error('Ruvo did not come back on the dev code');
    if (trial) {
      // A new engine changes how every lesson runs: all of them, once more for any that regressed (flaky ones).
      let regressed = runLessons(Object.keys(loadTaught()), `engine-${trial.to}`);
      if (regressed.length) regressed = runLessons(regressed, `engine-${trial.to}-retry`);
      if (regressed.length) regressed = await engineBlame(trial, regressed);
      if (regressed.length) {
        engineRollback(trial, `regressed ${regressed.join(', ')}`);
        trial = null;
        if (!(await useVersion('dev'))) throw new Error('Ruvo did not come back on the dev code');
      } else { saveState({ ...readState(), engineTrialActive: null }); log(`llama.cpp ${trial.to}: every taught lesson passed on it.`); }
    }
    let stale = guard();
    for (let round = 0; stale && stale.length && round < 2; round++) {
      log(`${round ? 'Retrying' : 'Running'} ${stale.length} lesson${stale.length > 1 ? 's' : ''}: ${stale.slice(0, 12).join(', ')}${stale.length > 12 ? '…' : ''}`);
      node(['scripts/eval/run.mjs', '--set', 'lessons', '--label', `auto-${head.slice(0, 7)}${round ? '-retry' : ''}`, '--only', stale.join(',')], { stdio: ['ignore', fs.openSync(LOG, 'a'), fs.openSync(LOG, 'a')] });
      stale = guard();
    }
    // The code changed under the test (a commit, or files edited on disk): lessons couldn't run on what
    // was being tested, so that's no verdict on it. Back to the last good version; the newest commit is
    // tested when idle again. Blaming the commit kept it from ever being retried (2026-10-24).
    const moved = git('rev-parse', 'HEAD') !== head || git('status', '--porcelain', '--', ...CODE_PATHS);
    if (moved) {
      log(`The code changed during this test, so it says nothing about ${head.slice(0, 7)}. Back to ${good}; the newest commit will be tested when idle.`);
      saveState({ ...readState(), pid: null, phase: 'idle' });
      if (trial) engineRollback(trial, 'was tested with code that changed', false);
      await useVersion(good);
    } else if (stale && stale.length) {
      log(`Not released: ${stale.join(', ')} failed or didn't run. Back to ${good}.`);
      saveState({ ...readState(), pid: null, phase: 'idle', failed: { commit: head, lessons: stale, at: new Date().toISOString() } });
      if (trial) engineRollback(trial, 'was tested with code that was not released', false);
      await useVersion(good);
    } else {
      if (trial) {
        const cl = path.join(DEV, 'CHANGELOG.md');
        const speed = trial.before && trial.after ? ` (${trial.after.model}: writing ${trial.before.gen} -> ${trial.after.gen} tok/s, reading ${trial.before.prompt} -> ${trial.after.prompt})` : '';
        fs.writeFileSync(cl, fs.readFileSync(cl, 'utf8').replace(/## Unreleased\n/, `## Unreleased\n\n- **llama.cpp ${trial.from} -> ${trial.to}**, tested by the autopilot on every taught lesson${speed}.\n`));
      }
      const v = await release();
      outcome = `released v${v}`;
      saveState({ ...readState(), pid: null, phase: 'idle', failed: null, lastRelease: { version: v, at: new Date().toISOString() } });
    }
  } catch (e) {
    log(`Stopped: ${e.message}. Back to ${good}.`);
    saveState({ ...readState(), pid: null, phase: 'idle' });
    if (trial) { try { engineRollback(trial, 'was tested by a run that stopped', false); } catch (e2) { log(`Engine rollback failed: ${e2.message}`); } }
    await useVersion(good).catch(() => {});
  }
  log(`Autopilot done: ${outcome}.`);
  process.exit(0);
}
