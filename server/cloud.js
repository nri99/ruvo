// Cloud models (2026-11-17, the owner: "add support for cloud models ... the default should not be cloud models and I
// must give cloud explicit permission to use my data"). Local stays the default. A cloud model is named
// "cloud:<provider>/<model>" and is only listed and only called when all three hold, checked at every call:
//   1. cloud is turned on (settings.cloud.enabled === true; off unless the owner turns it on),
//   2. the owner granted that provider permission to receive their data (data/cloud-consent.json, written only by the
//      owner's own Settings screen: agents' file tools refuse that file, see tools.js),
//   3. the provider's API key is in the environment variable the owner named (never stored in Ruvo's files).
// Providers speak the OpenAI-compatible chat API (OpenAI, OpenRouter, Groq, DeepSeek, Together and others).
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { status as chatgptSavedStatus } from './chatgpt.js';
import { storedKey } from './keystore.js';
import { monthlyCap, monthSpend } from './cost.js';
import { billingFor, loadEvidence, recordObserved } from './billing.js';
import { readJsonForUpdate, updateJsonFile, writeFileAtomic } from './savefile.js';

const DATA = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'data');
const SETTINGS_FILE = () => process.env.AGENT_STUDIO_SETTINGS_FILE || path.join(DATA, 'settings.json');
export const CONSENT_FILE = () => process.env.AGENT_STUDIO_CLOUD_CONSENT_FILE || path.join(DATA, 'cloud-consent.json');
const readJson = (f, fallback) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return fallback; } };

// Read fresh each time, so turning cloud off or revoking a provider applies to the very next call.
export function cloudConfig() {
  const c = readJson(SETTINGS_FILE(), {}).cloud || {};
  return { enabled: c.enabled === true, providers: c.providers && typeof c.providers === 'object' ? c.providers : {} };
}
export function consents() { return readJson(CONSENT_FILE(), {}); }
export function hasConsent(provider) { const c = consents()[provider]; return !!(c && c.granted === true); }

// Only the owner's Settings screen calls this (index.js). Revoking keeps a record of when.
export function setConsent(provider, granted, now = new Date()) {
  if (!/^[a-z0-9][a-z0-9_-]{0,40}$/i.test(String(provider))) throw new Error('Unknown provider name.');
  const all = consents();
  all[provider] = granted ? { granted: true, at: now.toISOString() } : { granted: false, revokedAt: now.toISOString() };
  fs.mkdirSync(path.dirname(CONSENT_FILE()), { recursive: true });
  fs.writeFileSync(CONSENT_FILE(), JSON.stringify(all, null, 2));
  return all[provider];
}

// Settings changes go through updateJsonFile (savefile.js): an unreadable settings.json is refused, not replaced.
export function setCloudEnabled(enabled) {
  const s = updateJsonFile(SETTINGS_FILE(), (d) => { d.cloud = { ...(d.cloud || {}), enabled: enabled === true }; });
  return s.cloud.enabled;
}

// Add, change or remove a provider (the owner's Settings screen). The key itself is never stored: only the name of
// the environment variable that holds it. Provider addresses must be https.
export function setProvider(id, { name, baseUrl, keyEnv, models, remove = false, zdrOnly } = {}) {
  if (!/^[a-z0-9][a-z0-9_-]{0,40}$/i.test(String(id))) throw new Error('Provider id: letters, digits, - or _.');
  if (String(id).toLowerCase() === 'chatgpt') throw new Error('"chatgpt" is the built-in ChatGPT sign-in: use Continue with ChatGPT instead.');
  const f = SETTINGS_FILE();
  const s = readJsonForUpdate(f);
  const cloud = { enabled: false, providers: {}, ...(s.cloud || {}) };
  cloud.providers = { ...(cloud.providers || {}) };
  if (remove) delete cloud.providers[id];
  else {
    let url;
    try { url = new URL(String(baseUrl)); } catch { throw new Error('Base URL must be a full https address, e.g. https://openrouter.ai/api/v1'); }
    if (url.protocol !== 'https:') throw new Error('Base URL must use https.');
    // A pasted endpoint instead of the API's base (2026-11-20: https://openrouter.ai/api/v1/responses made every request
    // go to .../responses/chat/completions, 404): the endpoint part is dropped, for any provider.
    url.pathname = url.pathname.replace(/\/+(chat\/completions|completions|responses|messages|models|embeddings)\/?$/i, '') || '/';
    // The key itself is pasted in Settings (keystore.js, encrypted); a key variable's name is optional.
    if (keyEnv && !/^[A-Z_][A-Z0-9_]{0,60}$/.test(String(keyEnv))) throw new Error('Key variable: the NAME of an environment variable, e.g. OPENROUTER_API_KEY. To use the key itself, paste it in the key box instead.');
    const list = (Array.isArray(models) ? models : String(models || '').split(/[\n,]+/)).map((m) => String(m).trim()).filter((m) => m && m.length < 120);
    cloud.providers[id] = { name: String(name || id).slice(0, 60), baseUrl: url.href.replace(/\/+$/, ''), keyEnv: String(keyEnv || ''), models: [...new Set(list)].slice(0, 40), ...(zdrOnly === true || (zdrOnly === undefined && cloud.providers[id]?.zdrOnly) ? { zdrOnly: true } : {}) };
  }
  s.cloud = cloud;
  writeFileAtomic(f, JSON.stringify(s, null, 2));
  return cloud.providers[id] || null;
}

