// Downloads the latest llama.cpp Vulkan build into ./engine/llama.cpp: the Windows zip, or on Linux
// (2026-12-04) the Ubuntu tarball for x64 or arm64. Vulkan runs on AMD, NVIDIA and Intel GPUs.
// Usage: npm run setup-engine
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DEST = path.join(ROOT, 'engine', 'llama.cpp');
const arch = process.arch === 'arm64' ? 'arm64' : 'x64';
export const PATTERN = process.platform === 'win32' ? new RegExp(`bin-win-vulkan-${arch}\\.zip$`)
  : process.platform === 'linux' ? new RegExp(`bin-ubuntu-vulkan-${arch}\\.tar\\.gz$`) : null;

export function githubHeaders(env = process.env) {
  const token = env.GITHUB_TOKEN || env.GH_TOKEN;
  return { 'user-agent': 'ruvo', ...(token ? { authorization: `Bearer ${token}` } : {}) };
}

export const psQuote = (s) => `'${String(s).replace(/'/g, "''")}'`;

export async function fetchLlamaAsset(pattern, { fetchImpl = fetch, env = process.env } = {}) {
  const res = await fetchImpl('https://api.github.com/repos/ggml-org/llama.cpp/releases?per_page=10', { headers: githubHeaders(env) });
  const text = await res.text();
  if (!res.ok) {
    let msg = '';
    try { msg = JSON.parse(text)?.message || ''; } catch { /* non-JSON body */ }
    if (res.status === 403 || res.status === 429 || /rate limit/i.test(`${msg} ${text}`)) {
      throw new Error(`GitHub API rate limit reached while looking up llama.cpp (${res.status}${msg ? `: ${msg}` : ''}). Wait a few minutes or set GITHUB_TOKEN, then re-run npm run setup-engine.`);
    }
    throw new Error(`Could not list llama.cpp releases from GitHub (HTTP ${res.status}${msg ? `: ${msg}` : ''}).`);
  }
  let releases;
  try { releases = JSON.parse(text); } catch { throw new Error('GitHub returned invalid JSON while listing llama.cpp releases.'); }
  if (!Array.isArray(releases)) throw new Error('GitHub returned an unexpected response while listing llama.cpp releases.');
  const release = releases.find((r) => r.assets?.some((a) => pattern.test(a.name)));
  if (!release) throw new Error(`No ${pattern.source} build found in recent llama.cpp releases.`);
  const asset = release.assets.find((a) => pattern.test(a.name));
  return { release, asset };
}

export async function downloadArchive(url, dest, { fetchImpl = fetch, env = process.env } = {}) {
  const res = await fetchImpl(url, { headers: githubHeaders(env) });
  if (!res.ok) throw new Error(`Failed to download ${url} (HTTP ${res.status}).`);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.writeFileSync(dest, Buffer.from(await res.arrayBuffer()));
}

export const sha256File = (file) => createHash('sha256').update(fs.readFileSync(file)).digest('hex');

// "b13435" -> 13435 (0 for anything else).
export const buildNumber = (tag) => Number(String(tag || '').match(/^b(\d+)$/)?.[1] || 0);

