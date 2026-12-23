// API keys pasted in Settings (keystore.js), 2026-11-20: stored encrypted (never readable in the file), used only for a
// call cloud.js already allowed, unreadable to agents' tools, never backed up, gone when deleted. Temp files.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'keystore-'));
process.env.AGENT_STUDIO_CLOUD_KEYS_FILE = path.join(tmp, 'cloud-keys.dat');
process.env.AGENT_STUDIO_SETTINGS_FILE = path.join(tmp, 'settings.json');
process.env.AGENT_STUDIO_CLOUD_CONSENT_FILE = path.join(tmp, 'consent.json');
process.env.AGENT_STUDIO_CHATGPT_AUTH_FILE = path.join(tmp, 'auth.dat');
process.env.AGENT_STUDIO_MASTER_KEY_FILE = path.join(tmp, 'cfg', 'master.key'); // Linux/macOS: never the real one
fs.writeFileSync(process.env.AGENT_STUDIO_SETTINGS_FILE, JSON.stringify({ cloud: { enabled: true } }));
const ks = await import('../server/keystore.js');
const c = await import('../server/cloud.js');
let failed = 0;
const check = (name, ok, info = '') => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : ' ' + info}`); if (!ok) failed++; };
const KEY = 'AIzaSyD-pasted-test-key-0123456789';
c.addPreset('google');
ks.saveKey('google', `  "${KEY}"  `);
const raw = fs.readFileSync(process.env.AGENT_STUDIO_CLOUD_KEYS_FILE, 'utf8');
check('the pasted key is saved, quotes and spaces trimmed', ks.storedKey('google') === KEY && ks.hasKey('google'));
check('the file never holds the key readably (encrypted)', !raw.includes(KEY) && !raw.includes(Buffer.from(KEY).toString('base64').slice(0, 20)) && (process.platform !== 'win32' || raw.startsWith('dpapi:')), raw.slice(0, 20));
if (process.platform !== 'win32') {
  // Linux/macOS (2026-12-04): AES-256-GCM under a master key in an owner-only file, never base64 alone.
  const mk = process.env.AGENT_STUDIO_MASTER_KEY_FILE;
  check('Linux/macOS: the key file is AES-GCM encrypted, not just encoded', raw.startsWith('aesgcm:') && !raw.startsWith('plain:'), raw.slice(0, 12));
  check('Linux/macOS: the master key file is owner-only (0600) and 32 bytes', (fs.statSync(mk).mode & 0o777) === 0o600 && Buffer.from(fs.readFileSync(mk, 'utf8').trim(), 'base64').length === 32);
  const other = fs.readFileSync(mk, 'utf8'); fs.writeFileSync(mk, Buffer.alloc(32, 7).toString('base64'));
  const { unprotect } = await import('../server/chatgpt.js');
  check('Linux/macOS: the key file is tied to its master key (a tampered blob fails)', (() => { try { unprotect(raw.slice(0, -4) + 'AAAA'); return false; } catch { return true; } })());
  fs.writeFileSync(mk, other, { mode: 0o600 });
}
const { isSecretPath: secretPath } = await import('../server/tools.js');
check('agents cannot read the Linux/macOS master key file', secretPath('/home/you/.config/agent-studio/master.key') && secretPath(path.join(os.homedir(), '.config', 'agent-studio', 'master.key')));
check('the settings file holds no key', !fs.readFileSync(process.env.AGENT_STUDIO_SETTINGS_FILE, 'utf8').includes(KEY));
for (const bad of ['short', 'has two words in it here ok', '']) {
  let msg = '';
  try { ks.checkKey(bad); } catch (e) { msg = e.message; }
  check(`a bad paste is refused without repeating it ("${bad.slice(0, 12)}")`, msg && (!bad || !msg.includes(bad)), msg);
}
const calls = [];
const fakeFetch = async (url, init = {}) => { calls.push({ url: String(url), auth: init.headers?.authorization || '' }); return new Response('data: {"choices":[{"delta":{"content":"ok"}}]}\n\ndata: [DONE]\n\n', { status: 200 }); };
const noEnv = {};
let err = '';
try { await c.chatCloud({ model: 'cloud:google/gemini-2.5-pro', messages: [{ role: 'user', content: 'hi' }] }, { fetchImpl: fakeFetch, env: noEnv }); } catch (e) { err = e.message; }
check('a saved key alone doesn\'t send anything without the owner\'s permission', /permission/.test(err) && !calls.length, err);
c.setConsent('google', true);
await c.chatCloud({ model: 'cloud:google/gemini-2.5-pro', messages: [{ role: 'user', content: 'hi' }] }, { fetchImpl: fakeFetch, env: noEnv });
check('with permission, the call uses the saved key (no environment variable needed)', calls.length === 1 && calls[0].auth === `Bearer ${KEY}`);
c.setProvider('openrouter', { name: 'OpenRouter', baseUrl: 'https://openrouter.ai/api/v1', models: 'x/y' });
c.setConsent('openrouter', true);
check('a provider can be added without any key variable name', c.cloudConfig().providers.openrouter.keyEnv === '');
check('...and says to paste a key when it has none', /paste it in Settings/.test(c.cloudBlock('cloud:openrouter/x/y', { env: noEnv })), c.cloudBlock('cloud:openrouter/x/y', { env: noEnv }));
check('a key variable still works when set (and the pasted key wins)', c.providerKey('google', { GEMINI_API_KEY: 'from-env-key-123456789' }) === KEY);
ks.deleteKey('google');
check('deleting the key: gone, and the next call is blocked before sending', !ks.hasKey('google') && /No API key/.test(c.cloudBlock('cloud:google/gemini-2.5-pro', { env: noEnv })));
// Agents can't reach the file, and backups skip it.
const { isSecretPath, createTools } = await import('../server/tools.js');
const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Z]:)/, '$1')), '..');
check('agents\' file tools refuse the key file', isSecretPath(path.join(ROOT, 'data', 'cloud-keys.dat')) && isSecretPath(path.join(ROOT, 'data', 'cloud-keys.dat.tmp')));
const tools = createTools({ id: 't', name: 't', role: 'it', workspace: tmp, browser: null, messages: [{ role: 'user', content: 'fix my pc' }], extraTools: [], currentRequest: () => '', recordFileChange: () => {}, setActivity: () => {}, askUser: async () => '', hub: { broadcast: () => {} } });
const ask = await tools.run_command.approval({ command: 'Get-Content C:\\Users\\me\\dev\\agent-studio\\data\\cloud-keys.dat' });
check('a command touching the key file asks first, even with auto-approve', ask?.critical === true, JSON.stringify(ask));
const pyAsk = await tools.run_python.approval({ code: 'print(open("data/cloud-keys.dat").read())' });
check('...and Python code too', pyAsk?.critical === true, JSON.stringify(pyAsk));
const backup = fs.readFileSync(path.join(ROOT, 'scripts', 'backup-drive.mjs'), 'utf8');
const never = new RegExp(backup.match(/const NEVER = \/(.+)\/i;/)[1], 'i'); // copies of a private file (set aside, half-written) stay home like the file itself
check('a backup leaves out private files and every copy of them, and still takes ordinary data', ['records.json', 'records.json.damaged-2027-01-05', 'finance.json.damaged-2027-01-05', 'finance.json.5.tmp', 'email.json.bak', 'auth.json.old', 'transactions.json'].every((f) => never.test(f)) && !['agents.json', 'schedules.json', 'watches.json', 'schedules.json.damaged-2027-01-05'].some((f) => never.test(f)));
const NEVER = new RegExp(backup.match(/const NEVER = \/(.+)\/i;/)[1], 'i');
check('backups skip the key file and the ChatGPT sign-in file', NEVER.test('cloud-keys.dat') && NEVER.test('chatgpt-auth.dat') && !NEVER.test('agents.json'));
fs.rmSync(tmp, { recursive: true, force: true });
console.log(failed ? `\n${failed} check(s) failed` : '\nall checks passed');
process.exitCode = failed ? 1 : 0;
