// Free / Plan / Paid tags in the model pickers (owner, 2026-11-22: "make sure that tag is backed up by evidence"). Each tag
// comes with the evidence for it (what was read where, and when) and a model with no evidence gets no tag rather than a
// guess. Evidence: where the model runs (this PC, the ChatGPT plan), the providers' own published prices, read in the
// background once a day (OpenRouter's model list, Google's and Cloudflare's pricing pages), and what a provider said
// when a call was refused for billing, which overrides the rest.
import fs from 'node:fs';
import { writeFileAtomic } from './savefile.js';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const FILE = () => process.env.AGENT_STUDIO_BILLING_FILE || path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'data', 'billing.json');
export const SOURCES = {
  openrouter: 'https://openrouter.ai/api/v1/models',
  google: 'https://ai.google.dev/gemini-api/docs/pricing',
  cloudflare: 'https://developers.cloudflare.com/workers-ai/platform/pricing/',
};

export function loadEvidence() { try { return JSON.parse(fs.readFileSync(FILE(), 'utf8')); } catch { return {}; } }
function saveEvidence(e) { fs.mkdirSync(path.dirname(FILE()), { recursive: true }); writeFileAtomic(FILE(), JSON.stringify(e, null, 1)); }

// The page's text: tags dropped, scripts and styles left out.
export const pageText = (html) => String(html || '').replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/gi, ' ').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/\s+/g, ' ');

// OpenRouter's public model list: free when both prices are 0.
export function openrouterTag(list, id) {
  const m = (list || []).find((x) => x.id === id);
  if (!m?.pricing) return null;
  const free = Number(m.pricing.prompt) === 0 && Number(m.pricing.completion) === 0;
  return { tag: free ? 'free' : 'paid', why: free ? `OpenRouter lists ${id} at $0 per token` : `OpenRouter lists ${id} at $${(Number(m.pricing.prompt) * 1e6).toFixed(2)} in / $${(Number(m.pricing.completion) * 1e6).toFixed(2)} out per million tokens`, source: SOURCES.openrouter };
}

// Google's pricing page: the model's own section says "Free of charge" (free tier) or "Not available" for the free tier.
export function googleTag(text, id) {
  const at = text.indexOf(id);
  if (at < 0) return null; // aliases like gemini-flash-latest aren't on the page: no evidence, no tag
  const row = text.indexOf('Input price', at);
  if (row < 0 || row - at > 3000) return null;
  const cell = text.slice(row, row + 160);
  const free = /Free of charge/i.test(cell) && !/^Input price\W{0,5}Not available/i.test(cell.replace(/[|;:]/g, ' ').replace(/\s+/g, ' '));
  return { tag: free ? 'free' : 'paid', why: free ? `Google's pricing page lists a free tier for ${id} (free while your key has no billing; Google may use free-tier prompts)` : `Google's pricing page has no free tier for ${id}`, source: SOURCES.google };
}

// Cloudflare's pricing page: every model runs within the free daily neurons except the ones it names as needing a paid plan.
export function cloudflarePaidList(text) {
  const at = text.search(/require a paid billing method/i);
  if (at < 0) return null;
  const after = text.slice(at).replace(/^[^.]*\.\s*/, '').slice(0, 3000); // past "...billing method." to the list itself
  const end = after.search(/\.\s+[A-Z]/);
  return new Set((end > 0 ? after.slice(0, end) : after).match(/@cf\/[\w.\-/]+[\w]/g) || []);
}
export function cloudflareTag(paid, id) {
  if (!paid) return null;
  return paid.has(id)
    ? { tag: 'paid', why: `Cloudflare's pricing page says ${id} requires a paid billing method`, source: SOURCES.cloudflare }
    : { tag: 'free', why: `Cloudflare's pricing page: within the free 10,000 neurons a day (on the free plan, calls stop when they run out; nothing is charged)`, source: SOURCES.cloudflare };
}

// The tag for one model and its evidence, or { tag: '' } when there is none.
export function billingFor(name, { evidence = loadEvidence(), providerHost = '' } = {}) {
  const n = String(name || '');
  if (/^auto:/.test(n)) return { tag: '', why: 'Best available switches between models' };
  if (!/^cloud:/.test(n)) return { tag: 'free', why: 'Runs on this PC: no provider, no charge' };
  if (evidence[n]?.observed) return evidence[n]; // what the provider itself said wins
  if (/^cloud:chatgpt\//.test(n)) return { tag: 'plan', why: 'Signed in with ChatGPT: counts against your ChatGPT plan\'s limits, no per-token charge' };
  if (evidence[n]) return evidence[n];
  if (/(^|\.)(anthropic|openai)\.com$/i.test(providerHost)) return { tag: 'paid', why: `${providerHost} API keys are billed per token (no free API tier)` };
  return { tag: '', why: 'No evidence about its price yet' };
}

// A call refused for billing: the provider's own words become the evidence.
export function recordObserved(name, text, { now = new Date() } = {}) {
  // Only words that say a payment is needed: a free tier's quota message ("check your plan and billing details") isn't one.
  if (!/payment required|paid (plan|billing|tier)|billing method|billing account|requires? (billing|payment)|insufficient (credits|balance|funds)|add credits|\b402\b/i.test(String(text || ''))) return false;
  const e = loadEvidence();
  e[name] = { tag: 'paid', why: `The provider refused it for billing: "${String(text).slice(0, 160)}"`, observed: true, at: now.toISOString() };
  saveEvidence(e);
  return true;
}

// The background check: each source read once for every model it covers. Models a source doesn't mention keep no tag.
export async function checkBilling(models, { fetchImpl = fetch, now = new Date() } = {}) {
  const e = loadEvidence();
  const by = (p) => models.filter((m) => m.startsWith(`cloud:${p}/`));
  const get = async (url, json) => { const r = await fetchImpl(url, { signal: AbortSignal.timeout(30000) }); if (!r.ok) throw new Error(`${url}: ${r.status}`); return json ? r.json() : pageText(await r.text()); };
  const set = (name, t) => { if (t && !e[name]?.observed) e[name] = { ...t, at: now.toISOString() }; };
  const errors = [];
  const run = async (provider, fn) => { const list = by(provider); if (list.length) await fn(list).catch((err) => errors.push(err.message)); };
  await run('openrouter', async (list) => { const data = (await get(SOURCES.openrouter, true)).data; for (const n of list) set(n, openrouterTag(data, n.replace(/^cloud:openrouter\//, ''))); });
  await run('google', async (list) => { const text = await get(SOURCES.google); for (const n of list) set(n, googleTag(text, n.replace(/^cloud:google\//, ''))); });
  await run('cloudflare', async (list) => { const paid = cloudflarePaidList(await get(SOURCES.cloudflare)); for (const n of list) set(n, cloudflareTag(paid, n.replace(/^cloud:cloudflare\//, ''))); });
  saveEvidence(e);
  return { checked: Object.keys(e).length, errors };
}
