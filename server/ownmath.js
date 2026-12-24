// Arithmetic Ruvo can prove by itself, so a small model is not sent back to redo a right answer (2026-12-24: of 388 saved
// first drafts the fact check would send back, 179 were right; "$101.95" was refused although Ruvo's own money tool had
// just worked it out). A value counts only when every number that goes into it is in the user's request or their files, and
// the sum is recomputed here; one the model merely states, or that starts from an unknown number, stays unproven.
// Only for closed tasks: with web pages in play, the same digits can belong to another shop, date or room, and the scope
// checks in grounding.js decide.

// Tools that bring in nothing from outside the user's own request, files and Ruvo's calculators.
const CLOSED = new Set(['money', 'dates', 'units', 'run_python', 'read_file', 'read_document', 'list_dir', 'search_files', 'write_file', 'edit_file', 'create_document', 'update_plan', 'user', 'source']);
const CALCULATORS = new Set(['money', 'dates', 'units']);
const FILES = new Set(['read_file', 'read_document']);
// Hours, days, weeks, months, ounces, percent: numbers everyone may calculate with.
const EVERYDAY = new Set([0, 1, 2, 3, 4, 5, 7, 10, 12, 16, 24, 30, 31, 52, 60, 100, 365, 1000]);
// What a calculator is told without it being an amount: once, months or weeks or days in a year, hours in a day.
const PERIODS = new Set([0, 1, 7, 12, 24, 52, 365]);
const NUM = String.raw`\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?|\.\d+`;
const toNum = (s) => Number(String(s).replace(/,/g, ''));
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
  for (const m of line.matchAll(new RegExp(`${n}(?:\\s*(?:[+×*÷/−–]|\\s-\\s)\\s*${n})+`, 'gi'))) {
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
export const ownNumbersOnly = (records = []) => records.some((r) => CALCULATORS.has(r.name) || FILES.has(r.name) || r.name === 'run_python') && records.every((r) => CLOSED.has(r.name));

/** The values of an answer that Ruvo proved from the user's own numbers: (value text) => boolean. */
export function provenValues(answer, records = [], request = '') {
  const nothing = () => false;
  if (records.some((r) => !CLOSED.has(r.name))) return nothing;
  const known = new Known(), proven = [];
  for (const n of numbersIn(request)) known.add(n);
  for (const r of records) if (FILES.has(r.name) && r.kind !== 'error') for (const n of numbersIn(r.text)) known.add(n);
  const learn = (n) => { known.add(n); proven.push(Math.abs(n)); };
  const done = new Set(), sums = sumsIn(answer);
  for (let pass = 0; pass < 5; pass++) {
    const before = proven.length;
    for (const [i, r] of records.entries()) {
      if (done.has(i) || r.kind === 'error') continue;
      // A script's output is no proof: "85 * 12 * 12" ran without an error and gave a year $12,240 instead of $1,020.
      if (!CALCULATORS.has(r.name)) continue;
      const inputs = numbersIn(JSON.stringify(r.args || {}).replace(/\b\d{4}-\d\d-\d\d\b/g, ' '));
      if (!inputs.length || !inputs.every((n) => known.has(n, PERIODS))) continue;
      done.add(i);
      for (const n of numbersIn(r.text)) learn(n);
    }
    for (const s of sums) if (!s.used && s.inputs.every((n) => known.has(n, EVERYDAY)) && s.amounts.every((n) => known.has(n))) { s.used = true; learn(s.value); }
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
