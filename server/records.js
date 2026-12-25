// Life records: the user's bills, subscriptions, insurance policies, renewals, warranties,
// appointments and important dates, with amounts and due dates, so agents can answer "what's due"
// and keep track over time. Memory is free text; these are structured so dates can be computed.
// Stored in data/records.json on this PC. Account numbers, card numbers, balances, passwords and the
// like are refused: a record says what is due and when, never how to get into an account.
import fs from 'node:fs';
import { writeFileAtomic } from './savefile.js';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const DATA = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'data');
const file = () => path.join(process.env.AGENT_STUDIO_DATA || DATA, 'records.json');

export const KINDS = ['bill', 'subscription', 'policy', 'renewal', 'warranty', 'appointment', 'date', 'vehicle', 'account', 'other'];
// How often a record comes due, in months (weekly in days).
const PERIODS = { once: null, weekly: { days: 7 }, biweekly: { days: 14 }, monthly: { months: 1 }, quarterly: { months: 3 }, 'every 6 months': { months: 6 }, yearly: { months: 12 } };

export function loadRecords() {
  try { return JSON.parse(fs.readFileSync(file(), 'utf8')); } catch { return []; }
}
function saveRecords(list) {
  const target = file();
  fs.mkdirSync(path.dirname(target), { recursive: true });
  writeFileAtomic(target, JSON.stringify(list, null, 1));
}

