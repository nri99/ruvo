// Unified Passive Savings & Active Income engine (data/money-ops.json). Zero-GPU background
// checks track post-purchase price drops, bill-creep renewals, weekly grocery/gas staples,
// resale flip inventory + drafts, early-bird job leads, and a realized Savings/Profit ROI ledger.
import crypto from 'node:crypto';
import fs from 'node:fs';
import { writeFileAtomic } from './savefile.js';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { gasPrices } from './gas.js';
import { groceryDeals } from './groceries.js';
import { jobKey, readTracker } from './jobhunt.js';
import { searchJobs } from './jobs.js';
import { flipMetrics } from './money.js';
import { nextDue, normalizeDate } from './records.js';
import { webSearch } from './search.js';

const DATA = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'data');
const file = () => path.join(process.env.AGENT_STUDIO_DATA || DATA, 'money-ops.json');

const DEFAULT_STATE = () => ({
  config: {
    postPurchaseWatch: true,
    billCreepAlerts: true,
    autoRefreshComps: true,
    weeklyStaples: { enabled: false, zip: '', items: ['chicken breast', 'eggs', 'milk', 'ground beef'], dayOfWeek: 3, lastRun: '' },
    dailyJobScout: { enabled: false, query: '', location: '', minPay: 0, remoteOnly: false, lastRun: '', seenUrls: [] },
  },
  actions: [],
  ledger: [],
  inventory: [],
});

export function loadMoneyOps() {
  const def = DEFAULT_STATE();
  try {
    const raw = JSON.parse(fs.readFileSync(file(), 'utf8'));
    const cfg = raw?.config || {};
    return {
      config: {
        postPurchaseWatch: cfg.postPurchaseWatch !== false,
        billCreepAlerts: cfg.billCreepAlerts !== false,
        autoRefreshComps: cfg.autoRefreshComps !== false,
        weeklyStaples: { ...def.config.weeklyStaples, ...(cfg.weeklyStaples || {}), items: Array.isArray(cfg.weeklyStaples?.items) ? cfg.weeklyStaples.items.slice(0, 12) : def.config.weeklyStaples.items },
        dailyJobScout: { ...def.config.dailyJobScout, ...(cfg.dailyJobScout || {}), seenUrls: Array.isArray(cfg.dailyJobScout?.seenUrls) ? cfg.dailyJobScout.seenUrls.slice(-300) : [] },
      },
      actions: Array.isArray(raw?.actions) ? raw.actions.slice(0, 120) : [],
      ledger: Array.isArray(raw?.ledger) ? raw.ledger.slice(0, 500) : [],
      inventory: Array.isArray(raw?.inventory) ? raw.inventory.slice(0, 200) : [],
    };
  } catch { /* missing or unreadable state initializes clean defaults */ return def; }
}

function saveMoneyOps(state) {
  const target = file();
  fs.mkdirSync(path.dirname(target), { recursive: true });
  writeFileAtomic(target, JSON.stringify(state, null, 1));
}

const uid = () => crypto.randomBytes(4).toString('hex');
const money2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const EARNING_KINDS = new Set(['flip_snipe', 'job_lead', 'stale_inventory']);

