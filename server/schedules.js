// Schedules: reminders ("remind me Friday at 5 to call the dentist") and recurring agent tasks
// ("every weekday at 7 give me my briefing"). Without them nothing happened unless the user asked;
// in the life-tasks review (docs/life-tasks.md) that blocked 18 of 120 tasks. Times are parsed here
// from the user's words, not by the model (it mangled dates in testing). Local time of this PC.
// Stored in data/schedules.json.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { preferredLocalModel } from './modelpick.js';
import { normalizeDate } from './records.js';
import { readJsonForUpdate, writeFileAtomic } from './savefile.js';

const FILE = path.join(process.env.AGENT_STUDIO_DATA || path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'data'), 'schedules.json');
const DAY_NAMES = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];

export function loadSchedules() {
  try { return JSON.parse(fs.readFileSync(FILE, 'utf8')); } catch { return []; }
}
// For a change: a file that can't be read is an error here. Read as empty, the next save would have wiped every schedule.
const forChange = () => readJsonForUpdate(FILE, []);
const saveSchedules = (list) => writeFileAtomic(FILE, JSON.stringify(list, null, 1));

// "7", "7am", "7:30 pm", "19:30", "noon" -> "HH:MM" (or null).
function parseTime(s) {
  if (/\bnoon\b/.test(s)) return '12:00';
  if (/\bmidnight\b/.test(s)) return '00:00';
  // Right after "at" first, then "8:20", then "8pm". A bare number elsewhere isn't a time ("the
  // 12th", "every 6 hours", the 22 in 2027-01-22).
  const ampm = '(a\\.?m\\.?|p\\.?m\\.?)';
  const m = s.match(new RegExp(`\\bat\\s+(\\d{1,2})(?::(\\d{2}))?\\s*${ampm}?(?=\\s|$)`))
    || s.match(new RegExp(`(?:^|\\s)(\\d{1,2}):(\\d{2})\\s*${ampm}?(?=\\s|$)`))
    || s.match(new RegExp(`(?:^|\\s)(\\d{1,2})()\\s*${ampm}(?=\\s|$)`));
  if (!m) return null;
  let h = Number(m[1]);
  const min = Number(m[2] || 0);
  const ap = (m[3] || '').replace(/\./g, '');
  if (ap === 'pm' && h < 12) h += 12;
  if (ap === 'am' && h === 12) h = 0;
  if (h > 23 || min > 59) return null;
  return `${String(h).padStart(2, '0')}:${String(min).padStart(2, '0')}`;
}

const pad = (n) => String(n).padStart(2, '0');
const localIso = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

