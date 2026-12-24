// Tests for scripts/setup-engine.mjs in Ruvo, offline: GitHub release lookup errors (rate limits, bad HTTP status,
// unexpected JSON), token headers, archive download error handling, and PowerShell path quoting.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildNumber, installedBuild, installEngine, versionText, githubHeaders, psQuote, fetchLlamaAsset, downloadArchive, downloadModel, modelArg, modelChoice, modelMenu, unknownArg, suggestedModel, suggestionText, biggestGpu, starterTiers, STARTER_MODELS, zipExtractCommand } from './setup-engine.mjs';

let failed = 0;
const check = (name, fn) => {
  try { fn(); console.log(`ok   ${name}`); } catch (e) { failed++; console.log(`FAIL ${name}: ${e.message}`); }
};
const checkAsync = async (name, fn) => {
  try { await fn(); console.log(`ok   ${name}`); } catch (e) { failed++; console.log(`FAIL ${name}: ${e.message}`); }
};

check('githubHeaders: default user-agent without auth, adds Bearer for GITHUB_TOKEN or GH_TOKEN', () => {
  assert.deepEqual(githubHeaders({}), { 'user-agent': 'ruvo' });
  assert.deepEqual(githubHeaders({ GITHUB_TOKEN: 'tok1' }), { 'user-agent': 'ruvo', authorization: 'Bearer tok1' });
  assert.deepEqual(githubHeaders({ GH_TOKEN: 'tok2' }), { 'user-agent': 'ruvo', authorization: 'Bearer tok2' });
});

check('psQuote: escapes single quotes cleanly for PowerShell -LiteralPath', () => {
  assert.equal(psQuote('C:\\tools\\llama.zip'), "'C:\\tools\\llama.zip'");
  assert.equal(psQuote("C:\\Users\\O'Connor\\ruvo\\engine\\a'b.zip"), "'C:\\Users\\O''Connor\\ruvo\\engine\\a''b.zip'");
});

await checkAsync('fetchLlamaAsset: returns matching release and asset', async () => {
  let seenHeaders;
  const fetchImpl = async (_url, opts) => {
    seenHeaders = opts.headers;
    return new Response(JSON.stringify([
      { tag_name: 'b999', assets: [{ name: 'llama-b999-bin-win-vulkan-x64.zip', browser_download_url: 'https://example.invalid/a.zip', size: 1234 }] },
    ]), { status: 200 });
  };
  const { release, asset } = await fetchLlamaAsset(/bin-win-vulkan-x64\.zip$/, { fetchImpl, env: { GITHUB_TOKEN: 't' } });
  assert.equal(release.tag_name, 'b999');
  assert.equal(asset.name, 'llama-b999-bin-win-vulkan-x64.zip');
  assert.equal(seenHeaders.authorization, 'Bearer t');
});

await checkAsync('fetchLlamaAsset: 403 rate-limit JSON throws actionable rate-limit message', async () => {
  const fetchImpl = async () => new Response(JSON.stringify({ message: 'API rate limit exceeded for 1.2.3.4.' }), { status: 403 });
  await assert.rejects(
    () => fetchLlamaAsset(/bin-win-vulkan-x64\.zip$/, { fetchImpl, env: {} }),
    /rate limit.*GITHUB_TOKEN/i,
  );
});

await checkAsync('fetchLlamaAsset: 500 error includes HTTP status instead of crashing on releases.find', async () => {
  const fetchImpl = async () => new Response('Bad Gateway', { status: 502 });
  await assert.rejects(
    () => fetchLlamaAsset(/bin-win-vulkan-x64\.zip$/, { fetchImpl, env: {} }),
    /HTTP 502/,
  );
});

await checkAsync('fetchLlamaAsset: non-array 200 JSON throws unexpected response error', async () => {
  const fetchImpl = async () => new Response(JSON.stringify({ message: 'weird' }), { status: 200 });
  await assert.rejects(
    () => fetchLlamaAsset(/bin-win-vulkan-x64\.zip$/, { fetchImpl, env: {} }),
    /unexpected response/,
  );
});

