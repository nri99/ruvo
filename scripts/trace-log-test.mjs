// Task traces (trace.js) and Ruvo's event log (log.js), 2026-11-20: one readable file per task, and every
// error the user is shown logged with secrets masked. Temp folders, fixed clock.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createTracer, listTraces, readTrace, formatTrace } from '../server/trace.js';
import { createLog, redact, failed as failedTo } from '../server/log.js';
let failed = 0;
const check = (name, ok, info = '') => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : ' ' + info}`); if (!ok) failed++; };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'trace-log-'));

// --- log.js: secrets never written
const secrets = [
  ['a pasted sign-in address', 'refused http://127.0.0.1:1455/auth/callback?code=ac_8f7d6s5a4&state=Zx9y8w7v6u&client_id=oaiapp_1', ['ac_8f7d6s5a4', 'Zx9y8w7v6u']],
  ['a bearer token', 'HTTP 401 with Authorization: Bearer abcDEF123456789xyz', ['abcDEF123456789xyz']],
  ['a JWT', 'id token eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiJzMSJ9.c2lnbmF0dXJl rejected', ['eyJhbGciOiJSUzI1NiJ9']],
  ['an API key', 'key sk-proj-ABCDEFGHIJKLMNOPQRSTUV failed', ['sk-proj-ABCDEFGHIJKLMNOPQRSTUV']],
  ['a password field', 'login failed password=hunter2hunter2', ['hunter2hunter2']],
];
for (const [what, text, hidden] of secrets) { const r = redact(text); check(`redact: ${what} is masked`, hidden.every((h) => !r.includes(h)), r); }
check('redact keeps ordinary words and numbers', redact('Flights PNS to MCO $436 for 2 travelers, 12 steps') === 'Flights PNS to MCO $436 for 2 travelers, 12 steps');
let clock = new Date('2026-11-20T13:00:00Z');
const file = path.join(tmp, 'logs', 'events.jsonl');
const log = createLog({ file, maxBytes: 600, now: () => clock, echo: false });
log.error('page:chatgpt_finish', 'refused ?code=SECRETCODE123&state=abc');
const written = fs.readFileSync(file, 'utf8');
check('an error is written as a JSON line', /"level":"error"/.test(written) && /chatgpt_finish/.test(written));
check('...without the secret', !written.includes('SECRETCODE123'), written);
for (let i = 0; i < 12; i++) { clock = new Date(clock.getTime() + 1000); log.warn('task', `warning number ${i}`); }
check('the log rotates past its size (older half kept in .1)', fs.existsSync(file.replace('.jsonl', '.1.jsonl')) && fs.statSync(file).size < 1200);
check('recent() reads across the rotation, newest last, filtered by level', log.recent({ limit: 3, level: 'warn' }).map((l) => l.message).join('|') === 'warning number 9|warning number 10|warning number 11');

const file2 = path.join(tmp, 'logs2', 'events.jsonl');
const said = [];
const realError = console.error;
console.error = (m) => said.push(String(m));
const log2 = createLog({ file: file2, now: () => clock });
log2.error('handler:chatgpt_finish', 'boom', { stack: 'at finish (callback?code=EXTRASECRET99)', trace: '2026-11-20/x' });
log2.info('startup', 'listening');
console.error = realError;
const l2 = JSON.parse(fs.readFileSync(file2, 'utf8').split('\n')[0]);
check('extra fields are kept and masked too', l2.trace === '2026-11-20/x' && /code=\[hidden\]/.test(l2.stack) && !JSON.stringify(l2).includes('EXTRASECRET99'), JSON.stringify(l2));
check('errors are also printed to the server log, info lines are not', said.length === 1 && /\[handler:chatgpt_finish\] boom/.test(said[0]), JSON.stringify(said));

const warned = [];
const fake = { warn: (a, m) => warned.push(`${a}: ${m}`) };
const back = await Promise.reject(new Error('playbooks folder unreadable\nstack line')).catch(failedTo('agent:playbooks', ['fallback'], fake));
check('failed() keeps going with the fallback and logs the first line of why', back[0] === 'fallback' && warned[0] === 'agent:playbooks: playbooks folder unreadable', JSON.stringify(warned));

// --- trace.js: one file per task
let t = Date.parse('2026-11-20T13:51:00Z');
const dir = path.join(tmp, 'traces');
const agent = { id: 'a1', name: 'Researcher', model: 'cloud:chatgpt/gpt-6.2-sol', role: 'general', events: [] };
const logged = [];
const tracer = createTracer({ dir, getAgent: (id) => (id === 'a1' ? agent : null), now: () => t, log: { warn: (a, m) => logged.push(m), error: (a, m) => logged.push(m) } });
const sum = (status) => ({ type: 'agent_summary', agent: { id: 'a1', name: agent.name, model: agent.model, role: agent.role, status } });
agent.events.push({ id: 'e1', ts: t - 60000, type: 'assistant', content: 'an earlier task' });
tracer.observe(sum('running'));
const add = (e) => { agent.events.push(e); return e; };
add({ id: 'e2', ts: t + 100, type: 'user', content: 'Find the best travel deals from springfield' });
const tool = add({ id: 'e3', ts: t + 2000, type: 'tool', name: 'deal_search', args: { kind: 'flight', from: 'PNS', to: 'MCO', travelers: 2 }, status: 'pending' });
t += 14500; tool.status = 'done'; tool.result = 'Flights PNS to MCO ... $218 round trip — for 2 travelers: $436 total';
tracer.observe({ type: 'event_update', agentId: 'a1', event: tool });
const bad = add({ id: 'e4', ts: t, type: 'tool', name: 'browser_open', args: { url: 'https://example.test' }, status: 'pending' });
t += 3000; bad.status = 'error'; bad.result = 'net::ERR_NAME_NOT_RESOLVED';
tracer.observe({ type: 'event_update', agentId: 'a1', event: bad });
add({ id: 'e5', ts: t, type: 'notice', content: 'Expert review: 1 finding', details: 'The Orlando hotel is in Kissimmee.' });
add({ id: 'e6', ts: t + 500, type: 'assistant', content: 'Orlando was the best weekend deal: $524 for two.' });
check('a trace stays open while waiting for approval', tracer.observe(sum('waiting')) === null && tracer.openCount() === 1);
t += 1000;
const out = tracer.observe(sum('idle'));
check('the task ending writes one trace file under its day', out && fs.existsSync(out) && path.basename(path.dirname(out)) === '2026-11-20', out);
const rows = listTraces({ dir });
check('list shows it with agent, model, calls and failures', rows.length === 1 && rows[0].name === 'Researcher' && rows[0].toolCalls === 2 && rows[0].failed === 1 && rows[0].seconds === 19, JSON.stringify(rows));
const tr = readTrace(rows[0].id, { dir });
check('the trace has only this task (not the earlier answer)', tr.request.startsWith('Find the best travel') && !tr.events.some((e) => e.content === 'an earlier task'));
check('each tool step has its inputs, result size and duration', tr.events.find((e) => e.name === 'deal_search').secs === 12.5 && /"travelers":2/.test(tr.events.find((e) => e.name === 'deal_search').args) && tr.events.find((e) => e.name === 'deal_search').resultChars > 40);
const text = formatTrace(tr, { full: true });
check('the readable trace names the slowest step, the failure, the review and the answer', /Slowest steps: deal_search 12\.5s/.test(text) && /browser_open error/.test(text) && /Kissimmee/.test(text) && /\$524 for two/.test(text), text);
check('readTrace refuses paths outside the trace folder', readTrace('../../data/auth', { dir }) === null && readTrace('2026-11-20/../../x', { dir }) === null);
check('a filtered list by another agent name is empty', listTraces({ dir, agent: 'Coder' }).length === 0);
// A failed run is also logged as a warning.
tracer.observe(sum('running'));
add({ id: 'e7', ts: t + 10, type: 'user', content: 'second task' });
add({ id: 'e7b', ts: t + 20, type: 'error', content: 'Provider returned 429: daily quota reached' });
t += 5000;
tracer.observe(sum('error'));
check('a task ending in error is logged with its trace id', logged.some((m) => /ended with an error after 5s/.test(m)), JSON.stringify(logged));
// The reason goes in the log line (2026-12-07): it used to say only "ended with an error after 188s".
check('...and with the reason it failed', logged.some((m) => /ended with an error after 5s: Provider returned 429: daily quota reached/.test(m)), JSON.stringify(logged));
// Old traces are pruned after 30 days.
fs.mkdirSync(path.join(dir, '2026-10-01'), { recursive: true });
fs.writeFileSync(path.join(dir, '2026-10-01', 'old.json'), '{}');
tracer.observe(sum('running'));
add({ id: 'e8', ts: t + 10, type: 'user', content: 'third task' });
t += 1000;
tracer.observe(sum('idle'));
check('traces older than 30 days are pruned, recent ones kept', !fs.existsSync(path.join(dir, '2026-10-01')) && listTraces({ dir, limit: 50 }).length === 3);
fs.rmSync(tmp, { recursive: true, force: true });
// Test runs never write to the owner's log (2026-11-23: 850 fake job-site warnings from tests landed in it).
{
  const { execFileSync } = await import('node:child_process');
  const logUrl = new URL('../server/log.js', import.meta.url).href;
  const fileFor = (extra) => {
    const env = { ...process.env, ...extra };
    for (const k of ['AGENT_STUDIO_UNIT', 'AGENT_STUDIO_SETTINGS_FILE', 'AGENT_STUDIO_LOG_FILE']) if (!(k in extra)) delete env[k];
    return execFileSync(process.execPath, ['--input-type=module', '-e', `const l = await import(${JSON.stringify(logUrl)}); console.log(l.LOG_FILE)`], { env, encoding: 'utf8' }).trim();
  };
  const real = /[\\/]data[\\/]logs[\\/]events\.jsonl$/;
  check('a test run (the unit runner\'s marker) logs to a scratch file, not data/logs', !real.test(fileFor({ AGENT_STUDIO_UNIT: '1' })), fileFor({ AGENT_STUDIO_UNIT: '1' }));
  check('a test with its own settings file does too', !real.test(fileFor({ AGENT_STUDIO_SETTINGS_FILE: path.join(os.tmpdir(), 'x.json') })));
  check('Ruvo itself still logs to data/logs/events.jsonl', real.test(fileFor({})), fileFor({}));
  // Run on its own, a test has no marker: 570 fake warnings reached the real log that way (2026-11-20 to 12-02).
  const scriptDir = fs.mkdtempSync(path.join(os.tmpdir(), 'log-script-'));
  const runScript = (name) => {
    const f = path.join(scriptDir, name);
    fs.writeFileSync(f, `const l = await import(${JSON.stringify(logUrl)}); console.log(l.LOG_FILE);\n`);
    const env = { ...process.env };
    for (const k of ['AGENT_STUDIO_UNIT', 'AGENT_STUDIO_SETTINGS_FILE', 'AGENT_STUDIO_LOG_FILE']) delete env[k];
    return execFileSync(process.execPath, [f], { env, encoding: 'utf8' }).trim();
  };
  check('a test file run on its own (node scripts/x-test.mjs) logs to a scratch file too', !real.test(runScript('jobs-offline-test.mjs')), runScript('jobs-offline-test.mjs'));
  check('...but any other script (ask.mjs, tool.mjs) logs to data/logs', real.test(runScript('ask.mjs')), runScript('ask.mjs'));
  const { isTestRun } = await import('../server/log.js');
  check('isTestRun: marker, own settings file, or a -test script name; the server is not one', isTestRun({ env: { AGENT_STUDIO_UNIT: '1' }, script: 'server/index.js' }) && isTestRun({ env: {}, script: 'C:\\x\\scripts\\finance-test.mjs' }) && !isTestRun({ env: {}, script: '/home/u/ruvo/server/index.js' }) && !isTestRun({ env: {}, script: '' }));
  fs.rmSync(scriptDir, { recursive: true, force: true });
}
console.log(failed ? `\n${failed} check(s) failed` : '\nall checks passed');
process.exitCode = failed ? 1 : 0;