export function normalizeEvery(v) {
  const s = String(v || '').toLowerCase().trim();
  if (!s || /^(once|one.?time|none|no)$/.test(s)) return 'once';
  if (/bi.?weekly|every (2|two) weeks|fortnight/.test(s)) return 'biweekly';
  if (/week/.test(s)) return 'weekly';
  if (/quarter|every (3|three) months/.test(s)) return 'quarterly';
  if (/semi.?annual|half.?year|every (6|six) months|6.?month/.test(s)) return 'every 6 months';
  if (/year|annual/.test(s)) return 'yearly';
  if (/month/.test(s)) return 'monthly';
  return null;
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const iso = (y, m, d) => `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;

// "2027-03-03", "3/3/2027", "March 3", "June 5, 2027", "5 June", "the 12th" -> "YYYY-MM-DD". A date
// without a year is its next occurrence; "the 12th" is this month's 12th (a monthly series rolls on
// from there). The model passes dates as the user wrote them: it once turned "March 3" into Nov 3.
// A day that doesn't exist (February 30) is no date: it was saved, and its reminder never came (2026-12-24). A February 29
// without a year is the next one there is.
export function normalizeDate(v, now = new Date()) {
  const d = readDate(v, now), real = (x) => { const t = new Date(`${x}T12:00:00Z`); return !Number.isNaN(t.getTime()) && t.toISOString().slice(0, 10) === x; };
  if (!d || real(d)) return d;
  if (d.endsWith('-02-29') && !/\d{4}|\/\d+\//.test(String(v))) { let y = Number(d.slice(0, 4)); while (!real(`${y}-02-29`)) y++; return `${y}-02-29`; }
  return null;
}
function readDate(v, now) {
  const s = String(v || '').trim().toLowerCase().replace(/(\d)(st|nd|rd|th)\b/g, '$1').replace(/,/g, ' ').replace(/\s+/g, ' ');
  if (!s) return '';
  const y0 = now.getFullYear();
  const todayIso = iso(y0, now.getMonth() + 1, now.getDate());
  const on = (n, months = 0) => { const d = new Date(y0, now.getMonth() + months, 1), dom = Math.min(now.getDate(), new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate()), x = new Date(d.getFullYear(), d.getMonth(), dom + n); return iso(x.getFullYear(), x.getMonth() + 1, x.getDate()); };
  if (/^(?:due )?(?:today|tonight)$/.test(s)) return todayIso;
  if (/^(?:due )?tomorrow$/.test(s)) return on(1);
  let m = s.match(/^(?:due )?in (a|one|two|three|four|\d{1,3}) (day|week|month)s?$/);
  if (m) { const n = Number(m[1]) || { a: 1, one: 1, two: 2, three: 3, four: 4 }[m[1]]; return m[2] === 'month' ? on(0, n) : on(n * (m[2] === 'week' ? 7 : 1)); }
  m = s.match(/^(?:due |on |next |this )*(sun|mon|tues?|wed(?:nes)?|thu(?:rs)?|fri|sat(?:ur)?)(?:day)?$/);
  if (m) return on((['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'].indexOf(m[1].slice(0, 3)) - now.getDay() + 7) % 7 || 7);
  m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (m) return iso(m[1], m[2], m[3]);
  m = s.match(/^(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?$/);
  if (m) {
    const y = m[3] ? (m[3].length === 2 ? `20${m[3]}` : m[3]) : y0;
    const d = iso(y, m[1], m[2]);
    return !m[3] && d < todayIso ? iso(y0 + 1, m[1], m[2]) : d;
  }
  const monthAt = (w) => MONTHS.findIndex((x) => w.startsWith(x));
  m = s.match(/^(?:on )?([a-z]+)\.? (\d{1,2})(?: (\d{4}))?$/) || s.match(/^(?:on )?(?:the )?(\d{1,2}) (?:of )?([a-z]+)(?: (\d{4}))?$/);
  if (m) {
    const [word, day] = /^\d/.test(m[1]) ? [m[2], m[1]] : [m[1], m[2]];
    const mon = monthAt(word);
    if (mon >= 0 && Number(day) >= 1 && Number(day) <= 31) {
      const d = iso(m[3] || y0, mon + 1, day);
      return !m[3] && d < todayIso ? iso(y0 + 1, mon + 1, day) : d;
    }
  }
  m = s.match(/^(?:on |every |due |billed )?(?:the )?(\d{1,2})(?: of (?:the|each|every) month)?$/);
  if (m && Number(m[1]) >= 1 && Number(m[1]) <= 31) return iso(y0, now.getMonth() + 1, Math.min(Number(m[1]), new Date(y0, now.getMonth() + 1, 0).getDate()));
  return null;
}

// Words the model uses for kinds -> KINDS.
function kindOf(v) {
  const k = String(v || '').toLowerCase().trim();
  if (KINDS.includes(k)) return k;
  if (/insur|policy|coverage|premium/.test(k)) return 'policy';
  if (/subscri|membership|streaming/.test(k)) return 'subscription';
  if (/birthday|anniversary|holiday|event|important date/.test(k)) return 'date';
  if (/bill|payment|utility|rent|loan|mortgage/.test(k)) return 'bill';
  if (/renew|registration|license|expir/.test(k)) return 'renewal';
  if (/appoint|meeting|visit/.test(k)) return 'appointment';
  if (/warrant|guarantee/.test(k)) return 'warranty';
  if (/car|vehicle|truck/.test(k)) return 'vehicle';
  return 'other';
}

// The day on this PC's clock: by UTC it was tomorrow from 6 PM on, and a bill due today was off the list (2026-12-24).
export const today = (now = new Date()) => iso(now.getFullYear(), now.getMonth() + 1, now.getDate());
// The k-th due date after `date`, counted from the original date so a bill due on the 31st is due
// on the 30th in 30-day months and back on the 31st after.
function addPeriods(date, every, k) {
  const p = PERIODS[every];
  const d = new Date(`${date}T12:00:00Z`);
  if (p.days) d.setUTCDate(d.getUTCDate() + p.days * k);
  else {
    const day = d.getUTCDate();
    d.setUTCDate(1);
    d.setUTCMonth(d.getUTCMonth() + p.months * k);
    const last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
    d.setUTCDate(Math.min(day, last));
  }
  return d.toISOString().slice(0, 10);
}

// The next date on or after today. A recurring record's due date is any date in its series: it rolls
// forward from a past one, and back from one given a period too far ahead ("billed on the 12th"
// saved as next month's 12th when this month's is still to come). A one-time date stays put.
export function nextDue(r, from = today()) {
  if (!r.due) return '';
  if (!PERIODS[r.every]) return r.due;
  let d = r.due;
  for (let k = 1; d < from && k < 5000; k++) d = addPeriods(r.due, r.every, k);
  for (let k = -1; d > from && k > -5000; k--) {
    const earlier = addPeriods(r.due, r.every, k);
    if (earlier < from) break;
    d = earlier;
  }
  return d;
}

// Never keep a way into an account or a balance (see the file comment).
const SENSITIVE = [
  [/\b\d(?:[ -]?\d){7,}\b/, 'a long number (account, card or policy numbers aren\'t saved; leave it out)'],
  [/password|passcode|\bpin\b|security (code|question)|\bcvv\b|\bssn\b|social security|routing number|login|username/i, 'sign-in or identity details'],
  [/\bbalance\b/i, 'an account balance'],
];
function refusal(r) {
  // Dates and phone numbers (a provider's support line) are fine.
  const text = `${r.title} ${r.provider || ''} ${r.notes || ''}`
    .replace(/\b\d{4}-\d{1,2}-\d{1,2}\b|\b\d{1,2}\/\d{1,2}\/\d{2,4}\b/g, ' ')
    .replace(/(\+?1[ .-]?)?\(?\b\d{3}\)?[ .-]\d{3}[ .-]\d{4}\b/g, ' ');
  for (const [re, what] of SENSITIVE) if (re.test(text)) return `Not saved: it contains ${what}. Records keep what is due and when, never account access or balances.`;
  return null;
}

function clean(r, old = {}) {
  const out = { ...old };
  if (r.kind !== undefined) out.kind = kindOf(r.kind);
  if (r.title !== undefined) out.title = String(r.title).replace(/\s+/g, ' ').trim().slice(0, 80);
  if (r.amount !== undefined && r.amount !== null && r.amount !== '') {
    const n = Number(String(r.amount).replace(/[$,\s]/g, ''));
    if (!Number.isFinite(n) || n < 0) throw new Error(`amount must be a number of dollars, not "${r.amount}".`);
    out.amount = Math.round(n * 100) / 100;
  }
  if (r.every !== undefined) {
    const every = normalizeEvery(r.every);
    if (!every) throw new Error(`every must be once, weekly, biweekly, monthly, quarterly, every 6 months or yearly, not "${r.every}".`);
    out.every = every;
  }
  if (r.due !== undefined) {
    const due = normalizeDate(r.due);
    if (due === null) throw new Error(`due must be a date like 2027-03-03, not "${r.due}".`);
    out.due = due;
  }
  for (const k of ['provider', 'notes', 'source']) if (r[k] !== undefined) out[k] = String(r[k]).replace(/\s+/g, ' ').trim().slice(0, k === 'notes' ? 240 : 80);
  // Without a stated frequency: birthdays and anniversaries come yearly, subscriptions monthly.
  if (!out.every && r.every === undefined) out.every = out.kind === 'date' ? 'yearly' : out.kind === 'subscription' ? 'monthly' : 'once';
  if (out.kind === 'date' && out.every === 'once' && /birthday|anniversary/i.test(out.title || '')) out.every = 'yearly';
  out.every ||= 'once';
  return out;
}

const same = (a, b) => a.kind === b.kind && a.title.toLowerCase() === b.title.toLowerCase();

// Adds a record, or updates the one with the same kind and title. Returns { record, updated } or
// throws with a message the agent can act on.
export function addRecord(input) {
  const r = clean(input);
  if (!r.title) throw new Error('Give the record a title (e.g. "Netflix", "State Farm auto policy", "Wife\'s birthday").');
  const why = refusal(r);
  if (why) throw new Error(why);
  const list = loadRecords();
  const i = list.findIndex((x) => same(x, r));
  const now = today();
  if (i >= 0) {
    const previous = { ...list[i] };
    const merged = { ...list[i], ...Object.fromEntries(Object.entries(r).filter(([, v]) => v !== '' && v !== undefined)), title: list[i].title, updated: now };
    if (r.amount !== undefined && previous.amount != null && r.amount !== previous.amount) {
      merged.previousAmount = previous.amount;
    }
    list[i] = merged;
    saveRecords(list);
    return { record: merged, updated: true, previous };
  }
  const record = { id: crypto.randomBytes(3).toString('hex'), ...r, added: now, updated: now };
  list.push(record);
  saveRecords(list);
  return { record, updated: false, previous: null };
}

export function updateRecord(id, patch) {
  const list = loadRecords();
  const i = list.findIndex((x) => x.id === id);
  if (i < 0) throw new Error(`No record with id ${id}. Call records with action "list" to see ids.`);
  const r = clean(patch, list[i]);
  const why = refusal(r);
  if (why) throw new Error(why);
  list[i] = { ...r, updated: today() };
  saveRecords(list);
  return list[i];
}

export function removeRecord(id) {
  const list = loadRecords();
  const kept = list.filter((x) => x.id !== id);
  if (kept.length === list.length) return false;
  saveRecords(kept);
  return true;
}

const money = (n) => `$${n.toFixed(2).replace(/\.00$/, '')}`;
const daysUntil = (d) => Math.round((new Date(`${d}T12:00:00Z`) - new Date(`${today()}T12:00:00Z`)) / 86400000);

export function describeRecord(r) {
  const next = nextDue(r);
  const when = next ? `${r.every === 'once' ? 'on' : 'next'} ${next}${next >= today() ? ` (in ${daysUntil(next)} days)` : ' (past)'}` : 'no date';
  return `- [${r.id}] ${r.kind}: ${r.title}${r.provider ? ` (${r.provider})` : ''}${r.amount != null ? `, ${money(r.amount)}` : ''}${r.every !== 'once' ? `, ${r.every}` : ''}, ${when}${r.notes ? `. ${r.notes}` : ''}`;
}

// Records due within `days` (recurring ones by their next date), soonest first.
export function upcoming(days = 30, now = new Date()) {
  const from = today(now), end = today(new Date(now.getFullYear(), now.getMonth(), now.getDate() + days, 12));
  return loadRecords()
    .map((r) => ({ r, next: nextDue(r, from) }))
    .filter(({ next }) => next && next >= from && next <= end)
    .sort((a, b) => a.next.localeCompare(b.next))
    .map(({ r }) => r);
}

// For an agent's instructions: what's due soon, plus records the task mentions.
export function recordsFor(text, { days = 21, max = 10 } = {}) {
  const list = loadRecords();
  if (!list.length) return '';
  const soon = upcoming(days).slice(0, max);
  const words = new Set(String(text).toLowerCase().match(/[a-z0-9']{4,}/g) || []);
  const named = list.filter((r) => !soon.includes(r) && `${r.title} ${r.provider || ''} ${r.kind}`.toLowerCase().match(/[a-z0-9']{4,}/g)?.some((w) => words.has(w))).slice(0, max);
  const parts = [];
  if (soon.length) parts.push(`Due in the next ${days} days:\n${soon.map(describeRecord).join('\n')}`);
  if (named.length) parts.push(`Related records:\n${named.map(describeRecord).join('\n')}`);
  parts.push(`(${list.length} records in all; the records tool lists, adds and updates them.)`);
  return parts.join('\n');
}
