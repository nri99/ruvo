// Exact calendar math for agents. Lesson 4: the 9B used Python for dates but wrote buggy loops — it
// skipped November when listing "the next three 15ths", counted February-December as 10 months, and
// billed a gym member for every month since joining. These are the questions it kept getting wrong.
const DAY = 86400000;
const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
const WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];

// The next date (today counts) that at(year) gives, this year or next.
function nextOn(at) {
  const t = new Date(); const today = new Date(t.getFullYear(), t.getMonth(), t.getDate());
  const d = at(today.getFullYear());
  return d >= today ? d : at(today.getFullYear() + 1);
}
function parse(v, name) {
  const s = String(v ?? '').trim().toLowerCase();
  if (!s || s === 'today' || s === 'now') { const d = new Date(); return new Date(d.getFullYear(), d.getMonth(), d.getDate()); }
  let m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  if (m) return new Date(+m[1], +m[2] - 1, +m[3]);
  m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (m) return new Date(+m[3], +m[1] - 1, +m[2]);
  m = s.match(/^([a-z]+)\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{4})$/);
  const mi = m && MONTHS.findIndex((x) => x.startsWith(m[1].slice(0, 3)));
  if (m && mi >= 0) return new Date(+m[3], mi, +m[2]);
  // "December 25" without a year: the next one (today counts).
  m = s.match(/^([a-z]+)\.?\s+(\d{1,2})(?:st|nd|rd|th)?$/);
  const mj = m && MONTHS.findIndex((x) => x.startsWith(m[1].slice(0, 3)));
  if (m && mj >= 0) return nextOn((y) => new Date(y, mj, +m[2]));
  // Holiday names, with or without a year ("Christmas 2026" was refused, 2026-11-19 tool tour).
  const hol = s.match(/^(christmas(?: day)?|christmas eve|new year'?s(?: day)?|new year'?s eve|halloween|valentine'?s(?: day)?|independence day|(?:the )?fourth of july|(?:the )?4th of july|july 4(?:th)?|thanksgiving(?: day)?|memorial day|labor day|veterans day)(?:,?\s+(\d{4}))?$/);
  if (hol) {
    const k = hol[1].replace(/^the /, '');
    const nth = (y, mon, wd, n) => { const d = new Date(y, mon, 1); d.setDate(1 + ((wd - d.getDay() + 7) % 7) + (n - 1) * 7); return d; };
    const last = (y, mon, wd) => { const d = new Date(y, mon + 1, 0); d.setDate(d.getDate() - ((d.getDay() - wd + 7) % 7)); return d; };
    const at = /^christmas eve/.test(k) ? (y) => new Date(y, 11, 24) : /^christmas/.test(k) ? (y) => new Date(y, 11, 25)
      : /eve$/.test(k) ? (y) => new Date(y, 11, 31) : /^new year/.test(k) ? (y) => new Date(y, 0, 1)
      : /^halloween/.test(k) ? (y) => new Date(y, 9, 31) : /^valentine/.test(k) ? (y) => new Date(y, 1, 14)
      : /independence|july|4th of|fourth of/.test(k) ? (y) => new Date(y, 6, 4) : /^thanksgiving/.test(k) ? (y) => nth(y, 10, 4, 4)
      : /^memorial/.test(k) ? (y) => last(y, 4, 1) : /^labor/.test(k) ? (y) => nth(y, 8, 1, 1) : (y) => new Date(y, 10, 11);
    return hol[2] ? at(+hol[2]) : nextOn(at);
  }
  // "tomorrow", "Friday", "this Friday", "next Friday" (the coming one; today counts as "this").
  if (s === 'tomorrow') { const d = new Date(); return new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1); }
  m = s.match(/^(this |next |coming )?(sunday|monday|tuesday|wednesday|thursday|friday|saturday)$/);
  if (m) {
    const d = new Date();
    let add = (WEEKDAYS.indexOf(m[2]) - d.getDay() + 7) % 7;
    if (m[1]?.trim() === 'next' && add === 0) add = 7;
    return new Date(d.getFullYear(), d.getMonth(), d.getDate() + add);
  }
  throw new Error(`${name} must be a date like 2026-10-16, "October 16, 2026", "December 25", "tomorrow", "Friday" or a holiday ("Christmas 2026", "Thanksgiving"), not "${v}".`);
}
const show = (d) => d.toLocaleDateString('en-US', { weekday: 'short', year: 'numeric', month: 'long', day: 'numeric' });
const daysIn = (y, m) => new Date(y, m + 1, 0).getDate();
// Days on the calendar, not 24 hours each: over a clock change in autumn that landed a day early ("April 22, 2029 - 23 weeks" gave
// November 11 instead of 12, one in eleven random sums; found 2026-12-24).
const addDays = (d, n) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + Math.round(n));
function addMonths(d, n) {
  const y = d.getFullYear(), m = d.getMonth() + n;
  return new Date(y, m, Math.min(d.getDate(), daysIn(y, m)));
}