// The llama.cpp build in an engine folder: "b13435", from the stamp installEngine writes, or from llama-server
// --version ("version: ... (build 12098, ...)") for an engine installed before the stamp existed. null: none.
// llama-server prints the version on stderr: reading only stdout gave null on the first real trial (2026-12-17).
export const versionText = (bin) => { const r = spawnSync(bin, ['--version'], { encoding: 'utf8', timeout: 30000, windowsHide: true }); return `${r.stdout || ''}${r.stderr || ''}`; };
export function installedBuild(dir = DEST, run = versionText) {
  try { const s = JSON.parse(fs.readFileSync(path.join(dir, 'ruvo-build.json'), 'utf8')); if (buildNumber(s.tag)) return s.tag; } catch { /* no stamp */ }
  const bin = path.join(dir, process.platform === 'win32' ? 'llama-server.exe' : 'llama-server');
  if (!fs.existsSync(bin)) return null;
  let out = '';
  try { out = run(bin); } catch (e) { out = `${e.stdout || ''}${e.stderr || ''}`; }
  const n = String(out).match(/\(build (\d+)/)?.[1];
  return n ? `b${n}` : null;
}

// Downloads a release asset and unpacks llama-server into dest (replacing it). The archive must match the SHA-256
// digest GitHub publishes for the asset (the autopilot installs builds unattended, 2026-12-17); `requireDigest`
// refuses an asset without one. Writes dest/ruvo-build.json with the build's tag.
export async function installEngine(dest, { release, asset, fetchImpl = fetch, env = process.env, requireDigest = false } = {}) {
  const want = String(asset.digest || '').match(/^sha256:([0-9a-f]{64})$/i)?.[1]?.toLowerCase();
  if (!want && requireDigest) throw new Error(`GitHub lists no SHA-256 digest for ${asset.name}; not installing it unattended.`);
  const engineDir = path.dirname(dest);
  const archive = path.join(engineDir, asset.name);
  await downloadArchive(asset.browser_download_url, archive, { fetchImpl, env });
  if (want) {
    const got = sha256File(archive);
    if (got !== want) { fs.rmSync(archive, { force: true }); throw new Error(`${asset.name} does not match GitHub's SHA-256 digest (got ${got.slice(0, 12)}…, expected ${want.slice(0, 12)}…).`); }
  }
  fs.rmSync(dest, { recursive: true, force: true });
  if (asset.name.endsWith('.zip')) {
    fs.mkdirSync(dest, { recursive: true });
    const cmd = zipExtractCommand(archive, dest, env);
    execFileSync(cmd.file, cmd.args, { stdio: 'inherit', env: cmd.env });
    if (!fs.existsSync(path.join(dest, 'llama-server.exe'))) throw new Error(`llama-server.exe is missing after unpacking ${asset.name} into ${dest}. Run npm run setup-engine again.`);
  } else {
    // The tarball keeps llama-server and its shared libraries in a subfolder: move that folder into place.
    const tmp = path.join(engineDir, '.unpack');
    fs.rmSync(tmp, { recursive: true, force: true });
    fs.mkdirSync(tmp, { recursive: true });
    execFileSync('tar', ['-xzf', archive, '-C', tmp], { stdio: 'inherit' });
    const find = (dir) => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, e.name);
        if (e.isFile() && e.name === 'llama-server') return dir;
        if (e.isDirectory()) { const hit = find(p); if (hit) return hit; }
      }
      return null;
    };
    const bin = find(tmp);
    if (!bin) throw new Error('llama-server not found in the download.');
    fs.renameSync(bin, dest);
    fs.rmSync(tmp, { recursive: true, force: true });
    fs.chmodSync(path.join(dest, 'llama-server'), 0o755);
  }
  fs.rmSync(archive, { force: true });
  fs.writeFileSync(path.join(dest, 'ruvo-build.json'), `${JSON.stringify({ tag: release.tag_name, asset: asset.name, sha256: want || null, installedAt: new Date().toISOString() }, null, 1)}\n`);
  return dest;
}

// Unzipping on Windows (2026-12-07, found testing the one-line installer). Expand-Archive in powershell.exe failed
// when setup ran from PowerShell 7: the child inherited PS7's PSModulePath, loaded PS7's Archive module ("Cannot find
// an overload for ExtractToDirectory"), and setup still said "Installed" with engine/ empty. Windows 10+ ships bsdtar,
// which reads zips; it's called by full path because Git's GNU tar on PATH can't. Without it, powershell.exe runs
// with PSModulePath removed so it loads its own modules.
export function zipExtractCommand(archive, dest, env = process.env, exists = fs.existsSync) {
  const tar = path.join(env.SystemRoot || env.SYSTEMROOT || 'C:\\Windows', 'System32', 'tar.exe');
  if (exists(tar)) return { file: tar, args: ['-xf', archive, '-C', dest], env };
  const clean = Object.fromEntries(Object.entries(env).filter(([k]) => k.toLowerCase() !== 'psmodulepath'));
  return { file: 'powershell.exe', args: ['-NoProfile', '-Command', `Expand-Archive -LiteralPath ${psQuote(archive)} -DestinationPath ${psQuote(dest)} -Force`], env: clean };
}

