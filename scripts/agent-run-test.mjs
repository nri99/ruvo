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

  // Asked to answer now while a step has several calls: lookups not started stay unstarted, a file read still runs, and
  // the answer comes (2026-12-23: seven travel searches ran on and the task ended with none).
  const late = new Agent(hub, { name: 'Late Lookups', model: 'cloud:test/fake-model', workspace: ws, selfCheck: false });
  let lateTurns = 0;
  const outside = [];
  globalThis.fetch = async (url, init) => {
    const text = String(init?.body || '');
    if (!text.includes('What does the late note say')) { if (!/fake-model/.test(text)) outside.push(String(url)); return sse([{ choices: [{ delta: { content: 'NONE' } }] }]); }
    lateTurns++;
    if (lateTurns === 1) {
      late.finishNow();
      return sse([{ choices: [{ delta: { tool_calls: [{ index: 0, id: 'l1', function: { name: 'read_file', arguments: '{"path":"note.txt"}' } }, { index: 1, id: 'l2', function: { name: 'web_search', arguments: '{"query":"blue heron"}' } }, { index: 2, id: 'l3', function: { name: 'deal_search', arguments: '{"kind":"gas","zip":"80202"}' } }] } }] }]);
    }
    return sse([{ choices: [{ delta: { content: 'The late note says Blue Heron 42.' } }] }]);
  };
  const lateDone = late.waitForIdle();
  late.send('What does the late note say?');
  const lateEnd = await Promise.race([lateDone, new Promise((r) => { setTimeout(() => r('timeout'), 15000); })]);
  const lateTools = late.messages.filter((m) => m.role === 'tool').map((m) => String(m.content));
  check('asked to answer now, lookups not started are skipped, the file is still read, and an answer comes', lateEnd !== 'timeout' && /Blue Heron 42/.test(lateEnd.answer) && lateTools.length === 3 && /Blue Heron 42/.test(lateTools[0]) && lateTools.slice(1).every((t) => /^Not run: the time/.test(t)) && !outside.length, JSON.stringify({ lateEnd, lateTools, outside }));

  // A full answer, then the unfinished-plan note, then only "Done": the items come back (l6-interview, 2026-12-20).
  const listed = '1. Miso\n2. Pepper\n3. Clover', short = 'Done. The 3 names are complete and ready to use.';
  const lost = new Agent(hub, { name: 'Lost Answer', model: 'cloud:test/fake-model', workspace: ws, selfCheck: false });
  const replies = [{ plan: 'in_progress' }, listed, { plan: 'done' }, short, listed];
  let lostTurns = 0, planNote = '';
  globalThis.fetch = async (url, init) => {
    const text = String(init?.body || '');
    if (!text.includes('names for my cat')) return sse([{ choices: [{ delta: { content: 'NONE' } }] }]);
    planNote ||= JSON.parse(text).messages.map((m) => String(m.content)).find((c) => /plan still has unfinished steps/.test(c)) || '';
    const r = replies[Math.min(lostTurns++, replies.length - 1)];
    return sse([{ choices: [{ delta: typeof r === 'string' ? { content: r } : { tool_calls: [{ index: 0, id: `p${lostTurns}`, function: { name: 'update_plan', arguments: JSON.stringify({ steps: [{ step: 'Pick names', status: r.plan }] }) } }] } }] }]);
  };
  const lostDone = lost.waitForIdle();
  lost.send('Give me 3 names for my cat.');
  const lostEnd = await Promise.race([lostDone, new Promise((r) => { setTimeout(() => r('timeout'), 15000); })]);
  check('"Done, they are ready" after the full list is sent back, and the list is the answer', lostEnd !== 'timeout' && /Miso[\s\S]*Clover/.test(lostEnd.answer) && lostTurns === 5 && /complete final answer again/.test(planNote), JSON.stringify({ lostEnd, lostTurns, planNote }));

  // Tools-only model (requires non-empty tools array): wrapRetry strips normal tools, so Agent falls back
  // to a synthetic final_answer tool instead of crashing with HTTP 400.
  const toolsOnlyAgent = new Agent(hub, { name: 'Tools Only Test', model: 'cloud:test/fake-model', workspace: ws, selfCheck: false });
  toolsOnlyAgent.toolsOnlyModel = false;
  let toolOnlyTurns = 0;
  let sawEmptyTools400 = false;
  let sawFinalAnswerTool = false;
  globalThis.fetch = async (url, init) => {
    const body = JSON.parse(init?.body || '{}');
    // Ignore background learn/quickChat calls from earlier test agents in this file.
    if (!JSON.stringify(body.messages || []).includes('Read note.txt.')) {
      return sse([{ choices: [{ delta: { content: 'NONE' } }] }]);
    }
    if (!Array.isArray(body.tools) || !body.tools.length) {
      sawEmptyTools400 = true;
      return new Response('{"error":{"message":"The toolcall model requires a non-empty \'tools\' array; it can only respond with a tool choice"}}', { status: 400 });
    }
    if (body.tools.some((x) => x?.function?.name === 'final_answer')) {
      sawFinalAnswerTool = true;
      return sse([{ choices: [{ delta: { tool_calls: [{ index: 0, id: 'fa1', function: { name: 'final_answer', arguments: JSON.stringify({ answer: 'Node.js v24.12.0 is installed.' }) } }] } }] }]);
    }
    toolOnlyTurns++;
    if (toolOnlyTurns === 1) {
      // Request wrapUp deterministically before step 1 so step 2 runs inside wrapUp (no wall-clock race).
      toolsOnlyAgent.finishNow();
      return sse([{ choices: [{ delta: { tool_calls: [{ index: 0, id: 't1', function: { name: 'read_file', arguments: '{"path":"note.txt"}' } }] } }] }]);
    }
    // Inside wrapUp, announcing a next step triggers wrapRetry (tools stripped -> 400 -> final_answer retry).
    return sse([{ choices: [{ delta: { content: 'Let me check the file next.' } }] }]);
  };
  const r5done = toolsOnlyAgent.waitForIdle();
  toolsOnlyAgent.send('Read note.txt.');
  const r5 = await Promise.race([r5done, new Promise((r) => { setTimeout(() => r('timeout'), 15000); })]);
  check('tools-only model survives wrapRetry with final_answer tool instead of failing 400',
    r5 !== 'timeout' && r5.status === 'idle' && sawEmptyTools400 && sawFinalAnswerTool && /Node\.js v24\.12\.0/.test(r5.answer),
    JSON.stringify({ r5, sawEmptyTools400, sawFinalAnswerTool, toolOnlyTurns, events: toolsOnlyAgent.events.filter((e) => e.type === 'error') }));

  // The receipt under an answer that saved something, through a whole run; one that only read has none.
  let step6 = 0;
  globalThis.fetch = async () => {
    step6++;
    if (step6 === 1) return sse([{ choices: [{ delta: { tool_calls: [{ index: 0, id: 'w1', function: { name: 'write_file', arguments: '{"path":"summary.md","content":"Blue Heron 42"}' } }] } }] }]);
    return sse([{ choices: [{ delta: { content: 'I saved the codeword to summary.md.' } }] }]);
  };
  const writer = new Agent(hub, { name: 'Writer', model: 'cloud:test/fake-model', workspace: ws, selfCheck: false, autoApprove: true, effort: 'medium' });
  const r6done = writer.waitForIdle();
  writer.send('Save the codeword Blue Heron 42 to summary.md.');
  await Promise.race([r6done, new Promise((r) => { setTimeout(r, 15000); })]);
  const slips = writer.events.filter((e) => e.receipt);
  check('a run that saved a file ends with a receipt from the record; one that only read has none', slips.length === 1 && slips[0].receiptOk && /1 file saved and there/.test(slips[0].content) && !agent.events.some((e) => e.receipt), JSON.stringify([slips, writer.events.slice(-4)]).slice(0, 900));

  // A doubted sum about the user's own file: the note rules out the web and names tools the agent really has (2026-12-24).
  fs.writeFileSync(path.join(ws, 'lease.txt'), 'Late fee: $75 after the 5th day, plus $10 for each additional day.\n');
  let step7 = 0, doubtNote = '', offered = [];
  globalThis.fetch = async (url, init) => {
    const body = JSON.parse(init?.body || '{}'), all = (body.messages || []).map((m) => String(m.content));
    if (!all.some((c) => c.includes('late fee on the 7th'))) return sse([{ choices: [{ delta: { content: 'NONE' } }] }]);
    const note = all.find((c) => c.includes('[Ruvo fact check]'));
    if (note) { doubtNote ||= note; offered = (body.tools || []).map((t) => t.function?.name); return sse([{ choices: [{ delta: { content: 'The late fee on the 7th is $75 + $10 = $85.' } }] }]); }
    step7++;
    if (step7 === 1) return sse([{ choices: [{ delta: { tool_calls: [{ index: 0, id: 'r1', function: { name: 'read_file', arguments: '{"path":"lease.txt"}' } }] } }] }]);
    return sse([{ choices: [{ delta: { content: 'Your late fee on the 7th comes to $115 in total.' } }] }]);
  };
  const tenant = new Agent(hub, { name: 'Tenant', model: 'cloud:test/fake-model', workspace: ws, selfCheck: false, effort: 'medium' });
  const r7done = tenant.waitForIdle();
  tenant.send('Read lease.txt. What is my late fee on the 7th?');
  const r7 = await Promise.race([r7done, new Promise((r) => { setTimeout(() => r('timeout'), 15000); })]);
  check('a wrong sum about the user\'s own file goes back with the file\'s line and no web search, and the right one goes through',
    r7 !== 'timeout' && /\$115/.test(doubtNote) && /Late fee: \$75/.test(doubtNote) && /do not search the web/.test(doubtNote) && /\$85/.test(r7.answer) && !/not confirmed|Unconfirmed/i.test(r7.answer),
    JSON.stringify({ doubtNote, r7 }).slice(0, 900));
  check('...and names only tools it offered', ['money', 'dates', 'run_python'].every((t) => !new RegExp(`with ${t}\\b`).test(doubtNote) || offered.includes(t)), offered.join());

  // A file named in the request is in the workspace: the real tool answers with it and doesn't search the PC (2026-12-24: the
  // first version of this was shadowed by another helper of the same name, and only a call through the tool shows that).
  let step8 = 0, found = '';
  globalThis.fetch = async (url, init) => {
    const all = (JSON.parse(init?.body || '{}').messages || []).map((m) => String(m.content));
    if (!all.some((c) => c.includes('codeword-lease'))) return sse([{ choices: [{ delta: { content: 'NONE' } }] }]);
    step8++;
    if (step8 === 1) return sse([{ choices: [{ delta: { tool_calls: [{ index: 0, id: 's1', function: { name: 'search_my_files', arguments: '{"query":"lease.txt","limit":3}' } }] } }] }]);
    found ||= all.find((c) => /is in your workspace/.test(c)) || '';
    return sse([{ choices: [{ delta: { content: 'It is there.' } }] }]);
  };
  const finder = new Agent(hub, { name: 'Finder', model: 'cloud:test/fake-model', workspace: ws, selfCheck: false, effort: 'medium' });
  const r8done = finder.waitForIdle();
  finder.send('codeword-lease: find lease.txt on my computer in my documents.');
  await Promise.race([r8done, new Promise((r) => { setTimeout(r, 15000); })]);
  check('search_my_files answers with the named file in the workspace', found.includes(path.join(ws, 'lease.txt')), JSON.stringify(finder.events.filter((e) => e.type === 'tool')).slice(0, 500));

  // A number the user gave and the calculation left out is asked about once.
  fs.writeFileSync(path.join(ws, 'handbook.txt'), 'You earn 1.25 PTO days a month. Up to 5 unused days carry over; the rest are forfeited.\n');
  let step9 = 0, leftNote = '';
  globalThis.fetch = async (url, init) => {
    const all = (JSON.parse(init?.body || '{}').messages || []).map((m) => String(m.content));
    if (!all.some((c) => c.includes('took 4 days off'))) return sse([{ choices: [{ delta: { content: 'NONE' } }] }]);
    const note = all.find((c) => /your calculation doesn't use it/.test(c));
    if (note) { leftNote ||= note; return sse([{ choices: [{ delta: { content: '9 × 1.25 = 11.25 days earned. 11.25 - 4 = 7.25 unused, so 5 carry over and 7.25 - 5 = 2.25 are forfeited.' } }] }]); }
    step9++;
    if (step9 === 1) return sse([{ choices: [{ delta: { tool_calls: [{ index: 0, id: 'h1', function: { name: 'read_file', arguments: '{"path":"handbook.txt"}' } }] } }] }]);
    if (step9 === 2) return sse([{ choices: [{ delta: { tool_calls: [{ index: 0, id: 'h2', function: { name: 'money', arguments: '{"action":"percent","from":"11.25","to":"5"}' } }] } }] }]);
    return sse([{ choices: [{ delta: { content: '9 × 1.25 = 11.25 days earned, 5 carry over and 11.25 - 5 = 6.25 are forfeited. Days taken off do not reduce it.' } }] }]);
  };
  const worker = new Agent(hub, { name: 'Worker', model: 'cloud:test/fake-model', workspace: ws, selfCheck: false, effort: 'medium' });
  const r9done = worker.waitForIdle();
  worker.send('Read handbook.txt. I worked 9 full months and took 4 days off. How many PTO days carry over and how many are forfeited?');
  const r9 = await Promise.race([r9done, new Promise((r) => { setTimeout(() => r('timeout'), 15000); })]);
  check('days off the calculation left out are asked about, and the corrected answer goes through', r9 !== 'timeout' && /gave 4 \(/.test(leftNote) && /2\.25/.test(r9.answer), JSON.stringify({ leftNote, r9 }).slice(0, 700));
} finally {
  globalThis.fetch = origFetch;
  fs.rmSync(tmp, { recursive: true, force: true });
}

console.log(failed ? `\n${failed} check(s) failed` : '\nall checks passed');
process.exit(failed ? 1 : 0);
