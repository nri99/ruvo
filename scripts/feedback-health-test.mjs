// The app's improvement signals (2026-11-20): the feedback queue (feedback.js), where a task's time went (trace.js
// timeBreakdown, traceFor), the memory a task used and forgetting a wrong line (memory.js memoryFacts, forgetFact), and
// the Health page (health.js). Temp folders, fixed clock; the owner's notes and data are never touched.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'feedback-health-'));
process.env.AGENT_STUDIO_FEEDBACK_FILE = path.join(tmp, 'feedback.jsonl');
process.env.AGENT_STUDIO_MEMORY_DIR = path.join(tmp, 'memory');
const fb = await import('../server/feedback.js');
const { timeBreakdown, traceFor, createTracer } = await import('../server/trace.js');
const mem = await import('../server/memory.js');
const { latestVerdict, autopilotSummary, healthStatus } = await import('../server/health.js');
let failed = 0;
const check = (name, ok, info = '') => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : ' ' + info}`); if (!ok) failed++; };
const now = new Date('2026-11-20T18:00:00Z');

// --- feedback queue
fb.addFeedback({ kind: 'place', note: 'searched from Albuquerque, I fly from Springfield', agentId: 'a1', agentName: 'Travel agent', model: 'cloud:google/gemini-4-hydrogen', eventId: 'e9', request: 'Find me travel deals in northern california', answer: 'From ABQ...', trace: '2026-11-20/095056-Travel_agent-a1' }, { now });
fb.addFeedback({ kind: 'place', note: '', agentName: 'Travel agent' }, { now });
fb.addFeedback({ kind: 'slow', agentName: 'Travel agent' }, { now });
fb.addFeedback({ kind: 'nonsense-kind', agentName: 'x' }, { now });
fb.addFeedback({ kind: 'facts', agentName: 'old' }, { now: new Date('2026-10-01T00:00:00Z') });
const sum = fb.feedbackSummary({ now });
check('summary: most reported kind first, last 14 days only', sum[0].kind === 'place' && sum[0].n === 2 && !sum.some((s) => s.kind === 'facts'), JSON.stringify(sum));
check('an unknown kind is kept as "Something else"', sum.some((s) => s.kind === 'other' && s.label === 'Something else'));
const list = fb.listFeedback({ limit: 10 });
check('entries keep the agent, model, request, answer start and trace', list[0].trace === '2026-11-20/095056-Travel_agent-a1' && list[0].model === 'cloud:google/gemini-4-hydrogen' && /northern california/.test(list[0].request));
check('the readable queue (task_trace feedback) shows counts and the note', /Wrong place or dates 2/.test(fb.formatFeedback({ now })) && /searched from Albuquerque/.test(fb.formatFeedback({ now })));

// --- where the time went
const trace = { seconds: 1349, toolCalls: 7, events: [
  { type: 'assistant', secs: 40 }, { type: 'tool', name: 'travel_agent', secs: 186.5 }, { type: 'tool', name: 'travel_agent', secs: 291.2 },
  { type: 'assistant', secs: 120 }, { type: 'tool', name: 'fetch_url', secs: 10.3 }, { type: 'notice', timing: { kind: 'review', seconds: 238, otherSeconds: 49 } },
  { type: 'assistant', secs: 400 }, { type: 'notice', timing: { kind: 'check', seconds: 164 } } ] };
const b = timeBreakdown(trace);
check('time: the tools add up per tool (travel_agent 186.5 + 291.2 = 477.7 s)', b.parts.find((p) => p.label === 'Tool: travel_agent')?.secs === 477.7, JSON.stringify(b.parts));
check('time: model steps 40 + 120 + 400 = 560 s, expert checks 238 + 164 = 402 s', b.model === 560 && b.expert === 402);
check('time: the rest is what\'s left of the total (1349 - 560 - 488 - 402 = -101, so 0, not shown)', !b.parts.some((p) => /Waiting/.test(p.label)), JSON.stringify(b.parts));
check('time: biggest part first', b.parts[0].label === 'The model thinking and writing' && b.parts[1].label === 'Tool: travel_agent');
const b2 = timeBreakdown({ seconds: 100, events: [{ type: 'tool', name: 'web_search', secs: 20 }, { type: 'assistant', secs: 30 }] });
check('time: an unexplained remainder shows as waiting/loading (100 - 30 - 20 = 50 s)', b2.parts.find((p) => /Waiting/.test(p.label))?.secs === 50, JSON.stringify(b2.parts));
// traceFor: the trace of the task an answer belongs to.
const dir = path.join(tmp, 'traces');
let t = Date.parse('2026-11-20T15:00:00Z');
const agent = { id: 'abc123', name: 'Travel agent', model: 'm', role: 'general', events: [] };
const tracer = createTracer({ dir, getAgent: () => agent, now: () => t });
const sum2 = (status) => ({ type: 'agent_summary', agent: { id: 'abc123', name: 'Travel agent', model: 'm', role: 'general', status } });
tracer.observe(sum2('running'));
agent.events.push({ id: 'e1', ts: t + 10, type: 'user', content: 'first task' }, { id: 'e2', ts: t + 5000, type: 'assistant', content: 'first answer', stats: { wallSeconds: 4.2 } });
t += 6000; tracer.observe(sum2('idle'));
t += 60000; tracer.observe(sum2('running'));
agent.events.push({ id: 'e3', ts: t + 10, type: 'user', content: 'second task' }, { id: 'e4', ts: t + 3000, type: 'assistant', content: 'second answer' });
t += 4000; tracer.observe(sum2('idle'));
check('traceFor finds the task an answer belongs to (the second answer -> the second task)', traceFor('abc123', agent.events[3].ts, { dir })?.request === 'second task');
check('...and the first answer -> the first task, with the model step\'s time kept', traceFor('abc123', agent.events[1].ts, { dir })?.events.find((s) => s.type === 'assistant')?.secs === 4.2);

// --- memory used, and forgetting a wrong line
mem.writeNote('About me', '# About me\n\n- The user lives in Springfield, Tennessee (ZIP 37172) and usually flies out of Springfield (BNA) (2026-10-22)\n- The user flies from or near Albuquerque (2026-11-10)\n- The user is 23 (2026-10-01; you said: "I\'m 23")\n');
const prompt = mem.memoryForPrompt('find travel deals');
const facts = mem.memoryFacts(prompt);
check('memoryFacts lists the lines the task\'s instructions carried, without dates or quotes', facts.length === 3 && facts[1].text === 'The user flies from or near Albuquerque' && facts[2].text === 'The user is 23' && facts[0].note === 'About me', JSON.stringify(facts));
const r = mem.forgetFact('The user flies from or near Albuquerque');
const after = mem.readNote('About me');
check('forgetting removes exactly that line', r.removed === 1 && !/Albuquerque/.test(after) && /Springfield \(BNA\)/.test(after) && /is 23/.test(after), after);
check('forgetting something not there removes nothing', mem.forgetFact('The user owns a boat').removed === 0);

// --- Health
const v = latestVerdict('# Intelligence\n\n## Snapshots\n\n### 2026-11-01\n**Verdict: First snapshot (the baseline).**\n\n### 2026-11-15 (v0.30.0)\n**Verdict: Worse on web lookups.**\n');
check('Health: the latest verdict and its heading, worse flagged', v.verdict === 'Worse on web lookups.' && v.heading === '2026-11-15 (v0.30.0)' && v.worse === true, JSON.stringify(v));
const ap = autopilotSummary({ phase: 'idle', lastGood: 'v0.28.0', note: 'paused 2026-10-30 by the user', failed: { lessons: ['l9-young-booked'], at: '2026-10-30' } }, { autopilot: false });
check('Health: a paused autopilot says so, with why, the last good version and failed lessons', ap.state === 'paused' && /Paused: paused 2026-10-30 by the user/.test(ap.text) && /not re-run/.test(ap.text) && ap.lastGood === 'v0.28.0' && ap.failed[0] === 'l9-young-booked');
check('Health: an autopilot that is on says so', /^On:/.test(autopilotSummary({ phase: 'idle' }, {}).text));
const root = path.join(tmp, 'root');
fs.mkdirSync(path.join(root, 'data'), { recursive: true });
fs.writeFileSync(path.join(root, 'data', 'startup-check.json'), JSON.stringify({ at: '2026-11-20T18:00:00Z', ok: false, problems: [{ area: 'models', message: '2 agents use gone-model' }] }));
fs.writeFileSync(path.join(root, 'data', 'autopilot.json'), JSON.stringify({ phase: 'idle', lastGood: 'v0.28.0' }));
fs.writeFileSync(path.join(root, 'data', 'settings.json'), JSON.stringify({ autopilot: false }));
fs.writeFileSync(path.join(root, 'INTELLIGENCE.md'), '### 2026-11-20\n**Verdict: About the same.**\n');
const h = await healthStatus({ root, now });
check('Health page: startup problems, paused autopilot, verdict and feedback counts in one reply', h.startup.problems[0] === '2 agents use gone-model' && h.autopilot.state === 'paused' && h.intelligence.verdict === 'About the same.' && h.feedback[0].kind === 'place', JSON.stringify(h).slice(0, 300));
// One-tap fixes.
const { healthFixes } = await import('../server/health.js');
const fx = healthFixes({ startup: { problems: [{ area: 'models', model: 'Qwen3.8-gone', agents: [{ id: 'x1', name: 'Claude: games' }, { id: 'x2', name: 'Claude: flight' }], message: '2 agents use Qwen3.8-gone' }, { area: 'tools', message: 'Tool x has no run function.' }] }, autopilot: { state: 'paused' }, unpriced: ['cloud:google/gemini-4-hydrogen', 'cloud:google/gemini-4-neon'] });
check('fix: leftover test runs on a missing model -> "Delete these 2 test runs" with their ids', fx.find((f) => f.kind === 'delete_agents')?.label === 'Delete these 2 test runs' && JSON.stringify(fx.find((f) => f.kind === 'delete_agents').ids) === '["x1","x2"]', JSON.stringify(fx));
const own = healthFixes({ startup: { problems: [{ area: 'models', model: 'cloud:openrouter/nvidia/nemotron-3.5-super-vl:free', agents: [{ id: 't1', name: 'Travel agent' }] }] } });
check('fix: the owner\'s own agent on a missing model is switched to Best available, never offered for deletion', own.length === 1 && own[0].kind === 'switch_agents' && /Switch it to Best available/.test(own[0].label), JSON.stringify(own));
check('fix: a paused autopilot -> turn it on; unpriced cloud models -> find prices', fx.some((f) => f.kind === 'autopilot_on') && fx.find((f) => f.kind === 'find_prices')?.models.length === 2);
check('fix: a problem with no safe fix (a tool) offers none; a healthy setup offers none', fx.length === 3 && healthFixes({ startup: { problems: [] }, autopilot: { state: 'idle' }, unpriced: [] }).length === 0);
fs.rmSync(tmp, { recursive: true, force: true });
console.log(failed ? `\n${failed} check(s) failed` : '\nall checks passed');
process.exitCode = failed ? 1 : 0;
