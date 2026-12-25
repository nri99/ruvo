// The rows of a page that belong to the day the user asked about. "Tomorrow's sunrise" was answered with December 1st's (6:40 instead of
// 6:57) and tomorrow's high with Monday's (51 instead of 44): both stood on the right page, among the pieces the model was given, and
// its own day's row had been cut off (found 2026-12-24). A small model takes the first row it sees; which day is meant is worked out here.
import { holidayOn } from './daytrip.js';

const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const plus = (d, n) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
const daysTo = (d, now) => Math.round((Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) - Date.UTC(now.getFullYear(), now.getMonth(), now.getDate())) / 86400000);

/** The one day a request is about ({ date, said }), or null: none named, several, or a stretch of days. */
export function askedDay(request, now = new Date()) {
  const s = String(request || '').replace(/https?:\S+/g, ' ').slice(0, 2000), found = new Map();
  const add = (date, said) => { const k = date.toDateString(); if (!found.has(k)) found.set(k, { date, said }); };
  if (/\bday after tomorrow\b/i.test(s)) add(plus(now, 2), 'the day after tomorrow');
  else if (/\btomorrow\b/i.test(s)) add(plus(now, 1), 'tomorrow');
  if (/\b(?:today|tonight)\b/i.test(s)) add(plus(now, 0), 'today');
  for (const m of s.matchAll(/\b(?:on |this |next |coming )?(Sunday|Monday|Tuesday|Wednesday|Thursday|Friday|Saturday)\b/g)) add(plus(now, (DAYS.indexOf(m[1]) - now.getDay() + 7) % 7 || 7), m[1]);
  for (const m of s.matchAll(new RegExp(`\\b(${MONTHS.map((x) => `${x.slice(0, 3)}(?:${x.slice(3)})?`).join('|')})\\.? (\\d{1,2})(?:st|nd|rd|th)?\\b(?:,? (20\\d\\d))?`, 'g'))) {
    const month = MONTHS.findIndex((x) => x.startsWith(m[1].slice(0, 3))); let d = new Date(Number(m[3]) || now.getFullYear(), month, Number(m[2]));
    if (!m[3] && daysTo(d, now) < -31) d = new Date(now.getFullYear() + 1, month, Number(m[2]));
    if (d.getMonth() === month) add(d, m[0]);
  }
  // "Friday, December 25" is one day; "January 23 to 26" and two dates are a stretch.
  if (found.size !== 1 || /\b(?:to|through|until|-|–)\s*(?:[A-Z][a-z]+ )?\d{1,2}(?:st|nd|rd|th)?\b(?!:|\s*(?:am|pm|a\.m|p\.m))/i.test(s.replace(/\d{1,2}(?::\d\d)?\s*(?:am|pm)?\s*(?:to|-|–)\s*\d{1,2}(?::\d\d)?\s*(?:am|pm)/gi, ' ')) || /\b(?:every|each|weekdays|weekend|this week|next week|days)\b/i.test(s)) return null;
  return [...found.values()][0];
}

