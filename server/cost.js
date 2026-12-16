// What cloud tasks cost (2026-11-20, the owner asked which Gemini model is cheapest; now every answer can say what it
// cost). Prices are the owner's, per model, in US dollars per million tokens (settings.cloud.prices: { "<model>":
// { in, out } }), typed in Settings or read off the provider's pricing page (lookupPrices). Tokens come from each model
// step in the task's trace (the provider's own counts, or an estimate marked est). ChatGPT models are part of the
// owner's ChatGPT plan: no per-token cost. A monthly cap (settings.cloud.monthlyCapUsd) stops cloud calls once this
// month's priced spending reaches it (cloud.js cloudBlock).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { listTraces, readTrace, TRACE_DIR } from './trace.js';
import { readJsonForUpdate, updateJsonFile, writeFileAtomic } from './savefile.js';

const DATA = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'data');
const SETTINGS_FILE = () => process.env.AGENT_STUDIO_SETTINGS_FILE || path.join(DATA, 'settings.json');
const readJson = (f, d) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return d; } };
export const cloudPrices = () => readJson(SETTINGS_FILE(), {}).cloud?.prices || {};
export const monthlyCap = () => Number(readJson(SETTINGS_FILE(), {}).cloud?.monthlyCapUsd) || 0;

// Saves a model's price (the owner's Settings screen): dollars per million input and output tokens; null removes it.
export function setPrice(model, price) {
  if (!/^cloud:[a-z0-9][a-z0-9_-]{0,40}\/.+$/i.test(String(model))) throw new Error('Prices are for cloud models.');
  const f = SETTINGS_FILE();
  const s = readJsonForUpdate(f); // an unreadable settings.json is refused, not replaced (savefile.js)
  s.cloud = { ...(s.cloud || {}) };
  s.cloud.prices = { ...(s.cloud.prices || {}) };
  if (price == null) delete s.cloud.prices[model];
  else {
    const n = (v) => { const x = Number(v); if (!Number.isFinite(x) || x < 0 || x > 1000) throw new Error('Prices are dollars per million tokens, between 0 and 1000.'); return x; };
    s.cloud.prices[model] = { in: n(price.in), out: n(price.out) };
  }
  writeFileAtomic(f, JSON.stringify(s, null, 2));
  return s.cloud.prices[model] || null;
}
export function setMonthlyCap(usd) {
  const x = Number(usd) || 0;
  if (x < 0 || x > 100000) throw new Error('The cap is a dollar amount per month (0 for none).');
  updateJsonFile(SETTINGS_FILE(), (s) => { s.cloud = { ...(s.cloud || {}), monthlyCapUsd: x }; });
  return x;
}

