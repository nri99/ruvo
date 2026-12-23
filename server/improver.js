// Self-improvement (knowledge only): agents get better at the user's tasks without anyone editing
// Ruvo's code. Nightly (03:00, when no agent is working) or on "Improve now":
// 1. Find recent tasks that went wrong: a thumbs-down (with the user's note), errors, answers the
//    self-check or fact check sent back, runs that hit their limits.
// 2. For each (up to 3 a run), the model, with no tools, proposes ONE fix: a lesson for similar tasks,
//    or a new or rewritten playbook.
// 3. The fix is applied and the same request is re-run as a practice run: a sandboxed agent in an
//    eval workspace (agent.js SANDBOX_BLOCKED: no email, records, memory, schedules, sign-ins, helpers,
//    commands or anything needing approval; its own isolated browser).
// 4. A judge (no tools) compares the practice answer with the original, in random order. The fix is
//    kept only if the new answer is better; otherwise it's undone.
// Everything is logged in data/improvements.json and shown in Memory & playbooks, with Undo.
import { isGaming } from './gaming.js';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { writeFileAtomic } from './savefile.js';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { chat, listModels } from './llm.js';
import { preferredLocalModel } from './modelpick.js';
import { addLessons, deleteLesson, setLessonStatus } from './lessons.js';
import { loadTaught } from '../scripts/eval/taught.mjs';
import { listPlaybooks, PERSONAL_PLAYBOOK_DIR, PLAYBOOK_DIR, playbookPath } from './knowledge.js';
import { isPersonal } from './scope.js';
import { failed } from './log.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FILE = path.join(ROOT, 'data', 'improvements.json');
const MAX_CASES = 3;
// Long tasks (deal hunts, research) never finished in 12 minutes, so their fixes could never be checked.
const PRACTICE_MS = 25 * 60 * 1000;

