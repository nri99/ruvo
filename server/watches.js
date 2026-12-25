// Price watches: an agent asks to watch a car, flight, hotel or product search (watch_price), and Ruvo
// re-runs that search on a schedule, without the model (seconds, no GPU), and alerts the user through
// the agent when the cheapest price drops or a resale/flip profit target is met. Travel watches end once
// the travel date has passed. Stored in data/watches.json (or AGENT_STUDIO_DATA/watches.json in tests).
import { localDay } from './localday.js';
import fs from 'node:fs';
import { writeFileAtomic } from './savefile.js';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { cheapestOf, runDealSearch } from './deals.js';
import { comparePrices } from './shopping.js';
import { recordPrice } from './pricehistory.js';
import { flipMetrics } from './money.js';
import { searchListings, parseListingResults, soldCompsStats, filterListings } from './resale.js';
import { addMoneyAction, draftBuyerMessage, draftResaleListing, scoreFlipOpportunity } from './moneyops.js';

const DATA = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'data');
const file = () => path.join(process.env.AGENT_STUDIO_DATA || DATA, 'watches.json');
const MIN_DROP = 5; // dollars; and at least 3%: smaller moves are noise between searches

export function loadWatches() {
  try { return JSON.parse(fs.readFileSync(file(), 'utf8')); } catch { /* missing or unreadable file starts empty */ return []; }
}
function saveWatches(list) {
  const target = file();
  fs.mkdirSync(path.dirname(target), { recursive: true });
  writeFileAtomic(target, JSON.stringify(list, null, 1));
}

// The cheapest comparable store listing from comparePrices() output, skipping "[NOT the same item: ...]".
export function cheapestProductOf(text) {
  let best = null;
  for (const line of String(text || '').split('\n')) {
    if (!line.startsWith('- ') || line.includes('[NOT the same item:')) continue;
    const m = line.match(/^- ([^:]+):\s*\$([\d,]+(?:\.\d{2})?)(.*)$/);
    if (!m) continue;
    const price = Number(m[2].replace(/,/g, ''));
    if (!Number.isFinite(price) || price <= 0) continue;
    const url = (m[3].match(/https?:\/\/\S+/) || [''])[0];
    const store = m[1].trim();
    if (!best || price < best.price) {
      best = { price, store, url, line: `${store}: $${price.toFixed(2)}${url ? ` — ${url}` : ''}` };
    }
  }
  return best;
}

// The first date of the trip (pick-up, departure or check-in), for expiry. Product/listing watches don't expire.
const tripStart = (w) => w.args?.pickup?.slice(0, 10) || w.args?.depart || w.args?.checkin || null;
const describe = (w) => (w.kind === 'car' ? `car rental at ${w.args.where}, ${w.args.pickup} to ${w.args.dropoff}`
  : w.kind === 'flight' ? `flights ${w.args.from} to ${w.args.to}, ${w.args.depart}${w.args.return ? ` to ${w.args.return}` : ''}`
    : w.kind === 'anywhere' ? `the cheapest place to fly from ${w.args.from}${w.args.depart ? `, ${w.args.depart} to ${w.args.return}` : w.args.month ? `, ${w.args.month}` : ''}${Number(w.args.nights) > 0 ? `, about ${w.args.nights} nights` : ''}`
    : w.kind === 'product' ? `${w.args.query}${w.args.stores?.length ? ` (${w.args.stores.join(', ')})` : ''}`
      : w.kind === 'listing' ? `${w.args.query} listings (${w.args.source || 'both'}${w.args.city ? `, ${w.args.city}` : ''})`
        : `hotels in ${w.args.where}, ${w.args.checkin} to ${w.args.checkout}`);

export function normalizeFlip(raw) {
  if (!raw || raw.sell_price == null || raw.sell_price === '') return null;
  const cfg = {
    sell_price: Number(raw.sell_price),
    min_profit: raw.min_profit != null && raw.min_profit !== '' ? Number(raw.min_profit) : 0,
    ...(raw.platform ? { platform: String(raw.platform) } : {}),
    ...(raw.fee_percent != null && raw.fee_percent !== '' ? { fee_percent: Number(raw.fee_percent) } : {}),
    ...(raw.fixed_fee != null && raw.fixed_fee !== '' ? { fixed_fee: Number(raw.fixed_fee) } : {}),
    ...(raw.buy_tax_percent != null && raw.buy_tax_percent !== '' ? { buy_tax_percent: Number(raw.buy_tax_percent) } : {}),
    ...(raw.buy_shipping != null && raw.buy_shipping !== '' ? { buy_shipping: Number(raw.buy_shipping) } : {}),
    ...(raw.sell_shipping != null && raw.sell_shipping !== '' ? { sell_shipping: Number(raw.sell_shipping) } : {}),
  };
  // Validate inputs eagerly via flipMetrics so bad platform names or negative numbers fail immediately.
  flipMetrics({ ...cfg, buy_price: 0 });
  return cfg;
}