export function updateMoneyConfig(patch = {}) {
  const s = loadMoneyOps();
  if (patch.postPurchaseWatch !== undefined) s.config.postPurchaseWatch = !!patch.postPurchaseWatch;
  if (patch.billCreepAlerts !== undefined) s.config.billCreepAlerts = !!patch.billCreepAlerts;
  if (patch.autoRefreshComps !== undefined) s.config.autoRefreshComps = !!patch.autoRefreshComps;
  if (patch.weeklyStaples && typeof patch.weeklyStaples === 'object') {
    const ws = patch.weeklyStaples;
    const items = Array.isArray(ws.items)
      ? ws.items.map((x) => String(x).trim()).filter(Boolean)
      : typeof ws.items === 'string'
        ? ws.items.split(',').map((x) => x.trim()).filter(Boolean)
        : s.config.weeklyStaples.items;
    s.config.weeklyStaples = {
      ...s.config.weeklyStaples,
      ...(ws.enabled !== undefined ? { enabled: !!ws.enabled } : {}),
      ...(ws.zip !== undefined ? { zip: String(ws.zip).replace(/[^\d]/g, '').slice(0, 5) } : {}),
      ...(ws.dayOfWeek !== undefined ? { dayOfWeek: Math.max(0, Math.min(6, Number(ws.dayOfWeek) || 0)) } : {}),
      ...(ws.lastRun !== undefined ? { lastRun: String(ws.lastRun).slice(0, 20) } : {}),
      items: items.slice(0, 12),
    };
  }
  if (patch.dailyJobScout && typeof patch.dailyJobScout === 'object') {
    const js = patch.dailyJobScout;
    s.config.dailyJobScout = {
      ...s.config.dailyJobScout,
      ...(js.enabled !== undefined ? { enabled: !!js.enabled } : {}),
      ...(js.query !== undefined ? { query: String(js.query).trim().slice(0, 160) } : {}),
      ...(js.location !== undefined ? { location: String(js.location).trim().slice(0, 100) } : {}),
      ...(js.minPay !== undefined ? { minPay: Math.max(0, Number(js.minPay) || 0) } : {}),
      ...(js.remoteOnly !== undefined ? { remoteOnly: !!js.remoteOnly } : {}),
      ...(js.lastRun !== undefined ? { lastRun: String(js.lastRun).slice(0, 20) } : {}),
      ...(Array.isArray(js.seenUrls) ? { seenUrls: [...new Set(js.seenUrls)].slice(-300) } : {}),
    };
  }
  saveMoneyOps(s);
  return s.config;
}

export function addMoneyAction({ dedupeKey = '', kind, title, estDollars = 0, detail = '', url = '', draft = '', meta = null }) {
  const s = loadMoneyOps();
  const cleanTitle = String(title || '').replace(/\s+/g, ' ').trim().slice(0, 180);
  if (!cleanTitle) throw new Error('Action needs a title.');
  const key = String(dedupeKey || `${kind}:${cleanTitle}`).toLowerCase().slice(0, 220);
  const existing = s.actions.find((a) => a.dedupeKey === key && (a.status === 'open' || Date.now() - Date.parse(a.created || 0) < 7 * 86400000));
  if (existing) return { action: existing, created: false };
  const action = {
    id: uid(),
    dedupeKey: key,
    kind: String(kind || 'price_drop'),
    title: cleanTitle,
    estDollars: money2(Math.max(0, Number(estDollars) || 0)),
    detail: String(detail || '').trim().slice(0, 800),
    url: /^https?:\/\//i.test(String(url || '').trim()) ? String(url).trim().slice(0, 400) : '',
    draft: String(draft || '').trim().slice(0, 1800),
    status: 'open',
    created: new Date().toISOString(),
    resolvedAt: '',
    realizedDollars: 0,
    ...(meta && typeof meta === 'object' ? { meta } : {}),
  };
  s.actions.unshift(action);
  s.actions = s.actions.slice(0, 120);
  saveMoneyOps(s);
  return { action, created: true };
}

export function addLedgerEntry({ kind = 'saved', category = 'other', title, amount, note = '' }) {
  const amt = money2(Number(String(amount ?? '').replace(/[$,\s]/g, '')));
  const cleanTitle = String(title || '').replace(/\s+/g, ' ').trim().slice(0, 140);
  if (!cleanTitle) throw new Error('Ledger entry needs a title.');
  if (!Number.isFinite(amt) || amt <= 0) throw new Error('Ledger amount must be greater than zero.');
  const s = loadMoneyOps();
  const entry = {
    id: uid(),
    kind: kind === 'earned' ? 'earned' : 'saved',
    category: String(category || 'other').trim().slice(0, 40),
    title: cleanTitle,
    amount: amt,
    at: new Date().toISOString(),
    note: String(note || '').trim().slice(0, 200),
  };
  s.ledger.unshift(entry);
  s.ledger = s.ledger.slice(0, 500);
  saveMoneyOps(s);
  return entry;
}

export function removeLedgerEntry(id) {
  const s = loadMoneyOps();
  const before = s.ledger.length;
  s.ledger = s.ledger.filter((e) => e.id !== String(id));
  if (s.ledger.length === before) return false;
  saveMoneyOps(s);
  return true;
}

