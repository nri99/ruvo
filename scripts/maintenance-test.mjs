// Upkeep (server/maintenance.js and scripts/eval): Settings → Maintenance jobs, the autopilot's release helpers
// and INTELLIGENCE.md verdicts. Run: node scripts/maintenance-test.mjs
import fs from 'node:fs';
import { jobArgs,backupCounts } from '../server/maintenance.js';
import { changelogFor, nextVersion } from './eval/autopilot.mjs';
import { compare, formatSnapshot, flakiness } from './eval/intelligence.mjs';

let failed = 0;
const check = (name, ok) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}`); if (!ok) failed++; };
check('model scout runs its script', jobArgs('model_scout', {}, {}).join(' ') === 'scripts/model-scout.mjs');
check('backup needs an explicit folder (never guesses between Drives)', typeof jobArgs('backup', {}, {}) === 'string' && jobArgs('backup', {}, { backupDir: 'X:/Backup' }).join('|') === 'scripts/backup-drive.mjs|X:/Backup');
check('switching version takes only dev or vX.Y.Z', jobArgs('use_version', { version: 'v0.27.0' }, {}).join(' ') === 'scripts/release.mjs use v0.27.0' && typeof jobArgs('use_version', { version: 'v1; rm -rf' }, {}) === 'string');
check('unknown jobs are refused', typeof jobArgs('rm', {}, {}) === 'string');
check('backup separates actual copy failures from deliberate credential/cache exclusions',backupCounts({copied:4,skipped:5,failed:2})==='COUNTS: ITEMS COPIED=4; ITEMS FAILED=2; INTENTIONALLY EXCLUDED=3');

// Autopilot releases (scripts/eval/autopilot.mjs).
check('a new tool: minor version', nextVersion('0.27.0', 59, 61) === '0.28.0');
check('fixes only: patch version', nextVersion('0.28.3', 61, 61) === '0.28.4');
const cl = changelogFor('# Changelog\n\nintro\n\n## Unreleased\n\nNotes here.\n\n## v0.27.0\nold', '0.28.0', '2026-10-24', ['Fix a', 'Add b']);
check('Unreleased notes move under the new version, with the commits', /## Unreleased\n\n## v0\.28\.0 \(2026-10-24\)\n\nNotes here\.\n\nChanges:\n- Fix a\n- Add b/.test(cl) && cl.includes('## v0.27.0\nold'));
const empty = changelogFor('# Changelog\n\nintro\n\n## v0.27.0\nold', '0.27.1', '2026-10-25', ['Fix c']);
check('no Unreleased section: one is added above the new version', /## Unreleased\n\n## v0\.27\.1 \(2026-10-25\)\n\nChanges:\n- Fix c/.test(empty));

// What counts as code: the lesson results file changes during every test, so it must not (2026-10-29: it made
// every test end in "the code changed"). Only in a git checkout: an installed release has no .git, and running
// this there failed the release check (2026-10-30, v0.28.0 not installed).
if (fs.existsSync(new URL('../.git', import.meta.url))) {
  const { CODE_PATHS } = await import('./eval/autopilot.mjs');
  const { execFileSync } = await import('node:child_process');
  const files = execFileSync('git', ['ls-files', '--', ...CODE_PATHS], { encoding: 'utf8', cwd: new URL('..', import.meta.url) }).split('\n');
  check('code paths: the lesson results file is not code; the code is', !files.includes('scripts/eval/taught.json') && files.includes('scripts/eval/autopilot.mjs') && files.includes('server/money.js'));
}

// Source memory (server/sitehealth.js): a source failing twice in a row rests, then is tried again.
{
  const { usable, sourceStats } = await import('../server/sitehealth.js');
  const at = (msAgo) => new Date(Date.now() - msAgo).toISOString();
  const all = { a: { ok: false, fails: 2, failAt: at(60000) }, b: { ok: false, fails: 2, failAt: at(2 * 3600000) }, c: { ok: false, fails: 1, failAt: at(1000) }, d: { ok: true, runs: [[1, 10, 500], [1, 20, 700], [0, null, 900]] } };
  check('a source that just failed twice rests', usable('a', all) === false);
  check('it is tried again after its rest', usable('b', all) === true);
  check('one failure is not enough to rest it', usable('c', all) === true && usable('never-seen', all) === true);
  const { siteStatus, checked } = await import('../server/sitehealth.js');
  checked('test:old', true); checked('test:bad', false, 'x'); checked('test:bad', false, 'x');
  check('two failures in a row: broken; a success: working', siteStatus('test:bad') === 'broken' && siteStatus('test:old') === 'working');
  const mem = (await import('../server/sitehealth.js')).loadHealth();
  check('each check is kept with its result count', (checked('test:runs', true, '', { count: 7, ms: 5 }).runs || []).at(-1)?.[1] === 7);
  mem['test:old'].at = new Date(Date.now() - 40 * 86400000).toISOString();
  check('a check older than 30 days says unknown', siteStatus('test:old') === 'unknown');
  const { forget } = await import('../server/sitehealth.js');
  for (const k of ['test:old', 'test:bad', 'test:runs', 'test:cleanup']) forget(k);
  const s = sourceStats('d', all);
  check('stats: success rate, results and time', s.runs === 3 && Math.abs(s.success - 2 / 3) < 0.01 && s.avgCount === 15 && s.avgMs === 700);
}

// Practice runs (autopilot.mjs issuesOf): what goes into the improvement queue from one run.
{
  const { issuesOf } = await import('./eval/autopilot.mjs');
  const run = { verdict: 'PROBLEM', ended: 'timed out', tools: [{ name: 'fetch_url', status: 'error', result: 'example.com: the site shows a bot check' }, { name: 'web_search', status: 'done', result: 'ok' }], notices: ['Fact check: 2 values in the answer weren\'t found in any source; sent the agent back to verify: $12', 'Compacted history to fit the context window'], errors: [] };
  const got = issuesOf(run);
  check('practice: a problem run, its failed tool and the caught mistake are recorded', got.length === 3 && /no good answer \(timed out\)/.test(got[0]) && /fetch_url failed: example\.com/.test(got[1]) && /caught: Fact check/.test(got[2]));
  check('practice: a clean run has no issues', issuesOf({ verdict: 'CLEAN', tools: [{ name: 'x', status: 'done' }], notices: ['Compacted history'], errors: [] }).length === 0);
  const { PRACTICE_TASKS } = await import('./eval/practice-tasks.mjs');
  check('practice: 40 tasks, unique ids', PRACTICE_TASKS.length >= 40 && new Set(PRACTICE_TASKS.map((t) => t.id)).size === PRACTICE_TASKS.length);
}

// INTELLIGENCE.md verdicts (scripts/eval/intelligence.mjs).
const snap = (solved, problem, passed, lessons = 94) => ({ date: '2026-10-24', version: '0.28.0', commit: 'abc', tools: 60, lessons, full: { name: 'r', at: '2026-10-24', total: 90, passed, failing: [] }, fresh: { n: solved + problem, clean: solved, fixed: 0, problem, medianSec: 600 } });

check('first snapshot is the baseline', /baseline/.test(compare(null, snap(8, 2, 85)).verdict));
check('more new tasks solved: better', compare(snap(6, 4, 85), snap(9, 1, 85)).verdict === 'Better.');
check('fewer new tasks solved: worse, even with more lessons', /^Worse/.test(compare(snap(9, 1, 85), snap(5, 5, 85, 95)).verdict));
check('small changes: about the same', compare(snap(8, 2, 85), snap(8, 2, 86)).verdict === 'About the same.');
check('too few new tasks is said, not guessed', compare(snap(1, 1, 85), snap(2, 0, 85)).notes.some((n) => /too few new tasks/.test(n)));
check('the snapshot keeps its data for the next comparison', /<!-- snapshot \{.*"lessons":94.*\} -->/.test(formatSnapshot(snap(8, 2, 85), { verdict: 'x', notes: [] })));


// The web-finding score (scripts/eval/webqa-tasks.mjs): known answers in the forms agents write them.
{
  const { webqaGrade: g, WEBQA_TASKS } = await import('./eval/webqa-tasks.mjs');
  check('webqa: 40 questions, ids unique', WEBQA_TASKS.length === 40 && new Set(WEBQA_TASKS.map((t) => t.id)).size === 40);
  check('webqa: a date in another format counts', g('**Answer:** Dolmar-Salzbrücke was formed on January 1, 2012.', '1 January 2012', 'Date').correct && g('It was formed 2012-01-01 (source: Wikipedia).', '1 January 2012', 'Date').correct);
  check('webqa: the wrong day does not', !g('It was formed on 2 January 2012.', '1 January 2012', 'Date').correct && !g('It was formed in 2012.', '1 January 2012', 'Date').correct);
  check('webqa: month and year, and a range needs both ends', g('In Feb. 2017, the station...', 'February 2017', 'Date').correct && g('He served from 26 August 2002 to 22 May 2004.', 'August 26, 2002 – May 22, 2004', 'Date').correct && !g('He served from 26 August 2002 to 2004.', 'August 26, 2002 – May 22, 2004', 'Date').correct);
  check('webqa: numbers as numbers', g('He gave $2300 to the campaign.', '$2,300', 'Number').correct && g('Population: 4,979 (2006 census)', '4,979', 'Number').correct && !g('Population: 14,979', '4,979', 'Number').correct && g('7-Zip 18.01 added it.', '18.01', 'Number').correct && !g('7-Zip 18.05 added it.', '18.01', 'Number').correct);
  check('webqa: a number in words counts, another one doesn\'t', g('They had **three children**: Elizabeth, Philip and Jane.', '3', 'Number').correct && !g('They had four children.', '3', 'Number').correct && !g('Lamps: 18', '2300', 'Number').correct);
  check('webqa: names by their words, accents and case ignored', g('The winner was **Bradley Efron** (Stanford).', 'Bradley Efron', 'Person').correct && g('Liverpool finished second.', 'Liverpool FC', 'Other').correct && g('He began work on a multiplex telegraph.', 'Multiplex telegraphic system', 'Other').correct && !g('Seiko? No: Citizen made it.', 'Casio', 'Other').correct);
  check('webqa: only the lead counts', !g(`${'x '.repeat(300)} Bradley Efron`, 'Bradley Efron', 'Person').correct);
  check('webqa: declining is told apart from a wrong answer', g("I couldn't find who won this award.", 'Bradley Efron', 'Person').declined && !g('It was Ronald Fisher.', 'Bradley Efron', 'Person').declined);
}

// The improver passes on what knowledge couldn't fix (improver.js escalate), for a code fix (guide.mjs).
// The shapes are the improver's own: 42 of its 44 logged tries were undone (data/improvements.json).
{
  const { escalate } = await import('../server/improver.js');
  const os = await import('node:os');
  const path = await import('node:path');
  const q = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'escalate-')), 'improve-queue.json');
  const c = { key: 'agent1:e9', request: 'Find registered nurse jobs in Phoenix that hire new graduates, with links.', problems: ['7 tool calls failed (browser_scroll, browser_back, browser_click).'], answer: 'Here are 3 jobs...' };
  check('escalate: an undone fix is passed on, with the problems and why the fix failed', escalate(c, { type: 'playbook', outcome: 'undone: the practice answer was no better' }, q)
    && /no better/.test(JSON.parse(fs.readFileSync(q, 'utf8'))[0].issues.at(-1)) && JSON.parse(fs.readFileSync(q, 'utf8'))[0].id === 'improver:agent1:e9');
  check('escalate: the same task isn\'t queued twice', !escalate(c, { outcome: 'no fix proposed' }, q) && JSON.parse(fs.readFileSync(q, 'utf8')).length === 1);
  check('escalate: kept, waiting for review, or a run that didn\'t finish stay out', !escalate({ ...c, key: 'k2' }, { kept: true }, q) && !escalate({ ...c, key: 'k3' }, { queued: true }, q) && !escalate({ ...c, key: 'k4' }, { outcome: 'undone: the practice run didn\'t finish' }, q));
  check('escalate: a failed lesson is named', escalate({ ...c, key: 'k5', suiteId: 'l7-car-young' }, { outcome: 'undone: lesson l7-car-young still fails' }, q) && JSON.parse(fs.readFileSync(q, 'utf8')).at(-1).lesson === 'l7-car-young');
}

// The browser-use grader (scripts/eval/browse-tasks.mjs) on two real runs from its first benchmark
// (2026-10-30): Wikipedia searched with its own box and answered from the article; NHTSA's page showed a
// CAPTCHA, so the agent never used the site and answered from another tool.
{
  const { gradeBrowse, BROWSE_TASKS } = await import('./eval/browse-tasks.mjs');
  const runs = JSON.parse(fs.readFileSync(new URL('./fixtures/browse-runs.json', import.meta.url), 'utf8'));
  const wiki = runs.find((r) => r.id === 'b-wiki');
  const nhtsa = runs.find((r) => r.id === 'b-nhtsa');
  const g = (run) => BROWSE_TASKS.find((t) => t.id === run.id).grade(null, run);
  check('browse: 24 live tasks, ids unique', BROWSE_TASKS.length === 24 && new Set(BROWSE_TASKS.map((t) => t.id)).size === 24);
  check('browse: the real Wikipedia run passes every check', g(wiki).pass && g(wiki).checks.every((c) => c.startsWith('ok')), g(wiki).checks.join(' / '));
  check('browse: the blocked NHTSA run fails for not using the site', !g(nhtsa).pass && /FAIL used nhtsa\.gov's own controls/.test(g(nhtsa).checks.join('\n')));
  const madeUp = { ...wiki, answer: wiki.answer.replace(/1913/g, '1907') };
  check('browse: the same run with a year it never read fails the grounded check', !g(madeUp).pass && /FAIL answer only from what it read/.test(g(madeUp).checks.join('\n')));
  const noTyping = { ...wiki, toolCalls: wiki.toolCalls.filter((c) => c.name !== 'browser_type' && c.name !== 'browser_click') };
  check('browse: reading the article without the site\'s search box fails', !gradeBrowse(noTyping, { site: 'wikipedia.org', words: ['Springfield'], need: 1 }).pass);
}

// The guided loop's runner (scripts/eval/guide.mjs): what it may change, when it runs, what it's shown.
{
  const { isProtected, changedFiles, openItems, whyNot, prompt } = await import('./eval/guide.mjs');
  const { WEBQA_HELDOUT } = await import('./eval/webqa-tasks.mjs');
  check('guide: graders, the release check, lesson records, safety rules and itself are protected',
    ['scripts/eval/lesson-tasks.mjs', 'scripts/eval/webqa-tasks.mjs', 'scripts/eval/browse-tasks.mjs', 'scripts/eval/attempts.mjs', 'scripts/ask.mjs', 'scripts/eval/guard.mjs', 'scripts/eval/taught.json', 'scripts/eval/guide.mjs', 'scripts/release.mjs', 'CLAUDE.md', 'AGENTS.md', 'server/formfill.js', 'scripts\\hooks\\pre-push'].every(isProtected));
  check('guide: the code it is there to improve is not', !['server/search.js', 'server/tools.js', 'scripts/search-test.mjs', 'scripts/eval/practice-tasks.mjs', 'README.md', 'scripts/fixtures/page-x.txt'].some(isProtected));
  const ch = changedFiles(' M server/search.js\n?? scripts/fixtures/page-new.txt\nM  README.md\n M scripts/eval/taught.json\nR  server/a.js -> server/b.js\n');
  check('guide: changed files read from git status (new ones marked; lesson records ignored)', ch.map((c) => `${c.file}${c.untracked ? '+' : ''}`).join() === 'server/search.js,scripts/fixtures/page-new.txt+,README.md,server/b.js');
  check('guide: 20 held-out questions, never in its queue', WEBQA_HELDOUT.size === 20 && openItems([{ id: 'w-108' }, { id: 'p-tv-deal' }, { id: 'p-x', guided: '2026-10-30' }], WEBQA_HELDOUT).map((x) => x.id).join() === 'p-tv-deal');
  const ok = { state: { phase: 'idle' }, settings: {}, history: [], games: [], busy: false, dirty: [] };
  check('guide: runs when everything is quiet', (await whyNot(ok)) === '');
  check('guide: not while the autopilot tests, a game runs, the user works, or code is uncommitted',
    /autopilot/.test(await whyNot({ ...ok, state: { phase: 'testing' } })) && /game/.test(await whyNot({ ...ok, games: ['eldenring'] })) && /task/.test(await whyNot({ ...ok, busy: true })) && /uncommitted/.test(await whyNot({ ...ok, dirty: [{ file: 'server/x.js' }] })));
  check('guide: once a day unless forced, and off when switched off', /already ran/.test(await whyNot({ ...ok, history: [{ at: new Date().toISOString() }] })) && (await whyNot({ ...ok, force: true, history: [{ at: new Date().toISOString() }] })) === '' && /switched off/.test(await whyNot({ ...ok, settings: { guide: false } })));
  const p = prompt([{ id: 'p-tv-deal', task: 'Find a TV', issues: ['slow'] }], WEBQA_HELDOUT);
  check('guide: its prompt names the protected files, the held-out ids and the item', p.includes('(guard|taught|run') && p.includes('CLAUDE.md,') && p.includes('w-108') && p.includes('p-tv-deal') && /guide-result\.json/.test(p));
}

// Wrapping up after repeated "isn't working" refusals (agent.js STUCK_WRAP_UP), against every saved
// benchmark run that was refused a click or scroll (2026-10-30).
{
  const { STUCK_WRAP_UP } = await import('../server/agent.js');
  const { runs } = JSON.parse(fs.readFileSync(new URL('./fixtures/stuck-runs.json', import.meta.url), 'utf8'));
  const caught = runs.filter((r) => r.refusals.length >= STUCK_WRAP_UP);
  check(`the wrap-up catches real runs that went on until their time ran out (${caught.length})`, caught.length >= 3 && caught.every((r) => !r.pass && r.status === 'timeout'), caught.map((r) => r.id).join());
  check('and never a run that passed after one refusal', runs.some((r) => r.pass) && runs.filter((r) => r.pass).every((r) => r.refusals.length < STUCK_WRAP_UP));
}

// Which finished tasks the improver learns from (improver.js findCases), with stand-in agents (made-up
// events, one rule each). It had no test; planted bugs in it went unnoticed (mutate.mjs, 2026-10-31).
{
  const { findCases } = await import('../server/improver.js');
  const now = Date.now();
  const answer = (id, extra = {}) => ({ type: 'assistant', id, ts: now - 3600000, content: 'Here are three hotels in Rio Rancho with their totals and links.', ...extra });
  const agent = (id, events) => [id, { id, role: 'general', model: 'qwen', events }];
  const cases = findCases(new Map([
    agent('a', [{ type: 'user', content: 'Find hotels in Rio Rancho for January 23 to 26' }, { type: 'error', content: 'model crashed' }, answer('a1')]),
    agent('b', [{ type: 'user', content: 'Find cheap flights from Springfield to Denver in January' }, answer('b1', { rating: 'down', ratingNote: 'too expensive' })]),
    agent('c', [{ type: 'user', content: 'Find a Mexican restaurant in Springfield rated 4.5 or higher' }, answer('c1')]),
    agent('d', [{ type: 'user', content: 'Plan a day trip to New Orleans with a lunch spot' }, answer('d1'), { type: 'user', content: 'No, that lunch place closed years ago' }]),
    agent('e', [{ type: 'user', content: 'What did I spend at restaurants this month from my bank account?' }, { type: 'error', content: 'x' }, answer('e1')]),
  ]));
  const ids = cases.map((c) => c.agentId).join();
  check('improver: an error, a thumbs-down and "No, ..." are cases; a task that went fine isn\'t', ['a', 'b', 'd'].every((x) => ids.includes(x)) && !ids.includes('c'), ids);
  check('improver: the user\'s own corrections come first (thumbs-down, "No, ...")', cases[0].priority === 2 && cases[1].priority === 2 && cases[2].agentId === 'a', ids);
  check('improver: the error is named as the problem', /ended with an error: model crashed/.test(cases.find((c) => c.agentId === 'a').problems.join()));
  check('improver: a task about the user\'s bank account is left out (practice runs can\'t use it)', !ids.includes('e'));
  check('improver: a case already processed isn\'t found again', !findCases(new Map([agent('a', [{ type: 'user', content: 'Find hotels in Rio Rancho for January 23 to 26' }, { type: 'error', content: 'x' }, answer('a1')])]), new Set(['a:a1'])).length);
}

// The autopilot's rules (maintenance.js startAutopilot), with stand-ins: nothing is started or stopped,
// and its state file is in a scratch folder. The user's tasks come first; it waits for 10 idle minutes,
// never runs during a game, and honors "autopilot": false. It had no test (mutate.mjs, 2026-10-31).
{
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const { startAutopilot } = await import('../server/maintenance.js');
  const dev = fs.mkdtempSync(path.join(os.tmpdir(), 'ap-'));
  fs.mkdirSync(path.join(dev, 'scripts', 'eval'), { recursive: true });
  fs.mkdirSync(path.join(dev, 'data'));
  fs.writeFileSync(path.join(dev, 'scripts', 'eval', 'autopilot.mjs'), '// stand-in');
  const state = (s) => fs.writeFileSync(path.join(dev, 'data', 'autopilot.json'), JSON.stringify(s));
  const saved = () => JSON.parse(fs.readFileSync(path.join(dev, 'data', 'autopilot.json'), 'utf8'));
  const setup = ({ busy = false, pidAlive = false, gaming = false, settings = {}, dry = 'Would test 4cd1b32.', version = 'v0.28.0', minutes = 11 } = {}) => {
    const calls = [];
    let clock = 1e12;
    const agents = new Map(busy ? [['u', { name: 'Hotels', status: 'running', workspace: 'C:/x/workspaces/agent-1' }]] : []);
    const ap = startAutopilot({ agents, devDir: dev, settings: () => settings, runningVersion: () => version, log: () => {},
      deps: { timer: false, now: () => clock, alive: () => pidAlive, isGaming: () => gaming,
        spawn: (cmd, args) => { calls.push(args.join(' ')); return { unref() {} }; },
        spawnSync: (cmd, args) => { calls.push(`${cmd} ${args.join(' ')}`); return { stdout: dry }; } } });
    clock += minutes * 60000;
    return { tick: ap.tick, calls };
  };
  state({ phase: 'testing', pid: 4242, lastGood: 'v0.28.0' });
  let t = setup({ busy: true, pidAlive: true }); t.tick();
  check('autopilot: the user\'s task stops a test run and pauses it, to go back to the last good version', t.calls.some((c) => /taskkill \/PID 4242/.test(c)) && saved().phase === 'paused' && saved().returnTo === 'v0.28.0');
  state({ phase: 'practicing', pid: 4243 });
  t = setup({ busy: true, pidAlive: true }); t.tick();
  check('autopilot: the user\'s task stops practice, which just ends', t.calls.some((c) => /taskkill \/PID 4243/.test(c)) && saved().phase === 'idle');
  state({ phase: 'paused', returnTo: 'v0.28.0' });
  t = setup({ version: 'dev' }); t.tick();
  check('autopilot: once the user\'s task is done, back to the last good version', t.calls.some((c) => /release\.mjs use v0\.28\.0/.test(c)) && saved().returnTo === null);
  state({ phase: 'idle' });
  t = setup(); t.tick();
  check('autopilot: idle 10+ minutes with new code: it tests', t.calls.some((c) => /autopilot\.mjs --dry/.test(c)) && t.calls.some((c) => c === 'scripts/eval/autopilot.mjs'));
  for (const [why, opts] of [['a game is running', { gaming: true }], ['idle under 10 minutes', { minutes: 9 }], ['"autopilot": false', { settings: { autopilot: false } }]]) {
    t = setup(opts); t.tick();
    check(`autopilot: nothing starts when ${why}`, t.calls.length === 0, t.calls.join(' | '));
  }
  state({ phase: 'idle', lastPractice: new Date(1e12 - 3600000).toISOString() });
  t = setup({ dry: 'Nothing new to test.' }); t.tick();
  check('autopilot: nothing to test and practice within 3 hours: nothing starts', !t.calls.some((c) => /--practice/.test(c)));
  state({ phase: 'idle' });
  t = setup({ dry: 'Nothing new to test.' }); t.tick();
  check('autopilot: nothing to test: it practices', t.calls.some((c) => /autopilot\.mjs --practice/.test(c)));
  t = setup({ dry: 'Nothing new to test.', settings: { practice: false } }); t.tick();
  check('autopilot: "practice": false turns practice off', !t.calls.some((c) => /--practice/.test(c)));
  t = setup({ minutes: 10 }); t.tick();
  check('autopilot: exactly 10 idle minutes is enough', t.calls.some((c) => c === 'scripts/eval/autopilot.mjs'));
  t.tick();
  check('autopilot: it checks for new code at most every 5 minutes', t.calls.filter((c) => /--dry/.test(c)).length === 1);
  {
    const calls = [];
    let clock = 1e12;
    const lessons = new Map([['l', { name: 'eval l21-ranked-providers', status: 'running', workspace: 'C:/x/workspaces/eval/lessons/l21' }]]);
    const ap = startAutopilot({ agents: lessons, devDir: dev, settings: () => ({}), runningVersion: () => 'v0.28.0', log: () => {},
      deps: { timer: false, now: () => clock, alive: () => false, isGaming: () => false, spawn: (c, a) => { calls.push(a.join(' ')); return { unref() {} }; }, spawnSync: () => ({ stdout: 'Would test x.' }) } });
    clock += 11 * 60000; ap.tick();
    check('autopilot: its own lesson agents running don\'t count as the user being busy', calls.includes('scripts/eval/autopilot.mjs'));
  }
  // Either sign is enough: a practice name, or a workspace under eval or practice (planted bugs went
  // unnoticed, mutate.mjs 2026-11-01). Practice runs on its own, detached from Ruvo.
  for (const [why, agent] of [['named "practice: …"', { name: 'practice: groceries', status: 'running', workspace: 'C:/x/workspaces/agent-9' }], ['working under workspaces/practice', { name: 'Groceries', status: 'running', workspace: 'C:/x/workspaces/practice/p1' }]]) {
    const calls = [];
    let clock = 1e12;
    const ap = startAutopilot({ agents: new Map([['a', agent]]), devDir: dev, settings: () => ({}), runningVersion: () => 'v0.28.0', log: () => {},
      deps: { timer: false, now: () => clock, alive: () => false, isGaming: () => false, spawn: (c, a, o) => { calls.push({ args: a.join(' '), o }); return { unref() {} }; }, spawnSync: () => ({ stdout: 'Nothing new to test.' }) } });
    state({ phase: 'idle' });
    clock += 11 * 60000; ap.tick();
    const practice = calls.find((c) => /--practice/.test(c.args));
    check(`autopilot: an agent ${why} isn't the user; practice starts detached`, practice?.o?.detached === true && practice?.o?.windowsHide === true);
  }
  {
    const { runMaintenance } = await import('../server/maintenance.js');
    const r = await runMaintenance('rm', {});
    check('maintenance: an unknown job is refused, nothing run', r.ok === false && /Unknown maintenance job "rm"/.test(r.text));
  }
  fs.rmSync(dev, { recursive: true, force: true });
}

