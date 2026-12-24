// llama.cpp engine: discovers GGUF models (Ollama's library + ./models), runs one llama-server
// process with the selected model, and streams OpenAI-style chat completions from it.
//
// Why: on AMD cards without ROCm support (e.g. RX 6650 XT), upstream llama.cpp's Vulkan backend
// with flash attention OFF processes prompts ~5x faster than Ollama's bundled engine.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';
import { Agent as Dispatcher, fetch } from 'undici';
import { stopImatrix } from './expertimatrix.js';
import { isGaming } from './gaming.js';

// Gaming mode model (2026-11-14, the user: "a smart model that can run while small games like hollowbrook are
// running"): while a game runs, the model runs on the CPU only, leaving the graphics card to the game, and
// settings "gamingModel" names the model to use then. Measured with hollowbrook open: Qwen3.6-35B-A3B CPU-only
// wrote 8.4 tok/s and read 141 tok/s; the 9B CPU-only wrote 6.2. Unset: the requested model, CPU-only.
export function gamingModelName(settingsFile = path.join(ROOT, 'data', 'settings.json')) {
  try { return JSON.parse(fs.readFileSync(settingsFile, 'utf8')).gamingModel || ''; } catch { return ''; }
}
// Measured expert placement for a mixture-of-experts model ("moeTuning" in settings: { "<model name>": { "cpuMoe": 34,
// "cacheMib": 2048 } }). More expert layers in RAM plus a GPU cache of the most-used experts (llama.cpp
// --moe-cache-mib) beat the plain split: 2026-11-17, Qwen3.6-35B-A3B on the RX 6650 XT wrote 16.0 tok/s with 29
// layers in RAM and no cache, 18.3 with 34 + 2 GB cache (6.4 GB VRAM), 19.2 with 34 + 2.5 GB (7.0 GB, too close to 8).
export function moeTuningFor(name, settingsFile = path.join(ROOT, 'data', 'settings.json')) {
  try {
    const t = JSON.parse(fs.readFileSync(settingsFile, 'utf8')).moeTuning?.[name];
    const cpuMoe = Math.round(Number(t?.cpuMoe)), cacheMib = Math.round(Number(t?.cacheMib) || 0);
    // DFlash block drafting ("dflash": { "draft": "<draft .gguf>", "nMax": 4 }): needs flash attention. 2026-11-17 on the
    // coder: 18.1 -> 26.1 tok/s writing at short context, 16.6 -> 20.4 at 23K tokens (reading 142 -> 118 tok/s);
    // drafts of 8 or 15 were slower than none. Used only when the draft file exists.
    const d = t?.dflash;
    const dflash = d?.draft && fs.existsSync(String(d.draft)) ? { draft: String(d.draft), nMax: Math.max(1, Math.min(16, Math.round(Number(d.nMax) || 4))) } : null;
    return cpuMoe > 0 ? { cpuMoe, cacheMib: Math.max(0, Math.min(cacheMib, 6144)), dflash } : null;
  } catch { return null; }
}
const gamingNow = () => process.env.AGENT_STUDIO_FORCE_GAMING === '1' || (() => { try { return !!isGaming(); } catch { return false; } })(); // the env var is for tests
import { readGgufInfo, readGgufTensors, templateCapabilities } from './gguf.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PREFERRED_PORT = Number(process.env.AGENT_STUDIO_LLAMA_PORT) || 8088;
let BASE = `http://127.0.0.1:${PREFERRED_PORT}`;
// Extra chat-template settings for the loaded model (set in spawn).
let templateKwargs = {};

// The preferred port if it's free, otherwise any free port. Windows' dynamic port range can start
// as low as 1024, so outgoing connections from other programs may occupy 8088 at any time.
function freePort() {
  const tryPort = (port) => new Promise((resolve) => {
    const srv = net.createServer();
    srv.once('error', () => resolve(null));
    srv.listen(port, '127.0.0.1', () => { const p = srv.address().port; srv.close(() => resolve(p)); });
  });
  return tryPort(PREFERRED_PORT).then((p) => p ?? tryPort(0));
}
const OLLAMA_MODELS = process.env.OLLAMA_MODELS || path.join(os.homedir(), '.ollama', 'models');
const MODELS_DIR = process.env.AGENT_STUDIO_MODELS || path.join(ROOT, 'models');
// Larger contexts slow generation sharply on this class of GPU and small models use them poorly.
// AGENT_STUDIO_MAX_CTX lowers it (also below a cached fit): at 32K on an 8 GB card the server kept ~800 MB
// in shared memory during runs, and a smaller context that stays on the card can be faster overall (ROCm:
// 24K read a 9K prompt 3x faster than 32K, 2026-11-07). An environment setting, so trying sizes changes no code.
const MAX_AUTO_CTX = Number(process.env.AGENT_STUDIO_MAX_CTX) || 32768;
// Where the vision encoder runs: 'auto' (GPU when at least MIN_GPU_VISION_CTX of context per agent
// still fits, otherwise CPU), 'on' (always GPU) or 'off' (always CPU).
// Measured: GPU 2.3 s per screenshot vs CPU 13.9 s; on 8 GB the GPU encoder costs ~16K of context.
const MMPROJ_MODE = process.env.AGENT_STUDIO_MMPROJ_OFFLOAD || 'auto';
const MIN_GPU_VISION_CTX = 16384;
const FIT_CACHE_FILE = path.join(ROOT, 'data', 'fit-cache.json');
const dispatcher = new Dispatcher({ headersTimeout: 0, bodyTimeout: 0 });

export function findServerBinary() {
  const candidates = [
    process.env.AGENT_STUDIO_LLAMA_SERVER,
    path.join(ROOT, 'engine', 'llama.cpp', process.platform === 'win32' ? 'llama-server.exe' : 'llama-server'),
  ].filter(Boolean);
  return candidates.find((p) => fs.existsSync(p)) || null;
}

// A separate engine build for models bigger than RAM, when present (engine/llama.cpp-big): the official
// Vulkan build lacks the GPU top-k mask Qwen3.8-Flash-Next's sparse attention needs (llama.cpp PR #31544,
// open on 2026-11-12), so its prompt reading halves by 8K tokens; a build with it is used for that model
// only, and the other models keep the tested engine.
export function findBigServerBinary() {
  const candidates = [
    process.env.AGENT_STUDIO_BIG_LLAMA_SERVER,
    path.join(ROOT, 'engine', 'llama.cpp-big', process.platform === 'win32' ? 'llama-server.exe' : 'llama-server'),
  ].filter(Boolean);
  return candidates.find((p) => fs.existsSync(p)) || null;
}

// ---- model discovery ---------------------------------------------------------

function ollamaManifests() {
  const root = path.join(OLLAMA_MODELS, 'manifests');
  const out = [];
  const walk = (dir, parts) => {
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (e.isDirectory()) walk(path.join(dir, e.name), [...parts, e.name]);
      else out.push({ file: path.join(dir, e.name), parts: [...parts, e.name] });
    }
  };
  walk(root, []);
  return out.map(({ file, parts }) => ({ file, name: manifestName(parts) }));
}
// parts: [host, namespace, model, tag]; show "library" models without the prefix like Ollama does.
export function manifestName([host, ns, model, tag]) {
  const base = host === 'registry.ollama.ai' && ns === 'library' ? model : `${host === 'registry.ollama.ai' ? '' : `${host}/`}${ns}/${model}`;
  return `${base}:${tag}`;
}

const blobPath = (digest) => path.join(OLLAMA_MODELS, 'blobs', digest.replace(':', '-'));

// ./models plus any folders listed under "modelDirs" in data/settings.json (e.g. a roomier drive).
function modelDirs() {
  let extra = [];
  try { extra = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'settings.json'), 'utf8')).modelDirs || []; } catch { /* no settings yet */ }
  return [MODELS_DIR, ...extra.filter((d) => typeof d === 'string')];
}

