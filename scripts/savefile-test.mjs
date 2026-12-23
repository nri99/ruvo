// Saving data files over a briefly locked file on Windows (server/savefile.js): agents.json wasn't saved when antivirus or
// the indexer had it open ("EPERM: operation not permitted, rename", 2026-11-27), and every failure said to free disk space.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { looksCutOff, renameRetry, renameRetrySync, saveErrorMessage, writeFileAtomic } from '../server/savefile.js';

let failed = 0;
const check = (name, ok, info = '') => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : ` ${info}`}`); if (!ok) failed++; };
const err = (code) => Object.assign(new Error(`${code}: operation failed, rename 'a.tmp' -> 'a'`), { code });
const delays = [0, 0, 0];

// A rename that fails `times` times with `code`, then works.
const flaky = (code, times) => { let calls = 0; const fn = (...a) => { calls++; if (calls <= times) throw err(code); return a; }; fn.calls = () => calls; return fn; };

{
  const r = flaky('EPERM', 2);
  await renameRetry('a.tmp', 'a', { platform: 'win32', rename: async (...a) => r(...a), delays });
  check('Windows: a rename refused twice while the file is open is retried and saved', r.calls() === 3);
}
for (const code of ['EACCES', 'EBUSY']) {
  const r = flaky(code, 1);
  await renameRetry('a.tmp', 'a', { platform: 'win32', rename: async (...a) => r(...a), delays });
  check(`Windows: ${code} is retried too`, r.calls() === 2);
}
{
  const r = flaky('EPERM', 99);
  const e = await renameRetry('a.tmp', 'a', { platform: 'win32', rename: async (...a) => r(...a), delays }).then(() => null, (x) => x);
  check('a file that stays locked gives up after the retries, with the error', e?.code === 'EPERM' && r.calls() === delays.length + 1, `calls ${r.calls()}`);
}
{
  const r = flaky('ENOSPC', 1);
  const e = await renameRetry('a.tmp', 'a', { platform: 'win32', rename: async (...a) => r(...a), delays }).then(() => null, (x) => x);
  check('a full disk is not retried', e?.code === 'ENOSPC' && r.calls() === 1);
}
{
  const r = flaky('EPERM', 1);
  const e = await renameRetry('a.tmp', 'a', { platform: 'linux', rename: async (...a) => r(...a), delays }).then(() => null, (x) => x);
  check('Linux: EPERM is a real permission problem, not retried', e?.code === 'EPERM' && r.calls() === 1);
}
{
  const r = flaky('EBUSY', 2);
  renameRetrySync('a.tmp', 'a', { platform: 'win32', rename: r, delays: [1, 1, 1] });
  check('the shutdown save (synchronous) retries the same way', r.calls() === 3);
  const s = flaky('EPERM', 99);
  let threw = null;
  try { renameRetrySync('a.tmp', 'a', { platform: 'win32', rename: s, delays: [0, 0] }); } catch (e) { threw = e; }
  check('...and gives up with the error', threw?.code === 'EPERM' && s.calls() === 3);
}
{
  // The real file system: the tmp file replaces the old one.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'savefile-'));
  const file = path.join(dir, 'agents.json');
  fs.writeFileSync(file, '[1]');
  fs.writeFileSync(`${file}.tmp`, '[2]');
  await renameRetry(`${file}.tmp`, file);
  // A file cut off by a power cut reads as an empty list: what is left of it is set aside before the next save.
  const set = () => fs.readdirSync(dir).filter((f) => /damaged/.test(f)), bills = path.join(dir, 'records.json'), whole = JSON.stringify([{ title: 'Power', amount: 90 }, { title: 'Water', amount: 40 }], null, 1);
  writeFileAtomic(bills, whole); writeFileAtomic(bills, whole);
  check('a sound file is replaced with no copy and no leftovers', !set().length && fs.readdirSync(dir).filter((f) => /tmp/.test(f)).length === 0 && fs.readFileSync(bills, 'utf8') === whole, fs.readdirSync(dir).join());
  fs.writeFileSync(bills, whole.slice(0, 45));
  writeFileAtomic(bills, '[]');
  check('a cut-off file is set aside before it is replaced', set().length === 1 && /Power/.test(fs.readFileSync(path.join(dir, set()[0]), 'utf8')) && fs.readFileSync(bills, 'utf8') === '[]', set().join());
  const mail = path.join(dir, 'email.json');
  fs.writeFileSync(mail, '{"accounts":[{"pass');
  writeFileAtomic(mail, '{}', { secret: true });
  check('a file with sign-ins leaves no copy behind', set().length === 1, set().join());
  const cut = (t) => { const f = path.join(dir, 'x.json'); fs.writeFileSync(f, t); return looksCutOff(f); };
  check('whole, empty, spaced and BOM files are not called damaged; cut and zeroed ones are', ![' {"a":1}\n', '', '[]', '\uFEFF[1]\r\n'].some(cut) && ['{"a":1', '[1,', '\0\0\0\0'].every(cut) && !looksCutOff(path.join(dir, 'none.json')));
  check('a real save replaces the file', fs.readFileSync(file, 'utf8') === '[2]' && !fs.existsSync(`${file}.tmp`));
  fs.rmSync(dir, { recursive: true, force: true });
}

// Changing part of settings.json (readJsonForUpdate, updateJsonFile): an unreadable file used to read as {} and be saved
// as {} plus the one change, wiping everything else.
{
  const { readJsonForUpdate, updateJsonFile, writeFileAtomic } = await import('../server/savefile.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'settings-update-'));
  const file = path.join(dir, 'settings.json');
  check('no settings file yet: starts from the fallback', JSON.stringify(readJsonForUpdate(file)) === '{}' && JSON.stringify(readJsonForUpdate(file, { a: 1 })) === '{"a":1}');
  fs.writeFileSync(file, '');
  check('an empty file starts from the fallback too', JSON.stringify(readJsonForUpdate(file)) === '{}');
  fs.writeFileSync(file, JSON.stringify({ port: 4790, backupDir: 'G:\\Backups', cloud: { enabled: true, prices: { x: 1 } } }));
  const saved = updateJsonFile(file, (s) => { s.slots = 2; });
  const back = JSON.parse(fs.readFileSync(file, 'utf8'));
  check('a change keeps every other setting', saved.slots === 2 && back.slots === 2 && back.port === 4790 && back.backupDir === 'G:\\Backups' && back.cloud.prices.x === 1);
  check('...and leaves no temp file behind', fs.readdirSync(dir).join() === 'settings.json');
  const handEdited = '{\n  "port": 4790,\n  "backupDir": "G:\\\\Backups",\n}\n'; // a trailing comma
  fs.writeFileSync(file, handEdited);
  let thrown = null;
  try { updateJsonFile(file, (s) => { s.slots = 3; }); } catch (e) { thrown = e; }
  check('a settings file with a mistake is refused, not replaced', !!thrown && /has a mistake in it/.test(thrown.message) && /wasn't changed/.test(thrown.message) && fs.readFileSync(file, 'utf8') === handEdited, thrown?.message);
  writeFileAtomic(file, '{"a":2}');
  check('writeFileAtomic writes the whole file', fs.readFileSync(file, 'utf8') === '{"a":2}' && fs.readdirSync(dir).join() === 'settings.json');
  const blocked = path.join(dir, 'blocked');
  fs.mkdirSync(path.join(blocked, 'inside'), { recursive: true }); // a folder where the file should go: the rename fails
  let wErr = null;
  try { writeFileAtomic(blocked, 'x'); } catch (e) { wErr = e; }
  check('a write that fails throws and leaves no temp file behind', !!wErr && !fs.readdirSync(dir).some((f) => f.endsWith('.tmp')), fs.readdirSync(dir).join());
  fs.rmSync(blocked, { recursive: true, force: true });
  // The real writers: Settings → Cloud models (cost.js) and the engine settings (llm.js) on the same broken file.
  fs.writeFileSync(file, handEdited);
  // Everything those modules could touch points into the temp folder, never data/.
  for (const [k, f] of [['SETTINGS_FILE', 'settings.json'], ['CLOUD_CONSENT_FILE', 'consent.json'], ['CLOUD_KEYS_FILE', 'keys.dat'], ['CHATGPT_AUTH_FILE', 'auth.dat'], ['TRACE_DIR', 'traces'], ['BILLING_FILE', 'billing.json']]) process.env[`AGENT_STUDIO_${k}`] = path.join(dir, f);
  process.env.AGENT_STUDIO_DATA = dir;
  const cost = await import('../server/cost.js');
  let capErr = null;
  try { cost.setMonthlyCap(20); } catch (e) { capErr = e; }
  let priceErr = null;
  try { cost.setPrice('cloud:test/m', { in: 1, out: 2 }); } catch (e) { priceErr = e; }
  check('the monthly cap and a price change refuse a broken settings.json and leave it as it was', /has a mistake/.test(capErr?.message) && /has a mistake/.test(priceErr?.message) && fs.readFileSync(file, 'utf8') === handEdited);
  const cloud = await import('../server/cloud.js');
  let onErr = null;
  try { cloud.setCloudEnabled(false); } catch (e) { onErr = e; }
  check('turning cloud models on or off does too', /has a mistake/.test(onErr?.message) && fs.readFileSync(file, 'utf8') === handEdited);
  fs.writeFileSync(file, JSON.stringify({ port: 4790 }));
  cost.setMonthlyCap(20);
  check('a readable file takes the change and keeps the rest', JSON.parse(fs.readFileSync(file, 'utf8')).port === 4790 && JSON.parse(fs.readFileSync(file, 'utf8')).cloud.monthlyCapUsd === 20);
  delete process.env.AGENT_STUDIO_SETTINGS_FILE;
  fs.rmSync(dir, { recursive: true, force: true });
}

const full = saveErrorMessage(err('ENOSPC'));
const locked = saveErrorMessage(err('EPERM'));
const other = saveErrorMessage(err('EIO'));
check('a full disk says to free up space', /disk is full/.test(full) && /Free up disk space/.test(full));
check('a locked file names the cause, not disk space', /Another program had the file open/.test(locked) && !/disk/i.test(locked) && /tries again/.test(locked));
check('another error keeps its message and does not blame disk space', /EIO/.test(other) && !/disk space/i.test(other));

console.log(failed ? `\n${failed} check(s) failed` : '\nall checks passed');
process.exit(failed ? 1 : 0);
