// Arithmetic Ruvo can prove by itself, so a small model is not sent back to redo a right answer (2026-12-24: of 388 saved
// first drafts the fact check would send back, 179 were right; "$101.95" was refused although Ruvo's own money tool had
// just worked it out). A value counts only when every number that goes into it is in the user's request or their files, and
// the sum is recomputed here; one the model merely states, or that starts from an unknown number, stays unproven.
// Only for closed tasks: with web pages in play, the same digits can belong to another shop, date or room, and the scope
// checks in grounding.js decide.

// Tools that bring in nothing from outside the user's own request, files and Ruvo's calculators.
const CLOSED = new Set(['money', 'dates', 'units', 'run_python', 'read_file', 'read_document', 'list_dir', 'search_files', 'search_my_files', 'write_file', 'edit_file', 'create_document', 'update_plan', 'user', 'source']);
const CALCULATORS = new Set(['money', 'dates', 'units']);
const FILES = new Set(['read_file', 'read_document', 'for_each']);
// Hours, days, weeks, months, ounces, percent: numbers everyone may calculate with.
const EVERYDAY = new Set([0, 1, 2, 3, 4, 5, 7, 10, 12, 16, 24, 30, 31, 52, 60, 100, 365, 1000]);
// What a calculator is told without it being an amount: once, months or weeks or days in a year, hours in a day.
const PERIODS = new Set([0, 1, 7, 12, 24, 52, 365]);
const NUM = String.raw`\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?|\.\d+`;
const toNum = (s) => Number(String(s).replace(/,/g, ''));
const NETWORK = /\b(requests|urllib|httpx|aiohttp|socket|selenium|playwright|input\s*\(|open\s*\()/;
const near = (a, b) => Math.abs(a - b) <= 1e-6 * Math.max(1, Math.abs(a));
const numbersIn = (text) => [...String(text ?? '').matchAll(new RegExp(`(?<![\\w.])(?:${NUM})(?![\\w]*\\d)`, 'g'))].map((m) => toNum(m[0])).filter(Number.isFinite);

class Known {
  constructor() { this.list = new Set(); }
  add(n) { if (Number.isFinite(n)) this.list.add(Math.abs(n)); }
  // A known number, the decimal of a known percentage (18% as 0.18 or 1.18), or an everyday one.
  has(n, everyday = null) {
    const v = Math.abs(n);
    if (everyday?.has(v)) return true;
    for (const k of this.list) if (near(k, v) || (k <= 100 && (near(k / 100, v) || near(1 + k / 100, v) || near(1 - k / 100, v)))) return true;
    return false;
  }
}

// "$86.40 × 18%", "(1,450 + 75) / 2" -> { value, inputs }, or null when it is no plain sum.
export function evaluate(text) {
  const inputs = [];
  const tokens = [...String(text).matchAll(new RegExp(`(${NUM})(\\s*%)?|([-+*/()×÷−–])`, 'g'))].map((m) => {
    if (m[1] === undefined) return { '×': '*', '÷': '/', '−': '-', '–': '-' }[m[3]] || m[3];
    inputs.push(toNum(m[1]));
    return m[2] ? toNum(m[1]) / 100 : toNum(m[1]);
  });
  let i = 0;
  const atom = () => {
    if (tokens[i] === '(') { i++; const v = sum(); if (tokens[i++] !== ')') throw new Error('bracket'); return v; }
    if (typeof tokens[i] !== 'number') throw new Error('number');
    return tokens[i++];
  };
  const product = () => { let v = atom(); while (tokens[i] === '*' || tokens[i] === '/') { const op = tokens[i++], b = atom(); v = op === '*' ? v * b : v / b; } return v; };
  const sum = () => { let v = product(); while (tokens[i] === '+' || tokens[i] === '-') { const op = tokens[i++], b = product(); v = op === '+' ? v + b : v - b; } return v; };
  try {
    const value = sum();
    return i === tokens.length && inputs.length > 1 && Number.isFinite(value) ? { value, inputs } : null;
  } catch { return null; }
}

// The sums written out in an answer: numbers joined by operators, with units between them ("11 months × 1.25 days").
function sumsIn(answer) {
  const line = String(answer).replace(/\*\*|__|`/g, '').replace(/(?<=\d)\s*[x](?=\s*\$?\d)/gi, ' × ').replace(/(\d(?:\.\d+)?)\s*% of\s+(?=[$€£]?\d)/gi, '$1% × ');
  const n = String.raw`\(?\s*[$€£]?(?:${NUM})\s*%?(?:\s*\/?\s*(?!x\b)[a-z][a-z.-]*){0,3}\s*\)?`;
  const out = [];
  for (const m of line.matchAll(new RegExp(`${n}(?:\\s*(?:[+×*÷/−–]|(?<=\\s)-(?=\\s))\\s*${n})+`, 'gi'))) {
    const e = evaluate(m[0].replace(/[a-z$€£]+[a-z.-]*/gi, ' '));
    // An amount of money is never an everyday number: "$100 × 18%" needs the $100 from the user.
    if (e) out.push({ ...e, amounts: [...m[0].matchAll(new RegExp(`[$€£]\\s*(${NUM})`, 'g'))].map((x) => toNum(x[1])) });
  }
  return out;
}

/**
 * True when a task worked on the user's own files or numbers and used nothing from outside. An answer given before any
 * tool ran is not one: its question may well need the web.
 */
export const ownNumbersOnly = (records = []) => records.some((r) => CALCULATORS.has(r.name) || FILES.has(r.name) || r.name === 'run_python') && records.every((r) => CLOSED.has(r.name) || (r.name === 'for_each' && !/https?:/i.test(JSON.stringify(r.args?.items ?? ''))));

// Lines a script printed that a later script printed again with another number: the first run was corrected, so its results
// count for nothing ("Total over a year: $12240", then "$1020").
function correctedRuns(records) {
  const printed = (r) => new Map(String(r.text || '').split('\n').map((l) => [l.replace(new RegExp(`[$€£]?(?:${NUM})%?`, 'g'), '#').trim().toLowerCase(), l.trim()]).filter(([k]) => k.includes('#') && /[a-z]{3}/.test(k)));
  const runs = records.map((r) => (r.name === 'run_python' && r.kind !== 'error' ? printed(r) : null));
  return new Set(records.filter((_, i) => runs[i] && runs.some((later, j) => j > i && later && [...runs[i]].some(([k, line]) => later.has(k) && later.get(k) !== line))));
}

const MONTH_DAY = /\b(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+\d{1,2}(?:st|nd|rd|th)?\b/gi;
const pieces = (text) => String(text).split(/\n|(?<=[.;!?])\s+|\s*\|\s*(?=\n)/).map((s) => s.trim()).filter(Boolean);
const labels = (s) => new Set((String(s).toLowerCase().match(/[a-z][a-z-]{2,}/g) || []).filter((w) => !/^(the|and|for|you|your|are|with|from|that|this|total|per|each|year|month|day|days|pay|paid|price|cost|amount|plus|after|before|first|file|rule|not)$/.test(w)));
const holds = (s, n) => numbersIn(s).some((x) => near(x, n));

/**
 * True when the user's own file says this number about the same thing, sentence against sentence: a plan or lease in one
 * line made "$250 copay" look like it belonged to something else (2026-12-24). The file's sentence with the number must
 * share a word with the answer's, and no other sentence of that file with an amount may fit the answer's words better, so
 * a number taken from the line above or below stays doubted. Said twice in the answer, one sentence that clearly names it is
 * enough ("you pay 20%", then "Coinsurance: 20% of the remaining $1,400"), if the other fits no other number better.
 */
export function saidInFile(value, answer, records = []) {
  const m = String(value).match(new RegExp(NUM));
  if (!m || !ownNumbersOnly(records)) return false;
  const n = toNum(m[0]), files = records.filter((r) => FILES.has(r.name) && r.kind === 'source');
  const said = pieces(String(answer).replace(/\*\*|__|`/g, '')).filter((s) => s.includes(String(value).replace(/^[~≈]/, '').trim()));
  if (!said.length || !files.length) return false;
  // The same number again inside a sum ("$250 + $1,500") names nothing; the sentence that does is compared.
  const named = said.filter((s) => !/[+×=÷]/.test(s));
  let clear = 0;
  return (named.length ? named : said).every((s) => {
    const about = labels(s), fit = (p) => [...labels(p)].filter((w) => about.has(w)).length;
    return files.some((f) => {
      const all = pieces(f.text).filter((p) => /\d/.test(p)), here = all.filter((p) => holds(p, n));
      if (!here.length) return false;
      const best = Math.max(...here.map(fit)), other = Math.max(0, ...all.filter((p) => !holds(p, n)).map(fit));
      if (best > 0 && best >= other) clear++;
      return best >= other;
    });
  }) && clear > 0;
}

/** The values of an answer that Ruvo proved from the user's own numbers: (value text) => boolean. */
export function provenValues(answer, records = [], request = '') {
  const nothing = () => false;
  if (records.some((r) => !CLOSED.has(r.name))) return nothing;
  const known = new Known(), proven = [];
  for (const n of numbersIn(request)) known.add(n);
  for (const r of records) if (FILES.has(r.name) && r.kind !== 'error') for (const n of numbersIn(r.text)) known.add(n);
  const learn = (n) => { known.add(n); proven.push(Math.abs(n)); };
  const done = new Set(), sums = sumsIn(answer), corrected = correctedRuns(records);
  for (let pass = 0; pass < 5; pass++) {
    const before = proven.length;
    for (const [i, r] of records.entries()) {
      if (done.has(i) || r.kind === 'error' || corrected.has(r)) continue;
      let inputs = [];
      if (CALCULATORS.has(r.name)) inputs = numbersIn(JSON.stringify(r.args || {}).replace(/\b\d{4}-\d\d-\d\d\b/g, ' '));
      else if (r.name === 'run_python' && !NETWORK.test(String(r.args?.code || ''))) {
        // Formats (:.2f), round(x, 2), "/ 100" for a percentage and comments are no inputs. A script that runs isn't yet right: "85 * 12 * 12" gave a
        // year $12,240 instead of $1,020. So a period the user's text doesn't name may be used once, not twice.
        inputs = numbersIn(String(r.args?.code || '').replace(/#[^\n]*/g, ' ').replace(/[*/]\s*100(?:\.0)?\b/g, ' ').replace(/:[,.]?\d*\.?\d*[fd%]?\}/g, '}').replace(/,\s*\d\s*\)/g, ')'));
        const loose = inputs.filter((n) => n > 1 && !known.has(n));
        if (new Set(loose).size !== loose.length) continue;
      }
      if (!inputs.length || !inputs.every((n) => known.has(n, PERIODS))) continue;
      done.add(i);
      for (const n of numbersIn(r.text)) learn(n);
    }
    // The numbers of a right sum are shown to be right, but the answer's own words never become the user's numbers (known).
    for (const s of sums) if (!s.used && s.inputs.every((n) => known.has(n, EVERYDAY)) && s.amounts.every((n) => known.has(n))) { s.used = true; learn(s.value); proven.push(...s.inputs); }
    if (proven.length === before) break;
  }
  if (!proven.length) return nothing;
  return (text) => {
    const m = String(text).trim().match(new RegExp(`^[~≈-]?\\s*[$€£]?\\s*(${NUM})\\s*%?$`));
    if (!m) return false;
    // Rounded as written: "$33.98" for 33.984, "$34" for 33.98 is not (a price keeps its cents).
    const step = 10 ** -(m[1].split('.')[1]?.length || 0), v = toNum(m[1]);
    return proven.some((p) => Math.abs(p - v) <= (step < 1 ? step / 2 + 1e-9 : 1e-6 * Math.max(1, v)));
  };
}

/**
 * Numbers the user gave that no calculation used: "I took 4 days off" was left out, with "does not reduce PTO" as the reason,
 * and 6.25 days were called forfeited instead of 2.25 (2026-12-24, live 9B). Returns [{ value, said }]. Dates, years, times,
 * ZIP codes and file names are no amounts, and a number used in another form (2 years as 24 months, 20% as 0.2) counts as used.
 */
export function ignoredInputs(request, answer, records) {
  if (!ownNumbersOnly(records)) return [];
  const sums = records.filter((r) => (r.name === 'run_python' || CALCULATORS.has(r.name)) && r.kind !== 'error');
  if (!sums.length) return [];
  const code = sums.map((r) => (r.name === 'run_python' ? String(r.args?.code || '').replace(/#[^\n]*/g, ' ').replace(/\bprint\s*\((?:[^()]|\([^()]*\))*\)/g, (p) => p.replace(/(["'])(?:(?!\1).)*\1/g, (q) => (q.match(/\{[^}]*\}/g) || []).join(' '))) : JSON.stringify(r.args || {}))).join('\n');
  const used = [...numbersIn(code), ...sumsIn(answer).flatMap((s) => s.inputs || [])];
  const text = String(request).replace(/https?:\S+|[\w-]+\.[a-z]{2,5}\b/gi, ' ').replace(MONTH_DAY, ' ').replace(/\b(?:19|20)\d\d\b|\b\d{1,2}:\d\d\b|\b\d{1,2}\s?[ap]\.?m\b|\b\d+(?:st|nd|rd|th)\b|\b\d{5}\b/gi, ' ');
  const out = [];
  for (const m of text.matchAll(new RegExp(NUM, 'g'))) {
    const n = toNum(m[0]);
    if (!Number.isFinite(n) || n === 0 || n === 1) continue;
    if ([n, n / 100, n * 12, n * 7, n * 52, n * 24, n * 60, n * 365, 1 + n / 100, 1 - n / 100, n * 100].some((x) => used.some((u) => near(u, x)))) continue;
    if (!/\b(?:took|taken|used|spent|paid|owe|owed|already|deposited|borrowed|sold|returned|lost|gave|received|got|earned|worked)\b[^.;?!]{0,40}$/i.test(text.slice(0, m.index))) continue;
    out.push({ value: m[0], said: text.slice(Math.max(0, m.index - 30), m.index + m[0].length + 30).replace(/\s+/g, ' ').trim() });
  }
  return out;
}