// Big models come as a folder of split files ("Name-00001-of-00003.gguf"): Qwen3.8-Flash-Next is three
// parts in A:/AgentStudioModels/qwen3.8-flash-next (2026-11-12). One level of subfolders is scanned.
export function splitPart(file) {
  const m = String(file).match(/^(.+)-(\d{5})-of-(\d{5})\.gguf$/i);
  return m ? { name: m[1], index: Number(m[2]), count: Number(m[3]) } : null;
}
// The MTP draft head for a model in the same folder: "mtp-<family>-<quant>.gguf" whose family starts the
// model's name ("mtp-Qwen3.8-Flash-Next-Q4_K_M" for "Qwen3.8-Flash-Next-REAP256-UD-IQ1_S"). Not "shared"
// heads: they borrow the main model's embeddings, which this engine can't ("token_embd.weight not found").
// Not chat models: vision projectors and speculative-decoding drafts (MTP heads "Qwen3.5-9B-MTP-ONLY-Q4_K_M", DFlash /
// DSpark / EAGLE drafts). 2026-11-17: the DFlash drafts showed up in the model list as if they were chat models.
export function isChatModelFile(f) {
  return !/^mmproj/i.test(f) && !/(?:^|[-_])(?:mtp|dflash2?|dspark|eagle3?|lilicorr)(?:[-_.]|$)/i.test(f);
}

export function draftHead(modelName, files) {
  const heads = files.filter((x) => /^mtp-.+\.gguf$/i.test(x) && !/shared/i.test(x));
  return heads.find((x) => {
    const family = x.replace(/^mtp-/i, '').replace(/-(?:I?Q\d[\w]*|F16|BF16|F32)\.gguf$/i, '').replace(/\.gguf$/i, '');
    return family && String(modelName).toLowerCase().startsWith(family.toLowerCase());
  }) || null;
}
function withSubfolders(dir) {
  try { return [dir, ...fs.readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory() && !e.name.startsWith('.')).map((e) => path.join(dir, e.name))]; } catch { return [dir]; }
}

// A model bigger than most of system RAM can't be copied into memory: it runs mapped from disk, with
// every expert layer in RAM (llama-bench, Qwen3.8-Flash-Next 62 GB on 32 GB + 8 GB VRAM, 2026-11-12:
// all experts on the CPU wrote 4.7 tok/s; 8 expert layers on the GPU with 2048-token batches wrote 4.1
// and read prompts at 18 instead of 30, since each big batch re-streams the paged-out experts).
// What has to stay in memory: tables read row by row from disk on demand (Qwen3.8-Flash-Next's 28.8 GB
// n-gram table, per_layer_token_embd) don't count.
export const residentSize = (model) => model.size - (model.lazyBytes || 0);
// A table read on demand needs the file mapped, and Windows, Ruvo and its browser need ~9 GB of 32 (a 20 GiB MoE still copies in):
// the 320-expert prune (25 GB resident) must not be copied into memory.
export const biggerThanRam = (model, ram = os.totalmem()) => (model.lazyBytes || 0) > 0 || residentSize(model) > ram * 0.65;
// Prompt batch for a big model: 2048 when what must stay resident fits in RAM (the pruned 256-expert model,
// 20.7 GB of 32: a 6,144-token prompt read at 156 tok/s vs 100 at 512, twice each, writing 7.7 vs 8.0;
// 4096 read 129; llama-bench 2026-11-13). The full model pages its experts from disk, and there each big
// batch re-reads them (above: 18 vs 30), so it keeps 512.
export const bigUbatch = (model, ram = os.totalmem()) => (residentSize(model) <= ram * 0.7 ? '2048' : '512');
// Expert layers of a bigger-than-RAM model that fit in the VRAM the rest of it leaves free. With 320 of
// 512 experts (25 GB resident on 32 GB), 6 expert layers on the GPU wrote as fast as none (7.5 vs 7.2
// tok/s) and left 2.5 GB more RAM for Ruvo's browser (2026-11-12).
export function gpuExpertLayers(model, { totalMiB, usedMiB, margin = VRAM_MARGIN_MIB }) {
  const layers = model.blockCount || 48;
  if (!model.expertBytes || totalMiB == null || usedMiB == null) return 0;
  const perLayerMiB = model.expertBytes / layers / 1048576;
  return Math.max(0, Math.min(layers, Math.floor((totalMiB - margin - usedMiB) / perLayerMiB)));
}
// Flash attention stays off on this GPU (slower prompts at depth) except where an architecture needs it:
// Qwen3.8-Flash-Next's sparse attention only runs through the flash-attention path on Vulkan; without
// it each token re-reads the whole context (8K deep: 2.0 tok/s off, 5.4 on; 2026-11-12).
const FLASH_ATTN_ARCHS = /^qwen4exp/;
export function flashAttn(model, env = process.env.AGENT_STUDIO_FLASH_ATTN) {
  return env || (FLASH_ATTN_ARCHS.test(model.architecture || '') ? 'on' : 'off');
}

// Experts per token for a big MoE model ("bigExpertsUsed" in data/settings.json; unset = the model's own).
// Qwen3.8-Flash-Next with 8 of its 10: writing ~30% faster, KL 0.067 / perplexity +5% (measured 2026-11-12);
// the user turned it on 2026-11-13. Returns the --override-kv arguments, or [].
export function expertsUsedArgs(model, settingsFile = path.join(ROOT, 'data', 'settings.json')) {
  let n;
  try { n = Number(JSON.parse(fs.readFileSync(settingsFile, 'utf8')).bigExpertsUsed); } catch { return []; }
  const arch = String(model.architecture || '');
  return n > 0 && Number.isInteger(n) && arch ? ['--override-kv', `${arch}.expert_used_count=int:${n}`] : [];
}

// Bytes of expert weights (ffn_*_exps) and of tables read lazily from disk, from the files' tensor lists.
export async function expertSizes(files) {
  let expertBytes = 0; let lazyBytes = 0;
  try {
    for (const f of files) {
      for (const t of await readGgufTensors(f)) {
        if (/^blk\.\d+\.ffn_(?:gate|up|down|gate_up)_exps\.weight$/.test(t.name)) expertBytes += t.bytes || 0;
        if (/^per_layer_token_embd\./.test(t.name)) lazyBytes += t.bytes || 0;
      }
    }
  } catch { return {}; }
  return { expertBytes, lazyBytes };
}

async function describe(entry) {
  try {
    const info = await readGgufInfo(entry.path);
    const caps = templateCapabilities(info.chatTemplate);
    if (/bert|nomic|clip/.test(info.architecture || '')) return null; // embedding / vision-only
    return {
      ...entry,
      architecture: info.architecture,
      contextLength: info.contextLength,
      blockCount: info.blockCount,
      moe: info.expertCount > 0,
      tools: caps.tools,
      thinking: caps.thinking,
      vision: !!entry.projector,
      size: (entry.parts || [entry.path]).reduce((n, p) => n + fs.statSync(p).size, 0),
      ...(info.expertCount > 0 ? await expertSizes(entry.parts || [entry.path]) : {}),
    };
  } catch {
    return null; // unreadable or not a plain GGUF (some Ollama-only formats)
  }
}

let modelCache = null;
let modelScan = null;

export function cachedLlamaModels() {
  return modelCache;
}

// Returns models runnable by llama-server: [{ name, path, projector, source, tools, thinking, vision, ... }]
// Callers while a scan runs share it: at start-up every saved agent asks (refreshCaps), and with 201
// agents, 201 scans of every model's word lists at once kept the server from starting for 30+ minutes
// (2026-10-29); one scan takes about 2 seconds.
export function listLlamaModels({ refresh = false } = {}) {
  if (modelCache && !refresh) return Promise.resolve(modelCache);
  if (!modelScan) modelScan = scanModels().finally(() => { modelScan = null; });
  return modelScan;
}

