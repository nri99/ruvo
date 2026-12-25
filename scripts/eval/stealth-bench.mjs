// Stealth benchmark: does the agents' browser get past the bot walls that blocked them most? Opens one
// public page on each of the sites agents were blocked on most often (counted from lesson runs,
// 2026-10-29), in each browser setup, and records which were blocked. No sign-ins, no forms, one visit
// per site and setup. Results in data/stealth-bench.json. Run: node scripts/eval/stealth-bench.mjs [--setups a,b]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { detectBlock, findBrave, humanize, startRealBrowser, STEALTH_ARGS, warmUp, withStealth } from '../../server/browser.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const OUT = path.join(ROOT, 'data', 'stealth-bench.json');

// Most blocked first (times blocked in lesson runs).
export const SITES = [
  ['opentable.com', 'https://www.opentable.com/s?term=italian&metroId=4'],
  ['indeed.com', 'https://www.indeed.com/jobs?q=it+support&l=Remote'],
  ['booking.com', 'https://www.booking.com/searchresults.html?ss=Denver&checkin=2026-12-08&checkout=2026-12-11&group_adults=1&no_rooms=1'],
  ['yelp.com', 'https://www.yelp.com/search?find_desc=Plumbers&find_loc=Springfield%2C+TN'],
  ['usaa.com', 'https://www.usaa.com/'],
  ['nhtsa.gov', 'https://www.nhtsa.gov/vehicle/2018/HONDA/CIVIC/4%252520DR/FWD'],
  ['airportrentalcars.com', 'https://www.airportrentalcars.com/'],
  ['justanswer.com', 'https://www.justanswer.com/car/'],
  ['expedia.com', 'https://www.expedia.com/Hotel-Search?destination=Denver&startDate=2026-12-08&endDate=2026-12-11'],
  ['statefarm.com', 'https://www.statefarm.com/insurance/auto'],
  ['hyatt.com', 'https://www.hyatt.com/'],
  ['payscale.com', 'https://www.payscale.com/research/US/Job=IT_Support_Specialist/Salary'],
];

// Browser setups: how the agents' browser started before stealth, and with it.
const SETUPS = {
  'headless-plain': { headless: true, stealth: false },
  'headless-stealth': { headless: true, stealth: true },
  'window-stealth': { headless: false, stealth: true },
  // Chrome started the way a person starts it (none of Playwright's launch switches, no --enable-automation),
  // then attached to over its debugging port, the way nodriver and browser-use run a real browser.
  'real-chrome': { real: true, stealth: true },
  // The same, and each site's home page first with some mouse movement and scrolling: Akamai and DataDome
  // score how a visitor behaves before the page asked for.
  'real-chrome-warm': { real: true, stealth: true, warm: true },
  // What agents get (browser.js, 2026-10-30): Brave started for real, the page directly, and the warm-up
  // try only when it shows a bot check.
  'agent': { real: true, brave: true, stealth: true, agent: true },
  'brave-warm': { real: true, brave: true, stealth: true, warm: true },
  // What agents get, attached with patchright instead of Playwright (2026-11-02, the owner approved
  // trying it): the 2026-10-29 try predates the real browser; its protocol fixes may still matter here.
  // Result: 11 vs 9 run first, 9 vs 10 run second, so the order decides, not the build (20 each). Not used.
  // Needs `npm install --no-save patchright@1.64.1` to run again.
  'agent-patchright': { real: true, brave: true, stealth: true, agent: true, patchright: true },
};
// Also tried (2026-10-29): patchright, Playwright with the automation-protocol leaks removed. Same 8 of 12
// open, headless or in a window, so it isn't used. What's left blocked goes to the user (agent.js
// botCheckHandoff).
// 2026-10-30, fresh runs: window-stealth 8/12; real-chrome 9 (OpenTable opens); real-chrome-warm 10 twice
// (Yelp too); agent 9 (Yelp's DataDome flags the direct visit, so a warm-up after it is too late). Then the
// sites grew wary of the repeated visits: brave-warm 7, real-chrome-warm 6 within 25 minutes. Compare
// setups only on runs hours apart.

