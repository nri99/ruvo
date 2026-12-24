// What the sources say about each doubted value, put next to the doubt (2026-12-24). The fact check used to name only the
// value; in 142 of 197 tasks the small model then searched and opened pages again (88 s on average, 22 s when it could
// correct the answer directly) for lines Ruvo already had. Quotes only, never a verdict: the model decides.
import { evidenceRecords } from './grounding.js';

const STOP = new Set('the and for with from your you are was were will this that these those have has not per its their our all any can but into than then when what which who how out about after before each more most total price cost costs only also here there'.split(' '));
const words = (s) => [...new Set((String(s).toLowerCase().replace(/https?:\S+/g, ' ').match(/[a-z][a-z'-]{2,}|\d{3,}/g) || []).filter((w) => !STOP.has(w)))];
// The kind of value: a doubted price is answered by a line with a price in it, a time by a line with a time.
const SHAPES = [[/[$€£]\s?\d/, /[$€£]\s?\d|\b(?:USD|EUR|GBP)\s?\d/], [/\d\s*%/, /\d\s*%/], [/\d\s*°/, /\d\s*°/], [/\d{1,2}:\d\d|\d\s*[ap]\.?m\b/i, /\d{1,2}:\d\d|\d\s*[ap]\.?m\b/i], [/https?:|www\./, /https?:/], [/\d/, /\d/]];
const shapeOf = (v) => SHAPES.find(([re]) => re.test(v))?.[1] || null;
const digits = (v) => String(v).match(/\d[\d,]*(?:\.\d+)?/)?.[0] || '';

/** The answer's line (or table row) a value stands in, with the heading above it. */
export function lineOf(answer, value) {
  const lines = String(answer).split('\n'), i = lines.findIndex((l) => l.includes(value));
  if (i < 0) return '';
  const head = lines.slice(0, i).findLast((l) => /^\s*(#|\*\*|\d+[.)]\s)/.test(l)) || '';
  return `${head} ${lines[i]}`.trim();
}

function cut(line, at, room = 220) {
  const s = line.replace(/\s+/g, ' ').trim();
  if (s.length <= room) return s;
  const from = Math.max(0, Math.min(at - room / 2, s.length - room));
  return `${from ? '…' : ''}${s.slice(from, from + room).trim()}${from + room < s.length ? '…' : ''}`;
}

/** Up to `max` source lines about the thing a doubted value describes: [{ from, text, same }], best first. */
export function sourceLines(claim, answer, records, max = 2) {
  const value = String(claim.value || ''), shape = shapeOf(value), num = digits(value), about = words(`${claim.subject || ''} ${lineOf(answer, value).replaceAll(value, ' ')}`);
  if (!about.length) return [];
  const found = [];
  for (const [ri, r] of records.entries()) {
    if (r.kind !== 'source' || r.name === 'user') continue;
    const where = r.args?.url || r.args?.path || r.name;
    const lines = String(r.text || '').split('\n');
    for (const [li, line] of lines.entries()) {
      if (shape && !shape.test(line)) continue;
      const low = `${line} ${lines[li - 1]?.length < 120 ? lines[li - 1] : ''}`.toLowerCase();
      const hit = about.filter((w) => low.includes(w));
      if (hit.length < Math.min(2, about.length)) continue;
      const same = Boolean(num) && new RegExp(`(?<![\\d.,])${num.replace(/[.]/g, '\\.')}(?![\\d]|[.,]\\d)`).test(line);
      const at = Math.max(0, line.toLowerCase().indexOf(hit.sort((a, b) => b.length - a.length)[0]));
      found.push({ from: String(where).slice(0, 90), text: cut(line, at), same, score: hit.reduce((a, w) => a + (w.length > 5 ? 2 : 1), 0) + (same ? 3 : 0) + ri / 1000 });
    }
  }
  const out = [];
  for (const f of found.sort((a, b) => b.score - a.score)) {
    if (out.some((o) => o.text === f.text)) continue;
    out.push({ from: f.from, text: f.text, same: f.same });
    if (out.length >= max) break;
  }
  return out;
}

/** The doubts as a list with the sources' own lines under each, at most about 2,500 characters. */
export function doubtList(claims, answer, evidence, options = {}) {
  const records = evidenceRecords(evidence || [], options);
  let room = 2500;
  return claims.slice(0, 10).map((c) => {
    const head = `- ${c.value} (${c.kind}${c.actual ? `: ${c.actual}` : ''})`;
    const quotes = sourceLines(c, answer, records).map((q) => `    ${q.from}: "${q.text}"`).filter((q) => (room -= q.length) > 0);
    return quotes.length ? `${head}\n  Your sources say:\n${quotes.join('\n')}` : `${head}\n  Nothing you read mentions this.`;
  }).join('\n');
}

/**
 * The note for a task about the user's own files and numbers. The general note asks for "an independent source", so the
 * model searched the web for the user's own expenses, VAT invoice or health plan (2026-12-24, 9 of 10 saved answers).
 */
export function ownNumbersNote(claims, answer, evidence, { tools = [], ...options } = {}) {
  // Only tools the agent has in this task: adding one makes a local model read its whole prompt again.
  const by = (names) => names.find((n) => tools.includes(n));
  const sums = by(['money', 'run_python']), days = by(['dates', 'run_python']);
  const how = [sums && `a sum with ${sums}`, days && `a date or a number of days with ${days}`].filter(Boolean).join(' and ');
  return `[Ruvo fact check] These values in your answer are not shown to follow from the user's request or files:
${doubtList(claims, answer, evidence, options)}
This task is about the user's own information, so do not search the web. Compare each value with the request and the files you read. ${how ? `Work out ${how}, not in your head, using` : 'Work sums and dates out step by step, using'} only inputs from there. Keep what is right and show the calculation, correct what is wrong, and take out what nothing supports. Then give the complete answer only.`;
}