async function scanModels() {
  const entries = [];
  for (const { file, name } of ollamaManifests()) {
    try {
      const manifest = JSON.parse(fs.readFileSync(file, 'utf8'));
      const model = manifest.layers?.find((l) => l.mediaType === 'application/vnd.ollama.image.model');
      const proj = manifest.layers?.find((l) => l.mediaType === 'application/vnd.ollama.image.projector');
      if (!model || !fs.existsSync(blobPath(model.digest))) continue;
      entries.push({ name, path: blobPath(model.digest), projector: proj ? blobPath(proj.digest) : null, source: 'ollama' });
    } catch { /* skip malformed manifest */ }
  }
  for (const dir of modelDirs().flatMap(withSubfolders)) {
    let files = [];
    try { files = fs.readdirSync(dir).filter((f) => f.toLowerCase().endsWith('.gguf')); } catch { continue; }
    for (const f of files.filter(isChatModelFile)) {
      const split = splitPart(f);
      if (split && split.index !== 1) continue; // llama-server loads the other parts from the first
      // A matching projector is any mmproj-*.gguf whose name shares the model's base name.
      const name = split ? split.name : f.replace(/\.gguf$/i, '');
      const base = `${name}.gguf`.replace(/-(?:I?Q\d[\w]*|F16|BF16|F32)\.gguf$/i, '').replace(/\.gguf$/i, '');
      const proj = files.find((x) => /^mmproj/i.test(x) && x.toLowerCase().includes(base.toLowerCase()));
      const draft = draftHead(name, files);
      entries.push({ name, path: path.join(dir, f), projector: proj ? path.join(dir, proj) : null, source: 'file',
        ...(split ? { parts: files.filter((x) => splitPart(x)?.name === name).map((x) => path.join(dir, x)) } : {}),
        ...(draft ? { draft: path.join(dir, draft) } : {}) });
    }
  }
  modelCache = (await Promise.all(entries.map(describe))).filter(Boolean);
  return modelCache;
}

// ---- server process ----------------------------------------------------------

function loadFitCache() {
  try { return JSON.parse(fs.readFileSync(FIT_CACHE_FILE, 'utf8')); } catch { return {}; }
}
function saveFitCache(c) {
  fs.mkdirSync(path.dirname(FIT_CACHE_FILE), { recursive: true });
  fs.writeFileSync(FIT_CACHE_FILE, JSON.stringify(c, null, 2));
}

// Measured on an 8 GB RX 6650 XT: speed collapsed at 455 MiB free and was normal at 783 MiB free.
const VRAM_MARGIN_MIB = 650;
// Bigger-than-RAM models: GPU expert layers are a small speed-up, a spill a big slow-down, and the desktop's
// share of the card varies (2.2 GB on 2026-11-12), so they leave more room.
const BIG_VRAM_MARGIN_MIB = 1500;
// llama-server's own memory in shared GPU memory beyond this means part of the model spilled (gpumem.js).
const SPILL_MIB = 1000;
// A model mapped from disk keeps the file pages it read while loading in llama-server's working set, also
// the ~4 GB it copied to the GPU and never reads again (5.5 GB for the 9B: the reason the 9B loads
// unmapped). For a model bigger than RAM that pushed the experts it does read back to disk (2026-11-12:
// 26 GB wanted, 24 GB free, 111 MB left and the prompt stalled). Emptying the working set after loading
// moves those pages to the standby list, where Windows reuses them first; pages in use come back
// from memory without touching the disk.
export const TRIM_COMMAND = (pid) => `Add-Type -Namespace AgentStudio -Name Mem -MemberDefinition '[DllImport("psapi.dll")] public static extern bool EmptyWorkingSet(IntPtr h);'; [AgentStudio.Mem]::EmptyWorkingSet((Get-Process -Id ${Number(pid)}).Handle)`;
function trimWorkingSet(pid) {
  if (process.platform !== 'win32' || !pid) return Promise.resolve(false);
  return new Promise((resolve) => {
    const p = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', TRIM_COMMAND(pid)], { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true });
    let out = '';
    p.stdout.on('data', (d) => (out += d));
    p.on('close', () => resolve(/True/.test(out)));
    p.on('error', () => resolve(false));
  });
}
async function spilledNow() {
  try { const { gpuMemory, spillReport } = await import('./gpumem.js'); return spillReport(await gpuMemory()).spilled; } catch { return 0; }
}
// The GPU's memory from `llama-server --list-devices` ("... (12281 MiB, 11234 MiB free)"), or null.
export const deviceMiB = (out) => Number(String(out).match(/\((\d+) MiB,/)?.[1]) || null;
export const deviceSignature = (out) => {
  const lines = String(out || '')
    .split(/\r?\n/)
    .filter((l) => /^\s*\S+:\s+.+\(\d+\s*MiB/i.test(l))
    .map((l) => l.replace(/\s*,\s*\d+\s*MiB free\b/gi, '').trim());
  return lines.length ? lines.join(' | ') : 'none';
};
export function fitCacheValid(plan, { big = false, device = null } = {}) {
  if (!plan) return false;
  if (big && !plan.big) return false;
  // Auto-recover from a cached CPU-only fallback if a GPU is later installed or its driver changes, while keeping
  // legacy cpuOnly cache entries valid when still running with no GPU.
  if (plan.cpuOnly && device) return plan.device ? plan.device === device : device === 'none';
  if (!plan.cpuOnly && plan.device && device && plan.device !== device) return false;
  return true;
}
// Whether a loaded model leaves the margin free; unknown readings count as fitting.
export const fitsVram = (used, total) => used == null || total == null || used <= total - VRAM_MARGIN_MIB;
let deviceSnapshot;

export function cachedDeviceTotalMiB() {
  return deviceSnapshot?.totalMiB ?? null;
}

async function deviceInfo() {
  if (deviceSnapshot !== undefined) return deviceSnapshot;
  const bin = findServerBinary();
  deviceSnapshot = await new Promise((resolve) => {
    const p = spawn(bin, ['--list-devices'], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    let out = '';
    p.stdout.on('data', (d) => (out += d));
    p.stderr.on('data', (d) => (out += d));
    p.on('close', () => resolve({ totalMiB: deviceMiB(out), signature: deviceSignature(out) }));
    p.on('error', () => resolve({ totalMiB: null, signature: 'none' }));
  });
  return deviceSnapshot;
}

async function deviceTotalMiB() {
  return (await deviceInfo()).totalMiB;
}

// Linux: AMD cards report VRAM in use in sysfs (bytes); NVIDIA through nvidia-smi (MiB). The busiest card counts.
// AGENT_STUDIO_DRM_DIR points tests at a stand-in for /sys/class/drm.
export function linuxDrmUsedMiB(dir = process.env.AGENT_STUDIO_DRM_DIR || '/sys/class/drm') {
  let best = null;
  let cards = [];
  try { cards = fs.readdirSync(dir).filter((d) => /^card\d+$/.test(d)); } catch { return null; }
  for (const c of cards) {
    try { const b = Number(fs.readFileSync(path.join(dir, c, 'device', 'mem_info_vram_used'), 'utf8').trim()); if (b > 0) best = Math.max(best || 0, Math.round(b / 1048576)); } catch { /* not an AMD card */ }
  }
  return best;
}
function linuxUsedMiB() {
  const drm = linuxDrmUsedMiB();
  if (drm != null) return Promise.resolve(drm);
  return new Promise((resolve) => {
    const p = spawn('nvidia-smi', ['--query-gpu=memory.used', '--format=csv,noheader,nounits'], { stdio: ['ignore', 'pipe', 'ignore'] });
    let out = '';
    p.stdout.on('data', (d) => (out += d));
    p.on('close', () => { const v = String(out).split(/\r?\n/).map(Number).filter((n) => Number.isFinite(n) && n > 0); resolve(v.length ? Math.max(...v) : null); });
    p.on('error', () => resolve(null));
  });
}

// Dedicated VRAM in use on the busiest GPU (Windows performance counters; sysfs or nvidia-smi on Linux), in MiB.
function dedicatedUsedMiB() {
  if (process.platform === 'linux') return linuxUsedMiB();
  if (process.platform !== 'win32') return Promise.resolve(null);
  return new Promise((resolve) => {
    const cmd = "(Get-Counter '\\GPU Adapter Memory(*)\\Dedicated Usage').CounterSamples | Measure-Object CookedValue -Maximum | ForEach-Object Maximum";
    const p = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', cmd], { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true });
    let out = '';
    p.stdout.on('data', (d) => (out += d));
    p.on('close', () => {
      const bytes = Number(out.trim());
      resolve(Number.isFinite(bytes) && bytes > 0 ? Math.round(bytes / 1048576) : null);
    });
    p.on('error', () => resolve(null));
  });
}

async function unloadOllama(ollamaUrl) {
  // Free VRAM held by Ollama (OLLAMA_KEEP_ALIVE=-1 keeps models resident forever).
  try {
    const { models = [] } = await (await fetch(`${ollamaUrl}/api/ps`, { signal: AbortSignal.timeout(3000) })).json();
    await Promise.all(models.map((m) => fetch(`${ollamaUrl}/api/generate`, {
      method: 'POST', body: JSON.stringify({ model: m.name, keep_alive: 0 }), signal: AbortSignal.timeout(15000),
    }).catch(() => {})));
    if (models.length) await new Promise((r) => setTimeout(r, 1500));
  } catch { /* Ollama not running */ }
}

// A 1280x800 PNG with some structure, used to make the vision encoder allocate its GPU buffers
// (they are allocated lazily on the first image) before VRAM is measured.
function warmupPng() {
  const w = 1280, h = 800;
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) {
    const row = y * (w * 3 + 1);
    for (let x = 0; x < w; x++) {
      const v = ((x >> 5) + (y >> 5)) % 2 ? 230 : 40;
      raw[row + 1 + x * 3] = v; raw[row + 2 + x * 3] = (x * 255) / w; raw[row + 3 + x * 3] = (y * 255) / h;
    }
  }
  const chunk = (type, data) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type), data]);
    const crc = Buffer.alloc(4); crc.writeUInt32BE(zlib.crc32(td));
    return Buffer.concat([len, td, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]).toString('base64');
}