await checkAsync('fetchLlamaAsset: throws clear error when no matching build exists', async () => {
  const fetchImpl = async () => new Response(JSON.stringify([{ tag_name: 'b1', assets: [{ name: 'other.zip' }] }]), { status: 200 });
  await assert.rejects(
    () => fetchLlamaAsset(/bin-win-vulkan-x64\.zip$/, { fetchImpl, env: {} }),
    /No .* build found/,
  );
});

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'setup-engine-test-'));
try {
  await checkAsync('downloadArchive: writes archive on 200 and throws without writing on 404', async () => {
    const good = path.join(tmp, 'sub', 'good.zip');
    await downloadArchive('https://example.invalid/good.zip', good, {
      fetchImpl: async () => new Response('zip-bytes', { status: 200 }),
      env: {},
    });
    assert.equal(fs.readFileSync(good, 'utf8'), 'zip-bytes');

    const bad = path.join(tmp, 'sub', 'bad.zip');
    await assert.rejects(
      () => downloadArchive('https://example.invalid/bad.zip', bad, { fetchImpl: async () => new Response('missing', { status: 404 }), env: {} }),
      /HTTP 404/,
    );
    assert.equal(fs.existsSync(bad), false);
  });
  // Starter model (2026-12-07): setup downloads one so a new user can start without hunting for a GGUF.
  const body = (parts) => new ReadableStream({ start(c) { for (const p of parts) c.enqueue(new TextEncoder().encode(p)); c.close(); } });
  await checkAsync('downloadModel: streams the whole file into models/ under its real name, no .part left', async () => {
    const dir = path.join(tmp, 'models');
    let url = '';
    const logs = [];
    const p = await downloadModel('2b', dir, {
      fetchImpl: async (u) => { url = u; return new Response(body(['abc', 'defg', 'hij']), { status: 200, headers: { 'content-length': '10' } }); },
      log: (s) => logs.push(s),
    });
    assert.equal(p, path.join(dir, 'Qwen3.5-2B-Q8_0.gguf'));
    assert.equal(fs.readFileSync(p, 'utf8'), 'abcdefghij');
    assert.equal(url, STARTER_MODELS['2b'].url);
    assert.deepEqual(fs.readdirSync(dir), ['Qwen3.5-2B-Q8_0.gguf']);
    assert.ok(logs.some((l) => /100%/.test(l)), logs.join('|'));
  });
  await checkAsync('downloadModel: a download cut short leaves no model file (it would look like a broken model)', async () => {
    const dir = path.join(tmp, 'models-short');
    await assert.rejects(
      () => downloadModel('9b', dir, { fetchImpl: async () => new Response(body(['abc']), { status: 200, headers: { 'content-length': '10' } }), log: () => {} }),
      /stopped early/,
    );
    assert.deepEqual(fs.readdirSync(dir), []);
  });
  await checkAsync('downloadModel: HTTP error writes nothing; an existing model is kept, not downloaded again', async () => {
    const dir = path.join(tmp, 'models-err');
    await assert.rejects(() => downloadModel('9b', dir, { fetchImpl: async () => new Response('no', { status: 404 }), log: () => {} }), /HTTP 404/);
    assert.equal(fs.existsSync(path.join(dir, 'Qwen3.5-9B-IQ4_XS.gguf')), false);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'Qwen3.5-9B-IQ4_XS.gguf'), 'mine');
    let called = false;
    await downloadModel('9b', dir, { fetchImpl: async () => { called = true; return new Response('x'); }, log: () => {} });
    assert.equal(called, false);
    assert.equal(fs.readFileSync(path.join(dir, 'Qwen3.5-9B-IQ4_XS.gguf'), 'utf8'), 'mine');
  });
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}

