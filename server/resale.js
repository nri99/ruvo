// Resale comps and secondary-market listing sniping:
// 1. Live eBay Sold/Completed comps (deal_search kind "comps"): reads recent completed sales, strips parts/broken/
//    accessories/bundles, and computes conservative P25 comp, median, average shipping, and sell-through pace.
// 2. Craigslist & eBay Newly-Listed Buy-It-Now scanner (deal_search & watch_price kind "listing"): finds underpriced
//    newly listed items and filters out junk/parts listings so snipe alerts only fire on real matches.
export { otherModel } from './shopping.js';
import { checked, isConnectedSite } from './sitehealth.js';
import { isBrand, notTheItem, titleMatch, otherModel } from './shopping.js';
import { recordPrice } from './pricehistory.js';

const CONDITION_CODES = { new: '1000', open_box: '1500', used: '3000', refurbished: '2000' };
const JUNK_RE = /\b(for parts|parts only|not working|no power|does not power|doesn'?t power|won'?t (?:turn|power) on|needs? (?:repair|fixing)|broken|as[- ]is|read desc|read description|empty box|box only|original box|retail box|no gpu|no card|manual only|damaged|cracked|defective|untested|locked|icloud|bad esn|water damage|salvage|junk|heatsink|heat sink|cooling fan|replacement fan|gpu fan|shroud|backplate|water ?block|pcb only|shell only|housing only)\b|[([]\s*box\s*[)\]]/i;
const ACCESSORY_RE = /\b(case|cover|skin|stand(?![ -]?(?:up|mixer|alone))|charger|cable|cord|strap|band|remote|mount|bag|pouch|adapter|dock|screen protector|replacement|earpads?|ear ?tips?|stylus|battery only|power supply|ac adapter|dust cover|(?:cpu|gpu|laptop|graphics card) cooler)\b/i;
const BUNDLE_RE = /\b(combo kit|combo|lot of \d+|\d+\s*pack|bundle|wholesale|bulk lot)\b/i;

const CL_CITY_MAP = {
  'san francisco': 'sfbay', 'bay area': 'sfbay', 'oakland': 'sfbay', 'san jose': 'sfbay',
  'los angeles': 'losangeles', 'new york': 'newyork', 'nyc': 'newyork', 'las vegas': 'lasvegas',
  'new orleans': 'neworleans', 'san diego': 'sandiego', 'san antonio': 'sanantonio',
  'salt lake city': 'saltlakecity', 'kansas city': 'kansascity', 'st louis': 'stlouis',
  'oklahoma city': 'oklahomacity', 'fort worth': 'dallas', 'dfw': 'dallas', 'dc': 'washingtondc',
  'washington dc': 'washingtondc', 'twin cities': 'minneapolis', 'fort lauderdale': 'miami',
  'panama city': 'panamacity', 'fort walton': 'okaloosa', 'destin': 'okaloosa',
};

export function craigslistSubdomain(city = '') {
  const raw = String(city || '').trim().toLowerCase().replace(/,\s*[a-z]{2}(\s+\d{5})?$/, '').replace(/\s+/g, ' ').trim();
  if (!raw) throw new Error('Craigslist search needs city (e.g. "denver", "boise", "austin").');
  const mapped = CL_CITY_MAP[raw] || raw.replace(/[^a-z0-9]/g, '');
  if (!/^[a-z0-9]{2,32}$/.test(mapped)) throw new Error(`Invalid Craigslist city "${city}".`);
  return mapped;
}

export function ebaySoldUrl(query, { condition } = {}) {
  const q = String(query || '').trim();
  if (!q) throw new Error('eBay sold comps needs query.');
  const condKey = String(condition || '').trim().toLowerCase().replace(/[\s-]+/g, '_');
  const cond = CONDITION_CODES[condKey] ? `&LH_ItemCondition=${CONDITION_CODES[condKey]}` : '';
  return `https://www.ebay.com/sch/i.html?_nkw=${encodeURIComponent(q).replace(/%20/g, '+')}&LH_Sold=1&LH_Complete=1&_sop=13${cond}`;
}

export function ebayNewBinUrl(query, { condition, maxPrice } = {}) {
  const q = String(query || '').trim();
  if (!q) throw new Error('eBay BIN search needs query.');
  const condKey = String(condition || '').trim().toLowerCase().replace(/[\s-]+/g, '_');
  const cond = CONDITION_CODES[condKey] ? `&LH_ItemCondition=${CONDITION_CODES[condKey]}` : '';
  const hi = Number(maxPrice) > 0 ? `&_udhi=${Math.round(Number(maxPrice))}` : '';
  return `https://www.ebay.com/sch/i.html?_nkw=${encodeURIComponent(q).replace(/%20/g, '+')}&LH_BIN=1&_sop=10${cond}${hi}`;
}