// Runs one llama-server and schedules requests onto its slots. With N slots, up to N agents
// generate at once (generation is memory-bandwidth bound, so 2 concurrent streams measured 1.5x
// the total throughput of 1); each slot gets 1/N of the context. Switching models waits until
// every in-flight request on the current model has finished.
class LlamaServer {
  constructor() {
    this.proc = null;
    this.key = null; // `${model}|${vision}`
    this.ctx = null; // per-slot context
    this.gpuVision = false;
    this.slots = 1;
    this.active = 0;
    this.waiters = [];
    this.switching = false;
    this.log = [];
    this.listeners = new Set();
    // Unload after this long with no requests (0 = keep loaded). An idle model still holds ~4-5 GB of
    // VRAM and ~4 GB of RAM; reloading takes ~20 s (the fitted context is cached).
    this.unloadAfterMs = 30 * 60 * 1000;
    this.lastUsed = Date.now();
    setInterval(() => {
      if (!this.proc || this.active || this.waiters.length || this.switching || !this.unloadAfterMs) return;
      if (Date.now() - this.lastUsed < this.unloadAfterMs) return;
      this.stop().then(() => this.emit({ unloaded: true }));
    }, 60 * 1000).unref();
  }

  status() {
    return {
      running: !!this.proc, model: this.key?.split('|')[0] || null, ctx: this.ctx,
      vision: this.key?.endsWith('|1') || false, gpuVision: this.gpuVision,
      slots: this.slots, busy: this.active, queued: this.waiters.length,
      unloadAfterMin: Math.round(this.unloadAfterMs / 60000),
    };
  }

  onStatus(fn) { this.listeners.add(fn); }
  emit(extra = {}) { for (const fn of this.listeners) fn({ ...this.status(), ...extra }); }

  setSlots(n) {
    this.slots = Math.max(1, Math.min(4, Number(n) || 1));
    // Takes effect on the next model load; restart now if nothing is running on it.
    if (this.proc && this.active === 0) this.stop();
    this.emit();
  }

  // Waits for a free slot running `model` (loading it if needed). Resolves to
  // { ctx, release() }; always call release() when the request is done.
  acquire(model, { vision = false, ollamaUrl }) {
    vision = vision && !!model.projector;
    return new Promise((resolve, reject) => {
      this.waiters.push({ model, vision, ollamaUrl, key: `${model.name}|${vision ? 1 : 0}`, resolve, reject });
      this.pump();
    });
  }

  setUnloadAfter(minutes) {
    this.unloadAfterMs = Math.max(0, Number(minutes) || 0) * 60000;
    this.lastUsed = Date.now();
    this.emit();
  }

  release() {
    this.lastUsed = Date.now();
    this.active = Math.max(0, this.active - 1);
    this.emit();
    this.pump();
  }

  pump() {
    if (this.switching) return;
    while (this.waiters.length) {
      const w = this.waiters[0];
      // A game started or stopped since the load: switch modes between requests (never mid-request).
      if (this.proc && this.key === w.key && !!this.cpuOnly === gamingNow()) {
        if (this.active >= this.slots) return;
        this.waiters.shift();
        this.active++;
        this.emit();
        w.resolve({ ctx: this.ctx, release: () => this.release() });
        continue;
      }
      if (this.active > 0) return; // different model wanted: let current requests finish first
      this.switching = true;
      this.load(w.model, w.vision, w.ollamaUrl)
        .catch((err) => {
          // Fail everyone waiting for this model; others keep their place in line.
          for (const x of this.waiters.filter((x) => x.key === w.key)) x.reject(err);
          this.waiters = this.waiters.filter((x) => x.key !== w.key);
        })
        .finally(() => {
          this.switching = false;
          this.pump();
        });
      return;
    }
  }

  async stop() {
    if (!this.proc) return;
    const p = this.proc;
    this.proc = null;
    this.key = null;
    this.ctx = null;
    this.gpuVision = false;
    p.kill();
    await new Promise((r) => { p.once('exit', r); setTimeout(r, 5000); });
    this.emit();
  }

