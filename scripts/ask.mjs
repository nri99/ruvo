// Hand a task to a Ruvo agent and get back only what's needed: a verdict, the answer and
// anything that went wrong. Every run is saved in full (data/ask-runs/) and --report sums them up
// with the lesson results, so the whole picture of how well Ruvo is doing stays one command away.
//
//   node scripts/ask.mjs "What's the weather in Springfield tomorrow?"
//   node scripts/ask.mjs "..." --workspace C:/path --timeout 15 --keep --allow-approvals
//   node scripts/ask.mjs --show <run file>     the full run: every tool call, result and notice
//   node scripts/ask.mjs --report [--days 7]   health: verdicts, flags, speed, lessons
//   node scripts/ask.mjs --review <run file> right|partial|wrong "why"   an answer checked by someone
//
// Safe approvals are the default for real tasks: read-only/local work, private port checks,
// and form filling up to Submit. Unknown/committing actions stay denied. --deny-approvals
// disables approvals; --allow-approvals is a compatibility alias for the safe mode.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';
import { approvalDecision, approvalMode } from './ask-approvals.mjs';
import {stopAndCollect} from './ask-stop.mjs';
import { finalLeadMinutes } from './ask-timing.mjs';
import { stripToolStatusComments } from '../server/toolstatus.js';
import { configuredPort } from '../server/startupcheck.js';
import { preferredLocalModel } from '../server/modelpick.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const RUNS = path.join(ROOT, 'data', 'ask-runs');
const args = process.argv.slice(2);
const opt = (name, dflt) => { const i = args.indexOf(`--${name}`); return i < 0 ? dflt : (args[i + 1] && !args[i + 1].startsWith('--') ? args[i + 1] : true); };
const flagged = (name) => args.includes(`--${name}`);

// Notices that mean the agent's answer was caught and sent back (it may have fixed it).
const SENT_BACK = /asked the agent|asked it again|asked the model|sent (it )?back|asked to (add|check|continue|fix)/i;
const kindOf = (n) => (/fact|not in (any|a) source|unsupported|unverified/i.test(n) ? 'fact-check'
  : /link/i.test(n) ? 'links' : /total|budget/i.test(n) ? 'budget' : /lower price|cheap/i.test(n) ? 'cheaper price'
    : /hotel/i.test(n) ? 'invented hotels' : /next step/i.test(n) ? 'stopped early' : /plan has/i.test(n) ? 'unfinished plan'
      : /self-check|review/i.test(n) ? 'self-check' : /empty/i.test(n) ? 'empty reply' : 'other');

if (flagged('report')) report();
else if (opt('show')) show(String(opt('show')));
else if (opt('review')) await review(String(opt('review')), args[args.indexOf('--review') + 2], args.slice(args.indexOf('--review') + 3).join(' '));
// --teach: every run already reviewed as right becomes a verified example (see teach()).
else if (flagged('teach')) { const all = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'ask-review.json'), 'utf8')); for (const [name, r] of Object.entries(all)) if (r.verdict === 'right' && fs.existsSync(path.join(RUNS, name))) { process.stdout.write(name + ': '); await teach(name, 'right'); } }
// --improve: one self-improvement round now (improver.js), printing its progress until it finishes.
else if (flagged('improve')) await improveNow();
else await ask(args.filter((a, i) => !a.startsWith('--') && !(i > 0 && args[i - 1].startsWith('--') && !['keep', 'allow-approvals', 'allow-tests', 'deny-approvals', 'practice', 'quiet', 'vision', 'no-vision'].includes(args[i - 1].slice(2)))).join(' '));

// A run's answer checked by someone: right, partial or wrong, with why. A verdict only says the run
// finished cleanly (a real task's car answer was CLEAN and wrong, 2026-11-07); the Summit's real-task line
// counts partial and wrong answers as problems (intelligence.mjs). Kept in data/ask-review.json.
function review(file, verdict, note) {
  const name = path.basename(file);
  if (!fs.existsSync(path.join(RUNS, name))) { console.error(`No run ${name} in ${RUNS}.`); process.exit(2); }
  if (!/^(right|partial|wrong)$/.test(verdict || '')) { console.error('Usage: node scripts/ask.mjs --review <run file> right|partial|wrong "why"'); process.exit(2); }
  const store = path.join(ROOT, 'data', 'ask-review.json');
  let all = {};
  try { all = JSON.parse(fs.readFileSync(store, 'utf8')); } catch { /* first review */ }
  all[name] = { verdict, note: String(note || '').slice(0, 500), at: new Date().toISOString() };
  fs.writeFileSync(store, JSON.stringify(all, null, 1));
  console.log(`${name}: ${verdict}${note ? ` (${note})` : ''}`);
  return teach(name, verdict);
}