// A price already at the target sets off no alert later (an alert is for reaching it), so it is said at once: the headphones at
// $249.99 with a target of $250 were only "watched" (2026-12-24).
export const targetNote = (best, below) => (!below ? '' : best?.price > 0 && best.price <= below
  ? ` ALREADY AT THE TARGET: $${best.price.toFixed(2)} is at or below $${below}, so tell the user it can be bought at their price now. The next alert comes only if it drops further.`
  : ` Alert at or below $${below}.`);
export function addWatch({ agentId, kind, args, everyHours = 12, below = null, flip = null, best, seenUrls = null, expiresAt = '', autoComps = false }) {
  const list = loadWatches();
  const flipCfg = normalizeFlip(flip);
  const minHours = kind === 'listing' ? 0.25 : 1;
  const w = {
    id: Math.random().toString(36).slice(2, 8), agentId, kind, args,
    everyHours: Math.min(168, Math.max(minHours, Number(everyHours) || (kind === 'listing' ? 0.5 : 12))),
    below: Number(below) > 0 ? Number(below) : null,
    ...(flipCfg ? { flip: flipCfg } : {}),
    ...(autoComps ? { autoComps: true, compsRefreshedAt: Date.now() } : {}),
    ...(expiresAt ? { expiresAt: String(expiresAt).slice(0, 10) } : {}),
    ...(Array.isArray(seenUrls) ? { seenUrls: [...new Set(seenUrls)].slice(-100) } : {}),
    created: new Date().toISOString(), lastCheck: Date.now(),
    best, history: best ? [{ at: new Date().toISOString(), price: best.price }] : [],
  };
  w.title = describe(w);
  list.push(w);
  saveWatches(list);
  return w;
}

export function removeWatch(id) {
  const list = loadWatches();
  const kept = list.filter((w) => w.id !== id);
  if (kept.length !== list.length) saveWatches(kept);
  return kept.length !== list.length;
}

