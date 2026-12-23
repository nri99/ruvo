// Broader deal searches in one call (2026-11-23, owner: "fewer, broader searches"): the Travel agent searched one date and
// one airport at a time, many steps, and still missed cheaper options. deal_search now takes several places
// (comma-separated from / to / where) and a date range ("2027-09-01..2027-10-31" with nights), runs the combinations
// (at most MAX, dates spread evenly across the range) and ranks them by the cheapest price each one showed. General:
// flights and hotels, any places and dates.
export const MAX = 8;
const DAY = 86400000;
const iso = (t) => new Date(t).toISOString().slice(0, 10);
// Places, comma-separated; a state or country after a comma stays with its city ("Sacramento, CA, San Jose, CA" is two
// places). A semicolon always separates.
const REGION = /^(?:[A-Z]{2}|USA?|United States|Canada|Mexico|UK|United Kingdom|England|France|Spain|Italy|Germany|Japan|Australia|[A-Z][a-z]+ (?:State|Province))$/;
const list = (s) => String(s || '').split(/\s*;\s*/).flatMap((group) => group.split(',').map((x) => x.trim()).filter(Boolean)
  .reduce((out, part) => { if (out.length && REGION.test(part)) out[out.length - 1] += `, ${part}`; else out.push(part); return out; }, []));
const RANGE = /^(\d{4}-\d{2}-\d{2})\s*\.\.\s*(\d{4}-\d{2}-\d{2})$/;

// The dates in a range, every `every` days, then thinned evenly to at most n (first and last kept).
export function spreadDates(from, to, n, every = 1, ok = () => true) {
  const a = Date.parse(`${from}T00:00:00Z`), b = Date.parse(`${to}T00:00:00Z`);
  if (!(a <= b) || n < 1) return [];
  const all = [];
  for (let t = a; t <= b && all.length < 400; t += every * DAY) if (ok(iso(t))) all.push(iso(t));
  if (all.length <= n) return all;
  if (n === 1) return [all[0]];
  return [...new Set(Array.from({ length: n }, (_, i) => all[Math.round((i * (all.length - 1)) / (n - 1))]))];
}

// One deal_search call's arguments -> the single searches it stands for, or null when it is a plain search.
// Throws with a clear message when a range is given without the length of the stay.
export function expandDealSweep(args = {}) {
  const kind = String(args.kind || '').toLowerCase();
  // leave_on "Thu, Fri": only those departure days (checked by tripfinder.js leaveDays).
  const days = String(args.leave_on || '').toLowerCase().match(/\b(sun|mon|tue|wed|thu|fri|sat)/g) || [], leaves = (d) => !days.length || days.includes(['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'][new Date(`${d}T00:00:00Z`).getUTCDay()]);
  if (kind === 'flight') {
    const froms = list(args.from), tos = list(args.to), range = String(args.depart || '').match(RANGE);
    if (froms.length < 2 && tos.length < 2 && !range) return null;
    if (!froms.length) throw new Error('Flight search needs a departure airport or city (from).');
    if (!tos.length) throw new Error('Flight search needs a destination (to): give one or more airport codes or cities, e.g. "SFO, OAK, DEN".');
    if (range && args.return && !args.nights) throw new Error('With a date range, give nights (the trip length) instead of return.');
    const places = froms.flatMap((f) => tos.map((t) => [f, t]));
    const dates = range ? spreadDates(range[1], range[2], Math.max(1, Math.floor(MAX / places.length)), Number(args.every_days) || 1, leaves) : [args.depart];
    const nights = Number(args.nights) || 0;
    return places.flatMap(([from, to]) => dates.map((d) => ({ ...args, from, to, depart: d, ...(range && nights ? { return: iso(Date.parse(`${d}T00:00:00Z`) + nights * DAY) } : {}) }))).slice(0, MAX).map(clean);
  }
  if (kind === 'hotel' || kind === 'stay' || kind === 'rental') {
    const wheres = list(args.where), range = String(args.checkin || '').match(RANGE);
    if (wheres.length < 2 && !range) return null;
    if (!wheres.length) throw new Error('Hotel search needs a destination (where): give one or more cities or places.');
    const nights = Number(args.nights) || 0;
    if (range && !nights) throw new Error('With a date range, give nights (how many nights to stay).');
    const dates = range ? spreadDates(range[1], range[2], Math.max(1, Math.floor(MAX / Math.max(1, wheres.length))), Number(args.every_days) || 1) : [args.checkin];
    return wheres.flatMap((where) => dates.map((d) => ({ ...args, where, checkin: d, ...(range ? { checkout: iso(Date.parse(`${d}T00:00:00Z`) + nights * DAY) } : {}) }))).slice(0, MAX).map(clean);
  }
  return null;
}
const clean = ({ nights, every_days, leave_on, ...a }) => a;