export function craigslistSearchUrl(query, { city, maxPrice } = {}) {
  const q = String(query || '').trim();
  if (!q) throw new Error('Craigslist search needs query.');
  const sub = craigslistSubdomain(city);
  const hi = Number(maxPrice) > 0 ? `&max_price=${Math.round(Number(maxPrice))}` : '';
  return `https://${sub}.craigslist.org/search/sss?query=${encodeURIComponent(q)}&sort=date${hi}`;
}

export function craigslistRssUrl(query, { city, maxPrice } = {}) {
  return `${craigslistSearchUrl(query, { city, maxPrice })}&format=rss`;
}

export function shopGoodwillUrl(query, { maxPrice } = {}) {
  const q = String(query || '').trim();
  const hi = Number(maxPrice) > 0 ? `&hp=${Math.round(Number(maxPrice))}` : '';
  return `https://shopgoodwill.com/categories/listing?st=${encodeURIComponent(q)}&sg=&c=&s=&lp=0${hi}`;
}

export function mercariSearchUrl(query, { maxPrice } = {}) {
  const q = String(query || '').trim();
  const hi = Number(maxPrice) > 0 ? `&maxPrice=${Math.round(Number(maxPrice) * 100)}` : '';
  return `https://www.mercari.com/search/?keyword=${encodeURIComponent(q)}&sortBy=2&status=on_sale${hi}`;
}

export function fbMarketplaceUrl(query, { maxPrice } = {}) {
  const q = String(query || '').trim();
  const hi = Number(maxPrice) > 0 ? `&maxPrice=${Math.round(Number(maxPrice))}` : '';
  return `https://www.facebook.com/marketplace/search/?query=${encodeURIComponent(q)}&sortBy=creation_time_descend${hi}`;
}

// Generates up to 3 realistic fat-finger typo queries on the longest alpha token for eBay BIN typo sniping.
export function ebayTypoQueries(query) {
  const words = String(query || '').trim().split(/\s+/).filter(Boolean);
  const candidates = words
    .map((w, i) => ({ w, i, letters: w.replace(/[^a-z]/gi, '') }))
    .filter((x) => x.letters.length >= 5)
    .sort((a, b) => b.letters.length - a.letters.length);
  if (!candidates.length) return [];
  const { w, i } = candidates[0];
  const variants = new Set();
  if (w.length >= 5) {
    // Dropped vowel/inner char (e.g. Nintendo -> Nintend)
    const mid = Math.floor(w.length / 2);
    variants.add(w.slice(0, mid) + w.slice(mid + 1));
    // Adjacent swap in middle (e.g. Sony / Dyson -> Dysno)
    if (mid > 1) variants.add(w.slice(0, mid - 1) + w[mid] + w[mid - 1] + w.slice(mid + 1));
    // Double letter (e.g. Garmin -> Garrmn / Garri...)
    variants.add(w.slice(0, mid) + w[mid] + w.slice(mid));
  }
  const out = [];
  for (const v of variants) {
    if (v.toLowerCase() === w.toLowerCase()) continue;
    const copy = [...words];
    copy[i] = v;
    out.push(copy.join(' '));
    if (out.length >= 3) break;
  }
  return out;
}

const decodeXml = (s) => String(s || '')
  .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
  .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
  .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
  .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'")
  .replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();

// Parses Craigslist's public RSS XML (<item> blocks) into normalized listing records.
export function parseCraigslistRss(xml = '') {
  const items = [];
  const seen = new Set();
  for (const m of String(xml || '').matchAll(/<item\b[^>]*>([\s\S]*?)<\/item>/gi)) {
    const block = m[1];
    const url = decodeXml(block.match(/<link[^>]*>([\s\S]*?)<\/link>/i)?.[1] || '');
    if (!url || !/^https?:\/\//.test(url) || seen.has(url)) continue;
    const rawTitle = decodeXml(block.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] || '');
    const desc = decodeXml(block.match(/<description[^>]*>([\s\S]*?)<\/description>/i)?.[1] || '');
    const posted = decodeXml(block.match(/<(?:dc:date|pubDate)[^>]*>([\s\S]*?)<\/(?:dc:date|pubDate)>/i)?.[1] || '');
    const pm = rawTitle.match(/\$([\d,]+(?:\.\d{2})?)/) || desc.match(/\$([\d,]+(?:\.\d{2})?)/);
    if (!pm) continue;
    const price = Number(pm[1].replace(/,/g, ''));
    if (!Number.isFinite(price) || price <= 0) continue;
    const locMatch = rawTitle.match(/\(([^()]{2,40})\)\s*(?:\$[\d,.]+\s*)?$/);
    const title = rawTitle.replace(/\s*\([^()]{2,40}\)\s*(?:\$[\d,.]+\s*)?$/, '').replace(/\s*\$[\d,]+(?:\.\d{2})?\s*$/, '').trim();
    if (!title) continue;
    seen.add(url);
    items.push({ title, price, shipping: 0, total: price, location: locMatch ? locMatch[1].trim() : '', posted, url, source: 'Craigslist' });
  }
  return items;
}