  // Starts llama-server. `ctx` is the total context, shared equally by the slots.
  // Returns the per-slot context.
  // `cpuMoe`: for mixture-of-experts models, how many layers keep their expert weights in system RAM.
  async spawn(model, { ctx, vision, gpuVision, cpuMoe, noDraft = false, cpuOnly = false, noDevices = false }) {
    const draft = noDraft ? null : model.draft;
    // A measured DFlash draft for this model (moeTuningFor), with its experts split between GPU and RAM; not when CPU-only.
    const dflashCfg = cpuMoe && !cpuOnly && !noDraft ? moeTuningFor(model.name)?.dflash || null : null;
    const big = biggerThanRam(model);
    const bin = (big && findBigServerBinary()) || findServerBinary();
    if (!bin) throw new Error('llama-server not found. Run: npm run setup-engine');
    const port = await freePort();
    if (!port) throw new Error('No free local port for llama-server.');
    BASE = `http://127.0.0.1:${port}`;
    // A model that writes ~5 tok/s spends minutes per step at its default (maximum) reasoning effort.
    // So does any model on the CPU only (gaming mode: Qwen3.6-35B-A3B at ~8 tok/s took ~3 minutes a step thinking
    // up to 1,536 tokens, and c-fix-bug used its whole 12 minutes in 4 steps, 2026-11-14).
    templateKwargs = big || cpuOnly ? { reasoning_effort: 'low' } : {};
    const args = [
      '-m', model.path, '--host', '127.0.0.1', '--port', String(port),
      '--jinja', '--no-webui', '-np', String(this.slots),
      // Flash attention on Vulkan/RDNA2 makes prompt processing 5-10x slower at depth (see flashAttn).
      '-fa', dflashCfg ? 'on' : flashAttn(model),
      // Dense models: a 256-token micro-batch halves the compute buffer (~300 MB at 32K ctx). llama-bench
      // at 8K context read prompts twice as fast at 512, but in real 32K-context runs 512 spilled ~1 GB
      // into shared memory (8 GB card) and writing fell from 25 to 14 tok/s with no faster reading
      // (goal-4, browse-hard-6, 2026-10-31). MoE models with experts in RAM: large batches matter,
      // because each batch streams the RAM-resident experts to the GPU once (measured 106 -> 370 tok/s
      // prompt reading). AGENT_STUDIO_UBATCH overrides for dense models.
      ...(big ? ['-ub', bigUbatch(model), '-b', '2048'] : cpuMoe ? ['-ub', '2048', '-b', '4096'] : ['-ub', process.env.AGENT_STUDIO_UBATCH || '256']),
      '-c', String(ctx), '-ngl', cpuOnly ? '0' : '99',
      // No usable GPU: hide every device, or llama.cpp measures the context against a listed GPU's memory instead of
      // RAM. On Fedora under WSL (Dozen listing the card) it accepted 16K on the CPU and was killed for memory
      // twice, 2026-12-04. Gaming mode keeps the GPU for prompt reading, so only the fit's CPU runs set this.
      ...(noDevices ? ['--device', 'none'] : []),
      ...(cpuMoe && !cpuOnly ? (() => {
        const tuned = moeTuningFor(model.name);
        return tuned ? ['--n-cpu-moe', String(tuned.cpuMoe), ...(tuned.cacheMib ? ['--moe-cache-mib', String(tuned.cacheMib)] : [])] : ['--n-cpu-moe', String(cpuMoe)];
      })() : []),
      // A model writing ~7 tok/s spent 2-3.5 minutes thinking per step at 1,536 (Qwen3.8-Flash-Next, 2026-11-12).
      '--reasoning-budget', process.env.AGENT_STUDIO_REASONING_BUDGET || (big || cpuOnly ? '512' : '1536'),
      ...(big ? expertsUsedArgs(model) : []),
      // Speculative decoding from n-grams already in the context: no extra model or VRAM. Agents copy
      // a lot (tool calls carrying given content, file rewrites), measured 1.8-2.6x faster there and
      // unchanged for fresh code or prose. (A 0.8B draft model was 2-3x *slower* on Qwen3.5.)
      // With a matching MTP draft head the model also guesses 3 tokens ahead and checks them in one pass
      // (output unchanged): Qwen3.8-Flash-Next 256 experts wrote 11.1 tok/s vs 7.65 (2 ahead 10.1, 4 ahead
      // 10.2), and n-gram drafting alongside cost nothing (2026-11-12).
      // Its experts stay in RAM: the whole head on the GPU at 32K context spilled 1.9 GB into shared memory
      // (the desktop holds 2.2 GB of the card) and a real task's first prompt crawled (2026-11-12).
      '--spec-type', dflashCfg ? 'draft-dflash' : draft ? `draft-mtp,${process.env.AGENT_STUDIO_SPEC || 'ngram-mod'}` : process.env.AGENT_STUDIO_SPEC || 'ngram-mod',
      ...(dflashCfg ? ['-md', dflashCfg.draft, '-ngld', '99', '--spec-draft-n-max', String(dflashCfg.nMax)] : draft ? ['-md', draft, '--spec-draft-n-max', '3', '-ngld', '99', '--cpu-moe-draft'] : []),
      // RAM (measured on 32 GB with the 9B fully on the GPU): mapping the model file kept 5.5 GB resident
      // for nothing; loading it without the mapping leaves ~1 GB, same speed, faster load. The host
      // prompt cache (default up to 8 GB) is what makes returning to an agent after its self-check
      // take 4 s instead of re-reading 20K tokens for ~90 s; ~330 MB per 20K-token conversation, so
      // 2 GB keeps about six. Together: 13+ GB worst case down to ~3 GB.
      // A model bigger than RAM must stay mapped: copied in, it would exhaust memory.
      '--load-mode', big ? 'mmap' : process.env.AGENT_STUDIO_LOAD_MODE || 'none',
      '--cache-ram', process.env.AGENT_STUDIO_CACHE_RAM || '2048',
    ];
    if (vision && model.projector) {
      args.push('--mmproj', model.projector, '--image-max-tokens', '576');
      if (!gpuVision) args.push('--no-mmproj-offload');
    } else {
      args.push('--no-mmproj');
    }
    this.log = [];
    // Big MoE models log which experts each token uses (engine/llama.cpp-big's patched CPU backend reads this;
    // other engines ignore it). See experts.js.
    const env = big ? { ...process.env, GGML_MOE_ROUTE_LOG: path.join(ROOT, 'data', 'expert-route.bin') } : offloadEnv(process.env, !!cpuMoe && !cpuOnly);
    const proc = spawn(bin, args, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, env });
    const onData = (d) => {
      for (const line of d.toString().split(/\r?\n/)) if (line.trim()) this.log.push(line);
      if (this.log.length > 400) this.log.splice(0, this.log.length - 400);
    };
    proc.stdout.on('data', onData);
    proc.stderr.on('data', onData);
    let exited = false;
    proc.on('exit', () => {
      exited = true;
      if (this.proc === proc) { this.proc = null; this.key = null; this.ctx = null; this.emit(); }
    });
    this.proc = proc;

