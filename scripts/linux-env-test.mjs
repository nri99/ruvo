// Linux parity: saved tools launch through bash (not PowerShell syntax), and the agent's description
// of a Linux computer names the distro and graphics card.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { toolScriptCommand } from '../server/tools.js';
import { osReleaseName, lspciGpus, lddMissing, packageManager, linuxLibHint } from '../server/environment.js';
import { needsHeadless, chromeSandboxBlocked } from '../server/browser.js';

let failed = 0;
function check(name, fn) {
  try { fn(); console.log(`ok   ${name}`); } catch (e) { failed++; console.log(`FAIL ${name}\n     ${e.message}`); }
}

// Expected strings written out by hand from bash's quoting rule: inside '...' a quote is written '\''.
check('Linux python saved tool: bash env prefix, python3, quotes escaped', () => {
  assert.equal(
    toolScriptCommand('python', '/home/u/my tools/t.py', { name: "O'Brien" }, 'linux'),
    `TOOL_ARGS='{"name":"O'\\''Brien"}' PYTHONIOENCODING=utf-8 MPLBACKEND=Agg python3 -X utf8 '/home/u/my tools/t.py'`);
});
check('Linux PowerShell saved tool: pwsh -File, clear message without pwsh', () => {
  const cmd = toolScriptCommand('powershell', '/d/t.ps1', { a: 1 }, 'linux');
  assert.match(cmd, /^command -v pwsh >\/dev\/null \|\| \{ echo '[^']*PowerShell 7 \(pwsh\)[^']*'; exit 127; \}; /);
  assert.ok(cmd.endsWith(`TOOL_ARGS='{"a":1}' pwsh -NoProfile -NonInteractive -File '/d/t.ps1'`), cmd);
  assert.ok(!/\$env:/.test(cmd));
});
check('Windows saved tool command is unchanged PowerShell', () => {
  assert.equal(
    toolScriptCommand('python', 'C:\\x\\t.py', { a: 1 }, 'win32'),
    `$env:TOOL_ARGS='{"a":1}'; $env:PYTHONIOENCODING='utf-8'; $env:MPLBACKEND='Agg'; & python -X utf8 'C:\\x\\t.py'; exit $LASTEXITCODE`);
});

// On a real Linux box, run it: the script must receive the arguments intact, quote included.
const hasPy = process.platform !== 'win32' && spawnSync('sh', ['-c', 'command -v python3']).status === 0;
if (hasPy) check('Linux: bash runs the saved python tool with intact arguments', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tool it-'));
  const file = path.join(dir, "it's.py");
  fs.writeFileSync(file, 'import os, json\nprint(json.loads(os.environ["TOOL_ARGS"])["name"])\n');
  const r = spawnSync('bash', ['-lc', toolScriptCommand('python', file, { name: "O'Brien & $HOME" })], { encoding: 'utf8' });
  fs.rmSync(dir, { recursive: true, force: true });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout.trim(), "O'Brien & $HOME");
});

check('browser goes headless only on Linux with no display', () => {
  assert.equal(needsHeadless('linux', {}), true);
  assert.equal(needsHeadless('linux', { DISPLAY: ':0' }), false);
  assert.equal(needsHeadless('linux', { WAYLAND_DISPLAY: 'wayland-0' }), false);
  assert.equal(needsHeadless('win32', {}), false);
  assert.equal(needsHeadless('darwin', {}), false);
});

check('Chromium sandbox off only as root or under the Ubuntu AppArmor user-namespace restriction', () => {
  const file = (v) => ({ read: () => v });
  assert.equal(chromeSandboxBlocked('linux', { euid: 1000, ...file('1\n') }), true);
  assert.equal(chromeSandboxBlocked('linux', { euid: 1000, ...file('0\n') }), false);
  assert.equal(chromeSandboxBlocked('linux', { euid: 1000, read: () => { throw new Error('ENOENT'); } }), false);
  assert.equal(chromeSandboxBlocked('linux', { euid: 0, ...file('0') }), true);
  assert.equal(chromeSandboxBlocked('win32', { euid: 0, ...file('1') }), false);
});