// A run checked as right becomes a worked example in past tasks (pasttasks.js), so the user's agents see
// how such a request was done correctly: the tools in order and the answer. Ask runs don't record
// themselves (tests must not grade answers they saw), so a reviewed one was never shown again, and the
// same Steam request was rediscovered from scratch in five runs (2026-11-12). A later partial or wrong
// verdict removes it.
async function teach(name, verdict) {
  const { recordTask, forgetEvent } = await import('../server/pasttasks.js');
  await forgetEvent('ask-review', name);
  if (verdict !== 'right') return;
  const run = JSON.parse(fs.readFileSync(path.join(RUNS, name), 'utf8'));
  const tools = (run.tools || []).filter((t) => t.status === 'done' && !/^(error|failed|not run|not read)\b/i.test(String(t.result || '').trim())).map((t) => ({ name: t.name, args: t.args }));
  // Checked as right: an automatic "Not confirmed by a source" note on it (a computed total, the Steam
  // answer's $36.60) is dropped rather than keeping the example out.
  const answer = String(run.answer || '').replace(/\n*\*\*Not confirmed by a source:\*\*[^\n]*/gi, '').trim();
  const id = await recordTask({ task: run.task, answer, tools, seconds: run.seconds || 0, agent: 'ask-review', event: name, rating: 'verified' });
  console.log(id ? `Saved as a verified example for similar requests (${tools.length} tool steps).` : 'Not saved as an example (no successful tool steps or no answer).');
}

