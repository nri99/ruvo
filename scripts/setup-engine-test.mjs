// Tests for scripts/setup-engine.mjs in Ruvo, offline: GitHub release lookup errors (rate limits, bad HTTP status,
// unexpected JSON), token headers, archive download error handling, and PowerShell path quoting.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { githubHeaders, psQuote, fetchLlamaAsset, downloadArchive, downloadModel, modelArg, modelChoice, modelMenu, starterTiers, STARTER_MODELS, zipExtractCommand } from './setup-engine.mjs';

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

console.log(failed ? `\n${failed} check(s) failed` : '\nall checks passed');
process.exitCode = failed ? 1 : 0;
