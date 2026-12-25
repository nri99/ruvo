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

// "7", "7am", "7:30 pm", "19:30", "noon" -> ["HH:MM", ...], every time that is named, in the order of the day.
function parseTimes(s) {
  const found = [], add = (at, h, min) => { if (h <= 23 && min <= 59) found.push([at, `${String(h).padStart(2, '0')}:${String(min).padStart(2, '0')}`]); };
  for (const m of s.matchAll(/\b(noon|midday|midnight)\b/g)) add(m.index, m[1] === 'midnight' ? 0 : 12, 0);
  // Right after "at" first, then "8:20", then "8pm". A bare number elsewhere isn't a time ("the 12th", "every 6 hours", the 22 in 2027-01-22).
  const late = /\b(evening|tonight|night|afternoon|pm|p\.m)\b/.test(s), early = /\bmorning\b/.test(s), seen = new Set();
  const re = /(?:\b(at|and|&)\s+)?(?<![\d/:-])(\d{1,2})(?::(\d{2}))?\s*(a\.?m\.?|p\.?m\.?)?(?=[\s,]|$)/g;
  let after = false; // "at 7 and 19": the second one is a time too
  for (const m of s.matchAll(re)) {
    const said = m[1] === 'at' || (after && m[1]), ap = (m[4] || '').replace(/\./g, '');
    if (!said && !m[3] && !ap) { after = false; continue; }
    after = true;
    let h = Number(m[2]);
    if (ap === 'pm' && h < 12) h += 12;
    else if (ap === 'am' && h === 12) h = 0;
    // "every evening at 6", "tomorrow at 3": nobody means 6 or 3 in the morning. The answer says the time that was understood.
    else if (!ap && !m[3] && h >= 1 && h <= 11 && !early && ((late && h >= 4) || h <= 6)) h += 12;
    else if (!ap && m[3] && h >= 1 && h <= 11 && late && m[2].length === 1) h += 12;
    if (!seen.has(m.index)) { seen.add(m.index); add(m.index, h, Number(m[3] || 0)); }
  }
  return [...new Set(found.sort((x, y) => x[0] - y[0]).map((x) => x[1]))];
}

const pad = (n) => String(n).padStart(2, '0');
const localIso = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

