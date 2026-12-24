// Engine-neutral model access. "llamacpp" runs GGUF files (Ollama's library + ./models) through
// llama-server; "ollama" talks to Ollama directly. If llama.cpp can't run a model, we fall back.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { biggerThanRam, cachedDeviceTotalMiB, cachedLlamaModels, chatStreamLlama, findServerBinary, listLlamaModels, llamaServer } from './llamacpp.js';
import { chatStream as chatStreamOllama, listModels as listOllamaModels, modelInfo, OLLAMA_URL } from './ollama.js';
import { log } from './log.js';
import { updateJsonFile } from './savefile.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SETTINGS_FILE = process.env.AGENT_STUDIO_SETTINGS_FILE || path.join(ROOT, 'data', 'settings.json');
const OLLAMA_DEFAULT_CTX = 16384;

function sleep(ms, signal) {
  return new Promise((resolve) => {
    const t = setTimeout(resolve, ms);
    signal?.addEventListener('abort', () => { clearTimeout(t); resolve(); }, { once: true });
  });
}

function loadSettings() {
  try { return JSON.parse(fs.readFileSync(SETTINGS_FILE, 'utf8')); } catch (e) {
    // Said, not silent: the defaults are used meanwhile, and changes are refused until it's fixed (persist).
    if (e.code !== 'ENOENT') log.error('startup:settings', `data/settings.json can't be read (${String(e.message).split('\n')[0]}), so the defaults are used. Fix the file, or delete it to start over.`);
    return {};
  }
}

export const settings = {
  engine: findServerBinary() ? 'llamacpp' : 'ollama',
  ...loadSettings(),
};

// The model that writes the final review of an agent's work, when it differs from the agent's own model
// ("reviewModel" in data/settings.json). Big brain, fast hands (2026-11-12): the 9B searches, browses and
// reads pages at ~600 tok/s; Qwen3.8-Flash-Next (125B, reads ~60-140 tok/s) only reads the compact review
// packet and judges the reasoning. Doing whole tasks it took 25-40 minutes.
// Engine failures worth one more try before any output streamed: a dropped connection, or llama.cpp's "Compute
// error" (2026-11-16: it ended a 25-minute coding benchmark task after 104 s, before the agent's first step).
export const transientEngineError = (err) => /fetch failed|ECONNRESET|socket|other side closed|compute error/i.test(`${err?.message || ''} ${err?.cause?.message || ''}`);

// A cloud model (cloud:<provider>/<model>, e.g. ChatGPT's GPT-6.2) is far stronger than any local reviewer, so it
// gets no local expert plan, review or correction: it checks its own work instead (the owner, 2026-11-20: "Qwen
// shouldn't review models work that is smarter than it"; a GPT-6.2-Sol travel answer sat waiting on the local
// reviewer). The model-free answer checks still run.
// "Best available" (auto:best) runs on cloud models too, so it gets no local reviewer either.
export const isCloudModel = (model) => /^(cloud|auto):/.test(String(model || ''));

// "Best available" (2026-11-20, the owner: "make it superior to everything available"): a travel agent died on four
// cloud models in a row (plan limit, quota, overload, a dropped model) and the owner switched by hand five times. With
// this model the agent uses, at every step, the strongest model the owner has allowed (cloud on, that provider's
// permission, its key), and when one fails it moves to the next, saying so, ending on the local model. Never a default:
// the owner picks it per agent. A model that failed sits out for a while (quota, key, gone: an hour; busy: 10 min).
export const AUTO_MODEL = 'auto:best';
const autoCooldown = new Map();
const autoSticky = new Map(); // cacheKey -> active healthy model for that task
const WORKHORSE = /gpt-6\.1-terra|(?<!lite[-_])flash(?!-lite)|gpt-oss-120b|glm-5/i;
const WEAK = /lite|nano|haiku|(?<![a-z])mini\b|gemma|preview|omni|decision|transcribe|tts|image|banana|computer|customtools|:free|free\b/i;

export function clearAutoSticky(key) {
  if (key) autoSticky.delete(key);
  else autoSticky.clear();
}
export function clearAutoCooldown() { autoCooldown.clear(); }