// A model to start with (2026-12-07). A new user had to find a GGUF and download it by hand before anything worked.
// The owner, 2026-12-17: "make sure my download commands don't give people too dumb of a model. give them more
// options". The list was Qwen3 8B and Qwen3 1.7B; it is now the models Ruvo runs and is measured on (Qwen3.5 9B
// IQ4_XS for everyday work, Qwen3.6 35B-A3B for coding), plus two for smaller PCs. In menu order: number = position.
// `node scripts/setup-engine.mjs --model 9b|35b|4b|2b|none` picks (several: `--model 9b,35b`); a terminal setup asks.
const UNSLOTH = 'https://huggingface.co/unsloth';
export const STARTER_MODELS = {
  '9b': { name: 'Qwen3.5 9B', file: 'Qwen3.5-9B-IQ4_XS.gguf', url: `${UNSLOTH}/Qwen3.5-9B-GGUF/resolve/main/Qwen3.5-9B-IQ4_XS.gguf`, size: '5.2 GB', fits: 'for a graphics card with 8 GB or more (recommended: the model Ruvo is measured on)' },
  '35b': { name: 'Qwen3.6 35B-A3B', file: 'Qwen3.6-35B-A3B-UD-IQ3_S.gguf', url: `${UNSLOTH}/Qwen3.6-35B-A3B-GGUF/resolve/main/Qwen3.6-35B-A3B-UD-IQ3_S.gguf`, size: '13.7 GB', fits: 'the smartest, best at coding: a graphics card with 12 GB or more, or 8 GB plus 32 GB of RAM' },
  '4b': { name: 'Qwen3.5 4B', file: 'Qwen3.5-4B-Q4_K_M.gguf', url: `${UNSLOTH}/Qwen3.5-4B-GGUF/resolve/main/Qwen3.5-4B-Q4_K_M.gguf`, size: '2.7 GB', fits: 'for a graphics card with 4 to 6 GB, or no graphics card and 16 GB of RAM' },
  '2b': { name: 'Qwen3.5 2B', file: 'Qwen3.5-2B-Q8_0.gguf', url: `${UNSLOTH}/Qwen3.5-2B-GGUF/resolve/main/Qwen3.5-2B-Q8_0.gguf`, size: '2.0 GB', fits: 'for older PCs with no graphics card and 8 GB of RAM (simple tasks only)' },
};
// Older names keep working: the installers and docs used to pass 8b/small/gpu/cpu.
const MODEL_ALIASES = { '8b': '9b', gpu: '9b', recommended: '9b', big: '35b', coder: '35b', cpu: '4b', small: '2b', '1.7b': '2b', tiny: '2b' };

/** One answer ("1", "9b", "1,2", "9b+35b", "none") to the list of STARTER_MODELS keys, [] for none. Throws on an unknown one. */
export function modelChoice(value) {
  const v = String(value ?? '').trim().toLowerCase();
  if (['none', 'no', 'n', 'skip'].includes(v)) return [];
  const keys = Object.keys(STARTER_MODELS);
  const out = [];
  for (const part of v.split(/[\s,+]+/).filter(Boolean)) {
    const key = /^\d+$/.test(part) ? keys[Number(part) - 1] : STARTER_MODELS[part] ? part : MODEL_ALIASES[part];
    if (!key) throw new Error(`Unknown model "${part}": use ${keys.join(', ')} (or 1-${keys.length}), several like 9b,35b, or none.`);
    if (!out.includes(key)) out.push(key);
  }
  if (!out.length) throw new Error('No model given: use 9b, 35b, 4b, 2b or none.');
  return out;
}

/** The first argument this script doesn't know, or null. An unknown one was ignored, and the engine was installed anyway (2026-12-24). */
export function unknownArg(argv = []) {
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--model') i++;
    else if (argv[i] !== '--suggest' && !argv[i].startsWith('--model=')) return argv[i];
  }
  return null;
}

/** The --model choice from the command line: a list of STARTER_MODELS keys ([] = none), or null when not given. */
export function modelArg(argv = []) {
  let v = null;
  argv.forEach((a, i) => {
    if (a === '--model') v = String(argv[i + 1] ?? '');
    else if (a.startsWith('--model=')) v = a.slice(8);
  });
  return v === null || !v.trim() ? null : modelChoice(v);
}

/**
 * With both the 9B and the 35B on disk and no tiers chosen yet, the split Ruvo is measured with: the 9B for everyday
 * work, the 35B for the Coder role (settings.tiers; there is no Settings screen for it). Returns the new
 * settings.tiers, or null to leave them alone. A model's name is its file name without .gguf.
 */