check('ldd: missing libraries listed once', () => {
  const out = '\tlinux-vdso.so.1 (0x00007ffd)\n\tlibgomp.so.1 => not found\n\tlibvulkan.so.1 => not found\n\tlibc.so.6 => /lib/x86_64-linux-gnu/libc.so.6 (0x7f)\n\tlibgomp.so.1 => not found\n';
  assert.deepEqual(lddMissing(out), ['libgomp.so.1', 'libvulkan.so.1']);
  assert.deepEqual(lddMissing('\tlibc.so.6 => /lib/libc.so.6\n'), []);
});
check('package manager from os-release ID / ID_LIKE', () => {
  assert.equal(packageManager('ID=debian\n'), 'apt');
  assert.equal(packageManager('ID=linuxmint\nID_LIKE="ubuntu debian"\n'), 'apt');
  assert.equal(packageManager('ID=fedora\n'), 'dnf');
  assert.equal(packageManager('ID="rocky"\nID_LIKE="rhel centos fedora"\n'), 'dnf');
  assert.equal(packageManager('ID=manjaro\nID_LIKE=arch\n'), 'pacman');
  assert.equal(packageManager('ID="opensuse-tumbleweed"\nID_LIKE="opensuse suse"\n'), 'zypper');
  assert.equal(packageManager('ID=alpine\n'), '');
});
check('library hint names what is missing and the distro command', () => {
  assert.equal(linuxLibHint('engine', [], 'ID=debian'), '');
  const h = linuxLibHint('engine', ['libgomp.so.1'], 'ID=debian\n');
  assert.match(h, /llama\.cpp engine is missing system libraries: libgomp\.so\.1/);
  assert.match(h, /sudo apt install libgomp1 libvulkan1/);
  assert.match(linuxLibHint('browser', ['libnss3.so'], 'ID=fedora\n'), /sudo dnf install [^\n]*\bnss\b/);
  assert.match(linuxLibHint('browser', ['libnss3.so'], 'ID=alpine\n'), /your package manager/);
});

check('os-release PRETTY_NAME, quoted or not', () => {
  assert.equal(osReleaseName('NAME="Debian GNU/Linux"\nPRETTY_NAME="Debian GNU/Linux 12 (bookworm)"\nID=debian\n'), 'Debian GNU/Linux 12 (bookworm)');
  assert.equal(osReleaseName('PRETTY_NAME=Arch Linux\n'), 'Arch Linux');
  assert.equal(osReleaseName('ID=x\n'), '');
});
check('lspci: graphics cards, revision dropped, other devices ignored', () => {
  const out = [
    '00:02.0 VGA compatible controller: Intel Corporation UHD Graphics 630 (rev 02)',
    '01:00.0 3D controller: NVIDIA Corporation GA107M [GeForce RTX 3050 Mobile] (rev a1)',
    '00:1f.3 Audio device: Intel Corporation Cannon Lake PCH cAVS (rev 10)',
    '3D controller: NVIDIA GeForce RTX 4070',
  ].join('\n');
  assert.deepEqual(lspciGpus(out), ['Intel Corporation UHD Graphics 630', 'NVIDIA Corporation GA107M [GeForce RTX 3050 Mobile]', 'NVIDIA GeForce RTX 4070']);
  assert.deepEqual(lspciGpus(''), []);
});