// Words -> { type, time, days, dom, monthDay, date, minutes, label }. Throws with examples when it
// can't tell.
export function parseWhen(text, now = new Date()) {
  const s = ` ${String(text || '').toLowerCase().replace(/[,.;]/g, ' ').replace(/\s+/g, ' ').trim()} `;
  const defaultTime = /morning/.test(s) ? '07:00' : /evening/.test(s) ? '18:00' : /\b(to)?night\b/.test(s) ? '21:00' : /afternoon/.test(s) ? '13:00' : '08:00';
  const time = parseTime(s.replace(/\b(1st|2nd|3rd|\d+th)\b/g, ' ')) || defaultTime;

  let m = s.match(/\bin (\d+) (minute|min|hour|hr|day|week)s?\b/);
  if (m) {
    const mins = Number(m[1]) * { minute: 1, min: 1, hour: 60, hr: 60, day: 1440, week: 10080 }[m[2]];
    const at = new Date(now.getTime() + mins * 60000);
    return { type: 'once', at: at.toISOString(), label: `once, ${at.toLocaleString()}` };
  }
  m = s.match(/\bevery (\d+) (minute|min|hour|hr)s?\b/);
  if (m) {
    const minutes = Number(m[1]) * (/^h/.test(m[2]) ? 60 : 1);
    if (minutes < 15) throw new Error('The shortest repeat is every 15 minutes.');
    return { type: 'interval', minutes, label: `every ${minutes % 60 ? `${minutes} minutes` : `${minutes / 60} hour${minutes === 60 ? '' : 's'}`}` };
  }
  if (/\b(every ?day|daily|each day|every (morning|evening|night|afternoon))\b/.test(s)) return { type: 'daily', time, label: `every day at ${time}` };
  if (/\bweekdays?\b|every weekday|mondays? (through|to|-) fridays?/.test(s)) return { type: 'weekly', days: [1, 2, 3, 4, 5], time, label: `weekdays at ${time}` };
  if (/\bweekends?\b/.test(s)) return { type: 'weekly', days: [0, 6], time, label: `weekends at ${time}` };
  const named = DAY_NAMES.map((d, i) => (new RegExp(`\\b${d.slice(0, 3)}(${d.slice(3)})?s?\\b`).test(s) ? i : -1)).filter((i) => i >= 0);
  if (named.length && /\b(every|each|on|weekly)\b|days?s\b|\w+days\b/.test(s) && !/\b(this|next|tomorrow)\b/.test(s)) {
    return { type: 'weekly', days: named, time, label: `every ${named.map((i) => DAY_NAMES[i][0].toUpperCase() + DAY_NAMES[i].slice(1)).join(', ')} at ${time}` };
  }
  m = s.match(/\b(?:every month|monthly|each month|of (?:every|each) month)\b/);
  if (m) {
    const dom = Number(s.match(/\b(\d{1,2})(?:st|nd|rd|th)\b/)?.[1] || s.match(/\bon the (\d{1,2})\b/)?.[1] || 1);
    if (dom < 1 || dom > 31) throw new Error('Give a day of the month from 1 to 31.');
    return { type: 'monthly', dom, time, label: `monthly on day ${dom} at ${time}` };
  }
  if (/\b(every year|yearly|annually|each year)\b/.test(s)) {
    const date = normalizeDate(s.replace(/\b(every year|yearly|annually|each year|on|at \S+( [ap]m)?|\d{1,2}:\d{2}( [ap]m)?)\b/g, ' ').trim());
    if (!date) throw new Error('Say which date, e.g. "every year on June 5".');
    return { type: 'yearly', monthDay: date.slice(5), time, label: `every year on ${date.slice(5)} at ${time}` };
  }
  // One time: today / tomorrow / a weekday / a date, at a time.
  let day = null;
  if (/\btomorrow\b/.test(s)) { day = new Date(now); day.setDate(day.getDate() + 1); }
  else if (/\btoday|tonight|this (morning|afternoon|evening)\b/.test(s)) day = new Date(now);
  else if (named.length) {
    day = new Date(now);
    const add = (named[0] - day.getDay() + 7) % 7 || 7;
    day.setDate(day.getDate() + add);
  } else {
    const dateWords = s.replace(/\b(on|at|remind me|by)\b/g, ' ').replace(/\b\d{1,2}(:\d{2})?\s*(a\.?m\.?|p\.?m\.?)/g, ' ').replace(/\b\d{1,2}:\d{2}\b/g, ' ').replace(/\s+/g, ' ').trim();
    const date = normalizeDate(dateWords);
    if (date) day = new Date(`${date}T00:00:00`);
  }
  if (!day && parseTime(s)) {
    day = new Date(now);
    const [h, mi] = time.split(':').map(Number);
    if (h * 60 + mi <= now.getHours() * 60 + now.getMinutes()) day.setDate(day.getDate() + 1);
  }
  if (!day) throw new Error(`Couldn't tell when from "${String(text).trim()}". Examples: "every day at 7am", "weekdays at 8:30", "every Friday at 5pm", "monthly on the 1st at 9am", "every year on June 5", "tomorrow at 9am", "on 2027-01-22 at 08:20", "in 2 hours", "every 6 hours".`);
  const [h, mi] = time.split(':').map(Number);
  day.setHours(h, mi, 0, 0);
  return { type: 'once', at: day.toISOString(), label: `once, ${day.toLocaleString()}` };
}

// The first run strictly after `after`.
export function nextRun(spec, after = new Date()) {
  const at = (d, time) => { const [h, mi] = time.split(':').map(Number); const x = new Date(d); x.setHours(h, mi, 0, 0); return x; };
  if (spec.type === 'once') { const t = new Date(spec.at); return t > after ? t : null; }
  if (spec.type === 'interval') return new Date(after.getTime() + spec.minutes * 60000);
  for (let i = 0; i < 400; i++) {
    const d = new Date(after);
    d.setDate(d.getDate() + i);
    const t = at(d, spec.time);
    if (t <= after) continue;
    if (spec.type === 'daily') return t;
    if (spec.type === 'weekly' && spec.days.includes(t.getDay())) return t;
    if (spec.type === 'monthly') {
      const last = new Date(t.getFullYear(), t.getMonth() + 1, 0).getDate();
      if (t.getDate() === Math.min(spec.dom, last)) return t; // the 31st runs on the 30th in short months
    }
    if (spec.type === 'yearly' && localIso(t).slice(5) === spec.monthDay) return t;
  }
  return null;
}

export function addSchedule({ kind, title, text, when, agentId, role }) {
  kind = kind === 'task' ? 'task' : 'reminder';
  title = String(title || '').replace(/\s+/g, ' ').trim().slice(0, 80);
  text = String(text || '').trim().slice(0, 2000);
  if (!title) throw new Error('Give a short title (e.g. "Morning briefing", "Call the dentist").');
  if (kind === 'task' && !text) throw new Error('Give the task the agent should do each time.');
  const spec = parseWhen(when);
  const next = nextRun(spec);
  if (!next) throw new Error('That time has already passed.');
  const list = forChange();
  const s = { id: crypto.randomBytes(3).toString('hex'), kind, title, text, when: String(when).trim(), spec, next: next.toISOString(), agentId: agentId || null, role: role || null, created: new Date().toISOString(), runs: 0 };
  list.push(s);
  saveSchedules(list);
  return s;
}