export function dateMath(a) {
  const action = String(a.action || '').toLowerCase();
  if (action === 'add') {
    const d = parse(a.date, 'date');
    const n = Number(a.amount);
    if (!Number.isFinite(n)) throw new Error('amount must be a number (negative to go back).');
    const unit = String(a.unit || 'days').toLowerCase().replace(/s$/, '');
    const r = unit === 'day' ? addDays(d, n) : unit === 'week' ? addDays(d, n * 7)
      : unit === 'month' ? addMonths(d, n) : unit === 'year' ? addMonths(d, 12 * n) : null;
    if (!r) throw new Error('unit must be days, weeks, months or years.');
    return `${show(d)} ${n >= 0 ? '+' : '-'} ${Math.abs(n)} ${unit}${Math.abs(n) === 1 ? '' : 's'} = ${show(r)}`;
  }
  if (action === 'between') {
    // The end is needed (the start can be today): with neither, it answered "today to today: 0 days".
    if (!String(a.end ?? '').trim()) throw new Error('between needs end (and start, or it counts from today).');
    const s = parse(a.start, 'start'), e = parse(a.end, 'end');
    const days = Math.round((e - s) / DAY);
    let months = (e.getFullYear() - s.getFullYear()) * 12 + e.getMonth() - s.getMonth();
    if (e.getDate() < s.getDate()) months--;
    // Full calendar months that lie completely inside the range (a month counts once its last day is reached).
    const full = [];
    for (let y = s.getFullYear(), m = s.getMonth(); new Date(y, m, 1) <= e; m++) {
      const first = new Date(y, m, 1), last = new Date(y, m, daysIn(y, m));
      if (first >= s && last <= e) full.push(first.toLocaleDateString('en-US', { month: 'short', year: 'numeric' }));
      if (m === 11) { y++; m = -1; }
    }
    return [`From ${show(s)} to ${show(e)}: ${days} days (${(days / 7).toFixed(1)} weeks), ${months} whole months counted from the start date.`,
      `Full calendar months inside the range: ${full.length}${full.length ? ` (${full.join(', ')})` : ''}.`,
      `Days after ${show(s)} up to and including ${show(e)}: ${days}; counting both days: ${days + 1}.`].join('\n');
  }
  if (action === 'occurrences') {
    const after = parse(a.after, 'after');
    const until = a.until ? parse(a.until, 'until') : null;
    const count = Math.min(Math.max(Number(a.count) || (until ? 60 : 3), 1), 60);
    const out = [];
    // Both given ("Friday the 13th"): only the months whose day falls on that weekday. With both, the weekday was
    // ignored and every 13th was listed (2026-11-19 tool tour).
    const wantDay = a.day_of_month !== undefined && a.weekday ? WEEKDAYS.findIndex((w) => w.startsWith(String(a.weekday).toLowerCase().slice(0, 3))) : -1;
    if (a.day_of_month !== undefined && a.weekday && wantDay < 0) throw new Error('weekday must be a day name, e.g. Friday.');
    if (a.day_of_month !== undefined) {
      const dom = Number(a.day_of_month);
      if (!(dom >= 1 && dom <= 31)) throw new Error('day_of_month must be 1-31.');
      for (let i = 0; out.length < count && i < 400; i++) {
        const y = after.getFullYear(), m = after.getMonth() + i;
        if (wantDay >= 0 && dom > daysIn(y, m)) continue; // "the 31st" that is a Friday: only months that have one
        const d = new Date(y, m, Math.min(dom, daysIn(y, m)));
        if (d <= after) continue;
        if (until && d > until) break;
        if (wantDay >= 0 && d.getDay() !== wantDay) continue;
        out.push(d);
      }
    } else if (a.weekday) {
      const wd = WEEKDAYS.findIndex((w) => w.startsWith(String(a.weekday).toLowerCase().slice(0, 3)));
      if (wd < 0) throw new Error('weekday must be a day name, e.g. Friday.');
      for (let d = addDays(after, 1); out.length < count; d = addDays(d, 1)) {
        if (until && d > until) break;
        if (d.getDay() === wd) out.push(d);
      }
    } else throw new Error('Give day_of_month (e.g. 15 for "the 15th") or weekday.');
    const ord = (n) => `${n}${[11, 12, 13].includes(n % 100) ? 'th' : ({ 1: 'st', 2: 'nd', 3: 'rd' })[n % 10] || 'th'}`;
    const dayName = WEEKDAYS[wantDay] ? `${WEEKDAYS[wantDay][0].toUpperCase()}${WEEKDAYS[wantDay].slice(1)}` : '';
    return `${a.day_of_month !== undefined ? (wantDay >= 0 ? `${dayName} the ${ord(Number(a.day_of_month))}` : `Day ${a.day_of_month} of each month`) : `Every ${a.weekday}`} after ${show(after)}${until ? ` up to ${show(until)}` : ''} (${out.length}):\n${out.map((d) => `- ${show(d)}`).join('\n') || '- none'}`;
  }
  if (action === 'holidays') return holidays(a);
  if (action === 'time_in') return timeIn(a);
  throw new Error('action must be add, between, occurrences, holidays or time_in.');
}

