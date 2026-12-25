// Prices seen before, so an agent can tell a good deal from a normal one: every deal_search records
// the cheapest price for its exact search (one entry per day, the lowest), and its answer says how
// today compares with earlier checks and with other dates on the same route. This computer only
// (data/price-history.json); it grows with each user's own searches.
import { localDay } from './localday.js';
import fs from 'node:fs';
import { writeFileAtomic } from './savefile.js';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const DATA = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'data');
// Tests set AGENT_STUDIO_DATA to a scratch folder, never the user's price history.
const file = () => path.join(process.env.AGENT_STUDIO_DATA || DATA, 'price-history.json');
const money = (n) => `$${Math.round(n).toLocaleString('en-US')}`;
const today = () => localDay();
const DATES = /\s\d{4}-\d\d-\d\d(\.\.\d{4}-\d\d-\d\d)?/;

function load() { try { return JSON.parse(fs.readFileSync(file(), 'utf8')); } catch { return {}; } }

export function recordPrice(key, price, source) {
  if (!key || !Number.isFinite(price) || price <= 0) return;
  const all = load();
  const list = all[key] || [];
  const d = today();
  const same = list.find((x) => x.d === d);
  if (same) { if (price < same.p) Object.assign(same, { p: price, src: source }); } else list.push({ d, p: price, src: source });
  all[key] = list.slice(-60);
  // Searches for trips that are over are dropped after a month.
  for (const k of Object.keys(all)) {
    const travel = (k.match(/\d{4}-\d\d-\d\d/) || [])[0];
    if (travel && Date.now() - new Date(travel) > 30 * 86400000) delete all[k];
  }
  try {
    fs.mkdirSync(path.dirname(file()), { recursive: true });
    writeFileAtomic(file(), JSON.stringify(all));
  } catch { /* best effort */ }
}

// One or two lines comparing a price with earlier checks; '' when there are none.
export function priceContext(key, price) {
  const all = load();
  const out = [];
  const before = (all[key] || []).filter((x) => x.d !== today());
  if (before.length) {
    const low = before.reduce((a, b) => (b.p < a.p ? b : a));
    const high = Math.max(...before.map((x) => x.p));
    const where = price < low.p ? `the lowest so far (${money(low.p - price)} below the earlier low)` : price === low.p ? 'equal to the lowest so far' : `${money(price - low.p)} above the lowest seen`;
    out.push(`Earlier checks of this same search (${before.length}, ${before[0].d} to ${before.at(-1).d}): ${money(low.p)} to ${money(high)}. Today's ${money(price)} is ${where}.`);
  }
  const route = key.replace(DATES, '');
  const others = Object.entries(all).filter(([k, list]) => k !== key && k.replace(DATES, '') === route && list.length && (k.match(/\d{4}-\d\d-\d\d/) || [''])[0] >= today())
    .map(([k, list]) => ({ dates: (k.match(DATES) || [''])[0].trim(), ...list.at(-1) })).sort((a, b) => a.p - b.p);
  if (others.length && others[0].p < price) out.push(`Same route on other dates, last checked: ${others.slice(0, 3).map((o) => `${money(o.p)} for ${o.dates} (${o.d})`).join('; ')}.`);
  return out.length ? `Price history on this computer: ${out.join(' ')}` : '';
}