// Words -> { type, time, days, dom, monthDay, date, minutes, label }. Throws with examples when it
// can't tell.
// Of 59 everyday phrases 28 were wrong, most without a word (found 2026-12-24): "every other Friday" ran every Friday, "the last day
// of the month" on the 1st, "the first Monday of the month" every Monday, February 29 once and then the reminder was gone.
const WORD_NUMBERS = { a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, twelve: 12, other: 2, second: 2, half: 0.5 };
const NTH = { first: 1, '1st': 1, second: 2, '2nd': 2, third: 3, '3rd': 3, fourth: 4, '4th': 4, last: -1 };
const UP = (d) => d[0].toUpperCase() + d.slice(1), dayWord = (d) => `${d.slice(0, 3)}(?:${d.slice(3)}|${d.slice(3).replace(/day$/, '')})?s?`;
export function parseWhen(text, now = new Date()) {
  // "until Friday", "for 2 weeks": an end is kept, not ignored.
  let words = String(text || '').toLowerCase().replace(/;/g, ' ').replace(/,/g, ' , ').replace(/\s+/g, ' ').trim(), until = '';
  const end = words.match(/\s(?:until|till|up to) ([a-z0-9 /-]+)$/), span = words.match(/\sfor (?:the next )?(\d+|a|one|two|three|four|five|six) (day|week|month)s?$/);
  if (end || span) {
    const isRepeat = /\b(every|each|daily|weekly|monthly|weekdays?|weekends?|hourly)\b/.test(words.slice(0, (end || span).index));
    if (isRepeat) {
      const d = span ? shift(now, Number(span[1]) || WORD_NUMBERS[span[1]], span[2]) : new Date(parseWhen(`${end[1]} at 11:59 pm`, now).at);
      if (span) d.setDate(d.getDate() - 1); // for 2 weeks from today: 14 days, today included
      until = localIso(d); words = words.slice(0, (end || span).index);
    }
  }
  const spec = readWhen(words, now, text);
  if (!until || spec.type === 'once') return spec;
  return { ...spec, until, label: `${spec.label}, until ${until}` };
}
function shift(from, n, unit) {
  const d = new Date(from);
  if (/^mi/.test(unit)) return new Date(d.getTime() + n * 60000);
  if (/^h/.test(unit)) return new Date(d.getTime() + n * 3600000);
  if (unit === 'month' || unit === 'year') { const dom = d.getDate(); d.setDate(1); d.setMonth(d.getMonth() + n * (unit === 'year' ? 12 : 1)); d.setDate(Math.min(dom, new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate())); return d; }
  d.setDate(d.getDate() + n * (unit === 'week' ? 7 : 1)); // the same time of day, also over a clock change
  return d;
}
function readWhen(words, now, text) {
  const s = ` ${words.replace(/ , /g, ' ').replace(/\s,|,\s/g, ' ').replace(/\.(?=\s|$)/g, ' ').replace(/\s+/g, ' ').trim()} `;
  const defaultTime = /morning/.test(s) ? '07:00' : /evening/.test(s) ? '18:00' : /\b(to)?night\b/.test(s) ? '21:00' : /afternoon/.test(s) ? '13:00' : '08:00';
  const times = parseTimes(s.replace(/\b(1st|2nd|3rd|\d+th)\b/g, ' ')), time = times[0] || defaultTime;
  const many = times.length > 1 ? { times: [...times].sort() } : {}, at = `at ${(many.times || [time]).join(' and ')}`;
  const count = (w) => (w === undefined ? 1 : Number(w) || WORD_NUMBERS[w] || 0), N = '(\\d+|a|an|one|two|three|four|five|six|seven|eight|nine|ten|twelve|other|second|half an?|half)';

  let m = s.match(new RegExp(`\\bin ${N} (minute|min|hour|hr|day|week|month|year)s?\\b`));
  if (m) {
    const n = /^half/.test(m[1]) ? 0.5 : count(m[1]), unit = { min: 'minute', hr: 'hour' }[m[2]] || m[2], d = shift(now, n, unit);
    if (/day|week|month|year/.test(unit) && times.length) { const [h, mi] = time.split(':').map(Number); d.setHours(h, mi, 0, 0); }
    return { type: 'once', at: d.toISOString(), label: `once, ${d.toLocaleString()}` };
  }
  m = s.match(new RegExp(`\\bevery (?:${N} )?(minute|min|hour|hr)s?\\b`)) || (/\bhourly\b/.test(s) ? [0, '1', 'hour'] : null);
  if (m) {
    const minutes = (/^half/.test(m[1] || '') ? 0.5 : count(m[1])) * (/^h/.test(m[2]) ? 60 : 1);
    if (minutes < 15) throw new Error('The shortest repeat is every 15 minutes.');
    return { type: 'interval', minutes, label: `every ${minutes % 60 ? `${minutes} minutes` : `${minutes / 60} hour${minutes === 60 ? '' : 's'}`}` };
  }
  // "Monday to Thursday" is four days; "every day except Sunday" is six.
  const without = s.match(/\bexcept(?: for)?(?: on)?(.*)$/), body = without ? s.slice(0, without.index + 1) : s;
  const namedIn = (t) => { const set = new Set(), alt = DAY_NAMES.map(dayWord).join('|'), idx = (w) => DAY_NAMES.findIndex((d) => w.startsWith(d.slice(0, 3))); let rest = t; for (const r of t.matchAll(new RegExp(`\\b(${alt}) (?:to|through|thru|-) (${alt})\\b`, 'g'))) { for (let d = idx(r[1]); ; d = (d + 1) % 7) { set.add(d); if (d === idx(r[2])) break; } rest = rest.replace(r[0], ' '); } for (const r of rest.matchAll(new RegExp(`\\b(${alt})\\b`, 'g'))) set.add(idx(r[1])); return [...set].sort((x, y) => x - y); };
  const named = namedIn(body), off = without ? namedIn(without[1]) : [], range = new RegExp(`\\b(${DAY_NAMES.map(dayWord).join('|')}) (?:to|through|thru|-) `).test(body);
  const list = (days) => days.map((i) => UP(DAY_NAMES[i])).join(', ');
  const firstOf = (spec) => localIso(nextRun(spec, now)), first = (spec) => ` (first on ${firstOf(spec)})`;
  const monthEvery = s.match(new RegExp(`\\bevery ${N} months?\\b`)), quarterly = /\bquarterly\b|\bevery quarter\b/.test(s), everyMonths = quarterly ? 3 : monthEvery ? count(monthEvery[1]) : 1;
  const monthly = everyMonths > 1 || /\b(?:every month|monthly|each month|(?:of|in) (?:the|every|each) month|month end|end of (?:the|every|each) month)\b/.test(s);
  if (monthly) {
    const step = everyMonths > 1 ? { everyMonths } : {}, how = everyMonths > 1 ? `every ${everyMonths} months` : 'monthly';
    const nth = s.match(new RegExp(`\\b(first|second|third|fourth|last|1st|2nd|3rd|4th) (${DAY_NAMES.map(dayWord).join('|')})\\b`));
    let spec, label;
    if (nth) { spec = { type: 'monthly', nth: NTH[nth[1]], weekday: named[0], ...step, time, ...many }; label = `${how} on the ${nth[1]} ${UP(DAY_NAMES[named[0]])} ${at}`; } else {
      const last = /\blast day\b|\bend of\b|\bmonth end\b/.test(s), dom = last ? 31 : Number(s.match(/\b(\d{1,2})(?:st|nd|rd|th)\b/)?.[1] || s.match(/\bon the (\d{1,2})\b/)?.[1] || (/\bfirst\b/.test(s) || everyMonths === 1 ? 1 : now.getDate()));
      if (dom < 1 || dom > 31) throw new Error('Give a day of the month from 1 to 31.');
      spec = { type: 'monthly', dom, ...step, time, ...many }; label = last ? `${how} on the last day ${at}` : `${how} on day ${dom} ${at}`;
    }
    if (everyMonths > 1) { spec.from = firstOf({ ...spec, everyMonths: undefined }); label += ` (first on ${spec.from})`; }
    return { ...spec, label };
  }
  const weekStep = s.match(new RegExp(`\\bevery ${N} weeks?\\b`)), dayStep = s.match(new RegExp(`\\bevery ${N} days?\\b`)), otherDay = s.match(new RegExp(`\\bevery (?:other|second) (${DAY_NAMES.map(dayWord).join('|')})\\b`));
  const everyWeeks = /\b(?:bi-?weekly|fortnightly)\b/.test(s) || otherDay ? 2 : weekStep ? count(weekStep[1]) : 1;
  if (everyWeeks > 1) {
    const days = named.length ? named : [now.getDay()], plainSpec = { type: 'weekly', days, time, ...many }, from = firstOf(plainSpec);
    return { ...plainSpec, everyWeeks, from, label: `every ${everyWeeks} weeks on ${list(days)} ${at} (first on ${from})` };
  }
  if (dayStep && count(dayStep[1]) > 1) { const plainSpec = { type: 'daily', time, ...many }, from = firstOf(plainSpec); return { ...plainSpec, everyDays: count(dayStep[1]), from, label: `every ${count(dayStep[1])} days ${at} (first on ${from})` }; }
  const daily = /\b(every ?day|daily|each day|every (morning|evening|night|afternoon)|(morning|evening|night)s\b)/.test(body) && !/\bweekday/.test(body), wk = /\bweekdays?\b|every weekday|mondays? (through|to|-) fridays?/.test(body), we = /\bweekends?\b/.test(body);
  if (off.length && (daily || wk || we || named.length)) {
    const days = (daily ? [0, 1, 2, 3, 4, 5, 6] : wk ? [1, 2, 3, 4, 5] : we ? [0, 6] : named).filter((d) => !off.includes(d));
    if (!days.length) throw new Error('No day is left after the exceptions.');
    return { type: 'weekly', days, time, ...many, label: `every ${list(days)} ${at}` };
  }
  if (daily && !named.length) return { type: 'daily', time, ...many, label: `every day ${at}` };
  if (wk) return { type: 'weekly', days: [1, 2, 3, 4, 5], time, ...many, label: `weekdays ${at}` };
  if (we) return { type: 'weekly', days: [0, 6], time, ...many, label: `weekends ${at}` };
  if (named.length && (range || /\b(every|each|on|weekly)\b|days?s\b|\w+days\b/.test(body)) && !/\b(this|next|tomorrow)\b/.test(body)) {
    return { type: 'weekly', days: named, time, ...many, label: `every ${list(named)} ${at}` };
  }
  if (/\b(every year|yearly|annually|each year)\b/.test(s)) {
    const date = normalizeDate(s.replace(/\b(every year|yearly|annually|each year|on|at \S+( [ap]m)?|\d{1,2}:\d{2}( [ap]m)?|\d{1,2} ?[ap]m|noon|midnight)\b/g, ' ').replace(/\s+/g, ' ').trim(), now);
    if (!date) throw new Error('Say which date, e.g. "every year on June 5".');
    return { type: 'yearly', monthDay: date.slice(5), time, ...many, label: `every year on ${date.slice(5)} ${at}` };
  }
  // One time: today / tomorrow / a weekday / a date, at a time.
  let day = null;
  if (/\bday after tomorrow\b/.test(s)) day = shift(now, 2, 'day');
  else if (/\btomorrow\b/.test(s)) day = shift(now, 1, 'day');
  else if (/\btoday|tonight|this (morning|afternoon|evening)\b/.test(s)) day = new Date(now);
  else if (/\bnext (week|month)\b/.test(s) && !named.length) day = shift(now, 1, s.match(/\bnext (week|month)\b/)[1]);
  else if (named.length) {
    day = new Date(now);
    const add = (named[0] - day.getDay() + 7) % 7 || 7;
    day.setDate(day.getDate() + add);
  } else {
    const dateWords = s.replace(/\b(on|at|remind me|by|noon|midday|midnight|in the (?:morning|afternoon|evening))\b/g, ' ').replace(/\b\d{1,2}(:\d{2})?\s*(a\.?m\.?|p\.?m\.?)/g, ' ').replace(/\b\d{1,2}:\d{2}\b/g, ' ').replace(/\s+/g, ' ').trim();
    const dom = dateWords.match(/^(?:the )?(\d{1,2})(?:st|nd|rd|th)$|^the (\d{1,2})$/); // "the 15th": the next one there is
    if (dom && Number(dom[1] || dom[2]) >= 1 && Number(dom[1] || dom[2]) <= 31) return onceAt(nextRun({ type: 'monthly', dom: Number(dom[1] || dom[2]), time }, now));
    const date = normalizeDate(dateWords, now);
    if (date) day = new Date(`${date}T00:00:00`);
  }
  if (!day && times.length) {
    day = new Date(now);
    const [h, mi] = time.split(':').map(Number);
    if (h * 60 + mi <= now.getHours() * 60 + now.getMinutes()) day.setDate(day.getDate() + 1);
  }
  if (!day) throw new Error(`Couldn't tell when from "${String(text).trim()}". Examples: "every day at 7am", "weekdays at 8:30", "every other Friday at 5pm", "monthly on the 1st at 9am", "the last day of every month at 9am", "every year on June 5", "tomorrow at 3pm", "in 2 hours".`);
  const [h, mi] = time.split(':').map(Number);
  day.setHours(h, mi, 0, 0);
  return onceAt(day);
}
const onceAt = (d) => ({ type: 'once', at: d.toISOString(), label: `once, ${d.toLocaleString()}` });

