// The day_trip tool: a one-day trip planned in code. Drive there (OSRM), then sights and a lunch spot from
// OpenStreetMap, each open at its planned time on that day, with its hours and a link, in time order, and
// the drive home. Asked for a Saturday in New Orleans with 3 places and a lunch spot, each with hours and a
// link, the 9B model searched the web nine times, kept 2 places, and wrote clock times nothing gave it, which
// the fact check sent back until time ran out, in every round (g-nola-day, 2026-11-05/06). Here every time
// it can quote is computed and written out, and every hour and link comes from the map's own record.
import { normalizeDate } from './records.js';
import { overpass } from './places.js';
import { route } from './directions.js';
import { findPlace } from './weather.js';

const DAYS = ['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa'];
const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const pad = (n) => String(n).padStart(2, '0');
export const clock = (min) => { const h = Math.floor(min / 60) % 24; const m = Math.round(min % 60); return `${((h + 11) % 12) + 1}:${pad(m)} ${h < 12 ? 'AM' : 'PM'}`; };

// "off" or "10:00-17:00,19:00-22:00" -> [[open, close], ...] in minutes.
const spansOf = (s) => (/off|closed/i.test(s) ? [] : [...s.matchAll(/(\d{1,2}):(\d\d)-(\d{1,2}):(\d\d)/g)].map((x) => {
  const open = Number(x[1]) * 60 + Number(x[2]);
  const close = Number(x[3]) * 60 + Number(x[4]);
  return [open, close <= open ? close + 1440 : close]; // past midnight
}));

// The same hours in other spellings: "Monday-Friday 9am-5pm", "mo - fr 09:00 - 17:00", "Mo-Fr 08:00-12:00, Sa 09:00-11:00".
const usual = (text) => String(text || '')
  .replace(/\b(mon|tues?|wed(?:nes)?|thu(?:rs)?|fri|sat(?:ur)?|sun)(?:day)?s?\b/gi, (d) => d[0].toUpperCase() + d[1].toLowerCase())
  .replace(/\b(mo|tu|we|th|fr|sa|su)\b/gi, (d) => d[0].toUpperCase() + d[1].toLowerCase())
  .replace(/\b(\d{1,2})(?::(\d\d))?\s*([ap])\.?m\b\.?/gi, (_, h, m, ap) => `${String((Number(h) % 12) + (/p/i.test(ap) ? 12 : 0)).padStart(2, '0')}:${m || '00'}`)
  .replace(/\s*[-–]\s*(?=\d|[A-Z][a-z])/g, '-')
  .replace(/(\d:\d\d\+?),\s*(?=(?:Mo|Tu|We|Th|Fr|Sa|Su)\b)/g, '$1; ');

const MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
// Is it the nth (-1 = last) such weekday of its month?
const isNth = (d, wd, n) => d.getDay() === wd && (n > 0 ? Math.ceil(d.getDate() / 7) === n : new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate() - d.getDate() < 7);
// The holiday a date is, or ''. Outside the US only the two kept nearly everywhere.
export function holidayOn(d, us = true) {
  const md = `${d.getMonth() + 1}-${d.getDate()}`, m = d.getMonth();
  if (md === '1-1') return "New Year's Day";
  if (md === '12-25') return 'Christmas Day';
  if (!us) return '';
  return { '6-19': 'Juneteenth', '7-4': 'Independence Day', '11-11': 'Veterans Day' }[md] || (m === 10 && isNth(d, 4, 4) ? 'Thanksgiving' : m === 0 && isNth(d, 1, 3) ? 'Martin Luther King Jr. Day'
    : m === 1 && isNth(d, 1, 3) ? "Presidents' Day" : m === 4 && isNth(d, 1, -1) ? 'Memorial Day' : m === 8 && isNth(d, 1, 1) ? 'Labor Day' : m === 9 && isNth(d, 1, 2) ? 'Columbus Day' : '');
}
// The hours a listing gives for this very date: its holiday rule ("PH closed") or a dated one ("Dec 24-26 off",
// "Nov Th[4] off"). undefined = it says nothing about it. A New Year's Day plan went to a museum listed "PH closed" (2026-12-24).
export function hoursOn(text, d, holiday) {
  let found;
  for (const rule of usual(text).replace(/"[^"]*"/g, ' ').split(/\s*;\s*/)) {
    const m = rule.trim().match(/^(.*?)[\s:]*\b(off|closed|(?:\d{1,2}:\d\d-\d{1,2}:\d\d\+?,?\s*)+)$/i);
    if (!m) continue;
    const head = m[1].trim(), nth = head.match(/^([A-Z][a-z]{2}) (Mo|Tu|We|Th|Fr|Sa|Su)\[(-1|[1-5])\]$/);
    let hit = !!holiday && /(^|,)\s*PH\b(?!\s*[+-])/.test(head);
    if (nth) hit = MONTH_NAMES[d.getMonth()] === nth[1] && isNth(d, DAYS.indexOf(nth[2]), Number(nth[3]));
    else if (/^[A-Z][a-z]{2} ?\d/.test(head)) {
      const today = d.getMonth() * 100 + d.getDate();
      let month = -1, read = true;
      const parts = head.split(/\s*,\s*/).map((p) => {
        const r = p.match(/^(?:([A-Z][a-z]{2}) ?)?(\d{1,2})(?:\s*-\s*(?:([A-Z][a-z]{2}) ?)?(\d{1,2}))?$/);
        if (!r || (r[1] && !MONTH_NAMES.includes(r[1])) || (r[3] && !MONTH_NAMES.includes(r[3]))) { if (p !== 'PH') read = false; return false; }
        if (r[1]) month = MONTH_NAMES.indexOf(r[1]);
        const a = month * 100 + Number(r[2]);
        if (r[3]) month = MONTH_NAMES.indexOf(r[3]);
        const b = r[4] ? month * 100 + Number(r[4]) : a;
        return a <= b ? today >= a && today <= b : today >= a || today <= b; // "Dec 24-Jan 2" runs over the new year
      });
      hit ||= read && parts.some(Boolean);
    }
    if (hit) found = spansOf(m[2]); // a later rule replaces an earlier one
  }
  return found;
}

