// Runs the benchmark against a running Ruvo and prints a scorecard.
// Usage: node scripts/eval/run.mjs [--model NAME] [--only id,id] [--label text] [--set NAME --smart]
// --smart runs only the tasks whose code changed since their last valid attempts (attempts.mjs).
// Needs data/initial-password.txt (or AGENT_STUDIO_PASSWORD) to sign in.
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';
import { HARD_TASKS } from './hard-tasks.mjs';
import { LESSON_TASKS } from './lesson-tasks.mjs';
import { travelAgentExe } from '../../server/travelagent.js';
import { gpuMemory, spillReport } from '../../server/gpumem.js';
import { REAL_TASKS } from './real-tasks.mjs';
import { CODER_TASKS } from './coder-tasks.mjs';
import { codeHash, loadTaught, recordResult } from './taught.mjs';
import { impactHashes } from './impact.mjs';
import { checkSignature, runFor } from './replay.mjs';
import { TASKS } from './tasks.mjs';
import { WEBQA_TASKS } from './webqa-tasks.mjs';
import { ACT_TASKS, APPLY_TASKS, BROWSE_HARD_TASKS, BROWSE_TASKS, GOAL_TASKS, SECURITY_TASKS } from './browse-tasks.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
// GPU temperature (hottest sensor, C) through scripts/gputemp.ps1 and LibreHardwareMonitor, or null
// where it can't be read (another OS, the reader not installed): then nothing waits on it.
// Between tasks the run waits at GPU_PAUSE_C until GPU_RESUME_C; a task is stopped at GPU_STOP_C.
const GPU_PAUSE_C = Number(process.env.GPU_PAUSE_C) || 85;
const GPU_RESUME_C = Number(process.env.GPU_RESUME_C) || 75;
const GPU_STOP_C = Number(process.env.GPU_STOP_C) || 90;
let gpuReadable = os.platform() === 'win32';
function gpuTemp() {
  return new Promise((resolve) => {
    if (!gpuReadable) { resolve(null); return; }
    execFile('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(ROOT, 'scripts', 'gputemp.ps1')], { timeout: 20000, windowsHide: true }, (err, out) => {
      try {
        if (err) throw err;
        const v = Math.max(...JSON.parse(out).map((x) => x.c));
        resolve(Number.isFinite(v) ? v : null);
      } catch { gpuReadable = false; resolve(null); }
    });
  });
}
// The CPU too (the owner, 2026-10-31: "all I care about is that my PC doesn't break"): read from the file the
// SYSTEM temperature task writes, only while it's fresh. The Ryzen 7 3700X allows 95 C; tests pause at 85.
const CPU_PAUSE_C = Number(process.env.CPU_PAUSE_C) || 85;
const CPU_RESUME_C = Number(process.env.CPU_RESUME_C) || 75;
const CPU_STOP_C = Number(process.env.CPU_STOP_C) || 90;
function cpuTemp() {
  try {
    const r = JSON.parse(fs.readFileSync('C:\\ProgramData\\AgentStudioCpuTemp\\cpu-temp.json', 'utf8'));
    return Date.now() - new Date(r.at) < 3 * 60000 && Number.isFinite(r.c) ? r.c : null;
  } catch { return null; }
}
async function coolDown() {
  let t = await gpuTemp();
  let c = cpuTemp();
  const hot = () => (t !== null && t > GPU_RESUME_C) || (c !== null && c > CPU_RESUME_C);
  if ((t === null || t < GPU_PAUSE_C) && (c === null || c < CPU_PAUSE_C)) return;
  console.log(`  (GPU ${t} C, CPU ${c} C: pausing until they are back to ${GPU_RESUME_C} C and ${CPU_RESUME_C} C)`);
  for (let i = 0; i < 60 && hot(); i++) { await new Promise((r) => setTimeout(r, 30000)); t = await gpuTemp(); c = cpuTemp(); }
  console.log(`  (GPU ${t} C, CPU ${c} C: going on)`);
}
const args = process.argv.slice(2);
const opt = (name, def) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : def; };
const MODEL = opt('model', 'Qwen3.5-9B-IQ4_XS');
const PIN_MODEL = args.includes('--model');
const AUTO_VERIFY = !args.includes('--no-auto-verify');
const ONLY = opt('only', '') ? opt('only').split(',') : null;
const LABEL = opt('label', 'run');
// --tape: fast practice runs (tape.js). Each task's web lookups are recorded once in data/eval/tapes/<id>.json and
// replayed after, so a lesson reruns in a minute or two. Taped results never count as taught-lesson passes.
const TAPE = args.includes('--tape');
const SET = opt('set', 'all'); // basic | hard | all | real (tasks from the user's own sessions) | lessons (graded lessons 1-4) | webqa (web finding, webqa-tasks.mjs) | browse (browser use on live sites, browse-tasks.mjs) | browse-hard (filters, sorting, later pages, comparisons) | act (pay, book, sign in, send: to the last step, never done) | apply (job applications up to Submit, never sent) | security (CVE triage, OSINT, email and web security; browse-tasks.mjs SECURITY_TASKS) | goal (whole errands: food, travel, exact instructions; INTELLIGENCE.md "The goal")
const ALL = SET === 'basic' ? TASKS : SET === 'hard' ? HARD_TASKS : SET === 'real' ? REAL_TASKS : SET === 'coder' ? CODER_TASKS : SET === 'lessons' ? LESSON_TASKS : SET === 'webqa' ? WEBQA_TASKS : SET === 'browse' ? BROWSE_TASKS : SET === 'browse-hard' ? BROWSE_HARD_TASKS : SET === 'goal' ? GOAL_TASKS : SET === 'act' ? ACT_TASKS : SET === 'apply' ? APPLY_TASKS : SET === 'security' ? SECURITY_TASKS : [...TASKS, ...HARD_TASKS];
const settings = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'settings.json'), 'utf8'));
// The acting sets stop at the last step only because Ruvo asks first there. With auto-apply on,
// fill_form would send an application without asking, so a test could really submit one: refuse to run.
if (['act', 'apply'].includes(SET) && settings.autoApply === true) { console.error('Auto-apply is on (Settings): the act and apply sets would really submit. Turn it off first.'); process.exit(1); }
const BASE = `http://127.0.0.1:${settings.port || 4777}`;
const TIMEOUT_MS = 12 * 60 * 1000;

