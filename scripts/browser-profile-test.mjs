// A leftover browser holding the Agent profile is ended, and nothing else ever is.
// Run: node scripts/browser-profile-test.mjs  (nothing is actually stopped: a stand-in runs instead)
import { EventEmitter } from 'node:events';
import path from 'node:path';
import { endProfileProcesses, newPageOn, PROFILE_IN_USE, PROFILE_ROOT, whileOpen } from '../server/browser.js';

let failed = 0;
const check = (name, ok) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}`); if (!ok) failed++; };
let attempted = 0;
const never = async () => { attempted++; return { stdout: '1' }; };

// The error of 2026-10-22: Brave kept the profile after the idle browser was closed.
check('"Opening in existing browser session" is recognized', PROFILE_IN_USE.test('browserType.launchPersistentContext: Opening in existing browser session. This usually means that the profile is already in use by another instance of Chromium.'));
check('an unrelated launch error is not', !PROFILE_IN_USE.test('Executable doesn\'t exist at C:\\brave.exe'));
check('the user\'s own Brave profile is never touched', await endProfileProcesses('C:/Users/you/AppData/Local/BraveSoftware/Brave-Browser/User Data', never) === 0);
check('a folder that only starts like the profile root is never touched', await endProfileProcesses(`${PROFILE_ROOT}-keep-123`, never) === 0);
check('the profile root itself is never touched', await endProfileProcesses(PROFILE_ROOT, never) === 0);
check('...and no stop command was even tried for any of them', attempted === 0);
let seen = null;
await endProfileProcesses(path.join(PROFILE_ROOT, 'brave'), async (cmd, args, opts) => { seen = { cmd, args, dir: opts.env.AS_PROFILE_DIR }; return { stdout: '1' }; });
check('the Agent profile is: only browsers whose command line has that folder', !!seen && seen.dir === path.join(PROFILE_ROOT, 'brave') && (process.platform !== 'win32' || /Contains\(\$d\)/.test(seen.args.join(' ')) && /brave\|chrome/.test(seen.args.join(' '))));

// A task that starts as the idle profile browser closes gets a fresh one (stand-in browsers, the real
// error of browse-hard-4); any other error still fails.
{
  const closing = { newPage: async () => { throw new Error('browserContext.newPage: Target page, context or browser has been closed'); } };
  const fresh = { newPage: async () => 'page' };
  let asked = 0;
  const got = await newPageOn(async () => (asked++ ? fresh : closing));
  check('profile: a closing browser is asked for again, and the fresh one used', got.ctx === fresh && got.page === 'page' && asked === 2);
  const other = await newPageOn(async () => ({ newPage: async () => { throw new Error('net::ERR_FAILED'); } })).then(() => 'opened', (e) => e.message);
  check('profile: another error is not retried', other === 'net::ERR_FAILED');
  let once = 0;
  const open = await newPageOn(async () => { once++; return fresh; });
  check('profile: a working browser is asked for once', open.page === 'page' && once === 1);
  // A browser ended from outside during its start leaves Playwright waiting forever (new install, 2026-12-21).
  const hung = () => Object.assign(new EventEmitter(), { closed: 0, newPage: () => new Promise(() => {}), close() { this.closed++; return new Promise(() => {}); } });
  const dying = hung();
  let calls = 0;
  setTimeout(() => dying.emit('close', dying), 20);
  const started = Date.now();
  const back = await newPageOn(async () => (calls++ ? fresh : dying), 5000);
  check('profile: a browser that dies while opening a tab is replaced at once', back.ctx === fresh && calls === 2 && Date.now() - started < 2000);
  const silent = hung();
  let told = 0;
  silent.on('close', () => { told++; });
  calls = 0;
  const after = await newPageOn(async () => (calls++ ? fresh : silent), 50);
  check('profile: a browser that stops answering is ended, reported closed and replaced', after.ctx === fresh && silent.closed === 1 && told === 1);
  calls = 0;
  const early = await newPageOn(async () => { if (!calls++) throw new Error('The Agent profile browser has been closed while it was starting'); return fresh; });
  check('profile: a browser closed during its own start is started again', early.ctx === fresh && calls === 2);
  calls = 0;
  const gone = await newPageOn(async () => { calls++; return hung(); }, 30).then(() => 'opened', (e) => e.message);
  check('profile: two dead browsers in a row are an error, not a wait', /has been closed/.test(gone) && calls === 2);
  const steady = hung();
  check('whileOpen: finished work passes through and leaves no listener', await whileOpen(steady, Promise.resolve(7), 1000) === 7 && steady.listenerCount('close') === 0);
}
console.log(failed ? `\n${failed} check(s) failed` : '\nall checks passed');
process.exit(failed ? 1 : 0);