// Checks due watches one at a time. `alert(watch, message, important)` tells the user.
export async function checkDue(browser, alert, deps = {}) {
  const now = deps.now || Date.now;
  const runSearch = deps.runSearch || ((b, kind, args) => (
    kind === 'product'
      ? comparePrices(b, String(args.query || ''), { stores: Array.isArray(args.stores) ? args.stores : undefined })
      : kind === 'listing'
        ? searchListings(b, args)
        : runDealSearch(b, kind, args)
  ));
  const today = localDay(now());
  let list = loadWatches();
  const expired = list.filter((w) => (tripStart(w) && tripStart(w) < today) || (w.expiresAt && w.expiresAt < today));
  if (expired.length) {
    list = list.filter((w) => !expired.includes(w));
    saveWatches(list);
    for (const w of expired) alert(w, `Stopped watching ${w.title}: the date has passed.`, false);
  }
  const refreshComps = deps.refreshComps || ((b, q, cond) => soldCompsStats(b, { query: q, condition: cond }));
  for (const w of list.filter((x) => now() - x.lastCheck >= x.everyHours * 3600000)) {
    let found = null;
    let listings = null;
    try {
      const table = await runSearch(browser, w.kind, w.args);
      if (w.kind === 'listing') {
        listings = parseListingResults(table);
        found = listings[0] || null;
      } else {
        found = w.kind === 'product' ? cheapestProductOf(table) : cheapestOf(table);
      }
    } catch { /* transient search failure: try again next round */ }
    const fresh = loadWatches();
    const cur = fresh.find((x) => x.id === w.id);
    if (!cur) continue; // removed meanwhile
    cur.lastCheck = now();
    if (cur.flip && cur.autoComps && cur.args?.query && now() - (cur.compsRefreshedAt || 0) >= 7 * 86400000) {
      try {
        const compRes = await refreshComps(browser, cur.args.query, cur.args.condition);
        if (compRes?.stats?.count >= 3 && compRes.stats.p25 > 0) {
          cur.flip.sell_price = compRes.stats.p25;
          cur.flip.salesPerWeek = compRes.stats.salesPerWeek;
          cur.flip.velocity = compRes.stats.velocity;
        }
      } catch { /* comp refresh optional on transient block */ }
      cur.compsRefreshedAt = now();
    }
    // A "cheapest so far" that isn't the item (a $8.47 screwdriver kit for a 3DS, 2026-12-23) is forgotten.
    if (cur.kind === 'listing' && cur.best?.title && cur.args?.query && !filterListings(cur.args.query, [cur.best], { condition: cur.args.condition, includeParts: cur.args.includeParts }).kept.length) cur.best = null;
    if (cur.kind === 'listing' && Array.isArray(listings) && listings.length) {
      const seen = new Set(cur.seenUrls || []);
      // An auction in its last hours is news even if its opening bid was seen days ago.
      const seenKey = (it) => (it.auction ? `${it.url}#ending` : it.url);
      const bidNote = (it) => (it.auction ? ` (auction: the bid so far, ${it.auction}; it can still go up)` : '');
      const freshItems = listings.filter((it) => !seen.has(seenKey(it)));
      const prev = cur.best?.price;
      const hits = [];
      for (const it of freshItems) {
        if (cur.flip) {
          const m = flipMetrics({ ...cur.flip, buy_price: it.price });
          if (m.meetsTarget) {
            const score = scoreFlipOpportunity({ netProfit: m.netProfit, roiPct: m.roiPct, salesPerWeek: cur.flip.salesPerWeek });
            hits.push({ it, flip: m, score });
          }
        } else if (cur.below && it.price <= cur.below) {
          hits.push({ it, flip: null, score: Math.max(0, cur.below - it.price) });
        } else if (prev && it.price <= prev - Math.max(MIN_DROP, prev * 0.03)) {
          hits.push({ it, flip: null, score: Math.max(0, prev - it.price) });
        }
      }
      hits.sort((a, b) => b.score - a.score);
      for (const { it, flip } of hits.slice(0, 3)) {
        if (flip) {
          const roi = flip.roiPct != null ? `, ${flip.roiPct.toFixed(0)}% ROI` : '';
          const msg = `Flip snipe for ${cur.title}: $${it.price.toFixed(2)} on ${it.store}${bidNote(it)} — "${it.title}" (est. resale $${cur.flip.sell_price.toFixed(2)} -> $${flip.netProfit.toFixed(2)} net profit${roi}, target >= $${cur.flip.min_profit.toFixed(2)}) — ${it.url}`;
          alert(cur, msg, true);
          try {
            addMoneyAction({
              dedupeKey: `flip:${it.url}`,
              kind: 'flip_snipe',
              title: `Flip +$${flip.netProfit.toFixed(0)}: ${it.title} ($${it.price.toFixed(0)} on ${it.store})`,
              estDollars: flip.netProfit,
              detail: msg,
              url: it.url,
              draft: `${it.auction ? '' : `BUY MESSAGE:\n${draftBuyerMessage(it)}\n\n`}RESALE LISTING DRAFT:\n${draftResaleListing({ title: it.title, estSellPrice: cur.flip.sell_price, platform: cur.flip.platform })}`,
              meta: { watchId: cur.id, buyPrice: it.price, sellPrice: cur.flip.sell_price, platform: cur.flip.platform || 'ebay' },
            });
          } catch { /* action queue update optional */ }
        } else {
          const msg = `New listing alert for ${cur.title}: $${it.price.toFixed(2)} on ${it.store}${bidNote(it)} — "${it.title}"${cur.below ? ` (target <= $${cur.below})` : ''} — ${it.url}`;
          alert(cur, msg, true);
          try {
            addMoneyAction({
              dedupeKey: `listing:${it.url}`,
              kind: 'price_drop',
              title: `Deal: $${it.price.toFixed(0)} ${it.title} (${it.store})`,
              estDollars: cur.below && it.price < cur.below ? cur.below - it.price : prev ? Math.max(5, prev - it.price) : 10,
              detail: msg,
              url: it.url,
              draft: it.auction ? '' : draftBuyerMessage(it),
            });
          } catch { /* action queue update optional */ }
        }
      }
      cur.seenUrls = [...new Set([...(cur.seenUrls || []), ...listings.map(seenKey)])].slice(-100);
      if (found) {
        recordPrice(`listing ${cur.args?.source || 'both'} ${String(cur.args?.query || '').trim().toLowerCase()}`, found.price, found.store || 'listing');
        cur.history = [...(cur.history || []), { at: new Date(now()).toISOString(), price: found.price }].slice(-30);
        cur.best = found;
      }
    } else if (found) {
      if (cur.kind === 'product') recordPrice(`product ${String(cur.args?.query || '').trim().toLowerCase()}`, found.price, found.store || 'store');
      cur.history = [...(cur.history || []), { at: new Date(now()).toISOString(), price: found.price }].slice(-30);
      const prev = cur.best?.price;
      const dropped = prev && found.price <= prev - Math.max(MIN_DROP, prev * 0.03);
      const hitTarget = cur.below && found.price <= cur.below && !(prev && prev <= cur.below);
      let flipNow = null;
      let hitFlip = false;
      if (cur.flip) {
        flipNow = flipMetrics({ ...cur.flip, buy_price: found.price });
        const flipPrev = prev != null ? flipMetrics({ ...cur.flip, buy_price: prev }) : null;
        hitFlip = flipNow.meetsTarget && (!flipPrev || !flipPrev.meetsTarget || flipNow.netProfit >= flipPrev.netProfit + MIN_DROP);
      }
      if (hitFlip) {
        const roi = flipNow.roiPct != null ? `, ${flipNow.roiPct.toFixed(0)}% ROI` : '';
        const where = found.store ? ` at ${found.store}` : '';
        const link = found.url ? ` — ${found.url}` : '';
        const msg = `Flip alert for ${cur.title}: $${found.price.toFixed(2)}${where} (est. resale $${cur.flip.sell_price.toFixed(2)} -> $${flipNow.netProfit.toFixed(2)} net profit${roi}, target >= $${cur.flip.min_profit.toFixed(2)})${prev ? `; was $${prev}` : ''}${link}`;
        alert(cur, msg, true);
        try {
          addMoneyAction({
            dedupeKey: `flip:${cur.id}:${found.price}`,
            kind: 'flip_snipe',
            title: `Flip +$${flipNow.netProfit.toFixed(0)}: ${cur.title} ($${found.price.toFixed(0)})`,
            estDollars: flipNow.netProfit,
            detail: msg,
            url: found.url || '',
            draft: draftResaleListing({ title: cur.args?.query || cur.title, estSellPrice: cur.flip.sell_price, platform: cur.flip.platform }),
          });
        } catch { /* action queue update optional */ }
      } else if (dropped || hitTarget) {
        const link = found.url ? ` — ${found.url}` : '';
        const msg = `Price drop for ${cur.title}: now ${found.line.split(/ [—-] https?:/)[0].slice(0, 160)}${prev ? ` (was $${prev})` : ''}${cur.below ? `; your target is $${cur.below}` : ''}${link}.`;
        alert(cur, msg, true);
        const savedAmt = prev && found.price < prev ? prev - found.price : cur.below && found.price < cur.below ? cur.below - found.price : MIN_DROP;
        try {
          addMoneyAction({
            dedupeKey: `drop:${cur.id}:${found.price}`,
            kind: 'price_drop',
            title: `Price drop -$${savedAmt.toFixed(0)}: ${cur.title}`,
            estDollars: savedAmt,
            detail: msg,
            url: found.url || '',
            draft: cur.kind === 'product'
              ? `Hi Support — my recent ${found.store || ''} purchase (${cur.args?.query || cur.title}) just dropped from $${(prev || cur.below || found.price).toFixed(2)} to $${found.price.toFixed(2)} while still within the return/price-adjustment window. Could you credit the $${savedAmt.toFixed(2)} difference?`
              : `Rebook ${cur.title} at the lower $${found.price.toFixed(2)} rate (saves $${savedAmt.toFixed(2)}), then cancel the higher refundable reservation.`,
          });
        } catch { /* action queue update optional */ }
      }
      // The baseline follows the price both ways, so each alert is a real new low against the last check.
      cur.best = found;
    }
    saveWatches(fresh);
  }
}

export function startWatcher({ browser, alert, everyMs = 10 * 60 * 1000 }) {
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try { await checkDue(browser, alert); } catch { /* retry on next watcher tick */ } finally { running = false; }
  };
  setTimeout(tick, 60 * 1000).unref();
  setInterval(tick, everyMs).unref();
}
