// Fact check: before an agent finishes, every concrete value in its answer (prices, percentages,
// versions, notable numbers, links, file paths) must appear in something a tool actually returned
// during the task. Small models fill gaps with plausible values: in testing a car-rental answer
// claimed fees were included, a desktop answer invented a folder path, a CVE answer garbled scores.
import fs from 'node:fs';

// Whether a file path in an answer exists. Replays of saved answers set this (setFileExists): files a frozen answer
// names lived in task folders that were later cleaned up, and the replay must decide as it did when the answer was
// saved (2026-11-17: removing old workspaces/eval folders changed 2 of 94 frozen decisions).
let fileExists = (p) => fs.existsSync(p);
export function setFileExists(fn) { fileExists = typeof fn === 'function' ? fn : (p) => fs.existsSync(p); }
import { COUPON_SITES } from './sites.js';

const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
// Stores that print the cents raised ("$ 237 . 97" on Home Depot) read as $237.97 (browse-r3, 2026-11-01).
const joinCents = (s) => String(s).replace(/\$ ?(\d[\d,]*) \. (\d\d)(?!\d)/g, '$$$1.$2');
const normalize = (s) => joinCents(s).toLowerCase().replace(/(\d),(?=\d{3}\b)/g, '$1');
const urlKey = (u) => u.toLowerCase().replace(/^https?:\/\/(www\.)?/, '').replace(/[?#].*$/, '').replace(/\/+$/, '');

function hasNumber(evidence, num) {
  return new RegExp(`(?<![\\d.])${esc(num)}(?![\\d]|\\.\\d)`).test(evidence);
}

// A per-night, per-day or per-person share of a source amount, for a count the answer names ("$131
// for 3 nights" -> "$43.67/night" or "$44"). A trip answer was sent back to prove $131 / 3 in Python.
function perUnit(v, decimals, sourceValues, text) {
  const counts = [...new Set([...String(text).matchAll(/\b(\d{1,2})\s*(?:nights?|days?|people|persons?|travell?ers?|guests?|adults?|months?|weeks?|ways?)\b/gi)].map((m) => Number(m[1])).filter((n) => n >= 2 && n <= 31))];
  const tol = decimals ? 0.5 * 10 ** -decimals + 1e-9 : 0.5;
  return counts.some((n) => sourceValues.some((a) => Math.abs(a / n - v) <= tol || Math.abs(a * n - v) <= tol));
}

// Returns [{ value, kind }] for values in `answer` that no evidence supports.
// now: "today" for the checks that compare dates (a replay of saved answers uses the day they were saved).
export function unsupportedClaims(answer, evidence, context = '', now = new Date()) {
  const text = String(answer).replace(/```[\s\S]*?```/g, ' ').replace(/`[^`\n]*`/g, (m) => (/^`[A-Za-z]:\\|^`\//.test(m) ? m.slice(1, -1) : ' '));
  // Pure computed numbers from run_python are isolated from general evidence so they can only exempt
  // plain 'number' claims — never prices, times, admission, phone numbers, dates, versions, or links.
  const computedNums = new Set();
  const cleanEvidence = String(evidence).replace(/^\[Computed numbers: ([^\]]+)\]\s*$/gm, (_, list) => {
    for (const tok of list.split(/,\s*/)) {
      const n = normalize(tok.trim());
      if (n) {
        computedNums.add(n);
        computedNums.add(n.replace(/\.0+$/, ''));
      }
    }
    return '';
  });
  const linked = normalize(`${cleanEvidence}\n${context}`);
  // 2026-11-09: URL paths/query parameters identify sources; their digits are not quoted facts.
  const ev = linked.replace(/https?:\/\/[^\s)\]>"'`|*]+/g, ' ');
  const out = new Map();
  const flag = (value, kind) => { if (!out.has(value)) out.set(value, kind); };

  for (const m of text.matchAll(/https?:\/\/[^\s)\]>"'`|*]+/g)) {
    const url = m[0].replace(/[.,;:!]+$/, '');
    const key = urlKey(url);
    const host = key.split('/')[0];
    const bare = !key.includes('/');
    if (!linked.includes(key) && !(bare && linked.includes(host))) flag(url, 'link');
  }
  const prose = text.replace(/https?:\/\/[^\s)\]>"'`|*]+/g, ' ');

  // A value rounded from a source number counts ("75%" for 75.18%, "$144" for $143.87): an agent was
  // sent back over "75%" and then re-measured a live value that changed on every reading.
  let decimalsInEv, percentsInEv;
  const near = (list, value) => {
    const v = Number(value);
    // "930.0" for 929.941 is a whole-number rounding written with a padding zero, not a one-decimal claim.
    const dec = String(value).split('.')[1] || '';
    const tol = 0.5 * 10 ** -(/^0*$/.test(dec) ? 0 : dec.length) + 1e-9;
    return list.some((x) => Math.abs(x - v) <= tol);
  };
  const roundedFromDecimal = (value) => near(decimalsInEv ??= [...new Set(ev.match(/\d+\.\d+/g) || [])].map(Number), value);
  const roundedFromPercent = (value) => near(percentsInEv ??= [...ev.matchAll(/(\d+(?:\.\d+)?)\s?(?:%|percent)/g)].map((x) => Number(x[1])), value);

  // A total that is the plain sum of the prices the answer lists (one per line, or one table column) is
  // the answer's own arithmetic, not an invented price: "Total: $36.60" under five listed sale prices
  // was shown as unverified (2026-11-10). The listed prices are still checked one by one.
  const sumOfListed = (value) => {
    const rows = prose.split('\n').filter((l) => !/\b(?:total|sum|altogether|in all|adds? up|comes? to)\b/i.test(l))
      .map((l) => [...l.matchAll(/\$\s?(\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?)/g)].map((x) => Number(x[1].replace(/,/g, ''))))
      .filter((r) => r.length);
    for (let k = 0; k < 4; k++) {
      const col = rows.filter((r) => r.length > k).map((r) => r[k]);
      if (col.length >= 2 && Math.abs(col.reduce((n, x) => n + x, 0) - value) <= 0.01) return true;
    }
    return false;
  };
  // Thousands groups only: "$184, Budget" must not read as "184,".
  for (const m of prose.matchAll(/\$\s?(\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?)/g)) {
    const num = normalize(m[1]).replace(/\.0+$/, '');
    if (!hasNumber(ev, num) && !hasNumber(ev, `${num}.00`) && !roundedFromDecimal(num) && !sumOfListed(Number(num))) flag(`$${m[1]}`, 'price');
  }
  for (const m of prose.matchAll(/(?<![\w.])(\d+(?:\.\d+)?)\s?%/g)) {
    if (!new RegExp(`(?<![\\d.])${esc(m[1])}\\s?(%|percent)`).test(ev) && !roundedFromPercent(m[1])) flag(`${m[1]}%`, 'percentage');
  }
  // CVE ids: one the agent never read may be the wrong bug or not exist (sec-1 named EternalBlue's from
  // memory after a port scan, 2026-10-31).
  for (const m of prose.matchAll(/\bCVE-\d{4}-\d{4,7}\b/gi)) {
    if (!ev.includes(m[0].toLowerCase())) flag(m[0].toUpperCase(), 'CVE');
  }
  // Phone numbers: the same ten digits must appear in a source, whatever the separators.
  const phones = new Set();
  const placed = {};
  for (const m of prose.matchAll(/(?<!\d)(?:\+?1[\s.-]?)?\(?(\d{3})\)?[\s.-]?(\d{3})[\s.-](\d{4})(?!\d)/g)) {
    phones.add(m[0]);
    const re = new RegExp(`${m[1]}\\)?[\\s.-]?${m[2]}[\\s.-]?${m[3]}`, 'g');
    if (!ev.match(re)) { flag(m[0].trim(), 'phone number'); continue; } // match, not test: a /g test moves lastIndex
    // One mention that checks out is enough: "Next steps: 1. Call the restaurant at ..." repeats it.
    const key = `${m[1]}${m[2]}${m[3]}`;
    (placed[key] ||= { value: m[0].trim(), ok: false }).ok ||= phoneBelongs(prose, m.index, ev, re);
  }
  for (const p of Object.values(placed)) if (!p.ok) flag(p.value, 'phone number of another place');
  // A phone with an extra group: "(850) 448-221-1200" put the old area code in front of a number
  // already in the new 448 overlay (2026-10-23). The ten digits inside it matched, so check the shape.
  for (const m of prose.matchAll(/(?<![\d-])\(?\d{3}\)?[\s.-]?\d{3}[\s.-]\d{3}[\s.-]\d{4}(?![\d-])/g)) {
    flag(m[0].trim(), `phone number with ${m[0].replace(/\D/g, '').length} digits`);
  }
  for (const m of prose.matchAll(/(?<![\w.])v?(\d+\.\d+\.\d+(?:\.\d+)?)(?!\w|\.\d)/g)) {
    if ([...phones].some((p) => p.includes(m[1]))) continue;
    if (!ev.includes(m[1])) flag(m[1], 'version');
  }
  // Other notable numbers: 3+ digits or decimals (not years, not ones from the request).
  for (const m of prose.matchAll(/(?<![\w.$\-:/]|\d,)(\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d{3,}(?:\.\d+)?|\d+\.\d+)(?![\w%,]|\.\d|:\d)/g)) {
    if ([...phones].some((p) => p.includes(m[1]))) continue;
    const num = normalize(m[1]);
    const n = Number(num);
    if (/^(19|20)\d\d$/.test(num) || out.has(`$${m[1]}`) || [...out.keys()].some((k) => k.includes(m[1]))) continue;
    if (!num.includes('.') && n < 100) continue;
    if (/^\d+\.\d+\.\d+/.test(num)) continue; // versions are checked above
    // A year before 1900 written as one ("the 1811 German Coast Uprising", "in 1718") is a fact like a name,
    // worth sending back for alone: goal-8's New Orleans plan added it from memory (2026-11-01).
    const year = /^1[0-8]\d\d$/.test(num) && /\b(in|since|from|circa|c\.|the|of|by|until|before|after|around|year)\s+$/i.test(prose.slice(Math.max(0, m.index - 12), m.index));
    if (!hasNumber(ev, num) && !hasNumber(ev, num.replace(/\.0+$/, '')) && !roundedFromDecimal(num)) flag(m[1], year ? 'year' : 'number');
  }
  // File paths must exist (or have been mentioned by a tool).
  for (const m of text.matchAll(/(?<![\w])([A-Za-z]:\\[^\s"'`*|<>]+?)(?=[\s"'`*|<>,;)]|\.(\s|$)|$)/g)) {
    const p = m[1].replace(/[.,;:]+$/, '');
    if (!fileExists(p) && !ev.includes(p.toLowerCase())) flag(p, 'file path');
  }
  // Clock times in evidence/context (24-hour like 13:15 or 9:40, and 12-hour like 9:40 AM / 3 PM).
  const evClockMins = [];
  const addClock = (mins) => { if (mins >= 0 && mins < 1440 && !evClockMins.includes(mins)) evClockMins.push(mins); };
  for (const cm of ev.matchAll(/(?<!\d)(\d{1,2}):(\d{2})(?!\d)\s*(?:([ap])\.?\s*m\b\.?)?/gi)) {
    const h = Number(cm[1]); const min = Number(cm[2]);
    if (min > 59 || h > 23) continue;
    if (cm[3]) { if (h >= 1 && h <= 12) addClock((h % 12) * 60 + (/p/i.test(cm[3]) ? 720 : 0) + min); }
    else addClock(h * 60 + min);
  }
  for (const cm of ev.matchAll(/(?<![\d:])(1[0-2]|0?[1-9])\s*([ap])\.?\s*m\b\.?/gi)) {
    addClock((Number(cm[1]) % 12) * 60 + (/p/i.test(cm[2]) ? 720 : 0));
  }
  const evClockCap = evClockMins.length <= 20 ? evClockMins : [];

  // Numbers directly present in ev (plus percent/100 decimals) and elapsed durations between ev clock times.
  const groundedNums = new Set();
  for (const gm of ev.matchAll(/(?<![\w.])(\d+(?:\.\d+)?)(?!\w)/g)) {
    const gv = Number(gm[1]);
    if (Number.isFinite(gv)) groundedNums.add(gv);
  }
  for (const pm of ev.matchAll(/(\d+(?:\.\d+)?)\s?(?:%|percent)/g)) {
    const pv = Number(pm[1]);
    if (Number.isFinite(pv)) groundedNums.add(pv / 100);
  }
  const derivedNums = new Set();
  for (let i = 0; i < evClockCap.length; i++) {
    for (let j = i + 1; j < evClockCap.length; j++) {
      const diff = Math.abs(evClockCap[j] - evClockCap[i]);
      if (diff > 0) {
        derivedNums.add(diff);
        derivedNums.add(Number((diff / 60).toFixed(4)));
        derivedNums.add(Math.floor(diff / 60));
        derivedNums.add(diff % 60);
      }
    }
  }
  const knownNums = new Set([...groundedNums, ...derivedNums]);
  const isKnownNum = (x) => {
    if (!Number.isFinite(x)) return false;
    for (const k of knownNums) {
      if (Math.abs(k - x) <= Math.max(1e-6, Math.abs(x) * 1e-4)) return true;
    }
    return false;
  };
  const unitWord = '(?:hours?|hrs?|minutes?|mins?|seconds?|secs?|days?|km\\/h|mph|km|mi|miles?|stops?|items?|people|persons?|lbs?|kg|oz|euros?|dollars?|eur|usd|gbp)?';
  const numTok = String.raw`[€£$]?\d{1,3}(?:,\d{3})+(?:\.\d+)?|[€£$]?\d+(?:\.\d+)?`;
  // Explicit equations with optional unit words ("12 hours × €65 = €780.00", "201 km / 67 km/h = 3 hours", "215 - 14 = 201").
  const eqRe = new RegExp(`((?:(?:${numTok})(?:\\s+${unitWord})?\\s*[-+−×x*/÷]\\s*)+(?:${numTok})(?:\\s+${unitWord})?)\\s*[=→]\\s*[~≈]?\\s*(${numTok})`, 'gi');
  const eqShown = [];
  for (const m of prose.matchAll(eqRe)) {
    const cleanExpr = m[1].replace(/[€£$]/g, '');
    const tokens = [...cleanExpr.matchAll(/(\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?)|([-+−×x*/÷])/gi)].filter((t) => {
      if (t[1]) return true;
      // Only treat letter 'x' as multiply when not embedded inside a word.
      if (/^x$/i.test(t[2])) return !/[a-z]/i.test(cleanExpr[t.index - 1] || '') && !/[a-z]/i.test(cleanExpr[t.index + 1] || '');
      return true;
    });
    const expr = [];
    for (const t of tokens) {
      if (t[1]) expr.push(Number(normalize(t[1])));
      else if (expr.length && typeof expr[expr.length - 1] === 'number') expr.push(t[2]);
    }
    if (expr.length < 3) continue;
    if (expr.length % 2 === 0) expr.pop();
    const operands = expr.filter((_, k) => k % 2 === 0);
    const resultNum = Number(normalize(m[2].replace(/[€£$]/g, '')));
    let total = operands[0];
    for (let k = 1; k < expr.length; k += 2) {
      const op = expr[k];
      const b = expr[k + 1];
      total = op === '+' ? total + b : (op === '-' || op === '−') ? total - b : (op === '/' || op === '÷') ? (b ? total / b : NaN) : total * b;
    }
    const tol = 0.5 * 10 ** -((m[2].split('.')[1] || '').length) + 1e-9;
    if (Number.isFinite(total) && Math.abs(total - resultNum) <= Math.max(tol, Math.abs(total) * 0.005)) {
      eqShown.push({ operands, result: resultNum, raw: normalize(m[2].replace(/[€£$]/g, '')) });
    }
  }
  // Propagate known derived numbers (up to 3 passes) from same-sentence/line arithmetic.
  const sentences = prose.split(/\n|(?<=[.!?])\s+/).filter(Boolean);
  for (let pass = 0; pass < 3; pass++) {
    let added = false;
    const addDerived = (v) => {
      if (!Number.isFinite(v) || Math.abs(v) > 1e9) return;
      if (!isKnownNum(v)) { derivedNums.add(v); knownNums.add(v); added = true; }
    };
    for (const eq of eqShown) {
      if (eq.operands.every(isKnownNum)) addDerived(eq.result);
    }
    for (const s of sentences) {
      // Explicit binary expressions inside a sentence ("2 × 7", "215 - 14").
      for (const bm of s.matchAll(/(\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?)\s*(?:[a-z/]{1,8}\s+)?([-+−×*/÷]|x(?=\s+\d))\s*(?:[a-z/]{1,8}\s+)?(\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?)/gi)) {
        const a = Number(normalize(bm[1])), b = Number(normalize(bm[3]));
        if (!isKnownNum(a) || !isKnownNum(b)) continue;
        const op = bm[2].toLowerCase();
        if (op === '+') addDerived(a + b);
        else if (op === '-' || op === '−') { addDerived(a - b); addDerived(Math.abs(a - b)); }
        else if (op === '/' || op === '÷') { if (b > 0) addDerived(a / b); }
        else addDerived(a * b);
      }
      // Rate/distance ("201 km at 67 km/h") -> time = 201 / 67.
      for (const rm of s.matchAll(/(\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?)\s*(?:km|mi|miles?)\b[^.!?\n]{0,20}?\bat\s+(\d+(?:\.\d+)?)\s*(?:km\/h|mph)\b|(\d+(?:\.\d+)?)\s*(?:km\/h|mph)\b[^.!?\n]{0,20}?(\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?)\s*(?:km|mi|miles?)\b/gi)) {
        const dist = Number(normalize(rm[1] || rm[4])), rate = Number(normalize(rm[2] || rm[3]));
        if (rate > 0 && isKnownNum(dist) && isKnownNum(rate)) addDerived(dist / rate);
      }
      // Hours <-> minutes conversions ("3 hours (180 minutes)").
      if (/\b(?:hours?|hrs?)\b/i.test(s) && /\b(?:minutes?|mins?)\b/i.test(s)) {
        for (const hm of s.matchAll(/(\d+(?:\.\d+)?)\s*(?:hours?|hrs?)\b/gi)) {
          const h = Number(hm[1]);
          if (isKnownNum(h)) addDerived(h * 60);
        }
        for (const mm of s.matchAll(/(\d+(?:\.\d+)?)\s*(?:minutes?|mins?)\b/gi)) {
          const mins = Number(mm[1]);
          if (isKnownNum(mins)) addDerived(mins / 60);
        }
      }
      // Plain-English subtraction/addition within one sentence ("subtract 14 minutes ... from 215", "215 ... minus 14").
      if (/\b(?:subtract|minus|less)\b/i.test(s)) {
        const knownInS = [...s.matchAll(/\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?/g)].map((x) => Number(normalize(x[0]))).filter(isKnownNum);
        for (let i = 0; i < knownInS.length; i++) {
          for (let j = 0; j < knownInS.length; j++) {
            if (i !== j && knownInS[i] > knownInS[j]) addDerived(knownInS[i] - knownInS[j]);
          }
        }
      }
    }
    if (!added) break;
  }

  // Clock times stated as facts (a flight, opening or closing hours, check-in, an event's start) must
  // be in a source: a trip plan ended "coffee before 8:40 AM flight" with no flight found anywhere
  // (2026-10-22). A plan's own suggestions ("9 AM: Old Town") aren't checked.
  const FACT_TIME = /\b(flights?|departs?|departure|leaves?|leaving|arriv\w*|takes? off|lands?|landing|boarding|opens?|opening|closes?|closing|open until|hours|check[- ]?in|check[- ]?out|starts?|starting|begins?|show(?:time)?s?|doors|last (?:tram|entry|admission|seating|call)|kick-?off|tip-?off|curtain|happy hour)\b/i;
  const timeIn = (h, min, ap) => {
    const hh = Number(h); const mm = min || '00';
    const h24 = (hh % 12) + (/p/i.test(ap) ? 12 : 0);
    const forms = [`${hh}:${mm}\\s?${ap[0]}\\.?\\s?m`, `${String(h24).padStart(2, '0')}:${mm}`, `(?<!\\d)${h24}:${mm}`];
    if (mm === '00') forms.push(`(?<![\\d:])${hh}\\s?${ap[0]}\\.?\\s?m\\b`);
    return forms.some((f) => new RegExp(f, 'i').test(ev));
  };
  const derivedClockDurs = evClockCap.length ? [...prose.matchAll(/\b(\d+(?:\.\d+)?)\s*(hours?|hrs?|minutes?|mins?)(?:\s+(?:and\s+)?(\d+)\s*(?:minutes?|mins?))?\b/gi)]
    .map((dm) => {
      const a = Number(dm[1]); const b = dm[3] ? Number(dm[3]) : 0;
      if (!isKnownNum(a) || (dm[3] && !isKnownNum(b))) return null;
      return /hour|hr/i.test(dm[2]) ? Math.round(a * 60 + b) : Math.round(a);
    })
    .filter((d) => d !== null && d > 0 && d < 1440) : [];
  const derivedTime = (h, min, ap) => {
    if (!derivedClockDurs.length || !evClockCap.length) return false;
    const cand = ((Number(h) % 12) + (/p/i.test(ap) ? 12 : 0)) * 60 + Number(min || 0);
    return evClockCap.some((t0) => derivedClockDurs.some((dur) => {
      const fwd = Math.abs(((t0 + dur) % 1440) - cand);
      const bwd = Math.abs(((t0 - dur + 1440) % 1440) - cand);
      return Math.min(fwd, 1440 - fwd) <= 1 || Math.min(bwd, 1440 - bwd) <= 1;
    }));
  };
  // Worked-out times are fine: "~7:40 AM", "by 12:55 PM at the earliest (after landing", a time-zone
  // conversion.
  const zoned = /\btime ?zones?\b|\b(UTC|GMT|[ECMP][SD]T)\b|\byour time\b|\blocal time\b/i.test(prose);
  for (const m of prose.matchAll(/(?<![\d:])(\d{1,2})(?::(\d{2}))?\s?([ap])\.?\s?m\b\.?/gi)) {
    const end = m.index + m[0].length;
    const lineStart = prose.lastIndexOf('\n', m.index) + 1;
    const lineEnd = prose.indexOf('\n', end) === -1 ? prose.length : prose.indexOf('\n', end);
    const around = prose.slice(Math.max(lineStart, m.index - 45), Math.min(lineEnd, end + 45));
    if (!FACT_TIME.test(around) || zoned) continue;
    if (/(~|≈|\babout|\baround|\bapprox\w*\.?)\s*$/i.test(prose.slice(Math.max(lineStart, m.index - 12), m.index))) continue;
    if (/^[^\n]{0,50}\b(after|before|buffer|earliest|latest|ahead|later|earlier|sunrise|sunset)\b/i.test(prose.slice(end, lineEnd))) continue;
    if (Number(m[1]) < 1 || Number(m[1]) > 12) continue;
    if (!timeIn(m[1], m[2], m[3].toLowerCase()) && !derivedTime(m[1], m[2], m[3].toLowerCase())) flag(m[0].trim().replace(/\.$/, ''), 'time');
  }
  // Dates and names, only after real research (sources of some length), so an answer from general
  // knowledge isn't held to them. Dates of past events ("born 25 October 1884", "in February 2017") must
  // be in a source, in any format: a small model answering a lookup fills in a plausible date it never
  // read. Dates from this year on are left out (trip plans work theirs out from the request).
  if (ev.length > 3000) {
    const sourceDates = writtenDates(ev);
    for (const d of writtenDates(prose)) {
      if (d.y >= now.getFullYear() || out.has(d.raw)) continue;
      if (!sourceDates.some((s) => s.y === d.y && s.m === d.m && (!d.d || s.d === d.d))) flag(d.raw, 'date');
    }
    // Names given as the answer: a bold name ("**Michio Sugeno**") none of whose words appear in any
    // source or in the request was made up; a word counts as present by its first five letters.
    const evWords = new Set((fold(ev).match(/[a-z]{4,}/g) || []).map((w) => w.slice(0, 5)));
    for (const m of prose.matchAll(/\*\*([^*\n]{3,60})\*\*/g)) {
      // In a sentence, not a label: "**Sources:**", "- **Distance**: 5 miles" and headings start their
      // line or end in a colon (replaying 2,159 saved answers, every flag on a label was one of those).
      const before = prose.slice(prose.lastIndexOf('\n', m.index) + 1, m.index);
      if (!/\p{L}/u.test(before) || /:\s*$/.test(m[1]) || /^\s*:/.test(prose.slice(m.index + m[0].length))) continue;
      const name = m[1].trim().replace(/[:.,]$/, '');
      const words = name.split(/\s+/);
      // One word in capitals or a word of emphasis ("**READY**", "**Unconfirmed**") isn't a name.
      if (words.length === 1 && (/^\p{Lu}{2,}$/u.test(name) || EMPHASIS.test(name))) continue;
      if (words.length > 5 || !words.every((w) => /^(\p{Lu}[\p{L}'’.-]*|de|da|del|der|van|von|bin|al|of|the|and|y|le|la)$/u.test(w)) || !/\p{Lu}/u.test(name)) continue;
      const long = (fold(name).match(/[a-z]{4,}/g) || []);
      if (long.length && !long.some((w) => evWords.has(w.slice(0, 5)))) flag(name, 'name');
    }
  }
  // Values worked out from verified ones in the same answer (a share, a percent difference, a
  // difference or sum of two) are supported too: "46%" for 2,200 of 4,800 sent an agent back to
  // recompute it with Python.
  const verified = [...new Set((prose.match(/\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?/g) || []).map((n) => normalize(n)))]
    .filter((n) => n.replace(/\D/g, '').length >= 2 && !/^(19|20)\d\d$/.test(n) && hasNumber(ev, n)).map(Number).slice(0, 60);
  const derived = (value, kind) => {
    const v = Number(normalize(value).replace(/[$%\s]/g, ''));
    if (!Number.isFinite(v)) return false;
    const decimals = (String(value).match(/\.(\d+)/)?.[1] || '').length;
    const tol = kind === 'percentage' ? 0.5 * 10 ** -decimals + 1e-9 : 0.01;
    if (kind !== 'percentage' && perUnit(v, decimals, verified, prose)) return true;
    return verified.some((a, i) => verified.some((b, j) => i !== j && (kind === 'percentage'
      ? b > 0 && (Math.abs((100 * a) / b - v) <= tol || Math.abs((100 * Math.abs(a - b)) / b - v) <= tol)
      : Math.abs(a - b - v) < tol || (i < j && Math.abs(a + b - v) < tol))));
  };
  // A source value in other units: "1.3 GB" for 1300 MB, "$70k" for $70,000, "$52K/yr" for $25/hr
  // (2,080 work hours). A resource answer was sent back over "1.3" and "2.7" GB read as MB.
  let numsInEv;
  const scaled = (value, kind) => {
    const i = prose.indexOf(value);
    if (i < 0) return false;
    const unit = prose.slice(i + value.length, i + value.length + 10);
    const divisors = /^\s?(k\b|thousand)/i.test(unit) ? [1e3]
      : /^\s?(GB|gigabytes?)\b/i.test(unit) ? [1e3, 1024, 1e9, 1024 ** 3]
        : /^\s?(TB)\b/i.test(unit) ? [1e3, 1024, 1e6, 1024 ** 2, 1e12, 1024 ** 4]
          : /^\s?(MB|million|M\b)/i.test(unit) ? [1e3, 1024, 1e6, 1024 ** 2] : null;
    if (!divisors) return false;
    const v = Number(normalize(value).replace(/[$%\s]/g, ''));
    const tol = 0.5 * 10 ** -((String(value).split('.')[1] || '').length) + 1e-9;
    numsInEv ??= [...new Set(ev.match(/\d+(?:\.\d+)?/g) || [])].map(Number).filter((n) => n >= 100);
    if (numsInEv.some((n) => divisors.some((d) => Math.abs(n / d - v) <= tol))) return true;
    return kind === 'price' && divisors[0] === 1e3 && verified.some((a) => a < 200 && Math.abs((a * 2080) / 1e3 - v) <= Math.max(tol, v * 0.01));
  };
  // Arithmetic the answer shows ("1018 + 404 + 315 = 1737 MB"): the result is supported when every
  // operand is in a source and the sum is right.
  const shownResults = new Set();
  const numRe = String.raw`\$?\d{1,3}(?:,\d{3})+(?:\.\d+)?|\$?\d+(?:\.\d+)?`;
  for (const m of prose.matchAll(new RegExp(`((?:(?:${numRe})\\s*[-+×x*/]\\s*)+(?:${numRe}))\\s*=\\s*[~≈]?\\s*(${numRe})`, 'g'))) {
    const parts = m[1].split(/\s*([-+×x*/])\s*/);
    const nums = parts.filter((_, k) => k % 2 === 0).map((p) => normalize(p.replace('$', '')));
    if (!nums.every((n) => hasNumber(ev, n) || hasNumber(ev, n.replace(/\.0+$/, '')) || roundedFromDecimal(n))) continue;
    let total = Number(nums[0]);
    for (let k = 1; k < parts.length; k += 2) {
      const b = Number(nums[(k + 1) / 2]);
      total = parts[k] === '+' ? total + b : parts[k] === '-' ? total - b : parts[k] === '/' ? total / b : total * b;
    }
    const result = m[2].replace('$', '');
    const tol = 0.5 * 10 ** -((result.split('.')[1] || '').length) + 1e-9;
    if (Math.abs(total - Number(normalize(result))) <= Math.max(tol, Math.abs(total) * 0.005)) shownResults.add(normalize(result));
  }
  const shown = (value) => shownResults.has(normalize(value).replace(/[$%\s]/g, ''));
  // Percent columns in command output often have no % sign ("llama-server  1699.76  52.73"); "52%"
  // reads one (rounded or cut). Only table cells count, not any decimal in the text.
  let cellsInEv;
  const fromBareDecimal = (value) => {
    const v = Number(value.replace('%', ''));
    const step = 10 ** -((String(value).replace('%', '').split('.')[1] || '').length);
    cellsInEv ??= [...ev.matchAll(/(?:^|[ ]{2,}|\t)(\d+\.\d+)(?=[ ]{2,}|\t|\r?$)/gm)].map((x) => Number(x[1]));
    return cellsInEv.some((x) => x <= 100 && x >= v - step / 2 - 1e-9 && x < v + step);
  };
  // Values the answer itself marks as approximate ("~$427", "about 30%") are labeled estimates, which
  // is what the fact check asks for; they are listed as unverified but don't send the agent back alone.
  const approx = (value) => {
    const i = prose.indexOf(value);
    const before = i >= 0 ? prose.slice(Math.max(0, i - 14), i) : '';
    return /(~|≈|\bapprox(\.|imately)?|\babout|\baround|\broughly|\best(\.|imated)?)\s*\(?\s*$/i.test(before);
  };
  // A figure rounded off as a bound ("over 1,100 customer reviews" for the 1,164 it read, goal-11,
  // 2026-11-01) isn't in any source as written; it sends the agent back even alone, to give the figure read.
  const rounded = (value) => {
    const i = prose.indexOf(value);
    // So is "1,200+ reviews" for the same 1,164 (goal-12, 2026-11-02).
    return i >= 0 && (/\b(over|more than|nearly|almost|under|less than|fewer than|close to|upwards of)\s*$/i.test(prose.slice(Math.max(0, i - 14), i)) || prose[i + value.length] === '+');
  };
  const isComputedOrDerivedNum = (value) => {
    if (rounded(value)) return false;
    const raw = normalize(value).replace(/[$%\s]/g, '');
    if (computedNums.has(raw) || computedNums.has(raw.replace(/\.0+$/, ''))) return true;
    const v = Number(raw);
    if (!Number.isFinite(v)) return false;
    for (const k of derivedNums) {
      if (Math.abs(k - v) <= Math.max(1e-6, Math.abs(v) * 1e-4)) return true;
    }
    return false;
  };
  return [...out, ...[...wrongDateSpans(answer, now), ...wrongWeekdays(answer, context, now), ...scheduleOutOfOrder(answer), ...backwardsVerdicts(answer), ...couponProof(answer), ...hoursContradiction(answer, now), ...computerContradictions(answer, context), ...endsTodayClaims(answer, evidence, now)].map((c) => [c.value, c.kind, c.actual])]
    .filter(([value, kind]) => !(['percentage', 'price', 'number'].includes(kind)
      && (derived(value, kind) || scaled(value, kind) || shown(value) || (kind === 'number' && isComputedOrDerivedNum(value)) || (kind === 'percentage' && fromBareDecimal(value)))))
    .map(([value, kind, actual]) => ({ value, kind, ...(actual ? { actual } : {}), ...(['percentage', 'price', 'number'].includes(kind) && approx(value) ? { approx: true } : {}), ...(kind === 'number' && rounded(value) ? { rounded: true } : {}) }));
}

// Time spans in the answer checked against the date they refer to ("January 26, 2027 … about 13
// months from now" was written in October 2026; it is 3). The date is the one in the same line, or
// the nearest one before it. Returns [{ value, kind: 'date math', actual }].
const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
const UNIT_DAYS = { day: 1, week: 7, month: 30.44, year: 365.25 };
const fold = (s) => String(s).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
const EMPHASIS = /^(un)?(confirmed|verified|available|known|required|recommended|official|important|optional|cheapest|best|open|closed|free|ready|done|yes|no|not|never|always|only|warning|caution|tip|note)$/i;

// Dates written with a month: [{ d, m, y, raw }] (d is 0 for "February 2017"). "25 October 1884",
// "October 25, 1884", "Oct. 25th 1884", "1884-10-25"; a day-month-year form isn't also read as month-year.
const MON = '(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\\.?';
function writtenDates(text) {
  const out = [];
  const taken = [];
  const add = (m, d, mon, y) => {
    if (taken.some(([a, b]) => m.index < b && m.index + m[0].length > a)) return;
    taken.push([m.index, m.index + m[0].length]);
    out.push({ d: Number(d) || 0, m: typeof mon === 'number' ? mon : MONTHS.findIndex((x) => x.startsWith(mon.toLowerCase().slice(0, 3))) + 1, y: Number(y), raw: m[0] });
  };
  const s = String(text);
  for (const m of s.matchAll(new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?\\s+(?:of\\s+)?${MON},?\\s+(\\d{4})\\b`, 'gi'))) add(m, m[1], m[2], m[3]);
  for (const m of s.matchAll(new RegExp(`\\b${MON}\\s+(\\d{1,2})(?:st|nd|rd|th)?,?\\s+(\\d{4})\\b`, 'gi'))) add(m, m[2], m[1], m[3]);
  for (const m of s.matchAll(/\b(\d{4})-(\d\d)-(\d\d)\b/g)) add(m, m[3], Number(m[2]), m[1]);
  for (const m of s.matchAll(new RegExp(`\\b${MON},?\\s+(\\d{4})\\b`, 'gi'))) add(m, 0, m[1], m[2]);
  return out;
}
function datesIn(line) {
  const out = [];
  const mon = `(${MONTHS.join('|')}|${MONTHS.map((m) => m.slice(0, 3)).join('|')})\\.?`;
  for (const m of line.matchAll(new RegExp(`\\b${mon}\\s+(\\d{1,2})(?:st|nd|rd|th)?,?\\s+(20\\d\\d)\\b`, 'gi'))) out.push({ at: m.index, d: new Date(Number(m[3]), MONTHS.findIndex((x) => x.startsWith(m[1].toLowerCase().slice(0, 3))), Number(m[2])) });
  for (const m of line.matchAll(new RegExp(`\\b${mon}\\s+(20\\d\\d)\\b`, 'gi'))) out.push({ at: m.index, d: new Date(Number(m[2]), MONTHS.findIndex((x) => x.startsWith(m[1].toLowerCase().slice(0, 3))), 15), monthOnly: true });
  for (const m of line.matchAll(/\b(20\d\d)-(\d\d)-(\d\d)\b/g)) out.push({ at: m.index, d: new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])) });
  for (const m of line.matchAll(/\b(\d{1,2})\/(\d{1,2})\/(20\d\d)\b/g)) out.push({ at: m.index, d: new Date(Number(m[3]), Number(m[1]) - 1, Number(m[2])) });
  return out.sort((a, b) => a.at - b.at);
}
export function wrongDateSpans(answer, now = new Date()) {
  const lines = String(answer).split('\n');
  const out = [];
  let last = null;
  for (const line of lines) {
    const dates = datesIn(line);
    for (const m of line.matchAll(/\b(?:about|around|roughly|approximately|~|only|just|in)?\s*(\d+(?:\.\d+)?)\s+(day|week|month|year)s?\s+(from now|away|ago|left|out)\b/gi)) {
      const ref = dates.filter((d) => d.at < m.index).pop() || dates[0] || last;
      if (!ref) continue;
      const claimed = Number(m[1]);
      const unit = m[2].toLowerCase();
      const actual = Math.abs(ref.d - now) / 86400000 / UNIT_DAYS[unit];
      const off = Math.abs(claimed - actual);
      if (off > Math.max(1, actual * 0.35)) {
        const shown = actual < 10 ? actual.toFixed(1).replace(/\.0$/, '') : String(Math.round(actual));
        out.push({ value: m[0].trim(), kind: 'date math', actual: `${ref.d.toDateString().slice(4)} is about ${shown} ${unit}s from today, ${now.toDateString().slice(4)}` });
      }
    }
    if (dates.length) last = dates[dates.length - 1];
  }
  return out;
}

// A verdict that contradicts the answer's own numbers: "Cheaper to fly by $249 ($321 vs $72)" (the
// cheaper option comes first in "$X vs $Y", so X must be the smaller one). Returns [{ value, kind, actual }].
export function backwardsVerdicts(answer) {
  const out = [];
  const text = String(answer).replace(/\*\*/g, '').replace(/(\d),(?=\d{3}\b)/g, '$1');
  // 2026-11-14 real-car-rental: "Best Deal: Turo - Nissan Sentra ... Total: $200 total" over a list of other
  // cars at "$152 total", "$126 total". A total called cheapest/best must be the lowest total the answer lists,
  // unless the lower one is said to leave something out (a fee at the counter, taxes, a condition).
  {
    const lines = text.split('\n');
    const LEAVES_OUT = /\bplus\b|\+\s*(?:the|young|fee|tax)|not included|excluding|without|before (?:the )?(?:young|under|fee)|at the counter|fee (?:applies|added|extra)|doesn'?t include|per (?:day|night)|\/(?:day|night)|deposit/i;
    const amount = (l) => (/\btotal\b/i.test(l) ? Number(l.match(/\$\s?(\d+(?:\.\d+)?)/)?.[1]) : NaN);
    const totalOn = (l) => (LEAVES_OUT.test(l) ? NaN : amount(l));
    // A cheapest with a condition ("cheapest rated hotel (7/10 or better)", "cheapest decent hotel") isn't beaten
    // by a lower price that may not meet it.
    const QUALIFIED = /\(|\b(rated|decent|with|that|which|or better|or higher|fits?|meets?|meeting|under \$|within|non-?stop|direct|refundable|including|for (?:a|an|the|your)|near|in)\b/i;
    const at = lines.findIndex((l) => /\b(cheapest|lowest[- ]price[ds]?|best deal|lowest total)\b/i.test(l) && !/\b(not|isn'?t|other than)\b/i.test(l));
    const qualified = at >= 0 && QUALIFIED.test(lines[at].replace(/^[\s#*-]*(?:best deal|cheapest(?: option)?)\s*:/i, ''));
    let claimed = NaN, claimLine = -1;
    for (let i = at; at >= 0 && !qualified && i < Math.min(lines.length, at + 4); i++) if (Number.isFinite(amount(lines[i]))) { claimed = amount(lines[i]); claimLine = i; break; }
    if (Number.isFinite(claimed)) {
      // A line about taxes or fees ("Add ~$20-35 in taxes and fees for the final total") is not another option.
      const lower = lines.map((l, i) => ({ l, i, n: totalOn(l) })).filter((x) => x.i !== claimLine && Number.isFinite(x.n) && x.n < claimed * 0.97 && x.n > 0 && !/\b(tax(?:es)?|fees?|surcharge|savings?|save|discount|difference)\b/i.test(x.l));
      if (lower.length) {
        const min = lower.sort((a, b) => a.n - b.n)[0];
        out.push({ value: `${lines[at].trim().slice(0, 80)} ... ${min.l.trim().slice(0, 80)}`, kind: 'comparison', actual: `the answer calls a $${claimed} total the cheapest or best deal but also lists $${min.n} total: give the lowest total as the cheapest, or say what the lower one leaves out (a fee, taxes, a condition)` });
      }
    }
  }
  for (const m of text.matchAll(/\b(cheaper|less expensive|saves?|costs? less|lower cost)\b[^\n]{0,80}?\(\s*\$?(\d+(?:\.\d+)?)[^\d$]{0,20}(?:vs\.?|versus|compared to)\s*\$?(\d+(?:\.\d+)?)\s*\)/gi)) {
    const [x, y] = [Number(m[2]), Number(m[3])];
    if (x > y) out.push({ value: m[0].slice(0, 120), kind: 'comparison', actual: `$${x} is more than $${y}, so the verdict is backwards: the option costing $${y} is the cheaper one` });
  }
  // "Flying is cheaper." ... "Flying costs $227.37 more than gas": a drive-or-fly answer said both.
  for (const m of text.matchAll(/\b([A-Za-z]+(?:ing)?|the [a-z-]+ (?:option|bag|plan|one))\s+(?:is|would be|comes out)\s+(?:the\s+)?(?:cheaper|less expensive)\b/gi)) {
    const who = m[1].replace(/^the /i, '').split(' ')[0];
    if (/^(it|this|that|which|what|option)$/i.test(who)) continue;
    const more = text.match(new RegExp(`\\b${who}\\b[^.\\n]{0,40}\\b(?:costs?|is|would cost)\\s+\\$?[\\d.]+\\s+more\\b`, 'i'));
    if (more) out.push({ value: `${m[0]} ... ${more[0]}`.slice(0, 160), kind: 'comparison', actual: `the answer says ${who} is cheaper and also that it costs more, so the verdict is backwards` });
  }
  // "Flying is cheaper — by about $257" over a table with "| Drive | $71.63 |" and "| Fly | $329 |".
  // Table rows ("| Drive | $71.63 |") or label lines ("Flight: $299 round trip", "- Driving: $71.63").
  const rows = [...text.matchAll(/^\|\s*([^|\n]+?)\s*\|[^\n]*?\$\s?(\d+(?:\.\d+)?)/gm), ...text.matchAll(/^\s*(?:[-*]\s*)?([A-Za-z][A-Za-z ]{1,20}?)\s*:\s*~?\$\s?(\d+(?:\.\d+)?)/gm)]
    .map((m) => ({ label: m[1].trim().toLowerCase(), cost: Number(m[2]) }))
    .filter((r) => !/^(total|savings?|difference|you save|cheapest|price)/.test(r.label));
  // Sections: a heading line ("Driving:" / "## Flying") and the first amount under it ("- Gas cost:
  // $71.63", "- Cheapest option: $364").
  let section = null;
  for (const line of text.split('\n')) {
    const h = line.match(/^\s*(?:#+\s*)?([A-Za-z][A-Za-z ]{1,20}?)\s*:?\s*$/);
    if (h) { section = h[1].trim().toLowerCase(); continue; }
    const amt = line.match(/\$\s?(\d+(?:\.\d+)?)/);
    if (section && amt) { rows.push({ label: section, cost: Number(amt[1]) }); section = null; }
  }
  if (rows.length >= 2) {
    for (const m of text.matchAll(/\b([A-Za-z]+)\s+(?:is|would be|comes out)\s+(?:the\s+)?(?:cheaper|less expensive)\b/gi)) {
      // flying/flight/fly and driving/drive name the same option.
      const norm = (w) => w.toLowerCase().replace(/^(flying|flights?)$/, 'fly').replace(/^driving$/, 'drive').replace(/ing$/, '').slice(0, 4);
      const stem = norm(m[1]);
      if (stem.length < 3) continue;
      const mine = rows.find((r) => r.label.split(/\s+/).some((w) => norm(w) === stem));
      // Only option-like labels: "Plus: $25 tolls" or "Catches: $30 bags" aren't options.
      const options = rows.filter((r) => r !== mine && !/^(plus|catches?|details?|trade-?offs?|notes?|tips?|additional|extra|verdict|bottom line|summary|factors?|also|but|however|includes?|fees?|bags?|tolls?|parking|meals?|wear)\b/.test(r.label));
      const cheapest = options.length ? options.reduce((a, b) => (b.cost < a.cost ? b : a)) : null;
      if (mine && cheapest && cheapest.cost < mine.cost) out.push({ value: m[0], kind: 'comparison', actual: `the answer's own figures put ${mine.label} at $${mine.cost} and ${cheapest.label} at $${cheapest.cost}, so ${mine.label} costs more, not less` });
    }
  }
  out.push(...totalsMismatch(text));
  return out;
}

// A "Total" line whose listed items don't add up to it. A gym answer said "Total to pay from now on:
// $90" over "- November dues: $40" and "- Early termination fee: $25". Per-person, per-night and
// monthly breakdowns are left out (they aren't parts of the total).
export function totalsMismatch(answer) {
  const out = [];
  const lines = String(answer).replace(/\*\*/g, '').replace(/(\d),(?=\d{3}\b)/g, '$1').split('\n');
  const amounts = (l) => [...l.matchAll(/\$\s?(\d+(?:\.\d+)?)/g)].map((m) => Number(m[1]));
  const isItem = (l) => /^\s*([-*•]|\d+[.)])\s+/.test(l) && amounts(l).length === 1 && !/\b(each|per|apiece|a (month|night|day|week)|monthly|nightly|daily|average|instead|vs\.?|or)\b|\/(night|day|mo|month|person)/i.test(l);
  lines.forEach((line, i) => {
    if (!/^\s*(#+\s*)?(grand\s+)?total\b[^$\n]{0,60}\$/i.test(line) || amounts(line).length !== 1) return;
    const total = amounts(line)[0];
    const after = [];
    for (let j = i + 1; j < lines.length && isItem(lines[j]); j++) after.push(amounts(lines[j])[0]);
    const before = [];
    for (let j = i - 1; j >= 0 && isItem(lines[j]); j--) before.push(amounts(lines[j])[0]);
    for (const items of [after, before]) {
      if (items.length < 2) continue;
      const sum = items.reduce((a, b) => a + b, 0);
      if (Math.abs(sum - total) > 1) out.push({ value: line.trim().slice(0, 120), kind: 'sum', actual: `the items listed with it add up to $${Number(sum.toFixed(2))}, not $${total}` });
    }
  });
  return out;
}

// Coding answers show their working: "subtotal is $200, 10% off = $180, then 8% tax on $180 = $194.40".
// A price written as the result of a calculation (after "=", "→" or "equals") is backed when it really is
// one arithmetic step (+ − × ÷, p% of/off/on) from numbers just before it in the same sentence. The inputs
// ($200) are still checked on their own; a wrong result or a bare value ("the $250 threshold") is not
// backed. 2026-12-16: a correct coder fix was sent back over "$180" and marked "not confirmed by a source".
export function shownArithmetic(answer, value) {
  const target = Number(String(value).replace(/[$,\s]/g, ''));
  if (!Number.isFinite(target)) return false;
  const text = String(answer).replace(/`/g, '').replace(/\*\*/g, '');
  const close = (x) => Number.isFinite(x) && Math.abs(x - target) <= Math.max(0.005, Math.abs(target) * 1e-6);
  const numRe = /\$?\s?(\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?)\s?(%|percent)?/g;
  for (const m of text.matchAll(numRe)) {
    if (!m[0].includes('$') || !close(Number(m[1].replace(/,/g, '')))) continue;
    const before = text.slice(0, m.index);
    if (!/(?:=|→|≈|\bequals|\bcomes to|\bgives)\s*$/i.test(before)) continue;
    // The numbers of this sentence only (a decimal point is not a sentence end: it has no space after it).
    let start = before.lastIndexOf('\n') + 1;
    for (const e of before.matchAll(/[.!?]\s/g)) start = Math.max(start, e.index + 1);
    const sentence = before.slice(start);
    const nums = [...sentence.matchAll(numRe)].map((n) => ({ v: Number(n[1].replace(/,/g, '')), pct: !!n[2] })).slice(-4);
    for (let i = 0; i < nums.length; i++) {
      for (let j = 0; j < nums.length; j++) {
        if (i === j) continue;
        const x = nums[i].v;
        const y = nums[j].v;
        const p = nums[j].pct ? y / 100 : (y < 1 ? y : y / 100);
        const tries = [x + y, x - y, x * y, y ? x / y : NaN, x * (1 - p), x * (1 + p), x * p];
        if (tries.some(close)) return true;
      }
    }
  }
  return false;
}

// Amounts and dates in the answer that no source states as such: values the agent worked out itself.
// A lease answer added a late fee and counted back 60 days in its head, wrong both times, and the
// fact check passed it because $1,450 + $75 is a valid sum of source values. Returns strings.
export function workedOutValues(answer, evidence) {
  const text = String(answer).replace(/```[\s\S]*?```/g, ' ').replace(/https?:\/\/\S+/g, ' ');
  const ev = normalize(evidence);
  const out = [];
  const sourceAmounts = [...new Set((String(evidence).match(/\$\s?(\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?)/g) || []).map((x) => Number(normalize(x).replace(/[$\s]/g, ''))))].slice(0, 400);
  for (const m of text.matchAll(/\$\s?(\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?)/g)) {
    const num = normalize(m[1]).replace(/\.0+$/, '');
    if (hasNumber(ev, num) || hasNumber(ev, `${num}.00`)) continue;
    if (perUnit(Number(num), (num.split('.')[1] || '').length, sourceAmounts, text)) continue;
    out.push(`$${m[1]}`);
  }
  const evDates = new Set(datesIn(String(evidence)).map((d) => d.d.toDateString()));
  for (const d of datesIn(text)) if (!d.monthOnly && !evDates.has(d.d.toDateString())) out.push(d.d.toDateString().slice(4));
  return [...new Set(out)].slice(0, 8);
}

// Itineraries: within each day the times must go forward. A trip plan once listed its last morning
// as 11:00 AM check-out, 11:15 AM drive, 6:40 AM return the car, 8:40 AM flight.
// Returns [{ value, kind: 'schedule', actual }].
const toMinutes = (h, m, ap) => ((Number(h) % 12) + (/p/i.test(ap) ? 12 : 0)) * 60 + Number(m || 0);
export function scheduleOutOfOrder(answer) {
  const out = [];
  let day = null;
  let times = [];
  const flush = () => {
    for (let i = 1; i < times.length; i++) {
      if (times[i].min < times[i - 1].min) {
        out.push({ value: `${day}: ${times.map((t) => t.text).join(', ')}`, kind: 'schedule', actual: `times go backwards (${times[i - 1].text} then ${times[i].text}); put the day in time order and check it still fits` });
        break;
      }
    }
  };
  const checkouts = new Set(); // days with a hotel check-out: one stay has one, on the last day
  const checkins = new Set();
  let firstDay = null;
  for (const line of String(answer).split('\n')) {
    const head = line.match(/^[\s#*_>\W]{0,12}(day\s*\d+\b[^|\n]{0,40})/i);
    if (head) { flush(); day = head[1].replace(/[*#:]+/g, '').trim().slice(0, 40); times = []; continue; }
    if (!day) continue;
    if (/check[- ]?out\b/i.test(line) && !/check[- ]?out (of|from) (the )?(old|first)|new hotel|second hotel|move to/i.test(line)) checkouts.add(day.match(/day\s*\d+/i)[0]);
    // Checking in after the arrival day ("Day 2, 9:00 AM: check into hotel") leaves the first night without a room.
    if (/check[- ]?in(to)?\b/i.test(line) && !/new hotel|second hotel|move to|online check|flight|airline|airport|gate|bag/i.test(line)) checkins.add(day.match(/day\s*\d+/i)[0]);
    firstDay ??= day.match(/day\s*\d+/i)[0];
    const t = line.match(/^[\s|*\-•]*(?:\*\*)?(\d{1,2})(?::(\d{2}))?\s*([ap])\.?m\.?\b/i);
    if (t) times.push({ min: toMinutes(t[1], t[2], t[3]), text: `${t[1]}${t[2] ? `:${t[2]}` : ''} ${t[3].toUpperCase()}M` });
  }
  flush();
  const lateCheckin = [...checkins].filter((d) => d !== firstDay);
  if (lateCheckin.length) out.push({ value: `hotel check-in on ${lateCheckin.join(', ')}`, kind: 'schedule', actual: `check in on the arrival day (${firstDay}), after landing and picking up the car, so the first night has a room` });
  if (checkouts.size > 1) out.push({ value: `hotel check-out on ${[...checkouts].join(', ')}`, kind: 'schedule', actual: 'the user stays in one hotel, so there is one check-out, on the last day (unless they asked to change hotels)' });
  return out;
}

// Whether a phone number found in the sources belongs to the place the answer gives it for. An
// OB-GYN search gave Ascension Sacred Heart OB-GYN (5153 N 9th Ave) the number of an Ascension
// residency program on Trinity Drive (2026-10-22): real digits, wrong place. The answer's item is its
// heading, numbered or bold line, down to the next one or the first plain paragraph after the list.
// Within 800 characters of the number in the sources (its listing) there must be the
// item's street number; a number shown with no address there is matched by the item's distinctive
// name words instead. Only a number the sources tie to another address, or never show near the
// item's name, is flagged. Items with neither a street nor a name aren't checked.
const STREET = /\b(\d{2,6})\s+(?:[NSEW]\.?\s+)?[A-Za-z0-9][\w.'-]*(?:\s+[A-Za-z0-9][\w.'-]*){0,3}\s+(?:ave(nue)?|st(reet)?|blvd|boulevard|r(oa)?d|dr(ive)?|hwy|highway|way|lane|ln|pkwy|parkway|ct|court|pl(ace)?|cir(cle)?|trl|trail|pike|sq(uare)?)\b/i;
const NAME_FILLER = new Set(['the', 'and', 'for', 'with', 'center', 'centre', 'clinic', 'group', 'medical', 'health', 'healthcare', 'care', 'office', 'practice', 'associates', 'services', 'florida', 'springfield', 'location', 'phone', 'address', 'call', 'main', 'line', 'dept', 'department', 'obgyn', 'women', 'womens', 'family', 'doctor', 'doctors', 'dentistry', 'dental', 'hospital', 'inc', 'llc', 'pllc']);
// A place's first line; "- **Phone:** …" and "**Address:** …" are its fields, not new places.
const FIELD_LINE = /^\s*(?:[-*•]\s+)?\*\*[^*\n]{1,40}:\s*\*\*|^\s*(?:[-*•]\s+)?\*\*[^*\n]{1,40}\*\*\s*:/;
const ITEM_RE = /^\s*(?:#{1,6}\s+|\d{1,2}[.)]\s+|[-*•]\s+\*\*|\*\*[^*\n]{3,}\*\*)/;
const ITEM_START = { test: (l) => ITEM_RE.test(l) && !FIELD_LINE.test(l) };
export function phoneBelongs(prose, at, ev, phoneRe) {
  const lines = prose.split('\n');
  let pos = 0; let line = 0;
  for (; line < lines.length && pos + lines[line].length < at; line++) pos += lines[line].length + 1;
  let start = line;
  while (start > 0 && !ITEM_START.test(lines[start])) start--;
  if (!ITEM_START.test(lines[start])) return true; // not inside a list of places
  // A plain paragraph after the list (not indented, not a bullet) ends the item, and a phone there
  // isn't the item's: "All repairs are free at Honda dealers... call (888) 234-2138" after a recall list.
  const plain = (l) => l.trim() && !/^\s/.test(l) && !/^[-*•]\s/.test(l) && !ITEM_START.test(l);
  for (let k = start + 1; k <= line; k++) if (plain(lines[k]) && !lines[k - 1].trim()) return true;
  let end = line + 1;
  while (end < lines.length && !ITEM_START.test(lines[end]) && !(plain(lines[end]) && !lines[end - 1].trim()) && end - start < 25) end++;
  const block = lines.slice(start, end).join('\n');
  const street = block.match(STREET)?.[1];
  const name = lines[start].replace(/[*#_`]|\[[^\]]*\]\([^)]*\)/g, ' ').replace(/^\s*\d{1,2}[.)]\s*/, '').split(/\s[-–—|:·⭐(]\s?|\s\(/)[0];
  const words = name.toLowerCase().replace(/[^a-z0-9' ]/g, ' ').split(/\s+/).map((w) => w.replace(/'s$/, '')).filter((w) => w.length >= 4 && !NAME_FILLER.has(w));
  if (!street && !words.length) return true;
  const near = (i) => {
    const win = ev.slice(Math.max(0, i - 800), i + 800);
    const hasStreet = (s) => new RegExp(`(?<!\\d)${street}(?!\\d)`).test(s);
    // The number's own line (or the one before: one listing). Another address there means another
    // place, even if this item's address is further along the page (the next listing).
    const lineStart = ev.lastIndexOf('\n', ev.lastIndexOf('\n', i - 1) - 1) + 1;
    const lineEnd = ev.indexOf('\n', i) === -1 ? ev.length : ev.indexOf('\n', i);
    const listing = ev.slice(Math.max(lineStart, i - 400), Math.min(lineEnd, i + 400));
    if (street && STREET.test(listing)) return hasStreet(listing);
    if (street && hasStreet(win)) return true;
    // No address next to the number: the item's name near it is enough.
    return !words.length || words.some((w) => win.includes(w));
  };
  for (const m of ev.matchAll(phoneRe)) if (near(m.index)) return true;
  return false;
}

// For the fact-check log (data/logs/factcheck.jsonl): where each flagged value sits in the answer
// and any source text with the same digits, so false alarms can be told apart from real catches.
export function describeClaims(claims, answer, evidence) {
  const text = String(answer);
  return claims.slice(0, 12).map(({ value, kind }) => {
    const i = text.indexOf(value);
    const digits = String(value).replace(/\D/g, '');
    const near = [];
    if (digits.length >= 2) {
      const re = new RegExp(digits.split('').join('[,. ]?'), 'g');
      for (const m of String(evidence).matchAll(re)) {
        near.push(String(evidence).slice(Math.max(0, m.index - 60), m.index + m[0].length + 40).replace(/\s+/g, ' '));
        if (near.length >= 3) break;
      }
    }
    return { value, kind, inAnswer: i >= 0 ? text.slice(Math.max(0, i - 100), i + value.length + 60).replace(/\s+/g, ' ') : '', sourcesWithSameDigits: near };
  });
}

// Whether the unsupported values are worth sending the agent back for.
export function worthChecking(claims) {
  const firm = claims.filter((c) => !c.approx);
  const strong = firm.filter((c) => c.kind !== 'number' || c.rounded).length;
  return strong >= 1 || firm.length >= 2;
}

// Money back counted as a cost (lesson 10): a phone-plan comparison wrote `60 * 24 + 200` for a plan
// with "a $200 prepaid card", so the cheapest plan came out the most expensive. Finds amounts the
// sources call money back (prepaid or gift card, rebate, cashback, credit, sign-up bonus, refund) and
// returns those that run_python code adds, as a literal or through a variable set to it:
// [{ amount, what }]. Fees and charges with the same amount aren't counted as money back.
const MONEY_BACK = '(?:prepaid (?:visa |master ?card )?card|gift card|virtual card|rebate|cash ?back|statement credit|account credit|bill credit|credit|sign[- ]?up bonus|bonus|refund)';
export function creditsAdded(code, sources) {
  const text = String(sources || '');
  const credits = new Map();
  const add = (n, what) => { const v = Number(String(n).replace(/,/g, '')); if (v > 0) credits.set(v, what.toLowerCase()); };
  for (const m of text.matchAll(new RegExp(`\\$\\s?([\\d,]+(?:\\.\\d\\d)?)\\s+(?:in\\s+)?${MONEY_BACK}`, 'gi'))) add(m[1], m[0].replace(/^\$\s?[\d,.]+\s+(in\s+)?/i, ''));
  for (const m of text.matchAll(new RegExp(`${MONEY_BACK}\\s+(?:of|worth|for)\\s+\\$\\s?([\\d,]+(?:\\.\\d\\d)?)`, 'gi'))) add(m[1], m[0].replace(/\s+(of|worth|for)\s+\$.*$/i, ''));
  // The same amount also named as a fee or charge: ambiguous, leave it alone.
  for (const v of [...credits.keys()]) {
    const re = new RegExp(`\\$\\s?${v.toLocaleString('en-US').replace(/,/g, ',?')}(?:\\.00)?\\s+(?:one-time\\s+)?(?:fee|charge|deposit|surcharge|penalty)`, 'i');
    if (re.test(text)) credits.delete(v);
  }
  if (!credits.size) return [];
  const src = String(code || '').replace(/#.*$/gm, '');
  const vars = new Map();
  for (const m of src.matchAll(/^\s*([A-Za-z_]\w*)\s*=\s*(-?[\d_.]+)\s*$/gm)) vars.set(m[1], Number(m[2].replace(/_/g, '')));
  const out = [];
  for (const [amount, what] of credits) {
    const names = [...vars].filter(([, v]) => v === amount).map(([n]) => n);
    const lit = `${amount}(?:\\.0+)?`;
    const operand = names.length ? `(?:${lit}|${names.join('|')})` : lit;
    // "+ 200" or "+ card" — but not "+= -200", "- 200", or inside a string.
    const added = new RegExp(`\\+\\s*${operand}\\b(?![\\w.])`).test(src.replace(/(["'])(?:(?!\1).)*\1/g, '""'));
    if (added) out.push({ amount, what });
  }
  return out;
}

// Prices typed into the agent's own code that no page, file or user message gave: a streaming
// answer computed "Netflix $15.49 + Hulu $15.99 + Spotify $9.99 = $41.47" from memory while every
// page it read said otherwise (2026-10-23). The run_python output then made them look sourced.
// Only dollars-and-cents literals of $1 or more count (counts, rates and percents are left alone).
// Tax multipliers ("* 1.07") are left alone. Sources may include earlier run_python output (a total
// retyped from it is fine); `invented` holds values flagged before, which stay unsourced even though
// that output now shows them. Returns the unsourced values as strings, e.g. ['15.49', '15.99'].
export function unsourcedInputs(code, sources, invented = new Set()) {
  const src = String(code || '').replace(/#.*$/gm, '');
  if (/\bgpa\b|grade points?/i.test(String(code))) return [];
  const seen = new Set();
  const said = new Set([...String(sources || '').replace(/,(?=\d{3}\b)/g, '').matchAll(/(?<![\d.])\d+(?:\.\d+)?/g)].map((m) => Number(m[0]).toFixed(2)));
  const out = [];
  for (const m of src.matchAll(/(?<![\w.])(\d{1,6}\.\d\d)(?![\d.])/g)) {
    const v = Number(m[1]);
    if (v < 1 || seen.has(m[1])) continue;
    seen.add(m[1]);
    const around = src.slice(Math.max(0, m.index - 3), m.index + m[1].length + 3);
    if (v < 2 && /\*/.test(around)) continue;
    // Hours, miles, grades and weights aren't prices ("driving_time_hours = 12.38", "A- = 3.67").
    const line = src.slice(src.lastIndexOf('\n', m.index) + 1, (src.indexOf('\n', m.index) + 1 || src.length + 1) - 1);
    if (/hour|minute|\bmins?\b|\bhrs?\b|time|duration|mile|\bmpg\b|\bkm\b|gpa|grade|credit_?hours|score|weight|\blbs?\b|\bkg\b|\boz\b|percent|pct|temp/i.test(line)) continue;
    if (invented.has(v.toFixed(2)) || !said.has(v.toFixed(2))) out.push(m[1]);
  }
  return out;
}

// A coupon-listing site given as the proof of a deal (lesson 12): a Researcher answer listed
// "Chick-fil-A - 50% Off Sitewide, Source: offers.com" from that page's headline, an ad for the site.
// Returns [{ value, kind: 'proof link', actual }] for each such link in the answer.
export function couponProof(answer) {
  const out = [];
  const seen = new Set();
  for (const m of String(answer).matchAll(/https?:\/\/[^\s)\]>"'`]+/g)) {
    let host = '';
    try { host = new URL(m[0]).hostname.replace(/^www\./, ''); } catch { continue; }
    if (!COUPON_SITES.test(host) || seen.has(host)) continue;
    seen.add(host);
    out.push({ value: m[0], kind: 'proof link', actual: `${host} is a coupon-listing site: its headlines are ads and its codes are often expired, so it doesn't prove a deal. Prove each deal it supports on the chain's own site, app page or terms (or a dated news report) and link that instead, or drop the deal` });
  }
  return out.slice(0, 3);
}

// Weekdays that don't match their dates ("Tuesday, March 15" in 2027, a Monday): an itinerary
// (l2-itinerary, 2026-10-17) did this and then checked out of the hotel a night early. The year is
// the one written with the date, else the first year in the answer or request, else the date's next
// occurrence. Returns [{ value, kind: 'date math', actual }].
const WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
export function wrongWeekdays(answer, context = '', now = new Date()) {
  const text = String(answer);
  // Only this year or later: a stale year elsewhere in the answer doesn't place a date written without
  // one. goal-12's weekly ad had "November 3, 2024" in an earlier draft, so "Monday, Nov 2" (right, in
  // 2026) was called wrong and "November 2, 2024 is a Saturday" pasted into the answer (2026-11-02).
  const yearHint = [...`${text}\n${context}`.matchAll(/\b(20\d\d)\b/g)].map((m) => Number(m[1])).find((y) => y >= now.getFullYear()) || null;
  const mon = `(${MONTHS.join('|')}|${MONTHS.map((m) => m.slice(0, 3)).join('|')})\\.?`;
  const re = new RegExp(`\\b(${WEEKDAYS.join('|')}|sun|mon|tue|tues|wed|thu|thur|thurs|fri|sat)\\.?,?\\s+${mon}\\s+(\\d{1,2})(?:st|nd|rd|th)?(?:,?\\s+(20\\d\\d))?\\b`, 'gi');
  const out = [];
  const seen = new Set();
  // The weekday after the date too: "offer valid November 15, 2026 (Friday)" (a Sunday) went out in a
  // food-deals answer (2026-11-12). Matches are normalized to [text, weekday, month, day, year].
  const after = new RegExp(`\\b${mon}\\s+(\\d{1,2})(?:st|nd|rd|th)?(?:,?\\s+(20\\d\\d))?\\s*(?:\\(|,\\s*(?:a|on a)\\s+)(${WEEKDAYS.join('|')}|sun|mon|tue|tues|wed|thu|thur|thurs|fri|sat)\\b`, 'gi');
  const matches = [...text.matchAll(re), ...[...text.matchAll(after)].map((m) => Object.assign([m[0], m[4], m[1], m[2], m[3]], { index: m.index }))];
  for (const m of matches) {
    const month = MONTHS.findIndex((x) => x.startsWith(m[2].toLowerCase().slice(0, 3)));
    const dayNum = Number(m[3]);
    if (month < 0 || dayNum < 1 || dayNum > 31) continue;
    let year = Number(m[4]) || yearHint;
    // No year: the nearest such date, so a date read days ago stays this year ("Wednesday, Nov 4" read
    // on Nov 4, 2026 and checked on Nov 5 was placed in 2027 and called wrong; g-nola-day, goal-20),
    // and "Saturday, Jan 9" written in December is next January.
    if (!year) {
      const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
      year = [now.getFullYear() - 1, now.getFullYear(), now.getFullYear() + 1]
        .sort((a, b) => Math.abs(new Date(a, month, dayNum) - today) - Math.abs(new Date(b, month, dayNum) - today))[0];
    }
    const d = new Date(year, month, dayNum);
    if (d.getMonth() !== month) continue; // February 30 and the like
    const said = WEEKDAYS.findIndex((w) => w.startsWith(m[1].toLowerCase().slice(0, 3)));
    if (said === d.getDay() || seen.has(m[0].toLowerCase())) continue;
    seen.add(m[0].toLowerCase());
    out.push({ value: m[0], kind: 'date math', actual: `${MONTHS[month][0].toUpperCase()}${MONTHS[month].slice(1)} ${dayNum}, ${year} is a ${WEEKDAYS[d.getDay()][0].toUpperCase()}${WEEKDAYS[d.getDay()].slice(1)}; fix the day name and anything planned around it (check-in and check-out nights, the departure day)` });
  }
  return out.slice(0, 4);
}

// "X is closed today" against the hours the same answer lists for X: a rainy-day answer gave MESS
// Hall "Tuesday–Friday 12 PM – 5 PM", then said "Today is Friday… MESS Hall is closed today"
// (2026-10-23). The claim's day is today, tomorrow or a named weekday; X's hours are the "Hours:"
// line in the item whose heading names X. Returns [{ value, kind: 'open days', actual }].
const DAY = '(sun|mon|tue|wed|thu|fri|sat)[a-z]*\\.?';
const DAY_ANY_CASE = '([Ss]un|[Mm]on|[Tt]ue|[Ww]ed|[Tt]hu|[Ff]ri|[Ss]at)[a-z]*\\.?'; // for regexes without the i flag
function openDays(hours) {
  const open = new Set(); const closed = new Set();
  const dayAt = (s) => WEEKDAYS.findIndex((w) => w.startsWith(s.toLowerCase().slice(0, 3)));
  for (const seg of hours.split(/[,;|]|\s(?=(?:sun|mon|tue|wed|thu|fri|sat)[a-z]*\.?\s*[–—-])/i)) {
    const set = /closed/i.test(seg) ? closed : open;
    if (/\b(daily|every day|7 days)\b/i.test(seg)) for (let d = 0; d < 7; d++) set.add(d);
    const range = seg.match(new RegExp(`\\b${DAY}\\s*(?:[–—-]|to|through|thru)\\s*${DAY}`, 'i'));
    let rest = seg;
    if (range) {
      const a = dayAt(range[1]); const b = dayAt(range[2]);
      for (let d = a; ; d = (d + 1) % 7) { set.add(d); if (d === b) break; }
      rest = seg.replace(range[0], ' ');
    }
    for (const m of rest.matchAll(new RegExp(`\\b${DAY}(?=[\\s,&/:]|$)`, 'gi'))) set.add(dayAt(m[1]));
  }
  for (const d of closed) open.delete(d);
  return { open, closed };
}
export function hoursContradiction(answer, now = new Date()) {
  const text = String(answer || '');
  const lines = text.split('\n');
  const out = [];
  const re = new RegExp(`((?:the[ \\t]+)?[A-Z][\\w'&-]*(?:[ \\t]+(?:(?:of|the|and|at)[ \\t]+)?[A-Z][\\w'&-]*){0,5})[ \\t]+(?:is|are|will be)\\s+(closed|open)\\s+(today|tomorrow|on\\s+${DAY_ANY_CASE}|${DAY_ANY_CASE})`, 'g');
  for (const m of text.replace(/\*\*/g, '').matchAll(re)) {
    const name = m[1].replace(/^the\s+/i, '').toLowerCase();
    const when = m[3].toLowerCase();
    const day = when === 'today' ? now.getDay() : when === 'tomorrow' ? (now.getDay() + 1) % 7 : WEEKDAYS.findIndex((w) => w.startsWith(when.replace(/^on\s+/, '').slice(0, 3)));
    if (day < 0) continue;
    const head = lines.findIndex((l) => ITEM_START.test(l) && l.replace(/[*#_]/g, '').toLowerCase().includes(name));
    if (head < 0) continue;
    let hours = null;
    for (let k = head + 1; k < lines.length && k < head + 15 && !(ITEM_START.test(lines[k]) && !FIELD_LINE.test(lines[k])); k++) if (/\bhours?\b[^:\n]{0,20}:/i.test(lines[k])) { hours = lines[k].replace(/^[^:]*:/, '').replace(/\*\*/g, '').trim(); break; }
    if (!hours) continue;
    const { open, closed } = openDays(hours.replace(/\*\*/g, ''));
    if (!open.size && !closed.size) continue;
    const dayName = WEEKDAYS[day][0].toUpperCase() + WEEKDAYS[day].slice(1);
    const wrong = m[2] === 'closed' ? open.has(day) : closed.has(day) || (open.size && !open.has(day));
    if (wrong) out.push({ value: m[0].trim(), kind: 'open days', actual: `the hours you list for ${m[1].trim()} (${hours.trim()}) say it is ${m[2] === 'closed' ? 'open' : 'closed'} on ${dayName}${when === 'today' || when === 'tomorrow' ? ` (${when})` : ''}` });
  }
  return out.slice(0, 3);
}

// The answer against the computer description in the prompt (environment.js): asked about this PC,
// an agent answered "Windows 10 Pro, version 2009" on Windows 11 build 26200 (Get-ComputerInfo's
// WindowsProductName still says Windows 10 on 11) and "AMD (model not specified)" for a card the
// description names (l2-pc, 2026-10-23). Returns [{ value, kind: 'computer', actual }].
export function computerContradictions(answer, context = '') {
  const text = String(answer || '');
  const ctx = String(context || '');
  const out = [];
  // Only when the user asked about their own computer: "Windows 10 support ended" is about Windows.
  if (!/\b(my|this|our) (pc|computer|laptop|desktop|machine|system)\b|\bwhat (version of )?windows\b|\b(am i|i'm) running\b/i.test(ctx)) return out;
  const build = Number((ctx.match(/Computer:[^\n]*\bbuild (\d{5})/i) || [])[1]);
  const win11 = /Computer:[^\n]*Windows 11/i.test(ctx) || build >= 22000;
  const says10 = text.match(/\bWindows 10\b(?![\s/]*(?:\/|or|and|&)\s*(?:Windows )?11)/i);
  if (win11 && says10 && !/\bWindows 11\b/i.test(text)) out.push({ value: says10[0], kind: 'computer', actual: `this PC runs ${(ctx.match(/Computer: (?:Microsoft )?(Windows 11[^;\n]*)/i) || [])[1] || `Windows 11${build ? ` (build ${build})` : ''}`}; Windows still reports "Windows 10" in WindowsProductName on Windows 11, so go by the build number (22000 and up is Windows 11)` });
  const gpu = (ctx.match(/Hardware:[^\n]*\bgraphics ([^;\n]+)/i) || [])[1]?.trim();
  const vague = text.match(/[^\n]{0,60}\b(graphics|gpu|video card)\b[^\n]{0,80}\b(not specified|not listed|unknown|couldn'?t (find|determine)|not shown|unavailable)\b[^\n]{0,20}/i);
  if (gpu && vague && !text.toLowerCase().includes(gpu.toLowerCase().replace(/^(amd|nvidia|intel)\s+/, ''))) out.push({ value: vague[0].trim().slice(0, 80), kind: 'computer', actual: `the graphics card is ${gpu} (from this computer's description)` });
  return out;
}

// "Ends today" for a deal whose source line says it ended (or ends) another day: a food-deals answer on
// Oct 24 said a promo valid through Oct 21 "ends today" (2026-10-24). The source line is the evidence
// line sharing the most of the answer line's words that has an end date ("through Tue, Oct 21").
// Returns [{ value, kind: 'date math', actual }].
export function endsTodayClaims(answer, evidence, now = new Date()) {
  const mon = `(${MONTHS.join('|')}|${MONTHS.map((m) => m.slice(0, 3)).join('|')})\\.?`;
  const endRe = new RegExp(`\\b(?:through|thru|until|ends?|expires?|valid (?:through|until)|to)\\s+(?:[a-z]{3,9},?\\s+)?${mon}\\s+(\\d{1,2})\\b`, 'i');
  const words = (s) => [...new Set(String(s).toLowerCase().match(/[a-z]{4,}/g) || [])].filter((w) => !/^(ends?|today|only|through|until|deal|sale|price|each|with|from|this|that|week|last)$/.test(w));
  const dated = String(evidence).split('\n').map((l) => ({ l, m: l.match(endRe) })).filter((x) => x.m);
  const out = [];
  for (const line of String(answer).split('\n')) {
    const claim = line.match(/\b(ends today|expires today|today only|last day(?: is)? today)\b/i);
    if (!claim) continue;
    const w = words(line);
    const best = dated.map((x) => ({ ...x, n: w.filter((v) => x.l.toLowerCase().includes(v)).length })).sort((a, b) => b.n - a.n)[0];
    if (!best || best.n < 2) continue;
    const month = MONTHS.findIndex((m) => m.startsWith(best.m[1].toLowerCase().slice(0, 3)));
    const d = Number(best.m[2]);
    if (month === now.getMonth() && d === now.getDate()) continue;
    out.push({ value: claim[0], kind: 'date math', actual: `the source says it runs through ${MONTHS[month].replace(/^\w/, (c) => c.toUpperCase())} ${d}, and today is ${now.toDateString().slice(4, 10)}` });
  }
  return out.slice(0, 3);
}