// Whether a repeating schedule falls on this day.
function fallsOn(spec, d) {
  const lastDay = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate(), days = (iso) => { const [y, m, dd] = iso.split('-').map(Number); return Math.round((Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) - Date.UTC(y, m - 1, dd)) / 86400000); };
  if (spec.from && days(spec.from) < 0) return false;
  if (spec.type === 'daily') return !spec.everyDays || days(spec.from) % spec.everyDays === 0;
  if (spec.type === 'weekly') {
    if (!spec.days.includes(d.getDay())) return false;
    const start = spec.everyWeeks ? new Date(`${spec.from}T12:00:00`).getDay() : 0; // whole weeks, counted from the Sunday before the first run
    return !spec.everyWeeks || Math.floor((days(spec.from) + start) / 7) % spec.everyWeeks === 0;
  }
  if (spec.type === 'monthly') {
    if (spec.everyMonths) { const [y, m] = spec.from.split('-').map(Number); if ((d.getFullYear() * 12 + d.getMonth() - (y * 12 + m - 1)) % spec.everyMonths !== 0) return false; }
    if (spec.nth) return d.getDay() === spec.weekday && (spec.nth < 0 ? d.getDate() + 7 > lastDay : Math.ceil(d.getDate() / 7) === spec.nth);
    return d.getDate() === Math.min(spec.dom, lastDay); // the 31st runs on the 30th in short months
  }
  // February 29 runs on the 28th in the other years (it found no day at all, and the reminder was deleted as done).
  return spec.type === 'yearly' && (localIso(d).slice(5) === spec.monthDay || (spec.monthDay === '02-29' && lastDay === 28 && localIso(d).slice(5) === '02-28'));
}