async function visit(browser, setup, url) {
  let ctx;
  if (setup.real) {
    // A real browser's own context: its user agent, no overrides (a fresh profile per setup stands in
    // for a fresh context).
    ctx = browser.contexts()[0];
  } else {
    const probe = await browser.newPage();
    const userAgent = (await probe.evaluate(() => navigator.userAgent)).replace('HeadlessChrome', 'Chrome');
    await probe.close();
    ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, userAgent, locale: 'en-US' });
    if (setup.stealth) await withStealth(ctx, userAgent);
  }
  const page = await ctx.newPage();
  const t0 = Date.now();
  try {
    if (setup.warm) {
      await page.goto(new URL(url).origin, { waitUntil: 'domcontentloaded', timeout: 30000 }).catch(() => {});
      await humanize(page);
    }
    let res = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30000 });
    if (setup.warm) await humanize(page);
    await page.waitForTimeout(6000); // bot checks that pass themselves ("Just a moment...") take a few seconds
    let title = await page.title();
    let text = await page.evaluate(() => document.body?.innerText || '');
    // As agents read pages: a blocked page gets the warm-up try (browser.js warmUp).
    if (setup.agent && (detectBlock(title, text) || (res && res.status() >= 400)) && await warmUp(page, url).catch(() => false)) {
      res = null;
      await page.waitForTimeout(3000);
      title = await page.title();
      text = await page.evaluate(() => document.body?.innerText || '');
    }
    const why = detectBlock(title, text) || (res && res.status() >= 400 ? `HTTP ${res.status()}` : '');
    return { ok: !why, why, chars: text.length, ms: Date.now() - t0 };
  } catch (e) {
    return { ok: false, why: e.message.split('\n')[0].slice(0, 120), ms: Date.now() - t0 };
  } finally {
    if (setup.real) await page.close().catch(() => {}); else await ctx.close();
  }
}

// A browser started the way the Agent profile browser starts (startRealBrowser), on a fresh profile in a
// temporary folder, window off screen. Returns { browser: { contexts }, close }.
async function realChrome(brave, patchright = false) {
  const lib = patchright ? (await import('patchright')).chromium : chromium;
  const os = await import('node:os');
  const exe = brave ? findBrave() : [process.env.ProgramFiles, process.env['ProgramFiles(x86)'], process.env.LOCALAPPDATA].filter(Boolean)
    .map((d) => path.join(d, 'Google', 'Chrome', 'Application', 'chrome.exe')).find((p) => fs.existsSync(p));
  if (!exe) throw new Error(`${brave ? 'Brave' : 'Chrome'} is not installed`);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stealth-bench-'));
  const ctx = await startRealBrowser(exe, dir, ['--window-position=-2400,-2400', '--window-size=1280,880', '--no-first-run', '--no-default-browser-check', '--lang=en-US'], 45000, lib);
  return { browser: { contexts: () => [ctx] }, close: async () => { await ctx.close(); await new Promise((r) => setTimeout(r, 1500)); fs.rmSync(dir, { recursive: true, force: true }); } };
}

export async function runBench({ setups = Object.keys(SETUPS), sites = SITES } = {}) {
  const results = {};
  for (const name of setups) {
    const s = SETUPS[name];
    const args = s.stealth ? STEALTH_ARGS : ['--disable-blink-features=AutomationControlled'];
    const real = s.real ? await realChrome(s.brave, s.patchright) : null;
    const browser = real ? real.browser : await chromium.launch({ channel: 'chrome', headless: s.headless, args: s.headless ? args : [...args, '--window-position=-2400,-2400'] });
    try {
      results[name] = {};
      for (const [host, url] of sites) {
        results[name][host] = await visit(browser, s, url);
        const r = results[name][host];
        console.log(`${name.padEnd(17)} ${host.padEnd(22)} ${r.ok ? 'open   ' : 'BLOCKED'} ${r.why || ''}`);
      }
    } finally { if (real) await real.close(); else await browser.close(); }
  }
  return results;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const i = process.argv.indexOf('--setups');
  const results = await runBench(i > 0 ? { setups: process.argv[i + 1].split(',') } : {});
  const summary = Object.fromEntries(Object.entries(results).map(([k, v]) => [k, `${Object.values(v).filter((r) => r.ok).length}/${Object.keys(v).length} open`]));
  console.log('\n', summary);
  let past = [];
  try { past = JSON.parse(fs.readFileSync(OUT, 'utf8')); } catch { /* first run */ }
  fs.writeFileSync(OUT, JSON.stringify([...past, { at: new Date().toISOString(), summary, results }].slice(-30), null, 1));
}