// The cheapest price a single search's result showed (results are listed cheapest first), or null.
export function firstPrice(text) {
  const body = String(text || '').split('\n').slice(1).join('\n');
  const m = body.match(/\$\s?(\d{1,3}(?:,\d{3})*(?:\.\d{2})?|\d+(?:\.\d{2})?)/);
  return m ? Number(m[1].replace(/,/g, '')) : null;
}

export const places = (s) => list(s);

// Several searches at once, safely (2026-11-23: three one-airport travel_agent scans ran one after another, 7.5 of a
// 17-minute task): at most 2 at a time, 1 when the PC is short on memory, and one at a time from the first sign a site
// is blocking (several browsers at once can trigger bot checks). Results come back in the input order.
// each: a time limit per search (2026-11-23: one stuck airport held a 30-minute task until it timed out with no
// answer). Past it, that search is stopped (its signal aborts) and skipped with a note; the others still count.
// total: a budget for the whole call (2026-11-23: 6 airport pairs at up to 6 minutes each kept a Travel agent busy
// 17+ minutes); searches not started within it are skipped with a note, so the agent answers with what finished.
export async function runAll(items, fn, { limit = 2, freeMem = 0, each = 0, total = 0, now = Date.now } = {}) {
  const started = now();
  let width = freeMem && freeMem < 2e9 ? 1 : limit;
  const out = new Array(items.length);
  let next = 0, active = 0;
  const worker = async (slot) => {
    while (next < items.length) {
      if (slot >= width) return; // narrowed after a block: this worker stops
      while (active >= width) await new Promise((r) => setTimeout(r, 20)); // a search still running elsewhere: wait for it
      if (next >= items.length) return;
      if (total && now() - started > total) { while (next < items.length) { const k = next++; out[k] = { args: items[k], error: `not started: the search's ${Math.round(total / 60000)}-minute budget ran out` }; } return; }
      const i = next++;
      active++;
      const ac = new AbortController();
      let timer;
      const late = each ? new Promise((_, reject) => { timer = setTimeout(() => { ac.abort(); reject(new Error(`took longer than ${Math.round(each / 60000)} min, so it was stopped and skipped`)); }, each); }) : null;
      try { out[i] = { args: items[i], text: String(await (late ? Promise.race([fn(items[i], ac.signal), late]) : fn(items[i], ac.signal))) }; } catch (e) { out[i] = { args: items[i], error: e.message.split('\n')[0].slice(0, 160) }; } finally { clearTimeout(timer); }
      active--;
      if (/block|captcha|bot check|unusual traffic|access denied|verify you are human/i.test(out[i].error || out[i].text.slice(0, 400))) width = 1;
    }
  };
  await Promise.all(Array.from({ length: Math.min(width, items.length) }, (_, s) => worker(s)));
  return out.map((r) => (r.error ? r : { ...r, price: firstPrice(r.text) }));
}

// Each search's full result goes to the fact check's own copy (agent.evidence), though the agent sees only the short
// ranked list (2026-11-23: a combined airport scan kept 14 lines per airport, so the flight times and prices in the
// answer were "not found in any source"). Same format and cap as the agent's own record of a tool result.
export function keepForFactCheck(agent, tool, runs) {
  if (!Array.isArray(agent?.evidence)) return;
  for (const r of runs) if (r?.text) agent.evidence.push(`${tool} ${JSON.stringify(r.args).slice(0, 2000)}\n${r.text.slice(0, 40000)}`);
  while (agent.evidence.length > 400) agent.evidence.shift();
}

const label = (a) => (a.command ? `${a.from} → ${a.to}${a.month ? `, ${a.month}` : a.depart ? `, ${a.depart}${a.return ? ` to ${a.return}` : ''}` : ''}` : a.kind === 'flight' ? `${a.from} → ${a.to}, ${a.depart}${a.return ? ` to ${a.return}` : ''}` : `${a.where}, ${a.checkin} to ${a.checkout}`);

// The combined answer: a ranked table, then each search's own result (cut to its first lines).
export function sweepSummary(runs, { lines = 14 } = {}) {
  const ranked = [...runs].sort((x, y) => (x.price ?? Infinity) - (y.price ?? Infinity));
  const table = ranked.map((r, i) => `${i + 1}. ${label(r.args)}: ${r.error ? `failed (${r.error})` : r.price != null ? `cheapest shown $${r.price.toLocaleString('en-US')}` : 'no price shown'}`);
  const each = ranked.map((r) => `--- ${label(r.args)} ---\n${r.error ? `Error: ${r.error}` : String(r.text).split('\n').slice(0, lines).join('\n')}`);
  return `Searched ${runs.length} combinations (places and dates), ranked by the cheapest price each showed (the same basis for all: see each result for what the price covers):\n${table.join('\n')}\n\n${each.join('\n\n')}`;
}