export function parseCloudModel(name) {
  const m = /^cloud:([a-z0-9][a-z0-9_-]{0,40})\/(.+)$/i.exec(String(name || ''));
  return m ? { provider: m[1], model: m[2] } : null;
}
export const isCloudModel = (name) => !!parseCloudModel(name);

// An API key from the process environment, or the Windows user environment when the server started before it was set.
// Only a found key is cached (2026-11-20): a key set with `setx` after the first look is picked up without a restart.
const keyCache = new Map();
export function apiKey(envName, env = process.env) {
  if (!/^[A-Z_][A-Z0-9_]{0,60}$/.test(String(envName || ''))) return '';
  if (env[envName]) return env[envName];
  if (env !== process.env || process.platform !== 'win32') return '';
  if (!keyCache.has(envName)) {
    let v = '';
    try { v = execFileSync('reg', ['query', 'HKCU\\Environment', '/v', envName], { encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'], timeout: 3000 }).match(new RegExp(`${envName}\\s+REG_(?:EXPAND_)?SZ\\s+(\\S+)`))?.[1] || ''; } catch { /* not set */ }
    if (!v) return '';
    keyCache.set(envName, v);
  }
  return keyCache.get(envName);
}

// The environment for code agents run (commands, Python, background jobs, saved tools): the cloud providers' key
// variables and anything named like a key, token or password are left out (2026-11-20), so `echo $env:GEMINI_API_KEY`
// finds nothing. The keys reach only chatCloud. Reading them another way (the registry) asks first: injectionguard.js.
export const KEYLIKE = /API_?KEY|_TOKEN$|^TOKEN$|SECRET|PASSWORD|PASSWD|^OPENAI_|^ANTHROPIC_|^GEMINI_|^GOOGLE_API|^HF_TOKEN|^GITHUB_PAT/i;
export function providerKeyNames() {
  return Object.values(cloudConfig().providers).map((p) => String(p?.keyEnv || '')).filter(Boolean);
}
export function agentEnv(env = process.env) {
  const drop = new Set(providerKeyNames().map((n) => n.toUpperCase()));
  return Object.fromEntries(Object.entries(env).filter(([k]) => !drop.has(k.toUpperCase()) && !KEYLIKE.test(k)));
}

// A provider's key: the one pasted in Settings (keystore.js, encrypted), else its environment variable.
// Loaded directly (a background load once left ChatGPT looking signed out after restarts): the cap holds from the start.
const capCheck = () => { const cap = monthlyCap(); if (!cap) return ''; const spent = monthSpend(); return spent >= cap ? `This month's cloud spending ($${spent.toFixed(2)}) reached your cap ($${cap.toFixed(2)}). Raise or remove it in Settings → Cloud models; nothing was sent.` : ''; };
export function providerKey(id, env = process.env) {
  const prov = cloudConfig().providers[id];
  return storedKey(id) || apiKey(prov?.keyEnv, env);
}
const noKey = (prov, id) => `No API key for "${prov.name || id}": paste it in Settings → Cloud models${prov.keyEnv ? ` (or set the environment variable ${prov.keyEnv})` : ''}.`;

// One-click providers (2026-11-20, the owner: "add support for adding Google AI studio models super easily ... with the
// same level of protection"). A preset only fills in the address and the key variable's NAME; the owner still sets the
// key in Windows themselves, grants permission, and the same checks run at every call (cloudBlock). Models are read
// from the provider (refreshProviderModels) only after permission is granted.
export const PRESETS = {
  google: {
    name: 'Google AI Studio',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
    keyEnv: 'GEMINI_API_KEY',
    keyUrl: 'https://aistudio.google.com/apikey',
    termsUrl: 'https://ai.google.dev/gemini-api/terms',
    pricingUrl: 'https://ai.google.dev/gemini-api/docs/pricing', // Settings → Find prices (cost.js)
    // Chat models only: Gemini and Gemma, not embeddings, image, video, speech or live-audio models.
    keep: /^(gemini|gemma)/i,
    drop: /embed|imagen|veo|tts|aqa|image|audio|live|vision-only|learnlm|robotics/i,
    privacyNote: 'Google\'s terms: on the free (unpaid) tier, Google may use what you send to improve its products, and people may review it. On a paid (billed) API key it does not. Use a billed key for anything private.',
  },
};

// Adds a preset provider (or refreshes its address and key name, keeping its models).
// OpenRouter with zero data retention (2026-11-20, the owner: "add only the ones you can prove you can use with ZDR"):
// every request carries provider.zdr = true and data_collection = deny, so OpenRouter itself routes only to endpoints on
// its zero-retention list, and Refresh models keeps only free models whose endpoint is on that list without a safety-
// retention exception (https://openrouter.ai/api/v1/endpoints/zdr) and that can use tools.
PRESETS.openrouter = {
  name: 'OpenRouter (zero data retention only)',
  baseUrl: 'https://openrouter.ai/api/v1',
  keyEnv: 'OPENROUTER_API_KEY',
  keyUrl: 'https://openrouter.ai/settings/keys',
  termsUrl: 'https://openrouter.ai/docs/guides/features/zdr',
  zdrOnly: true,
  privacyNote: 'Zero data retention is enforced on every request: OpenRouter routes only to endpoints on its official zero-retention list (no storage of prompts or answers after processing). Only free models on that list without a safety-retention exception are offered. OpenRouter may still screen requests for child-abuse material, as its ZDR page says.',
};
// More one-click providers (2026-11-20, the owner: "add other model providers ... easy like the Google AI Studio one").
// All speak the OpenAI-compatible API; the key is pasted in Settings (keystore.js) and the same checks run at every call.
const termsNote = (who) => `Read ${who}'s data terms before allowing it (link below): whether it keeps or trains on your prompts depends on its terms and your plan.`;
Object.assign(PRESETS, {
  groq: { name: 'Groq', baseUrl: 'https://api.groq.com/openai/v1', keyEnv: 'GROQ_API_KEY', keyUrl: 'https://console.groq.com/keys', termsUrl: 'https://console.groq.com/docs/your-data', privacyNote: 'Groq keeps no prompts by default; turning on Zero Data Retention in Groq\'s Data Controls also stops its reliability and abuse logs.' },
  cerebras: { name: 'Cerebras', baseUrl: 'https://api.cerebras.ai/v1', keyEnv: 'CEREBRAS_API_KEY', keyUrl: 'https://cloud.cerebras.ai', termsUrl: 'https://www.cerebras.ai/privacy-policy', privacyNote: 'Cerebras\'s privacy policy says it does not retain the inputs and outputs of its inference service.' },
  mistral: { name: 'Mistral', baseUrl: 'https://api.mistral.ai/v1', keyEnv: 'MISTRAL_API_KEY', keyUrl: 'https://console.mistral.ai/api-keys', termsUrl: 'https://mistral.ai/terms', privacyNote: termsNote('Mistral') },
  together: { name: 'Together AI', baseUrl: 'https://api.together.xyz/v1', keyEnv: 'TOGETHER_API_KEY', keyUrl: 'https://api.together.ai/settings/api-keys', termsUrl: 'https://www.together.ai/privacy', privacyNote: termsNote('Together AI') },
  fireworks: { name: 'Fireworks', baseUrl: 'https://api.fireworks.ai/inference/v1', keyEnv: 'FIREWORKS_API_KEY', keyUrl: 'https://fireworks.ai/account/api-keys', termsUrl: 'https://fireworks.ai/privacy-policy', privacyNote: termsNote('Fireworks') },
  // Cloudflare's address carries the owner's account ID (addPreset asks for it). Zero data retention by default for every model.
  cloudflare: { name: 'Cloudflare Workers AI (zero data retention)', baseUrl: 'https://api.cloudflare.com/client/v4/accounts/{account_id}/ai/v1', needs: 'accountId', keyEnv: 'CLOUDFLARE_API_TOKEN', keyUrl: 'https://dash.cloudflare.com/profile/api-tokens', termsUrl: 'https://developers.cloudflare.com/workers-ai/platform/data-usage/', privacyNote: 'Cloudflare says standard Workers AI inference keeps no prompts or answers (zero data retention) and doesn\'t train on them. Free: 10,000 neurons a day (about 300K tokens in on gpt-oss-120b); bigger models like Kimi K2.6 need a paid Workers plan. The key is an API token with the Workers AI permission; your account ID is on the Workers AI page of the Cloudflare dashboard. ' + termsNote('Cloudflare') },
  anthropic: { name: 'Claude (Anthropic API key)', baseUrl: 'https://api.anthropic.com/v1', keyEnv: 'ANTHROPIC_API_KEY', keyUrl: 'https://console.anthropic.com/settings/keys', termsUrl: 'https://www.anthropic.com/legal/commercial-terms', privacyNote: 'Billed per token on your Anthropic API account (separate from a Claude subscription). Claude Haiku 5.5 is the cheapest. Under Anthropic\'s commercial terms, API data isn\'t used to train models by default. ' + termsNote('Anthropic') },
  openai: { name: 'OpenAI (API key)', baseUrl: 'https://api.openai.com/v1', keyEnv: 'OPENAI_API_KEY', keyUrl: 'https://platform.openai.com/api-keys', termsUrl: 'https://openai.com/policies/row-privacy-policy', privacyNote: 'Billed per token on your OpenAI API account (separate from your ChatGPT plan, which has its own sign-in above). ' + termsNote('OpenAI') },
});
// Models no chat agent can use, left out of every provider's list on Refresh models.
export const NOT_CHAT = /embed|whisper|tts|speech|transcri|audio|realtime|image|dall-?e|imagen|veo|moderation|guard|rerank|search-preview|computer-use|babbage|davinci/i;

export const isOpenRouter = (prov) => { try { return new URL(String(prov?.baseUrl)).hostname.endsWith('openrouter.ai'); } catch { return false; } };
// OpenRouter's zero-retention list -> the free, tool-using models whose endpoint keeps nothing (no safety retention).
export function zdrFreeModels(endpoints) {
  const free = (e) => Number(e?.pricing?.prompt) === 0 && Number(e?.pricing?.completion) === 0;
  return [...new Set((endpoints || []).filter((e) => free(e) && e.safety_retention === false && (e.supported_parameters || []).includes('tools') && e.model_id).map((e) => e.model_id))].sort();
}

export function addPreset(id, { accountId } = {}) {
  const p = PRESETS[id];
  if (!p) throw new Error(`Unknown preset "${id}".`);
  const existing = cloudConfig().providers[id];
  let baseUrl = p.baseUrl;
  if (p.needs === 'accountId') {
    const acct = String(accountId || '').trim();
    if (!/^[0-9a-f]{32}$/i.test(acct)) throw new Error('Paste your Cloudflare account ID (32 letters and digits, on the Workers AI page of the dashboard).');
    baseUrl = baseUrl.replace('{account_id}', acct.toLowerCase());
  }
  return setProvider(id, { name: p.name, baseUrl, keyEnv: p.keyEnv, models: existing?.models || [], zdrOnly: p.zdrOnly });
}

// Thinking levels (2026-11-23, owner: like Antigravity's Low / Medium / High). Only where the provider documents the
// setting: ChatGPT (reasoning.effort), Gemini thinking models (reasoning_effort on Google's OpenAI-style API), gpt-oss
// (reasoning_effort), and reasoning models on OpenRouter (reasoning.effort). Elsewhere none is offered or sent.
export const EFFORTS = ['low', 'medium', 'high'];
export function effortLevels(name) {
  const p = parseCloudModel(String(name || ''));
  if (!p) return [];
  const m = p.model.toLowerCase();
  if (p.provider === CHATGPT) return EFFORTS;
  if (p.provider === 'google') return /^gemini-/.test(m) && !/image|tts|banana|omni|transcribe|embedding|decision|customtools/.test(m) ? EFFORTS : [];
  if (p.provider === 'openrouter') return /gpt-oss|gpt-5|(^|\/)o[34]|gemini-[2-9]|deepseek-r|grok-[3-9]|qwen3/.test(m) ? EFFORTS : [];
  return /gpt-oss/.test(m) ? EFFORTS : []; // Cloudflare, Groq, others: gpt-oss only
}
export function cloudThinking(name) {
  const p = parseCloudModel(String(name || ''));
  if (!p) return false;
  if (p.provider === CHATGPT || effortLevels(name).length > 0) return true;
  return /claude-(?:opus|sonnet|haiku)-[4-9]|deepseek-r\d|(^|\/)o[34]\b|qwq|qwen3/i.test(p.model);
}
export function cloudVision(name) {
  const p = parseCloudModel(String(name || ''));
  if (!p) return false;
  const m = p.model.toLowerCase();
  if (NOT_CHAT.test(m) || /tts|transcribe|embedding|decision/.test(m)) return false;
  if (p.provider === CHATGPT || p.provider === 'anthropic') return true;
  if (p.provider === 'google') return /^gemini-/.test(m);
  if (p.provider === 'openai') return /^(gpt-(4o|[5-9])|o[34])/.test(m);
  if (p.provider === 'openrouter') return /^(anthropic\/claude|google\/gemini|openai\/(gpt-(4o|[5-9])|o[34]))/.test(m);
  return false;
}

// Why a provider can't be contacted at all right now, or '' (cloud on, permission granted, key set).
export function providerBlock(id, { env = process.env } = {}) {
  const cfg = cloudConfig();
  if (!cfg.enabled) return 'Cloud models are turned off (Settings → Cloud models).';
  const prov = cfg.providers[id];
  if (!prov?.baseUrl) return `Cloud provider "${id}" isn't set up in Settings → Cloud models.`;
  if (!hasConsent(id)) return `You haven't given "${prov.name || id}" permission to receive your data. Grant it first; nothing was sent.`;
  if (!providerKey(id, env)) return noKey(prov, id);
  return '';
}

// Reads the provider's chat models (GET <baseUrl>/models) and saves them, after providerBlock's checks. Sends only the
// key: no task data.
export async function refreshProviderModels(id, { fetchImpl = fetch, env = process.env, quietIfAlreadyEmpty = false } = {}) {
  const block = providerBlock(id, { env });
  if (block) throw new Error(block);
  const prov = cloudConfig().providers[id];
  // OpenRouter with zero data retention: the models come from its zero-retention list (free, no safety retention, tools).
  if (prov.zdrOnly && isOpenRouter(prov)) {
    const zr = await fetchImpl('https://openrouter.ai/api/v1/endpoints/zdr', { headers: { authorization: `Bearer ${providerKey(id, env)}` }, signal: AbortSignal.timeout(20000) });
    if (!zr.ok) throw new Error(`OpenRouter error ${zr.status}: ${(await zr.text()).slice(0, 200)}`);
    const zmodels = zdrFreeModels((await zr.json()).data);
    // None left (2026-11-22: Ling lost its zero-retention endpoint and stayed listed, every task failing): the old ones
    // are removed, so agents on them show "model isn't available" instead of failing their next task.
    if (!zmodels.length) {
      const hadModels = Array.isArray(prov.models) && prov.models.length > 0;
      if (!hadModels && quietIfAlreadyEmpty) return [];
      if (hadModels) setProvider(id, { name: prov.name, baseUrl: prov.baseUrl, keyEnv: prov.keyEnv, models: [], zdrOnly: true });
      throw new Error(hadModels ? 'OpenRouter lists no free models with zero data retention right now; the old ones were removed from the list.' : 'OpenRouter lists no free models with zero data retention right now.');
    }
    setProvider(id, { name: prov.name, baseUrl: prov.baseUrl, keyEnv: prov.keyEnv, models: zmodels, zdrOnly: true });
    return zmodels;
  }
  // Cloudflare: no OpenAI-style model list; its own catalog, text models that can call tools (agents need them).
  if (/^api\.cloudflare\.com$/i.test(new URL(prov.baseUrl).hostname)) {
    const res = await fetchImpl(`${prov.baseUrl.replace(/\/ai\/v1$/, '')}/ai/models/search?task=Text%20Generation&per_page=200`, { headers: { authorization: `Bearer ${providerKey(id, env)}` }, signal: AbortSignal.timeout(20000) });
    const body = await res.json().catch(() => ({}));
    if (!res.ok || body.success === false) throw new Error(`${prov.name || id} error ${res.status}: ${(body.errors?.[0]?.message || '').slice(0, 200)}`);
    const tools = (m) => (m.properties || []).some((p) => p.property_id === 'function_calling' && String(p.value) === 'true');
    const all = body.result || [];
    // A catalog that flags no model for tools at all (format changed): every text model, rather than none.
    const ids = (all.some(tools) ? all.filter(tools) : all).map((m) => String(m.name || '')).filter((n) => /^@cf\//.test(n) && !NOT_CHAT.test(n));
    if (!ids.length) throw new Error(`${prov.name || id} listed no text models that can use tools.`);
    setProvider(id, { name: prov.name, baseUrl: prov.baseUrl, keyEnv: prov.keyEnv, models: ids.slice(0, 40) });
    return ids.slice(0, 40);
  }
  // Claude: its own API (official SDK), not the OpenAI-style one.
  const ant = await import('./anthropic.js');
  if (ant.isAnthropic(prov)) {
    const ids = (await ant.listClaudeModels({ apiKey: providerKey(id, env), fetchImpl: fetchImpl === fetch ? undefined : fetchImpl })).filter((m) => /^claude-/.test(m));
    setProvider(id, { name: prov.name, baseUrl: prov.baseUrl, keyEnv: prov.keyEnv, models: ids });
    return ids;
  }
  const res = await fetchImpl(`${String(prov.baseUrl).replace(/\/+$/, '')}/models`, { headers: { authorization: `Bearer ${providerKey(id, env)}` }, signal: AbortSignal.timeout(20000) });
  if (!res.ok) throw new Error(`${prov.name || id} error ${res.status}: ${(await res.text()).slice(0, 200)}`);
  const body = await res.json();
  const preset = PRESETS[id];
  const ids = (Array.isArray(body?.data) ? body.data : Array.isArray(body?.models) ? body.models : []).map((m) => String(m.id || m.name || '').replace(/^models\//, '')).filter(Boolean);
  const chat = ids.filter((m) => (!preset?.keep || preset.keep.test(m)) && !(preset?.drop && preset.drop.test(m)) && !NOT_CHAT.test(m));
  const models = [...new Set(chat)].sort((a, b) => b.localeCompare(a, 'en', { numeric: true })).slice(0, 40);
  if (!models.length) throw new Error(`${prov.name || id} listed no chat models for this key.`);
  setProvider(id, { name: prov.name, baseUrl: prov.baseUrl, keyEnv: prov.keyEnv, models });
  return models;
}

// ChatGPT (chatgpt.js) is a built-in provider: the owner's own ChatGPT sign-in instead of an API key. The same
// rules hold, checked at every call: cloud on, the owner's permission for "chatgpt", and a sign-in that allows using
// their ChatGPT plan. Revoking either the permission or the sign-in stops the very next call.
export const CHATGPT = 'chatgpt';
// Loaded directly, not in the background: the server builds its model list right at startup, and a background load
// answered "not signed in" until it finished, so ChatGPT models vanished after every restart (2026-11-20).
let chatgptStatus = chatgptSavedStatus;
export function setChatGPTStatusForTests(fn) { chatgptStatus = fn; }

// Why a cloud model can't be used right now, or '' when it can. Shown to the owner and in errors.
export function cloudBlock(name, { env = process.env } = {}) {
  const p = parseCloudModel(name);
  if (!p) return 'Not a cloud model.';
  const cfg = cloudConfig();
  if (!cfg.enabled) return 'Cloud models are turned off (Settings → Cloud models). Ruvo uses only local models.';
  if (p.provider === CHATGPT) {
    if (!hasConsent(CHATGPT)) return 'You haven\'t given ChatGPT permission to receive your data. Grant it in Settings → Cloud models first; nothing was sent.';
    const st = chatgptStatus();
    if (!st.signedIn) return st.endedByChatGPT
      ? 'ChatGPT ended the sign-in (revoked, or Ruvo was disconnected in ChatGPT): sign in again with Continue with ChatGPT in Settings → Cloud models.'
      : 'Not signed in with ChatGPT: use Continue with ChatGPT in Settings → Cloud models.';
    if (!st.planEnabled) return 'Your ChatGPT sign-in doesn\'t allow using your ChatGPT plan in Ruvo: sign in again and allow it.';
    return '';
  }
  const prov = cfg.providers[p.provider];
  if (!prov?.baseUrl) return `Cloud provider "${p.provider}" isn't set up in Settings → Cloud models.`;
  if (!hasConsent(p.provider)) return `You haven't given "${prov.name || p.provider}" permission to receive your data. Grant it in Settings → Cloud models first; nothing was sent.`;
  if (!providerKey(p.provider, env)) return noKey(prov, p.provider);
  // The owner's monthly cap on priced cloud spending (cost.js): once reached, cloud calls stop until next month.
  const cap = capCheck();
  if (cap) return cap;
  return '';
}

// Cloud models to list: only while cloud is on. Each says whether it can be used now.
export function cloudModels({ env = process.env } = {}) {
  const cfg = cloudConfig();
  if (!cfg.enabled) return [];
  const out = [];
  const evidence = loadEvidence(); // Free / Plan / Paid and why (billing.js)
  const gpt = chatgptStatus();
  // Also listed (as unavailable, saying why) when the sign-in ended other than by the owner's Sign out, so the
  // models don't just disappear from the picker.
  if (gpt.signedIn || gpt.showSavedModels) for (const m of gpt.models || []) {
    const name = `cloud:${CHATGPT}/${m.slug}`;
    const block = cloudBlock(name, { env });
    out.push({ name, size: 0, tools: true, thinking: true, vision: true, contextLength: 128000, source: 'cloud', provider: 'ChatGPT', label: m.name, ready: !block, blocked: block || undefined, billing: billingFor(name, { evidence }), efforts: effortLevels(name) });
  }
  for (const [id, prov] of Object.entries(cfg.providers)) {
    if (id === CHATGPT) continue;
    for (const m of Array.isArray(prov.models) ? prov.models : []) {
      const name = `cloud:${id}/${m}`;
      const block = cloudBlock(name, { env });
      out.push({ name, size: 0, tools: true, thinking: cloudThinking(name), vision: cloudVision(name), contextLength: Number(prov.contextLength) || 128000, source: 'cloud', provider: prov.name || id, ready: !block, blocked: block || undefined, efforts: effortLevels(name), billing: billingFor(name, { evidence, providerHost: (() => { try { return new URL(prov.baseUrl).hostname; } catch { return ''; } })() }) });
    }
  }
  return out;
}

// What went wrong with a cloud call (2026-11-20: a travel agent died in 3-4 s on four cloud models in a row, each with a
// raw error and no retry: Google 503 "high demand", Google 429 "exceeded your current quota", OpenRouter 404 for a free
// model it had dropped, ChatGPT's plan usage limit). busy: worth retrying in a few seconds; quota, gone, auth: not.
export function cloudErrorKind(status, text = '') {
  const t = String(text);
  if (/quota|billing|insufficient[_ ]?(funds|credits|balance)|usage[_ ]?limit|subscription[_ ]?sharing|(?<!rate )limit (has been )?reached|(?:plan|usage|daily|weekly|monthly|spending|credit)\s+limit\b[^.\n]{0,30}\b(?:reached|hit|exceeded)|(?:reached|hit|exceeded)\b[^.\n]{0,30}\b(?:plan|usage|daily|weekly|monthly|spending|credit)\s+limit\b|(?:daily|monthly|free)\s+(?:free\s+)?(?:allocation|allowance)\b|\b\d[\d,]*\s+neurons\b|credit balance|payment required/i.test(t) || status === 402) return 'quota';
  if (status === 401 || status === 403 || /invalid (api )?key|api key not valid|unauthori[sz]ed|permission denied/i.test(t)) return 'auth';
  // A 404 that names the model is a model that's gone; a bare "Not Found" is a wrong address (base URL).
  if (/model[^.]{0,40}(not found|does not exist|no longer (available|supported))|no endpoints found|not a valid model/i.test(t)) return 'gone';
  if (status === 404) return 'address';
  if ([408, 425, 429, 500, 502, 503, 504, 520, 521, 522, 523, 524, 529].includes(status) || /overloaded|high demand|temporarily unavailable|try again (later|shortly)|rate[ -]?limit|timed? ?out|ECONNRESET|socket hang up|fetch failed/i.test(t)) return 'busy';
  return 'other';
}
// The message the agent shows: what happened and what to do, with the provider's own words kept short.
export function cloudErrorMessage(kind, { provider, model, status, text = '' }) {
  // OpenRouter wraps the real reason ("temporarily rate-limited upstream...") in metadata.raw under a generic
  // "Provider returned error": the real reason is shown when there is one.
  const flat = String(text).replace(/\s+/g, ' ');
  const said = flat.match(/"raw"\s*:\s*"([^"]{1,200})/)?.[1] || flat.match(/"message"\s*:\s*"([^"]{1,160})/)?.[1] || flat.slice(0, 160);
  const name = `${model} (${provider})`;
  const tail = said ? ` ${provider} said: "${said.trim()}"` : '';
  if (kind === 'quota') return `${name} couldn't run: your ${provider} plan or key has hit its usage limit or quota (some models also need a billed key). Switch this agent to another model in its settings, or try again after the limit resets.${tail}`;
  if (kind === 'gone') return `${name} couldn't run: ${provider} doesn't offer this model any more. Refresh its models in Settings → Cloud models and pick another.${tail}`;
  if (kind === 'auth') return `${name} couldn't run: ${provider} refused the API key. Replace it in Settings → Cloud models.${tail}`;
  if (kind === 'address') return `${name} couldn't run: ${provider} answered "Not Found" for its API address, so the provider's base URL in Settings → Cloud models is probably wrong (it should end at the API's base, e.g. https://openrouter.ai/api/v1).${tail}`;
  if (kind === 'busy') return `${name} is overloaded right now and still failed after retrying. Try again in a few minutes, or switch this agent to another model.${tail}`;
  return `${provider} error${status ? ` ${status}` : ''}:${tail || ' no details.'}`;
}
const RETRY_WAITS = [3000, 8000, 20000];
const sleepFor = (ms, signal) => new Promise((resolve, reject) => {
  const t = setTimeout(resolve, ms);
  signal?.addEventListener('abort', () => { clearTimeout(t); reject(Object.assign(new Error('Stopped'), { name: 'AbortError' })); }, { once: true });
});

// One streamed turn on a cloud model, after the checks above. Uses the same reply parser as the local engine. A busy
// provider (overloaded, rate-limited, a server error) is retried up to 3 times before any reply starts, honoring its
// Retry-After (at most 30 s); anything else fails at once with a message saying what to do.
export async function chatCloud({ model, messages, tools, signal, onThinking, onContent, onStatus, maxTokens = 8192, effort = '', cacheKey = '' }, { fetchImpl = fetch, env = process.env, waits = RETRY_WAITS, timeoutMs } = {}) {
  const block = cloudBlock(model, { env });
  if (block) throw Object.assign(new Error(block), { kind: 'blocked' }); // kind: llm.js 'Best available' moves on
  const { provider, model: remote } = parseCloudModel(model);
  const { readChatStream, toOpenAI } = await import('./llamacpp.js');
  const prov = provider === CHATGPT ? { name: 'ChatGPT' } : cloudConfig().providers[provider];
  const pname = prov.name || provider;
  const level = effortLevels(model).includes(effort) ? effort : ''; // never sent to a model that doesn't offer it
  // Prompt-cache routing (2026-11-23): the agent's id keeps its steps on one cache. ChatGPT and OpenAI take
  // prompt_cache_key; Cloudflare takes an x-session-affinity header; others cache on their own and get nothing extra.
  const host = (() => { try { return new URL(prov.baseUrl).hostname; } catch { return ''; } })();
  let sendKey = cacheKey && (provider === CHATGPT || host === 'api.openai.com' || host === 'api.cloudflare.com') ? String(cacheKey).replace(/[^\w-]/g, '').slice(0, 64) : '';
  // Token counts for cost (cost.js): asked for with stream_options; a provider that rejects the option is asked again
  // without it, and a reply without counts gets an estimate (about 4 characters a token), marked as such.
  let includeUsage = true;
  const sentChars = JSON.stringify(messages || []).length;
  const reqTimeout = Number(timeoutMs) || (waits.length <= 1 ? 15000 : 90000);
  // The level actually sent goes with the reply's counts (shown in Time and cost with its reasoning tokens).
  const withTokens = (res) => { const r = withCounts(res); return level && r?.stats ? { ...r, stats: { ...r.stats, effort: level } } : r; };
  const withCounts = (res) => (res?.stats?.promptTokens != null ? res : { ...res, stats: { ...(res?.stats || {}), promptTokens: Math.round(sentChars / 4), outputTokens: Math.round((String(res?.content || '').length + JSON.stringify(res?.tool_calls || []).length) / 4), estimated: true } });
  for (let attempt = 0; ; attempt++) {
    let status = 0, text = '', retryAfter = 0, started = false;
    const reqAc = new AbortController();
    const onCallerAbort = () => reqAc.abort();
    if (signal?.aborted) throw Object.assign(new Error('Stopped'), { name: 'AbortError' });
    signal?.addEventListener?.('abort', onCallerAbort, { once: true });
    let timer = setTimeout(() => reqAc.abort(new Error('Request timed out')), reqTimeout);
    const bump = () => { clearTimeout(timer); timer = setTimeout(() => reqAc.abort(new Error('Request timed out')), reqTimeout); };
    // Retried only before any reply streamed: a retry after that would show the reply twice.
    // Tool-call argument chunks still bump the idle timer via activity so long write_file payloads don't time out mid-stream.
    const activity = () => { bump(); };
    const content = (t) => { started = true; bump(); onContent?.(t); };
    const thinking = (t) => { started = true; bump(); onThinking?.(t); };
    try {
      if (provider === CHATGPT) return withTokens(await (await import('./chatgpt.js')).chatChatGPT({ model: remote, messages: toOpenAI(messages), tools, signal: reqAc.signal, onThinking: thinking, onContent: content, onActivity: activity, effort: level, cacheKey: sendKey }, { fetchImpl }));
      const ant = await import('./anthropic.js');
      if (ant.isAnthropic(prov)) return withTokens(await ant.chatAnthropic({ model: remote, messages: toOpenAI(messages), tools, signal: reqAc.signal, onContent: content, onActivity: activity, maxTokens, apiKey: providerKey(provider, env), fetchImpl: fetchImpl === fetch ? undefined : fetchImpl }));
      const res = await fetchImpl(`${String(prov.baseUrl).replace(/\/+$/, '')}/chat/completions`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${providerKey(provider, env)}`, ...(sendKey && host === 'api.cloudflare.com' ? { 'x-session-affinity': `ses-${sendKey}` } : {}) },
        body: JSON.stringify({ model: remote, messages: toOpenAI(messages), ...(tools?.length ? { tools } : {}), stream: true, ...(includeUsage ? { stream_options: { include_usage: true } } : {}), ...(prov.zdrOnly && isOpenRouter(prov) ? { provider: { zdr: true, data_collection: 'deny' } } : {}), ...(level ? (isOpenRouter(prov) ? { reasoning: { effort: level } } : { reasoning_effort: level }) : {}), ...(sendKey && host === 'api.openai.com' ? { prompt_cache_key: sendKey } : {}), max_tokens: maxTokens }),
        signal: reqAc.signal,
      });
      if (res.ok) return withTokens(await readChatStream(res.body, { onThinking: thinking, onContent: content, onActivity: activity }));
      status = res.status;
      text = (await res.text()).slice(0, 600);
      if (status === 400 && includeUsage && /stream_options|include_usage/i.test(text)) { includeUsage = false; attempt--; continue; }
      retryAfter = Math.min(30, Number(res.headers?.get?.('retry-after')) || 0) * 1000;
    } catch (e) {
      if (signal?.aborted) throw e;
      if (reqAc.signal.aborted) { status = 408; text = 'Request timed out'; }
      else if (e?.name === 'AbortError') throw e;
      else { status = Number(e?.status) || 0; text = e?.message || String(e); }
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener?.('abort', onCallerAbort);
    }
    // A provider that rejects the cache key is asked again without it (sent only where documented, but never fatal).
    if (status === 400 && sendKey && /prompt_cache_key|session.affinity/i.test(text)) { sendKey = ''; attempt--; continue; }
    const kind = cloudErrorKind(status, text);
    if (kind !== 'busy') recordObserved(model, text); // refused for billing: the provider's words become the Paid tag's evidence
    if (kind === 'busy' && !started && attempt < waits.length) {
      const wait = Math.max(waits[attempt], retryAfter);
      onStatus?.(`${pname} is busy (${status || 'connection'}); retrying in ${Math.round(wait / 1000)}s (${attempt + 1}/${waits.length})…`);
      await sleepFor(wait, signal);
      continue;
    }
    throw Object.assign(new Error(cloudErrorMessage(kind, { provider: pname, model: remote, status, text })), { kind });
  }
}