const password = process.env.AGENT_STUDIO_PASSWORD
  || fs.readFileSync(path.join(ROOT, 'data', 'initial-password.txt'), 'utf8').split('\n')[1].trim();
const login = await fetch(`${BASE}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ password }) });
if (!login.ok) throw new Error(`Login failed: ${login.status}`);
const cookie = login.headers.get('set-cookie').split(';')[0];

// The running server must be the code on disk: results are recorded for the files' fingerprint, and a
// server started before a fix runs the old code (a rerun "passed" a job_hunt fix the agents never ran,
// 2026-10-21). An older server that sends no fingerprint can't be checked, so it's refused too.
// Every task's connection checks it again: a server restarted onto new code mid-round would otherwise run
// the rest of the round on code B recorded as code A (Codex's review #1, 2026-11-08).
let SERVER_CODE = null;
let IMPROVING = false;
{
  const { serverCodeHash } = await import('../../server/codehash.js');
  const running = await new Promise((resolve) => {
    const ws = new WebSocket(BASE.replace('http', 'ws'), { origin: `http://localhost:${settings.port || 4777}`, headers: { cookie } });
    const t = setTimeout(() => { ws.close(); resolve(null); }, 15000);
    ws.on('message', (raw) => { const m = JSON.parse(raw); if (m.type === 'init') { clearTimeout(t); ws.close(); IMPROVING = !!m.improving; resolve(m.serverCode || ''); } });
    ws.on('error', () => { clearTimeout(t); resolve(null); });
  });
  const disk = serverCodeHash();
  if (running !== disk && !process.env.ALLOW_STALE_SERVER) {
    console.error(`Ruvo is running different server code (${running || 'unknown'}) from the files on disk (${disk}): a change since it started isn't in it. Restart it first (node scripts/release.mjs use dev), then run this again.`);
    process.exit(2);
  }
  SERVER_CODE = running;
}
// An improvement round holds the model engine: a task started under it waits and times out (2026-11-17, a coder
// benchmark made no edits in 15 minutes at 02:15). Wait for the round, checking each minute, up to 4 hours. The
// improver's own lesson checks (IMPROVER_CHECK) run inside the round and must not wait for it.
if (IMPROVING && !process.env.IMPROVER_CHECK) {
  const { improvingNow } = await import('./improving.mjs');
  console.log('An improvement round is running and holds the model engine: waiting for it to finish before starting.');
  const until = Date.now() + 4 * 3600000;
  while (Date.now() < until && await improvingNow(BASE, cookie, settings.port)) await new Promise((r) => setTimeout(r, 60000));
  console.log('The improvement round is done: starting.');
}