export function resolveMoneyAction(id, { status = 'done', realizedDollars = null, note = '' } = {}) {
  const s = loadMoneyOps();
  const act = s.actions.find((a) => a.id === String(id));
  if (!act) return null;
  const st = status === 'dismissed' ? 'dismissed' : 'done';
  act.status = st;
  act.resolvedAt = new Date().toISOString();
  const dollars = realizedDollars !== null && realizedDollars !== undefined && realizedDollars !== ''
    ? money2(Math.max(0, Number(String(realizedDollars).replace(/[$,\s]/g, '')) || 0))
    : act.estDollars;
  act.realizedDollars = st === 'done' ? dollars : 0;
  saveMoneyOps(s);
  if (st === 'done' && dollars > 0) {
    addLedgerEntry({
      kind: EARNING_KINDS.has(act.kind) ? 'earned' : 'saved',
      category: act.kind,
      title: act.title,
      amount: dollars,
      note,
    });
  }
  return act;
}

export function ledgerSummary(now = Date.now) {
  const s = loadMoneyOps();
  const monthPrefix = new Date(now()).toISOString().slice(0, 7);
  let totalSaved = 0;
  let totalEarned = 0;
  let monthSaved = 0;
  let monthEarned = 0;
  for (const e of s.ledger) {
    const a = Number(e.amount) || 0;
    const thisMonth = String(e.at || '').startsWith(monthPrefix);
    if (e.kind === 'earned') {
      totalEarned += a;
      if (thisMonth) monthEarned += a;
    } else {
      totalSaved += a;
      if (thisMonth) monthSaved += a;
    }
  }
  return {
    totalSaved: money2(totalSaved),
    totalEarned: money2(totalEarned),
    totalImpact: money2(totalSaved + totalEarned),
    monthSaved: money2(monthSaved),
    monthEarned: money2(monthEarned),
  };
}

export function addFlipItem({ title, buyPrice, buyTax = 0, buyShip = 0, estSellPrice = 0, platform = 'ebay', listingDraft = '' }) {
  const cleanTitle = String(title || '').replace(/\s+/g, ' ').trim().slice(0, 140);
  const buy = money2(Number(buyPrice));
  if (!cleanTitle) throw new Error('Flip item needs a title.');
  if (!Number.isFinite(buy) || buy < 0) throw new Error('Flip buyPrice must be >= 0.');
  const s = loadMoneyOps();
  const item = {
    id: uid(),
    title: cleanTitle,
    buyPrice: buy,
    buyTax: money2(Math.max(0, Number(buyTax) || 0)),
    buyShip: money2(Math.max(0, Number(buyShip) || 0)),
    estSellPrice: money2(Math.max(0, Number(estSellPrice) || 0)),
    platform: String(platform || 'ebay').trim().toLowerCase(),
    status: 'bought',
    boughtAt: new Date().toISOString(),
    listedAt: '',
    soldAt: '',
    soldPrice: 0,
    fees: 0,
    sellShip: 0,
    netProfit: 0,
    listingUrl: '',
    listingDraft: String(listingDraft || '').trim().slice(0, 2000),
  };
  s.inventory.unshift(item);
  s.inventory = s.inventory.slice(0, 200);
  saveMoneyOps(s);
  return item;
}