    const deadline = Date.now() + 240000;
    while (Date.now() < deadline) {
      if (exited) {
        const libs = this.log.some((l) => /error while loading shared libraries/i.test(l)) ? '\nThe engine is missing system libraries: run `npm run setup-engine`, which says what to install.' : '';
        throw new Error(`llama-server exited while loading ${model.name}:\n${this.log.filter((l) => /error|fail|unsupported|unknown/i.test(l)).slice(-6).join('\n') || this.log.slice(-6).join('\n')}${libs}`);
      }
      try {
        const h = await fetch(`${BASE}/health`, { signal: AbortSignal.timeout(2000) });
        if (h.ok) break;
      } catch { /* still loading */ }
      await new Promise((r) => setTimeout(r, 500));
    }
    if (big) this.trimmed = await trimWorkingSet(proc.pid);
    const props = await (await fetch(`${BASE}/props`)).json();
    return props.default_generation_settings?.n_ctx || Math.floor(ctx / this.slots);
  }

  async load(model, vision, ollamaUrl) {
    stopImatrix(); // the idle expert-count pass (expertimatrix.js) gives way to real work at once
    await this.stop();
    await unloadOllama(ollamaUrl);
    const requestedKey = `${model.name}|${vision ? 1 : 0}`;
    if (gamingNow()) {
      const name = gamingModelName();
      const swap = name && name !== model.name ? (await listLlamaModels()).find((m) => m.name === name) : null;
      const use = swap || model;
      this.emit({ loading: use.name });
      this.ctx = await this.spawn(use, { ctx: MAX_AUTO_CTX * this.slots, vision: false, cpuOnly: true, noDraft: true });
      this.ctx = MAX_AUTO_CTX;
      this.cpuOnly = true;
      this.gpuVision = false;
      this.key = requestedKey; // agents asked for their model; gaming mode serves it with the gaming model
      this.emit();
      return;
    }
    this.cpuOnly = false;
    this.emit({ loading: model.name });
    const fit = loadFitCache();
    const cacheKey = `${model.path}|${vision ? 1 : 0}|np${this.slots}`;
    const big = biggerThanRam(model);
    const dev = await deviceInfo();
    let plan = fit[cacheKey];
    if (!fitCacheValid(plan, { big, device: dev.signature })) plan = null;
    if (plan && !plan.cpuMoe && plan.ctx > MAX_AUTO_CTX * this.slots) plan = { ...plan, ctx: MAX_AUTO_CTX * this.slots };
    if (plan) {
      this.ctx = await this.spawn(model, { ctx: plan.ctx, vision, gpuVision: plan.gpuVision, cpuMoe: plan.cpuMoe, noDraft: !!plan.noDraft, cpuOnly: !!plan.cpuOnly, noDevices: !!plan.cpuOnly });
      // 2026-11-15 real-ai-rumors: the 9B's saved fit (32K) was measured with more video memory free; with a browser
      // holding ~450 MB, 1.1 GB of it sat in system RAM, steps took ~2.4 minutes and the task timed out. If a
      // warmed-up load spills, this load (not the saved fit) gets a smaller context, down to 16K, until it fits.
      if (!big && !plan.cpuMoe && !plan.cpuOnly) {
        let ctx = plan.ctx;
        await this.warmUpBatch(256).catch(() => {});
        while ((await spilledNow()) >= SPILL_MIB && ctx > 16384 * this.slots) {
          ctx = Math.max(16384 * this.slots, Math.round(ctx * 0.75 / 1024) * 1024);
          await this.stop();
          this.ctx = await this.spawn(model, { ctx, vision, gpuVision: plan.gpuVision, noDraft: !!plan.noDraft });
          await this.warmUpBatch(256).catch(() => {});
        }
      }
    } else {
      plan = big ? await this.fitBig(model) : await this.fit(model, vision);
      this.ctx = plan.perSlot;
      fit[cacheKey] = { ctx: plan.ctx, gpuVision: plan.gpuVision, device: dev.signature, ...(plan.cpuMoe ? { cpuMoe: plan.cpuMoe } : {}), ...(big ? { big: true } : {}), ...(plan.noDraft ? { noDraft: true } : {}), ...(plan.cpuOnly ? { cpuOnly: true } : {}) };
      saveFitCache(fit);
    }
    this.gpuVision = !!plan.gpuVision;
    this.key = `${model.name}|${vision ? 1 : 0}`;
    this.emit();
  }

  // A model bigger than RAM: one load with every expert layer in RAM (mapped from disk), warmed up with a
  // full prompt batch, measures what the rest of the model uses on the GPU; expert layers then fill the
  // free VRAM (gpuExpertLayers), which leaves that much more RAM. Checked the same way after a warm-up:
  // the first fit (2026-11-12) measured before any prompt, and on the first real prompt the buffers grew
  // and 1.4 GB spilled into shared memory (the desktop held 2.2 GB of the card); the prompt then crawled.
  // No context search: its attention is small at 32K.
  async fitBig(model, { spilledMiB = spilledNow } = {}) {
    const layers = model.blockCount || 48;
    const ctx = Math.min(MAX_AUTO_CTX * this.slots, model.contextLength || Infinity);
    let noDraft = false;
    this.emit({ loading: `${model.name} (bigger than RAM: experts read from disk as needed)` });
    let perSlot = await this.spawn(model, { ctx, vision: false, gpuVision: false, cpuMoe: layers });
    await this.warmUpBatch(Number(bigUbatch(model)));
    // A draft head that pushes the model into shared memory costs more than it gains: prompts (the slow
    // part) read through PCIe. Reload without it (2026-11-12: 1.1-1.9 GB spilled, drafting gained 13%).
    if (model.draft && (await spilledMiB()) >= SPILL_MIB) {
      await this.stop();
      noDraft = true;
      this.emit({ loading: `${model.name} (without its draft head: not enough video memory)` });
      perSlot = await this.spawn(model, { ctx, vision: false, gpuVision: false, cpuMoe: layers, noDraft });
      await this.warmUpBatch(Number(bigUbatch(model)));
    }
    const allInRam = { ctx, gpuVision: false, cpuMoe: layers, ...(noDraft ? { noDraft } : {}) };
    const totalMiB = await deviceTotalMiB();
    const onGpu = gpuExpertLayers(model, { totalMiB, usedMiB: await dedicatedUsedMiB(), margin: BIG_VRAM_MARGIN_MIB });
    if (!onGpu) return { ...allInRam, perSlot };
    await this.stop();
    this.emit({ loading: `${model.name} (${onGpu} of ${layers} expert layers on the GPU)` });
    const ps = await this.spawn(model, { ctx, vision: false, gpuVision: false, cpuMoe: layers - onGpu, noDraft });
    await this.warmUpBatch(Number(bigUbatch(model)));
    if (fitsVram(await dedicatedUsedMiB(), totalMiB) && (await spilledMiB()) < SPILL_MIB) return { ...allInRam, cpuMoe: layers - onGpu, perSlot: ps };
    await this.stop(); // the estimate was off: back to every expert layer in RAM
    return { ...allInRam, perSlot: await this.spawn(model, { ctx, vision: false, gpuVision: false, cpuMoe: layers, noDraft }) };
  }

  // One full prompt batch (the size the model runs with, see bigUbatch), so the compute buffers are as big
  // as in real use before measuring.
  async warmUpBatch(tokens = 512) {
    await fetch(`${BASE}/completion`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ prompt: 'one two three four five six seven eight '.repeat(Math.ceil(tokens / 8) + 6), n_predict: 1, cache_prompt: false }),
      dispatcher,
    }).then((r) => r.text()).catch(() => {});
  }

  // Finds the largest total context that stays in dedicated VRAM, trying the vision encoder on the
  // GPU first when that still leaves enough context per agent. On Windows, overflowing VRAM doesn't
  // fail: the driver silently pages to system RAM and speed drops ~3x, so we measure actual usage
  // (after a warm-up image, since the encoder allocates its buffers lazily) instead of estimating.
  // Mixture-of-experts models bigger than VRAM: attention and shared weights stay on the GPU and the
  // expert weights of the first N layers live in system RAM. Only a few experts run per token, so
  // this works far better than splitting a dense model. Fits context first, then moves as many
  // expert layers to the GPU as the remaining VRAM allows (each one speeds up generation).
  async fitMoe(model, vision) {
    const total = await deviceTotalMiB();
    const layers = model.blockCount || 48;
    const sizes = [32768, 24576, 16384, 8192].filter((c) => c <= Math.min(MAX_AUTO_CTX * this.slots, model.contextLength || Infinity));
    const budget = (used) => (total == null || used == null ? Infinity : total - VRAM_MARGIN_MIB - used);
    for (const ctx of sizes) {
      this.emit({ loading: `${model.name} (testing ${ctx / 1024}K context, experts in RAM)` });
      const perSlot = await this.spawn(model, { ctx, vision, gpuVision: false, cpuMoe: layers });
      const free = budget(await dedicatedUsedMiB());
      if (free < 0) { await this.stop(); continue; }
      // Expert weights are nearly the whole file; spread evenly across layers.
      const perLayerMiB = (model.size * 0.92) / layers / 1048576;
      let cpuMoe = Math.max(0, layers - Math.floor(free / perLayerMiB));
      if (cpuMoe === layers) return { ctx, gpuVision: false, cpuMoe, perSlot };
      await this.stop();
      for (;;) {
        this.emit({ loading: `${model.name} (testing ${layers - cpuMoe} of ${layers} expert layers on GPU)` });
        const ps = await this.spawn(model, { ctx, vision, gpuVision: false, cpuMoe });
        if (budget(await dedicatedUsedMiB()) >= 0 || cpuMoe >= layers) return { ctx, gpuVision: false, cpuMoe, perSlot: ps };
        await this.stop();
        cpuMoe = Math.min(layers, cpuMoe + 2);
      }
    }
    throw new Error('Could not fit the model in VRAM');
  }

  async fit(model, vision) {
    const total = await deviceTotalMiB();
    if (model.moe && total != null && model.size / 1048576 > total - VRAM_MARGIN_MIB - 1024) return this.fitMoe(model, vision);
    const max = Math.min(MAX_AUTO_CTX * this.slots, model.contextLength || Infinity);
    const sizes = [65536, 49152, 32768, 24576, 16384, 12288, 8192, 4096].filter((c) => c <= max && c / this.slots >= 2048);
    // No GPU llama.cpp can use (a PC without one, WSL, a server): run on the CPU, and the largest context that fits in
    // RAM wins (2026-12-04: on a GPU-less Linux box every load asked for 32K on the GPU and failed three times).
    const cpuOnly = total == null;
    const attempts = [];
    if (vision && MMPROJ_MODE !== 'off' && !cpuOnly) {
      const gpuSizes = MMPROJ_MODE === 'on' ? sizes : sizes.filter((c) => c / this.slots >= MIN_GPU_VISION_CTX);
      attempts.push(...gpuSizes.map((ctx) => ({ ctx, gpuVision: true })));
    }
    if (!vision || MMPROJ_MODE !== 'on' || cpuOnly) attempts.push(...sizes.map((ctx) => ({ ctx, gpuVision: false })));

    for (const [i, a] of attempts.entries()) {
      const onCpu = cpuOnly || a.cpuOnly;
      this.emit({ loading: `${model.name} (testing ${a.ctx / 1024}K context${cpuOnly ? ' on the CPU: no GPU found' : a.cpuOnly ? ' on the CPU: the GPU driver failed to load it' : ''}${vision ? `, vision on ${a.gpuVision ? 'GPU' : 'CPU'}` : ''})` });
      let perSlot;
      try {
        perSlot = await this.spawn(model, { ctx: a.ctx, vision, gpuVision: a.gpuVision, cpuOnly: onCpu, noDevices: onCpu });
      } catch (e) {
        const msg = String(e?.message);
        // Too big for the memory at this context: try the next smaller one (the last size reports the error).
        // A smaller context can't fix missing libraries: no point trying every size.
        if (i < attempts.length - 1 && /fit params|unable to fit|out of memory|failed to allocate|alloc.*fail|exited while loading/i.test(msg) && !/missing system libraries/.test(msg)) { await this.stop(); continue; }
        // A GPU that is listed but crashes the engine at every size, with no memory error (a driver for testing only,
        // such as Mesa's Dozen under WSL, 2026-12-04): the CPU still runs the model, from the largest context down.
        const crashed = /exited while loading/i.test(msg) && !/fit params|unable to fit|out of memory|failed to allocate|alloc.*fail|missing system libraries/i.test(msg);
        if (crashed && !onCpu) { await this.stop(); attempts.push(...sizes.map((ctx) => ({ ctx, gpuVision: false, cpuOnly: true }))); continue; }
        throw e;
      }
      if (vision && a.gpuVision) await this.warmUpVision();
      const last = i === attempts.length - 1;
      if (onCpu) return { ...a, cpuOnly: true, perSlot }; // on the CPU: no video memory to check; remembered for later loads
      const used = await dedicatedUsedMiB();
      if (fitsVram(used, total) || last) return { ...a, perSlot };
      await this.stop();
    }
    throw new Error('Could not fit the model in VRAM');
  }

  async warmUpVision() {
    await fetch(`${BASE}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        messages: [{ role: 'user', content: [{ type: 'text', text: 'OK?' }, { type: 'image_url', image_url: { url: `data:image/png;base64,${warmupPng()}` } }] }],
        max_tokens: 1,
        chat_template_kwargs: { enable_thinking: false },
      }),
      dispatcher,
    }).then((r) => r.text()).catch(() => {});
  }
}
export const llamaServer = new LlamaServer();

// If Ruvo was killed abruptly (e.g. its console window closed), its llama-server child
// survives and keeps holding VRAM and the port. Clean those up at startup (only our binary).
export async function killOrphanedServers() {
  const bin = findServerBinary();
  if (!bin) return 0;
  if (process.platform === 'linux') {
    // Our own binary only: /proc/<pid>/exe points at it.
    let n = 0;
    let pids = [];
    try { pids = fs.readdirSync('/proc').filter((d) => /^\d+$/.test(d)); } catch { return 0; }
    for (const pid of pids) {
      try { if (fs.readlinkSync(`/proc/${pid}/exe`) === path.resolve(bin) && Number(pid) !== process.pid) { process.kill(Number(pid)); n++; } } catch { /* gone or not ours */ }
    }
    return n;
  }
  if (process.platform !== 'win32') return 0;
  const script = `$b = '${bin.replace(/'/g, "''")}'; $n = 0; Get-CimInstance Win32_Process -Filter "Name='llama-server.exe'" | Where-Object { $_.ExecutablePath -eq $b } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force; $n++ }; $n`;
  return new Promise((resolve) => {
    const p = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true });
    let out = '';
    p.stdout.on('data', (d) => (out += d));
    p.on('close', () => resolve(Number(out.trim()) || 0));
    p.on('error', () => resolve(0));
  });
}

