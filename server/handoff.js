// What a helper agent (delegate) hands back, checked in code before its parent relies on it: a helper's own "done" is a
// claim. The state is done, partial or failed; every note says what was seen, so the parent can do the missing part.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { outputWithoutRun } from './answerchecks.js';

// Files the report says it made: "Saved to `out/report.md`", "- created src/a.js". Files it only read or plans to make aren't claims.
const MADE = /\b(created|saved|wrote|written|generated|exported|updated|edited|modified|added)\b/i;
const NOT_MADE = /\b(not|never|couldn't|could not|can't|cannot|unable|failed|would|will|should|to be|need(s|ed)? to|if|already|deleted|removed)\b/i;
const NAMED = /(?:^|[\s`'"(\[])((?:[A-Za-z]:[\\/]|\.{0,2}[\\/])?[\w@.-]+(?:[\\/][\w@ .-]+)*\.(?:md|txt|csv|json|js|mjs|ts|tsx|jsx|py|html|css|docx|xlsx|pdf|pptx|png|svg|yml|yaml|toml|sql|sh|ps1|rs|go))(?=$|[\s`'"),:;\]]|\.(?:\s|$))/g;
export function claimedFiles(answer) {
  const out = new Set();
  for (const line of String(answer || '').replace(/```[\s\S]*?```/g, ' ').split(/\n|(?<=[.!?])\s+(?=[A-Z])/)) {
    if (!MADE.test(line) || NOT_MADE.test(line) || /https?:\/\//.test(line)) continue;
    for (const m of line.matchAll(NAMED)) out.add(m[1].trim());
  }
  return [...out].slice(0, 20);
}
const GAVE_UP = /^\W*(i('m| am)? (sorry|unable)|i (couldn't|could not|can't|cannot|was(n't| not) able|did(n't| not) (find|finish|complete|manage))|unfortunately|no answer|the task (could not|couldn't|was not))\b/i;
// status: how the helper stopped; root: the folder its files are in; events: its tool calls; msgs: its conversation.
export function checkHandoff({ status = 'idle', answer = '', error = '', events = [], msgs = [], files = [], root = '', aborted = false } = {}) {
  const text = String(answer || '').trim(), empty = !text || text === '(no answer)', notes = [];
  const calls = events.filter((e) => e.type === 'tool'), bad = calls.filter((e) => ['error', 'denied', 'interrupted'].includes(e.status));
  if (aborted) return { state: 'failed', notes: ['it was stopped before it finished'] };
  if (status === 'error') return { state: 'failed', notes: [`it stopped on an error${error ? `: ${String(error).slice(0, 160)}` : ''}`] };
  if (empty) return { state: 'failed', notes: ['it gave no report'] };
  const missing = root ? claimedFiles(text).filter((f) => {
    const abs = path.resolve(root, f), base = path.basename(f).toLowerCase();
    // Named without its folder: the files it is known to have written say where it is.
    return !fs.existsSync(abs) && !files.some((x) => path.basename(String(x.path || x.display || x)).toLowerCase() === base && fs.existsSync(path.resolve(root, String(x.path || x.display || x))));
  }) : [];
  if (missing.length) notes.push(`it says it made ${missing.join(', ')}, but ${missing.length > 1 ? 'they aren\'t' : 'it isn\'t'} there`);
  if (msgs.length && outputWithoutRun(text, msgs)) notes.push('it reports program output, but ran no program');
  if (calls.length && bad.length === calls.length) notes.push(`none of its ${calls.length} tool call${calls.length > 1 ? 's' : ''} worked`);
  if (sentNothing(text, calls)) notes.push('it says it sent a message, but nothing was sent');
  if (GAVE_UP.test(text)) notes.push('it says it couldn\'t do all of it');
  return { state: notes.length ? 'partial' : 'done', notes };
}
// A call cut off by a restart. Looking something up again is harmless; an action may already have gone through, so whether it
// did is looked at first: "run it again if you still need it" could send an email or an order twice.
const LOOKS = /^(web_search|fetch_url|research|read_|list_dir|search_|lookup|recall|browser_(open|read|look|data|scroll|back)|desktop_(windows|read|look)|weather|dates|money|units|places|directions|itinerary|day_trip|travel_agent|deal_search|job_search|security|pc_health|model_scout|update_plan|task_trace|more_tools|wait|ask_user)/;
const WHERE = { email: 'the Sent folder', fill_form: 'the page and any confirmation email', browser_click: 'the page as it is now', browser_type: 'the page as it is now', browser_upload: 'the page as it is now', run_command: 'what the command would have changed', run_python: 'the files it would have written', write_file: 'the file', edit_file: 'the file', create_document: 'the file', transactions: 'the saved entries', records: 'the saved records', schedule: 'the list of schedules', watch_price: 'the list of watches', delegate: 'the files in the workspace' };
export function cutOffNote(name, { waiting = false } = {}) {
  if (waiting) return 'Not run: Ruvo restarted while this was still waiting for the user\'s OK. Ask again if it is still needed.';
  if (LOOKS.test(String(name))) return 'Interrupted: Ruvo restarted before this call finished. Run it again if you still need it.';
  return `Outcome unknown: Ruvo restarted during this action, so it may or may not have happened. First check ${WHERE[name] || 'whether it happened'}. Repeat it only if that shows it did not; if you can't tell, say so to the user instead of repeating it.`;
}
// What a helper did that isn't a file, from Ruvo's own record of its calls: its parent only had the helper's story, and could
// send the same email again. Money and personal records are named without their content (the parent may be a cloud model).
const ACTS = { email: ['send', 'draft', 'archive', 'move', 'label'], schedule: ['add', 'create', 'update', 'remove'], watch_price: ['add', 'remove'], records: ['add', 'update', 'remove'], transactions: ['import', 'add', 'update', 'remove'], fill_form: null };
const HIDE = /^(records|transactions)$/;
export function receipts(events = []) {
  const out = [];
  for (const e of events) {
    if (e?.type !== 'tool' || !Object.hasOwn(ACTS, e.name)) continue;
    const action = String(e.args?.action || '').toLowerCase();
    if (ACTS[e.name] && !ACTS[e.name].includes(action)) continue;
    const what = `${e.name}${action ? ` ${action}` : ''}`, said = String(e.result || '').split('\n')[0].replace(/\s+/g, ' ').trim().slice(0, 120);
    if (e.status === 'done') out.push(`${what}: done${said && !HIDE.test(e.name) ? ` (${said})` : ''}`);
    else if (['running', 'interrupted'].includes(e.status) && !e.neverRan) out.push(`${what}: outcome unknown, check before repeating it`);
  }
  return [...new Set(out)].slice(0, 12);
}
export const receiptLines = (events) => { const r = receipts(events); return r.length ? `\n\nAlready done by this helper, from Ruvo's record (don't do it again):\n${r.map((x) => `- ${x}`).join('\n')}` : ''; };
// "I sent the email" with no email sent, by a tool or by a click in the browser.
const SENT = /\b(?:i(?:'ve| have)?|email (?:was|has been)|message (?:was|has been)) (?:successfully |already )?(?:sent|emailed)\b/i;
const sentNothing = (text, calls) => SENT.test(text.replace(/```[\s\S]*?```|"[^"\n]*"|^\s*>.*$/gm, ' ')) && !calls.some((e) => e.status === 'done' && ((e.name === 'email' && e.args?.action === 'send') || !Object.hasOwn(ACTS, e.name) && /click|key|type|send|command|python|delegate|desktop|mcp/i.test(e.name)));
// What the user sees under an answer that did something: saved files and actions from the record, and what the answer claims
// that the record doesn't bear out. Null for a turn that only looked things up (its sources are listed already).
const WROTE = /^(write_file|edit_file|create_document)$/;
export function turnReceipt({ answer = '', events = [], msgs = [], files = [], root = '' } = {}) {
  const calls = events.filter((e) => e?.type === 'tool');
  if (!calls.length && !claimedFiles(answer).length) return null;
  const problems = checkHandoff({ answer, events, msgs, files, root }).notes.filter((n) => !/couldn't do all of it|gave no report/.test(n));
  const saved = [...new Set(calls.filter((e) => WROTE.test(e.name) && e.status === 'done').map((e) => String(e.args?.path || e.args?.file || e.args?.filename || '')).filter(Boolean))];
  const there = saved.filter((f) => { try { return fs.statSync(path.resolve(root || '.', f)).size > 0; } catch { return false; /* not there: said below */ } });
  const did = receipts(events);
  if (!there.length && !did.length && !problems.length) return null;
  const short = [there.length ? `${there.length} file${there.length > 1 ? 's' : ''} saved and there` : '', did.length ? `${did.length} action${did.length > 1 ? 's' : ''} recorded` : ''].filter(Boolean).join(', ');
  return { ok: !problems.length && !did.some((d) => /outcome unknown/.test(d)),
    content: `Checked by Ruvo: ${[short, ...problems].filter(Boolean).join('; ')}`,
    details: [...there.map((f) => `Saved: ${f}`), ...did.map((d) => `Done: ${d}`), ...problems.map((p) => `Not borne out: ${p}`)].join('\n') };
}
// The public pages a helper really read back its parent's answer too: without them the parent looked the same facts up again
// (nine more steps for one Node.js version, 2026-12-23). The helper's own words are no evidence, and neither its files, mail,
// money nor signed-in pages are passed up (the parent may be a cloud model where the helper is a local one).
const PUBLIC = /^(web_search|fetch_url|research|lookup|deal_search|job_search|weather)\s/;
export const sharedEvidence = (evidence = [], have = []) => evidence.filter((e) => typeof e === 'string' && PUBLIC.test(e) && !/^[^\n]*\n\s*(Error:|Not run:)/.test(e) && !have.includes(e)).slice(-25);
// After a restart. What the agent had read is still in its saved steps, but the fact check's own list was gone, so every fact was
// looked up a second time (2026-12-23). Same form as the live list (agent.js).
export const evidenceFrom = (events = []) => events.filter((e) => e?.type === 'tool' && e.status === 'done' && e.result).slice(-150)
  .map((e) => `${e.name} ${JSON.stringify(e.args || {}).slice(0, 2000)}\n${e.name === 'read_file' ? String(e.result).replace(/^\s*\d+\| /gm, '') : e.result}`);
export function resumeNote({ plan = [], events = [], files = [] } = {}) {
  const mark = { done: 'x', in_progress: '>' }, did = receipts(events), made = [...new Set(files.map((f) => f.display || f.path).filter(Boolean))].slice(0, 12);
  return ['[Ruvo] Ruvo restarted while you were working on this task. Continue from where you left off; do not redo finished work.',
    plan.length ? `Your plan ([x] done, [>] was under way):\n${plan.map((s) => `- [${mark[s.status] || ' '}] ${s.step}`).join('\n')}` : '',
    did.length ? `Already done, from Ruvo's record:\n${did.map((x) => `- ${x}`).join('\n')}` : '',
    made.length ? `Files you have written: ${made.join(', ')}` : ''].filter(Boolean).join('\n');
}
// How each helper did, as Ruvo checked it (never as the helper told it): which model, what kind of work, no task text. A coder's fast
// helper model that failed at least half of its last eight tasks of a kind is passed over for the full one; with fewer than eight
// on record nothing changes (2026-12-24: only 8 helper runs of any kind were on record).
const RESULTS = () => path.join(process.env.AGENT_STUDIO_DATA || path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'data'), 'helper-results.json');
export function helperResults(file = RESULTS()) { try { const r = JSON.parse(fs.readFileSync(file, 'utf8')); return Array.isArray(r) ? r : []; } catch { return []; } } // none yet, or unreadable: no opinion
export function noteHelper({ model, role, state, seconds }, file = RESULTS()) {
  if (!file || !model || !state) return;
  try { fs.writeFileSync(`${file}.tmp`, JSON.stringify([...helperResults(file), { at: new Date().toISOString(), model, role, state, seconds: Math.round(seconds) || 0 }].slice(-500))); fs.renameSync(`${file}.tmp`, file); } catch { /* a missing note never stops the work */ }
}
export function betterHelper(fast, full, role, results = helperResults()) {
  const last = results.filter((r) => r.model === fast && r.role === role).slice(-8);
  return fast !== full && last.length === 8 && last.filter((r) => r.state === 'failed').length >= 4 ? full : fast;
}
// Helpers were used 6 times in 1,133 saved requests while long histories were condensed about 860 times, 179 of the 185 worst by
// general agents reading pages (2026-12-24). Told once, right when their memory filled up from reading: that is when a clean
// one pays. Not while they work on a page themselves (a form, a booking), and never to a helper.
export function helperTip({ parentId = null, role = 'general', events = [] } = {}) {
  if (parentId || !['general', 'researcher'].includes(role)) return '';
  const names = events.filter((e) => e?.type === 'tool').map((e) => e.name), n = (...x) => names.filter((k) => x.includes(k)).length;
  if (n('delegate') || n('browser_click', 'browser_type', 'fill_form', 'browser_upload', 'desktop_click', 'desktop_type') > 2) return '';
  const read = n('web_search', 'fetch_url', 'research', 'lookup', 'read_document');
  if (read < 6 || read < names.length / 2) return '';
  return '[Ruvo] Your memory filled up from the pages you read. If separate things are still to be looked up, give each one to a helper with delegate (role "researcher"): it reads the pages in its own memory and you get only its report, checked. Say in task what to find, what you already know, and to give the links. If you have enough already, answer now instead.';
}
const WORDS = { done: 'finished', partial: 'finished only PART of it', failed: 'FAILED' };
export const handoffLine = (name, { state, notes }) => `Helper "${name}" ${WORDS[state]}.${notes.length ? ` Checked by Ruvo: ${notes.join('; ')}. Don't pass this on as done: do the missing part yourself or say it is missing.` : ''}`;
// A helper that failed gets one more try with what went wrong; not one the user stopped, and not one that already changed
// files or acted (its work would be done twice).
export const worthRetry = (check, { aborted = false, files = [], events = [] } = {}) => check.state === 'failed' && !aborted && !files.length && !events.some((e) => e.type === 'tool' && e.status === 'done' && !/^(web_search|fetch_url|research|read_|list_|search_|lookup|recall|browser_(open|read|look|data|scroll|back)|weather|dates|money|units|places|directions|deal_search|job_search|update_plan|task_trace)/.test(e.name));
export const retryTask = (task, check) => `${task}\n\n(An earlier helper tried this and failed: ${check.notes.join('; ')}. Take the most direct way, and end with a written report even if part of it can't be done.)`;
