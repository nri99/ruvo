// End-to-end Agent loop test (server/agent.js + tools.js + cloud.js + trace.js): runs a real
// task with a scripted fake model (no GPU, no network), performing one tool call then a final
// answer, and verifies the answer, tool execution, and written trace in temp dirs only.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-run-'));
const ws = path.join(tmp, 'ws');
fs.mkdirSync(ws, { recursive: true });
for (const [k, f] of [
  ['SETTINGS_FILE', 'settings.json'],
  ['CLOUD_CONSENT_FILE', 'consent.json'],
  ['CLOUD_KEYS_FILE', 'keys.dat'],
  ['CHATGPT_AUTH_FILE', 'auth.dat'],
  ['TRACE_DIR', 'traces'],
  ['BILLING_FILE', 'billing.json'],
  ['LOG_FILE', 'events.jsonl'],
]) {
  process.env[`AGENT_STUDIO_${k}`] = path.join(tmp, f);
}
process.env.AGENT_STUDIO_DATA = tmp;
process.env.AGENT_STUDIO_UNIT = '1';
process.env.AGENT_RUN_TEST_KEY = 'test-key-0123456789abcdef';
fs.writeFileSync(process.env.AGENT_STUDIO_SETTINGS_FILE, JSON.stringify({ engine: 'ollama', cloud: { enabled: true } }));
fs.writeFileSync(path.join(ws, 'note.txt'), 'Codeword: Blue Heron 42\n');

const cloud = await import('../server/cloud.js');
const { Agent } = await import('../server/agent.js');
const { createTracer, listTraces, readTrace } = await import('../server/trace.js');

cloud.setProvider('test', { name: 'Test', baseUrl: 'https://fake.invalid/v1', keyEnv: 'AGENT_RUN_TEST_KEY', models: ['fake-model'] });
cloud.setConsent('test', true);