/** What a page lists for that day: table rows with their headings, or the lines under the day's name. At most 3. */
export function dayRows(text, day, now = new Date()) {
  const { date } = day, lines = String(text).split('\n'), away = daysTo(date, now), month = MONTHS[date.getMonth()], dd = date.getDate(), wd = DAYS[date.getDay()], out = [];
  const mon = `${month.slice(0, 3)}(?:${month.slice(3)})?\\.?`, week = `${wd.slice(0, 3)}(?:${wd.slice(3)})?\\.?`, num = `0?${dd}(?:st|nd|rd|th)?(?!\\d)`;
  const names = [`(?:${week},? )?${mon} ${num}(?:,? ${date.getFullYear()})?`, `(?:${week},? )?${num} ${mon}(?:,? ${date.getFullYear()})?`, `(?:${week},? )?0?${date.getMonth() + 1}\\/0?${dd}(?:\\/(?:20)?${String(date.getFullYear()).slice(2)})?(?![\\d\\/])`, `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(dd).padStart(2, '0')}`, `${week},? ${num}`];
  // A weekday alone is the next one; with another date beside it ("Sat 26" when the 19th is meant) it is another day. "Saturday 10 am" is hours.
  if (away >= 0 && away <= 6) names.push(`${week}(?!,? (?:[A-Z][a-z]{2,8}\\.? )?\\d{1,2}(?:st|nd|rd|th)?(?!\\d| ?(?:[ap]\\.?m|:|-|–)))`);
  if (away === 1) names.push('Tomorrow');
  if (away === 0) names.push('Today');
  const holiday = holidayOn(date, true); if (holiday) names.push(holiday.replace(/[.']/g, '.'));
  const starts = new RegExp(`^[\\s*#|-]*(?:${names.join('|')})(?=$|[\\s:,|*(–-])`, 'i'), night = /^[\s*#|-]*[\w', .]{3,24}\b(?:night|overnight|evening)\b/i;
  // Any other day's name ends the lines of this one.
  const anyDay = new RegExp(`^[\\s*#|-]*(?:(?:${DAYS.map((d) => `${d.slice(0, 3)}(?:${d.slice(3)})?`).join('|')})\\b|(?:${MONTHS.map((m) => m.slice(0, 3)).join('|')})[a-z]*\\.? \\d{1,2}\\b|Today\\b|Tonight\\b|Tomorrow\\b|\\d{1,2} \\||(?:Christmas|New Year|Thanksgiving|Independence|Memorial|Labor|Veterans)\\b.{0,8}(?:Day|Eve|Night)?)`, 'i');
  // A post from last week says "TODAY, Thursday, October 22": with a date of its own that is another one, it is not this day.
  const otherDate = (t) => { const dates = [...t.slice(0, 90).matchAll(new RegExp(`\\b(${MONTHS.map((m) => m.slice(0, 3)).join('|')})[a-z]*\\.? (\\d{1,2})(?!\\d)`, 'gi'))]; return dates.length > 0 && !dates.some((m) => m[1].slice(0, 3).toLowerCase() === month.slice(0, 3).toLowerCase() && Number(m[2]) === dd); };
  let head = '', inMonth = false, tableHead = '';
  for (const [i, line] of lines.entries()) {
    if (out.length >= 3) break;
    const t = line.trim(); if (!t) continue;
    const named = t.match(new RegExp(`^#*\\s*(${MONTHS.join('|')})(?: 20\\d\\d)?\\b`)); if (named && t.length < 60) { inMonth = named[1] === month; head = t; }
    // "Dec | Sunrise | Sunset ..." and below it "25 | 6:57 am | ..."
    const cells = t.split('|').map((c) => c.trim());
    if (cells.length > 2) {
      const first = MONTHS.findIndex((m) => m.slice(0, 3).toLowerCase() === cells[0].slice(0, 3).toLowerCase() && /^[a-z]{3,9}\.?$/i.test(cells[0]));
      if (first >= 0) { inMonth = first === date.getMonth(); tableHead = t; continue; }
      if (/^(?:date|day)\b/i.test(cells[0])) { tableHead = t; continue; }
      if (inMonth && new RegExp(`^${num}$`).test(cells[0])) { out.push(`${tableHead ? `${tableHead.slice(0, 200)}\n  ` : head ? `${head}: ` : ''}${t.slice(0, 260)}`); continue; }
    }
    if (!starts.test(t) || night.test(t) || otherDate(t)) continue;
    // A bare "Today" belongs to the post it stands in: the date just above it says which day that was.
    if (/^\W*(?:today|tomorrow)\b/i.test(t) && lines.slice(Math.max(0, i - 8), i).reverse().map((l) => l.trim()).filter(Boolean).slice(0, 4).some(otherDate)) continue;
    if (cells.length > 2) { out.push(`${tableHead ? `${tableHead.slice(0, 200)}\n  ` : ''}${t.slice(0, 260)}`); continue; }
    if (t.length > 40) { if (t.length < 400) out.push(t); continue; }
    if (/\d|closed/i.test(t.replace(starts, ''))) { out.push(t); continue; } // "Saturday 10 am - 2 pm": all on its own line
    const under = [];
    for (const next of lines.slice(i + 1, i + 14)) { const n = next.trim(); if (!n || /^[-*_]$/.test(n)) { if (under.length) { if (!n) continue; break; } continue; } if (anyDay.test(n) || /^#/.test(n)) break; under.push(n); if (under.join(' ').length > 220 || under.length >= 4) break; }
    if (under.some((u) => /\d/.test(u))) out.push(`${t}: ${under.join(', ').slice(0, 260)}`);
  }
  return [...new Set(out)];
}

/** The note for the top of a page, or ''. */
export function dayNote(text, request, now = new Date()) {
  const day = askedDay(request, now); if (!day) return '';
  const rows = dayRows(text, day, now); if (!rows.length) return '';
  const { date, said } = day, full = `${DAYS[date.getDay()]}, ${MONTHS[date.getMonth()]} ${date.getDate()}, ${date.getFullYear()}`;
  return `THE DAY ASKED ABOUT: ${said === full ? '' : `${said} is `}${full}. What this page lists for exactly that day (use this, not another day's row):\n${rows.map((r) => `- ${r}`).join('\n')}\n\n`;
}