// OpenStreetMap opening_hours -> for each weekday (0 = Sunday) a list of [open, close] in minutes, or null
// when the text is a form this doesn't read (then the hours are shown as written and not checked).
// Reads the common forms: "Mo-Su 09:00-17:00", "Tu-Sa 10:00-17:00; Su 12:00-17:00; Mo off",
// "Mo-Fr 11:00-14:00,17:00-22:00", "Mo,We-Fr 9:00-18:00", "24/7", "09:00-17:00" (every day).
export function parseHours(text) {
  const s = usual(text).trim();
  if (!s) return null;
  if (/^24\/7$/.test(s)) return DAYS.map(() => [[0, 1440]]);
  const week = DAYS.map(() => []);
  // A quoted note ("by appointment") is shown with the hours as written; the times around it still count.
  for (let rule of s.replace(/"[^"]*"/g, ' ').split(/\s*;\s*/).map((r) => r.trim()).filter(Boolean)) {
    // Holidays and dated exceptions ("PH off", "Dec 25 off", "easter -47 days off") aren't the day asked
    // about; "Mo,PH off" still closes Mondays.
    if (/^(PH|SH)(\s*,\s*(PH|SH))*\s/.test(rule)) continue; // only holidays
    rule = rule.replace(/(^|,)\s*(PH|SH)\b(?=\s*[,\s])/g, '$1').replace(/^,\s*/, '').trim();
    if (!rule) continue;
    // A rule for certain dates ("Dec 30 10:00-15:00", "Nov Th[4] off") is a holiday exception: skipped.
    // A season ("Apr-Oct Mo-Su 09:00-18:00") may be the day asked about: not read.
    if (/\b(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\s*\d{1,2}\b|\[|easter/.test(rule)) continue;
    if (/\b(week|Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\b/.test(rule)) return null;
    if (/sunrise|sunset/.test(rule)) return null;
    const m = rule.match(/^((?:(?:Mo|Tu|We|Th|Fr|Sa|Su)(?:-(?:Mo|Tu|We|Th|Fr|Sa|Su))?,?\s*)+)?\s*(off|closed|(?:\d{1,2}:\d\d-\d{1,2}:\d\d\+?,?\s*)+)$/i);
    if (!m) return null;
    let days = [0, 1, 2, 3, 4, 5, 6];
    if (m[1]) {
      days = [];
      for (const part of m[1].split(/[,\s]+/).filter(Boolean)) {
        const [a, b] = part.split('-').map((d) => DAYS.indexOf(d));
        if (a < 0 || (b !== undefined && b < 0)) return null;
        for (let d = a, i = 0; i < 7; d = (d + 1) % 7, i++) { days.push(d); if (b === undefined || d === b) break; }
      }
    }
    const spans = spansOf(m[2]);
    for (const d of days) week[d] = spans; // a later rule for the same day replaces an earlier one
  }
  return week;
}

// Is the place open for the whole visit [from, to) on that weekday? true, false, or null (hours unknown).
export function openFor(week, day, from, to) {
  if (!week) return null;
  return week[day].some(([o, c]) => o <= from && c >= to);
}

const dayHours = (week, day) => (!week ? '' : week[day].length ? week[day].map(([o, c]) => `${clock(o)} - ${clock(c)}`).join(', ') : 'closed');

const miles = (a, b) => {
  const R = 3958.8, rad = Math.PI / 180;
  const x = Math.sin(((b.lat - a.lat) * rad) / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(((b.lon - a.lon) * rad) / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(x));
};
// Across town: straight-line miles x 1.4 at about 20 mph in a city, plus 5 minutes to park; 5-minute steps.
export const hop = (a, b) => Math.max(5, Math.ceil(((miles(a, b) * 1.4) / 20) * 60 / 5) * 5 + 5);
// Real driving minutes between the candidate stops (one OSRM table request), as a hop function; null if the router
// didn't answer. Straight lines planned Fort Pickens -> Fort Barrancas as 10 minutes across the bay channel; by road
// it's most of an hour (2026-11-19 tool tour). Pairs the router can't connect count as 999 minutes (unreachable).
export async function driveMatrix(points, fetchImpl = fetch) {
  if (points.length < 2 || points.length > 90) return null;
  try {
    const coords = points.map((p) => `${Number(p.lon).toFixed(5)},${Number(p.lat).toFixed(5)}`).join(';');
    const res = await fetchImpl(`https://router.project-osrm.org/table/v1/driving/${coords}?annotations=duration`, { headers: { 'user-agent': 'AgentStudio/1.0 (local assistant)' }, signal: AbortSignal.timeout(20000) });
    if (!res.ok) return null;
    const j = await res.json();
    if (j.code !== 'Ok' || !Array.isArray(j.durations)) return null;
    const at = new Map(points.map((p, i) => [p, i]));
    return (a, b) => {
      const i = at.get(a), k = at.get(b);
      if (i === undefined || k === undefined) return hop(a, b);
      const s = j.durations[i]?.[k];
      return s == null ? 999 : Math.max(5, Math.ceil(s / 60 / 5) * 5 + 5); // + 5 minutes to park
    };
  } catch { return null; }
}
// A stop more than this many minutes' drive from the last one isn't part of the same day out.
const MAX_HOP = 45;
const hopStraight = (a, b) => hop(a, b);

const wikiLink = (t) => { const m = String(t.wikipedia || '').match(/^(\w\w):(.+)$/); return m ? `https://${m[1]}.wikipedia.org/wiki/${encodeURIComponent(m[2].replace(/ /g, '_'))}` : ''; };
const LONG = /^(museum|zoo|aquarium|theme_park|gallery)$/;

// A map element -> a candidate stop: { name, kind, lat, lon, link, hours, week, addr, score, minutes }.
export function stopFrom(e, center, { interests = '' } = {}) {
  const t = e.tags || {};
  const lat = e.lat ?? e.center?.lat;
  const lon = e.lon ?? e.center?.lon;
  const link = t.website || t['contact:website'] || t.url || wikiLink(t);
  if (!t.name || !link || lat === undefined) return null;
  const kind = t.tourism || t.historic || t.leisure || t.amenity || 'place';
  const week = parseHours(t.opening_hours);
  const dist = miles(center, { lat, lon });
  const words = String(interests).toLowerCase().split(/[^a-z]+/).filter((w) => w.length > 3);
  const about = `${t.name} ${kind} ${t.museum || ''} ${t.cuisine || ''} ${t.description || ''}`.toLowerCase();
  // How well known: a Wikipedia article and names in other languages (the map has no ratings or visits);
  // hours it can check that day count more than hours it can only show.
  const langs = Object.keys(t).filter((k) => /^name:[a-z]{2,3}$/.test(k)).length;
  const score = (t.wikidata ? 3 : 0) + (t.wikipedia ? 2 : 0) + Math.min(4, langs / 2) + (week ? 3 : t.opening_hours ? 1 : 0) + (/museum|attraction|zoo|aquarium/.test(kind) ? 1 : 0)
    // What the user said they like outweighs fame: a jazz lover gets the jazz club over the famous museum.
    + (words.some((w) => about.includes(w.replace(/s$/, ''))) ? 8 : 0) - Math.min(4, dist / 1.5);
  const addr = [[t['addr:housenumber'], t['addr:street']].filter(Boolean).join(' '), t['addr:city']].filter(Boolean).join(', ');
  return { name: t.name, kind: kind.replace(/_/g, ' '), cuisine: (t.cuisine || '').replace(/_/g, ' ').replace(/;/g, ', '), lat, lon, link, hours: t.opening_hours || '', week, addr, score, minutes: LONG.test(kind) ? 120 : 60 };
}

// The plan, in code: from the arrival time, each next stop is the best-scoring one (a little less for every
// minute away) that is open for its whole visit, or whose hours aren't listed; lunch goes in the first gap at
// or after 11:30 AM. Returns { rows: [{ start, end, stop, lunch, open }], end }.
export function planDay({ arrive, sights, lunches, stops = 3, day, startAt, hop = hopStraight }) {
  const rows = [];
  let now = arrive;
  let here = startAt;
  const left = [...sights];
  let lunched = !lunches.length;
  const usedNames = new Set();
  let waits = 0;
  while (rows.filter((r) => !r.lunch).length < stops || !lunched) {
    if (!lunched && (now >= 11 * 60 + 30 || rows.filter((r) => !r.lunch).length >= stops)) {
      const pick = lunches.filter((l) => !usedNames.has(l.name)).map((l) => {
        const at = now + hop(here, l);
        return { l, at, open: openFor(l.week, day, at, at + 60), cost: l.score - hop(here, l) / 10, far: hop(here, l) > MAX_HOP };
      }).filter((x) => x.open !== false && !x.far).sort((a, b) => b.cost - a.cost)[0];
      lunched = true;
      if (pick) { rows.push({ start: pick.at, end: pick.at + 60, stop: pick.l, lunch: true, open: pick.open }); usedNames.add(pick.l.name); now = pick.at + 60; here = pick.l; }
      continue;
    }
    const pick = left.filter((s) => !usedNames.has(s.name)).map((s) => {
      const at = now + hop(here, s);
      return { s, at, open: openFor(s.week, day, at, at + s.minutes), cost: s.score - hop(here, s) / 10, far: hop(here, s) > MAX_HOP };
    }).filter((x) => x.open !== false && !x.far).sort((a, b) => b.cost - a.cost)[0];
    if (!pick) {
      // Nothing open yet (a day in town starting at 8 AM): wait for the next place to open, once per hour.
      const next = Math.min(...left.filter((s) => !usedNames.has(s.name) && s.week).flatMap((s) => s.week[day].map(([o]) => o)).filter((o) => o > now));
      if (!Number.isFinite(next) || next - now > 240 || ++waits > 4) break;
      now = next; // there at opening plus the minutes across town
      continue;
    }
    rows.push({ start: pick.at, end: pick.at + pick.s.minutes, stop: pick.s, open: pick.open });
    usedNames.add(pick.s.name);
    now = pick.at + pick.s.minutes;
    here = pick.s;
  }
  return { rows, end: now };
}

// "2027-01-23", "Saturday" (the next one, today counting), "tomorrow", "Dec 28", "this weekend" -> { date: Date, day }. What it can't read
// is said: "tomorrow" and "December 28" were planned for today, with today's opening hours (found 2026-12-24).
export function tripDate(when, today = new Date()) {
  const s = String(when || '').trim().replace(/^(?:sun|mon|tues?|wed(?:nes)?|thu(?:rs)?|fri|sat(?:ur)?)(?:day)?,?\s+(?=[a-z]{3,9}\.? \d|\d)/i, '');
  const d = new Date(today.getFullYear(), today.getMonth(), today.getDate()), on = (x) => ({ date: x, day: x.getDay() });
  if (!s) return on(d);
  const named = s.match(/^(?:on |this |next |coming )*(sun|mon|tue|wed|thu|fri|sat)[a-z]*$/i), weekend = /\bweekend\b/i.test(s);
  if (named || weekend) {
    const i = weekend ? 6 : DAY_NAMES.findIndex((n) => n.toLowerCase().startsWith(named[1].toLowerCase()));
    if (weekend && d.getDay() === 0) return on(d); // Sunday is still this weekend
    d.setDate(d.getDate() + ((i - d.getDay() + 7) % 7));
    return on(d);
  }
  const iso = normalizeDate(s, today);
  if (!iso) throw new Error(`Couldn't tell which day "${s}" is. Give it as YYYY-MM-DD, or say "Saturday", "tomorrow" or "December 28".`);
  const [y, m, dd] = iso.split('-').map(Number);
  return on(new Date(y, m - 1, dd));
}

const SIGHTS = (r, lat, lon) => `[out:json][timeout:20];(nwr["tourism"~"^(museum|attraction|gallery|zoo|aquarium|theme_park|viewpoint)$"]["name"](around:${r},${lat},${lon});nwr["historic"]["name"]["wikidata"](around:${r},${lat},${lon});nwr["leisure"~"^(park|garden)$"]["name"]["wikidata"](around:${r},${lat},${lon}););out center tags 300;`;
const EATS = (r, lat, lon) => `[out:json][timeout:25];nwr["amenity"="restaurant"]["name"](around:${r},${lat},${lon});out center tags 200;`;

// The map's name index (Nominatim) as Overpass-shaped elements, for words in a box around a point; null if
// it answered nothing at all. One request a second, as its rules ask.
async function nominatim(words, center, radiusMiles) {
  const d = radiusMiles / 69;
  const box = [center.lon - d * 1.3, center.lat + d, center.lon + d * 1.3, center.lat - d].join(',');
  const out = [];
  let answered = false;
  for (const [i, q] of words.entries()) {
    if (i) await new Promise((r) => setTimeout(r, 1100));
    try {
      const res = await fetch(`https://nominatim.openstreetmap.org/search?q=${encodeURIComponent(q)}&viewbox=${box}&bounded=1&format=jsonv2&limit=20&extratags=1&addressdetails=1`, { headers: { 'user-agent': 'AgentStudio/1.0 (local assistant)' }, signal: AbortSignal.timeout(20000) });
      if (!res.ok) continue;
      answered = true;
      for (const e of await res.json()) {
        const a = e.address || {};
        out.push({ lat: Number(e.lat), lon: Number(e.lon), tags: { ...(e.extratags || {}), name: e.name, [e.category]: e.type, 'addr:housenumber': a.house_number, 'addr:street': a.road } });
      }
    } catch { /* busy: the next word */ }
  }
  return answered ? out : null;
}

const isUS = (p, asked) => (p.country_code ? p.country_code === 'US' : /,\s*([A-Z]{2}|USA?)$/.test(String(asked).trim()));
export async function dayTrip({ from, to, date, stops = 3, lunch = true, start = '8:00 AM', interests = '' }, deps = {}) {
  if (!to) throw new Error('Give to: the city or town for the day trip, e.g. "New Orleans, LA" (and from: where the user starts).');
  const ask = deps.overpass || overpass;
  const n = Math.min(6, Math.max(1, Number(stops) || 3));
  const { date: d, day } = tripDate(date, deps.today);
  const startMin = (() => { const m = String(start).match(/(\d{1,2})(?::(\d\d))?\s*([ap])?/i); if (!m) return 480; let h = Number(m[1]) % 12; if (/p/i.test(m[3] || '') || (!m[3] && Number(m[1]) === 12)) h += 12; return h * 60 + Number(m[2] || 0); })();
  let driveMin = 0;
  let driveLine = '';
  let place;
  if (from) {
    const { a, b, r } = await (deps.route || route)(from, to);
    if (!r) throw new Error(`No driving route found from ${from} to ${to}.`);
    driveMin = Math.ceil(r.duration / 60 / 5) * 5;
    const hm = `${Math.floor(r.duration / 3600)} h ${Math.round((r.duration % 3600) / 60)} min`;
    driveLine = `Driving: ${Math.round(r.distance / 1609.344)} miles, about ${hm} each way (OSRM, no traffic; planned as ${Math.floor(driveMin / 60)} h ${driveMin % 60} min).`;
    place = { latitude: b.latitude, longitude: b.longitude, name: b.label || b.name || to, us: isUS(b, to) };
  } else {
    const p = await (deps.findPlace || findPlace)(to);
    place = { latitude: p.latitude, longitude: p.longitude, name: p.name, us: isUS(p, to) };
  }
  const center = { lat: place.latitude, lon: place.longitude };
  // All four Overpass servers were busy for a Denver plan (2026-11-06): the map's name index, then.
  const els = (await ask(SIGHTS(5000, center.lat, center.lon))) ?? await (deps.nominatim || nominatim)(['museum', 'tourist attraction', 'park', 'zoo'], center, 3);
  if (els === null) throw new Error(`The OpenStreetMap map servers are busy. Use web_search for "things to do in ${to}" and places for a restaurant instead.`);
  const seen = new Set();
  // The place asked for, when it is itself a sight ("Fort Pickens, FL"), is the first stop: the plan for Fort Pickens
  // went to Fort Barrancas and a lighthouse and never to Fort Pickens (2026-11-19 tool tour). Of two map entries with
  // the same name the better one is kept (sorted before de-duplicating; the first one seen was kept, a weak copy).
  const target = String(to).split(',')[0].trim().toLowerCase();
  const holiday = holidayOn(d, place.us);
  // The date's own hours, where a listing gives them, stand in for that weekday's.
  const onDate = (s) => { const own = s && hoursOn(s.hours, d, holiday); return own ? { ...s, ownHours: true, week: (s.week || DAYS.map(() => own)).map((x, i) => (i === day ? own : x)) } : s; };
  const sights = els.map((e) => onDate(stopFrom(e, center, { interests }))).filter((s) => s && !/\bwreck\b/i.test(s.kind))
    .map((s) => (target.length > 4 && s.name.toLowerCase() === target ? { ...s, score: s.score + 20, asked: true } : s))
    .sort((a, b) => b.score - a.score).filter((s) => !seen.has(s.name.toLowerCase()) && seen.add(s.name.toLowerCase())).slice(0, 25);
  if (!sights.length) return `No sights with a website found on OpenStreetMap within 3 miles of ${place.name}. Use web_search for "things to do in ${to}".\nCOUNTS: STOPS NOT SCHEDULED=${n}; LUNCH NOT PLANNED=${lunch?1:0}`;
  let lunches = [];
  if (lunch) {
    const top = sights.slice(0, Math.min(3, sights.length));
    const mid = { lat: top.reduce((s, x) => s + x.lat, 0) / top.length, lon: top.reduce((s, x) => s + x.lon, 0) / top.length };
    const eats = (await ask(EATS(1600, mid.lat, mid.lon))) ?? (await (deps.nominatim || nominatim)(['restaurant'], mid, 1)) ?? [];
    lunches = eats.map((e) => onDate(stopFrom(e, mid))).filter(Boolean).sort((a, b) => b.score - a.score).slice(0, 15);
  }
  const arrive = startMin + driveMin;
  // Tests that hand in their own map data plan with straight lines unless they hand in a drive matrix too.
  const matrix = deps.driveMatrix ?? (deps.overpass ? null : driveMatrix);
  const driving = matrix ? await matrix([center, ...sights, ...lunches]) : null;
  const plan = planDay({ arrive, sights, lunches, stops: n, day, startAt: center, ...(driving ? { hop: driving } : {}) });
  const when = `${DAY_NAMES[day]} ${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const lines = [`Day trip${from ? ` from ${from}` : ''} to ${place.name}, ${when}, planned in code (sights, hours and links from OpenStreetMap; drive from OSRM):`];
  lines.push(`COUNTS: STOPS NOT SCHEDULED=${Math.max(0,n-plan.rows.filter(r=>!r.lunch).length)}; LUNCH NOT PLANNED=${lunch&&!plan.rows.some(r=>r.lunch)?1:0}; HOURS NOT VERIFIED=${plan.rows.filter(r=>!r.stop.week).length}`);
  if (driveLine) lines.push(driveLine);
  let i = 1;
  if (from) lines.push(`${i++}. ${clock(startMin)}: leave ${from}; arrive about ${clock(arrive)}.`);
  for (const r of plan.rows) {
    const s = r.stop;
    const hours = s.week ? `${DAY_NAMES[day]} hours: ${dayHours(s.week, day)} (listed as "${s.hours}")` : s.hours ? `hours as listed: "${s.hours}" (not checked for ${DAY_NAMES[day]})` : 'hours not listed on OpenStreetMap: check the link';
    lines.push(`${i++}. ${clock(r.start)} - ${clock(r.end)}: ${r.lunch ? 'Lunch at ' : ''}${s.name} (${s.kind}${s.cuisine ? `, ${s.cuisine}` : ''})${s.addr ? `, ${s.addr}` : ''}. ${hours}. ${s.link}`);
  }
  if (from) lines.push(`${i++}. ${clock(plan.end)}: drive home; back in ${from.split(',')[0]} about ${clock(plan.end + driveMin)}.`);
  const short = plan.rows.filter((r) => !r.lunch).length < n;
  const unsaid = holiday ? plan.rows.filter((r) => !r.stop.ownHours).map((r) => r.stop.name) : [];
  if (holiday) lines.push('', `This is ${holiday}, when many places close or keep shorter hours.${unsaid.length ? ` The listings of ${unsaid.join(', ')} don't say what they do on holidays: tell the user to call or check the link first.` : ''}`);
  lines.push('', `Notes: the times are a plan (the drive, about 2 hours at a museum, zoo or aquarium and 1 hour elsewhere, and the minutes across town between stops), so say "planned" when you give them. Hours are community-entered on OpenStreetMap: tell the user to check each link before going.${short ? ` Only ${plan.rows.filter((r) => !r.lunch).length} of the ${n} stops asked for fit (open then and within 45 minutes' drive of the last stop): add others from web_search, with their hours from their own pages.` : ''}${lunch && !plan.rows.some((r) => r.lunch) ? ' No restaurant with a website was found near the stops: use places "restaurant" or web_search for lunch.' : ''}`);
  return lines.join('\n');
}