let failed = 0;
const check = (name, ok, info = '') => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : ' ' + info}`); if (!ok) failed++; };

const sse = (chunks) => new Response(
  chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join('') + 'data: [DONE]\n\n',
  { status: 200, headers: { 'content-type': 'text/event-stream' } },
);

const origFetch = globalThis.fetch;
let turns = 0;
let sawToolResult = false;
globalThis.fetch = async (url, init) => {
  turns++;
  const body = JSON.parse(init?.body || '{}');
  if (turns === 1) {
    return sse([
      { choices: [{ delta: { tool_calls: [{ index: 0, id: 'call_1', function: { name: 'read_file', arguments: '{"path":"note.txt"}' } }] } }] },
      { choices: [], usage: { prompt_tokens: 500, completion_tokens: 40 } },
    ]);
  }
  if (turns === 2) {
    sawToolResult = JSON.stringify(body.messages || []).includes('Blue Heron 42');
    return sse([
      { choices: [{ delta: { content: 'The note says: Blue Heron 42.' } }] },
      { choices: [], usage: { prompt_tokens: 650, completion_tokens: 25 } },
    ]);
  }
  return sse([{ choices: [{ delta: { content: 'The note says: Blue Heron 42.' } }] }]);
};

try {
  let agent = null;
  const tracer = createTracer({ dir: process.env.AGENT_STUDIO_TRACE_DIR, getAgent: () => agent });
  const hub = { broadcast(msg) { tracer.observe(msg); }, save() {}, push() {}, agents: new Map() };
  agent = new Agent(hub, { name: 'E2E Test', model: 'cloud:test/fake-model', workspace: ws, selfCheck: false, effort: 'medium' });

  const done = agent.waitForIdle();
  agent.send('Read note.txt and tell me the codeword.');
  const result = await done;

  check('agent run finishes idle with expected answer', result.status === 'idle' && /Blue Heron 42/.test(result.answer), JSON.stringify(result));
  check('scripted model ran tool turn then final answer turn', turns === 2 && sawToolResult, `turns=${turns}, sawToolResult=${sawToolResult}`);
  check('read_file tool executed and succeeded', agent.events.some((e) => e.type === 'tool' && e.name === 'read_file' && e.status === 'done'));

  const traces = listTraces({ dir: process.env.AGENT_STUDIO_TRACE_DIR });
  check('a trace file was written for the task', traces.length === 1, `count=${traces.length}`);
  const tr = traces[0] ? readTrace(traces[0].id, { dir: process.env.AGENT_STUDIO_TRACE_DIR }) : null;
  check('trace records request, tool call, and final answer', !!tr && tr.toolCalls === 1 && /codeword/i.test(tr.request) && /Blue Heron 42/.test(tr.answer), JSON.stringify(tr));

  const modelSteps = (tr?.events || []).filter((e) => e.type === 'assistant' && e.tokens);
  const inTotal = modelSteps.reduce((n, s) => n + (s.tokens?.in || 0), 0);
  const outTotal = modelSteps.reduce((n, s) => n + (s.tokens?.out || 0), 0);
  check('trace records every model step including silent tool-calling steps', modelSteps.length === 2, `steps=${modelSteps.length}`);
  check('trace sums tokens, time, and effort across all model steps',
    inTotal === 1150 && outTotal === 65 && modelSteps.every((s) => typeof s.secs === 'number' && s.tokens?.effort === 'medium'),
    JSON.stringify({ inTotal, outTotal, modelSteps }));
  const toolStep = (tr?.events || []).find((e) => e.type === 'tool' && e.name === 'read_file');
  check('trace records tool call with status and elapsed time', !!toolStep && toolStep.status === 'done' && typeof toolStep.secs === 'number', JSON.stringify(toolStep));

  // Stop pressed while the expert plans the approach (before the first step): run() rejected, nothing waited on it,
  // and the unhandled rejection ended the whole server (2026-12-02).
  const unhandled = [];
  const onUnhandled = (e) => unhandled.push(e);
  process.on('unhandledRejection', onUnhandled);
  const planned = new Agent(hub, { name: 'Stop While Planning', model: 'cloud:test/fake-model', workspace: ws, selfCheck: false });
  planned.expertPlan = async (signal) => {
    planned.stop();
    if (signal.aborted) throw Object.assign(new Error('Stopped'), { name: 'AbortError' });
  };
  const stopped = planned.waitForIdle();
  planned.send('Plan my week of meals within a $90 budget and compare two stores.');
  const r2 = await Promise.race([stopped, new Promise((r) => { setTimeout(() => r('timeout'), 15000); })]);
  await new Promise((r) => { setImmediate(r); });
  process.off('unhandledRejection', onUnhandled);
  check('Stop during the expert plan: no unhandled rejection (it ended the server)', unhandled.length === 0, String(unhandled[0]?.stack || ''));
  check('...the agent ends idle with "Stopped." and wakes anyone waiting on it', r2 !== 'timeout' && r2.status === 'idle' && planned.events.some((e) => e.type === 'notice' && e.content === 'Stopped.'), JSON.stringify(r2));
  check('...and can take the next task (not stuck as running)', planned.abort === null && planned.status === 'idle');
  // A failure there (not a stop) shows as the task's error, also without an unhandled rejection.
  process.on('unhandledRejection', onUnhandled);
  const failing = new Agent(hub, { name: 'Plan Fails', model: 'cloud:test/fake-model', workspace: ws, selfCheck: false });
  failing.loadTaskContext = async () => { throw new Error('task context broke'); };
  const failed2 = failing.waitForIdle();
  failing.send('Read note.txt.');
  const r3 = await Promise.race([failed2, new Promise((r) => { setTimeout(() => r('timeout'), 15000); })]);
  await new Promise((r) => { setImmediate(r); });
  process.off('unhandledRejection', onUnhandled);
  check('a failure before the first step is the task\'s error, not a crash', unhandled.length === 0 && r3?.status === 'error' && /task context broke/.test(r3?.error || '') && failing.events.some((e) => e.type === 'error' && /task context broke/.test(e.content)), JSON.stringify(r3));

  // Output for code that never ran (2026-12-06, v0.29.0 test): the agent wrote primes.py, ran nothing, and answered
  // with "the expected output" and "All tests passed!". It is now sent back once to say plainly it wasn't run.
  let t = 0, sawNudge = false;
  globalThis.fetch = async (url, init) => {
    t++;
    const body = JSON.parse(init?.body || '{}');
    if (t === 1) return sse([{ choices: [{ delta: { tool_calls: [{ index: 0, id: 'w1', function: { name: 'write_file', arguments: JSON.stringify({ path: 'primes.py', content: 'print([2, 3, 5])\n' }) } }] } }] }]);
    if (t === 2) return sse([{ choices: [{ delta: { content: 'primes.py is written. Expected output when run:\n\n```\n[2, 3, 5]\n```\n\nAll tests passed!' } }] }]);
    sawNudge = JSON.stringify(body.messages || []).includes('nothing was run successfully');
    return sse([{ choices: [{ delta: { content: 'primes.py is written but I did not run it. Run python primes.py to check it.' } }] }]);
  };
  const coder = new Agent(hub, { name: 'Unran Output', model: 'cloud:test/fake-model', workspace: ws, selfCheck: false });
  const r4done = coder.waitForIdle();
  coder.send('Write primes.py that prints the first three primes.');
  const r4 = await Promise.race([r4done, new Promise((r) => { setTimeout(() => r('timeout'), 10000); })]);
  check('output shown for code that never ran: sent back once to say so', sawNudge && coder.events.some((e) => e.type === 'notice' && /nothing ran/.test(e.content)), `turns=${t} ${JSON.stringify(coder.events.filter((e) => e.type === 'notice').map((e) => e.content))}`);
  check('...and the final answer is the honest one', r4 !== 'timeout' && /did not run it/.test(r4.answer) && !/All tests passed/.test(r4.answer), JSON.stringify(r4));

  // Tools-only model (requires non-empty tools array): wrapRetry strips normal tools, so Agent falls back
  // to a synthetic final_answer tool instead of crashing with HTTP 400.
  let toolOnlyTurns = 0;
  let sawFinalAnswerTool = false;
  globalThis.fetch = async (url, init) => {
    const body = JSON.parse(init?.body || '{}');
    if (!Array.isArray(body.tools) || !body.tools.length) {
      return new Response('{"error":{"message":"The toolcall model requires a non-empty \'tools\' array; it can only respond with a tool choice"}}', { status: 400 });
    }
    toolOnlyTurns++;
    if (body.tools.some((x) => x?.function?.name === 'final_answer')) {
      sawFinalAnswerTool = true;
      return sse([{ choices: [{ delta: { tool_calls: [{ index: 0, id: 'fa1', function: { name: 'final_answer', arguments: JSON.stringify({ answer: 'Node.js v24.12.0 is installed.' }) } }] } }] }]);
    }
    if (toolOnlyTurns === 1) {
      return sse([{ choices: [{ delta: { tool_calls: [{ index: 0, id: 't1', function: { name: 'read_file', arguments: '{"path":"note.txt"}' } }] } }] }]);
    }
    // Simulate a reply announcing a next step right when wrapUp triggers wrapRetry (tools removed)
    return sse([{ choices: [{ delta: { content: 'Let me check the file next.' } }] }]);
  };
  const toolsOnlyAgent = new Agent(hub, { name: 'Tools Only Test', model: 'cloud:test/fake-model', workspace: ws, selfCheck: false });
  toolsOnlyAgent.toolsOnlyModel = false;
  // Trigger wrapRetry path by starting with a short workBudget or simulating an empty wrapUp; instead test wrapUp by setting deadline expired after 1st tool
  const origNow = Date.now;
  let fakeNow = origNow();
  // Use a separate clean test: after step 1 (read_file), advance clock past workBudget so step 2 is wrapUp -> announces -> wrapRetry!
  toolsOnlyAgent.workBudget = 1;
  let stepCount = 0;
  const prevFetch2 = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    stepCount++;
    if (stepCount === 2) toolsOnlyAgent.workBudget = 0.0001; // ensure wrapUp triggers on step 2
    return prevFetch2(url, init);
  };
  const r5done = toolsOnlyAgent.waitForIdle();
  toolsOnlyAgent.send('Read note.txt.');
  const r5 = await Promise.race([r5done, new Promise((r) => { setTimeout(() => r('timeout'), 10000); })]);
  void fakeNow;
  check('tools-only model survives wrapRetry with final_answer tool instead of failing 400',
    r5 !== 'timeout' && r5.status === 'idle' && sawFinalAnswerTool && /Node\.js v24\.12\.0/.test(r5.answer),
    JSON.stringify({ r5, sawFinalAnswerTool, toolOnlyTurns, events: toolsOnlyAgent.events.filter((e) => e.type === 'error') }));
} finally {
  globalThis.fetch = origFetch;
  fs.rmSync(tmp, { recursive: true, force: true });
}

console.log(failed ? `\n${failed} check(s) failed` : '\nall checks passed');
process.exit(failed ? 1 : 0);