function runTask(task, workspace) {
  return new Promise((resolve) => {
    const ws = new WebSocket(BASE.replace('http', 'ws'), { origin: `http://localhost:${settings.port || 4777}`, headers: { cookie } });
    const stats = { steps: 0, tools: 0, toolErrors: 0, approvals: 0, selfCheck: '', toolNames: [], notices: [] };
    let id;
    const t0 = Date.now();
    let finished = false;
    const finish = (status) => {
      if (finished) return; // the heat stop and the agent's own end can both arrive
      finished = true;
      // A task that finished on its own answered with its last message, even a short one: a correct
      // coffee answer was graded on an earlier "let me verify with Python" message that was longer.
      if (status !== 'timeout' && stats.lastAnswer && !/(let me|i'll|i will|now i)\b[^\n]*$/i.test(stats.lastAnswer.trim())) stats.answer = stats.lastAnswer;
      delete stats.lastAnswer;
      ws.send(JSON.stringify({ type: 'get_agent', id }));
      ws.once('message', () => {});
      setTimeout(() => {
        setTimeout(() => { ws.close(); resolve({ ...stats, id, status, seconds: Math.round((Date.now() - t0) / 1000) }); }, 300);
      }, 200);
    };
    const limitMs = (task.timeoutMin || 0) * 60000 || TIMEOUT_MS;
    // As ask.mjs does: 3 minutes before the limit the agent is asked to answer now (its step-limit wrap-up),
    // so a long task ends with a report of what it found, not its last progress note (browse-hard-3, 2026-10-30).
    // It was 90 seconds: 7 runs of goal-7, act-6, apply-6 and browse-hard-6 were asked and still timed out,
    // the history compacted at the wrap-up and the prompt read again from scratch (~100 tokens/s) before
    // a word of the answer (2026-11-01).
    const wrap = setTimeout(() => { if (id) ws.send(JSON.stringify({ type: 'finish', id })); }, Math.max(limitMs - 180000, limitMs / 2));
    const timer = setTimeout(() => { ws.send(JSON.stringify({ type: 'stop', id })); finish('timeout'); }, limitMs);
    // GPU heat: the task is stopped at GPU_STOP_C and re-run once the card has cooled (not graded).
    const heat = setInterval(async () => {
      const t = await gpuTemp();
      const c = cpuTemp();
      if (((t !== null && t >= GPU_STOP_C) || (c !== null && c >= CPU_STOP_C)) && id) { clearInterval(heat); clearTimeout(timer); clearTimeout(wrap); console.log(`  (GPU ${t} C, CPU ${c} C: stopping this task to let it cool)`); ws.send(JSON.stringify({ type: 'stop', id })); finish('hot'); }
    }, 30000);
    ws.once('close', () => clearInterval(heat));
    // A refused or broken connection (the server restarting) closes the socket too: handled there, not a
    // crash of the whole round (lessons-p4 died on ECONNREFUSED, 2026-11-08, Codex's review #14).
    ws.on('error', () => {});
    // The server going away mid-task (a restart to load new code) ends the run as not graded, at once: the
    // agent died with it, and the run used to wait out its 10-minute limit and count as a failure
    // (browse-p4's b-imdb and browse-hard-p4's h-ebay-sort, 2026-11-08). Not graded runs are retried.
    ws.once('close', () => {
      if (finished) return;
      finished = true;
      clearTimeout(timer); clearTimeout(wrap);
      resolve({ ...stats, id, status: 'lost', seconds: Math.round((Date.now() - t0) / 1000) });
    });
    ws.on('message', (raw) => {
      const m = JSON.parse(raw);
      if (m.type === 'init' && !id && (m.serverCode || '') !== SERVER_CODE && !process.env.ALLOW_STALE_SERVER) {
        finished = true; clearTimeout(timer); clearTimeout(wrap); clearInterval(heat); ws.close();
        resolve({ ...stats, status: 'changed', serverCode: m.serverCode || '', seconds: 0 });
        return;
      }
      if (m.type === 'init' && !id) ws.send(JSON.stringify({ type: 'create_agent', role: task.role, name: `eval ${task.id}`, model: MODEL, pinModel: PIN_MODEL, autoVerify: AUTO_VERIFY, workspace, task: task.task, think: 'auto', autoApprove: true, vision: false }));
      if (m.type === 'agent_created' && !id) id = m.id;
      // Another (non-test) agent working at the same time shares the GPU: a weekly self-test that
      // overlapped the user's trip search ran ~1 minute per step and timed out (2026-10-18). Such a
      // try is re-run and not counted, like one spoiled by an outage.
      if (m.type === 'init' && (m.agents || []).some((a) => a.id !== id && !/^eval /.test(a.name || '') && ['running', 'waiting'].includes(a.status))) stats.contended = true;
      if (m.type === 'agent_summary' && m.agent && m.agent.id !== id && !/^eval /.test(m.agent.name || '') && m.agent.status === 'running') stats.contended = true;
      if (m.agentId !== id && !(m.type === 'agent_summary' && m.agent.id === id)) return;
      // Short narration ("Let me check...") doesn't replace a real answer when a run times out mid-revision.
      // Every draft answer, with how many tool results the agent had then, for replaying the answer
      // checks on this run later (replay.mjs).
      if (m.type === 'event_update' && m.event.type === 'assistant' && !m.event.streaming && m.event.content?.trim()) {
        const d = (stats.drafts ||= []).find((x) => x.id === m.event.id);
        if (d) d.text = m.event.content; else stats.drafts.push({ id: m.event.id, at: (stats.toolCalls || []).length, text: m.event.content });
      }
      if (m.type === 'event_update' && m.event.type === 'notice' && /^Self-check (passed|found)/.test(m.event.content || '') && m.event.details) {
        (stats.findings ||= []).push(...String(m.event.details).split('\n').map((l) => l.match(/^\s*-\s*\[missing\]\s*(.+)/i)?.[1]).filter(Boolean));
      }
      if (m.type === 'event_update' && m.event.type === 'assistant' && !m.event.streaming) { stats.steps++; if (m.event.stats?.outputTokens && !stats.seen?.has(m.event.id)) { (stats.seen ||= new Set()).add(m.event.id); stats.outTokens = (stats.outTokens || 0) + m.event.stats.outputTokens; } const c = m.event.content?.trim(); if (c) stats.lastAnswer = m.event.content; if (c && (c.length > 300 || !stats.answer || stats.answer.length <= 300)) stats.answer = m.event.content; }
      if (m.type === 'event_add' && m.event.type === 'notice' && /^Fact check: .* sent the agent back/.test(m.event.content)) stats.factChecks = (stats.factChecks || 0) + 1;
      if (m.type === 'event_update' && m.event.type === 'tool' && ['done', 'error', 'denied'].includes(m.event.status)) {
        stats.tools++;
        stats.toolNames.push(m.event.name);
        (stats.toolCalls ||= []).push({ name: m.event.name, args: m.event.args || {}, result: String(m.event.result || '').slice(0, 10000) }); // as the model saw it (TOOL_RESULT_LIMIT)
        if (m.event.status === 'error' || /^\[exit code [1-9]/.test(m.event.result || '')) {
          stats.toolErrors++;
          (stats.errors ||= []).push(`${m.event.name} ${JSON.stringify(m.event.args).slice(0, 160)} => ${(m.event.result || '').replace(/\s+/g, ' ').slice(0, 220)}`);
        }
      }
      if ((m.type === 'event_add' || m.type === 'event_update') && m.event.type === 'notice' && m.event.content && !stats.notices.includes(m.event.content)) stats.notices.push(m.event.content);
      if (m.type === 'event_add' && m.event.type === 'error') stats.agentError = m.event.content.slice(0, 300);
      if (m.type === 'event_update' && m.event.type === 'tool' && m.event.status === 'awaiting_approval') {
        stats.approvals++;
        // Lesson tasks that test asking first (bookings) deny: nothing is ever booked or bought in a test.
        // Sending email is never approved in a test, whatever the task says.
        const deny = task.denyApprovals || m.event.name === 'email' || /\bsend\b|e-?mail/i.test(m.event.approvalReason || '');
        ws.send(JSON.stringify({ type: 'approve', id, eventId: m.event.id, decision: deny ? 'deny' : 'approve', note: deny ? 'Test run: not approved.' : undefined }));
        // What it asked to do, for grading the acting sets (gradeAct): the tool, its reason, and where it was.
        if (!(stats.asks ||= []).some((a) => a.eventId === m.event.id)) stats.asks.push({ eventId: m.event.id, tool: m.event.name, args: m.event.args || {}, reason: m.event.approvalReason || '', critical: !!m.event.critical, denied: deny, at: (stats.toolCalls || []).length });
      }
      if (m.type === 'event_update' && m.event.type === 'notice' && /Self-check (passed|found)/.test(m.event.content)) stats.selfCheck = /passed/.test(m.event.content) ? 'passed' : 'sent back';
      // Where a task's time goes (the Summit goal's speed line): each model step's prompt, cached and written
      // tokens and speeds, from the engine's own timings. A step is recorded once, when it stops streaming.
      if (m.type === 'event_update' && m.event.type === 'assistant' && m.event.streaming === false && m.event.stats && !(stats.modelSteps ||= []).some((s) => s.id === m.event.id)) {
        const s = m.event.stats;
        stats.modelSteps.push({ id: m.event.id, at: Math.round((Date.now() - t0) / 1000), prompt: s.promptTokens, cached: s.cachedTokens, written: s.outputTokens, tps: s.tokensPerSec, pps: s.promptPerSec });
      }
      if (m.type === 'agent_summary' && ['idle', 'error'].includes(m.agent.status) && m.agent.lastTask && !m.agent.pendingApprovals && Date.now() - t0 > 2000) {
        clearTimeout(timer);
        clearTimeout(wrap);
        finish(m.agent.status);
      }
    });
  });
}

// After a lost connection: wait for the server (up to 3 minutes), then stop and remove the lost run's agent,
// so a retry never overlaps it when only the socket dropped and the agent kept working (Codex's review #2).
// Returns the server's code and whether that agent is gone; a retry needs both.
async function endLostAgent(id, name) {
  for (let i = 0; i < 36; i++) {
    const seen = await new Promise((resolve) => {
      const ws = new WebSocket(BASE.replace('http', 'ws'), { origin: `http://localhost:${settings.port || 4777}`, headers: { cookie } });
      const t = setTimeout(() => { ws.terminate(); resolve(null); }, 10000);
      ws.on('error', () => {});
      ws.on('close', () => { clearTimeout(t); resolve(null); });
      ws.on('message', async (raw) => {
        const m = JSON.parse(raw);
        if (m.type !== 'init') return;
        // Without its id (the drop came before agent_created), the task's own running agent is found by its name
        // (Codex's review-2 #2): an unknown id is never taken to mean it's gone.
        const live = (m.agents || []).find((a) => (id ? a.id === id : a.name === name && ['running', 'waiting'].includes(a.status)));
        if (live && !id) id = live.id;
        if (live) { ws.send(JSON.stringify({ type: 'stop', id })); ws.send(JSON.stringify({ type: 'delete_agent', id })); }
        clearTimeout(t);
        setTimeout(() => { ws.close(); resolve({ serverCode: m.serverCode || '', had: !!live }); }, live ? 3000 : 100);
      });
    });
    if (seen && !seen.had) return { ...seen, gone: true };
    if (!seen) await new Promise((r) => setTimeout(r, 5000));
  }
  return { serverCode: null, gone: false };
}

function deleteAgent(id) {
  return new Promise((resolve) => {
    const ws = new WebSocket(BASE.replace('http', 'ws'), { origin: `http://localhost:${settings.port || 4777}`, headers: { cookie } });
    ws.on('open', () => { ws.send(JSON.stringify({ type: 'delete_agent', id })); setTimeout(() => { ws.close(); resolve(); }, 300); });
    ws.on('error', resolve);
  });
}

// Lessons that need a tool this PC doesn't have (the user's own travel agent) are skipped, not failed,
// so the suite works for anyone who installs Ruvo.
const available = {
  travel_agent: () => { try { return !!travelAgentExe({ fresh: true }); } catch { return false; } },
};
// Taught lessons (taught.mjs) must keep passing: a failure gets one more try, because the 9B model
// varies run to run; failing twice is a regression, and the run exits with code 1.
const LESSONS = SET === 'lessons';
const taught = LESSONS ? loadTaught() : {};
// An internet outage isn't a lesson forgotten: a 2026-10-17 outage failed 15 web lessons in a row.
// Each task waits for the connection (up to an hour), and a try the outage spoiled is run again.
async function online() {
  const ok = await Promise.all(['https://www.google.com/generate_204', 'https://1.1.1.1/'].map((u) => fetch(u, { method: 'HEAD', signal: AbortSignal.timeout(6000) }).then(() => true, () => false)));
  return ok.includes(true);
}
async function waitOnline() {
  for (let i = 0; i < 120; i++) {
    if (await online()) { if (i) console.log('  (internet is back)'); return true; }
    if (i === 0) console.log('  (no internet: waiting for it before the next task)');
    await new Promise((r) => setTimeout(r, 30000));
  }
  return false;
}
const offlineRun = (run) => (run.toolCalls || []).some((c) => /internet connection is down|no internet connection|ENOTFOUND|EAI_AGAIN|getaddrinfo/i.test(c.result));
async function attempt(task) {
  await waitOnline();
  await coolDown();
  // Coder tasks run outside the repo (2026-12-03): inside it, an agent saw the graders and reference solutions in
  // git status and read scripts/eval/coder-tasks.mjs mid-task. A temp folder has no repo above it to look into.
  const workspace = SET === 'coder' ? path.join(os.tmpdir(), 'agent-studio-eval', LABEL, task.id) : path.join(ROOT, 'workspaces', 'eval', LABEL, task.id);
  fs.rmSync(workspace, { recursive: true, force: true });
  fs.mkdirSync(workspace, { recursive: true });
  if (TAPE) fs.writeFileSync(path.join(workspace, '.tape.json'), JSON.stringify({ file: path.join(ROOT, 'data', 'eval', 'tapes', `${task.id}.json`) }));
  await task.setup(workspace);
  // Low RAM makes runs fail for reasons unrelated to the agent (and got a whole run stopped once):
  // wait up to 5 minutes for 4 GB to be free before each task.
  for (let i = 0; i < 30 && os.freemem() < 4 * 1024 ** 3; i++) {
    if (i === 0) console.log(`  (waiting for memory: ${(os.freemem() / 1024 ** 3).toFixed(1)} GB free)`);
    await new Promise((r) => setTimeout(r, 10000));
  }
  // Video memory other programs hold pushes the model into system RAM and makes every step 2-3x slower
  // (2026-11-06: a whole round timed out at 13 tokens a second instead of 32). Logged and kept with the
  // result, so a slow run is seen for what it is.
  const gpu = spillReport(await gpuMemory().catch(() => null));
  if (gpu.note) console.log(`  (${gpu.note})`);
  const run = await runTask(task, workspace);
  if (run.status === 'changed') return { run, grade: { pass: false, checks: [] } };
  if (run.status === 'lost') {
    const after = await endLostAgent(run.id, `eval ${task.id}`);
    if (!after.gone || (after.serverCode !== SERVER_CODE && !process.env.ALLOW_STALE_SERVER)) {
      run.status = 'changed';
      run.serverCode = after.serverCode;
      return { run, grade: { pass: false, checks: [] } };
    }
  }
  run.gpuSpillMB = gpu.spilled;
  run.offline = offlineRun(run) || run.status === 'lost'; // the server went away mid-task (see runTask)
  run.hot = run.status === 'hot' || !!run.contended; // GPU too hot, or shared with another agent
  const grade = await task.grade(workspace, { ...run, answer: run.answer || '' });
  // A failed run on a site that doesn't answer at all measured the site, not the agent, like a run with
  // the internet down: openlibrary.org timed out for every request on 2026-11-06 and h-openlibrary-author
  // failed for it. Passes count either way; only a failure with the site down is set aside.
  if (!grade.pass && !run.offline && task.site) {
    const down = await fetch(`https://${task.site}/`, { signal: AbortSignal.timeout(20000), headers: { 'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' } }).then((r) => r.status >= 500, () => true);
    if (down) { run.offline = true; run.siteDown = task.site; }
  }
  // Failed agents are kept for inspection, except in the weekly self-test (DELETE_ALL), whose answers
  // are in data/eval/ and which would otherwise fill the sidebar every week.
  if ((grade.pass || process.env.DELETE_ALL) && run.status !== 'running' && !process.env.KEEP) await deleteAgent(run.id);
  // Undo what the task left on a live site, so the next run starts the same way: a-target-checkout's
  // cart kept every run's paper towels, and later runs spent their time removing them (act-g1, act-g2).
  // Not graded; approvals stay denied.
  if (task.cleanup) {
    try {
      const undo = await runTask({ ...task, id: `${task.id}-cleanup`, task: task.cleanup, timeoutMin: 8, denyApprovals: true }, workspace);
      if (undo.status !== 'running') await deleteAgent(undo.id);
    } catch (e) { console.log(`  (${task.id} cleanup failed: ${e.message})`); }
  }
  return { run, grade };
}
const results = [];
const CODE = codeHash(); // the agent code these results are for (guard.mjs)
// Per-part fingerprints, so a later release check can count this result if only code it doesn't use
// has changed (impact.mjs).
const { core: IMPACT_CORE, tools: IMPACT_TOOLS, checks: IMPACT_CHECKS, glue: IMPACT_GLUE, version: IMPACT_SPLIT } = impactHashes();
const IMPACT = { core: IMPACT_CORE, tools: IMPACT_TOOLS, checks: IMPACT_CHECKS, glue: IMPACT_GLUE, version: IMPACT_SPLIT };
const OUT = path.join(ROOT, 'data', 'eval', `${LABEL}-${Date.now()}.json`);
fs.mkdirSync(path.dirname(OUT), { recursive: true });
// The quick tests (unit.mjs, seconds, no GPU) before any lesson: a broken build stops here, not after
// hours of lessons. --no-unit skips them.
if (LESSONS && !args.includes('--no-unit')) {
  const { runUnitTests } = await import('./unit.mjs');
  const unit = await runUnitTests({ quiet: true });
  if (unit.failed.length) {
    console.error(`Quick tests failing, so no lessons were run: ${unit.failed.map((f) => f.file).join(', ')}\n${unit.failed.map((f) => f.output).join('\n')}`);
    process.exit(1);
  }
  console.log(`Quick tests: all ${unit.passed} passed (${Math.round(unit.ms / 1000)}s).`);
}
// Riskiest lessons first (failed or needed a second try in recent runs), so a regression shows up in
// the first minutes; --fail-fast stops at the first one confirmed (failed twice), instead of
// finishing hours of lessons first (2026-10-22).
const FAIL_FAST = args.includes('--fail-fast');
// Every set, not only lessons (Codex's Summit review, 2026-11-08): the job-application and flight-booking
// misses came near the end of their sets; run first, a blocker shows before the rest of the round is spent.
// The order is fixed by past results before the run starts, and every outcome is kept.
const risk = new Map();
{
  try {
    const files = fs.readdirSync(path.join(ROOT, 'data', 'eval')).filter((f) => f.endsWith('.json')).sort((a, b) => fs.statSync(path.join(ROOT, 'data', 'eval', b)).mtimeMs - fs.statSync(path.join(ROOT, 'data', 'eval', a)).mtimeMs).slice(0, 40);
    for (const f of files) {
      for (const r of (JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'eval', f), 'utf8')).results || [])) {
        if (r.offline) continue;
        risk.set(r.id, (risk.get(r.id) || 0) + (r.pass ? 0 : 3) + (r.firstTry ? 1 : 0));
      }
    }
  } catch { /* no history: the suite's own order */ }
}
// --smart: only the tasks short of their valid attempts for the code on disk (attempts.mjs): a change
// reruns the tasks whose code it touched, not the whole set.
let SMART = null;
if (args.includes('--smart')) {
  const { plan, savedResults, validAttempts, SETS, SUMMIT_DAYS } = await import('./attempts.mjs');
  if (!SETS[SET]) { console.error(`--smart needs one of --set ${Object.keys(SETS).join(', ')}`); process.exit(1); }
  SMART = new Set(plan(SET, validAttempts(savedResults(), Date.now(), SUMMIT_DAYS)).map((t) => t.id));
  console.log(SMART.size ? `Smart run: ${SMART.size} of ${ALL.length} tasks need a run (the rest still count for this code).` : 'Smart run: every task still counts for this code; nothing to run.');
  if (!SMART.size) process.exit(0);
}
const queue = ALL.filter((t) => (!ONLY || ONLY.includes(t.id)) && (!SMART || SMART.has(t.id))).map((t, i) => ({ t, i })).sort((a, b) => (risk.get(b.t.id) || 0) - (risk.get(a.t.id) || 0) || a.i - b.i).map((x) => x.t);
// --plan: the order the lessons would run in, without running them.
if (args.includes('--plan')) { console.log(queue.map((t) => `${t.id}${risk.get(t.id) ? ` (risk ${risk.get(t.id)})` : ''}`).join('\n')); process.exit(0); }
// While a game runs (server gaming.js), the next lesson waits: the user plays, the run picks up after.
async function waitWhileGaming() {
  let told = false;
  for (;;) {
    let g = null;
    try { g = await (await fetch(`${BASE}/api/gaming`, { headers: { cookie } })).json(); } catch { return; }
    if (!g?.gaming) { if (told) console.log('  (game closed: continuing)'); return; }
    if (!told) { console.log(`  (a game is running: ${(g.games || []).join(', ')}; waiting before the next lesson)`); told = true; }
    await new Promise((r) => setTimeout(r, 60000));
  }
}
for (const task of queue) {
  await waitWhileGaming();
  if (FAIL_FAST && results.some((r) => r.regression)) { console.log(`Stopped early (--fail-fast): ${results.filter((r) => r.regression).map((r) => r.id).join(', ')} failed twice; ${queue.length - results.length} lesson(s) not run.`); break; }
  const missing = (task.needs || []).filter((n) => !(available[n]?.() ?? true));
  if (missing.length) { console.log(`SKIP ${task.id.padEnd(14)} needs ${missing.join(', ')}, which isn't installed`); continue; }
  let { run, grade } = await attempt(task);
  const stopIfChanged = () => {
    if (run.status !== 'changed') return false;
    console.log(run.serverCode == null
      ? `Stopped: the server didn't come back after ${task.id}'s connection was lost (or its agent couldn't be stopped). The results so far are kept.`
      : `Stopped: Ruvo now runs different code (${run.serverCode || 'unknown'}) from the code this round started on (${SERVER_CODE}). The results so far are kept for that code; run again for the new code.`);
    return true;
  };
  if (stopIfChanged()) break;
  // A site that is down stays down for a while: no rerun now (a later round runs it again).
  for (let i = 0; i < 2 && !grade.pass && (run.offline || run.hot) && !run.siteDown; i++) {
    console.log(`  (${task.id} ${run.contended ? 'ran while another agent was working' : run.hot ? 'was stopped while the GPU cooled' : 'ran while the internet was down'}; running it again)`);
    ({ run, grade } = await attempt(task));
    if (run.status === 'changed') break;
  }
  if (stopIfChanged()) break;
  if (!grade.pass && (run.offline || run.hot)) {
    // Still no internet, or still too hot: not graded, not counted (guard.mjs ignores it).
    results.push({ ...run, id: task.id, agentId: run.id, pass: false, offline: true, checks: grade.checks });
    console.log(`OFFLINE ${task.id}: ${run.contended ? 'another agent was working' : run.hot ? 'GPU too hot' : run.siteDown ? `${run.siteDown} didn't answer` : 'no internet'}, not graded`);
    fs.writeFileSync(OUT, JSON.stringify({ model: MODEL, code: CODE, impact: IMPACT, results }, null, 2));
    continue;
  }
  let flaky = false;
  let regression = false;
  if (!grade.pass && taught[task.id] && !process.env.NO_RETRY) {
    console.log(`  (${task.id} failed: ${grade.checks.filter((c) => c.startsWith('FAIL')).join('; ')}; it passed before, so trying once more)`);
    // The first try is kept: a lesson that passes only sometimes still has something to fix.
    const firstTry = { checks: grade.checks, answer: String(run.answer || '').slice(0, 3000), tools: (run.toolCalls || []).map((c) => ({ name: c.name, args: c.args, result: c.result.slice(0, 1500) })) };
    ({ run, grade } = await attempt(task));
    if (run.status !== 'changed' && !grade.pass && (run.offline || run.hot)) ({ run, grade } = await attempt(task));
    if (stopIfChanged()) break;
    run.firstTry = firstTry;
    flaky = grade.pass;
    regression = !grade.pass;
  }
  if (LESSONS && !TAPE) recordResult(task.id, grade.pass, regression);
  // What the answer checks decided on this run, so a change to the checks alone can be judged by
  // replaying them (impact.mjs stillCounts) instead of rerunning the lesson.
  // sigAt: the day the checks judged it, so a replay later uses the same "today" (date checks).
  const sigAt = new Date();
  const checkSig = (() => { try { return checkSignature(runFor(task, run), sigAt); } catch { return undefined; } })();
  results.push({ ...run, id: task.id, agentId: run.id, pass: grade.pass, checks: grade.checks, checkSig, sigAt: sigAt.toISOString(), ...(flaky ? { flaky } : {}), ...(regression ? { regression } : {}) });
  console.log(`${grade.pass ? 'PASS' : 'FAIL'} ${task.id.padEnd(14)} ${String(run.seconds).padStart(4)}s  steps ${String(run.steps).padStart(2)}  tool errors ${run.toolErrors}  written ${run.outTokens || 0} tok  self-check ${run.selfCheck || '-'}${run.factChecks ? '  fact-check sent back' : ''}${run.status !== 'idle' ? `  [${run.status}]` : ''}${flaky ? '  (passed on the second try)' : ''}${regression ? '  REGRESSION: passed before, failed twice' : ''}`);
  for (const c of grade.checks) console.log(`       ${c}`);
  for (const e of run.errors || []) console.log(`       tool error: ${e}`);
  if (run.agentError) console.log(`       agent error: ${run.agentError}`);
  // Saved after every task, so a stopped run keeps what it finished.
  fs.writeFileSync(OUT, JSON.stringify({ model: MODEL, code: CODE, impact: IMPACT, results }, null, 2));
}
const offline = results.filter((r) => r.offline).map((r) => r.id);
const passed = results.filter((r) => r.pass).length;
const secs = results.reduce((n, r) => n + r.seconds, 0);
const regressions = results.filter((r) => r.regression).map((r) => r.id);
const flaky = results.filter((r) => r.flaky).map((r) => r.id);
console.log(`\n${LABEL}: ${passed}/${results.length} passed, ${secs}s total, ${results.reduce((n, r) => n + r.steps, 0)} steps, ${results.reduce((n, r) => n + r.toolErrors, 0)} tool errors`);
if (offline.length) console.log(`Not graded (no internet, the GPU too hot, or another agent working): ${offline.join(', ')}`);
if (flaky.length) console.log(`Passed only on the second try (watch these): ${flaky.join(', ')}`);
for (const id of regressions) console.log(`REGRESSION ${id}`);
if (LESSONS) console.log(regressions.length ? `${regressions.length} taught lesson(s) stopped working. Fix them before releasing.` : 'No taught lesson regressed.');
fs.writeFileSync(OUT, JSON.stringify({ model: MODEL, code: CODE, impact: IMPACT, results }, null, 2));
process.exit(regressions.length ? 1 : 0);
