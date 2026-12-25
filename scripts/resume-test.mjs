// Which interrupted tasks resume when Ruvo starts (server/resume.js). Run: node scripts/resume-test.mjs
import fs from 'node:fs';
import { resumable } from '../server/resume.js';

let failed = 0;
const check = (name, ok) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}`); if (!ok) failed++; };
const W = 'C:\\Users\\you\\dev\\agent-studio\\workspaces\\';

// 2026-11-12: a model test run by scripts/ask.mjs, stopped by restarting the server, came back by itself.
check('an ask.mjs run does not resume (its runner is gone)', !resumable({ name: 'Claude: What are the best-rated PC games on sale', workspace: W + 'claude' }));
check('an ask.mjs practice run does not resume', !resumable({ name: 'practice: Find a cheap flight from BNA to ABQ', workspace: W + 'claude' }));
check('an ask.mjs run from a release folder does not resume', !resumable({ name: 'Claude: disk space', workspace: 'C:\\Users\\you\\AgentStudio\\releases\\v0.27.0\\workspaces\\claude' }));
check('a run the script marked does not resume, in whatever folder it works', !resumable({ name: 'Claude: Read lease.txt', testRun: true, workspace: 'C:\\Users\\you\\Desktop\\lease' }));
{ const { Agent } = await import('../server/agent.js'), hub = { broadcast() {}, save() {}, push() {} }, made = (o) => new Agent(hub, { name: 'x', model: 'test', workspace: '.', ...o });
  check('the mark is kept when the agent is saved and loaded', new Agent(hub, made({ testRun: true }).serialize()).testRun === true && made({}).serialize().testRun === false);
  const read = (f) => (fs.readFileSync(new URL(f, import.meta.url), 'utf8'));
  check('the script marks its runs and the server keeps the mark', /type: 'create_agent'[^\n]*testRun: true/.test(read('./ask.mjs')) && /testRun: !!testRun/.test(read('../server/index.js'))); }
check('a lesson run does not resume', !resumable({ name: 'eval l9-young-booked', workspace: W + 'eval\\l9' }) && !resumable({ name: 'Budget', workspace: W + 'eval\\x' }));
check('the user\'s own agents resume', resumable({ name: 'Budget', workspace: W + 'budget' }) && resumable({ name: 'Daily briefing', workspace: W + 'daily-briefing' }));
check('a user agent that happens to start with "Claude:" in its own workspace still resumes', resumable({ name: 'Claude: my notes', workspace: W + 'notes' }));
check('a nameless agent resumes (nothing says it is a test)', resumable({}) && resumable({ workspace: W + 'coder' }));

console.log(failed ? `\n${failed} check(s) failed` : '\nall checks passed');
process.exitCode = failed ? 1 : 0;