// A second start must stop on the taken port before it ends "leftover" engines (the running Ruvo's model).
{
  const { portFree } = await import('../server/startupcheck.js');
  const net = await import('node:net');
  const busy = net.createServer();
  await new Promise((r) => busy.listen(0, '127.0.0.1', r));
  const port = busy.address().port;
  const taken = await portFree(port);
  await new Promise((r) => busy.close(r));
  const freed = await portFree(port);
  check('a taken port is seen as taken, and free again once released', () => { assert.equal(taken, false); assert.equal(freed, true); });
  const src = fs.readFileSync(new URL('../server/index.js', import.meta.url), 'utf8');
  const { browserOpenCommand } = await import('../server/startupcheck.js');
  check('launchers: the browser opens on the port the server really uses', () => {
    assert.deepEqual(browserOpenCommand('http://localhost:4777', 'win32'), ['cmd.exe', ['/c', 'start', '', 'http://localhost:4777']]);
    assert.deepEqual(browserOpenCommand('http://localhost:4777', 'linux'), ['xdg-open', ['http://localhost:4777']]);
    assert.deepEqual(browserOpenCommand('http://localhost:4777', 'darwin'), ['open', ['http://localhost:4777']]);
    for (const f of ['start.bat', 'start.sh']) {
      const t = fs.readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');
      assert.ok(/AGENT_STUDIO_OPEN_BROWSER=1/.test(t), `${f} asks the server to open the browser`);
      assert.ok(!/localhost:\d/.test(t), `${f} has no fixed port`);
      assert.ok(/22\.19/.test(t), `${f} checks the Node version`);
    }
  });
  check('setup makes the git-ignored models/ folder the README downloads into', () => {
    const t = fs.readFileSync(new URL('../scripts/setup-engine.mjs', import.meta.url), 'utf8');
    assert.ok(/mkdirSync\(MODELS/.test(t) && /const MODELS = path\.join\(ROOT, 'models'\)/.test(t), 'setup-engine creates models/');
    const ignore = fs.readFileSync(new URL('../.gitignore', import.meta.url), 'utf8');
    assert.ok(/^models\/$/m.test(ignore), 'models/ is git-ignored, so a fresh clone lacks it');
  });
  const { configuredPort } = await import('../server/startupcheck.js');
  check('helper scripts find the server port the way the server does, with no settings file yet', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'port-'));
    const file = path.join(tmp, 'settings.json');
    assert.equal(configuredPort({ env: {}, file }), 4777, 'fresh install: no settings.json');
    fs.writeFileSync(file, JSON.stringify({ port: 4802 }));
    assert.equal(configuredPort({ env: {}, file }), 4802, 'settings.json port');
    assert.equal(configuredPort({ env: { PORT: '5000' }, file }), 5000, 'PORT wins, as in index.js');
    fs.writeFileSync(file, '{broken');
    assert.equal(configuredPort({ env: {}, file }), 4777, 'unreadable settings: default');
    fs.rmSync(tmp, { recursive: true, force: true });
    for (const f of ['ask.mjs', 'review.mjs', 'coder-cli.mjs']) {
      const t = fs.readFileSync(new URL(`../scripts/${f}`, import.meta.url), 'utf8');
      assert.ok(/configuredPort\(\)/.test(t) && !/\|\| 4778/.test(t), `${f} uses configuredPort`);
    }
  });
  check('no xdg-open: the server says which address to open instead of a spawn error', () => {
    assert.ok(/\.on\('error', \(\) => console\.log\(`  Open http:\/\/localhost:\$\{PORT\} in your browser\.`\)\)/.test(src));
  });
  check('server start checks the port before it ends leftover engines', () => {
    const at = src.indexOf('await portFree(PORT)'), kill = src.indexOf('await killOrphanedServers()');
    assert.ok(at > 0 && kill > at, `portFree at ${at}, killOrphanedServers at ${kill}`);
  });
}

// The sign-in page named data\initial-password.txt with a Windows backslash, also on Linux (seen on test installs,
// 2026-12-07); the README writes data/initial-password.txt.
check('sign-in page names the password file with a forward slash (right on Windows and Linux)', () => {
  const html = fs.readFileSync(fileURLToPath(new URL('../public/login.html', import.meta.url)), 'utf8');
  assert.match(html, /data\/initial-password\.txt/);
  assert.doesNotMatch(html, /data\\initial-password/);
});

if (failed) { console.log(`\n${failed} check(s) failed`); process.exit(1); }
console.log('\nall checks passed');