// The first run strictly after `after`.
export function nextRun(spec, after = new Date()) {
  if (spec.type === 'once') { const t = new Date(spec.at); return t > after ? t : null; }
  if (spec.type === 'interval') { const t = new Date(after.getTime() + spec.minutes * 60000); return spec.until && localIso(t) > spec.until ? null : t; }
  for (let i = 0; i < 800; i++) {
    const d = new Date(after.getFullYear(), after.getMonth(), after.getDate() + i);
    if (spec.until && localIso(d) > spec.until) return null;
    if (!fallsOn(spec, d)) continue;
    for (const time of spec.times || [spec.time]) { const [h, mi] = time.split(':').map(Number), t = new Date(d.getFullYear(), d.getMonth(), d.getDate(), h, mi, 0, 0); if (t > after) return t; }
  }
  return null;
}

export function addSchedule({ kind, title, text, when, agentId, role }) {
  kind = kind === 'task' ? 'task' : 'reminder';
  title = String(title || '').replace(/\s+/g, ' ').trim().slice(0, 80);
  text = String(text || '').trim().slice(0, 2000);
  if (!title) throw new Error('Give a short title (e.g. "Morning briefing", "Call the dentist").');
  if (kind === 'task' && !text) throw new Error('Give the task the agent should do each time.');
  const now = new Date(), spec = parseWhen(when, now);
  const next = nextRun(spec, now);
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