// A failure knowledge couldn't fix goes on to the code queue (data/improve-queue.json), where the stronger
// teacher (scripts/eval/guide.mjs, Claude) makes code fixes: the local model only writes lessons and
// playbooks, so a task that needs a new tool or check would otherwise be dropped here (2026-10-30).
// Only what a fix needs is kept: the request, the problems, the outcome, the start of the answer.
const QUEUE_FILE = path.join(ROOT, 'data', 'improve-queue.json');
export function escalate(c, entry, file = QUEUE_FILE) {
  if (entry.kept || entry.queued || /practice run didn't finish|^skipped/.test(entry.outcome || '')) return false;
  let queue = [];
  try { queue = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { /* none yet */ }
  const id = `improver:${c.suiteId || c.key}`;
  if (queue.some((x) => x.id === id && !x.guided)) return false;
  queue.push({ id, source: 'improver', task: String(c.request || '').slice(0, 600), at: new Date().toISOString(), verdict: 'KNOWLEDGE FIX FAILED',
    issues: [...(c.problems || []).slice(0, 4), `the local model's ${entry.type || 'fix'} didn't help: ${entry.outcome || 'no fix proposed'}`], answer: String(c.answer || '').slice(0, 600), ...(c.suiteId ? { lesson: c.suiteId } : {}) });
  fs.writeFileSync(file, JSON.stringify(queue.slice(-300), null, 1));
  return true;
}

export function loadImprovements() {
  try { return { enabled: true, log: [], processed: [], ...JSON.parse(fs.readFileSync(FILE, 'utf8')) }; } catch { return { enabled: true, log: [], processed: [] }; }
}
function save(s) {
  fs.mkdirSync(path.dirname(FILE), { recursive: true });
  s.log = s.log.slice(0, 100);
  s.processed = s.processed.slice(-500);
  writeFileAtomic(FILE, JSON.stringify(s, null, 1));
}
export function setImproverEnabled(enabled) { const s = loadImprovements(); s.enabled = !!enabled; save(s); return s; }

const isEval = (a) => /[\\/]workspaces[\\/]eval[\\/]/i.test(a.workspace || '');

// Tasks that went wrong, newest first: { key, agent, request, answer, problems, digest, priority }.
export function findCases(agents, processed = new Set()) {
  const cases = [];
  const weekAgo = Date.now() - 14 * 86400000;
  for (const a of agents.values()) {
    if (a.parentId || a.sandbox || isEval(a)) continue;
    const ev = a.events;
    for (let i = 0; i < ev.length; i++) {
      if (ev[i].type !== 'user') continue;
      let j = i + 1;
      while (j < ev.length && ev[j].type !== 'user') j++;
      const turn = ev.slice(i + 1, j);
      const final = [...turn].reverse().find((e) => e.type === 'assistant' && e.content?.trim().length > 30);
      if (!final || (final.ts && final.ts < weekAgo)) continue;
      const key = `${a.id}:${final.id}`;
      if (processed.has(key)) continue;
      const problems = [];
      if (final.rating === 'down') problems.push(`The user rated the answer thumbs-down${final.ratingNote ? `: "${final.ratingNote}"` : ''}.`);
      for (const e of turn) {
        if (e.type === 'error') problems.push(`The task ended with an error: ${String(e.content).slice(0, 200)}`);
        if (e.type === 'notice' && /^(Self-check found|Fact check:|The review fixes took long|Work budget|Step limit)/.test(e.content || '')) problems.push(String(e.content).slice(0, 240));
      }
      const failedTools = turn.filter((e) => e.type === 'tool' && e.status === 'error');
      if (failedTools.length >= 3) problems.push(`${failedTools.length} tool calls failed (${[...new Set(failedTools.map((e) => e.name))].join(', ')}).`);
      // The user's next message saying it was wrong counts as much as a thumbs-down: most people
      // correct an agent in words rather than with the rating buttons.
      const next = ev[j]?.type === 'user' ? String(ev[j].content || '') : '';
      if (/^(no\b|nope|wrong|that'?s (wrong|not right|incorrect|not what)|not what i (asked|wanted|meant)|incorrect|you (didn'?t|forgot|missed|got .* wrong)|try again|that'?s not (it|right)|actually,?\s)/i.test(next.trim())) problems.push(`The user replied that it was wrong: "${next.slice(0, 200)}"`);
      if (!problems.length) continue;
      // Practice runs can't use the user's accounts (email, bank sign-ins, records), so those tasks
      // can't be tested fairly; and a short follow-up ("keep going") means nothing on its own.
      const firstTask = ev.findIndex((e) => e.type === 'user') === i;
      if (!firstTask && String(ev[i].content).length < 40) continue;
      if (turn.some((e) => e.type === 'tool' && /^(email|request_sign_in|transactions|records)$/.test(e.name)) || turn.some((e) => e.type === 'question' && e.signIn)) continue;
      if (/\bmy (account|accounts|bank|email|inbox|mail|balance|balances|transactions|statements?)\b|\b(sign|log)\s?(in|into)\b/i.test(ev[i].content)) continue;
      const digest = turn.filter((e) => e.type === 'tool').slice(0, 30).map((e) => `- ${e.name} ${JSON.stringify(e.args || {}).slice(0, 120)} -> ${e.status}: ${String(e.result || '').replace(/\s+/g, ' ').slice(0, 140)}`).join('\n');
      cases.push({ key, agentId: a.id, role: a.role, model: a.model, request: String(ev[i].content).slice(0, 2000), answer: final.content.slice(0, 3000), problems, digest, priority: final.rating === 'down' || problems.some((p) => p.startsWith('The user replied')) ? 2 : 1, at: final.ts || 0 });
    }
  }
  return cases.sort((x, y) => y.priority - x.priority || y.at - x.at);
}

// ---- review queue ---------------------------------------------------------------------------------
// Proposed playbook changes the local model judged better but no exact grader proved: they wait here
// (data/review.json) with candidate lessons until someone checks them; nothing in the queue is used.
const REVIEW_FILE = path.join(ROOT, 'data', 'review.json');
export function loadReview() { try { return JSON.parse(fs.readFileSync(REVIEW_FILE, 'utf8')); } catch { return []; } }
export function queueForReview(item) { fs.writeFileSync(REVIEW_FILE, JSON.stringify([item, ...loadReview()].slice(0, 100), null, 1)); }
export function saveReview(list) { fs.writeFileSync(REVIEW_FILE, JSON.stringify(list.slice(0, 100), null, 1)); }
export function removeFromReview(id) { fs.writeFileSync(REVIEW_FILE, JSON.stringify(loadReview().filter((x) => x.id !== id), null, 1)); }

// ---- graded lessons as ground truth -------------------------------------------------------------
// The weekly self-test (selftest.js) grades every lesson exactly. Its failures are improvement cases
// with a real check (re-run that lesson), and any kept change must not break lessons that passed: a
// fix that helps one task while quietly breaking five others is undone.
const SELFTEST_FILE = path.join(ROOT, 'data', 'selftest.json');
const CORE_LESSONS = ['l1-tip', 'l3-loan', 'l5-rent-increase', 'l5-find-in-notes'];
function lastSelfTest() {
  try { return JSON.parse(fs.readFileSync(SELFTEST_FILE, 'utf8')).runs?.[0] || null; } catch { return null; }
}
let lessonTasks = null;
async function lessons() {
  lessonTasks ||= (await import('../scripts/eval/lesson-tasks.mjs')).LESSON_TASKS;
  return lessonTasks;
}
// Runs graded lessons through the test runner; resolves { id: true|false }.
// ALLOW_STALE_SERVER: these checks judge lesson and playbook data on the running server, so newer server code on disk
// doesn't matter (2026-11-15: a merge mid-round made every check return nothing in 1 second).
function runLessons(ids, label) {
  return new Promise((resolve) => {
    if (!ids.length) { resolve({}); return; }
    let out = '';
    const child = spawn(process.execPath, [path.join(ROOT, 'scripts', 'eval', 'run.mjs'), '--set', 'lessons', '--only', ids.join(','), '--label', label], { cwd: ROOT, windowsHide: true, env: { ...process.env, DELETE_ALL: '1', ALLOW_STALE_SERVER: '1', IMPROVER_CHECK: '1' } });
    child.stdout.on('data', (b) => { out += b; });
    child.stderr.on('data', (b) => { out += b; });
    child.on('close', () => resolve(Object.fromEntries([...out.matchAll(/^(PASS|FAIL) (\S+)/gm)].map((m) => [m[2], m[1] === 'PASS']))));
  });
}
// Lessons a change could affect: those a changed playbook would load for, or that share a lesson's
// words, plus a few core ones. Only taught lessons count (scripts/eval/taught.json: passed at least
// once); one that never passed can't regress.
async function affectedLessons(fix, exceptId) {
  const all = await lessons();
  const passed = new Set([...Object.keys(loadTaught()), ...(lastSelfTest()?.passed || [])]);
  // fix.text of a changed playbook is the whole file after the change (applyFix), so its When: line
  // is the original one and the lessons it loads for are re-run.
  const when = fix.type === 'playbook' ? (fix.text.match(/^when:(.*)$/im)?.[1] || '').split(',').map((w) => w.trim().toLowerCase()).filter(Boolean) : [];
  const words = fix.type === 'lesson' ? (fix.text.toLowerCase().match(/[a-z]{5,}/g) || []) : [];
  const related = all.filter((t) => {
    const p = t.task.toLowerCase();
    return when.some((w) => p.includes(w)) || words.filter((w) => p.includes(w)).length >= 3;
  }).map((t) => t.id);
  // At most 4 (2026-11-15, the user: "i don't want hours of tests"): the 3 most related plus one core lesson. 9
  // lessons took over 45 minutes for one fix; a fix only reaches far beyond its related lessons through playbooks,
  // which the related list already covers.
  return [...new Set([...related.slice(0, 3), CORE_LESSONS[0]])].filter((id) => id !== exceptId && passed.has(id)).slice(0, 4);
}
// Failed lessons from the latest weekly self-test, as improvement cases.
async function suiteCases(processed, model) {
  const run = lastSelfTest();
  if (!run?.failed?.length) return [];
  let results = [];
  try {
    const dir = path.join(ROOT, 'data', 'eval');
    const file = fs.readdirSync(dir).filter((f) => f.startsWith(`weekly-${run.date}`)).sort().pop();
    results = JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8')).results || [];
  } catch { /* no saved answers */ }
  const all = await lessons();
  return run.failed.map((id) => {
    const task = all.find((t) => t.id === id);
    const r = results.find((x) => x.id === id) || {};
    if (!task) return null;
    const key = `suite:${run.date}:${id}`;
    if (processed.has(key)) return null;
    return {
      key, suiteId: id, role: task.role, model, request: task.task, answer: String(r.answer || '(no answer)').slice(0, 3000), priority: 3, at: Date.now(),
      problems: (r.checks || []).filter((c) => c.startsWith('FAIL')).map((c) => `Graded check failed: ${c.slice(5)}`),
      digest: (r.toolCalls || []).slice(0, 30).map((c) => `- ${c.name} ${JSON.stringify(c.args || {}).slice(0, 120)}`).join('\n'),
    };
  }).filter(Boolean);
}

async function ask(model, system, user, timeoutMs = 180000) {
  let reply = '';
  await chat({ model, buildMessages: () => [{ role: 'system', content: system }, { role: 'user', content: user }], think: false, signal: AbortSignal.timeout(timeoutMs), onContent: (t) => { reply += t; } });
  return reply.trim();
}

const PROPOSE = `You improve an AI agent's knowledge after a task went wrong. You don't change code: you write ONE lesson or ONE playbook that would make similar future tasks go right. Be concrete and reusable: sources or sites that work, steps in order, checks to do, mistakes to avoid. Never include personal data (names, account numbers, balances, addresses).
General advice does not help (2026-11-13: "always verify prices with tools" and "never guess menu prices" both made the next answer worse). Name the exact site, page or tool and what to do there: which page shows the price, which field or row to read, what to compare before answering, and the one check that would have caught this mistake. If you can't name a site, page or tool from WHAT THE AGENT DID or the request, write a step-by-step check of the answer against the tool results instead.
Reply in exactly one of these forms:
LESSON: <one or two sentences of advice for similar tasks>
or
PLAYBOOK: <kebab-case-name>
# <Title>
<one-line description of when to use it>
When: <4-8 short phrases a request for this would contain, comma separated>

1. <step>
2. <step>
...
or
NONE (if no lesson or playbook would help)`;

function parseProposal(reply) {
  const lesson = reply.match(/^LESSON:\s*(.+)$/m);
  if (lesson) return { type: 'lesson', text: lesson[1].trim().slice(0, 400) };
  const pb = reply.match(/^PLAYBOOK:\s*([a-z0-9-]{3,60})\s*\n([\s\S]+)$/m);
  if (pb && /^#\s+\S/m.test(pb[2]) && /^\s*1\.\s+\S/m.test(pb[2])) return { type: 'playbook', name: pb[1], text: `${pb[2].trim()}\n` };
  return null;
}

function applyFix(fix, c) {
  if (fix.type === 'lesson') {
    // Live while it's being tested (a candidate wouldn't be used); demoted or deleted afterwards
    // unless an exact grader proved it.
    return addLessons([{ text: fix.text, tags: c.request.toLowerCase().match(/[a-z]{4,}/g)?.slice(0, 6) || [] }], 'improver', 'approved').then((ids) => {
      if (!ids.length) throw new Error('an equivalent lesson already exists');
      return { lessonId: ids[0] };
    });
  }
  return (async () => {
    // General playbooks go with Ruvo (playbooks/); ones about this user stay in data/playbooks.
    // Personal additions to a shipped playbook go into a personal copy of it, never the shipped file.
    const personal = isPersonal(fix.text);
    const existing = await playbookPath(fix.name);
    const shippedExisting = existing && path.dirname(existing) === PLAYBOOK_DIR;
    const file = personal && (!existing || shippedExisting) ? path.join(PERSONAL_PLAYBOOK_DIR, `${fix.name}.md`) : existing || path.join(PLAYBOOK_DIR, `${fix.name}.md`);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const previous = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null;
    const base = previous ?? (existing && existing !== file ? fs.readFileSync(existing, 'utf8') : null);
    const date = new Date().toISOString().slice(0, 10);
    // An existing playbook is never replaced, only added to: a test run once replaced the whole
    // travel-deals playbook (and its When: line, so it stopped loading) with a narrow note.
    if (base != null) {
      const steps = fix.text.split('\n').filter((l) => !/^#\s|^when:/i.test(l.trim())).join('\n').trim();
      fix.text = `${base.trimEnd()}\n\n## Learned ${date}\n${steps}\n`;
      fs.writeFileSync(file, fix.text);
    } else {
      fs.writeFileSync(file, `${fix.text.trimEnd()}\n\n<!-- written by the improver on ${date} -->\n`);
    }
    return { file, previous, scope: personal ? 'personal' : 'general' };
  })();
}
async function undoFix(entry) {
  if (entry.type === 'lesson' && entry.undo?.lessonId) await deleteLesson(entry.undo.lessonId).catch(failed('improver:undo-lesson'));
  if (entry.type === 'playbook' && entry.undo?.file) {
    if (entry.undo.previous != null) fs.writeFileSync(entry.undo.file, entry.undo.previous);
    else fs.rmSync(entry.undo.file, { force: true });
  }
}

// One practice run of the request in a sandboxed agent; returns its final answer ('' if none).
async function practice(hub, c) {
  const ws = path.join(ROOT, 'workspaces', 'eval', `improver-${Date.now()}`);
  fs.mkdirSync(ws, { recursive: true });
  // A graded lesson's files (2026-11-15: the dentist lesson practised twice in an empty workspace, 25 minutes each,
  // looking for a notes folder that only its own setup creates).
  if (c.suiteId) { const task = (await lessons().catch(() => [])).find((t) => t.id === c.suiteId); if (task?.setup) await task.setup(ws); }
  const a = hub.createAgent({ name: `Practice: ${c.request.replace(/\s+/g, ' ').slice(0, 40)}`, model: c.model, role: c.role, workspace: ws, sandbox: true, autoApprove: false, think: 'off' });
  try {
    const done = a.waitForIdle();
    a.send(c.request);
    const timer = new Promise((r) => setTimeout(() => { a.stop(); r(null); }, PRACTICE_MS));
    const res = await Promise.race([done, timer]);
    // Whether the practice answer still had values no source backed (agent.js fact check notices).
    practice.unverified = (a.events || []).some((e) => e.type === 'notice' && /^Fact check: (not found|\d+ values? in the answer)/.test(e.content || ''));
    return res?.status === 'idle' ? String(res.answer || '').trim() : '';
  } finally {
    await hub.deleteAgent(a.id).catch(failed('improver:delete-agent'));
    fs.rmSync(ws, { recursive: true, force: true });
  }
}

// Lesson review by the big model (2026-11-15, the user: "make the model smarter"): agents write lessons after tasks,
// but only approved ones reach their prompts, and 223 waited as candidates. Each round the review model reads up to
// 40 of the newest, in batches of 20, and approves the specific, plausible ones; vague advice, wrong facts, duplicates
// and personal data are deleted. Lines it doesn't answer stay candidates.
const TRIAGE = 'You review short lessons an AI agent wrote for itself after tasks. For EACH lesson write exactly one line: "<id> APPROVE" or "<id> REJECT". APPROVE only a lesson that is specific (names a site, page, tool, field, step or check) and plausibly true. REJECT vague advice ("never fabricate", "always verify", "be careful"), anything that looks wrong or contradicts itself, anything that tells the agent to estimate, interpolate, guess or fill in missing numbers (that invents values), a tourism or marketing site treated as an authoritative data source, a rule drawn from one task where the user denied or blocked a tool or command (that was a one-time permission choice, not a fact), security details of their own machine or network (open ports, IPs, device names), a near-duplicate of another lesson in the list, and anything with personal data (names, addresses, account numbers). Write nothing else.';
export function parseTriage(reply, ids) {
  const out = {};
  // Any short run of punctuation or markup between the id and the verdict ("**84efe176**: APPROVE", "84efe176 — REJECT",
  // "`84efe176` -> APPROVE"): one batch of the first review came back with no readable verdicts.
  for (const m of String(reply).replace(/<think>[\s\S]*?<\/think>/g, '').matchAll(/\b([0-9a-f]{8})\b[^\w\n]{0,8}(APPROVE|APPROVED|REJECT|REJECTED)\b/gi)) if (ids.includes(m[1])) out[m[1]] = m[2].toUpperCase().replace(/ED$/, '').replace(/^APPROV$/, 'APPROVE');
  return out;
}
async function triageLessons(model, onEvent = () => {}) {
  const { listLessons, reviewLesson } = await import('./lessons.js');
  const waiting = (await listLessons()).filter((l) => l.status === 'candidate').sort((a, b) => String(b.date || '').localeCompare(String(a.date || ''))).slice(0, 40);
  if (!waiting.length) return;
  let approved = 0, rejected = 0;
  for (let i = 0; i < waiting.length; i += 20) {
    const batch = waiting.slice(i, i + 20);
    const reply = await ask(model, TRIAGE, batch.map((l) => `${l.id}: ${String(l.text).replace(/\s+/g, ' ').slice(0, 400)}`).join('\n'), 600000);
    const verdicts = parseTriage(reply, batch.map((l) => l.id));
    for (const [id, v] of Object.entries(verdicts)) {
      if (v === 'APPROVE') { await setLessonStatus(id, 'approved'); approved++; } else { await reviewLesson(id, 'reject'); rejected++; }
    }
  }
  onEvent(`Lesson review: ${approved} approved, ${rejected} rejected of ${waiting.length} waiting.`);
}

// 2026-11-13 (the user: "now that agent studio has a smarter model, implement RSI that actually makes it better
// at web tasks"): the big review model (settings.reviewModel) writes the fixes and judges the practice runs; the
// everyday model still does the practice run, so a fix is kept only when it helps the model that does the work.
// Before this the 9B proposed, ran and judged its own fixes: 2 of 48 kept live (11 waited for review).
export function teacherModel(fallback) {
  try { return JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'settings.json'), 'utf8')).reviewModel || fallback; } catch { return fallback; }
}

// Real runs whose answer the big model's review found problems with (data/review-log.jsonl, expertcheck.js
// logReview): web tasks run from the phone or ask.mjs never show up as thumbs-down, but the review saw them.
export function reviewCases(processed = new Set(), model, file = path.join(ROOT, 'data', 'review-log.jsonl')) {
  let lines = [];
  try { lines = fs.readFileSync(file, 'utf8').trim().split('\n'); } catch { return []; }
  const since = Date.now() - 14 * 86400000, out = [], seen = new Set();
  for (const l of lines.reverse()) {
    let e; try { e = JSON.parse(l); } catch { continue; }
    const found = (e.found || []).map((f) => (typeof f === 'string' ? f : f.claim ? `${f.claim}: ${f.actual || f.note || ''}` : JSON.stringify(f)).slice(0, 240));
    const key = `review:${e.at}`;
    if (!found.length || !e.request || Date.parse(e.at) < since || processed.has(key) || seen.has(e.request)) continue;
    if (/\bmy (account|accounts|bank|email|inbox|mail|balance|balances|transactions|statements?)\b|\b(sign|log)\s?(in|into)\b/i.test(e.request)) continue;
    seen.add(e.request);
    out.push({ key, model, request: String(e.request).slice(0, 2000), answer: String(e.answer || '').slice(0, 3000), problems: found.slice(0, 4).map((f) => `The expert review found: ${f}`), digest: '', priority: 2, at: Date.parse(e.at) });
  }
  return out;
}

const JUDGE = 'You judge two answers to the same request. Prefer the answer that does what the user asked, with correct and specific information, and that avoids the problems listed. Ignore length and style. Reply with exactly one of: 1, 2, SAME.';
async function judge(model, c, newAnswer) {
  const swap = crypto.randomInt(2) === 1; // random order, so position doesn't decide
  const [first, second] = swap ? [newAnswer, c.answer] : [c.answer, newAnswer];
  const reply = await ask(model, JUDGE, `REQUEST:\n${c.request}\n\nPROBLEMS WITH THE EARLIER ANSWER:\n${c.problems.join('\n')}\n\nANSWER 1:\n${first.slice(0, 3000)}\n\nANSWER 2:\n${second.slice(0, 3000)}`);
  const pick = reply.match(/\b(1|2|SAME)\b/i)?.[1]?.toUpperCase();
  if (!pick || pick === 'SAME') return 'same';
  return (pick === '2') !== swap ? 'better' : 'worse';
}

let running = false;
// Whether a round is going: the benchmark runner waits for it, since a round holds the model engine (2026-11-17: a
// coder benchmark started at 02:15 made no edits in 15 minutes while the nightly round practised).
export const improverRunning = () => running;
// One improvement run. onEvent(text) reports progress; returns the log entries made.
export async function improveOnce({ hub, agents, onEvent = () => {} }) {
  if (running) throw new Error('An improvement run is already going.');
  running = true;
  const state = loadImprovements();
  const processed = new Set(state.processed);
  const made = [];
  try {
    // Graded lessons that failed the weekly self-test come first: they have an exact check.
    const model = [...agents.values()].map((a) => a.model).filter(Boolean)[0]
      || preferredLocalModel(await listModels().catch(failed('improver:models', [])), 'Qwen3.5-9B-IQ4_XS') || 'Qwen3.5-9B-IQ4_XS';
    const teacher = teacherModel(model);
    if (teacher !== model) await triageLessons(teacher, onEvent).catch((e) => onEvent(`Lesson review skipped: ${e.message.slice(0, 120)}`));
    const cases = [...await suiteCases(processed, model).catch(failed('improver:suite-cases', [])), ...findCases(agents, processed), ...reviewCases(processed, model)].slice(0, MAX_CASES);
    if (!cases.length) { onEvent('Nothing to improve: no recent task went wrong.'); return made; }
    for (const c of cases) {
      state.processed.push(c.key);
      const entry = { id: crypto.randomBytes(3).toString('hex'), key: c.key, at: new Date().toISOString(), request: c.request.slice(0, 160), problems: c.problems.slice(0, 3) };
      try {
        onEvent(`Looking at: "${entry.request.slice(0, 80)}"`);
        const reply = await ask(teacher, PROPOSE, `REQUEST:\n${c.request}\n\nWHAT THE AGENT DID:\n${c.digest || '(no tools used)'}\n\nANSWER:\n${c.answer}\n\nWHAT WENT WRONG:\n${c.problems.join('\n')}\n\nEXISTING PLAYBOOKS (rewrite one by using its name, or add a new one):\n${(await listPlaybooks()).map((p) => `- ${p.name}: ${p.description}`).join('\n')}`);
        const fix = parseProposal(reply);
        if (!fix) { entry.outcome = 'no fix proposed'; continue; }
        Object.assign(entry, { type: fix.type, name: fix.name, text: fix.text.slice(0, 1500) });
        entry.undo = await applyFix(fix, c);
        onEvent(`Testing a ${fix.type}${fix.name ? ` (${fix.name})` : ''}${c.suiteId ? ` on lesson ${c.suiteId}` : ' with a practice run'}…`);
        if (c.suiteId) {
          // A failed lesson is checked by its own grader, not by a judge.
          const r = await runLessons([c.suiteId], `improver-${entry.id}`);
          entry.verdict = r[c.suiteId] ? 'better' : 'same';
        } else {
          const newAnswer = await practice(hub, c);
          entry.verdict = newAnswer ? await judge(teacher, c, newAnswer) : 'practice run failed';
          // The big model judges twice, each time in a fresh random order: one lucky ordering isn't enough.
          if (entry.verdict === 'better' && teacher !== c.model) {
            entry.secondVerdict = await judge(teacher, c, newAnswer);
            entry.bigJudged = entry.secondVerdict === 'better' && !practice.unverified;
            if (practice.unverified) entry.unverified = true;
          }
        }
        // Nothing learned may break what was learned before.
        if (entry.verdict === 'better') {
          const ids = await affectedLessons(fix, c.suiteId);
          onEvent(`Checking that ${ids.length} lessons that passed still pass…`);
          const r = await runLessons(ids, `improver-check-${entry.id}`);
          const broke = ids.filter((id) => r[id] === false);
          if (broke.length) { entry.verdict = 'regression'; entry.broke = broke; }
          // 2026-11-13: the check printed no result (run.mjs refused: the server ran older code than the files)
          // and that read as "nothing broke". A lesson that wasn't checked is not a pass: nothing goes live.
          const unchecked = ids.filter((id) => !(id in r));
          if (!broke.length && unchecked.length) {
            entry.unchecked = unchecked;
            entry.bigJudged = false;
            if (c.suiteId) entry.verdict = 'unchecked';
          }
        }
        entry.kept = entry.verdict === 'better';
        // Only a fix an exact grader proved goes live. One the local model merely judged better waits
        // for review: the 9B grading its own work isn't proof (the user doesn't want flawed lessons).
        // 2026-11-13: one the big model judged better twice (blind, random order), whose practice answer had no
        // unbacked values, and that broke no passing lesson, goes live; it is marked so it can be undone.
        if (entry.kept && !c.suiteId && entry.bigJudged) entry.auto = true;
        else if (entry.kept && !c.suiteId) {
          entry.kept = false;
          entry.queued = true;
          if (fix.type === 'lesson') await setLessonStatus(entry.undo.lessonId, 'candidate');
          else { await undoFix(entry); queueForReview({ id: entry.id, type: 'playbook', name: fix.name, text: entry.text, request: c.request.slice(0, 300), problems: c.problems.slice(0, 3), date: entry.at.slice(0, 10) }); }
        }
        if (!entry.kept && !entry.queued) await undoFix(entry);
        entry.outcome = entry.queued ? `waiting for review: the practice answer looked better${entry.unchecked ? `, but ${entry.unchecked.length} lessons it could affect couldn't be checked` : entry.unverified ? ', but it still had values no source backed' : entry.secondVerdict && entry.secondVerdict !== 'better' ? `, but the big model's second blind judgment said "${entry.secondVerdict}"` : ' and nothing broke, but no big review model judged it (only the everyday model)'}`
          : entry.kept && entry.auto ? 'kept: the big model judged the practice answer better twice (blind), it had no unbacked values, and the lessons it could affect still pass'
          : entry.kept ? `kept: lesson ${c.suiteId} now passes, and the lessons it could affect still pass`
          : `undone: ${entry.verdict === 'regression' ? `it broke ${entry.broke.join(', ')}` : entry.verdict === 'practice run failed' ? 'the practice run didn\'t finish' : c.suiteId ? `lesson ${c.suiteId} still fails` : `the practice answer was ${entry.verdict === 'same' ? 'no better' : 'worse'}`}`;
        // A practice run that ran out of time says nothing about the fix: the task gets one more try
        // on a later run.
        if (entry.verdict === 'practice run failed') {
          state.retries ||= {};
          state.retries[c.key] = (state.retries[c.key] || 0) + 1;
          if (state.retries[c.key] < 2) state.processed = state.processed.filter((k) => k !== c.key);
        }
      } catch (e) {
        entry.outcome = `skipped: ${e.message.slice(0, 160)}`;
        if (entry.undo) await undoFix(entry).catch(failed('improver:undo-fix'));
      } finally {
        if (escalate(c, entry)) entry.outcome += '; passed on for a code fix';
        state.log.unshift(entry);
        made.push(entry);
        save(state);
        onEvent(`${entry.type || 'case'}: ${entry.outcome}`);
      }
    }
    return made;
  } finally { running = false; }
}

// Undo a kept improvement from the log.
export async function undoImprovement(id) {
  const s = loadImprovements();
  const e = s.log.find((x) => x.id === id);
  if (!e || !e.kept) return s;
  await undoFix(e);
  e.kept = false;
  e.outcome = 'undone by the user';
  save(s);
  return s;
}

// Nightly at 03:00 when no agent is working (and the user hasn't turned it off).
export function startImprover(opts) {
  let lastDay = '';
  setInterval(() => {
    const now = new Date();
    const day = now.toISOString().slice(0, 10);
    // 1-5 AM, not only the 3 o'clock hour: one busy or asleep hour skipped the night (one run between 2026-11-03 and 11-13).
    if (now.getHours() < 1 || now.getHours() > 5 || lastDay === day || !loadImprovements().enabled) return;
    if ([...opts.agents.values()].some((a) => a.status === 'running' || a.status === 'waiting')) return;
    if (isGaming()) return; // a game is running: no model work until it closes
    lastDay = day;
    improveOnce(opts).catch((e) => console.error(`Improver: ${e.message}`));
  }, 5 * 60 * 1000).unref();
}