// The service gives the weekday off when a US holiday falls on a weekend: Christmas 2027 was listed as December 24 and
// nothing said so (2026-12-24). The day itself is named, with the day off beside it.
const US_FIXED = [[/^new year/i, 0, 1], [/^juneteenth/i, 5, 19], [/^independence day/i, 6, 4], [/^veterans day/i, 10, 11], [/^christmas day/i, 11, 25]];
export function holidayRows(list, country, year, from = null) {
  return list.filter((h) => !h.counties).map((h) => { // nationwide only
    const off = parse(h.date, 'date'), fixed = country === 'US' && US_FIXED.find(([re]) => re.test(h.name));
    const day = fixed ? new Date(year, fixed[1], fixed[2]) : off;
    const name = country === 'US' ? h.localName || h.name : `${h.name}${h.localName && h.localName !== h.name ? ` (${h.localName})` : ''}`;
    return { day, text: `- ${show(day)}: ${name}${+day !== +off ? ` (falls on a weekend; the day off is ${show(off)})` : ''}` };
  }).filter((h) => !from || h.day >= from).sort((x, y) => x.day - y.day).map((h) => h.text);
}
// Public holidays (Nager.Date: free, no key; only the year and country code are sent).
async function holidays(a) {
  const year = Number(a.year) || new Date().getFullYear();
  const country = String(a.country || 'US').trim().toUpperCase();
  if (!/^[A-Z]{2}$/.test(country)) throw new Error('country must be a 2-letter code, e.g. US, GB, CA, DE, MX, JP.');
  const res = await fetch(`https://date.nager.at/api/v3/PublicHolidays/${year}/${country}`, { signal: AbortSignal.timeout(20000) });
  if (res.status === 404) throw new Error(`No holiday list for country "${country}".`);
  if (!res.ok) throw new Error(`The holiday service answered ${res.status}.`);
  const list = await res.json();
  const from = a.after ? parse(a.after, 'after') : null;
  const rows = holidayRows(list, country, year, from);
  return `Public holidays in ${country}, ${year}${from ? ` from ${show(from)}` : ''} (nationwide; some are bank or government holidays only, and employers may differ):\n${rows.join('\n') || '- none'}`;
}