// ---- page readers (run inside the browser page; must be self-contained) ----------------------

function readEbayListings() {
  const items = [];
  const seen = new Set();
  let cards = [...document.querySelectorAll('li.s-item, li.s-card, div.s-item__wrapper')];
  if (!cards.length) cards = [...document.querySelectorAll('.srp-river-results li, ul.srp-results li')];
  for (const el of cards) {
    const linkEl = el.querySelector('a[href*="/itm/"]');
    if (!linkEl) continue;
    const rawUrl = linkEl.href || '';
    const idMatch = rawUrl.match(/\/itm\/(?:[^/?]+\/)?(\d{8,15})/);
    const url = idMatch ? `https://www.ebay.com/itm/${idMatch[1]}` : rawUrl.split('?')[0];
    if (!url || seen.has(url)) continue;
    const titleEl = el.querySelector('.s-item__title, .s-card__title, h3, [role="heading"]');
    const title = (titleEl?.innerText || linkEl.innerText || '')
      .replace(/^New Listing\s*/i, '')
      .replace(/\s*Opens in a new window or tab\s*$/i, '')
      .replace(/\s+/g, ' ')
      .trim();
    if (!title || /^shop on ebay$/i.test(title)) continue;
    const text = el.innerText || '';
    const priceEl = el.querySelector('.s-item__price, .s-card__price, .POSITIVE');
    const priceText = (priceEl?.innerText || '').trim();
    if (/\bto\b/i.test(priceText)) continue; // multi-variation price range isn't a single comp
    const pm = (priceText || text).match(/\$([\d,]+(?:\.\d{2})?)/);
    if (!pm) continue;
    const price = Number(pm[1].replace(/,/g, ''));
    if (!Number.isFinite(price) || price <= 0) continue;
    const shipText = (el.querySelector('.s-item__shipping, .s-item__logisticsCost, .s-card__attribute-row')?.innerText || text);
    const freeShip = /free\s+(shipping|delivery|international)/i.test(shipText);
    const sm = freeShip ? null : shipText.match(/\+\s*\$([\d,]+(?:\.\d{2})?)\s*(?:shipping|delivery)/i);
    const shipping = sm ? Number(sm[1].replace(/,/g, '')) : 0;
    const soldMatch = text.match(/Sold\s+([A-Z][a-z]{2}\s+\d{1,2},?\s+\d{4})/i);
    const condEl = el.querySelector('.SECONDARY_INFO, .s-item__subtitle, .s-card__subtitle');
    const condition = (condEl?.innerText || '').split('\n')[0].trim();
    seen.add(url);
    items.push({ title, price, shipping, total: Math.round((price + shipping) * 100) / 100, soldDate: soldMatch ? soldMatch[1] : '', condition, url, source: 'eBay' });
  }
  return { items };
}

