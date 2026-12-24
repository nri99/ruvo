// scripts/tool.mjs exits cleanly after a tool made web requests: a forced exit while fetch's keep-alive sockets were
// still closing crashed Node on Windows ("Assertion failed: !(handle->flags & UV_HANDLE_CLOSING)", exit 3221226505)
// after correct weather and lookup answers, so callers saw a failure (2026-11-19). The web checks are skipped offline.
import { spawn } from 'node:child_process';
let failed = 0;
const check = (name, ok, info = '') => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : ' ' + info}`); if (!ok) failed++; };
const run = (tool, args) => new Promise((resolve) => {
  const p = spawn(process.execPath, ['scripts/tool.mjs', tool, JSON.stringify(args)], { cwd: new URL('..', import.meta.url) });
  let out = '';
  p.stdout.on('data', (d) => { out += d; }); p.stderr.on('data', (d) => { out += d; });
  const t0 = Date.now();
  p.on('close', (code) => resolve({ code, out, sec: (Date.now() - t0) / 1000 }));
});
const quick = await run('dates', { action: 'add', date: '2026-11-19', amount: 3, unit: 'days' });
check('exits promptly with code 0', quick.code === 0 && quick.sec < 5, `${quick.code} ${quick.sec}s`);
const typo = await run('money', { action: 'split', amount: 100, people: 4, tip: 20 });
check('an input name the tool doesn\'t have is refused, not skipped', typo.code === 1 && /no input "tip"/.test(typo.out) && /tip_percent/.test(typo.out), typo.out.slice(0, 200));
check('...and prints the answer', /Sun, November 22, 2026/.test(quick.out), quick.out.slice(0, 200));
const bad = await run('no_such_tool', {});
check('an error still exits with code 1', bad.code === 1, String(bad.code));
// A tool that makes web requests (a dictionary lookup), three times: the crash was intermittent.
for (let i = 0; i < 3; i++) {
  const r = await run('lookup', { kind: 'define', query: 'ephemeral' });
  if (/fetch failed|ENOTFOUND|EAI_AGAIN|network/i.test(r.out) && r.code !== 0) { console.log('skip web checks: offline'); break; }
  check(`web run ${i + 1}: exit code 0`, r.code === 0, `${r.code} ${r.out.slice(-200)}`);
  check(`web run ${i + 1}: no libuv assertion`, !/Assertion failed/.test(r.out), r.out.slice(-200));
}
console.log(failed ? `\n${failed} check(s) failed` : '\nall checks passed');
process.exitCode = failed ? 1 : 0;