// Reorders strong cloud models so fast workhorse models come before expensive flagships within each provider,
// keeping provider tiers (ChatGPT > other strong > WEAK) intact.
export function autoWorkhorseOrder(order) {
  const rank = (n, i) => {
    const base = /^cloud:chatgpt\//.test(n) ? 2000 : !WEAK.test(n) ? 1000 : 0;
    const wh = !WEAK.test(n) && WORKHORSE.test(n) ? 100 : 0;
    return base + wh - i * 0.001;
  };
  return order.map((n, i) => ({ n, r: rank(n, i) })).sort((a, b) => b.r - a.r).map((x) => x.n);
}

export const isToolsOnlyModel = (name) => /(?:^|\/)toolcall(?::|$)/i.test(String(name || ''));
export const isToolsOnlyError = (err) => /requires a non-empty ['"]?tools['"]? array|can only respond with a tool choice/i.test(String(err?.message || err || ''));

// The order to try: ChatGPT models first (the owner's plan, no per-token cost; its catalog lists the best first), then
// other cloud models by generation (gemini-4 before 3.8), small and special-purpose ones last; models sitting out skipped.
export function autoOrder(names, { now = Date.now(), cooldown = autoCooldown } = {}) {
  const stripParams = (s) => String(s).replace(/^cloud:[^/]+\//, '').replace(/\b\d+(?:\.\d+)?\s*[x×]\s*\d+(?:\.\d+)?[bB]\b/g, '').replace(/(?<![a-z0-9])\d+(?:\.\d+)?[bB]\b/g, '').replace(/[-_]\d+(?:\.\d+)?[bB](?=$|[-_:/])/g, '');
  const gen = (n) => Number((stripParams(n).match(/(\d+(?:\.\d+)?)/) || [0, 0])[1]);
  const rank = (n, i) => (/^cloud:chatgpt\//.test(n) ? 10000 - i : gen(n) * 10 - (WEAK.test(n) ? 1000 : 0) - (/latest/i.test(n) ? 50 : 0));
  return names.filter((n) => !isToolsOnlyModel(n)).map((n, i) => ({ n, r: rank(n, i), i })).filter((x) => !(cooldown.get(x.n) > now)).sort((a, b) => b.r - a.r || a.i - b.i).map((x) => x.n);
}
export const autoFallbackLocals = (role, firstLocal, tiers = settings.tiers) => [...new Set([role && tiers?.[role], tiers?.everyday, firstLocal].filter((m) => m && !isCloudModel(m)))];

async function chatAuto(args) {
  const { cloudModels } = await import('./cloud.js');
  const rankedCloud = autoOrder(cloudModels().filter((m) => m.ready).map((m) => m.name));
  const cloud = args.preferWorkhorse && !args.escalate ? autoWorkhorseOrder(rankedCloud) : rankedCloud;
  // Role-aware local fallback: try the role's tier (e.g. coder -> 35B) before everyday (9B) or any tool-capable local model.
  const firstLocal = (await listModels().catch(() => [])).find((m) => m.tools && !isCloudModel(m.name))?.name;
  const locals = autoFallbackLocals(args.role, firstLocal);
  let order = [...cloud, ...locals];
  const sticky = args.cacheKey && !args.escalate ? autoSticky.get(args.cacheKey) : null;
  if (sticky && order.includes(sticky) && !(autoCooldown.get(sticky) > Date.now())) {
    order = [sticky, ...order.filter((m) => m !== sticky)];
  }
  if (!order.length) throw new Error('Best available: no model can run (no allowed cloud model and no local model).');
  const providerOf = (m) => m.match(/^cloud:([^/]+)\//)?.[1] || '';
  const provFails = new Map();
  let last = null;
  for (const [i, model] of order.entries()) {
    if (autoCooldown.get(model) > Date.now()) continue;
    if (args.signal?.aborted) throw Object.assign(new Error('Stopped'), { name: 'AbortError' });
    try {
      const res = await chat({ ...args, model, retryWaits: args.retryWaits || [1500] });
      if (args.cacheKey) {
        if (autoSticky.size >= 200) autoSticky.delete(autoSticky.keys().next().value);
        autoSticky.set(args.cacheKey, model);
      }
      return { ...res, model, stats: { ...(res.stats || {}), model } };
    } catch (err) {
      if (args.signal?.aborted || err?.name === 'AbortError') throw err;
      last = err;
      if (args.cacheKey && autoSticky.get(args.cacheKey) === model) autoSticky.delete(args.cacheKey);
      if (/^cloud:/.test(model)) {
        const until = Date.now() + (['quota', 'auth', 'gone', 'blocked', 'tools_only'].includes(err.kind) ? 3600000 : 600000);
        autoCooldown.set(model, until);
        const prov = providerOf(model);
        if (prov) provFails.set(prov, (provFails.get(prov) || 0) + 1);
        const provDown = prov && (err.kind === 'auth' || err.kind === 'blocked' || (err.kind === 'quota' && prov === 'chatgpt')
          || (['busy', 'quota'].includes(err.kind) && (provFails.get(prov) || 0) >= 2));
        if (provDown) for (const m of order) if (providerOf(m) === prov) autoCooldown.set(m, until);
      }
      const next = order.slice(i + 1).find((m) => !(autoCooldown.get(m) > Date.now()));
      if (next) args.onStatus?.(`${model.replace(/^cloud:[^/]+\//, '')} can't run right now (${String(err.message).split(/[.:]/)[0].slice(0, 80)}); switching to ${next.replace(/^cloud:[^/]+\//, '')}…`);
    }
  }
  throw last;
}
/** Return true if a separate local reviewer model fits alongside workingModel without forcing a VRAM swap. */
export function reviewerFitsAlongside(workingModel, reviewerModel, opts = {}) {
  if (!reviewerModel || reviewerModel === workingModel) return true;
  if (isCloudModel(workingModel) || isCloudModel(reviewerModel)) return false;
  const engine = opts.engine !== undefined ? opts.engine : settings.engine;
  const loadedModel = opts.loadedModel !== undefined ? opts.loadedModel : llamaServer.status().model;
  const models = opts.models !== undefined ? opts.models : cachedLlamaModels();
  const vramMiB = opts.vramMiB !== undefined ? opts.vramMiB : cachedDeviceTotalMiB();
  const ramBytes = opts.ramBytes !== undefined ? opts.ramBytes : os.totalmem();

  if (loadedModel && loadedModel === reviewerModel) return true;
  // llama-server holds one model at a time, so switching from a different loaded local model unloads it.
  if (engine === 'llamacpp' && loadedModel && loadedModel !== reviewerModel) return false;

  if (Array.isArray(models)) {
    const workInfo = models.find((m) => m?.name === workingModel);
    const revInfo = models.find((m) => m?.name === reviewerModel);
    if (revInfo && (revInfo.size != null || (revInfo.lazyBytes || 0) > 0) && biggerThanRam({ ...revInfo, size: Number(revInfo.size) || 0 }, ramBytes)) {
      return false;
    }
    if (vramMiB != null) {
      const budgetMiB = vramMiB - 1024;
      if (workInfo?.size && workInfo.size / 1048576 > budgetMiB) return false;
      if (revInfo?.size && revInfo.size / 1048576 > budgetMiB) return false;
      if (workInfo?.size && revInfo?.size && (workInfo.size + revInfo.size) / 1048576 > budgetMiB) return false;
    }
  }
  return true;
}

export function reviewModelFor(model, opts) {
  if (isCloudModel(model)) return model;
  const r = String(settings.reviewModel || '').trim();
  if (!r || r === model || isCloudModel(r)) return model;
  return reviewerFitsAlongside(model, r, opts) ? r : model;
}

export function planModelFor(model, role = 'general') {
  const local = !isCloudModel(model);
  const t = settings.tiers || {};
  const rolePlan = role === 'coder' ? String(t.coderPlan || '').trim() : '';
  const explicit = rolePlan || String(settings.planModel || '').trim();
  if (explicit && explicit !== model && !(local && isCloudModel(explicit))) return explicit;
  return reviewModelFor(model);
}

// Model tiers (2026-11-14, the user: "model tiers that are the experts and that are used for certain things").
// settings.tiers = { everyday: "<small fast model>", coder: "<model for the Coder role>", researcher: ..., ... }:
// an agent on the everyday model gets its role's tier model; an agent the user put on a specific other model
// (or a benchmark run with --model) keeps it. The review tier is settings.reviewModel, gaming is gamingModel.
export function tierModelFor(model, role) {
  const local = !isCloudModel(model);
  const t = settings.tiers || {};
  const pick = t.everyday && model === t.everyday ? String(t[role] || '').trim() : '';
  return pick && !(local && isCloudModel(pick)) ? pick : model;
}

// Fast model for mechanical sub-tasks (compaction summaries, extraction): explicit fast tier,
// else everyday model for local runs, else the role's active model. Never routes a local model to cloud,
// and never swaps out an already-loaded local model when the fast/everyday model can't fit alongside it.
export function fastModelFor(model, role = 'general', opts) {
  const base = tierModelFor(model, role);
  const active = !isCloudModel(model) && isCloudModel(base) ? model : base;
  const t = settings.tiers || {};
  const local = !isCloudModel(active);
  const pick = [String(t.fast || '').trim(), local ? String(t.everyday || '').trim() : '']
    .find((c) => c && c !== active && (!local || (!isCloudModel(c) && reviewerFitsAlongside(active, c, opts))));
  return pick || active;
}

// Look up a llama.cpp model by name, rescanning once on miss so newly added GGUF files work without a restart.
export async function findLlamaModel(name, { listFn = listLlamaModels } = {}) {
  const hit = (await listFn()).find((x) => x.name === name);
  if (hit) return hit;
  return (await listFn({ refresh: true })).find((x) => x.name === name) || null;
}

// Saves only these keys into the settings file, read fresh (2026-11-20): writing the whole in-memory copy, loaded at
// startup, overwrote what other code had saved since (cloud providers, API-key settings, prices, the monthly cap).
// An unreadable file is refused, not replaced (savefile.js).
function persist(...keys) {
  updateJsonFile(SETTINGS_FILE, (disk) => { for (const k of keys) disk[k] = settings[k]; });
}

export function setEngine(engine) {
  if (!['llamacpp', 'ollama'].includes(engine)) throw new Error(`Unknown engine ${engine}`);
  if (engine === 'llamacpp' && !findServerBinary()) throw new Error('llama.cpp is not installed. Run: npm run setup-engine');
  settings.engine = engine;
  persist('engine');
  if (engine === 'ollama') llamaServer.stop();
}

export function engineStatus() {
  return { engine: settings.engine, llamacppAvailable: !!findServerBinary(), slots: settings.slots || 1, server: llamaServer.status() };
}

// Models for the current engine: [{ name, size, tools, thinking, vision, contextLength, source }]
// Cloud models (cloud.js) come after the local ones, and only while the owner has cloud turned on.
export async function listModels({ refresh = false } = {}) {
  const { cloudModels } = await import('./cloud.js');
  const cloud = cloudModels();
  // Best available: offered only while at least one cloud model can run (it never becomes a default).
  if (cloud.some((m) => m.ready)) cloud.unshift({ name: AUTO_MODEL, size: 0, tools: true, thinking: false, vision: false, contextLength: 128000, source: 'auto', provider: 'Automatic', label: 'Best available', ready: true });
  if (settings.engine === 'llamacpp') {
    const models = await listLlamaModels({ refresh });
    return [...models
      .map(({ name, size, tools, thinking, vision, contextLength, source }) => ({ name, size, tools, thinking, vision, contextLength, source }))
      .sort((a, b) => Number(b.tools) - Number(a.tools) || Number(b.source === 'file') - Number(a.source === 'file') || a.name.localeCompare(b.name)), ...cloud];
  }
  // Ollama not running (or not installed: a new install that hasn't run setup-engine yet) means no local
  // models, not a failed model list: cloud models and the setup hints still show.
  return [...(await listOllamaModels().catch(() => [])), ...cloud];
}

export async function capabilities(name) {
  const raw = String(name || '');
  if (/^cloud:/i.test(raw)) {
    const { cloudThinking, cloudVision } = await import('./cloud.js');
    return { thinking: cloudThinking(raw), vision: cloudVision(raw), tools: true, cloud: true };
  }
  if (/^auto:/i.test(raw)) return { thinking: false, vision: false, tools: true, cloud: true };
  if (settings.engine === 'llamacpp') {
    const m = await findLlamaModel(name);
    // slow: a model bigger than RAM (Qwen3.8-Flash-Next) reads ~60 tok/s, so the agent skips its optional model calls.
    if (m) return { thinking: m.thinking, vision: !!m.projector, tools: m.tools, slow: biggerThanRam(m) };
  }
  const info = await modelInfo(name);
  return { thinking: info.capabilities.includes('thinking'), vision: info.capabilities.includes('vision'), tools: info.capabilities.includes('tools') };
}

// Recommended sampling for the Qwen family (Qwen model cards); a sane default for others.
// settings.sampling "qwen-current" (2026-11-17): the Qwen3.5/3.6 cards' newer values, under test before becoming the
// default. Thinking: general tasks temperature 1.0 + presence_penalty 1.5, precise coding (the coder tier) 0.6 + 0;
// non-thinking presence_penalty 1.5. The values below date from the Qwen3 cards (initial commit, 2026-10-09).
export function samplingFor(model, think, profile = settings.sampling, coderModel = settings.tiers?.coder) {
  const qwen = /qwen/i.test(model);
  if (profile === 'qwen-current' && qwen) {
    if (think) return model === coderModel ? { temperature: 0.6, top_p: 0.95, top_k: 20, min_p: 0, presence_penalty: 0 } : { temperature: 1.0, top_p: 0.95, top_k: 20, min_p: 0, presence_penalty: 1.5 };
    return { temperature: 0.7, top_p: 0.8, top_k: 20, min_p: 0, presence_penalty: 1.5 };
  }
  if (think) return { temperature: 0.6, top_p: 0.95, top_k: 20, min_p: 0 };
  return qwen ? { temperature: 0.7, top_p: 0.8, top_k: 20, min_p: 0, presence_penalty: 0.5 } : { temperature: 0.6, top_p: 0.9 };
}

// How many agents can generate at the same time on llama.cpp. Each gets 1/N of the context.
export function setSlots(n) {
  settings.slots = Math.max(1, Math.min(2, Number(n) || 1));
  persist('slots');
  llamaServer.setSlots(settings.slots);
}
llamaServer.setSlots(settings.slots || 1);

// Minutes without requests before the model is unloaded to free VRAM and RAM (0 = never).
// On/off options set from Settings (any other name is refused): autoApply sends job applications the
// user's saved answers fully cover; autopilot tests and releases new code when the PC is idle.
export const OPTIONS = { autoApply: false, autopilot: true, practice: true };
export function setOption(name, value) {
  if (!(name in OPTIONS)) throw new Error(`Unknown option "${name}".`);
  settings[name] = !!value;
  persist(name);
}
export const optionValues = () => Object.fromEntries(Object.entries(OPTIONS).map(([k, d]) => [k, settings[k] ?? d]));

export function setUnloadAfter(minutes) {
  settings.unloadAfterMinutes = Math.max(0, Math.min(24 * 60, Number(minutes) || 0));
  persist('unloadAfterMinutes');
  llamaServer.setUnloadAfter(settings.unloadAfterMinutes);
}
llamaServer.setUnloadAfter(settings.unloadAfterMinutes ?? 30);

// One streamed assistant turn. On llama.cpp it waits for a free slot (agents beyond the slot count
// queue); `buildMessages(ctx)` is called once the real context size is known so history can be fit.
// `requestedCtx` (from the agent's settings) caps the context; 0/undefined means use all of it.
export async function chat({ model, vision, requestedCtx, buildMessages, tools, think, signal, onThinking, onContent, onStatus, thinkBudget, effort, cacheKey, retryWaits, timeoutMs, format, maxTokens, temperature }) {
  if (signal?.aborted) throw Object.assign(new Error('Stopped'), { name: 'AbortError' });
  if (model === AUTO_MODEL) return chatAuto(arguments[0]);
  // A cloud model runs only with cloud on, the owner's permission for its provider and its key (cloud.js checks
  // all three at this call and throws, sending nothing, when one is missing).
  if (/^cloud:/i.test(String(model))) {
    const { chatCloud } = await import('./cloud.js');
    onStatus?.(null);
    const opts = Array.isArray(retryWaits) || timeoutMs
      ? { ...(Array.isArray(retryWaits) ? { waits: retryWaits } : {}), ...(timeoutMs ? { timeoutMs } : {}) }
      : undefined;
    try {
      const result = await chatCloud({ model, messages: buildMessages(requestedCtx || 128000), tools, signal, onThinking, onContent, onStatus, effort, cacheKey }, opts);
      return { ...result, engine: 'cloud', ctx: requestedCtx || 128000 };
    } catch (err) {
      if (isToolsOnlyError(err)) {
        throw Object.assign(new Error(`${model.replace(/^cloud:[^/]+\//, '')} is a tool-call-only model and cannot reply without tools (it requires a non-empty 'tools' array and only outputs tool calls). Switch this agent to a general chat model in its settings.`), { kind: 'tools_only', cause: err });
      }
      throw err;
    }
  }
  const sampling = { ...samplingFor(model, think), ...(temperature === undefined ? {} : { temperature }) };
  const m = settings.engine === 'llamacpp' ? await findLlamaModel(model) : null;

  if (m) {
    let lease = null;
    const st = llamaServer.status();
    onStatus?.(st.model !== model ? `Loading ${model}…` : st.busy >= st.slots ? 'Waiting for a free GPU slot…' : null);
    // Loading can fail transiently (VRAM still held by a process that is exiting, a port race), so
    // retry with backoff before giving up. Falling back to Ollama only helps for models Ollama has:
    // a GGUF from ./models made one agent fail with "model not found" instead of a clear error.
    let lastErr = null;
    for (const [attempt, wait] of [0, 5000, 15000].entries()) {
      if (wait) {
        onStatus?.(`llama.cpp failed to load ${model}; retrying (${attempt + 1}/3)…`);
        await sleep(wait, signal);
      }
      if (signal?.aborted) throw Object.assign(new Error('Stopped'), { name: 'AbortError' });
      try {
        lease = await llamaServer.acquire(m, { vision, ollamaUrl: OLLAMA_URL });
        break;
      } catch (err) {
        lastErr = err;
      }
    }
    if (!lease) {
      const inOllama = m.source === 'ollama' || (await listOllamaModels().catch(() => [])).some((x) => x.name === model);
      if (!inOllama) throw new Error(`llama.cpp could not load ${model} after 3 attempts: ${lastErr.message.split('\n').slice(0, 3).join(' ')}`);
      onStatus?.(`llama.cpp couldn't load ${model}; using Ollama. (${lastErr.message.split('\n')[0]})`);
    }
    if (lease) {
      try {
        onStatus?.(null);
        if (signal?.aborted) throw Object.assign(new Error('Stopped'), { name: 'AbortError' });
        const ctx = requestedCtx ? Math.min(requestedCtx, lease.ctx) : lease.ctx;
        const messages = buildMessages(ctx);
        // A dropped connection to llama-server ("fetch failed") before any output is transient:
        // retry instead of failing the whole task. Once output has streamed, retrying would duplicate it.
        for (let attempt = 1; ; attempt++) {
          let streamed = false;
          try {
            const result = await chatStreamLlama({
              messages, tools, think, sampling, signal, thinkBudget, format, maxTokens,
              onThinking: (t) => { streamed = true; onThinking?.(t); },
              onContent: (t) => { streamed = true; onContent?.(t); },
            });
            return { ...result, engine: 'llamacpp', ctx };
          } catch (err) {
            if (signal?.aborted || streamed || attempt >= 3 || !transientEngineError(err)) throw err;
            onStatus?.(`${/compute error/i.test(err.message) ? 'llama.cpp hit a compute error' : 'Lost the connection to llama.cpp'}; retrying (${attempt + 1}/3)…`);
            await sleep(2000 * attempt, signal);
            onStatus?.(null);
          }
        }
      } finally {
        lease.release();
      }
    }
  }

  if (settings.engine === 'llamacpp' && !m) {
    // Ollama may not be running or installed when using llama.cpp.
    const ollamaList = await listOllamaModels().catch(() => []);
    if (!ollamaList.some((x) => x.name === model)) {
      // Listing available names is best-effort for the error message.
      const avail = (await listLlamaModels().catch(() => [])).map((x) => x.name).slice(0, 8);
      throw new Error(`Model "${model}" was not found in llama.cpp or Ollama. Available local models: ${avail.join(', ') || '(none)'}.`);
    }
  }
  const ctx = requestedCtx || OLLAMA_DEFAULT_CTX;
  onStatus?.(null);
  const result = await chatStreamOllama({
    model, messages: buildMessages(ctx), tools, think, numCtx: ctx, signal, onThinking, onContent, format,
    options: { temperature: sampling.temperature, top_p: sampling.top_p, top_k: sampling.top_k, presence_penalty: sampling.presence_penalty },
  });
  return { ...result, engine: 'ollama', ctx };
}