function readCraigslistListings() {
  const items = [];
  const seen = new Set();
  const cards = [...document.querySelectorAll('li.cl-static-search-result, div.cl-search-result, li.result-row')];
  for (const el of cards) {
    const linkEl = el.querySelector('a[href*=".craigslist.org/"], a.titlestring, a.cl-app-anchor, a.result-title, a[href]');
    const url = linkEl?.href || '';
    if (!url || !/^https?:\/\//.test(url) || seen.has(url)) continue;
    const title = (el.querySelector('.title, .titlestring, .label, .result-title')?.innerText || linkEl.innerText || '').replace(/\s+/g, ' ').trim();
    if (!title) continue;
    const priceText = (el.querySelector('.price, .priceinfo, .result-price')?.innerText || el.innerText || '');
    const pm = priceText.match(/\$([\d,]+(?:\.\d{2})?)/);
    if (!pm) continue;
    const price = Number(pm[1].replace(/,/g, ''));
    if (!Number.isFinite(price) || price <= 0) continue;
    const location = (el.querySelector('.location, .meta, .result-hood')?.innerText || '').replace(/[()]/g, '').replace(/\s+/g, ' ').trim();
    const posted = (el.querySelector('time')?.getAttribute('datetime') || el.querySelector('.meta')?.innerText || '').trim();
    seen.add(url);
    items.push({ title, price, shipping: 0, total: price, location, posted, url, source: 'Craigslist' });
  }
  return { items };
}

function readMercariListings() {
  const items = [];
  const seen = new Set();
  for (const a of document.querySelectorAll('a[href*="/item/"]')) {
    const url = (a.href || '').split('?')[0];
    if (!url || seen.has(url)) continue;
    const text = (a.innerText || '').trim();
    const pm = text.match(/\$([\d,]+(?:\.\d{2})?)/);
    if (!pm) continue;
    const price = Number(pm[1].replace(/,/g, ''));
    if (!Number.isFinite(price) || price <= 0) continue;
    const title = text.replace(/\$[\d,]+(?:\.\d{2})?/g, ' ').replace(/\s+/g, ' ').trim();
    if (!title) continue;
    seen.add(url);
    items.push({ title, price, shipping: 0, total: price, url, source: 'Mercari' });
    if (items.length >= 25) break;
  }
  return { items };
}

function readFbListings() {
  const items = [];
  const seen = new Set();
  for (const a of document.querySelectorAll('a[href*="/marketplace/item/"]')) {
    const url = (a.href || '').split('?')[0];
    if (!url || seen.has(url)) continue;
    const text = (a.innerText || '').trim();
    const pm = text.match(/\$([\d,]+(?:\.\d{2})?)/);
    if (!pm) continue;
    const price = Number(pm[1].replace(/,/g, ''));
    if (!Number.isFinite(price) || price <= 0) continue;
    const lines = text.split('\n').map((s) => s.trim()).filter(Boolean);
    const title = lines.find((l) => !/^\$[\d,]+/.test(l) && l.length >= 3) || text.replace(/\$[\d,.]+/g, '').trim();
    if (!title) continue;
    seen.add(url);
    items.push({ title, price, shipping: 0, total: price, location: lines.at(-1) || '', url, source: 'Facebook Marketplace' });
    if (items.length >= 25) break;
  }
  return { items };
}

// ---- filtering & comp analysis ---------------------------------------------------------------

// Sold already, or not the thing itself: a tool for it, or its box without it.
const SOLD_RE = /^\s*sold\b/i;
const NOT_IT_RE = /\b(no (console|calculator|headphones?|device|unit|system|laptop|tablet|phone|camera|watch)|(console|device|unit|system|headphones?|calculator) not included|screwdriver|repair (tool|kit)|tool kit|manual and box only)\b/i;
// What people sell out of a thing they took apart, or beside it. A laptop's "value" was the middle of laptops, motherboards and
// palmrests: 23 of 89 used listings sorted by hand counted wrongly (found 2026-12-24).
const USED_PART_RE = /\b(motherboard|mainboard|logic board|palm ?rest|(?:lcd|screen|display) (?:assembly|panel|digitizer)|digitizer|touchpad|trackpad|bezel|battery (?:door|cover)|belt clip|memory card|lens cap|faceplate|front panel|door handle|carry strap|instruction (?:book|manual|booklet)|(?:owner'?s|user|service) manual|manual(?=\s*(?:$|only|book|instruction))|knobs?(?=\s*(?:$|set|only))|bowl(?=\s+\d|\s*$)|empty case|sleeve only|bit set|headshell|tone ?arm|(?:spare|extra) spool|flash (?:bar|cube|unit)|film pack|(?:roller|brush|cleaner|vacuum) head(?=\s*(?:$|only))|casters?|arm pads?|seat cushion|guide rail|otterbox|spigen|zagg|lifeproof|casetify)\b/i;
// "w/ original box and manual" comes with it; "original box" alone is the box.
const withoutExtras = (title) => title.replace(/\s(?:with|w\/|includes?|including|\+|&|plus)(?=\W|\w).*$/i, '');
function notWhole(query, title) {
  const q = query.toLowerCase(), own = withoutExtras(title), part = own.match(USED_PART_RE)?.[0];
  if (part && !q.includes(part.toLowerCase().split(' ')[0])) return true;
  if (/\bconsole\b/.test(q) && !/\b(console|system|handheld|(?:disc|digital) edition|\d+ ?[gt]b|dol-\d+)\b/i.test(own)) return true; // a game or a controller for it
  if (/\bset\b/.test(q) && !/\bsets?\b|\b\d+[ -]?(?:pcs?|pieces?)\b|\bset of\b|\bnesting\b/i.test(title)) return true; // one bowl out of the set
  // "Makita track saw": a title without the brand, and without a model number that would name it, is somebody else's.
  const asked = q.match(/[a-z0-9]+/g) || [], brand = asked.find(isBrand), low = title.toLowerCase().replace(/[^a-z0-9]/g, '');
  if (brand && !low.includes(brand) && !asked.some((w) => /\d/.test(w) && w.length > 2 && low.includes(w))) return true;
  return !!notTheItem(query, title);
}
export function filterListings(query, rawItems = [], { includeParts = false, condition = '' } = {}) {
  const q = String(query || '').toLowerCase();
  const allowJunk = includeParts || JUNK_RE.test(q);
  const allowAcc = ACCESSORY_RE.test(q);
  const allowBundle = BUNDLE_RE.test(q);
  const kept = [];
  let skipped = 0;
  for (const it of rawItems) {
    const title = String(it?.title || '');
    const cond = String(it?.condition || '');
    const price = Number(it?.price);
    if (!title || !Number.isFinite(price) || price <= 0) { skipped++; continue; }
    // Broken is broken wherever it stands; a box only when it is not what comes with it.
    const junk = title.replace(/\s(?:with|w\/|includes?|including|\+|&|in)\s+(?:the\s+|its\s+)?(?:original|retail)\s+box\b/i, ' ');
    if (!allowJunk && (JUNK_RE.test(junk) || /parts only|not working/i.test(cond))) { skipped++; continue; }
    // "headphones with case" is the headphones; "case with strap" is still a case.
    if (!allowAcc && ACCESSORY_RE.test(title.replace(/\s(?:with|w\/|includes?|including)(?=\W|\w).*$/i, ''))) { skipped++; continue; }
    if (!allowBundle && BUNDLE_RE.test(title)) { skipped++; continue; }
    if (SOLD_RE.test(title) || (!allowAcc && !allowJunk && NOT_IT_RE.test(title)) || otherModel(query, title, { condition })) { skipped++; continue; }
    if (titleMatch(query, title) < 0.5 || (!allowAcc && !allowJunk && notWhole(q, title))) { skipped++; continue; }
    const shipping = Number.isFinite(Number(it.shipping)) && Number(it.shipping) >= 0 ? Number(it.shipping) : 0;
    const total = Math.round((price + shipping) * 100) / 100;
    kept.push({ ...it, price, shipping, total });
  }
  return { kept, skipped };
}

function percentile(sorted, p) {
  if (!sorted.length) return null;
  const idx = (sorted.length - 1) * p;
  const lo = Math.floor(idx), hi = Math.ceil(idx);
  const val = lo === hi ? sorted[lo] : sorted[lo] + (sorted[hi] - sorted[lo]) * (idx - lo);
  return Math.round(val * 100) / 100;
}

export function analyzeComps(query, rawItems = [], { includeParts = false, now = Date.now } = {}) {
  const { kept, skipped: filterSkipped } = filterListings(query, rawItems, { includeParts });
  if (!kept.length) return { count: 0, skipped: filterSkipped, items: [], p25: null, median: null, p75: null, low: null, high: null, avgShipping: 0, salesPerWeek: null, velocity: 'Unknown' };
  const rawTotals = kept.map((x) => x.total).sort((a, b) => a - b);
  const roughMed = percentile(rawTotals, 0.5);
  let clean = kept;
  let outlierSkipped = 0;
  if (kept.length >= 5 && roughMed > 0) {
    clean = kept.filter((x) => x.total >= roughMed * 0.15 && x.total <= roughMed * 3.5);
    outlierSkipped = kept.length - clean.length;
    if (!clean.length) { clean = kept; outlierSkipped = 0; }
  }
  const totals = clean.map((x) => x.total).sort((a, b) => a - b);
  const avgShipping = Math.round((clean.reduce((s, x) => s + x.shipping, 0) / clean.length) * 100) / 100;
  const dates = clean.map((x) => (x.soldDate ? Date.parse(x.soldDate) : NaN)).filter((t) => Number.isFinite(t)).sort((a, b) => a - b);
  let salesPerWeek = null;
  let velocity = 'Unknown';
  if (dates.length >= 2) {
    const spanDays = Math.max(1, (Math.max(now(), dates.at(-1)) - dates[0]) / 86400000);
    salesPerWeek = Math.round((dates.length / spanDays) * 7 * 10) / 10;
    velocity = salesPerWeek >= 5 ? 'Fast' : salesPerWeek >= 1 ? 'Steady' : 'Slow';
  }
  return {
    count: clean.length,
    skipped: filterSkipped + outlierSkipped,
    items: clean,
    p25: percentile(totals, 0.25),
    median: percentile(totals, 0.5),
    p75: percentile(totals, 0.75),
    low: totals[0],
    high: totals.at(-1),
    avgShipping,
    salesPerWeek,
    velocity,
  };
}

export function formatComps(query, stats, url, error = '') {
  if (!stats.count) {
    if (error) return `eBay Sold Comps for "${query}": couldn't read eBay sold listings (${error}). Open manually: ${url}`;
    return `eBay Sold Comps for "${query}": no matching completed sales found (${stats.skipped} non-matching/parts listings filtered). Check manually: ${url}`;
  }
  const rows = stats.items.slice(0, 6).map((it, i) => `${i + 1}. $${it.total.toFixed(2)} ($${it.price.toFixed(2)}${it.shipping ? ` + $${it.shipping.toFixed(2)} ship` : ' free ship'})${it.soldDate ? ` [${it.soldDate}]` : ''} — ${it.title} ${it.url}`);
  const lines = [
    `eBay Sold Comps for "${query}" (${stats.count} clean sold listings; ${stats.skipped} parts/accessories/outliers filtered):`,
    `- Conservative comp (25th percentile): $${stats.p25.toFixed(2)}`,
    `- Median sold total: $${stats.median.toFixed(2)} (75th pct: $${stats.p75.toFixed(2)}; range $${stats.low.toFixed(2)}–$${stats.high.toFixed(2)})`,
    `- Average shipping: $${stats.avgShipping.toFixed(2)}`,
    ...(stats.salesPerWeek !== null ? [`- Sell-through pace: ~${stats.salesPerWeek} sales/week (${stats.velocity})`] : []),
    `See all sold comps: ${url}`,
    '',
    'Recent verified sales:',
    ...rows,
    '',
    `Tip: Use sell_price ${stats.p25.toFixed(2)} (conservative) or ${stats.median.toFixed(2)} (median) in money action "flip" to compute exact net profit after fees.`,
  ];
  return lines.join('\n');
}

export async function soldCompsStats(browser, { query, condition, includeParts } = {}, deps = {}) {
  let url = ebaySoldUrl(query, { condition });
  const extract = deps.extract || ((u, fn) => browser.extract(u, fn, null, { waitMs: 12000 }));
  let res = await extract(url, readEbayListings).catch((e) => ({ items: [], error: e.message }));
  // Some eBay categories return 0 items when LH_ItemCondition is combined with LH_Sold; retry once without condition.
  if (!(res.items || []).length && !res.error && condition) {
    const broader = ebaySoldUrl(query, {});
    const retry = await extract(broader, readEbayListings).catch((e) => ({ items: [], error: e.message }));
    if ((retry.items || []).length || retry.error) { res = retry; url = broader; }
  }
  // A sold page with no listings at all (not even filtered ones) is a sign-in or bot wall or a layout change, not proof of zero sales.
  if (!(res.items || []).length && !res.error) res = { ...res, error: 'the sold page showed no listings at all, likely a sign-in or bot check; this is not evidence of zero sales' };
  checked('ebay-sold', (res.items || []).length > 0, res.error);
  const stats = analyzeComps(query, res.items || [], { includeParts, now: deps.now });
  if (stats.median) recordPrice(`comps ${String(query).trim().toLowerCase()}`, stats.median, 'eBay Sold');
  return { stats, url, error: res.error || '' };
}

export async function soldComps(browser, opts = {}, deps = {}) {
  const { stats, url, error } = await soldCompsStats(browser, opts, deps);
  return formatComps(opts.query, stats, url, error);
}

const VALID_SOURCES = new Set(['craigslist', 'ebay_bin', 'ebay', 'both', 'ebay_typo', 'shopgoodwill', 'mercari', 'fb_marketplace', 'all']);

// "3d 23h", "23h 13m", "12m 4s" -> hours; null when it doesn't say.
export function hoursLeft(s) {
  const m = [...String(s || '').matchAll(/(\d+)\s*([dhms])/g)];
  return m.length ? m.reduce((n, [, v, u]) => n + Number(v) * { d: 24, h: 1, m: 1 / 60, s: 1 / 3600 }[u], 0) : null;
}
const BID_COUNTS = 4; // hours before its end that an auction's bid says something about its price (watches look every two)
const openAuction = (it) => 'bidEndsIn' in it && !(it.bidEndsIn != null && it.bidEndsIn <= BID_COUNTS);

async function fetchShopGoodwill(query, { maxPrice } = {}, deps = {}) {
  const fetcher = deps.fetchShopGoodwill || (async () => {
    const res = await fetch('https://buyerapi.shopgoodwill.com/api/Search/ItemListing', {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json', 'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/141.0' },
      body: JSON.stringify({
        isSize: false, searchText: query, searchDescriptions: false, searchClosedAuctions: false,
        lowPrice: '0', highPrice: maxPrice ? String(Math.round(maxPrice)) : '999999',
        sortColumn: '4', sortDescending: false, pageSize: 20, page: 1,
      }),
      signal: AbortSignal.timeout(12000),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res.json();
  });
  const j = await fetcher(query, { maxPrice });
  const rows = j?.searchResults?.items || j?.items || [];
  return rows.map((r) => {
    const id = r.itemId || r.id;
    const price = Number(r.currentPrice ?? r.buyNowPrice ?? r.price ?? 0);
    const shipping = Number(r.shippingPrice ?? 0);
    const title = String(r.title || '').trim();
    if (!id || !title || !Number.isFinite(price) || price <= 0) return null;
    return {
      title,
      price,
      shipping: Number.isFinite(shipping) && shipping >= 0 ? shipping : 0,
      total: Math.round((price + (Number.isFinite(shipping) && shipping > 0 ? shipping : 0)) * 100) / 100,
      url: `https://shopgoodwill.com/item/${id}`,
      // An auction's price is only the bid so far, until it is about to end.
      ...(Number(r.buyNowPrice) > 0 && Number(r.buyNowPrice) === price ? {} : r.remainingTime ? { bidEndsIn: hoursLeft(r.remainingTime), bids: Number(r.numBids) || 0, left: String(r.remainingTime).trim() } : {}),
      source: 'ShopGoodwill',
    };
  }).filter(Boolean);
}

// ---- secondary-market listing scanner (Craigslist + eBay BIN + Typo + ShopGoodwill + Mercari + FB) ---

export async function searchListings(browser, { query, source = 'both', city = '', max_price, maxPrice, condition, includeParts } = {}, deps = {}) {
  const q = String(query || '').trim();
  if (!q) throw new Error('listing search needs query (the item to find).');
  const rawSrc = String(source || 'both').trim().toLowerCase().replace(/[\s-]+/g, '_');
  const tokens = rawSrc.split(',').map((t) => t.trim()).filter(Boolean);
  if (!tokens.length || tokens.some((t) => !VALID_SOURCES.has(t))) {
    throw new Error('source must be "craigslist", "ebay_bin", "both", "ebay_typo", "shopgoodwill", "mercari", "fb_marketplace" or "all".');
  }
  const has = (k) => tokens.includes(k) || tokens.includes('all');
  const hasCity = Boolean(String(city || '').trim());
  const wantCl = has('craigslist') || (has('both') && hasCity);
  const wantEbay = has('ebay_bin') || has('ebay') || has('both');
  const wantTypo = has('ebay_typo');
  const wantSg = has('shopgoodwill');
  const wantMercari = has('mercari');
  const wantFb = has('fb_marketplace');
  if (tokens.includes('craigslist') && !hasCity) throw new Error('Craigslist search needs city (e.g. "denver", "boise").');

  const maxP = Number(max_price ?? maxPrice) > 0 ? Number(max_price ?? maxPrice) : undefined;
  const extract = deps.extract || ((u, fn) => browser.extract(u, fn, null, { waitMs: 12000 }));
  const raw = [];
  const typoRaw = [];
  const urls = [];
  const errors = [];

  if (wantCl && hasCity) {
    const clUrl = craigslistSearchUrl(q, { city, maxPrice: maxP });
    const rssUrl = craigslistRssUrl(q, { city, maxPrice: maxP });
    urls.push(`Craigslist: ${clUrl}`);
    const fetchRss = deps.fetchRss || (async (u) => {
      const r = await fetch(u, { headers: { accept: 'application/rss+xml, application/xml, text/xml' }, signal: AbortSignal.timeout(12000) });
      return r.ok ? r.text() : '';
    });
    let clItems = [];
    let clErr = '';
    try { clItems = parseCraigslistRss(await fetchRss(rssUrl)); } catch { /* fall back to browser reader below */ }
    if (!clItems.length) {
      const res = await extract(clUrl, readCraigslistListings).catch((e) => ({ items: [], error: e.message }));
      clItems = res.items || [];
      clErr = res.error || '';
    }
    checked('craigslist', clItems.length > 0, clErr);
    if (clErr) errors.push(`Craigslist: ${clErr}`);
    for (const it of clItems) raw.push({ ...it, source: `Craigslist ${craigslistSubdomain(city)}` });
  }
  if (wantEbay) {
    const ebUrl = ebayNewBinUrl(q, { condition, maxPrice: maxP });
    urls.push(`eBay BIN: ${ebUrl}`);
    const res = await extract(ebUrl, readEbayListings).catch((e) => ({ items: [], error: e.message }));
    checked('ebay-bin', (res.items || []).length > 0, res.error);
    if (res.error) errors.push(`eBay BIN: ${res.error}`);
    for (const it of res.items || []) raw.push({ ...it, source: 'eBay BIN' });
  }
  if (wantTypo) {
    const typos = ebayTypoQueries(q).slice(0, 2);
    for (const tq of typos) {
      const tyUrl = ebayNewBinUrl(tq, { condition, maxPrice: maxP });
      urls.push(`eBay Typo (${tq}): ${tyUrl}`);
      const res = await extract(tyUrl, readEbayListings).catch((e) => ({ items: [], error: e.message }));
      if (res.error) errors.push(`eBay Typo (${tq}): ${res.error}`);
      for (const it of res.items || []) typoRaw.push({ ...it, source: `eBay Typo "${tq}"`, _typoQuery: tq });
    }
  }
  if (wantSg) {
    urls.push(`ShopGoodwill: ${shopGoodwillUrl(q, { maxPrice: maxP })}`);
    try {
      const sgItems = await fetchShopGoodwill(q, { maxPrice: maxP }, deps);
      for (const it of sgItems) raw.push(it);
    } catch (e) { errors.push(`ShopGoodwill: ${e.message}`); }
  }
  if (wantMercari) {
    const mUrl = mercariSearchUrl(q, { maxPrice: maxP });
    urls.push(`Mercari: ${mUrl}`);
    const res = await extract(mUrl, readMercariListings).catch((e) => ({ items: [], error: e.message }));
    if (res.error) errors.push(`Mercari: ${res.error}`);
    for (const it of res.items || []) raw.push({ ...it, source: 'Mercari' });
  }
  if (wantFb) {
    const fbConnected = deps.fbConnected !== undefined ? deps.fbConnected : isConnectedSite('facebook.com');
    const fbUrl = fbMarketplaceUrl(q, { maxPrice: maxP });
    urls.push(`Facebook Marketplace: ${fbUrl}`);
    if (!fbConnected) {
      errors.push('Facebook Marketplace: sign in to facebook.com via Connected Sites in Settings to scan');
    } else {
      const res = await extract(fbUrl, readFbListings).catch((e) => ({ items: [], error: e.message }));
      if (res.error) errors.push(`Facebook Marketplace: ${res.error}`);
      for (const it of res.items || []) raw.push({ ...it, source: 'Facebook Marketplace' });
    }
  }

  const baseFiltered = filterListings(q, raw, { includeParts, condition });
  const kept = [...baseFiltered.kept];
  let skipped = baseFiltered.skipped;
  for (const it of typoRaw) {
    const f = filterListings(it._typoQuery || q, [it], { includeParts });
    if (f.kept.length) kept.push(...f.kept); else skipped += f.skipped;
  }
  const deduped = [...new Map(kept.map((it) => [it.url, it])).values()];
  const capped = maxP ? deduped.filter((x) => x.total <= maxP) : deduped;
  const auctions = capped.filter(openAuction).sort((a, b) => (a.bidEndsIn ?? 1e9) - (b.bidEndsIn ?? 1e9));
  const sorted = capped.filter((x) => !openAuction(x)).sort((a, b) => a.total - b.total);
  if (sorted.length) recordPrice(`listing ${rawSrc} ${q.toLowerCase()}`, sorted[0].total, sorted[0].source);

  const header = [
    `Live listings for "${q}" (${sorted.length} matches, cheapest first; ${skipped} parts/accessories/non-matches filtered)${maxP ? `, max $${maxP}` : ''}:`,
    ...urls,
    ...(errors.length ? [`Notes: ${errors.join('; ')}`] : []),
  ];
  // Not numbered: a watch reads the numbered ones, and an opening bid is no price to buy at (nor "seen" before its last hours).
  const running = auctions.length ? ['', 'Auctions still running (the bid so far, NOT what it will sell for):', ...auctions.slice(0, 8).map((it) => `- $${it.total.toFixed(2)} bid, ${it.bids} bid${it.bids === 1 ? '' : 's'}, ${it.left} left (${it.source}) — ${it.title} ${it.url}`)] : [];
  if (!sorted.length) return [...header, '', 'No matching listings found right now.', ...running].join('\n');

  const rows = sorted.slice(0, 12).map((it, i) => `${i + 1}. $${it.total.toFixed(2)} (${it.source}${it.shipping ? `, $${it.price.toFixed(2)} + $${it.shipping.toFixed(2)} ship` : ''}${it.location ? `, ${it.location}` : ''}${'bidEndsIn' in it ? `, auction bid, ${it.left} left` : ''}) — ${it.title} ${it.url}`);
  return [...header, '', ...rows, ...running].join('\n');
}

// Parse numbered listing lines from searchListings() output: [{ price, store, title, url, line }].
export function parseListingResults(text) {
  const out = [];
  for (const line of String(text || '').split('\n')) {
    const m = line.match(/^\d+\.\s+\$([\d,]+(?:\.\d{2})?)\s+\((.+?)\)\s+—\s+(.+?)\s+(https?:\/\/\S+)\s*$/);
    if (!m) continue;
    const price = Number(m[1].replace(/,/g, ''));
    if (!Number.isFinite(price) || price <= 0) continue;
    const store = m[2].split(',')[0].trim();
    const title = m[3].trim();
    const url = m[4].trim();
    const left = m[2].match(/auction bid, (.+? left)/)?.[1]; // the price is the bid so far
    out.push({ price, store, title, url, ...(left ? { auction: left } : {}), line: `${store}: $${price.toFixed(2)} — ${title} — ${url}` });
  }
  return out;
}