export function starterTiers(filesOnDisk = [], currentTiers = {}) {
  const t = currentTiers && typeof currentTiers === 'object' ? currentTiers : {};
  if (String(t.everyday || '').trim() || String(t.coder || '').trim()) return null;
  const have = (key) => filesOnDisk.includes(STARTER_MODELS[key].file);
  if (!have('9b') || !have('35b')) return null;
  const name = (key) => STARTER_MODELS[key].file.replace(/\.gguf$/i, '');
  return { ...t, everyday: name('9b'), coder: name('35b') };
}

/** The menu a terminal setup shows. Both installers print the same lines (setup-engine-test checks they match). */
export function modelMenu() {
  return Object.values(STARTER_MODELS).map((m, i) => `  ${i + 1}) ${m.name}, ${m.size}: ${m.fits}`);
}

/**
 * The starter model that suits this PC: { key, gpu, vram, ram } (GB). The 9B was suggested to everybody, also to a laptop
 * without a graphics card, where it answers painfully slowly (2026-12-24). A built-in graphics chip reports little memory
 * of its own, so it counts as none. Hardware that could not be read (null) gets the 9B, as before.
 */
export function suggestedModel(hw) {
  if (!hw) return { key: '9b' };
  const { gpu = '', vram = 0, ram = 0 } = hw;
  // A little under the round number: an 8 GB card can report 7.9, a 16 GB PC 15.6.
  const key = vram >= 7.5 ? '9b' : vram >= 3.5 ? '4b' : ram >= 11.5 ? '4b' : '2b';
  return { key, gpu, vram, ram };
}

/** The line shown above the question, e.g. "This PC: RTX 3060 (12 GB), 32 GB of RAM. Best start: 1) Qwen3.5 9B". */
export function suggestionText(s) {
  const n = Object.keys(STARTER_MODELS).indexOf(s.key) + 1;
  const pc = s.ram ? `This PC: ${s.vram >= 3.5 ? `${s.gpu || 'graphics card'} (${Math.round(s.vram)} GB)` : 'no graphics card with 4 GB or more found'}, ${Math.round(s.ram)} GB of RAM. ` : '';
  return `${pc}Best start: ${n}) ${STARTER_MODELS[s.key].name}`;
}

/** "name|GB" lines -> the card with the most memory of its own, { gpu, vram }. */
export function biggestGpu(text) {
  let best = { gpu: '', vram: 0 };
  for (const line of String(text || '').split(/\r?\n/)) {
    const i = line.lastIndexOf('|');
    const vram = i < 0 ? 0 : Number(line.slice(i + 1).trim());
    if (vram > best.vram) best = { gpu: line.slice(0, i).trim(), vram };
  }
  return best;
}

// This PC's graphics memory and RAM, or null when they can't be read.
function hardwareNow() {
  const ram = os.totalmem() / 1073741824;
  const out = (file, args) => execFileSync(file, args, { encoding: 'utf8', windowsHide: true, timeout: 20000, stdio: ['ignore', 'pipe', 'ignore'] });
  try {
    if (process.platform === 'win32') {
      // The display class registry key has the true size (Win32_VideoController stops at 4 GB).
      const script = "[Threading.Thread]::CurrentThread.CurrentCulture = 'en-US'; Get-ItemProperty 'HKLM:\\SYSTEM\\CurrentControlSet\\Control\\Class\\{4d36e968-e325-11ce-bfc1-08002be10318}\\0*' -ErrorAction SilentlyContinue | ForEach-Object { $v = $_.'HardwareInformation.qwMemorySize'; if ($v) { \"$($_.DriverDesc)|$([math]::Round([double]$v / 1073741824, 1))\" } }; exit 0";
      return { ram, ...biggestGpu(out('powershell.exe', ['-NoProfile', '-Command', script])) };
    }
    const lines = [];
    try { lines.push(...out('nvidia-smi', ['--query-gpu=name,memory.total', '--format=csv,noheader,nounits']).trim().split('\n').map((l) => { const [name, mb] = l.split(/,(?=[^,]*$)/); return `${name}|${Number(mb) / 1024}`; })); } catch { /* no NVIDIA card */ }
    let cards = [];
    try { cards = fs.readdirSync('/sys/class/drm').filter((d) => /^card\d+$/.test(d)); } catch { /* no graphics at all */ }
    for (const c of cards) {
      try { lines.push(`AMD graphics card|${Number(fs.readFileSync(`/sys/class/drm/${c}/device/mem_info_vram_total`, 'utf8')) / 1073741824}`); } catch { /* not an AMD card */ }
    }
    return { ram, ...biggestGpu(lines.join('\n')) };
  } catch { return null; }
}