async function improveNow() {
  const settings = { port: configuredPort() };
  const BASE = `http://127.0.0.1:${settings.port}`;
  const password = fs.readFileSync(path.join(ROOT, 'data', 'initial-password.txt'), 'utf8').split('\n')[1].trim(); // never printed
  const login = await fetch(`${BASE}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ password }) }).catch(() => null);
  if (!login?.ok) { console.error(`Ruvo isn't answering on ${BASE}.`); process.exit(2); }
  const ws = new WebSocket(BASE.replace('http', 'ws'), { origin: `http://localhost:${settings.port}`, headers: { cookie: login.headers.get('set-cookie').split(';')[0] } });
  await new Promise((resolve) => {
    ws.onopen = () => ws.send(JSON.stringify({ type: 'improve_now' }));
    ws.onmessage = (m) => {
      const e = JSON.parse(m.data);
      if (e.type === 'improver') console.log(`${new Date().toLocaleTimeString()} ${e.text}`);
      if (e.type === 'toast' && e.level === 'error') { console.log(`error: ${e.message}`); ws.close(); resolve(); }
      if (e.type === 'improvements' && e.done !== undefined) { console.log(`done: ${e.done} case(s) worked on`); ws.close(); resolve(); }
    };
  });
}

async function ask(task) {
  if (!task.trim()) { console.error('Usage: node scripts/ask.mjs "task" [--workspace dir] [--timeout min] [--keep] [--allow-approvals]'); process.exit(2); }
  const settings = { port: configuredPort() };
  const BASE = `http://127.0.0.1:${settings.port}`;
  // The login password is read here and never printed.
  const password = fs.readFileSync(path.join(ROOT, 'data', 'initial-password.txt'), 'utf8').split('\n')[1].trim();
  const login = await fetch(`${BASE}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ password }) }).catch(() => null);
  if (!login?.ok) { console.error(`Ruvo isn't answering on ${BASE} (start it, or wait for a restart).`); process.exit(2); }
  const cookie = login.headers.get('set-cookie').split(';')[0];
  const ws = new WebSocket(BASE.replace('http', 'ws'), { origin: `http://localhost:${settings.port}`, headers: { cookie } });
  // --practice: the autopilot's practice runs (named "practice: ..."), which give way to the user's own tasks.
  const name = `${flagged('practice') ? 'practice' : 'Claude'}: ${task.replace(/\s+/g, ' ').slice(0, 40)}`;
  const workspace = String(opt('workspace', path.join(ROOT, 'workspaces', 'claude')));
  fs.mkdirSync(workspace, { recursive: true });
  const started = Date.now();
  const mode = approvalMode(args);
  const run = { task, name, workspace, approvalMode: mode, started: new Date(started).toISOString(), model: '', tools: [], notices: [], denied: [], errors: [], answer: '' };
  // Where the time went (server/timesplit.js): own model, expert reviewer, tools, loading/other.
  const { TimeSplit } = await import('../server/timesplit.js');
  const split = new TimeSplit();
  let id; let ran = false; let done = false;

  const finish = async (why) => {
    if (done) return; done = true;
    if(why==='timed out'&&id) {
      const final=await stopAndCollect(ws,id);
      if(final.checked)run.answer=final.answer;
      else {
        run.notices.push('The stopped final answer could not be checked before saving.');
        run.answer+='\n\n**Final check unavailable:** This partial answer was saved without final grounding; its values remain unverified.';
      }
    }
    run.seconds = Math.round((Date.now() - started) / 1000);
    run.timing = split.result(run.seconds);
    run.ended = why;
    const toolErrors = run.tools.filter((t) => t.status === 'error');
    const sentBack = run.notices.filter((n) => SENT_BACK.test(n));
    run.verdict = why !== 'finished' || !run.answer.trim() || run.errors.length ? 'PROBLEM' : sentBack.length ? 'SELF-CORRECTED' : 'CLEAN';
    fs.mkdirSync(RUNS, { recursive: true });
    const file = path.join(RUNS, `${run.started.replace(/[:.]/g, '-')}.json`);
    fs.writeFileSync(file, JSON.stringify(run, null, 1));
    // Only the newest 50 runs are kept (--report sums those), so the folder doesn't grow forever.
    for (const old of fs.readdirSync(RUNS).filter((f) => f.endsWith('.json')).sort().slice(0, -50)) fs.rmSync(path.join(RUNS, old), { force: true });
    const tm = run.timing;
    const lines = [`${run.verdict} · ${run.seconds}s · ${run.tools.length} tool calls${toolErrors.length ? ` (${toolErrors.length} failed)` : ''}${why !== 'finished' ? ` · ${why}` : ''}`,
      `  time: own model ${tm.model}s (${tm.steps} steps), expert ${tm.expert}s (${tm.expertPasses} passes), tools ${tm.tools}s, loading/other ${tm.other}s`];
    if (run.notices.length) lines.push(...run.notices.map((n) => `  notice: ${n}`));
    if (toolErrors.length) lines.push(...toolErrors.slice(0, 5).map((t) => `  tool error: ${t.name} → ${t.result.slice(0, 160).replace(/\s+/g, ' ')}`));
    if (run.denied.length) lines.push(...run.denied.map((d) => `  approval denied: ${d}`));
    if (run.errors.length) lines.push(...run.errors.map((e) => `  error: ${e}`));
    lines.push('', stripToolStatusComments(run.answer) || '(no answer)', '', `Full run: ${path.relative(ROOT, file)}`);
    console.log(lines.join('\n'));
    if (id && !flagged('keep')) ws.send(JSON.stringify({ type: 'delete_agent', id }));
    setTimeout(() => process.exit(run.verdict === 'PROBLEM' ? 1 : 0), 300);
  };
  const minutes = Number(opt('timeout', 25));
  setTimeout(() => finish('timed out'), minutes * 60 * 1000);
  // Before that, the agent writes its final report with no more tools (finish): an email scan ran out
  // the clock with no answer (2026-10-23), and a note asking for one was ignored by an agent busy with a
  // date picker (2026-10-24). Three minutes, or a fifth of a longer limit: a 40-minute run of a model that
  // reads ~60 tok/s ended with no answer three minutes after being asked (2026-11-12).
  const lead = finalLeadMinutes(minutes);
  setTimeout(() => {
    if (done || !id) return;
    run.notices.push(`Asked for the final answer ${lead} minutes before the timeout.`);
    ws.send(JSON.stringify({ type: 'finish', id }));
  }, Math.max(1, minutes - lead) * 60 * 1000);

  let refreshedModels = false;
  const startAgent = (models) => {
    // The model the lessons are graded on, unless another is asked for; on a PC without it, the local model the
    // New agent form would pick (a fresh install has some other model).
    run.model = String(opt('model', '')) || preferredLocalModel(models || [], 'Qwen3.5-9B-IQ4_XS') || 'Qwen3.5-9B-IQ4_XS';
    ws.send(JSON.stringify({ type: 'create_agent', role: String(opt('role', 'general')), name, model: run.model, workspace, think: 'auto', autoApprove: false, testRun: true, task, ...(flagged('vision') ? { vision: true } : flagged('no-vision') ? { vision: false } : {}), ...(opt('effort', '') ? { effort: String(opt('effort', '')) } : {}) }));
  };
  ws.on('error', (e) => { run.errors.push(e.message); finish('connection lost'); });
  ws.on('message', (raw) => {
    const m = JSON.parse(raw);
    if (m.type === 'init' && !id) {
      const requested = String(opt('model', ''));
      if (requested && !/^(cloud|auto):/i.test(requested) && !(m.models || []).some((x) => x.name === requested) && !refreshedModels) {
        refreshedModels = true;
        ws.send(JSON.stringify({ type: 'models' }));
        return;
      }
      startAgent(m.models || []);
    }
    if (m.type === 'models' && refreshedModels && !id) startAgent(m.models || []);
    if (m.type === 'agent_created' && !id) id = m.id;
    if (m.type === 'toast' && m.level === 'error' && !id) { run.errors.push(String(m.message)); finish('not started'); }
    if (!id || (m.agentId !== id && m.agent?.id !== id)) return;
    const e = m.event;
    split.onMessage(m);
    if (e?.type === 'tool' && e.status === 'awaiting_approval') {
      const policy = approvalDecision(e, { workspace, mode, allowTests: args.includes('--allow-tests') });
      if (policy.decision === 'approve') ws.send(JSON.stringify({ type: 'approve', id, eventId: e.id, decision: 'approve' }));
      else { run.denied.push(`${e.name} ${JSON.stringify(e.args || {}).slice(0, 120)}: ${policy.reason}`); ws.send(JSON.stringify({ type: 'approve', id, eventId: e.id, decision: 'deny', note: policy.reason + ' Nothing was sent, booked, paid or submitted. Continue with supported read-only/local steps.' })); }
    }
    if (m.type === 'event_update' && e?.type === 'tool' && ['done', 'error'].includes(e.status)) run.tools.push({ name: e.name, args: e.args, status: e.status, result: String(e.result ?? '').slice(0, 10000) });
    if (m.type === 'event_add' && e?.type === 'notice' && e.content) run.notices.push(String(e.content));
    if (m.type === 'event_add' && e?.type === 'error' && e.content) run.errors.push(String(e.content));
    if ((m.type === 'event_update' || m.type === 'event_add') && e?.type === 'assistant' && !e.streaming && e.content?.trim()) run.answer = e.content;
    if (m.type === 'agent_summary' && m.agent.status === 'running') ran = true;
    if (m.type === 'agent_summary' && ran && m.agent.status === 'idle') setTimeout(() => finish('finished'), 3000);
    if (m.type === 'agent_summary' && ran && m.agent.status === 'error') finish('agent error');
  });
}

function show(file) {
  const f = fs.existsSync(file) ? file : path.join(RUNS, path.basename(file));
  const run = JSON.parse(fs.readFileSync(f, 'utf8'));
  console.log(`${run.verdict} · ${run.seconds}s · ${run.started}\nTask: ${run.task}\n`);
  for (const t of run.tools) console.log(`## ${t.name} ${t.status === 'error' ? '(FAILED) ' : ''}${JSON.stringify(t.args || {}).slice(0, 200)}\n${t.result.slice(0, 1500)}\n`);
  for (const n of run.notices) console.log(`notice: ${n}`);
  console.log(`\nAnswer:\n${stripToolStatusComments(run.answer)}`);
}

function report() {
  const days = Number(opt('days', 7));
  const since = Date.now() - days * 864e5;
  const runs = (fs.existsSync(RUNS) ? fs.readdirSync(RUNS) : []).filter((f) => f.endsWith('.json'))
    .map((f) => { try { return { f, ...JSON.parse(fs.readFileSync(path.join(RUNS, f), 'utf8')) }; } catch { return null; } })
    .filter((r) => r && Date.parse(r.started) >= since);
  const out = [`Ruvo health, last ${days} days`, ''];
  // Tasks handed over with ask.
  if (runs.length) {
    const by = (v) => runs.filter((r) => r.verdict === v).length;
    const secs = runs.map((r) => r.seconds).sort((a, b) => a - b);
    out.push(`Tasks handed over: ${runs.length} · clean ${by('CLEAN')} · self-corrected ${by('SELF-CORRECTED')} · problems ${by('PROBLEM')}`);
    out.push(`Time: median ${secs[secs.length >> 1]}s, slowest ${secs[secs.length - 1]}s`);
    const kinds = {};
    for (const r of runs) for (const n of r.notices || []) kinds[kindOf(n)] = (kinds[kindOf(n)] || 0) + 1;
    if (Object.keys(kinds).length) out.push(`What got caught: ${Object.entries(kinds).sort((a, b) => b[1] - a[1]).map(([k, n]) => `${k} ${n}`).join(', ')}`);
    // Guardrail refusals (a page another tool already read, the research limit, a repeat read) are working as
    // designed; counting them as failures hid real ones (2026-11-16: 40 of 75 "failures" were guardrails).
    const GUARD = /^(Not read:|Research limit reached|Already read|Refused:|You already read)/;
    const toolErr = {}, guarded = {};
    for (const r of runs) for (const t of r.tools || []) if (t.status === 'error') { const m = GUARD.test(String(t.result || '')) ? guarded : toolErr; m[t.name] = (m[t.name] || 0) + 1; }
    const list = (m) => Object.entries(m).sort((a, b) => b[1] - a[1]).map(([k, n]) => `${k} ${n}`).join(', ');
    if (Object.keys(toolErr).length) out.push(`Failing tools: ${list(toolErr)}`);
    if (Object.keys(guarded).length) out.push(`Guardrail stops (working as designed): ${list(guarded)}`);
    const bad = runs.filter((r) => r.verdict !== 'CLEAN');
    if (bad.length) out.push('', 'Runs to look at:', ...bad.slice(-10).map((r) => `  ${r.verdict.padEnd(14)} ${String(r.seconds).padStart(4)}s  ${r.task.slice(0, 70)}  (${r.f})`));
  } else out.push('No tasks handed over in this period.');
  // Graded lessons: what's taught, what regressed, and the latest run.
  try {
    const taught = JSON.parse(fs.readFileSync(path.join(ROOT, 'scripts', 'eval', 'taught.json'), 'utf8'));
    const L = Object.entries(taught.lessons || taught);
    const regressed = L.filter(([, v]) => v.regressions > 0);
    out.push('', `Lessons: ${L.length} taught · ${L.reduce((s, [, v]) => s + (v.passes || 0), 0)} graded passes · ${regressed.length} have regressed before${regressed.length ? ` (${regressed.map(([k, v]) => `${k} ×${v.regressions}`).join(', ')})` : ''}`);
    const evalDir = path.join(ROOT, 'data', 'eval');
    const files = fs.readdirSync(evalDir).filter((f) => f.endsWith('.json')).map((f) => ({ f, t: fs.statSync(path.join(evalDir, f)).mtimeMs })).sort((a, b) => b.t - a.t);
    const recent = files.filter((x) => x.t >= since);
    const results = recent.flatMap((x) => { try { return JSON.parse(fs.readFileSync(path.join(evalDir, x.f), 'utf8')).results || []; } catch { return []; } });
    if (results.length) {
      const fails = results.filter((r) => !r.pass);
      out.push(`Lesson runs in this period: ${results.length} · passed ${results.length - fails.length} (${Math.round(100 * (results.length - fails.length) / results.length)}%)`);
      const failCount = {};
      for (const r of fails) failCount[r.id] = (failCount[r.id] || 0) + 1;
      if (fails.length) out.push(`Failed most: ${Object.entries(failCount).sort((a, b) => b[1] - a[1]).slice(0, 8).map(([k, n]) => `${k} ×${n}`).join(', ')}`);
    }
    if (files[0]) {
      const last = JSON.parse(fs.readFileSync(path.join(evalDir, files[0].f), 'utf8')).results || [];
      out.push(`Latest lesson run (${files[0].f}): ${last.filter((r) => r.pass).length}/${last.length} passed${last.some((r) => !r.pass) ? ` · failing: ${last.filter((r) => !r.pass).map((r) => r.id).join(', ')}` : ''}`);
    }
  } catch (e) { out.push('', `(lesson results unreadable: ${e.message})`); }
  console.log(out.join('\n'));
}