export function markFlipListed(id, { listingPrice = null, platform = null, listingUrl = '' } = {}) {
  const s = loadMoneyOps();
  const item = s.inventory.find((x) => x.id === String(id));
  if (!item) return null;
  item.status = 'listed';
  item.listedAt ||= new Date().toISOString();
  if (listingPrice != null && Number(listingPrice) > 0) item.estSellPrice = money2(Number(listingPrice));
  if (platform) item.platform = String(platform).trim().toLowerCase();
  if (listingUrl && /^https?:\/\//i.test(String(listingUrl).trim())) item.listingUrl = String(listingUrl).trim().slice(0, 400);
  saveMoneyOps(s);
  return item;
}

export function markFlipSold(id, { soldPrice, fees = null, sellShip = 0 } = {}) {
  const s = loadMoneyOps();
  const item = s.inventory.find((x) => x.id === String(id));
  if (!item) return null;
  const sp = money2(Number(String(soldPrice ?? item.estSellPrice).replace(/[$,\s]/g, '')));
  if (!Number.isFinite(sp) || sp <= 0) throw new Error('Give soldPrice (> 0).');
  const outShip = money2(Math.max(0, Number(sellShip) || 0));
  let feeAmt = fees != null && fees !== '' ? money2(Math.max(0, Number(fees) || 0)) : null;
  if (feeAmt === null) {
    try {
      feeAmt = flipMetrics({ buy_price: item.buyPrice, sell_price: sp, platform: item.platform || 'ebay', buy_shipping: item.buyShip, sell_shipping: outShip }).platformFee;
    } catch { /* custom or unknown platform falls back to 0 fee unless specified */ feeAmt = 0; }
  }
  const totalCost = money2(item.buyPrice + item.buyTax + item.buyShip + feeAmt + outShip);
  const netProfit = money2(sp - totalCost);
  item.status = 'sold';
  item.soldAt = new Date().toISOString();
  item.soldPrice = sp;
  item.fees = feeAmt;
  item.sellShip = outShip;
  item.netProfit = netProfit;
  saveMoneyOps(s);
  if (netProfit > 0) {
    addLedgerEntry({ kind: 'earned', category: 'flip', title: `Sold: ${item.title}`, amount: netProfit, note: `Sold $${sp.toFixed(2)} - cost $${totalCost.toFixed(2)} (${item.platform})` });
  }
  return item;
}

export function removeFlipItem(id) {
  const s = loadMoneyOps();
  const before = s.inventory.length;
  s.inventory = s.inventory.filter((x) => x.id !== String(id));
  if (s.inventory.length === before) return false;
  saveMoneyOps(s);
  return true;
}

export function getMoneyStatus() {
  const s = loadMoneyOps();
  const open = s.actions.filter((a) => a.status === 'open');
  return {
    ...s,
    summary: ledgerSummary(),
    openCount: open.length,
    openDollars: money2(open.reduce((sum, a) => sum + (Number(a.estDollars) || 0), 0)),
  };
}

// ---- Passive Savings Helpers -----------------------------------------------------------------

const STORE_PATTERNS = [
  ['amazon', /\bamazon(?:\.com)?\b/i],
  ['bestbuy', /\bbest\s*buy\b/i],
  ['target', /\btarget(?:\.com)?\b/i],
  ['walmart', /\bwalmart(?:\.com)?\b/i],
  ['costco', /\bcostco(?:\.com)?\b/i],
  ['homedepot', /\bhome\s*depot\b/i],
  ['lowes', /\blowe'?s\b/i],
];

const ORDER_SIGNAL_RE = /\b(order confirm\w*|thanks for your order|your order of|receipt|has shipped|itinerary|reservation confirm\w*|booking confirm\w*|pick[- ]?up date|check[- ]?in)\b/i;
const MARKETING_EXCLUDE_RE = /\b(unsubscribe from daily deals|price drop alert|back in stock|wishlist|abandoned cart|recommended for you|flash sale|up to \d+% off)\b/i;

// Extracts trackable purchases or refundable travel bookings from an email (never stores order/account numbers).
export function parsePurchaseEmail({ subject = '', from = '', text = '', date = '' } = {}, now = Date.now) {
  const sub = String(subject || '').replace(/\s+/g, ' ').trim();
  const src = String(from || '').replace(/\s+/g, ' ').trim();
  const body = String(text || '');
  const hay = `${sub}\n${src}\n${body.slice(0, 2500)}`;
  if (!ORDER_SIGNAL_RE.test(hay) || MARKETING_EXCLUDE_RE.test(hay)) return null;

  const pm = hay.match(/(?:order\s*total|estimated\s*total|total\s*(?:charged|paid)?|grand\s*total|price|subtotal)\s*[:=]?\s*\$\s?([\d,]+(?:\.\d{2})?)/i)
    || hay.match(/\$\s?([\d,]+(?:\.\d{2})?)/);
  const paidPrice = pm ? Number(pm[1].replace(/,/g, '')) : 0;
  if (!Number.isFinite(paidPrice) || paidPrice < 15 || paidPrice > 10000) return null;

  // 1. Travel confirmation: rental car (pick-up + drop-off dates & 3-letter airport)
  const carRe = /\b(?:car\s*rental|rental\s*car|hertz|avis|enterprise|budget|alamo|national|sixt|thrifty|dollar|turo)\b/i;
  if (carRe.test(hay)) {
    const airport = hay.match(/\b(?:at|airport|pick[- ]?up(?:\s+at)?)\s+([A-Z]{3})\b/)?.[1] || hay.match(/\(([A-Z]{3})\)/)?.[1];
    const dates = [...hay.matchAll(/\b(20\d\d-\d{2}-\d{2}|(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+\d{1,2},?\s+20\d\d)\b/gi)]
      .map((m) => normalizeDate(m[1]))
      .filter(Boolean);
    if (airport && dates.length >= 2) {
      return {
        kind: 'car',
        paidPrice: money2(paidPrice),
        expiresAt: dates[0],
        args: { where: airport, pickup: `${dates[0]} 10:00`, dropoff: `${dates[1]} 10:00` },
      };
    }
  }

  // 2. Travel confirmation: hotel reservation (check-in / check-out + city)
  if (/\b(hotel|resort|inn|suites|marriott|hilton|hyatt|ihg|airbnb|booking\.com|hotels\.com|expedia)\b/i.test(hay) && /\bcheck[- ]?in\b/i.test(hay)) {
    const city = hay.match(/\b(?:hotel\s+in|stay\s+in|city|destination)[:\s]+([A-Z][A-Za-z .'-]+,\s*[A-Z]{2})\b/)?.[1];
    const dates = [...hay.matchAll(/\b(20\d\d-\d{2}-\d{2}|(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+\d{1,2},?\s+20\d\d)\b/gi)]
      .map((m) => normalizeDate(m[1]))
      .filter(Boolean);
    if (city && dates.length >= 2) {
      return {
        kind: 'hotel',
        paidPrice: money2(paidPrice),
        expiresAt: dates[0],
        args: { where: city.trim(), checkin: dates[0], checkout: dates[1], adults: 2 },
      };
    }
  }

  // 3. Retail product purchase (tracked for 30-day price match / return window)
  const storeMatch = STORE_PATTERNS.find(([, re]) => re.test(`${src} ${sub} ${body.slice(0, 600)}`));
  if (!storeMatch) return null;
  const itemMatch = body.match(/\b(?:item|product|ordered|shipped)\s*[:\-]\s*([^\n\r$#]{6,90})/i)
    || sub.match(/(?:your\s+(?:amazon|best buy|target|walmart|costco)\s+order\s+(?:of|for)|ordered[:\s]+)\s*["“]?([^"”\n#]{6,90})["”]?/i);
  const rawQuery = String(itemMatch?.[1] || '')
    .replace(/\b(?:order|tracking|confirmation)\s*#?\s*[a-z0-9-]+/gi, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80);
  if (rawQuery.length < 6) return null;
  const baseMs = date && Number.isFinite(Date.parse(date)) ? Date.parse(date) : now();
  const expiresAt = new Date(baseMs + 30 * 86400000).toISOString().slice(0, 10);
  return {
    kind: 'product',
    store: storeMatch[0],
    paidPrice: money2(paidPrice),
    expiresAt,
    args: { query: rawQuery, stores: [storeMatch[0]] },
  };
}

const ANNUAL_MULT = { weekly: 52, biweekly: 26, monthly: 12, quarterly: 4, 'every 6 months': 2, yearly: 1, once: 1 };

export function draftBillNegotiationScript(record = {}, creep = {}) {
  const provider = record.provider || record.title || 'support';
  if (creep.oldAmount && creep.newAmount && creep.pct) {
    const oldStr = `$${Number(creep.oldAmount).toFixed(2)}`;
    const newStr = `$${Number(creep.newAmount).toFixed(2)}`;
    return `Hi ${provider} Retention Team — I noticed my "${record.title || 'account'}" billing increased from ${oldStr} to ${newStr} (+${creep.pct}%). I've been a loyal customer on autopay, and I'm comparing current promotional rates in my area. Can you apply a loyalty discount or return my rate to ${oldStr}, or transfer me to cancellations so I can close the plan before the next cycle?`;
  }
  const amtStr = record.amount ? ` ($${Number(record.amount).toFixed(2)})` : '';
  return `Hi ${provider} Support — my "${record.title || 'subscription'}" renewal${amtStr} is coming up${creep.due ? ` on ${creep.due}` : ''}. Before it renews, are there any retention/loyalty discounts or lower tiers available, or can you confirm direct cancellation steps?`;
}

// Detects recurring bill/subscription/policy price increases (>= $2 and >= 3%).
export function detectBillCreep(prevRecord, nextRecord) {
  if (!prevRecord || !nextRecord) return null;
  if (!['bill', 'subscription', 'policy', 'renewal'].includes(nextRecord.kind)) return null;
  const oldAmount = Number(prevRecord.amount);
  const newAmount = Number(nextRecord.amount);
  if (!Number.isFinite(oldAmount) || !Number.isFinite(newAmount) || oldAmount <= 0 || newAmount <= oldAmount) return null;
  const delta = money2(newAmount - oldAmount);
  const pct = Math.round((delta / oldAmount) * 100);
  if (delta < 2 || pct < 3) return null;
  const mult = ANNUAL_MULT[nextRecord.every] || 1;
  const annualDelta = money2(delta * mult);
  const out = { oldAmount, newAmount, delta, pct, annualDelta };
  return { ...out, script: draftBillNegotiationScript(nextRecord, out) };
}

// Flags upcoming renewals/subscriptions 4..14 days out (before emailwatch's 3-day window).
export function scanUpcomingRenewals(records = [], { now = Date.now, minDays = 4, maxDays = 14 } = {}) {
  const todayIso = new Date(now()).toISOString().slice(0, 10);
  const todayMs = Date.parse(`${todayIso}T12:00:00Z`);
  const queued = [];
  for (const r of records) {
    if (!['subscription', 'policy', 'renewal', 'bill'].includes(r?.kind) || !r?.due) continue;
    const next = nextDue(r, todayIso);
    if (!next) continue;
    const daysAway = Math.round((Date.parse(`${next}T12:00:00Z`) - todayMs) / 86400000);
    if (daysAway < minDays || daysAway > maxDays) continue;
    const amt = Number(r.amount) || 0;
    const mult = ANNUAL_MULT[r.every] || 1;
    const estDollars = money2(r.every === 'monthly' && amt > 0 ? amt : (amt * (mult === 1 ? 1 : 1)));
    const { action, created } = addMoneyAction({
      dedupeKey: `renewal:${r.id}:${next}`,
      kind: 'renewal',
      title: `Upcoming ${r.kind}: ${r.title}${amt ? ` ($${amt.toFixed(2)})` : ''} in ${daysAway}d`,
      estDollars,
      detail: `Due ${next} (${r.every || 'once'}${r.provider ? `, ${r.provider}` : ''}). Review or cancel before auto-renewal.`,
      draft: amt > 0 ? draftBillNegotiationScript(r, { due: next }) : '',
      meta: { recordId: r.id, due: next, daysAway },
    });
    if (created) queued.push(action);
  }
  return queued;
}

// Runs a zero-GPU weekly staples + nearby gas comparison digest and queues an Action Item.
export async function runWeeklyStaplesDigest(browser, config = loadMoneyOps().config, deps = {}) {
  const ws = config?.weeklyStaples || loadMoneyOps().config.weeklyStaples;
  const zip = String(ws.zip || '').trim();
  const items = (Array.isArray(ws.items) ? ws.items : []).map((x) => String(x).trim()).filter(Boolean).slice(0, 6);
  if (!/^\d{5}$/.test(zip)) throw new Error('Set a 5-digit ZIP code for Weekly Staples Digest.');
  if (!items.length) throw new Error('Add at least one staple item (e.g. chicken breast, eggs, milk).');

  const runGrocery = deps.runGrocery || ((query) => groceryDeals({ zip, query }));
  const runGas = deps.runGas || ((where) => gasPrices({ where, fuel: 'regular' }, {
    read: (u) => browser.readUrl(u, 0, 8000),
    search: (q) => webSearch(q, browser),
    render: (u) => browser.readUrl(u, 0, 8000),
  }));

  const parts = [];
  for (const q of items) {
    try {
      const txt = await runGrocery(q);
      const bestLine = String(txt || '').split('\n').find((l) => /^-\s|^1\.|\$\d/.test(l.trim())) || String(txt || '').split('\n')[0];
      if (bestLine) parts.push(`- ${q}: ${bestLine.replace(/^[-*\d.]+\s*/, '').slice(0, 140)}`);
    } catch { /* skip single grocery query failure */ }
  }
  let gasLine = '';
  try {
    const gTxt = await runGas(zip);
    gasLine = String(gTxt || '').split('\n').find((l) => /Cheapest:|1\./.test(l)) || '';
  } catch { /* gas optional when GasBuddy unavailable */ }

  const summary = [...parts, ...(gasLine ? [`- Gas near ${zip}: ${gasLine.replace(/^1\.\s*/, '').slice(0, 140)}`] : [])].join('\n');
  const todayIso = new Date((deps.now || Date.now)()).toISOString().slice(0, 10);
  updateMoneyConfig({ weeklyStaples: { lastRun: todayIso } });
  const { action } = addMoneyAction({
    dedupeKey: `staples:${zip}:${todayIso}`,
    kind: 'grocery_digest',
    title: `Weekly staples & gas split near ${zip} (${parts.length} items)`,
    estDollars: parts.length * 4,
    detail: summary || `Checked ${items.join(', ')} near ${zip}.`,
    draft: summary,
    meta: { zip, itemCount: parts.length },
  });
  return { action, summary };
}

// ---- Active Income Helpers -------------------------------------------------------------------

// Ranks flip alerts by Net Profit × Sell-Through Velocity factor so fast movers surface first.
export function scoreFlipOpportunity({ netProfit = 0, roiPct = 0, salesPerWeek = null } = {}) {
  const profit = Math.max(0, Number(netProfit) || 0);
  const spw = salesPerWeek == null ? null : Number(salesPerWeek);
  const velFactor = spw === null ? 0.85 : spw >= 5 ? 1.5 : spw >= 2 ? 1.2 : spw >= 1 ? 1.0 : 0.65;
  const roiBoost = Number(roiPct) >= 50 ? 1.1 : 1.0;
  return Math.round(profit * velFactor * roiBoost * 10) / 10;
}

export function draftBuyerMessage(item = {}, { offerPrice = null } = {}) {
  const title = String(item.title || 'item').replace(/\s+/g, ' ').trim().slice(0, 70);
  const target = Number(offerPrice) > 0 ? Math.round(Number(offerPrice)) : (Number(item.price) > 0 ? Math.round(Number(item.price) * 0.9) : null);
  const isLocal = /craigslist|facebook/i.test(String(item.store || item.source || ''));
  if (isLocal) {
    return target
      ? `Hi! Is the ${title} still available? If it works cleanly as described, I can pick it up today/tonight with cash for $${target}.`
      : `Hi! Is the ${title} still available? Could you share a quick photo of it powered on / working, and what times work for pickup?`;
  }
  return target
    ? `Hi! Would you accept $${target} for the ${title}? Ready to pay immediately if everything pictured is included and working.`
    : `Hi! Quick question on the ${title}: are all original accessories included and has it been tested recently? Ready to buy once confirmed.`;
}

export function draftResaleListing(item = {}, comps = null) {
  const title = String(item.title || 'Item').replace(/\s+/g, ' ').trim().slice(0, 80);
  const platform = String(item.platform || 'ebay').toUpperCase();
  const estPrice = comps?.p25 || comps?.median || item.estSellPrice || 0;
  const medPrice = comps?.median || item.estSellPrice || estPrice;
  const priceLine = estPrice > 0 ? `List price: $${Number(medPrice).toFixed(2)} (quick-sale floor: $${Number(estPrice).toFixed(2)} OBO)` : 'List price: check recent sold median';
  return [
    `TITLE (${title.length}/80 chars): ${title} - Tested & Clean`,
    `PLATFORM: ${platform}`,
    priceLine,
    '',
    'DESCRIPTION:',
    `- ${title} in clean, fully tested working condition.`,
    '- Carefully inspected prior to listing; ready to ship fast within 1 business day (or local pickup).',
    '- Packed securely in bubble wrap + rigid box with tracking included.',
    '',
    'CHECKLIST:',
    '- Photograph serial/label + powering on cleanly in bright light',
    '- Weigh boxed package before finalizing shipping tier',
  ].join('\n');
}

// Checks listed inventory > staleDays old and queues price-cut nudges.
export function checkStaleInventory({ staleDays = 14, now = Date.now } = {}) {
  const s = loadMoneyOps();
  const cur = now();
  const queued = [];
  for (const it of s.inventory) {
    if (it.status !== 'listed' || !it.listedAt) continue;
    const listedMs = Date.parse(it.listedAt);
    if (!Number.isFinite(listedMs)) continue;
    const days = Math.floor((cur - listedMs) / 86400000);
    if (days < staleDays) continue;
    const suggested = money2((it.estSellPrice || it.buyPrice || 0) * 0.9);
    const { action, created } = addMoneyAction({
      dedupeKey: `stale:${it.id}:${Math.floor(days / 7)}`,
      kind: 'stale_inventory',
      title: `Cut price on stale flip (${days}d): ${it.title}`,
      estDollars: Math.max(0, money2(suggested - it.buyPrice)),
      detail: `Listed ${days} days ago on ${it.platform} at $${(it.estSellPrice || 0).toFixed(2)}. Drop 10% to $${suggested.toFixed(2)} or cross-post locally.`,
      draft: `Suggested relist title: ${it.title.slice(0, 68)} - PRICE DROP\nNew price: $${suggested.toFixed(2)} (cost basis $${it.buyPrice.toFixed(2)}).`,
      meta: { inventoryId: it.id, days },
    });
    if (created) queued.push(action);
  }
  return queued;
}

const JOB_LINE_RE = /^-\s+(.+?)\s+\|\s+([^|]+?)\s+\|\s+([^|]*?)\s+\|\s+(https?:\/\/\S+)(.*)$/;

// Zero-GPU daily early-bird job/contract scout: filters fresh matches above minPay and queues apply drafts.
export async function runEarlyBirdJobScout(config = loadMoneyOps().config, deps = {}) {
  const cfg = config?.dailyJobScout || loadMoneyOps().config.dailyJobScout;
  const query = String(cfg.query || '').trim();
  if (!query) throw new Error('Set a job search role/keywords for Early-Bird Job Scout.');
  const runSearch = deps.searchJobs || ((a) => searchJobs(a));
  const tracker = deps.tracker || await readTracker().catch(() => { /* missing tracker defaults empty */ return []; });
  const trackedKeys = new Set(tracker.map((r) => r.key).filter(Boolean));
  const trackedUrls = new Set(tracker.flatMap((r) => [r.url, r.apply]).filter(Boolean));
  const seenUrls = new Set(cfg.seenUrls || []);

  const raw = await runSearch({
    query,
    location: cfg.location || '',
    days: 2,
    limit: 25,
    request: cfg.remoteOnly ? `${query} remote` : query,
  });

  const hits = [];
  for (const line of String(raw || '').split('\n')) {
    const m = JOB_LINE_RE.exec(line.trim());
    if (!m) continue;
    const [, title, company, metaPart, url] = m;
    if (seenUrls.has(url) || trackedUrls.has(url) || trackedKeys.has(jobKey(company, title))) continue;
    if (cfg.remoteOnly && !/remote/i.test(`${metaPart} ${title}`)) continue;
    const payNums = [...metaPart.matchAll(/\$\s?(\d{1,3}(?:,\d{3})*|\d+(?:\.\d+)?)\s*(k)?/gi)]
      .map((x) => Number(x[1].replace(/,/g, '')) * (x[2] ? 1000 : 1));
    const maxPay = payNums.length ? Math.max(...payNums) : 0;
    const annualEst = maxPay > 0 && maxPay < 500 ? maxPay * 2080 : maxPay;
    if (cfg.minPay > 0 && annualEst > 0 && annualEst < cfg.minPay) continue;
    hits.push({ title: title.trim(), company: company.trim(), meta: metaPart.trim(), url: url.trim(), annualEst });
  }

  const queued = [];
  const nextSeen = [...seenUrls];
  for (const j of hits.slice(0, 5)) {
    nextSeen.push(j.url);
    const { action, created } = addMoneyAction({
      dedupeKey: `job:${j.url}`,
      kind: 'job_lead',
      title: `Fresh job match: ${j.title} @ ${j.company}`,
      estDollars: j.annualEst >= 1000 ? Math.round(j.annualEst / 12) : 500,
      detail: `${j.meta || 'Fresh posting'} — apply within 24h while applicant volume is low.`,
      url: j.url,
      draft: `Target: ${j.title} at ${j.company}\nURL: ${j.url}\nPitch: Highlight relevant experience matching "${query}" + quantify outcomes; ask an agent with your resume to tailor/fill_form.`,
      meta: { company: j.company, title: j.title, annualEst: j.annualEst },
    });
    if (created) queued.push(action);
  }
  const todayIso = new Date((deps.now || Date.now)()).toISOString().slice(0, 10);
  updateMoneyConfig({ dailyJobScout: { lastRun: todayIso, seenUrls: [...new Set(nextSeen)].slice(-300) } });
  return { found: hits.length, added: queued.length, items: queued };
}