// A task's cost from its trace: { usd (null when the model has no price), inTokens, outTokens, estimated, plan }.
export function taskCost(tr, prices = cloudPrices()) {
  const model = String(tr?.model || '');
  let inTokens = 0, outTokens = 0, estimated = false;
  for (const s of tr?.events || []) if (s.tokens) { inTokens += s.tokens.in || 0; outTokens += s.tokens.out || 0; estimated ||= !!s.tokens.est; }
  // Best available: each step says which model ran it; the cost is the sum of the steps' own prices.
  if (/^auto:/.test(model)) {
    let usd = 0, unpriced = false, plan = true;
    for (const s of tr?.events || []) {
      if (!s.tokens) continue;
      const m = s.tokens.model || '';
      if (!/^cloud:/.test(m) || /^cloud:chatgpt\//.test(m)) continue;
      plan = false;
      const p = prices[m];
      if (p) usd += (s.tokens.in * p.in + s.tokens.out * p.out) / 1e6; else unpriced = true;
    }
    if (plan) return { usd: 0, inTokens, outTokens, estimated, plan: true };
    return { usd: unpriced ? null : Math.round(usd * 10000) / 10000, inTokens, outTokens, estimated };
  }
  if (!/^cloud:/.test(model)) return { usd: 0, inTokens, outTokens, estimated, local: true };
  if (/^cloud:chatgpt\//.test(model)) return { usd: 0, inTokens, outTokens, estimated, plan: true };
  const p = prices[model];
  const usd = p ? Math.round(((inTokens * p.in + outTokens * p.out) / 1e6) * 10000) / 10000 : null;
  return { usd, inTokens, outTokens, estimated };
}

// This month's priced cloud spending (traces since the 1st), cached for a minute.
let monthCache = { at: 0, key: '', usd: 0 };
export function monthSpend({ dir = TRACE_DIR, now = new Date(), prices = cloudPrices() } = {}) {
  const key = `${dir}|${now.getFullYear()}-${now.getMonth()}|${JSON.stringify(prices)}`;
  if (monthCache.key === key && Date.now() - monthCache.at < 60000) return monthCache.usd;
  const first = new Date(now.getFullYear(), now.getMonth(), 1).getTime();
  let usd = 0;
  for (const r of listTraces({ dir, limit: 5000 })) {
    if (!/^cloud:/.test(String(r.model)) || Date.parse(r.startedAt) < first) continue;
    const c = taskCost(readTrace(r.id, { dir }), prices);
    if (c.usd) usd += c.usd;
  }
  usd = Math.round(usd * 100) / 100;
  monthCache = { at: Date.now(), key, usd };
  return usd;
}

// "$0.68", "under 1¢", "not priced".
export function costText(c) {
  if (!c) return '';
  if (c.local) return 'free (this PC)';
  if (c.plan) return 'included in your ChatGPT plan';
  if (c.usd == null) return 'no price set for this model (Settings → Cloud models)';
  const s = c.usd < 0.01 ? 'under 1¢' : `$${c.usd.toFixed(2)}`;
  return `${c.estimated ? 'about ' : ''}${s}`;
}

// Prices from a pricing page's text for one model: its heading's section (search.js namedHeadingSection), then the
// first dollar amount on its input line and on its output line. { in, out } or null.
export async function pricesFromPage(text, modelName) {
  const { namedHeadingSection } = await import('./search.js');
  const sec = namedHeadingSection(text, modelName);
  // No heading found: the text is already the model's section (fetch_url's best passage for the model's name).
  const part = sec ? String(text).slice(sec.from, sec.to) : String(text).slice(0, 4000);
  const amount = (re) => { const m = part.match(re); return m ? Number(m[1]) : null; };
  const inp = amount(/input[^\n$]{0,160}\$\s?([\d.]+)/i);
  const out = amount(/output[^\n$]{0,160}\$\s?([\d.]+)/i);
  return inp != null && out != null ? { in: inp, out } : null;
}
// A model id as a page heading names it: "gemini-4-hydrogen" -> "Gemini 4 Hydrogen".
export const modelHeading = (id) => String(id).replace(/^cloud:[^/]+\//, '').split(/[-_]/).map((w) => (/^\d/.test(w) ? w : w[0]?.toUpperCase() + w.slice(1))).join(' ');

export const DEFAULT_CLOUD_REF = { name: 'cloud ref ($3/$15)', in: 3.0, out: 15.0 };

function validPriceEntry(v) {
  return v && Number.isFinite(Number(v.in)) && Number.isFinite(Number(v.out)) && Number(v.in) >= 0 && Number(v.out) >= 0 && (Number(v.in) > 0 || Number(v.out) > 0);
}

// Estimates session cloud cost vs $0 local execution (cached reads billed at 10% of base input price).
export function estimateCloudSavings(tracker = {}, { prices = null, model = '' } = {}) {
  let priceMap = prices;
  if (!priceMap || typeof priceMap !== 'object') {
    try { priceMap = cloudPrices() || {}; } catch { /* fallback if settings unreadable */ priceMap = {}; }
  }
  const activeModel = String(model || tracker?.model || '');
  const isLocal = !/^cloud:/i.test(activeModel);

  let rate = null;
  let refLabel = '';
  const entries = Object.entries(priceMap).filter(([, v]) => validPriceEntry(v));

  if (!isLocal && entries.length) {
    const bare = activeModel.replace(/^cloud:[^/]+\//i, '');
    const exact = priceMap[activeModel] || priceMap[bare];
    if (validPriceEntry(exact)) {
      rate = { in: Number(exact.in), out: Number(exact.out) };
      refLabel = bare;
    }
  }
  if (!rate && entries.length) {
    const preferred = entries.find(([k]) => /claude|sonnet|gpt|openai/i.test(k)) || entries[0];
    rate = { in: Number(preferred[1].in), out: Number(preferred[1].out) };
    refLabel = preferred[0];
  }
  if (!rate) {
    rate = { in: DEFAULT_CLOUD_REF.in, out: DEFAULT_CLOUD_REF.out };
    refLabel = DEFAULT_CLOUD_REF.name;
  }

  const promptTokens = Number(tracker?.promptTokens) || 0;
  const cachedTokens = Number(tracker?.cachedTokens) || 0;
  const outputTokens = Number(tracker?.outputTokens) || 0;
  const estUsd = ((promptTokens * rate.in) + (cachedTokens * rate.in * 0.1) + (outputTokens * rate.out)) / 1e6;

  return {
    isLocal,
    actualUsd: isLocal ? 0 : estUsd,
    cloudEstimateUsd: estUsd,
    savedUsd: isLocal ? estUsd : 0,
    refLabel,
  };
}