// The time now in a city, and the difference from this computer's time.
async function timeIn(a) {
  const { findPlace } = await import('./weather.js');
  const place = await findPlace(a.location);
  const now = new Date();
  const fmt = (tz) => now.toLocaleString('en-US', { timeZone: tz, weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
  const here = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const offset = (tz) => {
    const p = new Intl.DateTimeFormat('en-US', { timeZone: tz, timeZoneName: 'longOffset' }).formatToParts(now).find((x) => x.type === 'timeZoneName').value;
    const m = p.match(/GMT([+-])(\d\d):(\d\d)/);
    return m ? (m[1] === '-' ? -1 : 1) * (Number(m[2]) + Number(m[3]) / 60) : 0;
  };
  const diff = offset(place.timezone) - offset(here);
  // A time here ("8 PM" on "this Friday"): the 9B added the hour difference wrong in its head, and the
  // difference itself changes when either place switches daylight saving time.
  if (a.time) {
    const t = String(a.time).trim().toLowerCase().match(/^(\d{1,2})(?::(\d\d))?\s*(a\.?m\.?|p\.?m\.?)?$|^(noon|midnight)$/);
    if (!t) throw new Error('time must be like "8 PM", "8:30 am" or "20:00".');
    const day = parse(a.date || 'today', 'date');
    const hour = t[4] ? (t[4] === 'noon' ? 12 : 0) : (Number(t[1]) % 12) + (t[3]?.startsWith('p') ? 12 : 0) + (!t[3] && Number(t[1]) >= 12 ? 12 : 0);
    const when = new Date(day.getFullYear(), day.getMonth(), day.getDate(), t[3] || t[4] ? hour : Number(t[1]), Number(t[2] || 0));
    const at = (tz) => when.toLocaleString('en-US', { timeZone: tz, weekday: 'long', month: 'long', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' });
    return `${at(here)} here (${here}) is ${at(place.timezone)} in ${place.name}${place.admin1 ? `, ${place.admin1}` : ''}, ${place.country} (${place.timezone}).`;
  }
  return `${place.name}${place.admin1 ? `, ${place.admin1}` : ''}, ${place.country}: ${fmt(place.timezone)} (${place.timezone}). Here (${here}): ${fmt(here)}. ${diff === 0 ? 'Same time.' : `${place.name} is ${Math.abs(diff)} hour${Math.abs(diff) === 1 ? '' : 's'} ${diff > 0 ? 'ahead' : 'behind'}.`}`;
}

// Free time between appointments, worked out instead of eyeballed: asked for a 90-minute slot, an
// agent listed Wednesday's 9-11 workshop and 12:30 lunch and still said Wednesday had no free time,
// missing 11:00-12:30 (l5-free-slot, 2026-10-22). `busy` is text, one appointment per line, as
// "YYYY-MM-DD,HH:MM,HH:MM[,what]" (a CSV with a header row works; 12-hour times like 2:30 PM too).
// Returns each day's free windows between `from` and `to` that last at least `minutes`.
export function freeSlots({ busy = '', from = '09:00', to = '17:00', minutes = 30, days = '' } = {}) {
  const toMin = (t) => {
    const m = String(t).trim().match(/^(\d{1,2})(?::(\d{2}))?\s*([ap]\.?m\.?)?$/i);
    if (!m) return null;
    let h = Number(m[1]) % (m[3] ? 12 : 24);
    if (m[3] && /p/i.test(m[3])) h += 12;
    return h * 60 + Number(m[2] || 0);
  };
  const fmt = (n) => { const h = Math.floor(n / 60), mm = n % 60; return `${(h % 12) || 12}:${String(mm).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`; };
  const start = toMin(from), end = toMin(to), need = Math.max(1, Number(minutes) || 30);
  if (start === null || end === null || end <= start) throw new Error('from and to must be times like 09:00 and 17:00, from before to.');
  const byDay = new Map();
  for (const line of String(busy).split(/\r?\n/)) {
    const cells = line.split(/\s*,\s*/);
    const date = cells[0]?.match(/^\d{4}-\d{2}-\d{2}$/) ? cells[0] : null;
    const s = toMin(cells[1] || ''), e = toMin(cells[2] || '');
    if (!date || s === null || e === null || e <= s) continue;
    (byDay.get(date) || byDay.set(date, []).get(date)).push([s, e]);
  }
  for (const d of String(days).split(/[\s,]+/).filter((x) => /^\d{4}-\d{2}-\d{2}$/.test(x))) if (!byDay.has(d)) byDay.set(d, []);
  if (!byDay.size) throw new Error('No appointments read: give busy as lines "YYYY-MM-DD,HH:MM,HH:MM" (or a calendar CSV with date,start,end), and days for days with nothing booked.');
  const out = [`Free time from ${fmt(start)} to ${fmt(end)}, ${need} minutes or more:`];
  for (const [date, list] of [...byDay].sort()) {
    list.sort((a, b) => a[0] - b[0]);
    const free = [];
    let at = start;
    for (const [s, e] of list) {
      if (s > at) free.push([at, Math.min(s, end)]);
      at = Math.max(at, e);
    }
    if (at < end) free.push([at, end]);
    const fits = free.filter(([s, e]) => e - s >= need);
    const label = new Date(`${date}T12:00:00`).toLocaleDateString('en-US', { weekday: 'long', month: 'short', day: 'numeric' });
    out.push(`- ${label}: ${fits.length ? fits.map(([s, e]) => `${fmt(s)}-${fmt(e)} (${e - s} min)`).join(', ') : 'none'}`);
  }
  return out.join('\n');
}