// ---- chat ---------------------------------------------------------------------

// Converts our (Ollama-shaped) history to OpenAI chat format. Tool-call ids are derived from
// positions so the rendered prompt is identical between steps (keeps the prompt cache warm).
// Ruvo's own notes during a task ("[Ruvo] ...", fact checks, self-checks) go as a
// <tool_response>: Qwen's template drops the reasoning of every assistant turn before the last user
// query, so a plain note changed the prompt right after the task and the engine re-read all of it
// (a hybrid model can't reuse part of a cache): 15-27K tokens, 2-4 minutes, in 8 of 16 browse-hard-9
// tasks, and in all four that timed out (2026-11-01). Wrapped, the template counts it with the tool
// results, so the prompt only grows. The user's own messages stay queries.
const HARNESS_NOTE = /^\[Ruvo\b/;
const isQuery = (m) => m.role === 'user' && !(typeof m.content === 'string' && (HARNESS_NOTE.test(m.content) || m.content.startsWith('<tool_response>')));
// 2026-11-08: keep generated bytes intact when the display answer is cleaned/reordered. A correction
// is new information, so append it instead of rewriting the cached assistant turn. Both versions stay.
export function modelCorrection(m) {
  return m.role === 'assistant' && !m.tool_calls?.length && typeof m.modelContent === 'string' && m.modelContent !== m.content
    ? `<tool_response>\n[Ruvo] The answer above was corrected for display. Use this corrected version when continuing:\n${m.content}\n</tool_response>` : '';
}
// Half an emoji (a lone UTF-16 surrogate, left where a page's text was cut) makes strict APIs reject the whole request:
// a job agent got ChatGPT's bare "400 Bad Request" on every step from one research result (2026-11-23). Replaced with
// U+FFFD in everything sent; whole emoji are untouched.
const LONE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;
export const fixText = (s) => (typeof s === 'string' ? s.replace(LONE, '�') : s);
const fixDeep = (v) => (typeof v === 'string' ? fixText(v) : Array.isArray(v) ? v.map(fixDeep) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, fixDeep(x)])) : v);
export function toOpenAI(messages) {
  return toOpenAIRaw(fixDeep(messages));
}
function toOpenAIRaw(messages) {
  const out = [];
  let pendingIds = [];
  messages.forEach((stored, i) => {
    const correction = modelCorrection(stored);
    const m = correction ? { ...stored, content: stored.modelContent } : stored;
    if (m.role === 'assistant' && m.tool_calls?.length) {
      pendingIds = m.tool_calls.map((_, j) => `call_${i}_${j}`);
      out.push({
        role: 'assistant',
        content: m.content || '',
        ...(m.thinking ? { reasoning_content: m.thinking } : {}),
        tool_calls: m.tool_calls.map((c, j) => ({
          id: pendingIds[j],
          type: 'function',
          function: { name: c.function.name, arguments: JSON.stringify(c.function.arguments ?? {}) },
          // Gemini's thought signature, sent back as received (without it the next step is refused, 2026-11-20).
          ...(c.extra_content ? { extra_content: c.extra_content } : {}),
        })),
      });
    } else if (m.role === 'tool') {
      const content = m.images?.length
        ? [{ type: 'text', text: m.content }, ...m.images.map((img) => ({ type: 'image_url', image_url: { url: `data:image/jpeg;base64,${img}` } }))]
        : m.content;
      out.push({ role: 'tool', tool_call_id: pendingIds.shift() || `call_${i}`, content });
    } else if (m.images?.length) {
      out.push({
        role: m.role,
        content: [
          { type: 'text', text: m.content || '' },
          ...m.images.map((img) => ({ type: 'image_url', image_url: { url: img.startsWith('data:') ? img : `data:image/jpeg;base64,${img}` } })),
        ],
      });
    } else if (m.role === 'user' && HARNESS_NOTE.test(m.content || '') && out.some(isQuery)) {
      out.push({ role: 'user', content: `<tool_response>\n${m.content}\n</tool_response>` });
    } else {
      out.push({ role: m.role, content: m.content ?? '', ...(m.role === 'assistant' && m.thinking ? { reasoning_content: m.thinking } : {}) });
    }
    if (correction) out.push({ role: 'user', content: correction });
  });
  return out;
}

// The top-level "key": value pairs of a tool call's arguments as written so far (possibly cut off),
// in order: [{ key, value }], value being the raw JSON text of a complete value.
export function argPairs(raw) {
  const s = String(raw || '');
  const pairs = [];
  let i = s.indexOf('{');
  if (i < 0) return pairs;
  i++;
  for (;;) {
    while (i < s.length && /[\s,]/.test(s[i])) i++;
    if (s[i] !== '"') return pairs;
    const key = s.slice(i).match(/^"((?:[^"\\]|\\.)*)"\s*:\s*/);
    if (!key) return pairs;
    i += key[0].length;
    // The value runs to the next comma or closing brace outside strings and brackets.
    let depth = 0;
    let inStr = false;
    let j = i;
    for (; j < s.length; j++) {
      const ch = s[j];
      if (inStr) { if (ch === '\\') j++; else if (ch === '"') inStr = false; continue; }
      if (ch === '"') inStr = true;
      else if (ch === '{' || ch === '[') depth++;
      else if (ch === '}' || ch === ']') { if (depth === 0) break; depth--; } else if (ch === ',' && depth === 0) break;
    }
    if (j >= s.length) return pairs; // cut off mid-value
    pairs.push({ key: key[1], value: s.slice(i, j).trim() });
    if (s[j] === '}') return pairs;
    i = j + 1;
  }
}

