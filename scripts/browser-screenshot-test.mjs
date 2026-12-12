// browser_open's screenshot option (2026-12-12): one call opens the page and saves a JPEG of it in the workspace,
// because scripts/tool.mjs starts a fresh browser per call, so a later browser_look finds no page. Checks: the file
// holds exactly the captured bytes under a .jpg name, paths outside the workspace are refused, and a refused capture
// (a sign-in page) is a note while the page listing still comes back. No real browser or network.
// Never calls process.exit(0) (Windows libuv assertion safety).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createTools } from '../server/tools.js';

let failed = 0;
const check = (name, ok, info = '') => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : ' ' + info}`);
  if (!ok) failed++;
};

const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'shot-test-'));
const PIXELS = Buffer.from('fake-jpeg-bytes-123');
let captureError = null;
const browser = {
  page: { url: () => 'https://www.nps.gov/yell/planyourvisit/hours.htm', isClosed: () => false },
  open: async (url) => `URL: ${url}\nTitle: A house\n[1] link "Photos"`,
  capture: async () => { if (captureError) throw new Error(captureError); return PIXELS.toString('base64'); },
};
const changes = [];
const tools = createTools({ workspace: ws, messages: [], currentRequest: () => 'show me the house', workBudget: 0, sandbox: false, browser, setActivity: () => {}, extraTools: [], hub: { broadcast() {} }, recordFileChange: (c) => changes.push(c), askUser: async () => '' });
const run = (args) => tools.browser_open.run(args, {}).then((r) => String(r?.text ?? r), (e) => `ERROR ${e.message}`);

check('browser_open offers a screenshot input', !!tools.browser_open.schema.function?.parameters?.properties?.screenshot
  || !!tools.browser_open.schema.parameters?.properties?.screenshot, JSON.stringify(tools.browser_open.schema).slice(0, 300));

{
  const out = await run({ url: 'https://www.nps.gov/yell/planyourvisit/hours.htm', screenshot: 'house.png' });
  const file = path.join(ws, 'house.jpg');
  check('screenshot is saved as .jpg in the workspace', fs.existsSync(file), out.slice(0, 200));
  check('saved file holds exactly the captured image', fs.existsSync(file) && fs.readFileSync(file).equals(PIXELS));
  check('result names the saved file and still lists the page', out.includes(`Screenshot saved: ${file}`) && out.includes('[1] link "Photos"'), out.slice(0, 300));
  check('the saved file is recorded as a file change', changes.some((c) => c.path === file && c.created === true));
}

{
  const outside = path.join(path.dirname(ws), 'escaped-shot');
  fs.rmSync(`${outside}.jpg`, { force: true }); // a leftover from a crashed or mutated run must not decide this check
  const out = await run({ url: 'https://www.nps.gov/yell/planyourvisit/hours.htm', screenshot: '../escaped-shot.jpg' });
  check('a path outside the workspace is refused', !fs.existsSync(`${outside}.jpg`) && /Screenshot not saved: .*outside the workspace/.test(out), out.slice(0, 200));
  check('the page still opens when the screenshot is refused', out.includes('Title: A house'), out.slice(0, 200));
}

{
  captureError = 'This is a sign-in page, so no screenshot is taken.';
  const out = await run({ url: 'https://www.nps.gov/yell/planyourvisit/permits.htm', screenshot: 'login.jpg' });
  check('a sign-in page saves no file', !fs.existsSync(path.join(ws, 'login.jpg')));
  check('a refused capture is a note, not a failed step', /^Screenshot not saved: This is a sign-in page/.test(out) && out.includes('Title: A house'), out.slice(0, 200));
  captureError = null;
}

{
  const before = fs.readdirSync(ws).length;
  const out = await run({ url: 'https://www.nps.gov/yell/planyourvisit/hours.htm' });
  check('without screenshot nothing is saved and no note is added', fs.readdirSync(ws).length === before && !/Screenshot/.test(out) && out.includes('Title: A house'), out.slice(0, 200));
}

fs.rmSync(ws, { recursive: true, force: true });
console.log(failed ? `\n${failed} check(s) failed` : '\nall checks passed');
process.exitCode = failed ? 1 : 0;