export function updateSchedule(id, patch) {
  const list = forChange();
  const i = list.findIndex((x) => x.id === id);
  if (i < 0) return null;
  list[i] = { ...list[i], ...patch };
  saveSchedules(list);
  return list[i];
}

// Paused, a schedule stays in the list and nothing of it runs; turned on again, it goes on from its next time (runs missed
// meanwhile are not made up). null: no such schedule. A one-time schedule whose time passed can't be turned on again.
export function pauseSchedule(id, paused, now = new Date()) {
  const s = loadSchedules().find((x) => x.id === id);
  if (!s) return null;
  if (paused) return updateSchedule(id, { paused: true });
  const next = nextRun(s.spec, now);
  if (!next) throw new Error(`The time of "${s.title}" has passed. Add it again with a new time.`);
  return updateSchedule(id, { paused: false, next: next.toISOString() });
}

export function removeSchedule(id) {
  const list = forChange();
  const kept = list.filter((x) => x.id !== id);
  if (kept.length === list.length) return null;
  saveSchedules(kept);
  return list.find((x) => x.id === id);
}

export function describeSchedule(s) {
  return `- [${s.id}] ${s.kind === 'task' ? 'task' : 'reminder'}: ${s.title} (${s.spec.label}; ${s.paused ? 'paused' : `next ${s.next ? new Date(s.next).toLocaleString() : 'none'}`})${s.kind === 'task' ? `: ${s.text.slice(0, 120)}` : s.text ? `: ${s.text.slice(0, 120)}` : ''}`;
}

// Resolves which model a scheduled task should run on without clearing prior output when a pinned
// cloud model is unavailable (e.g., signed out of ChatGPT). New unpinned schedules fall back local-first.
export function resolveScheduledRun({ schedule, agentModel = '', fallbackModel = '', cloudBlock = () => '', models = [], tiers = {} } = {}) {
  const title = schedule?.title || 'Scheduled task';
  const pinned = String(agentModel || schedule?.model || '').trim();
  if (pinned) {
    if (/^cloud:/i.test(pinned)) {
      const reason = String(cloudBlock(pinned) || '').trim();
      if (reason) {
        return {
          ok: false,
          model: pinned,
          reason,
          error: `Scheduled task "${title}" did not run because its model (${pinned}) is unavailable: ${reason} Sign in again in Settings → Cloud models, or switch this agent's model (for example to Best available or a local model).`,
        };
      }
    }
    return { ok: true, model: pinned };
  }
  const candidate = String(fallbackModel || '').trim();
  if (candidate && (!/^cloud:/i.test(candidate) || !cloudBlock(candidate))) {
    return { ok: true, model: candidate };
  }
  const local = preferredLocalModel(models, tiers?.everyday);
  if (local) return { ok: true, model: local, fallbackFrom: candidate || undefined };
  const reason = candidate ? String(cloudBlock(candidate) || '').trim() : 'No model available';
  return {
    ok: false,
    model: candidate,
    reason,
    error: `Scheduled task "${title}" did not run: no usable model is available (${candidate ? `${candidate}: ${reason}` : 'no local or ready cloud model'}).`,
  };
}

// Runs due schedules every 30 s. remind(s, lateMs) and runTask(s, lateMs) are supplied by index.js.
// Missed while the PC was off: reminders fire if less than a day late, tasks run once if less than
// 12 hours late; older ones skip to their next time.
export function startScheduler(does) {
  // An unreadable schedules file must not end the timer or the server: it is said, and tried again.
  const tick = () => { try { runDue(does); } catch (e) { console.error(`Schedules: ${e.message}`); } };
  setTimeout(tick, 20000);
  setInterval(tick, 30000).unref();
}
export function runDue({ remind, runTask }, now = new Date()) {
  for (const s of loadSchedules()) {
    if (s.paused || !s.next || new Date(s.next) > now) continue;
    const late = now - new Date(s.next);
    const next = nextRun(s.spec, now);
    if (next) updateSchedule(s.id, { next: next.toISOString(), last: now.toISOString(), runs: (s.runs || 0) + 1 });
    else removeSchedule(s.id); // a one-time schedule is done
    const limit = s.kind === 'task' ? 12 * 3600000 : 24 * 3600000;
    if (late > limit) continue;
    Promise.resolve(s.kind === 'task' ? runTask(s, late) : remind(s, late)).catch((e) => console.error(`Schedule ${s.title}: ${e.message}`));
  }
}