// A runaway tool call: the model writing the same keys over and over ("flight_lands", "flight_leaves",
// "flight_lands"... 13,000 characters, four times in a row, until l9-young-booked ran out of time,
// 2026-10-29). Any top-level key a third time means it is looping.
export function runawayArgs(raw) {
  const seen = new Map();
  return argPairs(raw).some(({ key }) => { seen.set(key, (seen.get(key) || 0) + 1); return seen.get(key) >= 3; });
}

// What the looping call meant: the first value of each key. null when nothing usable was written.
export function salvageArgs(raw) {
  const out = {};
  for (const { key, value } of argPairs(raw)) {
    if (key in out) continue;
    try { out[key] = JSON.parse(value); } catch { /* a broken value is left out */ }
  }
  return Object.keys(out).length ? out : null;
}

// The request as JSON, with every string well formed: page text cut in the middle of an emoji left half of
// it (a lone surrogate), and llama-server rejected the whole request (eBay's home page, 2026-10-30).
export function requestJson(body) {
  return JSON.stringify(body, (k, v) => (typeof v === 'string' ? v.toWellFormed() : v));
}

// Experts in RAM (--n-cpu-moe): llama.cpp copies them to the GPU for any prompt batch of 32+ tokens, which over this
// card's PCIe Gen3 x8 link (B450 board) costs seconds even for a short tool result. From 512 tokens up the copy pays
// off; below it the CPU is faster. Coder (Qwen3.6-35B-A3B, 29 layers in RAM), 2026-11-19, appending to a cached
// 9K-token context: +64 tokens 5.3 s -> 1.8 s, +256 10.7 s -> 5.1 s, +750/+1,800/+4,300 unchanged. An owner-set value
// is kept.
export const offloadEnv = (env, expertsInRam) => (expertsInRam && !env.GGML_OP_OFFLOAD_MIN_BATCH ? { ...env, GGML_OP_OFFLOAD_MIN_BATCH: '512' } : env);

// thinkBudget: a smaller thinking limit for this one request (the server default stays for everything else).
// The engine's HTTP error as the user should read it. The fixed part of an agent's prompt (instructions and tool
// descriptions) is about 8K tokens, so a context squeezed to 8K by little memory can't hold a task (a 4 GB Debian
// machine, 2026-12-04): say what to change instead of the raw 400.
export function engineErrorMessage(status, body) {
  const text = String(body || '');
  let e = null;
  try { e = JSON.parse(text).error; } catch { /* not JSON: raw text below */ }
  if (e?.type === 'exceed_context_size_error' || /exceeds the available context size/.test(text)) {
    const need = e?.n_prompt_tokens, have = e?.n_ctx;
    return `The task no longer fits the model's context${need && have ? ` (${need} tokens for ${have})` : ''}. Agents need about 16K of context: free memory (8 GB of RAM or a GPU), or pick a smaller model so a bigger context fits.`;
  }
  return `llama-server error ${status}: ${text.slice(0, 500)}`;
}

/** The request for one reply. format: a JSON schema the reply must follow; maxTokens: a shorter cap for short calls. */
export function chatBody({ messages, tools, think, sampling = {}, thinkBudget, format, maxTokens }) {
  return {
    ...(think && thinkBudget > 0 ? { reasoning_budget_tokens: thinkBudget } : {}),
    messages: toOpenAI(messages),
    tools,
    stream: true,
    cache_prompt: true,
    chat_template_kwargs: { enable_thinking: !!think, ...templateKwargs },
    // A cap on one reply. Without it the model once repeated a sentence inside a tool call until the
    // whole 32K context was full (the task then failed). 8K tokens is far more than any answer or file.
    max_tokens: maxTokens || 8192,
    ...sampling,
    // A JSON schema the reply must follow (foreach.js): the engine can't write anything else.
    ...(format ? { response_format: { type: 'json_schema', json_schema: { name: 'reply', schema: format } } } : {}),
  };
}

export async function chatStreamLlama({ signal, onThinking, onContent, ...request }) {
  const body = chatBody(request);
  const res = await fetch(`${BASE}/v1/chat/completions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: requestJson(body),
    signal,
    dispatcher,
  });
  if (!res.ok) throw new Error(engineErrorMessage(res.status, await res.text()));
  return readChatStream(res.body, { onThinking, onContent });
}

// llama-server's streamed reply (server-sent events, as byte chunks) -> { content, thinking, tool_calls, stats }.
export async function readChatStream(chunks, { onThinking, onContent, onActivity } = {}) {
  let content = '';
  let thinking = '';
  const calls = [];
  let timings = null;
  let usage = null; // OpenAI-compatible cloud providers send token counts as usage (stream_options.include_usage)
  let buf = '';
  const decoder = new TextDecoder();
  const handle = (line) => {
    if (!line.startsWith('data:')) return;
    const data = line.slice(5).trim();
    if (!data || data === '[DONE]') return;
    const chunk = JSON.parse(data);
    onActivity?.();
    if (chunk.error) throw new Error(`llama-server: ${chunk.error.message || JSON.stringify(chunk.error)}`);
    if (chunk.timings) timings = chunk.timings;
    if (chunk.usage) usage = chunk.usage;
    const d = chunk.choices?.[0]?.delta || {};
    if (d.reasoning_content) { thinking += d.reasoning_content; onThinking?.(d.reasoning_content); }
    if (d.content) { content += d.content; onContent?.(d.content); }
    for (const tc of d.tool_calls || []) {
      const c = (calls[tc.index ?? calls.length] ??= { name: '', args: '' });
      if (tc.function?.name) c.name += tc.function.name;
      if (tc.function?.arguments) c.args += tc.function.arguments;
      if (tc.extra_content) c.extra = tc.extra_content; // Gemini: { google: { thought_signature } }
    }
  };
  // A looping tool call is stopped as soon as it repeats itself (leaving the stream ends the reply)
  // and its first values are used, instead of waiting minutes for thousands of repeated tokens.
  let runaway = false;
  stream: for await (const part of chunks) {
    buf += decoder.decode(part, { stream: true });
    let nl;
    while ((nl = buf.indexOf('\n')) >= 0) {
      handle(buf.slice(0, nl).trim());
      buf = buf.slice(nl + 1);
    }
    if (calls.some((c) => c && c.args.length > 200 && runawayArgs(c.args))) { runaway = true; break stream; }
  }
  if (!runaway) handle(buf.trim());

  const tool_calls = calls.filter(Boolean).map((c) => {
    let args = {};
    try { args = c.args ? JSON.parse(c.args) : {}; } catch { args = (runaway && salvageArgs(c.args)) || { _raw: c.args }; }
    return { function: { name: c.name, arguments: args }, ...(c.extra ? { extra_content: c.extra } : {}) };
  });
  return {
    content,
    thinking,
    tool_calls,
    stats: !timings && usage ? { promptTokens: usage.prompt_tokens ?? null, cachedTokens: usage.prompt_tokens_details?.cached_tokens || 0, outputTokens: usage.completion_tokens ?? null, ...(usage.completion_tokens_details?.reasoning_tokens != null ? { reasoningTokens: usage.completion_tokens_details.reasoning_tokens } : {}) } : timings && {
      promptTokens: timings.prompt_n,
      cachedTokens: timings.cache_n,
      outputTokens: timings.predicted_n,
      tokensPerSec: timings.predicted_per_second ? +timings.predicted_per_second.toFixed(1) : null,
      promptPerSec: timings.prompt_per_second ? Math.round(timings.prompt_per_second) : null,
    },
  };
}