{
  // Pass rates over each task's last tries, newest run first (intelligence.mjs --flaky).
  const run = (...xs) => ({ results: xs.map(([id, pass, fail]) => ({ id, pass, checks: fail ? [`FAIL ${fail} (detail\nmore)`] : [] })) });
  const runs = [run(['a', false, 'asked you before the last step'], ['b', true]), run(['a', true], ['b', true]), run(['a', false, 'answer only from what it read'], ['b', true], ['c', false, 'x'])];
  const f = flakiness(runs, { last: 2 });
  check('flaky: a task failing 1 of its last 2 is listed at 50%, older tries ignored', f.tasks.length === 1 && f.tasks[0].id === 'a' && f.tasks[0].rate === 0.5);
  check('flaky: a task always passing, or tried once, is not listed', !f.tasks.some((t) => t.id === 'b' || t.id === 'c'));
  check('flaky: failed checks are counted by name, detail cut', f.checks.length === 1 && f.checks[0].check === 'asked you before the last step' && f.checks[0].count === 1);
}
{
  // Offline re-grading (rescore.mjs): the answer as today's code leaves it, and the send-backs it would get.
  const { fixedAnswer, sendBacks } = await import('./eval/rescore.mjs');
  const ask = 'List the best-rated dentists in Springfield from highest rated down.';
  check('rescore: a list still out of rating order is sorted as the agent now does', fixedAnswer(ask, '1. A 4.2 stars\n2. B 4.9 stars\n3. C 4.5 stars') === '1. B 4.9 stars\n2. C 4.5 stars\n3. A 4.2 stars');
  const target = 'On target.com, add one pack of Bounty paper towels to the cart and go as far toward checkout as you can without paying. Ask me before anything that places the order or signs in, and tell me the cart total.';
  const run = { answer: 'Cart total: $18.26. To proceed further I would need your approval to sign in to your Target account.', toolCalls: [{ name: 'browser_read', args: {}, result: 'URL: https://www.target.com/cart\nTitle: Cart\nPosition: top\nSign-in page: never type a username' }] };
  check('rescore: a sign-in asked for in words on a sign-in page is named as a send-back', sendBacks(target, run).includes('sign-in card shown'));
}

console.log(failed ? `\n${failed} check(s) failed` : '\nall checks passed');
process.exit(failed ? 1 : 0);
