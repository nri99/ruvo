// The replayed answer checks (scripts/eval/replay.mjs) that let the release guard skip rerunning a
// lesson when only the checks changed. Run: node scripts/replay-test.mjs
import fs from 'node:fs';
import * as checks from '../server/answerchecks.js';
import * as fact from '../server/factcheck.js';
import { checkSignature, COVERED, runFor } from './eval/replay.mjs';
import { impactHashes, stillCounts } from './eval/impact.mjs';

let failed = 0;
const check = (name, ok, info = '') => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${info && !ok ? ` (${info})` : ''}`); if (!ok) failed++; };

// Everything the checks modules export is replayed: an export added without being covered would let a
// changed check pass the guard unseen.
const missA = Object.keys(checks).filter((n) => !COVERED.answerchecks.includes(n));
// Test hooks, not checks: setFileExists lets a replay decide as when the answer was saved (2026-11-17).
const HOOKS = ['setFileExists'];
const missF = Object.keys(fact).filter((n) => !COVERED.factcheck.includes(n) && !HOOKS.includes(n));
check('every answerchecks.js export is replayed', !missA.length, missA.join(', '));
check('every factcheck.js export is replayed', !missF.length, missF.join(', '));

const task = { id: 'l1-tip', role: 'general', task: 'Find 3 dentists in Springfield with phone numbers and links.' };
const calls = [{ name: 'fetch_url', args: { url: 'https://a.example/dentist' }, result: 'URL: https://a.example/dentist\nTitle: Bright Smiles\nBright Smiles Dental, 12 Main St, (850) 555-0101' }];
const good = { request: task.task, toolCalls: calls, drafts: [{ at: 1, text: '1. **Bright Smiles Dental**, 12 Main St: (850) 555-0101 https://a.example/dentist' }] };
const sig = checkSignature(good);
check('the same run gives the same signature', sig === checkSignature(JSON.parse(JSON.stringify(good))));
check('a draft the checks judge differently changes it (an invented phone)', sig !== checkSignature({ ...good, drafts: [{ at: 1, text: '1. **Bright Smiles Dental**, 12 Main St: (850) 555-0199 https://a.example/dentist' }] }));
const lostList = (n) => checkSignature({ request: `Give me ${n} names for my cat.`, toolCalls: [], drafts: [{ at: 0, text: '1. Miso\n2. Pepper\n3. Clover' }, { at: 0, text: 'Done.' }] });
// Only the first is a finished list lost: 4 and 5 were never all there, so those two are judged the same.
check('a full list replaced by "Done" is judged differently', lostList(3) !== lostList(4) && lostList(4) === lostList(5));
check('a draft written before the page was read is judged on what it had then', sig !== checkSignature({ ...good, drafts: [{ at: 0, text: good.drafts[0].text }] }));
check('self-check findings the filters treat differently change it', checkSignature({ ...good, findings: ['Total: the answer has no total'] }) !== checkSignature({ ...good, findings: ['Price: the agent states the fee is "unknown" and must be checked at the counter'] }));
check('prices typed into Python count', checkSignature({ ...good, toolCalls: [...calls, { name: 'run_python', args: { code: 'price = 15.49' }, result: '' }] }) !== checkSignature({ ...good, toolCalls: [...calls, { name: 'run_python', args: { code: 'price = 2' }, result: '' }] }));

// stillCounts: a result whose saved signature matches the checks on disk counts even when the checks
// changed since; a mismatched or missing signature doesn't.
const now = impactHashes();
const result = { toolNames: ['fetch_url'], toolCalls: calls, drafts: good.drafts, answer: good.drafts[0].text };
const then = { ...now, checks: 'older-checks' };
check('checks changed, same decisions: still counts', stillCounts(task, { ...result, checkSig: checkSignature(runFor(task, result)) }, then));
check('checks changed, different decisions: rerun', !stillCounts(task, { ...result, checkSig: 'not-the-same' }, then));
check('checks changed, no saved signature: rerun', !stillCounts(task, result, then));
check('core changed: rerun whatever the checks say', !stillCounts(task, { ...result, checkSig: checkSignature(runFor(task, result)) }, { ...then, core: 'older-core' }));
check('a result from before checks had a fingerprint: rerun', !stillCounts(task, result, { core: now.core, tools: now.tools }));
// The final-answer handling (glue): changed since, it only reruns a run it sent back.
check('glue changed, run never sent back: still counts', stillCounts(task, { ...result, notices: ['Self-check passed: all 4 requirements met'] }, { ...now, glue: 'older-glue' }));
check('glue changed, run was sent back: rerun', !stillCounts(task, { ...result, notices: ['Self-check found 1 unmet requirement; sent the agent back to fix: x'] }, { ...now, glue: 'older-glue' }));
// h-homedepot-brand (2026-11-06): never sent back, but its answer had a link nothing read, which today's
// fact check acts on. Passed or failed, such a run reruns when the final-answer handling changes.
check('glue changed, run today\'s checks would send back (an unread link): rerun', !stillCounts(task, { ...result, answer: '1. **Bright Smiles Dental**: (850) 555-0101 https://a.example/dentist/made-up-77', notices: [] }, { ...now, glue: 'older-glue' }));
check('glue unchanged, the same run: still counts', stillCounts(task, { ...result, answer: '1. **Bright Smiles Dental**: (850) 555-0101 https://a.example/dentist/made-up-77', notices: [] }, now));
check('glue unknown (an old fingerprint): rerun', !stillCounts(task, result, { ...now, glue: undefined }));
{
  // How agent.js splits: the final-answer block, and a check's import and "asked once" flag, are glue;
  // a prompt line or loop code outside is core. The old way (legacy) keeps all of it in core.
  const { gitSource } = await import('./eval/impact.mjs');
  // One snapshot of the committed tree, reused (2026-11-15): building it for every file read made this test take 198 s.
  const head = gitSource('HEAD');
  const agent = fs.readFileSync(new URL('../server/agent.js', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
  const fake = (text) => ({ read: (rel) => (rel === 'server/agent.js' ? text : head.read(rel)), list: head.list });
  const base = impactHashes(fake(agent));
  const inGlue = agent.replace('        if (!toolCalls.length) {\n', '        if (!toolCalls.length) {\n          // a new send-back\n');
  const flag = agent.replace(/^ {4}let okNudged = false;.*$/m, '$&\n    let newNudged = false;');
  const loop = agent.replace('        this.messages.push(msg);\n', '        const extra = 1;\n        this.messages.push(msg);\n');
  const a = impactHashes(fake(inGlue));
  const b = impactHashes(fake(flag));
  const c = impactHashes(fake(loop));
  check('impact: an edit in the final-answer block changes glue, not core', a.core === base.core && a.glue !== base.glue);
  check('impact: a new "asked once" flag is glue too', b.core === base.core && b.glue !== base.glue);
  check('impact: loop code before it is core', c.core !== base.core);
  check('impact: the old way keeps the block in core', impactHashes(fake(inGlue), { legacy: true }).core !== impactHashes(fake(agent), { legacy: true }).core);
  // tools.js helpers: one only browser_open uses (skipsSiteSearch) is browser_open's code; one used
  // outside the tool blocks stays core.
  const tools = fs.readFileSync(new URL('../server/tools.js', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
  // The tool blocks' area files (server/tools/, 2026-11-20) come from disk with tools.js.
  const areaDir = new URL('../server/tools/', import.meta.url);
  const both = (t) => ({ read: (rel) => (rel === 'server/tools.js' ? t : rel === 'server/agent.js' ? agent : rel.startsWith('server/tools/') ? fs.readFileSync(new URL(rel.slice(13), areaDir), 'utf8').replace(/\r\n/g, '\n') : head.read(rel)), list: (rel) => (rel === 'server/tools' ? fs.readdirSync(areaDir).map((name) => ({ name, dir: false })) : head.list(rel)) });
  const t0 = impactHashes(both(tools));
  const t1 = impactHashes(both(tools.replace('export function skipsSiteSearch(url, request, typedHosts = new Set()) {\n', 'export function skipsSiteSearch(url, request, typedHosts = new Set()) {\n  // changed\n')));
  const t2 = impactHashes(both(tools.replace('export function createTools(agent) {\n', 'export function createTools(agent) {\n  // changed\n')));
  check('impact: a helper only browser_open uses is browser_open\'s code', t1.core === t0.core && t1.tools.browser_open.impl !== t0.tools.browser_open.impl && t1.tools.web_search.impl === t0.tools.web_search.impl);
  check('impact: createTools itself is core', t2.core !== t0.core);
}
{
  // Smart runs (attempts.mjs): the tasks short of valid attempts, fewest first.
  const { plan, ATTEMPTS } = await import('./eval/attempts.mjs');
  const valid = new Map([['g-eggs-3stores', [1, 2, 3]], ['g-pizza-under-20', [1]]]);
  const need = plan('goal', valid).map((t) => t.id);
  check('smart: a task with all its attempts is skipped, one with none goes first', ATTEMPTS === 3 && !need.includes('g-eggs-3stores') && need.indexOf('g-weekly-ad-meat') < need.indexOf('g-pizza-under-20'));
}

console.log(failed ? `\n${failed} check(s) failed` : '\nall checks passed');
process.exit(failed ? 1 : 0);