/** Streams a starter model into dir via a .part file, so a broken download never looks like a model. Returns the path. */
export async function downloadModel(key, dir, { fetchImpl = fetch, log = console.log, freeBytes = (d) => { const s = fs.statfsSync(d); return s.bavail * s.bsize; } } = {}) {
  const m = STARTER_MODELS[key];
  if (!m) throw new Error(`Unknown model "${key}".`);
  const dest = path.join(dir, m.file);
  if (fs.existsSync(dest)) { log(`${m.file} is already in ${dir}.`); return dest; }
  const res = await fetchImpl(m.url, { headers: { 'user-agent': 'ruvo' } });
  if (!res.ok || !res.body) throw new Error(`Failed to download ${m.file} (HTTP ${res.status}).`);
  const total = Number(res.headers.get('content-length')) || 0;
  fs.mkdirSync(dir, { recursive: true });
  // Said before gigabytes are downloaded, not when the disk is full.
  let free = Infinity;
  try { free = freeBytes(dir); } catch { /* unknown: just try */ }
  if (total && free < total + 5e8) {
    await res.body.cancel?.().catch(() => {});
    throw new Error(`Not enough disk space for ${m.file}: it needs ${(total / 1e9).toFixed(1)} GB and ${(free / 1e9).toFixed(1)} GB is free on the disk with ${dir}. Free some space, then run setup again.`);
  }
  const part = `${dest}.part`;
  const out = fs.createWriteStream(part);
  let got = 0, shown = -1;
  try {
    for await (const chunk of res.body) {
      got += chunk.length;
      if (!out.write(chunk)) await new Promise((r) => { out.once('drain', r); });
      const pct = total ? Math.floor((got / total) * 20) * 5 : -1;
      if (pct > shown) { shown = pct; log(`  ${m.file}: ${pct}% of ${(total / 1e9).toFixed(1)} GB`); }
    }
    await new Promise((resolve, reject) => { out.end((e) => (e ? reject(e) : resolve())); });
    if (total && got !== total) throw new Error(`The download of ${m.file} stopped early (${got} of ${total} bytes). Run setup again.`);
  } catch (e) {
    out.destroy();
    fs.rmSync(part, { force: true });
    throw e;
  }
  fs.renameSync(part, dest);
  return dest;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const odd = unknownArg(process.argv.slice(2));
  if (odd !== null) {
    console.log(`${/^(-h|--help)$/.test(odd) ? '' : `Unknown option "${odd}"; nothing was changed.\n`}Usage: node scripts/setup-engine.mjs [--model 9b|35b|4b|2b|none] installs or updates llama.cpp (and a model).\n       node scripts/setup-engine.mjs --suggest only says which model suits this PC.`);
    process.exit(/^(-h|--help)$/.test(odd) ? 0 : 2);
  }
  // For the installers: the suggested number, a tab, and the line to show.
  if (process.argv.includes('--suggest')) {
    const s = suggestedModel(hardwareNow());
    console.log(`${Object.keys(STARTER_MODELS).indexOf(s.key) + 1}\t${suggestionText(s)}`);
    process.exit(0);
  }
  let wantedModel = null;
  // An unknown name skips the model rather than failing the whole setup (the installers pass the typed answer).
  try { wantedModel = modelArg(process.argv.slice(2)); } catch (e) { console.log(`${e.message} No model downloaded now.`); wantedModel = []; }
  if (!PATTERN) {
    console.log('Automatic setup covers Windows and Linux. Install llama.cpp yourself (e.g. `brew install llama.cpp`) and set AGENT_STUDIO_LLAMA_SERVER to llama-server.');
    process.exit(0);
  }

  const { release, asset } = await fetchLlamaAsset(PATTERN);
  console.log(`Downloading ${asset.name} (${(asset.size / 1e6).toFixed(0)} MB)…`);

  await installEngine(DEST, { release, asset });
  // Context sizes were fitted with the old build; re-measure with the new one.
  fs.rmSync(path.join(ROOT, 'data', 'fit-cache.json'), { force: true });
  console.log(`Installed llama.cpp ${release.tag_name} to ${DEST}`);

  // Linux: a minimal install (a server, a fresh Debian or Fedora) lacks libraries the engine and Chromium load at
  // start, and then they fail later with a bare "cannot open shared object file". Say what to install now.
  if (process.platform === 'linux') {
    const { lddMissing, linuxLibHint } = await import('../server/environment.js');
    const ldd = (file) => { try { return execFileSync('ldd', [file], { encoding: 'utf8' }); } catch (e) { return String(e.stdout || ''); } };
    let osRelease = '';
    try { osRelease = fs.readFileSync('/etc/os-release', 'utf8'); } catch { /* unknown distro: generic advice */ }
    const engineFiles = fs.readdirSync(DEST).filter((f) => f === 'llama-server' || f.endsWith('.so')).map((f) => path.join(DEST, f));
    const hints = [linuxLibHint('engine', [...new Set(engineFiles.flatMap((f) => lddMissing(ldd(f))))], osRelease)];
    try {
      const { chromium } = await import('playwright');
      if (fs.existsSync(chromium.executablePath())) hints.push(linuxLibHint('browser', lddMissing(ldd(chromium.executablePath())), osRelease));
    } catch { /* Playwright not installed yet: npm install comes first */ }
    const todo = hints.filter(Boolean);
    console.log(todo.length ? `\n${todo.join('\n\n')}` : 'System libraries for the engine and the browser: all present.');
  }

  // A fresh clone has no models/ folder (it's git-ignored), and `curl -o models/x.gguf` fails without it (found
  // following the README as a new user on Debian). Make it and say what goes there.
  const MODELS = path.join(ROOT, 'models');
  fs.mkdirSync(MODELS, { recursive: true });
  // Asked (or the installer's answer used) only while models/ has none; an explicit --model adds models any time
  // (`--model 35b` to add the coder model later). Files already there are not downloaded again.
  const hasModel = fs.readdirSync(MODELS).some((f) => f.endsWith('.gguf'));
  if (!hasModel || wantedModel?.length) {
    let choice = wantedModel;
    if (!choice && process.stdin.isTTY) {
      const { createInterface } = await import('node:readline/promises');
      const rl = createInterface({ input: process.stdin, output: process.stdout });
      console.log('\nNo model yet. Which one should Ruvo download? (several: 1,2)');
      for (const line of modelMenu()) console.log(line);
      console.log('  n) Not now');
      const best = suggestedModel(hardwareNow());
      console.log(suggestionText(best));
      const def = Object.keys(STARTER_MODELS).indexOf(best.key) + 1;
      for (;;) {
        const a = (await rl.question(`Choice [${def}]: `)).trim();
        try { choice = modelChoice(a || String(def)); break; } catch (e) { console.log(e.message); }
      }
      rl.close();
    }
    for (const key of choice || []) {
      console.log(`\nDownloading ${STARTER_MODELS[key].name} (${STARTER_MODELS[key].file}, ${STARTER_MODELS[key].size}) into ${MODELS}…`);
      await downloadModel(key, MODELS);
    }
    if (choice?.length) {
      const settingsFile = path.join(ROOT, 'data', 'settings.json');
      let current = {}, readable = true;
      // A settings file that can't be read is left for the owner to fix (the server says so at startup), never rewritten.
      try { current = JSON.parse(fs.readFileSync(settingsFile, 'utf8')); } catch (e) { readable = e.code === 'ENOENT'; }
      if (!current || typeof current !== 'object' || Array.isArray(current)) { current = {}; readable = false; }
      const tiers = readable ? starterTiers(fs.readdirSync(MODELS), current.tiers) : null;
      if (tiers) {
        fs.mkdirSync(path.dirname(settingsFile), { recursive: true });
        fs.writeFileSync(settingsFile, `${JSON.stringify({ ...current, tiers }, null, 2)}\n`);
        console.log(`Everyday tasks will use ${STARTER_MODELS['9b'].name}, the Coder ${STARTER_MODELS['35b'].name} ("tiers" in data/settings.json).`);
      }
      console.log(`Model${choice.length > 1 ? 's' : ''} ready. Start Ruvo with start.bat (Windows) or ./start.sh (Linux).`);
    } else {
      console.log(`\nNext: put a GGUF model in ${MODELS} (or run node scripts/setup-engine.mjs --model 9b), then start Ruvo.`);
    }
  }
}