// The owner, 2026-12-17: more options and no "too dumb" model. Menu: 1 = 9B, 2 = 35B, 3 = 4B, 4 = 2B.
check('modelChoice: menu numbers, names, several at once, old names still work, none, unknown is an error', () => {
  assert.deepEqual(modelChoice('1'), ['9b']);
  assert.deepEqual(modelChoice('2'), ['35b']);
  assert.deepEqual(modelChoice('3'), ['4b']);
  assert.deepEqual(modelChoice('4'), ['2b']);
  assert.deepEqual(modelChoice('1,2'), ['9b', '35b']);
  assert.deepEqual(modelChoice(' 9B + 35b '), ['9b', '35b']);
  assert.deepEqual(modelChoice('2 1'), ['35b', '9b']);
  assert.deepEqual(modelChoice('1,9b,gpu'), ['9b'], 'the same model twice is downloaded once');
  // Old installers and docs passed 8b/small/gpu/cpu: 8b and gpu now get the 9B, small the 2B, cpu the 4B.
  assert.deepEqual(modelChoice('8b'), ['9b']);
  assert.deepEqual(modelChoice('small'), ['2b']);
  assert.deepEqual(modelChoice('CPU'), ['4b']);
  assert.deepEqual(modelChoice('none'), []);
  assert.deepEqual(modelChoice('N'), []);
  for (const bad of ['70b', '5', '0', '1,70b', ',']) assert.throws(() => modelChoice(bad), /Unknown model|No model given/, bad);
});
check('modelArg: --model X / --model=X, null when absent or empty', () => {
  assert.equal(modelArg([]), null);
  assert.equal(modelArg(['--model', '']), null);
  assert.deepEqual(modelArg(['--model', '35b']), ['35b']);
  assert.deepEqual(modelArg(['--model=9b,35b']), ['9b', '35b']);
  assert.deepEqual(modelArg(['--model', 'none']), []);
  assert.throws(() => modelArg(['--model', '70b']), /Unknown model/);
});
check('starterTiers: 9B everyday + 35B coder only when both are on disk and no tiers were chosen', () => {
  const both = ['Qwen3.5-9B-IQ4_XS.gguf', 'Qwen3.6-35B-A3B-UD-IQ3_S.gguf'];
  assert.deepEqual(starterTiers(both, undefined), { everyday: 'Qwen3.5-9B-IQ4_XS', coder: 'Qwen3.6-35B-A3B-UD-IQ3_S' });
  // A hand-broken settings.json ("tiers": "x" or null) is treated as no tiers, not spread into the result.
  assert.deepEqual(starterTiers(both, 'junk'), { everyday: 'Qwen3.5-9B-IQ4_XS', coder: 'Qwen3.6-35B-A3B-UD-IQ3_S' });
  assert.deepEqual(starterTiers(both, null), { everyday: 'Qwen3.5-9B-IQ4_XS', coder: 'Qwen3.6-35B-A3B-UD-IQ3_S' });
  assert.deepEqual(starterTiers(both, { fast: 'x' }), { fast: 'x', everyday: 'Qwen3.5-9B-IQ4_XS', coder: 'Qwen3.6-35B-A3B-UD-IQ3_S' });
  assert.equal(starterTiers(both, { everyday: 'Mine' }), null, 'the owner\'s own choice is kept');
  assert.equal(starterTiers(both, { coder: 'Mine' }), null);
  assert.equal(starterTiers(['Qwen3.5-9B-IQ4_XS.gguf'], {}), null, 'one model: nothing to split');
  assert.equal(starterTiers(['Qwen3.6-35B-A3B-UD-IQ3_S.gguf', 'other.gguf'], {}), null);
});
check('modelMenu: four lines in 1-4 order, and both installers print exactly these lines', () => {
  const menu = modelMenu();
  assert.equal(menu.length, 4);
  assert.match(menu[0], /^ {2}1\) Qwen3\.5 9B, 5\.2 GB: .*recommended/);
  assert.match(menu[1], /^ {2}2\) Qwen3\.6 35B-A3B, 13\.7 GB: the smartest/);
  assert.match(menu[2], /^ {2}3\) Qwen3\.5 4B, 2\.7 GB: /);
  assert.match(menu[3], /^ {2}4\) Qwen3\.5 2B, 2\.0 GB: /);
  for (const f of ['install.ps1', 'install.sh']) {
    const text = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), f), 'utf8');
    for (const line of menu) assert.ok(text.includes(line.trim()), `${f} is missing: ${line.trim()}`);
    assert.ok(!/Qwen3 8B|Qwen3 1\.7B/.test(text), `${f} still offers the old models`);
  }
});
check('suggestedModel: fits the graphics memory, else the RAM; small PCs never get a model too big for them', () => {
  // [video GB, RAM GB, model], from the menu's own words about each model.
  for (const [vram, ram, key] of [[8, 32, '9b'], [7.9, 15.6, '9b'], [24, 64, '9b'], [6, 16, '4b'], [4, 8, '4b'], [0, 15.6, '4b'], [2, 32, '4b'], [0.5, 7.8, '2b'], [0, 4, '2b']]) {
    assert.equal(suggestedModel({ gpu: 'X', vram, ram }).key, key, `${vram} GB video, ${ram} GB RAM`);
  }
  assert.equal(suggestedModel(null).key, '9b');
  assert.equal(suggestionText(suggestedModel({ gpu: 'RTX 3060', vram: 12, ram: 31.8 })), 'This PC: RTX 3060 (12 GB), 32 GB of RAM. Best start: 1) Qwen3.5 9B');
  assert.match(suggestionText(suggestedModel({ vram: 0.5, ram: 7.8 })), /no graphics card with 4 GB or more found, 8 GB of RAM\. Best start: 4\) Qwen3\.5 2B/);
  assert.equal(suggestionText(suggestedModel(null)), 'Best start: 1) Qwen3.5 9B');
  assert.deepEqual(biggestGpu('Intel UHD Graphics|0.1\r\nNVIDIA GeForce RTX 4070|12\r\nbroken|x\r\n'), { gpu: 'NVIDIA GeForce RTX 4070', vram: 12 });
  assert.deepEqual(biggestGpu(''), { gpu: '', vram: 0 });
});
check('an unknown option is refused before anything is installed', () => {
  assert.equal(unknownArg([]), null);
  assert.equal(unknownArg(['--model', '9b']), null);
  assert.equal(unknownArg(['--model=9b,35b']), null);
  assert.equal(unknownArg(['--suggest']), null);
  assert.equal(unknownArg(['--model', '9b', '--sugest']), '--sugest');
  assert.equal(unknownArg(['--help']), '--help');
});
check('--suggest runs on this PC and only answers', () => {
  const out = execFileSync(process.execPath, [path.join(path.dirname(fileURLToPath(import.meta.url)), 'setup-engine.mjs'), '--suggest'], { encoding: 'utf8' });
  assert.match(out, /^[1-4]\t.*Best start: [1-4]\) Qwen\S+ \S+\r?\n$/);
});
check('both installers offer the suggested model as the default answer', () => {
  for (const f of ['install.ps1', 'install.sh']) {
    const text = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), f), 'utf8');
    assert.match(text, /setup-engine\.mjs --suggest/);
    assert.match(text, /Choice \[\$best\]/);
  }
});
await checkAsync('downloadModel: a disk without room is said before the download, and leaves nothing behind', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ruvo-space-'));
  try {
    const fetchImpl = async () => new Response('12345', { headers: { 'content-length': '5200000000' } });
    await assert.rejects(downloadModel('9b', dir, { fetchImpl, log: () => {}, freeBytes: () => 3e9 }), /Not enough disk space .*5\.2 GB and 3\.0 GB is free/);
    assert.deepEqual(fs.readdirSync(dir), []);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
check('install.ps1: runs npm and npx as .cmd, since Windows blocks npm.ps1 by default', () => {
  const text = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'install.ps1'), 'utf8');
  const code = text.split(/\r?\n/).filter((l) => !/^\s*#/.test(l)).join('\n');
  assert.deepEqual(code.match(/^\s*(npm|npx)\s.*$/gm), null);
  assert.equal(code.match(/^\s*(npm|npx)\.cmd\s/gm)?.length, 2);
});
check('zipExtractCommand: Windows tar.exe by full path when present; else powershell.exe without PS7\'s PSModulePath', () => {
  const env = { SystemRoot: 'C:\\Windows', PSModulePath: 'C:\\program files\\powershell\\7\\Modules', PATH: 'x' };
  const tarCmd = zipExtractCommand('C:\\r\\a.zip', 'C:\\r\\out', env, (p) => p === path.join('C:\\Windows', 'System32', 'tar.exe'));
  assert.equal(tarCmd.file, path.join('C:\\Windows', 'System32', 'tar.exe'));
  assert.deepEqual(tarCmd.args, ['-xf', 'C:\\r\\a.zip', '-C', 'C:\\r\\out']);
  const ps = zipExtractCommand('C:\\r\\a.zip', 'C:\\r\\out', { ...env, psmodulepath: 'lower' }, () => false);
  assert.equal(ps.file, 'powershell.exe');
  assert.ok(!Object.keys(ps.env).some((k) => k.toLowerCase() === 'psmodulepath'), JSON.stringify(ps.env));
  assert.equal(ps.env.PATH, 'x');
  assert.match(ps.args.at(-1), /Expand-Archive -LiteralPath 'C:\\r\\a\.zip' -DestinationPath 'C:\\r\\out'/);
});
check('STARTER_MODELS: Qwen3.5/3.6 GGUFs from Hugging Face whose file name matches the URL; none older', () => {
  for (const m of Object.values(STARTER_MODELS)) {
    assert.match(m.file, /^Qwen3\.[56]-.*\.gguf$/);
    assert.ok(m.url.startsWith('https://huggingface.co/unsloth/') && m.url.endsWith(`/resolve/main/${m.file}`), m.url);
  }
  // Sizes as listed on Hugging Face, 2026-12-17 (bytes / 1e9, one decimal): 5.17, 13.68, 2.74, 2.01.
  assert.deepEqual(Object.values(STARTER_MODELS).map((m) => m.size), ['5.2 GB', '13.7 GB', '2.7 GB', '2.0 GB']);
});

// Engine updates (2026-12-17): the build installed, the digest check, and when the autopilot tries a build.
check('buildNumber: b-tags only', () => {
  assert.equal(buildNumber('b13435'), 13435);
  assert.equal(buildNumber('b12098'), 12098);
  for (const t of ['v1.2.0', '', null, 'b12x', 'xb1']) assert.equal(buildNumber(t), 0, String(t));
});
check('installedBuild: the stamp first, then llama-server --version, null without an engine', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'eng-'));
  assert.equal(installedBuild(dir, () => 'unused'), null);
  const bin = path.join(dir, process.platform === 'win32' ? 'llama-server.exe' : 'llama-server');
  fs.writeFileSync(bin, '');
  // The real text of build 12098 (engine/llama.cpp, 2026-12-17).
  assert.equal(installedBuild(dir, () => 'version: 0.8.0-dev (build 12098, commit 149f5641b)\n'), 'b12098');
  assert.equal(installedBuild(dir, () => 'something else'), null);
  fs.writeFileSync(path.join(dir, 'ruvo-build.json'), JSON.stringify({ tag: 'b13435' }));
  assert.equal(installedBuild(dir, () => 'version: 0.8.0-dev (build 12098, commit 149f5641b)'), 'b13435');
  fs.rmSync(dir, { recursive: true, force: true });
});
// The real engine, when installed: the default reader must find its build (it prints the version on stderr).
{
  const real = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'engine', 'llama.cpp');
  if (fs.existsSync(path.join(real, process.platform === 'win32' ? 'llama-server.exe' : 'llama-server'))) {
    check('installedBuild: reads the installed engine\'s build from llama-server --version', () => {
      const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'eng-'));
      const exe = process.platform === 'win32' ? 'llama-server.exe' : 'llama-server';
      // A copy without the stamp, so the --version path is the one tested.
      for (const f of fs.readdirSync(real)) if (f !== 'ruvo-build.json' && fs.statSync(path.join(real, f)).isFile()) fs.copyFileSync(path.join(real, f), path.join(tmp, f));
      assert.match(String(installedBuild(tmp)), /^b\d+$/, `--version said: ${versionText(path.join(tmp, exe)).slice(0, 200)}`);
      fs.rmSync(tmp, { recursive: true, force: true });
    });
  }
}
await checkAsync('installEngine: a download that does not match the digest is deleted, the engine left alone', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'eng-'));
  const dest = path.join(root, 'llama.cpp');
  fs.mkdirSync(dest); fs.writeFileSync(path.join(dest, 'keep.txt'), 'old engine');
  const bytes = Buffer.from('not the real archive');
  const fetchImpl = async () => new Response(bytes, { status: 200 });
  // sha256 of the empty string, so it can't match these bytes.
  const asset = { name: 'llama-b2-bin-win-vulkan-x64.zip', browser_download_url: 'https://example.invalid/a.zip', digest: 'sha256:e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855' };
  await assert.rejects(installEngine(dest, { release: { tag_name: 'b2' }, asset, fetchImpl, env: {} }), /does not match GitHub's SHA-256 digest/);
  assert.equal(fs.readFileSync(path.join(dest, 'keep.txt'), 'utf8'), 'old engine');
  assert.ok(!fs.existsSync(path.join(root, asset.name)), 'archive removed');
  await assert.rejects(installEngine(dest, { release: { tag_name: 'b2' }, asset: { ...asset, digest: undefined }, fetchImpl, env: {}, requireDigest: true }), /no SHA-256 digest/);
  assert.equal(fs.readFileSync(path.join(dest, 'keep.txt'), 'utf8'), 'old engine');
  fs.rmSync(root, { recursive: true, force: true });
});
{
  const { engineDue, speedOk, regressionsIn, engineRegressions, interruptedTrial, ENGINE_EVERY_MS } = await import('./eval/autopilot.mjs');
  const now = Date.parse('2026-12-17T12:00:00Z');
  check('engineDue: a newer build, not rejected, at most weekly', () => {
    assert.equal(engineDue({}, 'b12098', 'b13435', buildNumber, now), true);
    assert.equal(engineDue({}, 'b13435', 'b13435', buildNumber, now), false);
    assert.equal(engineDue({}, 'b13500', 'b13435', buildNumber, now), false);
    assert.equal(engineDue({}, null, 'b13435', buildNumber, now), true);
    assert.equal(engineDue({}, 'b12098', 'v1.2.0', buildNumber, now), false);
    assert.equal(engineDue({ engineRejected: { tag: 'b13435' } }, 'b12098', 'b13435', buildNumber, now), false);
    assert.equal(engineDue({ engineRejected: { tag: 'b13400' } }, 'b12098', 'b13435', buildNumber, now), true);
    assert.equal(ENGINE_EVERY_MS, 7 * 86400000);
    assert.equal(engineDue({ engineTriedAt: '2026-12-12T12:00:00Z' }, 'b12098', 'b13435', buildNumber, now), false); // 5 days ago
    assert.equal(engineDue({ engineTriedAt: '2026-12-10T12:00:00Z' }, 'b12098', 'b13435', buildNumber, now), true); // 7 days ago
  });
  check('speedOk: a 2,000-read + 300-written turn at most 5% slower, an answer required', () => {
    // before: 2000/200 + 300/20 = 10 + 15 = 25 s; the limit is 26.25 s.
    const before = { prompt: 200, gen: 20 };
    assert.equal(speedOk(before, { prompt: 200, gen: 19 }), true); // 10 + 15.79 = 25.79
    assert.equal(speedOk(before, { prompt: 200, gen: 18 }), false); // 10 + 16.67 = 26.67
    assert.equal(speedOk(before, { prompt: 160, gen: 20 }), false); // 12.5 + 15 = 27.5
    assert.equal(speedOk(before, { prompt: 150, gen: 30 }), true); // reads slower, 13.33 + 10 = 23.33 overall faster
    // The measured case: b12098 657/23.8 (3.05 + 12.61 = 15.65 s) vs b13435 558/36.5 (3.58 + 8.22 = 11.80 s).
    assert.equal(speedOk({ prompt: 656.6, gen: 23.8 }, { prompt: 558.3, gen: 36.5 }), true);
    assert.equal(speedOk(before, null), false);
    assert.equal(speedOk(before, { prompt: 300, gen: 0 }), false);
    assert.equal(speedOk(before, { prompt: 0, gen: 30 }), false);
    assert.equal(speedOk(null, { prompt: 50, gen: 5 }), true); // the old build didn't answer: any working build is better
  });
  check('regressionsIn: the REGRESSION lines of a lesson run', () => {
    assert.deepEqual(regressionsIn('PASS a  1s\nREGRESSION web-qa-3\nFAIL x\nREGRESSION calendar-1\n  REGRESSION not-at-start\n'), ['web-qa-3', 'calendar-1']);
    assert.deepEqual(regressionsIn('No taught lesson regressed.'), []);
  });
  check('engineRegressions: only lessons that fail on the new build and not on the old one', () => {
    // The first real trial: four travel lessons failed on both builds, the job hunt only on the new one (say).
    assert.deepEqual(engineRegressions(['l3-drive-or-fly', 'l7-flight-fixed', 'l14-job-hunt'], ['l3-drive-or-fly', 'l7-flight-fixed']), ['l14-job-hunt']);
    assert.deepEqual(engineRegressions(['a', 'b'], ['a', 'b']), []);
    assert.deepEqual(engineRegressions(['a', 'b'], []), ['a', 'b']);
    assert.deepEqual(engineRegressions([], ['a']), []);
    // Passed on the old build once, then on a third try on the new one: flaky, not the engine (2026-12-18).
    assert.deepEqual(engineRegressions(['l7-flexible-month', 'l9-cross-check', 'l20-store-prices'], [], ['l20-store-prices']), ['l20-store-prices']);
    assert.deepEqual(engineRegressions(['a', 'b'], ['a'], ['a', 'b']), ['b']);
    assert.deepEqual(engineRegressions(['a', 'b'], [], []), []);
  });
  check('interruptedTrial: undone only when recorded, the old build kept, and its run gone', () => {
    const t = { from: 'b12098', to: 'b13435' };
    const dead = () => false, live = () => true;
    // The 2026-12-17 crash: the record and llama.cpp-prev were left behind, pid 7220 gone after the restart.
    assert.deepEqual(interruptedTrial({ engineTrialActive: t, pid: 7220 }, true, dead), t);
    assert.equal(interruptedTrial({ engineTrialActive: t, pid: 7220 }, true, live), null); // still running
    assert.deepEqual(interruptedTrial({ engineTrialActive: t, pid: null }, true, live), t); // no run recorded
    assert.equal(interruptedTrial({ engineTrialActive: t, pid: 7220 }, false, dead), null); // nothing to put back
    assert.equal(interruptedTrial({ pid: 7220 }, true, dead), null); // no trial recorded
  });
}

console.log(failed ? `\n${failed} check(s) failed` : '\nall checks passed');
process.exitCode = failed ? 1 : 0;
