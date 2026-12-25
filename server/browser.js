// Playwright-backed browser. Each agent gets an isolated context (separate cookies/storage), saved
// under data/browser-state so sign-ins and passed checks survive restarts. Pages are described to
// the model as numbered interactive elements.
//
// Which browser: the installed Google Chrome, not Playwright's bundled headless shell. Measured on 22
// sites the agents use (banks, insurers, travel, shopping, jobs, forums): the bundled shell read 13,
// Chrome without a window 17 (USAA, State Farm, Turo, eBay, Best Buy opened), and Chrome with a window
// opened Expedia and JustAnswer as well. So agents start windowless, and an agent whose page hits a
// bot wall switches to a Chrome window placed off-screen and tries again.
import { dayNote } from './pageday.js';
import { decodeW1252 } from './savefile.js';
import { execFile } from 'node:child_process';
import { AsyncLocalStorage } from 'node:async_hooks';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { createRequire } from 'node:module';
import { Readability, isProbablyReaderable } from '@mozilla/readability';
import { parseHTML } from 'linkedom';
import { chromium } from 'playwright';
import { bestPassages, extractPageViaApi, formatPassages, namedHeadingSection, sectionUnderHeading } from './search.js';
import { pdfText, readXlsxBuffer } from './doctools.js';
import { domainSlot, domainTransport, isConnectedSite, recordTransport } from './sitehealth.js';
import { cacheGetMeta, cachePut, cacheTouch } from './webcache.js';

let patchrightChromium = null;
try { ({ chromium: patchrightChromium } = await import('patchright')); } catch { patchrightChromium = null; }
let impitClient = null;
async function getImpitClient() {
  if (impitClient) return impitClient;
  const { Impit } = await import('impit');
  impitClient = new Impit({ browser: 'chrome' });
  return impitClient;
}

// Redirect Chromium's debug.log away from the repo root (fixes stray debug.log during browser tests and runs).
process.env.CHROME_LOG_FILE ||= path.join(os.tmpdir(), 'agent-studio-chrome.log');

// 2026-11-09: a timed-out call keeps its own aborted signal through every awaited fallback.
// A later call must never give that older action a fresh signal (review-2 #1).
const browserCalls = new AsyncLocalStorage();

// 2026-11-08: research keeps only the beginning of each page's passages. A document-order listing
// hid a matching cast member behind season navigation. Put the strongest passage and its neighbors first.
export function focusedRead(url, title, text, find, note = '') {
  // A QA dataset is a source about a benchmark, not independent evidence for its example questions.
  // Keep those answers out of factual research while still allowing an explicit dataset/benchmark task.
  let dataset = false;
  let namedDataset = false;
  try {
    const u = new URL(url);
    dataset = /(^|\.)huggingface\.co$/i.test(u.hostname) && /^\/datasets\//.test(u.pathname);
    const words = new Set(String(find).toLowerCase().match(/[a-z0-9]+/g) || []);
    namedDataset = (u.pathname.split('/')[3]?.toLowerCase().match(/[a-z0-9]+/g) || []).some((w) => w.length >= 6 && !['verified', 'dataset', 'questions', 'answers'].includes(w) && words.has(w));
  } catch { /* not a URL */ }
  if (dataset && /factuality benchmark|gold(?:en)? (answers?|urls)|question[^\n]{0,120}answer/i.test(text)
    && !namedDataset && !/\b(dataset|benchmark|evaluation|training|leaderboard|language models?|llms?)\b/i.test(find)) {
    throw new Error('This page contains a question-answer dataset, not an independent source for that factual question. Read the original sources instead.');
  }
  const best = bestPassages(text, find).sort((a, b) => b.score - a.score || a.at - b.at)[0];
  if (!best) return formatPassages(url, title, text, find, note);
  // A heading named by the question gets its whole section (its table too); otherwise the passage and its neighbors.
  const section = namedHeadingSection(text, find) || sectionUnderHeading(text, best, find);
  const start = section ? section.from : Math.max(0, best.at - 100);
  const end = section ? section.to : Math.min(text.length, best.at + 900);
  const reading = String(text).split('\n').filter((l) => /^- .{1,100}: https?:\/\//.test(l)
    && (/\b(doi|publisher|full[ -]?text|read (this |the )?article|view article|original article|download|pdf|full cast|cast (and|&) crew|credits)\b/i.test(l.split(': https')[0])
      || /\.pdf(?:[?#]\S*)?$/i.test(l))
    // Site chrome isn't a reading link: Wikipedia's "Download this page as a PDF" and its "doi" glossary
    // page were listed on w-648 (webqa-p5, 2026-11-08).
    && !/Special:|DownloadAsPdf|action=show-download|\/wiki\/\w+_\(identifier\)|\/wiki\/(Help|Wikipedia):/i.test(l)).slice(0, 3);
  const preview = `${reading.length ? `Reading links listed by this page (not yet read; follow them to verify missing details):\n${reading.join('\n')}\n\n` : ''}Best matching passage with neighboring text [at ${start}]:\n${text.slice(start, end)}`;
  return formatPassages(url, title, text, find, note, { text: preview, from: start, to: end });
}

// Collapsed sections whose label names a word of the question are opened before the page is read: Costco's warehouse
// page keeps the gas station's hours under a closed "Gas Station" toggle, so "gas hours" read only the store's hours
// (2026-11-19 tool tour). Only closed <details> and aria-expanded="false" controls with a short label, at most 4, never a
// link to another page; if a click navigates anyway, the page goes back. Returns how many were opened.
export const SECTION_STOP = new Set('the and for are was what when where which who how does did with from that this hours open time times price cost'.split(' '));
export function sectionWords(find) {
  const all = (String(find || '').toLowerCase().match(/[a-z]{3,}/g) || []);
  const strong = all.filter((w) => !SECTION_STOP.has(w));
  return [...new Set(strong.length ? strong : all)].slice(0, 8);
}
export async function openMatchingSections(tab, find) {
  const words = sectionWords(find);
  if (!words.length) return 0;
  const before = tab.url();
  const opened = await tab.evaluate((ws) => {
    let n = 0;
    const els = [...document.querySelectorAll('details:not([open]) > summary, [aria-expanded="false"]')].slice(0, 300);
    for (const el of els) {
      const href = el.tagName === 'A' ? el.getAttribute('href') || '' : '';
      if (href && !href.startsWith('#') && !/^javascript:/i.test(href)) continue;
      const label = (el.innerText || el.getAttribute('aria-label') || '').trim().toLowerCase();
      if (!label || label.length > 80 || !ws.some((w) => label.includes(w))) continue;
      try { if (el.tagName === 'SUMMARY') el.parentElement.open = true; else el.click(); } catch { continue; }
      if (++n >= 4) break;
    }
    return n;
  }, words).catch(() => 0);
  if (opened) {
    await tab.waitForTimeout(900);
    if (tab.url() !== before) await tab.goBack({ timeout: 15000 }).catch(() => {});
  }
  return opened;
}
// Mozilla Readability (Firefox's Reader View, Apache-2.0; the owner approved it 2026-11-02): on a page
// that marks no main region, the article it finds replaces the whole body's text, menus and footers
// and all. Loaded into the page as source; null when the package is missing (reading still works).
let readabilitySrc;
const readability = () => {
  if (readabilitySrc !== undefined) return readabilitySrc;
  try {
    const dir = path.dirname(createRequire(import.meta.url).resolve('@mozilla/readability/package.json'));
    readabilitySrc = `${fs.readFileSync(path.join(dir, 'Readability.js'), 'utf8')}\n${fs.readFileSync(path.join(dir, 'Readability-readerable.js'), 'utf8')}\nwindow.__asReadability = Readability; window.__asReaderable = isProbablyReaderable;`;
  } catch { readabilitySrc = null; }
  return readabilitySrc;
};

const execFileAsync = promisify(execFile);

const VIEWPORT = { width: 1280, height: 800 };
const STATE_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'data', 'browser-state');
const ARGS = ['--disable-blink-features=AutomationControlled'];
export const STEALTH_ARGS = ARGS;
// Browser kinds, in the order they are tried: Chrome without a window, Chrome in a window placed
// off-screen, and Playwright's bundled Chromium. Each gets past different sites (in testing eBay
// opened only windowless, Expedia and JustAnswer only in a window, Amazon only in the bundled one).
const KINDS = ['headless', 'headed', 'shell'];
const browsers = {}; // kind -> Promise<{ browser, userAgent }>
const broken = new Set(process.env.AGENT_STUDIO_HEADED === '0' ? ['headed'] : []); // kinds that can't start here
const siteKind = new Map(); // host -> the kind that last got past its bot wall (shared by all agents)

// Stealth (the user, 2026-10-29: "add stealth browsing", as browser-use and zero-browser do): the
// automated browser shows sites what an everyday Chrome shows, so its own tells don't get it blocked:
// navigator.webdriver, a "HeadlessChrome" brand in the client hints, no window.chrome, an empty
// language list, a notifications permission that contradicts itself, and the software (SwiftShader)
// graphics renderer. Each fix applies only when the tell is there, so a real browser window is left
// as it is. CAPTCHAs are never solved by the agent: the user does them, or the site is skipped.
export function stealthScript() {
  const def = (obj, key, get) => { try { Object.defineProperty(obj, key, { get, configurable: true }); } catch { /* frozen */ } };
  if (navigator.webdriver) def(Navigator.prototype, 'webdriver', () => false);
  const uad = navigator.userAgentData;
  if (uad && uad.brands.some((b) => /Headless/.test(b.brand))) {
    // On the prototype: the page can be handed a different object than this one.
    const proto = Object.getPrototypeOf(uad);
    const brands = uad.brands.map((b) => ({ brand: b.brand.replace('HeadlessChrome', 'Google Chrome'), version: b.version }));
    def(proto, 'brands', () => brands);
    const high = proto.getHighEntropyValues;
    proto.getHighEntropyValues = async function getHighEntropyValues(hints) {
      const v = await high.call(this, hints);
      for (const k of ['brands', 'fullVersionList']) if (v[k]) v[k] = v[k].map((b) => ({ ...b, brand: b.brand.replace('HeadlessChrome', 'Google Chrome') }));
      return v;
    };
  }
  if (!window.chrome) def(window, 'chrome', () => ({ runtime: {}, app: { isInstalled: false } }));
  if (!navigator.languages || !navigator.languages.length) def(Navigator.prototype, 'languages', () => ['en-US', 'en']);
  const query = navigator.permissions?.query?.bind(navigator.permissions);
  if (query && window.Notification) {
    navigator.permissions.query = (p) => (p?.name === 'notifications' ? Promise.resolve({ state: Notification.permission === 'default' ? 'prompt' : Notification.permission, onchange: null }) : query(p));
  }
  for (const Ctx of [window.WebGLRenderingContext, window.WebGL2RenderingContext].filter(Boolean)) {
    const get = Ctx.prototype.getParameter;
    Ctx.prototype.getParameter = function getParameter(p) {
      const v = get.call(this, p);
      if (p === 37446 && /SwiftShader/i.test(String(v))) return 'ANGLE (Intel, Intel(R) UHD Graphics 630 Direct3D11 vs_5_0 ps_5_0, D3D11)';
      if (p === 37445 && /Google Inc\. \(Google\)/.test(String(v))) return 'Google Inc. (Intel)';
      return v;
    };
  }
}
// Every context the agents browse in gets it, plus request headers without "HeadlessChrome".
export async function withStealth(ctx, userAgent = '') {
  await ctx.addInitScript(stealthScript);
  const v = (userAgent.match(/Chrome\/(\d+)/) || [])[1];
  if (v) await ctx.setExtraHTTPHeaders({ 'sec-ch-ua': `"Chromium";v="${v}", "Google Chrome";v="${v}", "Not?A_Brand";v="99"` });
  // Ads and trackers are blocked: faster pages, less clutter for the model to misread. Set on the context before
  // any page loads (a per-page CDP block came too late for the first requests). Settings "adBlock": false turns it off.
  if (adBlockOn()) await ctx.route(AD_RE, (route) => route.abort('blockedbyclient')).catch(() => {});
  return ctx;
}

// From the user's Aerolith browser (2026-11-13, adblock.rs TRACKER_DOMAINS), less what can break a task:
// app-link redirectors (branch.io, adjust.com, appsflyer.com: their links are how some sites send you on) and
// FingerprintJS (sites use it for fraud checks at login and checkout).
export const AD_DOMAINS = ['doubleclick.net', 'googlesyndication.com', 'adservice.google.com', 'google-analytics.com', 'googleanalytics.com',
  'analytics.google.com', 'scorecardresearch.com', 'taboola.com', 'outbrain.com', 'criteo.com', 'criteo.net', 'adnxs.com', 'rubiconproject.com',
  'pubmatic.com', 'openx.net', 'moatads.com', 'amazon-adsystem.com', 'quantserve.com', 'zedo.com', 'serving-sys.com', 'advertising.com',
  'bidswitch.net', 'casalemedia.com', 'yieldmo.com', 'smartadserver.com', 'popads.net', 'popcash.net', 'propellerads.com', 'trafficjunky.com',
  'zergnet.com', 'adroll.com', 'appnexus.com', 'revcontent.com', 'mgid.com', 'adpushup.com', 'sovrn.com', 'infolinks.com', 'indexexchange.com',
  'sharethrough.com', 'triplelift.com', 'gumgum.com', 'teads.tv', 'connatix.com', 'undertone.com', 'connect.facebook.net', 'pixel.facebook.com',
  'an.facebook.com', 'analytics.tiktok.com', 'ads-api.tiktok.com', 'static.ads-twitter.com', 'analytics.twitter.com', 'bat.bing.com',
  'hotjar.com', 'clarity.ms', 'fullstory.com', 'mouseflow.com', 'crazyegg.com', 'heapanalytics.com', 'chartbeat.com', 'mc.yandex.ru',
  'demdex.net', 'bluekai.com', 'exelator.com', 'krxd.net', 'tapad.com', 'lotame.com', 'agkn.com'];
const AD_RE = new RegExp(`^https?://([^/?#]*\\.)?(${AD_DOMAINS.map((d) => d.replace(/\./g, '\\.')).join('|')})(?::\\d+)?(?:[/?#]|$)`, 'i');
function adBlockOn() {
  try { return JSON.parse(fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'data', 'settings.json'), 'utf8')).adBlock !== false; } catch { return true; }
}

// A few seconds of what a person does on arrival: the mouse wanders in small steps and the page scrolls a
// little. Akamai and DataDome score this before letting a visitor through.
export async function humanize(page) {
  let x = 300 + Math.random() * 400;
  let y = 200 + Math.random() * 300;
  for (let i = 0; i < 12; i++) {
    x += (Math.random() - 0.5) * 120; y += (Math.random() - 0.5) * 90;
    await page.mouse.move(Math.max(5, x), Math.max(5, y), { steps: 4 + Math.floor(Math.random() * 6) }).catch(() => {});
    await page.waitForTimeout(80 + Math.random() * 220);
  }
  await page.mouse.wheel(0, 300 + Math.random() * 400).catch(() => {});
  await page.waitForTimeout(800 + Math.random() * 700);
}

// A bot check on a page: one more try the way a person arrives (the site's home page first, a few seconds
// of mouse and scrolling, then the page). Yelp's 403 let this through in the stealth benchmark, where a
// direct visit never got in (2026-10-30). Once per site per run: a site that still blocks doesn't cost it again.
const warmedUp = new Set();
export async function warmUp(tab, url) {
  const host = new URL(url).hostname;
  if (warmedUp.has(host)) return false;
  warmedUp.add(host);
  await tab.goto(new URL(url).origin, { waitUntil: 'domcontentloaded', timeout: 15000 }).catch(() => {});
  await humanize(tab);
  await tab.goto(url, { waitUntil: 'domcontentloaded', timeout: 15000 });
  await humanize(tab);
  return true;
}

const askedAt = {}; // kind -> when it was last asked for
function getBrowser(kind) {
  askedAt[kind] = Date.now();
  if (!browsers[kind]) {
    const headed = kind === 'headed' && !needsHeadless();
    const opts = { headless: !headed, args: headed ? [...ARGS, '--window-position=-2400,-2400', '--window-size=1280,880'] : ARGS };
    const chromeLib = patchrightChromium || chromium;
    const launch = kind === 'shell'
      ? chromium.launch({ headless: true })
      : chromeLib.launch({ channel: 'chrome', ...opts })
        // Without Google Chrome installed, Playwright's own Chromium.
        .catch(() => chromium.launch({ ...opts, timeout: 30000 }));
    browsers[kind] = Promise.race([launch, new Promise((_, rej) => setTimeout(() => rej(new Error(`${kind} browser did not start`)), 45000))])
      .then(async (browser) => {
        browser.on('disconnected', () => delete browsers[kind]);
        // Sites block the "HeadlessChrome" user agent outright.
        const p = await browser.newPage();
        const userAgent = (await p.evaluate(() => navigator.userAgent)).replace('HeadlessChrome', 'Chrome');
        await p.close();
        return { browser, userAgent };
      });
    browsers[kind].catch(() => { delete browsers[kind]; broken.add(kind); });
  }
  return browsers[kind];
}

// ---- the shared Agent profile ------------------------------------------------------------------
// Settings → Agent browser. "shared" (default): every agent browses in one dedicated browser profile
// kept in data/agent-profile, so the user signs into the sites they choose once and every agent can
// use them; it is separate from the user's own browser profile (both can run at once, nothing mixes).
// Brave when it's installed (a real, everyday browser gets past more bot checks), otherwise the
// bundled Chromium; each keeps its own profile folder. The profile never saves passwords or cards:
// sign-ins are kept as the sites' own cookies. "separate": the original isolated browser per agent.
const DATA_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'data');
export const PROFILE_ROOT = path.join(DATA_DIR, 'agent-profile');

let settingCache = { at: 0, value: 'shared' };
export function agentBrowserSetting() {
  if (Date.now() - settingCache.at < 5000) return settingCache.value;
  let value = 'shared';
  try { value = JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'settings.json'), 'utf8')).agentBrowser === 'separate' ? 'separate' : 'shared'; } catch { /* default */ }
  settingCache = { at: Date.now(), value };
  return value;
}
export function setAgentBrowserSetting(value) {
  const file = path.join(DATA_DIR, 'settings.json');
  let s = {};
  try { s = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { /* new file */ }
  s.agentBrowser = value === 'separate' ? 'separate' : 'shared';
  fs.writeFileSync(file, JSON.stringify(s, null, 2));
  settingCache = { at: 0, value: s.agentBrowser };
  return s.agentBrowser;
}

// Brave's usual install places (per-user install first, then machine-wide).
export function findBrave() {
  if (process.env.AGENT_STUDIO_NO_BRAVE === '1') return null; // use Chromium even with Brave installed
  const places = [
    process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'BraveSoftware', 'Brave-Browser', 'Application', 'brave.exe'),
    process.env.ProgramFiles && path.join(process.env.ProgramFiles, 'BraveSoftware', 'Brave-Browser', 'Application', 'brave.exe'),
    process.env['ProgramFiles(x86)'] && path.join(process.env['ProgramFiles(x86)'], 'BraveSoftware', 'Brave-Browser', 'Application', 'brave.exe'),
    '/usr/bin/brave-browser', '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser',
  ].filter(Boolean);
  return places.find((p) => fs.existsSync(p)) || null;
}

// A new profile is told never to save passwords, cards or addresses.
function seedProfile(dir) {
  const prefs = path.join(dir, 'Default', 'Preferences');
  if (fs.existsSync(prefs)) return;
  fs.mkdirSync(path.dirname(prefs), { recursive: true });
  fs.writeFileSync(prefs, JSON.stringify({
    credentials_enable_service: false,
    profile: { password_manager_enabled: false },
    autofill: { profile_enabled: false, credit_card_enabled: false },
  }));
}

// Extensions the PC requires in every browser. Cold Turkey Blocker closes any browser without its
// extension, so when Cold Turkey is installed, its extension is copied from the user's own Brave or
// Chrome (the installed copy carries the extension's key, so the copy keeps the ID Cold Turkey's
// helper accepts) and loaded into the Agent profile. Refreshed when the version changes. Cold
// Turkey's block lists then apply to agents too.
const COMPANIONS = [{
  name: 'Cold Turkey',
  id: 'pganeibhckoanndahmnfggfoeofncnii',
  installed: () => [process.env.ProgramFiles, process.env['ProgramFiles(x86)']].filter(Boolean).some((p) => fs.existsSync(path.join(p, 'Cold Turkey', 'Cold Turkey Blocker.exe'))),
}];
const vparts = (v) => v.split(/[._]/).map((n) => Number(n) || 0);
const newer = (a, b) => { const x = vparts(a); const y = vparts(b); for (let i = 0; i < Math.max(x.length, y.length); i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0); return false; };
function findInstalledExtension(id) {
  const roots = [
    process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'BraveSoftware', 'Brave-Browser', 'User Data'),
    process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'Google', 'Chrome', 'User Data'),
    process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'Microsoft', 'Edge', 'User Data'),
  ].filter(Boolean);
  let best = null;
  for (const root of roots) {
    let profiles = [];
    try { profiles = fs.readdirSync(root).filter((p) => p === 'Default' || /^Profile \d+$/.test(p)); } catch { continue; }
    for (const p of profiles) {
      const dir = path.join(root, p, 'Extensions', id);
      let versions = [];
      try { versions = fs.readdirSync(dir); } catch { continue; }
      for (const v of versions) {
        if (!fs.existsSync(path.join(dir, v, 'manifest.json'))) continue;
        if (!best || newer(v, best.version)) best = { dir: path.join(dir, v), version: v };
      }
    }
  }
  return best;
}
// Returns { dirs: unpacked extension folders to load, missing: names that couldn't be found }.
function companionExtensions() {
  const dirs = [];
  const missing = [];
  for (const c of COMPANIONS) {
    if (!c.installed()) continue;
    const dest = path.join(PROFILE_ROOT, 'extensions', c.id);
    const src = findInstalledExtension(c.id);
    let have = null;
    try { have = fs.readFileSync(path.join(dest, '.version'), 'utf8').trim(); } catch { /* not copied yet */ }
    if (src && have !== src.version) {
      fs.rmSync(dest, { recursive: true, force: true });
      fs.cpSync(src.dir, dest, { recursive: true });
      fs.writeFileSync(path.join(dest, '.version'), src.version);
      have = src.version;
    }
    if (have && fs.existsSync(path.join(dest, 'manifest.json'))) dirs.push(dest);
    else missing.push(c.name);
  }
  return { dirs, missing };
}
export let companionStatus = { dirs: [], missing: [] };

let shared = null; // Promise<BrowserContext> of the running Agent profile
// Sign-ins that use session cookies (no "remember me", many job-application sites) ended whenever the
// Agent profile browser closed, which it does when idle. Those cookies are kept here, in the profile
// folder (so "Sign out" deletes them too), and put back when the browser starts. The user asked that
// sites they sign into stay signed in (2026-10-19).
const SESSION_FILE = path.join(PROFILE_ROOT, 'session-cookies.json');
const SESSION_DAYS = 30;
export async function saveSessionCookies(ctx, file = SESSION_FILE) {
  try {
    const now = Date.now() / 1000;
    const keep = (await ctx.cookies()).filter((c) => !(c.expires > 0)).map((c) => ({ ...c, savedAt: now }));
    let old = [];
    try { old = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { /* none yet */ }
    // Cookies the browser no longer has were signed out or replaced; only keep this run's set, plus
    // earlier ones for sites this run didn't touch (still inside SESSION_DAYS).
    const key = (c) => `${c.domain}|${c.path}|${c.name}`;
    const have = new Set(keep.map(key));
    const touched = new Set(keep.map((c) => c.domain));
    const merged = [...keep, ...old.filter((c) => !have.has(key(c)) && !touched.has(c.domain) && now - (c.savedAt || 0) < SESSION_DAYS * 86400)];
    fs.writeFileSync(file, JSON.stringify(merged), { mode: 0o600 });
  } catch { /* best effort */ }
}
export async function restoreSessionCookies(ctx, file = SESSION_FILE) {
  try {
    const now = Date.now() / 1000;
    const saved = JSON.parse(fs.readFileSync(file, 'utf8')).filter((c) => now - (c.savedAt || 0) < SESSION_DAYS * 86400);
    const have = new Set((await ctx.cookies()).map((c) => `${c.domain}|${c.path}|${c.name}`));
    const add = saved.filter((c) => !have.has(`${c.domain}|${c.path}|${c.name}`)).map(({ savedAt, ...c }) => ({ ...c, expires: -1 }));
    if (add.length) await ctx.addCookies(add);
  } catch { /* none saved, or unreadable */ }
}
// Browser processes still running on one of Ruvo's own profile folders (never the user's own
// browsers: only Ruvo uses data/agent-profile) are ended. Brave with its extension can keep
// running after the Agent profile browser is closed, still holding the profile, and every later start
// failed with "Opening in existing browser session": for an hour every page read fell back to old
// archive copies or failed (10 of 39 in an OB-GYN search, 2026-10-22). Returns how many were ended.
export async function endProfileProcesses(dir, run = execFileAsync) {
  const target = path.resolve(dir);
  // Only our own profiles, inside data/agent-profile (not "agent-profile-keep-…" stash folders).
  if (!target.toLowerCase().startsWith(`${path.resolve(PROFILE_ROOT)}${path.sep}`.toLowerCase())) return 0;
  try {
    if (process.platform === 'win32') {
      const ps = "$d = $env:AS_PROFILE_DIR; $n = 0; Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -and $_.CommandLine.Contains($d) -and $_.Name -match '^(brave|chrome|chromium|msedge)\\.exe$' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue; $n++ }; $n";
      const { stdout } = await run('powershell', ['-NoProfile', '-Command', ps], { env: { ...process.env, AS_PROFILE_DIR: target }, windowsHide: true, timeout: 20000 });
      return Number(String(stdout).trim()) || 0;
    }
    await run('pkill', ['-f', `--user-data-dir=${target}`], { env: { ...process.env, AS_PROFILE_DIR: target }, timeout: 10000 }).catch(() => {});
    return 1;
  } catch { return 0; }
}
export const PROFILE_IN_USE = /existing browser session|profile (appears to be |is )?(already )?in use|ProcessSingleton|SingletonLock/i;

// The Agent profile browser started the way a person starts it, then attached to over its debugging port
// (the way nodriver and browser-use run a real browser): none of the switches Playwright starts a browser
// with (--enable-automation and some 20 others that bot walls look for). In the stealth benchmark
// (scripts/eval/stealth-bench.mjs, 2026-10-30) this opened OpenTable, which Playwright's start never did:
// 9 of 12 most-blocked sites instead of 8, and 10 with the warm-up retry (humanize). Port 0 lets the
// browser pick a free port, written to DevToolsActivePort in the profile. Returns its default context,
// whose close() ends the browser too. `lib` attaches with another Playwright build (the stealth benchmark
// tries patchright, which hides the automation protocol itself).
// Linux with no X11 or Wayland display (a server, CI, a plain SSH session): a windowed browser exits at once,
// so it starts headless there instead.
export function needsHeadless(platform = process.platform, env = process.env) {
  return platform === 'linux' && !env.DISPLAY && !env.WAYLAND_DISPLAY;
}

// Chromium's sandbox can't start as root, nor where Ubuntu (23.10+) restricts unprivileged user namespaces through
// AppArmor and the browser isn't one it has a profile for (Playwright's download): the browser dies at start (CI on
// ubuntu-latest, 2026-12-04). Playwright's own launches already run without it (its chromiumSandbox default).
export function chromeSandboxBlocked(platform = process.platform, { euid = process.geteuid?.(), read = (f) => fs.readFileSync(f, 'utf8') } = {}) {
  if (platform !== 'linux') return false;
  if (euid === 0) return true;
  try { return read('/proc/sys/kernel/apparmor_restrict_unprivileged_userns').trim() === '1'; } catch { return false; }
}

export async function startRealBrowser(exe, dir, args, timeoutMs = 45000, lib = patchrightChromium || chromium) {
  if (needsHeadless() && !args.some((a) => a.startsWith('--headless'))) args = [...args, '--headless=new'];
  if (chromeSandboxBlocked() && !args.includes('--no-sandbox')) args = [...args, '--no-sandbox'];
  fs.mkdirSync(dir, { recursive: true });
  const portFile = path.join(dir, 'DevToolsActivePort');
  fs.rmSync(portFile, { force: true });
  const { spawn } = await import('node:child_process');
  // ARGS: attaching Playwright turns navigator.webdriver on; this switch keeps it off in the browser itself
  // (measured 2026-10-30), not only through stealthScript. Keep Chrome logs inside the profile folder.
  const proc = spawn(exe, [`--user-data-dir=${dir}`, '--remote-debugging-port=0', ...ARGS, ...args, 'about:blank'], { stdio: 'ignore', windowsHide: false, cwd: dir, env: { ...process.env, CHROME_LOG_FILE: path.join(dir, 'chrome-debug.log') } });
  let exited = null;
  proc.on('exit', (code) => { exited = code ?? 'signal'; });
  let browser = null;
  for (const t0 = Date.now(); !browser && Date.now() - t0 < timeoutMs;) {
    await new Promise((r) => setTimeout(r, 250));
    if (exited !== null) throw new Error(`The browser exited at start (code ${exited}): the profile may be in use (existing browser session)`);
    const port = (() => { try { return Number(fs.readFileSync(portFile, 'utf8').split('\n')[0]); } catch { return 0; } })();
    if (port) browser = await lib.connectOverCDP(`http://127.0.0.1:${port}`).catch(() => null);
  }
  if (!browser) { proc.kill(); throw new Error('The Agent profile browser did not start'); }
  const ctx = browser.contexts()[0];
  // Removed again when the browser ends: it closes when idle and starts again later, and one listener per start
  // piled up ("MaxListenersExceededWarning: 11 exit listeners", 2026-12-02), each keeping an old browser alive.
  const end = () => { process.off('exit', end); try { proc.kill(); } catch { /* gone */ } };
  process.once('exit', end);
  browser.on('disconnected', () => { ctx.emit('close', ctx); end(); });
  proc.on('exit', () => ctx.emit('close', ctx)); // ended from outside: Playwright doesn't always notice
  ctx.close = async () => { await Promise.race([browser.close().catch(() => {}), new Promise((r) => { setTimeout(r, 5000).unref(); })]); end(); };
  return ctx;
}

// A new tab in the profile browser. It closes once no agent has a tab in it (the timer further down), and
// a task starting at that moment got the closing one: "browserContext.newPage: Target page, context or
// browser has been closed" on its first page, twice in browse-hard-4 (2026-10-31). By then the timer has
// let go of it, so asking again (getCtx) starts a fresh one. Returns { ctx, page }.
export async function newPageOn(getCtx, ms = 20000) {
  try {
    const ctx = await getCtx();
    return { ctx, page: await whileOpen(ctx, ctx.newPage(), ms) };
  } catch (e) {
    if (!/has been closed|Target closed/i.test(e.message)) throw e;
    const again = await getCtx();
    return { ctx: again, page: await whileOpen(again, again.newPage(), ms) };
  }
}

// Work on a browser that may be ended from outside at any moment (Cold Turkey closes one whose extension isn't
// ready yet, on a new profile's first start). Playwright can then wait forever: on a new install the first page
// open took its whole 180 seconds and every later one was refused (2026-12-21). Rejects when the browser closes or
// `ms` passes; a browser that stopped answering is ended and reported closed, so the next call starts a new one.
export function whileOpen(ctx, work, ms) {
  return new Promise((resolve, reject) => {
    const done = (fn, v) => { clearTimeout(timer); ctx.off?.('close', closed); fn(v); };
    const closed = () => done(reject, new Error('The Agent profile browser has been closed while it was starting'));
    const timer = setTimeout(() => {
      Promise.resolve(ctx.close?.()).catch(() => { /* already gone */ });
      done(reject, new Error('The Agent profile browser has been closed: it stopped answering'));
      ctx.emit?.('close', ctx);
    }, ms);
    ctx.on?.('close', closed);
    Promise.resolve(work).then((v) => done(resolve, v), (e) => done(reject, e));
  });
}

function sharedContext() {
  if (!shared) {
    const brave = findBrave();
    const dir = path.join(PROFILE_ROOT, brave ? 'brave' : 'chromium');
    seedProfile(dir);
    // A window placed off-screen: a real browser window gets past more checks than a windowless one.
    const args = ['--window-position=-2400,-2400', '--window-size=1280,880', '--no-first-run', '--no-default-browser-check', '--lang=en-US'];
    // Required extensions (Cold Turkey), loaded as the browser starts. No "--disable-extensions-except":
    // Cold Turkey reads the browser's start-up options and closes a browser with any extension-disabling
    // one (its "BrowserNotDisabledExtensions" check); a person's start has none.
    companionStatus = companionExtensions();
    if (companionStatus.dirs.length) args.push(`--load-extension=${companionStatus.dirs.join(',')}`);
    const launch = () => startRealBrowser(brave || chromium.executablePath(), dir, args);
    const mine = Promise.race([
      // A leftover process still holding the profile is ended, and the start tried once more.
      launch().catch(async (e) => {
        if (!PROFILE_IN_USE.test(String(e?.message))) throw e;
        await endProfileProcesses(dir);
        await new Promise((r) => setTimeout(r, 1500));
        return launch();
      }),
      new Promise((_, rej) => setTimeout(() => rej(new Error('The Agent profile browser did not start')), 60000)),
    ]).then((ctx) => whileOpen(ctx, (async () => {
      ctx.on('close', () => { if (shared === mine) shared = null; }); // never a newer browser's
      await ctx.addInitScript(stealthScript);
      ctx.profileDir = dir;
      ctx.browserLabel = brave ? 'Brave' : 'Chromium';
      await restoreSessionCookies(ctx);
      // A new profile opens welcome tabs on its first start, which aborted the first page load once.
      // Only the browser's own welcome pages are closed: an extension's page (Cold Turkey's consent
      // page) must stay for the user to answer it (Settings → Show Agent browser).
      await new Promise((r) => setTimeout(r, 1500));
      for (const p of ctx.pages()) if (/^(brave|chrome):\/\/(welcome|whats-new)|brave\.com\/(welcome|whats-new)/i.test(p.url())) await p.close().catch(() => {});
      return ctx;
    })(), 30000));
    shared = mine;
    mine.catch(() => { if (shared === mine) shared = null; });
  }
  return shared;
}
export async function sharedBrowserInfo() {
  const brave = findBrave();
  return { setting: agentBrowserSetting(), browser: brave ? 'Brave' : 'Chromium', running: !!shared, extensions: COMPANIONS.filter((c) => c.installed()).map((c) => c.name), missing: companionStatus.missing };
}
// Closes the Agent profile browser and deletes its folder: every saved sign-in is gone. Kept: the
// required extensions and their own settings (Cold Turkey's consent, so it isn't asked again).
async function wipeSharedProfile() {
  const ctx = await shared?.catch(() => null);
  await ctx?.close().catch(() => {});
  shared = null;
  const keep = [];
  for (const browserDir of ['brave', 'chromium']) {
    for (const c of COMPANIONS) {
      for (const sub of ['Local Extension Settings', 'Sync Extension Settings']) keep.push(path.join(browserDir, 'Default', sub, c.id));
    }
  }
  keep.push('extensions');
  const stash = path.join(DATA_DIR, `agent-profile-keep-${Date.now()}`);
  for (const rel of keep) {
    const from = path.join(PROFILE_ROOT, rel);
    if (fs.existsSync(from)) fs.cpSync(from, path.join(stash, rel), { recursive: true });
  }
  fs.rmSync(PROFILE_ROOT, { recursive: true, force: true });
  if (fs.existsSync(stash)) { fs.cpSync(stash, PROFILE_ROOT, { recursive: true }); fs.rmSync(stash, { recursive: true, force: true }); }
}

// Settings → Show Agent browser: moves its window on screen (to answer an extension's page, or to sign
// in at this PC) and back off-screen. Optional url opens directly for manual sign-in.
export async function showSharedWindow(show, url = '') {
  const ctx = await sharedContext();
  const page = ctx.pages()[0] || await ctx.newPage();
  const cdp = await ctx.newCDPSession(page);
  try {
    const { windowId } = await cdp.send('Browser.getWindowForTarget');
    await cdp.send('Browser.setWindowBounds', { windowId, bounds: { windowState: 'normal' } }).catch(() => { /* bounds optional */ });
    await cdp.send('Browser.setWindowBounds', { windowId, bounds: show ? { left: 80, top: 60, width: 1280, height: 880 } : { left: -2400, top: -2400 } });
    if (show && url) await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 20000 }).catch(() => { /* best effort navigation */ });
    if (show) await (ctx.pages().find((p) => p.url().startsWith('chrome-extension://')) || page).bringToFront().catch(() => { /* focus optional */ });
  } finally { await cdp.detach().catch(() => { /* cdp already closed */ }); }
}

const hostKey = (u) => { try { return new URL(u).hostname.replace(/^www\./, ''); } catch { return ''; } };
// The kinds to try for a URL: the one that worked for this site before, then the agent's current
// one, then the rest.
function kindsFor(url, current) {
  const kinds = [...new Set([siteKind.get(hostKey(url)), current, ...KINDS])].filter((k) => k && !broken.has(k));
  // Starting another browser costs a few hundred MB; with RAM nearly gone, stay with running ones.
  if (os.freemem() < 2 * 1024 ** 3) return kinds.filter((k) => k === current || browsers[k]);
  return kinds;
}
const isBlockError = (e) => /blocks automated access|net::ERR_|Timeout \d+ms|did not start/.test(e.message);
export const BROWSER_START_FAILED = /did not start|exited at start|No browser could start|Failed to launch|browserType\.launch/i;

// Bing result links are click-tracking redirects; the real URL is base64url-encoded in `u`.
function unwrapBingUrl(href) {
  try {
    const u = new URL(href).searchParams.get('u');
    if (u?.startsWith('a1')) return Buffer.from(u.slice(2), 'base64url').toString('utf8');
  } catch { /* not a redirect URL */ }
  return href;
}

export async function closeAllBrowsers() {
  await Promise.all(Object.values(browsers).map((p) => p.then(({ browser }) => browser.close()).catch(() => {})));
  await shared?.then(async (ctx) => { await saveSessionCookies(ctx); await ctx.close(); }).catch(() => {}); // the Agent profile, so its cookies are written
}

// Runs in the page: tags interactive elements with data-agent-ref and returns a compact outline.
// Small models pay for every token (prompt processing can be ~100 tok/s locally), so elements in
// the viewport come first, the list is capped, and text comes from the main content region.
function snapshotScript({ maxElements, maxText, find = '' }) {
  // Controls inside web components (open shadow roots) too, each right after its host: cars.com's
  // min and max price boxes are inside <listing-filters>, and the agent searched for a price filter
  // five times without seeing them (browse-hard-8, 2026-11-01). Playwright's CSS finds them by ref.
  const hosts = [...document.querySelectorAll('*')].some((e) => e.shadowRoot);
  const deepAll = (root, s) => {
    if (!hosts) return [...root.querySelectorAll(s)];
    const out = [];
    for (const el of root.querySelectorAll('*')) {
      if (el.matches(s)) out.push(el);
      if (el.shadowRoot) out.push(...deepAll(el.shadowRoot, s));
    }
    return out;
  };
  deepAll(document, '[data-agent-ref]').forEach((e) => e.removeAttribute('data-agent-ref'));
  const sel = [
    'a[href]', 'button', 'input:not([type=hidden])', 'textarea', 'select', 'summary', 'label',
    '[role=button]', '[role=link]', '[role=tab]', '[role=menuitem]', '[role=checkbox]',
    '[role=option]', '[role=switch]', '[role=combobox]', '[role=searchbox]', '[contenteditable=""]', '[contenteditable=true]',
  ].join(',');
  // Raised cents ("$ 237 . 97" on Home Depot) join up so the agent reads and quotes $237.97.
  const clean = (s) => (s || '').replace(/\s+/g, ' ').replace(/\$ ?(\d[\d,]*) \. (\d\d)(?!\d)/g, '$$$1.$2').trim();
  const hiddenRadioLabel = (el) => {
    if (el.tagName !== 'LABEL') return null;
    const ctrl = el.control || (el.htmlFor ? document.getElementById(el.htmlFor) : null);
    if (!ctrl || ctrl.tagName !== 'INPUT' || !/^(radio|checkbox)$/i.test(ctrl.type || '')) return null;
    const cr = ctrl.getBoundingClientRect();
    const ccs = getComputedStyle(ctrl);
    const hidden = cr.width < 2 || cr.height < 2 || ccs.visibility === 'hidden' || ccs.display === 'none' || ccs.opacity === '0';
    return hidden ? ctrl : null;
  };
  const candidates = [];
  const collectFromRoot = (root, inIframe = false) => {
    for (const el of deepAll(root, sel)) {
      const ctrl = el.tagName === 'LABEL' ? hiddenRadioLabel(el) : null;
      if (el.tagName === 'LABEL' && !ctrl) continue;
      const r = el.getBoundingClientRect();
      if (r.width < 2 || r.height < 2 || el.disabled) continue;
      const cs = getComputedStyle(el);
      if (cs.visibility === 'hidden' || cs.display === 'none') continue;
      candidates.push({ el, ctrl, inView: inIframe ? true : (r.bottom > 0 && r.top < innerHeight), inIframe });
    }
  };
  collectFromRoot(document, false);
  // Accessible same-origin iframes (skip ad/CAPTCHA frames), up to 4 frames.
  const SKIP_IFRAME = /recaptcha|hcaptcha|turnstile|challenges\.cloudflare|doubleclick|googlesyndication|adservice|amazon-adsystem|criteo/i;
  let iframeCount = 0;
  for (const ifr of document.querySelectorAll('iframe')) {
    if (iframeCount >= 4) break;
    const src = String(ifr.getAttribute('src') || '');
    if (SKIP_IFRAME.test(src)) continue;
    try {
      const doc = ifr.contentDocument;
      if (!doc?.body) continue;
      doc.querySelectorAll('[data-agent-ref]').forEach((e) => e.removeAttribute('data-agent-ref'));
      collectFromRoot(doc, true);
      iframeCount++;
    } catch { /* cross-origin iframe cannot be accessed */ }
  }
  // find: every element on the whole page whose text, label, placeholder, value or link has one of its words,
  // instead of the first 60 from the top. Sort menus, "add a location" controls, Next buttons and results
  // further down were outside the listing, and agents scrolled 6-10 times for them, then timed out or made
  // links up (5 of 7 real failures in the harder browser-use benchmark, 2026-10-30).
  const fold = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
  // A form field's own label: <label for>, a wrapping <label>, or aria-labelledby. Target's sort radios are
  // named "radio-sort-by" and say "Price: Low to High" only in their <label> (2026-10-30).
  // Failing those, the nearest <label> or <legend> above it that belongs to no other field: demoqa's
  // Subjects, date and State boxes were listed as input[text] "" and the agent said there was no Subjects
  // field (act-7, 2026-11-01).
  // Only with no other field between the two, so a box never takes the label of the one above it.
  // A checkbox or radio takes the label right after it first, and never one that comes right after
  // another checkbox: NPS's Find a Park state list read each box as the state above it, and the agent
  // ticked "Florida" and got Georgia (browse-hard-10, 2026-11-01).
  const after = (x, y) => !!(x.compareDocumentPosition(y) & Node.DOCUMENT_POSITION_FOLLOWING);
  const FIELDS = 'input:not([type=hidden]), select, textarea';
  const tick = (f) => f?.tagName === 'INPUT' && /^(checkbox|radio)$/i.test(f.type);
  const nearLabel = (el) => {
    for (let a = el.parentElement, i = 0; tick(el) && a && i < 3; a = a.parentElement, i++) {
      const l = [...a.querySelectorAll('label')].find((x) => !x.control && !x.querySelector(FIELDS) && after(el, x));
      if (l && ![...a.querySelectorAll(FIELDS)].some((f) => f !== el && after(el, f) && after(f, l))) return l.innerText;
    }
    for (let a = el.parentElement, i = 0; a && i < 8; a = a.parentElement, i++) {
      const above = [...a.querySelectorAll('label, legend')].filter((l) => !l.control && !l.querySelector(FIELDS) && after(l, el));
      if (!above.length) continue;
      const l = above[above.length - 1];
      const fields = [...a.querySelectorAll(FIELDS)];
      const between = fields.some((f) => f !== el && after(l, f) && after(f, el));
      if (between) return '';
      // The label right after another checkbox is that checkbox's.
      const owner = fields.filter((f) => after(f, l)).at(-1);
      return tick(el) && tick(owner) && l.tagName === 'LABEL' ? '' : l.innerText;
    }
    return '';
  };
  const labelText = (el) => clean([...(el.labels || [])].map((l) => l.innerText).join(' ')
    || (el.getAttribute('aria-labelledby') || '').split(/\s+/).map((id) => document.getElementById(id)?.innerText || '').join(' ')
    || (/^(input|textarea|select)$/i.test(el.tagName) && !['submit', 'button', 'hidden'].includes(el.type) ? nearLabel(el) : ''));
  // Whole words (a word of the element starting with each one), leaving out filler words: matched as
  // substrings, "price low to high" listed 166 of Target's 261 elements ("to" is in "Store", "Ship to").
  const FILLER = new Set(['to', 'the', 'of', 'by', 'and', 'or', 'in', 'on', 'for', 'an', 'at', 'is', 'it']);
  const wanted = [...new Set(fold(find).split(/[^a-z0-9$]+/).filter((w) => w.length >= 2 && !FILLER.has(w)))];
  // An element's kind in the words agents use for it: asked for "search input text box" and then "input",
  // Open Library's search box matched nothing (it has only a placeholder), and the agent scrolled and
  // clicked a stale number until time ran out (browse-hard-i1, 2026-11-06).
  const kindWords = (el) => {
    const tag = el.tagName.toLowerCase();
    const type = String(el.type || '').toLowerCase();
    const role = el.getAttribute('role') || '';
    if (tag === 'textarea' || el.isContentEditable) return 'input box field textbox text area';
    if (tag === 'select' || role === 'combobox') return 'dropdown menu select list box field';
    if (tag === 'input' && /^(checkbox|radio)$/.test(type)) return `${type} box option tick`;
    if (tag === 'input' && /^(submit|button|image|reset)$/.test(type)) return 'button';
    if (tag === 'input' || role === 'searchbox') return `input box field textbox ${type} ${type === 'search' || role === 'searchbox' ? 'search' : ''}`;
    if (tag === 'button' || role === 'button') return 'button';
    if (tag === 'a' || role === 'link') return 'link';
    return role;
  };
  const scored = wanted.length ? candidates.map((c) => {
    const { el } = c;
    const words = fold(`${el.getAttribute('aria-label') || ''} ${labelText(el)} ${el.innerText || ''} ${el.value || ''} ${el.getAttribute('placeholder') || ''} ${el.getAttribute('title') || ''} ${el.getAttribute('name') || ''} ${el.getAttribute('href') || ''} ${kindWords(el)}`).split(/[^a-z0-9$]+/);
    return { ...c, score: wanted.filter((w) => words.some((x) => x.startsWith(w))).length };
  }) : [];
  // Only the elements with the most of the words: all of them when any element has all of them.
  const best = Math.max(0, ...scored.map((c) => c.score));
  const pool = wanted.length ? scored.filter((c) => best && c.score === best) : candidates;
  // Deduplicate repeated <a> links with the same normalized href (e.g. card thumbnail + title + "Read more")
  // when showing the default page overview, keeping the link with the most descriptive text.
  const normHref = (el) => {
    const h = el.getAttribute('href') || '';
    if (!h || /^(javascript:|mailto:|tel:|#)/i.test(h)) return '';
    try { const u = new URL(h, location.href); return `${u.origin}${u.pathname}${u.search}`; } catch { /* invalid href */ return ''; }
  };
  let deduped = pool;
  if (!wanted.length) {
    const bestByHref = new Map();
    for (const c of pool) {
      if (c.el.tagName !== 'A') continue;
      const key = normHref(c.el);
      if (!key) continue;
      const len = clean(c.el.innerText || c.el.getAttribute('aria-label') || '').length;
      const prev = bestByHref.get(key);
      if (!prev || (c.inView && !prev.inView) || (c.inView === prev.inView && len > prev.len)) bestByHref.set(key, { c, len, inView: c.inView });
    }
    const keepLinks = new Set([...bestByHref.values()].map((v) => v.c));
    deduped = pool.filter((c) => c.el.tagName !== 'A' || !normHref(c.el) || keepLinks.has(c));
  }
  const inChrome = (el) => Boolean(el.closest?.('nav, footer, [role="navigation"], [role="contentinfo"]'));
  // Viewport first (main-content controls ahead of nav/footer links), then the rest in document order.
  // Below the fold, plain links are mostly menus and footers: 23% of every listing in browse-hard-p1 and
  // browse-p1 (2026-11-07), and each step's reading time grows with all that came before. Without find
  // words, up to 8 of them are listed; buttons, fields and page links (2, Next, More) all are, and
  // browser_read with find reaches any other.
  const PAGER = /^\s*(\d{1,3}|next|prev(ious)?|more|older|newer|load more|show more|see (all|more)|[›»>]|page \d+)\s*$/i;
  let offLinks = 0;
  const offscreen = deduped.filter((c) => !c.inView).filter((c) => {
    if (wanted.length || c.el.tagName !== 'A') return true;
    if (PAGER.test(clean(c.el.innerText || c.el.getAttribute('aria-label') || ''))) return true;
    return ++offLinks <= 8;
  });
  // 2026-11-09: two adjacent search forms can have different year fields and identical Go buttons.
  // Their actual form ownership lets the agent fill and submit the same form, rather than silently
  // selecting Model Year in one form then submitting the default year from another (browse-p7).
  const forms = [...new Set(candidates.map(({ el }) => el.form).filter(Boolean))];
  const inViewAll = deduped.filter((c) => c.inView);
  const inViewOrdered = wanted.length ? inViewAll : [
    ...inViewAll.filter((c) => c.el.tagName !== 'A' || !inChrome(c.el)),
    ...inViewAll.filter((c) => c.el.tagName === 'A' && inChrome(c.el)),
  ];
  const chosen = [...inViewOrdered, ...offscreen].slice(0, maxElements);
  const order = new Map(candidates.map((c, i) => [c.el, i]));
  chosen.sort((a, b) => order.get(a.el) - order.get(b.el));

  // A sign-in page: a password field, or the username step of a two-step sign-in (USAA, Google).
  const signInPage = deepAll(document, 'input[type=password]').length > 0
    || deepAll(document, 'input').some((el) => el.offsetParent && (/username/i.test(el.autocomplete || '')
      || /user.?(name|id)|login|logon|online.?id/i.test(`${el.name} ${el.id}`)));
  const lines = chosen.map(({ el, ctrl, inView, inIframe }, i) => {
    const ref = i + 1;
    el.setAttribute('data-agent-ref', String(ref));
    const tag = el.tagName.toLowerCase();
    let kind = ctrl ? 'option' : (el.getAttribute('role') || tag);
    if (tag === 'input') kind = `input[${el.type}]`;
    let label = clean(el.getAttribute('aria-label') || (['input', 'textarea', 'select'].includes(tag) ? labelText(el) : el.innerText) || el.getAttribute('title') || el.getAttribute('alt') || '');
    if (!label && tag === 'input' && ['submit', 'button'].includes(el.type)) label = clean(el.value);
    if (!label) label = clean(el.querySelector('img')?.getAttribute('alt') || el.getAttribute('name') || '');
    let line = `[${ref}] ${kind} "${label.slice(0, 60)}"`;
    if ((tag === 'input' || tag === 'textarea') && !['submit', 'button', 'checkbox', 'radio'].includes(el.type)) {
      if (el.placeholder) line += ` placeholder="${clean(el.placeholder).slice(0, 40)}"`;
      // What the user typed through "Take control" must never reach the model (or its saved history,
      // notes, lessons and facts): secret fields never show their value, and on a sign-in page (one
      // with a password field) no field does, so the username stays private too.
      const secret = el.type === 'password' || signInPage
        || /password|one-time-code|cc-(number|csc|exp)/i.test(el.autocomplete || '')
        || /pass|pin\b|otp|cvv|cvc|ssn|card.?num|secret|token|security.?code/i.test(`${el.name} ${el.id}`);
      if (el.value) line += secret ? ' (filled; value hidden)' : ` value="${clean(el.value).slice(0, 40)}"`;
    }
    if (el.type === 'checkbox' || el.type === 'radio') line += el.checked ? ' (checked)' : ' (unchecked)';
    if (ctrl) {
      if (ctrl.checked) line += ' (selected)';
      const cls = `${el.className || ''} ${ctrl.className || ''}`;
      if (ctrl.disabled || el.getAttribute('aria-disabled') === 'true' || /\b(sold[- ]?out|unavailable|out[- ]?of[- ]?stock)\b/i.test(cls)) line += ' (unavailable)';
    } else if (tag === 'button' || /^(button|tab|option|radio|checkbox|switch)$/.test(el.getAttribute('role') || '')) {
      if (el.getAttribute('aria-pressed') === 'true' || el.getAttribute('aria-selected') === 'true' || el.getAttribute('aria-checked') === 'true') line += ' (selected)';
      if (el.getAttribute('aria-disabled') === 'true') line += ' (disabled)';
    }
    if (tag === 'select') line += ` selected="${clean(el.selectedOptions[0]?.text).slice(0, 40)}"`;
    if (forms.length > 1 && el.form) line += ` (form ${forms.indexOf(el.form) + 1})`;
    // Where every link goes, as a full address it can be quoted as: with only the link's text listed,
    // asked for results with links, agents made addresses up (ebay.com/itm/1234567890, arXiv ids) in 6 of
    // 24 browser-use tasks (2026-10-30). A very long query (mostly tracking) is dropped; the path stays whole.
    if (tag === 'a') {
      const href = el.getAttribute('href') || '';
      if (href && !/^(javascript:|mailto:|tel:|#)/i.test(href)) {
        try {
          const u = new URL(href, location.href);
          // Tracking parameters say nothing about where the link goes (Target's prehydrateClick, lnk).
          for (const k of [...u.searchParams.keys()]) if (/^(utm_|pf_rd_|ref_?$|lnk$|prehydrateclick$|_encoding$|psc$|qid$|sr$|spm$|trk|tracking|clickid|gclid$|fbclid$|cmp$|cid$)/i.test(k)) u.searchParams.delete(k);
          if (/^https?:$/.test(u.protocol)) line += ` -> ${u.origin}${u.pathname}${u.search.length > 80 ? '' : u.search}`;
        } catch { /* not a link */ }
      }
    }
    if (inIframe) line += ' (iframe)';
    if (!inView) line += ' (offscreen)';
    return line;
  });
  if (wanted.length) lines.unshift(!best ? `(No element on the page has any of the words "${find}" (${candidates.length} elements). Try other words, or the control may be behind a button such as "Filter" or "More".)`
    : `(Only elements matching "${find}"${best < wanted.length ? ` (none has all the words; these have ${best} of ${wanted.length})` : ''}: ${pool.length} of ${candidates.length} on the page.)`);
  else if (candidates.length > chosen.length) lines.push(`... ${candidates.length - chosen.length} more elements not listed: browser_read with find (words, e.g. "sort", "next", "filter price") lists matching ones from anywhere on the page, without scrolling`);

  if (forms.length > 1) lines.unshift('(Multiple forms: fields and submit buttons marked with the same form number belong together.)');

  // The page's list of result cards (products, listings, books, jobs), each as { name, price, rating,
  // link }, in the page's order. A results page lists navigation, suggestions and filters first, so after
  // sorting eBay or filtering Home Depot the agent had no item with its link in view, read and
  // regex-searched the page for them, and all three harder browser tasks timed out on the right page
  // (browse-hard-i1, 2026-11-06). Cards are found by their shape, for any site: 3+ siblings that look
  // alike (tag and classes), each with a link; the group with the most such cards wins, cards with a
  // price counting triple when most have one.
  const pageResults = () => {
    const PRICE = /(?:[$€£]\s?\d[\d,]*(?:\.\d\d)?|\d[\d,]*(?:\.\d\d)?\s?(?:USD|EUR|GBP)\b)/;
    const SKIP = 'header, nav, footer, aside, [role=navigation], [role=banner], [role=contentinfo], [role=dialog], [role=listbox], [role=menu]';
    const sig = (el) => `${el.tagName}.${[...el.classList].filter((c) => !/\d{3,}|active|selected|hover|focus/i.test(c)).sort().slice(0, 3).join('.')}`;
    const linkText = (a) => clean(a.innerText || a.getAttribute('aria-label') || a.querySelector('img')?.getAttribute('alt') || a.getAttribute('title') || '');
    const usable = (a) => !/^(javascript:|mailto:|tel:|#)/i.test(a.getAttribute('href') || '');
    const groups = new Map(); // parent -> Map(signature -> Set(card))
    for (const a of deepAll(document, 'a[href]')) {
      if (!usable(a) || a.closest(SKIP)) continue;
      const r = a.getBoundingClientRect();
      if (r.width < 2 || r.height < 2 || linkText(a).length < 4) continue;
      for (let el = a, i = 0; el.parentElement && el.parentElement !== document.body && i < 8; el = el.parentElement, i++) {
        const p = el.parentElement;
        if (!groups.has(p)) groups.set(p, new Map());
        const bySig = groups.get(p);
        const s = sig(el);
        if (!bySig.has(s)) bySig.set(s, new Set());
        bySig.get(s).add(el);
      }
    }
    let best = null;
    let bestScore = 0;
    for (const bySig of groups.values()) {
      for (const cards of bySig.values()) {
        if (cards.size < 3) continue;
        const list = [...cards].filter((c) => { const n = (c.innerText || '').trim().length; return n >= 12 && n <= 2500; });
        if (list.length < 3) continue;
        const priced = list.filter((c) => PRICE.test(c.innerText || '')).length;
        const words = list.reduce((n, c) => n + Math.min(60, (c.innerText || '').split(/\s+/).length), 0) / list.length;
        const score = list.length * (priced >= list.length / 2 ? 3 : 1) * Math.min(1, words / 6);
        if (score > bestScore) { bestScore = score; best = list; }
      }
    }
    if (!best) return [];
    // Where most cards have a price, one without is an ad or a placeholder (eBay's "Shop on eBay" card).
    if (best.filter((c) => PRICE.test(c.innerText || '')).length >= best.length / 2) best = best.filter((c) => PRICE.test(c.innerText || ''));
    const out = [];
    for (const card of best) {
      // A card's item link, not one back into the site's search (an author's or tag's results): on arXiv an
      // author link named the first result and the papers were named by their bare ids (browse-n1,
      // 2026-11-06), and the title is a <p class="title"> that is neither a heading nor a link.
      const backToSearch = (a) => { try { const u = new URL(a.getAttribute('href'), location.href); return /\/search\b|[?&](searchtype|query|q|tag|author)=/i.test(u.pathname + u.search); } catch { return true; } };
      const all = [...card.querySelectorAll('a[href]')].filter(usable).map((a) => ({ a, t: linkText(a) })).filter((x) => x.t.length >= 4);
      const named = [...all.filter((x) => !backToSearch(x.a)), ...all.filter((x) => backToSearch(x.a))];
      // The site's own item page before a link elsewhere: an arXiv card's DOI link (doi.org) was longer
      // than its arXiv id and became the paper's link (browse-n2's b-arxiv, 2026-11-06).
      const base = location.hostname.split('.').slice(-2).join('.');
      const ownSite = (a) => { try { const h = new URL(a.getAttribute('href'), location.href).hostname; return h === base || h.endsWith(`.${base}`); } catch { return false; } };
      const items = named.filter((x) => !backToSearch(x.a));
      const itemLinks = items.some((x) => ownSite(x.a)) ? items.filter((x) => ownSite(x.a)) : items;
      const byLength = (list) => [...list].sort((x, y) => y.t.length - x.t.length);
      const heading = card.querySelector('h1, h2, h3, h4, [role=heading]') || [...card.querySelectorAll('[class*="title" i]')].find((e) => {
        const n = clean(e.innerText).length;
        // Its own words, not a row of links (arXiv's "list-title" is the id and [pdf] links).
        const own = clean(e.innerText).length - [...e.querySelectorAll('a')].reduce((s, x) => s + clean(x.innerText).length, 0);
        return n >= 8 && n <= 250 && own >= 8 && !/subtitle/i.test(String(e.className));
      });
      const linkEl = heading?.closest('a[href]') || heading?.querySelector('a[href]') || byLength(itemLinks.length ? itemLinks : named)[0]?.a;
      let name = clean(heading?.innerText || '');
      if (name.length < 4) name = byLength(itemLinks.length ? itemLinks : named)[0]?.t || '';
      let link = '';
      try {
        const u = new URL(linkEl.getAttribute('href'), location.href);
        if (/^https?:$/.test(u.protocol)) link = `${u.origin}${u.pathname}${u.search.length > 80 ? '' : u.search}`;
      } catch { /* no link */ }
      if (!name || !link) continue;
      const t = clean(card.innerText || '');
      const rating = t.match(/\b([0-5](?:\.\d)?) out of 5\b|\b([0-5]\.\d) ?(?:stars?|★)/i);
      out.push({ name: name.slice(0, 100), price: t.match(PRICE)?.[0] || '', rating: rating ? (rating[1] || rating[2]) : '', link });
      if (out.length >= 10) break;
    }
    return out.length >= 3 ? out : [];
  };
  const main = document.querySelector('main, [role=main], #content') || (document.querySelectorAll('article').length === 1 ? document.querySelector('article') : document.body);
  const text = clean(main?.innerText || '').slice(0, maxText);
  // Compact page-region summary: visible landmarks + top headings (for small-model orientation).
  const isShown = (el) => { const r = el.getBoundingClientRect(); return r.width > 1 && r.height > 1 && getComputedStyle(el).visibility !== 'hidden' && getComputedStyle(el).display !== 'none'; };
  const regionNames = [];
  for (const [selR, nameR] of [['nav, [role=navigation]', 'nav'], ['main, [role=main]', 'main'], ['aside, [role=complementary]', 'aside'], ['footer, [role=contentinfo]', 'footer'], ['dialog[open], [role=dialog]', 'dialog']]) {
    if ([...document.querySelectorAll(selR)].some(isShown)) regionNames.push(nameR);
  }
  const headings = [...document.querySelectorAll('h1, h2')].filter(isShown).map((h) => clean(h.innerText || '').slice(0, 35)).filter(Boolean);
  const uniqHeadings = [...new Set(headings)].slice(0, 4);
  const regionParts = [];
  if (regionNames.length) regionParts.push(regionNames.join(', '));
  if (uniqHeadings.length) regionParts.push(`headings: ${uniqHeadings.map((h) => `"${h}"`).join(' | ')}`);
  const regions = regionParts.join(' · ').slice(0, 180);
  const total = document.documentElement.scrollHeight;
  const pct = total > innerHeight ? Math.round((scrollY / (total - innerHeight)) * 100) : 100;
  const position = `scrolled ${pct}% (page is ${Math.max(1, Math.round(total / innerHeight))} screens tall)`;
  let results = [];
  try { results = signInPage ? [] : pageResults(); } catch { /* a page that breaks the walk lists no results */ }
  return { title: document.title, url: location.href, elements: lines.join('\n'), text, regions, position, scrollY, scrollHeight: total, viewport: innerHeight, signIn: signInPage, results };
}

// The result cards snapshotScript found, as lines the agent can quote: name, price, rating, link.
export function resultsText(results) {
  if (!results?.length) return '';
  const rows = results.map((r, i) => `${i + 1}. ${r.name}${r.price ? ` | ${r.price}` : ''}${r.rating ? ` | ${r.rating} stars` : ''} | ${r.link}`);
  return `Results on this page, in its order (${results.length}; names, prices and links as the page shows them):\n${rows.join('\n')}\n`;
}

// Match a semantic target ({ text, label, role }) against a parsed element listing (Map<ref, { kind, label, nth }>).
// Prefers exact case-insensitive match, then unique prefix/word match, then unique substring match.
const ROLE_KIND_RE = {
  button: /^(button|input\[(submit|button|reset)\])$/i,
  link: /^(a|link)$/i,
  input: /^(input\[|textarea|textbox|searchbox|combobox)/i,
  textbox: /^(input\[(text|email|search|tel|url|number)\]|textarea|textbox)$/i,
  searchbox: /^(input\[search\]|searchbox|input\[text\])$/i,
  select: /^(select|combobox)$/i,
  combobox: /^(select|combobox)$/i,
  checkbox: /^(input\[checkbox\]|checkbox|switch)$/i,
  radio: /^(input\[radio\]|radio|option)$/i,
  tab: /^tab$/i,
  option: /^(option|menuitem)$/i,
};
export function matchListingTarget(listing, { text = '', label = '', role = '' } = {}) {
  if (!listing || typeof listing.entries !== 'function') return null;
  const raw = String(text || label || '').replace(/\s+/g, ' ').trim();
  const want = raw.toLowerCase();
  const roleKey = String(role || '').toLowerCase().trim();
  const roleRe = ROLE_KIND_RE[roleKey] || (roleKey ? new RegExp(`^${roleKey.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i') : null);
  const all = [...listing.entries()].map(([ref, entry]) => ({ ref, entry }));
  const pool = roleRe ? all.filter(({ entry }) => roleRe.test(String(entry.kind || ''))) : all;
  if (!pool.length) return null;
  if (!want) {
    return pool.length === 1 ? pool[0] : { ambiguous: pool.slice(0, 5) };
  }
  const cleanLabel = (entry) => String(entry.label || '').replace(/^placeholder:\s*/i, '').replace(/\s+/g, ' ').trim().toLowerCase();
  const exact = pool.filter(({ entry }) => cleanLabel(entry) === want);
  if (exact.length === 1) return exact[0];
  if (exact.length > 1) {
    const first = exact[0].entry;
    const sameHref = Boolean(first.href) && exact.every(({ entry }) => entry.kind === first.kind && entry.href === first.href);
    return sameHref ? exact[0] : { ambiguous: exact.slice(0, 5) };
  }
  const prefix = pool.filter(({ entry }) => cleanLabel(entry).startsWith(want));
  if (prefix.length === 1) return prefix[0];
  const words = want.split(/\s+/).filter((w) => w.length >= 2);
  if (words.length) {
    const allWords = pool.filter(({ entry }) => {
      const l = cleanLabel(entry);
      return words.every((w) => l.includes(w));
    });
    if (allWords.length === 1) return allWords[0];
  }
  const sub = pool.filter(({ entry }) => cleanLabel(entry).includes(want));
  if (sub.length === 1) return sub[0];
  const closest = (prefix.length ? prefix : sub).slice(0, 5);
  return closest.length > 1 ? { ambiguous: closest } : null;
}

// True when a wait_for string looks like a CSS selector rather than plain visible text.
const CSS_TAG_RE = /^(?:a|abbr|article|aside|audio|b|body|br|button|canvas|code|col|dd|details|dialog|div|dl|dt|em|fieldset|figcaption|figure|footer|form|h[1-6]|head|header|hr|html|i|iframe|img|input|label|legend|li|link|main|map|mark|menu|meta|nav|ol|optgroup|option|output|p|picture|pre|progress|q|s|script|section|select|small|source|span|strong|style|sub|summary|sup|svg|table|tbody|td|template|textarea|tfoot|th|thead|time|tr|u|ul|video)$/i;
const isSingleBareTag = (s) => CSS_TAG_RE.test(String(s || '').trim());
export function isCssSelector(s) {
  const t = String(s || '').trim();
  if (!t || t.length > 200) return false;
  if (/^[#.]\S+$/.test(t)) return true;
  if (/^\[[^\]\n]+\]$/.test(t)) return true;
  // Compound/pseudo selector with no spaces (e.g. "div.item", "input:checked", "button[type='submit']")
  if (/^[a-z][a-z0-9-]*(?:[#.][a-z0-9_-]+|\[[^\]\n]+\]|::?[a-z-]+(?:\([^)]*\))?)+$/i.test(t)) return true;
  // Explicit combinator selector (e.g. "ul > li", "form + p", "h2 ~ div")
  if (/\s*[>+~]\s*/.test(t)) {
    const parts = t.split(/\s*[>+~]\s*/).filter(Boolean);
    if (parts.length >= 2 && parts.every((p) => /^[#.\[]/.test(p) || CSS_TAG_RE.test(p.split(/[#.:\[]/)[0]))) return true;
  }
  // Multi-token descendant selector only when every token is a CSS token or known HTML tag name
  const tokens = t.split(/\s+/);
  if (tokens.length >= 2) {
    const isCssToken = (tok) => /^(?:[#.]\S+|\[[^\]\n]+\]|[a-z][a-z0-9-]*(?:[#.][a-z0-9_-]+|\[[^\]\n]+\]|::?[a-z-]+(?:\([^)]*\))?)+)$/i.test(tok);
    if (tokens.every((tok) => isCssToken(tok) || CSS_TAG_RE.test(tok)) && tokens.some(isCssToken)) return true;
  }
  return false;
}

// Dedupe extracted item cards by normalized URL (stripping hash/tracking params) or name|price key.
export function dedupeItems(items = []) {
  const out = [];
  const seen = new Set();
  let removed = 0;
  for (const item of items || []) {
    if (!item || typeof item !== 'object') continue;
    let key = '';
    if (item.link) {
      try {
        const u = new URL(String(item.link));
        u.hash = '';
        for (const k of [...u.searchParams.keys()]) {
          if (/^(utm_|pf_rd_|ref_?$|lnk$|prehydrateclick$|_encoding$|psc$|qid$|sr$|spm$|trk|tracking|clickid|gclid$|fbclid$|cmp$|cid$)/i.test(k)) u.searchParams.delete(k);
        }
        // Origin is case-insensitive; preserve case in path and query and keep full query string.
        key = `url:${u.origin.toLowerCase()}${u.pathname}${u.search}`;
      } catch { /* invalid URL: fall back to name+price */ }
    }
    if (!key) key = `np:${String(item.name || '').trim().toLowerCase()}|${String(item.price || '').trim().toLowerCase()}`;
    if (seen.has(key)) { removed++; continue; }
    seen.add(key);
    out.push(item);
  }
  return { items: out, removed };
}

export function formatExtractedItems({ items = [], pages = [], scrolls = 0, complete = false, reason = '', removed = 0 } = {}) {
  const status = complete ? 'COMPLETE' : 'PARTIAL';
  const rows = items.map((r, i) => `${i + 1}. ${r.name}${r.price ? ` | ${r.price}` : ''}${r.rating ? ` | ${r.rating} stars` : ''}${r.link ? ` | ${r.link}` : ''}`);
  const header = [
    `${status} item extraction: ${items.length} unique item(s) across ${pages.length || 1} page(s)${scrolls ? `, ${scrolls} scroll(s)` : ''}${removed ? ` (${removed} duplicate(s) removed)` : ''}.`,
    reason ? `Stopped: ${reason}` : '',
    ...pages.map((u, i) => `Page ${i + 1}: ${u}`),
  ].filter(Boolean);
  return `${header.join('\n')}${rows.length ? `\n\n${rows.join('\n')}` : '\n\n(No repeating item cards found on this page.)'}`;
}

// ---- data pages load in the background (browser_data) --------------------------------------------------
// Playwright's errors for a page that navigated while it was being read.
export const NAVIGATING = /Execution context was destroyed|Cannot find context with specified id|navigat(ing|ion) (is )?in progress|frame was detached/i;

// Shops, travel sites, job boards and listings fill their pages from JSON their own scripts fetch. Those
// responses hold the records clean (names, prices, ratings, links), where the page text is cluttered or
// cut off, and deals.js needed an extractor written per site to get at them. Kept: lists of records from
// the page's own background requests. Never kept: requests that look like sign-in, account, payment or
// checkout calls, and fields that look personal or secret.
const PRIVATE_URL = /auth|log-?in|log-?on|sign-?in|token|session|account|profile|userinfo|\/me\b|payment|wallet|checkout|\/cart|billing|password|oauth|identity|consent/i;
const PRIVATE_KEY = /pass(word|code)?|token|secret|ssn|social.?sec|card.?(num|no)|cvv|cvc|iban|routing|account.?(num|no)|e-?mail|phone|birth|dob\b|cookie|session/i;
const USEFUL_KEY = /name|title|label|price|amount|cost|fee|total|currency|rating|stars|score|review|url|link|href|slug|brand|model|sku|date|time|location|city|state|address|company|employer|salary|pay|stock|avail|size|color|description|summary|category|type|miles|year/i;

// One record's fields as flat key -> short text (nested objects one level deep, lists as their first value).
function flatRecord(o) {
  const out = {};
  const put = (k, v) => { if (!PRIVATE_KEY.test(k) && v !== null && v !== undefined && v !== '' && typeof v !== 'object') out[k] = String(v).replace(/\s+/g, ' ').slice(0, 80); };
  for (const [k, v] of Object.entries(o)) {
    if (v && typeof v === 'object' && !Array.isArray(v)) { for (const [k2, v2] of Object.entries(v)) put(`${k}.${k2}`, v2); } else if (Array.isArray(v)) put(k, typeof v[0] === 'object' ? undefined : v[0]); else put(k, v);
  }
  return out;
}

// The lists of records in a JSON response, best first: [{ path, rows, keys, score }]. A list counts with 3+
// items that are mostly objects with 2+ plain fields; it scores by size and by fields that say what a
// record is (name, price, rating, link...). A list inside a chosen list isn't listed again.
export function recordsIn(json, { max = 3 } = {}) {
  const found = [];
  const walk = (node, path, depth) => {
    if (!node || typeof node !== 'object' || depth > 7) return;
    if (Array.isArray(node)) {
      const objs = node.filter((x) => x && typeof x === 'object' && !Array.isArray(x));
      if (node.length >= 3 && objs.length >= node.length * 0.6) {
        const rows = objs.slice(0, 50).map(flatRecord).filter((r) => Object.keys(r).length >= 2);
        if (rows.length >= 3) {
          const fill = new Map();
          for (const r of rows) for (const k of Object.keys(r)) fill.set(k, (fill.get(k) || 0) + 1);
          const keys = [...fill].filter(([, n]) => n >= rows.length * 0.5).map(([k]) => k);
          const useful = keys.filter((k) => USEFUL_KEY.test(k)).length;
          if (keys.length >= 2) found.push({ path, rows, keys, score: Math.min(rows.length, 30) * (1 + useful) });
        }
      }
      node.slice(0, 50).forEach((x, i) => walk(x, `${path}[${i}]`, depth + 1));
      return;
    }
    for (const [k, v] of Object.entries(node)) walk(v, path ? `${path}.${k}` : k, depth + 1);
  };
  walk(json, '', 0);
  const best = found.sort((a, b) => b.score - a.score);
  const out = [];
  for (const f of best) {
    if (out.some((o) => f.path.startsWith(`${o.path}[`))) continue;
    out.push(f);
    if (out.length >= max) break;
  }
  return out;
}

// Records for the agent: the fields that say most first (useful ones, then the most often filled), at
// most `cols` of them and `limit` rows.
export function formatRecords({ path: where, rows, keys }, source, { limit = 15, cols = 7 } = {}) {
  const fill = (k) => rows.filter((r) => r[k] !== undefined).length;
  const shown = [...keys].sort((a, b) => (USEFUL_KEY.test(b) - USEFUL_KEY.test(a)) || (fill(b) - fill(a))).slice(0, cols);
  const lines = rows.slice(0, limit).map((r, i) => `${i + 1}. ${shown.filter((k) => r[k] !== undefined).map((k) => `${k}: ${r[k]}`).join(' | ')}`);
  return `${rows.length}${rows.length >= 50 ? '+' : ''} records from ${source}${where ? ` (${where})` : ''}:\n${lines.join('\n')}${rows.length > limit ? `\n(${rows.length - limit} more not shown)` : ''}`;
}

// Appends high-value structured records captured from background XHR/Fetch JSON during readOnce()
// when the rendered DOM is sparse or the page loaded rich record tables (5+ rows) asynchronously.
export function appendCapturedJson(text, capturedLists = [], { minDomChars = 1800, maxLists = 2, limit = 15, maxAppendChars = 3500 } = {}) {
  const unique = [];
  const seen = new Set();
  for (const l of [...(capturedLists || [])].sort((a, b) => (b?.score || 0) - (a?.score || 0))) {
    if (!l?.rows?.length || !l?.keys?.length || PRIVATE_URL.test(String(l.source || ''))) continue;
    const key = `${l.source || ''}|${l.path || ''}`;
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(l);
    if (unique.length >= maxLists) break;
  }
  if (!unique.length) return String(text || '');
  const base = String(text || '');
  if (base.length >= minDomChars && (unique[0].rows?.length || 0) < 5) return base;
  const formatted = unique.map((l) => formatRecords(l, l.source || 'json', { limit })).join('\n\n').slice(0, maxAppendChars);
  return `${base.trimEnd()}\n\nStructured data loaded in background JSON:\n${formatted}`.trim();
}

// The element listing back as a Map of ref -> { kind, label, nth } (resolveRef finds elements again by
// these). An unlabeled box is known by its placeholder ("Search Wikipedia"); nth tells apart elements with
// the same kind and label (Wikipedia's home page lists "Donate now" three times).
export function parseListing(text) {
  const out = new Map();
  const seen = new Map();
  for (const m of String(text || '').matchAll(/^\[(\d+)\] (\S+) "([^"]*)"(?: placeholder="([^"]*)")?(?: -> (https?:\/\/\S+))?/gm)) {
    const e = { kind: m[2], label: m[3] || (m[4] ? `placeholder: ${m[4]}` : ''), ...(m[5] ? { href: m[5] } : {}) };
    const key = `${e.kind}|${e.label}`;
    seen.set(key, (seen.get(key) || 0) + 1);
    out.set(Number(m[1]), { ...e, nth: seen.get(key) });
  }
  return out;
}

// ---- bot walls, consent banners, fallbacks --------------------------------------------
// Travel, banking and shopping sites often block automated browsers. Recognizing that quickly lets
// the agent move on instead of retrying (one session retried usaa.com 49 times).
const BLOCK_PATTERNS = /verify (that )?you are (a )?human|are you a robot|captcha|unusual traffic|access denied|you don'?t have permission to access|sorry, you have been blocked|this request was blocked|pardon our interruption|enable cookies|just a moment\.\.\.|attention required|request blocked|bot detection|please enable (javascript|js) and cookies|enable javascript and cookies to continue|automated (access|queries)|security check|human verification|datadome|kasada|reference #\d+\.[0-9a-f]+|press (&|and) hold|blocked by network security|log in to use old reddit|something went wrong on our end|request unsuccessful|incapsula|perimeterx|confirm (that )?(you are|this \w+ was made by) a human|complete the following challenge/i;

// A page that is one pick in a row of picks, not the end: after the outbound flight, Google Flights shows
// "Choose return to Springfield", and a-flight-booking-page stopped there asking "Would you like me to book
// this flight?" though the booking page was one pick away (act-p2, 2026-11-07; twice before). Said on the
// page itself, so the agent picks the return (choosing books nothing) and goes on.
const CHOICE_STEP = /\b(choose|select|pick) (your |a )?(return(ing)?|departing|outbound|inbound) (flight|trip|to\b)|\breturning flights\b/i;
// The same page listed again with most elements unchanged: only the elements that changed or are new, and
// the main text only if it changed. On deep steps, re-reading full listings of the same page was most of a
// step's prompt (Codex's Summit review, 2026-11-08: ~1,630 prompt tokens a step on a hotel booking page).
// Refs don't change: the full list is still kept for resolveRef. A new page, many changes, a small page or
// browser_read gets the full listing. Returns the elements-and-text part, or null for a full listing.
export function compactListing(prev, s) {
  if (!prev || prev.url !== s.url) return null;
  const lines = String(s.elements || '').split('\n').filter((l) => /^\[\d+\]/.test(l));
  if (lines.length < 12) return null;
  const more = String(s.elements || '').split('\n').find((l) => /more elements not listed/.test(l));
  // Scrolling only moves elements in and out of view: a line whose sole difference is " (offscreen)" counts
  // as unchanged (on saved runs, 76 of 148 same-page listings compact this way, 61 without it).
  const bare = (l) => l.replace(/ \(offscreen\)$/, '');
  const before = new Set(String(prev.elements || '').split('\n').map(bare));
  const changed = lines.filter((l) => !before.has(bare(l)));
  if (changed.length > lines.length * 0.4) return null;
  const refs = (list) => list.map((l) => Number(l.match(/^\[(\d+)\]/)[1]));
  const same = refs(lines.filter((l) => before.has(bare(l))));
  const ranges = [];
  for (const r of same) { const last = ranges.at(-1); if (last && r === last[1] + 1) last[1] = r; else ranges.push([r, r]); }
  const sameText = ranges.map(([a, b]) => (a === b ? `${a}` : `${a}-${b}`)).join(', ');
  return `\nInteractive elements that changed or are new since the last listing of this page (use the [number] as ref):\n${changed.join('\n') || '(none changed)'}\n(${same.length} elements are as in the last listing: refs ${sameText}. Their refs still work; browser_read lists them all.)${more ? `\n${more}` : ''}\n\n`
    + (s.text === prev.text ? 'Main text: unchanged since the last listing of this page.' : `Main text (beginning; use fetch_url to read the whole page):\n${s.text}`);
}

export function choiceStepNote(text) {
  return CHOICE_STEP.test(String(text || '').slice(0, 1500)) ? 'Step: this page asks you to pick a flight for the next leg (the return). Picking one books nothing: pick the one the task wants (the cheapest, if it asked for that) and keep going to the step it asked for.\n' : '';
}

// The option of a dropdown that the agent's words name: its exact label or value, then the same letters
// and digits ("15000" or "15,000" for "$15,000"), then the one label containing them. Autotrader's price
// menu waited 30 seconds for an exact label "15,000" and failed (browse-hard-6). Throws, naming the
// options, when none fits.
export function pickOption(options, text) {
  const norm = (s) => String(s).toLowerCase().replace(/[^a-z0-9]+/g, '');
  const want = norm(text);
  const tests = [(o) => o.label === text || o.value === text, (o) => norm(o.label) === want || norm(o.value) === want];
  for (const t of tests) { const i = options.findIndex(t); if (i >= 0) return i; }
  const part = options.map((o, i) => (want && norm(o.label).includes(want) ? i : -1)).filter((i) => i >= 0);
  if (part.length === 1) return part[0];
  throw new Error(`No option "${text}" in this menu. Its options: ${options.slice(0, 15).map((o) => `"${o.label}"`).join(', ')}${options.length > 15 ? ` and ${options.length - 15} more` : ''}. Type one of them exactly.`);
}
const optionIndex = async (loc, text) => pickOption(await loc.evaluate((el) => [...el.options].map((o) => ({ label: o.label.trim(), value: o.value }))), text);

// "2027-01-23", "01/23/2027", "Jan 23, 2027", "January 23 2027" -> a local Date; anything else -> null.
export function parseDateText(text) {
  const s = String(text || '').trim();
  let m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  if (m) return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (m) return new Date(Number(m[3]), Number(m[1]) - 1, Number(m[2]));
  m = s.match(/^([A-Za-z]{3,9})\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{4})$/);
  if (m) {
    const i = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'].indexOf(m[1].slice(0, 3).toLowerCase());
    if (i >= 0) return new Date(Number(m[3]), i, Number(m[2]));
  }
  return null;
}

function blockBannerMatch(title = '', text = '') {
  // A form's "This site is protected by reCAPTCHA and the Google Privacy Policy and Terms of Service
  // apply" is a notice on a working page, not a check: it made NHTSA's recall lookup count as blocked in
  // 13 of 13 tries (and Disney+ and Netflix help pages, and Wayback copies of them), 2026-10-30.
  const head = `${title}\n${String(text).slice(0, 1500)}`.replace(/(this (site|page|form) is )?protected by (re)?captcha\b[^\n]*|\b(re|h)captcha\b[^\n]{0,40}(privacy policy|terms of service)[^\n]*/gi, '');
  return head.match(BLOCK_PATTERNS);
}

// Explicit bot-wall phrase check (excludes the <120-char empty heuristic so slow SPAs still get hydration time).
export function isExplicitBlock(title = '', text = '') {
  return Boolean(blockBannerMatch(title, text));
}

export function isTimeoutError(err) {
  return /Timeout \d+ms exceeded|timed out/i.test(String(err?.message || err || ''));
}

export function detectBlock(title = '', text = '', status = 0) {
  const code = Number(status) || 0;
  const m = blockBannerMatch(title, text);
  if (m) return `the site shows a bot check ("${m[0]}")${code ? ` (HTTP ${code})` : ''}`;
  const cleanLen = String(text).replace(/\s+/g, ' ').trim().length;
  if ((code === 403 || code === 429 || code === 503) && cleanLen < 600) {
    return `HTTP ${code} (access blocked by site)`;
  }
  if (cleanLen < 120) return 'the page is nearly empty (likely a bot check or a page that needs a real browser)';
  return null;
}

// The facts a page publishes for search engines (schema.org JSON-LD): a product's price and stock, a
// business's address, phone and hours, an event's date and place, a job's pay. Agents dug these out of
// page text one page at a time: a PS5 price check found no price on Amazon's page and fell back to a
// 7-month-old snippet, and a gym search took 50 searches (2026-10-22). `blocks` is the parsed
// <script type="application/ld+json"> contents. Returns a few lines, or ''.
export function pageFacts(blocks) {
  const items = [];
  const walk = (x) => {
    if (!x || typeof x !== 'object' || items.length > 60) return;
    if (Array.isArray(x)) { x.forEach(walk); return; }
    if (x['@graph']) walk(x['@graph']);
    if (x['@type']) items.push(x);
  };
  (blocks || []).forEach(walk);
  const str = (v) => (v == null ? '' : typeof v === 'object' ? str(v.name || v['@value'] || '') : String(v).replace(/\s+/g, ' ').trim());
  const typeOf = (x) => [].concat(x['@type']).map(String).join(' ');
  const money = (o) => {
    if (!o || typeof o !== 'object') return '';
    const cur = o.priceCurrency === 'USD' || !o.priceCurrency ? '$' : `${o.priceCurrency} `;
    const spec = o.priceSpecification && !Array.isArray(o.priceSpecification) ? o.priceSpecification : {};
    const price = o.price ?? spec.price;
    if (o.lowPrice != null) return `${cur}${o.lowPrice}${o.highPrice != null && o.highPrice !== o.lowPrice ? `-${cur}${o.highPrice}` : ''}${o.offerCount ? ` (${o.offerCount} offers)` : ''}`;
    if (price == null || price === '') return '';
    const unit = str(spec.unitText || spec.referenceQuantity?.unitText || '');
    return `${cur}${price}${unit ? `/${unit}` : ''}`;
  };
  // Best Buy's PS5 page lists four offers ($649.99 down to $577.99) with no condition shown: open-box
  // and refurbished units, not four new prices. Each offer says its condition, or that it isn't given.
  const condition = (o) => {
    const c = str(o.itemCondition).replace(/^https?:\/\/schema\.org\//, '');
    return /New/i.test(c) ? 'new' : /Refurb/i.test(c) ? 'refurbished' : /Used/i.test(c) ? 'used' : /Damaged/i.test(c) ? 'damaged' : c ? c.toLowerCase() : '';
  };
  const offersText = (list) => {
    const offers = [].concat(list || []).filter((o) => o && typeof o === 'object');
    if (!offers.length) return '';
    const text = offers.length <= 4
      ? offers.map((o) => offerText(o, offers.length > 1)).filter(Boolean).join('; ')
      : summarizeManyOffers(offers);
    const prices = new Set(offers.map((o) => String(o.price ?? '')).filter(Boolean));
    return text && prices.size > 1 && offers.some((o) => !o.itemCondition) ? `${text} (several prices and the page doesn't say which is new: check before quoting the lowest)` : text;
  };
  const summarizeManyOffers = (offers) => {
    const inStock = offers.filter((o) => /InStock/i.test(o.availability || ''));
    const outStock = offers.filter((o) => /OutOfStock|SoldOut/i.test(o.availability || ''));
    const labelOf = (o) => [str(o.name), str(o.size), str(o.color), !o.name && !o.size && o.sku ? `sku ${str(o.sku)}` : ''].filter(Boolean).join(' ');
    if (inStock.length || outStock.length) {
      const parts = [];
      if (inStock.length) {
        const shown = inStock.slice(0, 8).map((o) => [labelOf(o), money(o)].filter(Boolean).join(' ')).filter(Boolean);
        parts.push(`${inStock.length} in stock${shown.length ? ` (${shown.join(', ')}${inStock.length > 8 ? ', ...' : ''})` : ''}`);
      }
      if (outStock.length) parts.push(`${outStock.length} out of stock`);
      const other = offers.length - inStock.length - outStock.length;
      if (other > 0) parts.push(`${other} other`);
      return parts.join('; ');
    }
    return offers.slice(0, 4).map((o) => offerText(o, true)).filter(Boolean).join('; ') + (offers.length > 4 ? `; +${offers.length - 4} more` : '');
  };
  const offerText = (o, multi = false) => {
    if (!o || typeof o !== 'object') return '';
    const seller = str(o.seller);
    const name = str(o.name) || (multi && o.sku ? `sku ${str(o.sku)}` : '');
    return [
      money(o),
      condition(o),
      name,
      /InStock/i.test(o.availability) ? 'in stock' : /OutOfStock|SoldOut/i.test(o.availability) ? 'out of stock' : /PreOrder/i.test(o.availability) ? 'pre-order' : '',
      seller ? `sold by ${seller}` : '',
      o.priceValidUntil ? `until ${str(o.priceValidUntil).slice(0, 10)}` : '',
      o.isAccessibleForFree === true ? 'free' : '',
    ].filter(Boolean).join(', ');
  };
  const variantGroupSummary = (variants) => {
    const list = [].concat(variants || []).filter((v) => v && typeof v === 'object');
    if (!list.length) return '';
    const inStock = [];
    const outStock = [];
    const unknown = [];
    for (const v of list) {
      const offer = Array.isArray(v.offers) ? v.offers[0] : v.offers;
      const avail = String(offer?.availability || v.availability || '');
      const label = [str(v.color), str(v.size), str(v.name)].filter(Boolean).filter((x, i, a) => i === 0 || !a[i - 1].includes(x)).join(' / ') || str(v.sku);
      const price = offer ? money(offer) : '';
      const item = [label, price].filter(Boolean).join(' ');
      if (/InStock/i.test(avail)) inStock.push(item);
      else if (/OutOfStock|SoldOut/i.test(avail)) outStock.push(label || item);
      else unknown.push(item);
    }
    const parts = [];
    if (inStock.length) parts.push(`${inStock.length} in stock (${inStock.slice(0, 8).join(', ')}${inStock.length > 8 ? ', ...' : ''})`);
    if (outStock.length) parts.push(`${outStock.length} out of stock${outStock.length <= 6 ? ` (${outStock.join(', ')})` : ''}`);
    if (!inStock.length && !outStock.length && unknown.length) parts.push(`${unknown.length} variants`);
    return parts.join('; ');
  };
  const address = (a) => (typeof a === 'string' ? a : a && typeof a === 'object' ? [a.streetAddress, a.addressLocality, a.addressRegion, a.postalCode].map(str).filter(Boolean).join(', ') : '');
  const rating = (r) => (r && r.ratingValue != null ? `rated ${r.ratingValue}${r.bestRating ? `/${r.bestRating}` : ''}${r.reviewCount || r.ratingCount ? ` (${r.reviewCount || r.ratingCount} reviews)` : ''}` : '');
  const hours = (x) => {
    if (x.openingHours) return [].concat(x.openingHours).map(str).join('; ');
    return [].concat(x.openingHoursSpecification || []).slice(0, 7).map((s) => `${[].concat(s.dayOfWeek || []).map((d) => str(d).replace(/^https?:\/\/schema\.org\//, '').slice(0, 3)).join(',')} ${str(s.opens).slice(0, 5)}-${str(s.closes).slice(0, 5)}`).join('; ');
  };
  // A job's pay: { currency, value: { minValue, maxValue, unitText } } or { value: { value } }.
  const pay = (s) => {
    if (!s || typeof s !== 'object') return '';
    const v = s.value && typeof s.value === 'object' ? s.value : { value: s.value };
    const cur = !s.currency || s.currency === 'USD' ? '$' : `${s.currency} `;
    const amount = v.minValue != null ? `${cur}${v.minValue}${v.maxValue != null && v.maxValue !== v.minValue ? `-${cur}${v.maxValue}` : ''}` : v.value != null ? `${cur}${v.value}` : '';
    return amount ? `pay ${amount}${v.unitText ? `/${str(v.unitText).toLowerCase()}` : ''}` : '';
  };
  // A recurring event publishes its series' first date: Main Market's page said Jan 3, 2026 in
  // October. Dates already past are left out; the page's own text has the next one.
  const future = (d) => { const t = Date.parse(str(d)); return Number.isFinite(t) && t > Date.now() - 864e5 ? str(d).replace('T', ' ').slice(0, 16) : ''; };
  const lines = [];
  for (const x of items) {
    const t = typeOf(x);
    const name = str(x.name || x.title);
    // The site's own organization (Visit Springfield's office on an event page) isn't the page's subject.
    if (/^(Organization|Corporation|WebSite|WebPage|NewsMediaOrganization|TouristInformationCenter|BreadcrumbList|SiteNavigationElement|ImageObject|Person)$/.test(t) && items.length > 1) continue;
    let line = '';
    if (/ProductGroup/.test(t) && x.hasVariant) line = [name, x.brand ? `by ${str(x.brand)}` : '', variantGroupSummary(x.hasVariant), offersText(x.offers), rating(x.aggregateRating)].filter(Boolean).join(' · ');
    else if (/Product|Vehicle|Book|SoftwareApplication/.test(t)) line = [name, x.brand ? `by ${str(x.brand)}` : '', offersText(x.offers), rating(x.aggregateRating)].filter(Boolean).join(' · ');
    else if (/Event/.test(t)) line = [name, future(x.startDate) ? `starts ${future(x.startDate)}` : '', future(x.startDate) && future(x.endDate) ? `ends ${future(x.endDate)}` : '', x.location && [str(x.location.name), address(x.location.address)].some(Boolean) ? `at ${[str(x.location.name), address(x.location.address)].filter(Boolean).join(', ')}` : '', /Cancelled|Postponed/i.test(x.eventStatus || '') ? str(x.eventStatus).replace(/^https?:\/\/schema\.org\//, '') : '', offersText(x.offers), x.isAccessibleForFree === true ? 'free' : ''].filter(Boolean).join(' · ');
    else if (/JobPosting/.test(t)) line = [name, x.hiringOrganization ? `at ${str(x.hiringOrganization)}` : '', /TELECOMMUTE/i.test(x.jobLocationType || '') ? 'remote' : address(x.jobLocation?.address || [].concat(x.jobLocation || [])[0]?.address), pay(x.baseSalary), x.employmentType ? str([].concat(x.employmentType).join('/')).toLowerCase() : '', x.datePosted ? `posted ${str(x.datePosted).slice(0, 10)}` : '', x.validThrough ? `closes ${str(x.validThrough).slice(0, 10)}` : ''].filter(Boolean).join(' · ');
    else if (x.address || x.telephone || x.openingHours || x.openingHoursSpecification) line = [name, address(x.address), x.telephone ? str(x.telephone) : '', hours(x) ? `hours ${hours(x)}` : '', x.priceRange ? `price range ${str(x.priceRange)}` : '', x.checkinTime ? `check-in ${str(x.checkinTime)}` : '', x.checkoutTime ? `check-out ${str(x.checkoutTime)}` : '', rating(x.aggregateRating), offersText(x.makesOffer || x.offers)].filter(Boolean).join(' · ');
    else if (/^Offer|AggregateOffer/.test(t)) line = [name, offersText(x)].filter(Boolean).join(' · ');
    const entry = `- ${t.split(' ')[0]}: ${line}`;
    if (line && line !== name && !lines.includes(entry)) lines.push(entry);
    if (lines.length >= 12) break;
  }
  return lines.length ? `Facts this page publishes (its structured data):\n${lines.join('\n').slice(0, 2000)}\n\n` : '';
}
// The price a page marks without structured data ({ price: "$649.00", name }), as a Product block,
// unless the structured data already has a product with a price.
export function withShownPrice(blocks, shown) {
  if (!shown?.price) return blocks;
  const value = Number(String(shown.price).replace(/[^0-9.]/g, '').replace(/\.(?=.*\.)/g, ''));
  if (!(value > 0)) return blocks;
  const priced = JSON.stringify(blocks || []).match(/"@type":"?(?:\[?"?Product)[\s\S]*?"price"/);
  if (priced) return blocks;
  return [...(blocks || []), { '@type': 'Product', name: shown.name || '', offers: { '@type': 'Offer', price: value.toFixed(2), priceCurrency: /£/.test(shown.price) ? 'GBP' : /€/.test(shown.price) ? 'EUR' : 'USD', name: 'price shown on the page' } }];
}

// Parsed JSON-LD blocks from raw script texts (bad JSON is skipped).
export function parseLd(texts) {
  const out = [];
  for (const t of texts || []) { try { out.push(JSON.parse(String(t).trim())); } catch { /* not JSON */ } }
  return out;
}

// A table as text, one line per row, each value named by its column header: "Round-Trip Tram Ride:
// ADULT 21-61 Years $35; YOUNG ADULT 13-20 $30". As plain page text the Sandia Peak price table read
// "ADULT\n21-61 Years CHILD\n2-12 (Under 2 FREE) YOUNG ADULT\n13-20 ...", and an agent priced a
// 23-year-old at the 13-20 rate (2026-10-22). `rows` is cell texts; without a header row the cells
// are joined with " | ".
// Links a reader needs to go further, listed after the page text: the page text alone dropped them, so
// sandiapeak.com's "Please purchase tickets online! BOOK YOUR FLIGHT" led nowhere and an agent quoted an
// old $29 snippet over the ticket page's $35 (l17, 2026-10-23). Tickets, prices, hours, booking, menus,
// applying; at most 10, each once.
const USEFUL_LINK = /\b(tickets?|pric(e|es|ing)|admission|rates?|fees?|hours|schedule|calendar|book( now| online| your| a)?|reserv(e|ation)s?|buy|order|menu|apply|careers?|plan (your|a) visit|visit|directions|location|contact|doi|publisher|full[ -]?text|read (this |the )?article|view article|original article|download (pdf|document|article|full[ -]?text)|pdf|full cast|cast (and|&) crew|credits)\b/i;
export function usefulLinks(links) {
  const seen = new Set();
  const out = [];
  for (const l of links || []) {
    const text = String(l.text || '').replace(/\s+/g, ' ').trim();
    const pdf = /\.pdf(?:$|[?#])/i.test(l.href || '');
    if (!text || text.length > (pdf ? 100 : 50) || (!USEFUL_LINK.test(text) && !pdf) || !/^https?:/.test(l.href || '')) continue;
    const href = String(l.href).replace(/#.*$/, '').replace(/\/$/, '');
    if (seen.has(href)) continue;
    seen.add(href);
    out.push(`- ${text}: ${href}`);
    if (out.length >= 10) break;
  }
  return out.length ? `\n\nLinks on this page (tickets, prices, hours, booking):\n${out.join('\n')}` : '';
}

export function tableText(rows) {
  const clean = rows.map((r) => r.map((c) => String(c ?? '').replace(/\s+/g, ' ').trim())).filter((r) => r.some(Boolean));
  if (!clean.length) return '';
  const [head, ...body] = clean;
  const width = head.length;
  // A header names the columns of the rows as wide as it (a footnote row of one cell doesn't count).
  const headed = head.filter(Boolean).length >= 2 && width <= 12 && body.filter((r) => r.length === width).length >= Math.max(1, body.length / 2)
    && head.filter((c) => /\d/.test(c) && !/[a-z]/i.test(c)).length === 0;
  const joined = (r) => r.filter(Boolean).join(' | ');
  if (!headed) return clean.map(joined).join('\n');
  // Long data tables: the header once, every row's cells in column order (empty ones kept as "-").
  if (body.length > 40) return [head.join(' | '), ...body.map((r) => (r.length === width ? r.map((c) => c || '-').join(' | ') : joined(r)))].join('\n');
  return [joined(head), ...body.map((r) => {
    if (r.length !== width) return joined(r);
    const label = r.filter((c, i) => c && !head[i]).join(' ');
    const values = r.map((c, i) => (c && head[i] ? `${head[i]} ${c}` : '')).filter(Boolean).join('; ');
    return label ? `${label}: ${values}` : values;
  })].join('\n');
}

// The upload boxes as a line for the agent, with a warning when a file sits in the wrong kind of box
// (a cover letter in the résumé box, or the reverse).
export function uploadReport(state) {
  if (!state?.length) return '';
  const isResume = (s) => /r[eé]sum[eé]|curriculum|\bcv\b/i.test(s);
  const isCover = (s) => /cover/i.test(s);
  const wrong = state.filter((b) => b.file && ((isResume(b.label) && isCover(b.file)) || (isCover(b.label) && isResume(b.file) && !isCover(b.file))));
  const lines = [`Upload boxes now: ${state.map((b, i) => `${i + 1}. ${b.label}: ${b.file || '(empty)'}`).join(' · ')}`];
  for (const b of wrong) lines.push(`WARNING: ${b.file} is in the ${b.label} box, which looks wrong. Upload the right file to that box with browser_upload (field "${b.label}") before going on, then check this line again.`);
  return lines.join('\n');
}

// 2026-11-09: totals are exact decimal addition over collected cells, never model arithmetic.
const numericCell=value=>{
  let s=String(value??'').trim();if(!s||/^[-–—]$/.test(s))return {missing:true};
  const parens=/^\(.*\)$/.test(s);if(parens)s=s.slice(1,-1);
  const unit=s.match(/^(USD|EUR|GBP|[$€£])\s*/)?.[1]||'';if(unit)s=s.replace(/^(USD|EUR|GBP|[$€£])\s*/,'');
  const negative=parens||/^\(.*\)$/.test(s);if(!parens&&negative)s=s.slice(1,-1);
  if(!/^-?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d{1,6})?$/.test(s))return {invalid:true};
  s=s.replace(/,/g,'');const minus=s.startsWith('-');s=s.replace(/^-/,'');
  const [whole,fraction='']=s.split('.');return {n:BigInt(whole+fraction)*(negative||minus?-1n:1n),scale:fraction.length,unit};
};
export function tableTotals(headers,rows,columns=[]) {
  if(rows.some(r=>/^(?:grand\s+total|subtotal|total)$/i.test(String(r[0]).trim())))return (Array.isArray(columns)?columns:String(columns).split(',')).map(column=>({column,total:null,error:'Table mixes data and summary rows; inspect the table before totaling.'}));
  const wanted=Array.isArray(columns)?columns:String(columns).split(',').map(s=>s.trim()).filter(Boolean);
  return wanted.map(name=>{
    const indices=headers.flatMap((h,i)=>String(h).trim().toLowerCase()===String(name).trim().toLowerCase()?[i]:[]);
    if(indices.length!==1)return {column:name,total:null,error:'Column missing or ambiguous.'};
    const parsed=rows.map(r=>numericCell(r[indices[0]])),missing=parsed.filter(n=>n.missing).length,invalid=parsed.filter(n=>n.invalid).length,units=new Set(parsed.filter(n=>!n.missing&&!n.invalid).map(n=>n.unit).filter(Boolean));
    if(missing||invalid||units.size>1||!rows.length)return {column:name,total:null,missing,invalid,error:'No complete total: missing, nonnumeric or incompatible-unit cells.'};
    const scale=Math.max(...parsed.map(n=>n.scale),0),sum=parsed.reduce((n,p)=>n+p.n*10n**BigInt(scale-p.scale),0n);
    const abs=(sum<0n?-sum:sum).toString().padStart(scale+1,'0'),decimal=scale?abs.slice(0,-scale)+'.'+abs.slice(-scale):abs;
    return {column:name,total:(sum<0n?'-':'')+decimal,unit:[...units][0]||'',rows:rows.length};
  });
}
export async function collectTablePages(read,open,{table_index=0,max_pages=5,sum_columns=[],signal}={}) {
  const index=Number(table_index),cap=Math.min(10,Math.max(1,Math.floor(Number(max_pages)||5)));
  if(!Number.isInteger(index)||index<0)throw new Error('table_index must be a zero-based nonnegative integer.');
  const urls=new Set(),fingerprints=new Set(),rows=[],pages=[];let headers=null,complete=false,reason='';let origin='';
  for(let i=0;i<cap;i++) {
    if(signal?.aborted){reason='stopped';break;}
    let current;try{current=await read();}catch(e){reason='page read failed: '+e.message;break;}
    let url;try{url=new URL(current.url);}catch{reason='Current page has no HTTP URL.';break;}
    if(!/^https?:$/.test(url.protocol)){reason='Only HTTP(S) pagination is supported.';break;}
    origin ||= url.origin;if(url.origin!==origin){reason='Navigation left the original origin.';break;}
    url.hash='';if(urls.has(url.href)){reason='pagination URL repeated';break;}urls.add(url.href);
    const table=current.tables[index];if(!table?.length||table.length<2){reason='Selected table is missing or empty.';break;}
    if(!headers)headers=table[0].map(String);
    else if(JSON.stringify(headers)!==JSON.stringify(table[0].map(String))){reason='Column headers changed; tables were not mixed.';break;}
    const print=JSON.stringify(table);if(fingerprints.has(print)){reason='page repeated identical table data';break;}fingerprints.add(print);
    const remaining=5000-rows.length,body=table.slice(1);rows.push(...body.slice(0,remaining));pages.push(url.href);
    if(body.length>remaining){reason='5000-row limit';break;}
    const next=[...new Set(current.next||[])];
    if(!next.length){if(current.unhandled)reason='Pagination needs a button or manual page selection; no link was followed.';else complete=true;break;}if(next.length!==1){reason='multiple next-page links; choose the correct table manually';break;}
    let target;try{target=new URL(next[0],url);}catch{reason='Invalid next-page URL.';break;}
    target.hash='';
    if(target.origin!==origin||!/^https?:$/.test(target.protocol)||target.username||target.password||/\b(?:delete|remove|logout|signout|submit|send|purchase|checkout|pay|confirm|book|reserve|order|buy|cancel|unsubscribe)\b/i.test(target.pathname+' '+target.search)){reason='Next link is not a proven read-only same-origin page.';break;}
    const queryKeys=new Set([...url.searchParams.keys(),...target.searchParams.keys()]);
    const changed=[...queryKeys].filter(k=>JSON.stringify(url.searchParams.getAll(k))!==JSON.stringify(target.searchParams.getAll(k)));
    const pagePath=s=>s.replace(/\/(?:page|p)\/\d+\/?$/i,'').replace(/\/$/,'');
    if(pagePath(url.pathname)!==pagePath(target.pathname)||changed.some(k=>!/^(?:page|p|offset|start|cursor|after|before|page[_-]?(?:token|index|number)|limit|per[_-]?page)$/i.test(k))){reason='Next link changes more than recognized pagination fields; continue manually.';break;}
    if(urls.has(target.href)){reason='pagination URL cycle';break;}
    if(i+1===cap){reason='page limit; more pages remain';break;}
    if(signal?.aborted){reason='stopped';break;}
    try{await open(target.href);}catch(e){reason='next page failed: '+e.message;break;}
  }
  const totals=tableTotals(headers||[],rows,sum_columns);
  return {complete,reason,pages,headers:headers||[],rows,totals};
}
export function formatTablePages(r) {
  // 2026-11-09: a character cut can hide rows inside the nominal twenty-row preview. Count only
  // whole displayed rows, so the work-limit metadata does not claim the model saw those hidden rows.
  const preview=[r.headers.join(' | ').slice(0,6000)];let chars=preview[0].length,shownRows=0;
  for(const row of r.rows.slice(0,20)){const line=row.map(c=>String(c).slice(0,120)).join(' | ');if(chars+1+line.length>6000)break;preview.push(line);chars+=1+line.length;shownRows++;}
  const shown=preview.join('\n')+(shownRows<Math.min(20,r.rows.length)||r.headers.join(' | ').length>6000?'\n[Preview cut; totals still use every collected row.]':'');
  return [`${r.complete?'COMPLETE':'PARTIAL'} table collection: ${r.pages.length} pages, ${r.rows.length} data rows.`,
    `COUNTS: PAGES COLLECTED=${r.pages.length}; ROWS COLLECTED=${r.rows.length}; ROWS OUTSIDE PREVIEW=${r.rows.length-shownRows}; COLLECTION LIMITED=${r.complete?0:1}`,
    `LIMIT: ${r.complete?'This pagination chain only.':'Uncollected page/row count unknown.'}`,
    ...r.pages.map((u,i)=>`Page ${i+1}: ${u}`),r.reason?'Stopped: '+r.reason:'No next-page link was present; coverage is limited to this pagination chain.',
    ...r.totals.map(t=>t.total===null?`${t.column}: ${t.error}`:`${r.complete?'Total':'Subtotal of collected pages only'} ${t.column}: ${t.unit}${t.total} (${t.rows} rows).`),
    'Row preview (at most 20; totals used every collected row):',shown,
    r.complete?'Do not claim coverage of other tables, hidden filters or unrelated result pages.':'Do not present a subtotal as the whole-site total. Continue manually after the reported stopping point.'].join('\n');
}

function decodeEntitiesSimple(s) {
  return String(s || '')
    .replace(/&nbsp;/gi, ' ').replace(/&amp;/gi, '&').replace(/&lt;/gi, '<').replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"').replace(/&#39;|&#x27;|&apos;/gi, "'")
    .replace(/&ndash;/gi, '\u2013').replace(/&mdash;/gi, '\u2014')
    .replace(/&lsquo;|&rsquo;/gi, "'").replace(/&ldquo;|&rdquo;/gi, '"')
    .replace(/&hellip;/gi, '\u2026')
    .replace(/&#(\d+);/g, (_, d) => { try { return String.fromCodePoint(Number(d)); } catch { /* invalid codepoint */ return _; } })
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => { try { return String.fromCodePoint(parseInt(h, 16)); } catch { /* invalid hex codepoint */ return _; } });
}

// Removes HTML comments and `<script>...</script>` blocks linearly (O(n)) so quoted `</script>` strings
// inside inline JS never terminate a tag prematurely and leak fake script text into Markdown.
function stripScriptsAndComments(html) {
  const src = String(html || '').replace(/<!--[\s\S]*?-->/g, '');
  let out = '';
  let pos = 0;
  while (pos < src.length) {
    const open = src.slice(pos).search(/<script\b/i);
    if (open < 0) { out += src.slice(pos); break; }
    const tagStart = pos + open;
    out += src.slice(pos, tagStart);
    const gt = src.indexOf('>', tagStart);
    if (gt < 0) break;
    let closeAt = -1;
    let quote = '';
    let esc = false;
    for (let i = gt + 1; i < src.length; i++) {
      const ch = src[i];
      if (quote) {
        if (esc) { esc = false; continue; }
        if (ch === '\\') { esc = true; continue; }
        if (ch === quote) quote = '';
        continue;
      }
      if (ch === '"' || ch === "'" || ch === '`') { quote = ch; continue; }
      if (ch === '<' && /^<\/script\b[^>]*>/i.test(src.slice(i, i + 16))) {
        const end = src.indexOf('>', i);
        closeAt = end >= 0 ? end + 1 : i + 9;
        break;
      }
    }
    if (closeAt < 0) {
      const fallback = src.slice(gt + 1).search(/<\/script\b[^>]*>/i);
      if (fallback < 0) break;
      const end = src.indexOf('>', gt + 1 + fallback);
      closeAt = end >= 0 ? end + 1 : gt + 1 + fallback + 9;
    }
    out += ' ';
    pos = closeAt;
  }
  return out;
}

const HIDDEN_STYLE_RE = /(?:^|;)\s*(?:display\s*:\s*none|visibility\s*:\s*hidden|opacity\s*:\s*0(?:\.0+)?\s*(?:;|$)|font-size\s*:\s*0(?:px|em|rem|%)?\s*(?:;|$)|left\s*:\s*-\d{4,}px)/i;
const MAYBE_HIDDEN_RE = /\bhidden\b|aria-hidden\s*=\s*["']?true|display\s*:\s*none|visibility\s*:\s*hidden|opacity\s*:\s*0|font-size\s*:\s*0|left\s*:\s*-\d{4,}/i;

// Strips hidden CSS/HTML prompt-injection traps and comments before plain HTTP text extraction.
export function stripHiddenHtml(html = '') {
  const noScripts = stripScriptsAndComments(html);
  if (!noScripts || noScripts.length > 1500000 || !MAYBE_HIDDEN_RE.test(noScripts)) return noScripts;
  try {
    const { document } = parseHTML(`<!doctype html><html><body>${noScripts}</body></html>`);
    if (!document?.body) return noScripts;
    for (const el of [...document.body.querySelectorAll('[hidden], [style], [aria-hidden="true"]')]) {
      const style = el.getAttribute?.('style') || '';
      const hasHiddenAttr = el.hasAttribute?.('hidden');
      const ariaHidden = el.getAttribute?.('aria-hidden') === 'true';
      const hiddenStyle = HIDDEN_STYLE_RE.test(style);
      const suspiciousAria = ariaHidden && (hiddenStyle || (String(el.textContent || '').trim().length > 40 && !el.querySelector?.('a[href], table')));
      if (hasHiddenAttr || hiddenStyle || suspiciousAria) el.remove();
    }
    return document.body.innerHTML;
  } catch { return noScripts; }
}

// Deterministic O(n) HTML attribute sequence so quoted Tailwind classes like `[&>a]:hidden` never terminate tags early.
const TAG_ATTR = `(?:[^>"'\\n]|"[^"\\n]{0,500}"|'[^'\\n]{0,500}')*`;
const stripAllHtmlTags = (s) => String(s || '').replace(new RegExp(`<\\/?[a-z][a-z0-9:-]*${TAG_ATTR}>`, 'gi'), ' ').replace(/<[^>]+>/g, ' ');

// Lightweight HTML-to-Markdown conversion for HTTP-first fetches (keeps headings, lists, code, tables, and links intact).
export function htmlToMarkdown(html, baseUrl = '') {
  let src = String(html || '').replace(/\r\n?/g, '\n');
  const baseMatch = src.match(/<base\b[^>]*href\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i);
  const rawBase = decodeEntitiesSimple(baseMatch?.[1] ?? baseMatch?.[2] ?? baseMatch?.[3] ?? '').trim();
  let effectiveBase = baseUrl;
  if (rawBase) {
    try { effectiveBase = baseUrl ? new URL(rawBase, baseUrl).href : new URL(rawBase).href; } catch { /* ignore invalid base */ }
  }

  src = stripHiddenHtml(src);
  const pick = (re) => src.match(re)?.[0] || '';
  const candidate = pick(/<article\b[\s\S]*?<\/article>/i) || pick(/<main\b[\s\S]*?<\/main>/i) || pick(/<div\b[^>]*role=["']main["'][^>]*>[\s\S]*?<\/div>/i);
  if (candidate && candidate.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().length > 400) src = candidate;

  src = src.replace(new RegExp(`<(style|noscript|svg|nav|header|footer|aside|template)\\b${TAG_ATTR}>[\\s\\S]*?<\\/\\1>`, 'gi'), ' ');

  const codeBlocks = [];
  src = src.replace(new RegExp(`<pre\\b(${TAG_ATTR})>([\\s\\S]*?)<\\/pre>`, 'gi'), (_, preAttrs, inner, offset, fullStr) => {
    const codeTag = inner.match(new RegExp(`<code\\b(${TAG_ATTR})>`, 'i'))?.[1] || '';
    const beforeCtx = fullStr.slice(Math.max(0, offset - 220), offset);
    let lang = '';
    for (const attrs of [codeTag, preAttrs, beforeCtx]) {
      const lm = attrs.match(/data-language\s*=\s*["']?([a-z0-9+#._-]+)|\b(?:language|lang|highlight)-([a-z0-9+#._-]+)/i);
      const rawLang = (lm?.[1] || lm?.[2] || '').toLowerCase();
      if (rawLang && !/^(?:none|text|plain|default|notranslate|nohighlight|block)$/.test(rawLang)) {
        lang = rawLang.replace(/^python\d+$/, 'python');
        break;
      }
    }
    const code = decodeEntitiesSimple(stripAllHtmlTags(inner.replace(new RegExp(`<code\\b${TAG_ATTR}>|<\\/code>`, 'gi'), '').replace(/<br\s*\/?>/gi, '\n'))).trim();
    const id = `@@CODEBLOCK_${codeBlocks.length}@@`;
    codeBlocks.push(code ? `\n\n\`\`\`${lang}\n${code}\n\`\`\`\n\n` : '');
    return id;
  });

  const tableBlocks = [];
  src = src.replace(/<table[\s\S]*?<\/table>/gi, (t) => {
    const text = (s) => decodeEntitiesSimple(stripAllHtmlTags(s.replace(/<br\s*\/?>/gi, ' '))).replace(/\s+/g, ' ').trim();
    const rows = [...t.matchAll(/<tr[\s\S]*?<\/tr>/gi)].map((r) => [...r[0].matchAll(new RegExp(`<t[dh]${TAG_ATTR}>([\\s\\S]*?)<\\/t[dh]>`, 'gi'))].map((c) => text(c[1])));
    const formatted = tableText(rows);
    const id = `@@TABLEBLOCK_${tableBlocks.length}@@`;
    tableBlocks.push(formatted ? `\n\n${formatted}\n\n` : '');
    return id;
  });

  src = src
    .replace(new RegExp(`<a\\b${TAG_ATTR}href=["']([^"']+)["']${TAG_ATTR}>([\\s\\S]*?)<\\/a>`, 'gi'), (_, href, label) => {
      const txt = decodeEntitiesSimple(stripAllHtmlTags(label)).replace(/\s+/g, ' ').trim();
      if (!txt) return '';
      let resolved = href.trim();
      if (effectiveBase && !/^(https?:|mailto:|#|javascript:)/i.test(resolved)) {
        try { resolved = new URL(resolved, effectiveBase).href; } catch { /* keep relative */ }
      }
      if (/^https?:\/\//i.test(resolved) && txt.length <= 120 && !/^javascript:/i.test(resolved)) {
        return `[${txt}](${resolved})`;
      }
      return txt;
    })
    .replace(new RegExp(`<h([1-6])\\b${TAG_ATTR}>([\\s\\S]*?)<\\/h\\1>`, 'gi'), (_, n, inner) => `\n\n${'#'.repeat(Number(n))} ${decodeEntitiesSimple(stripAllHtmlTags(inner)).replace(/\s+/g, ' ').trim()}\n\n`)
    .replace(new RegExp(`<li\\b${TAG_ATTR}>`, 'gi'), '\n- ')
    .replace(new RegExp(`<blockquote\\b${TAG_ATTR}>`, 'gi'), '\n> ')
    .replace(/<(?:br|hr)\s*\/?>/gi, '\n')
    .replace(new RegExp(`<\\/?(?:p|div|section|article|tr|ul|ol|dl|dt|dd)\\b${TAG_ATTR}>`, 'gi'), '\n');
  src = stripAllHtmlTags(src);

  let md = decodeEntitiesSimple(src)
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n[ \t]+\n/g, '\n\n')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  for (let i = 0; i < tableBlocks.length; i++) md = md.replace(`@@TABLEBLOCK_${i}@@`, tableBlocks[i]);
  for (let i = 0; i < codeBlocks.length; i++) md = md.replace(`@@CODEBLOCK_${i}@@`, codeBlocks[i]);
  return md.replace(/\n{3,}/g, '\n\n').trim();
}

// Fast raw/machine-readable doc discovery for GitHub repo roots and docs sites (/llms.txt).
export function discoverPrimaryDocUrl(url) {
  try {
    const u = new URL(String(url || ''));
    const host = u.hostname.toLowerCase();
    const parts = u.pathname.split('/').filter(Boolean);
    if (host === 'github.com' && parts.length === 2) {
      return `https://raw.githubusercontent.com/${parts[0]}/${parts[1]}/HEAD/README.md`;
    }
    if (/^docs\./i.test(host) || /^\/(?:docs?|documentation|specification|spec|guide|reference)(?:\/|$)/i.test(u.pathname)) {
      if (!/\/llms(?:-full)?\.txt$/i.test(u.pathname)) return `${u.origin}/llms.txt`;
    }
  } catch { /* invalid URL */ }
  return null;
}

const UA_FALLBACK = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/153.0.0.0 Safari/537.36';
const UA_MAJOR = (UA_FALLBACK.match(/Chrome\/(\d+)/) || [])[1] || '153';
export const BROWSER_HTTP_HEADERS = {
  'user-agent': UA_FALLBACK,
  accept: 'text/markdown;q=1.0, application/rss+xml;q=0.95, application/atom+xml;q=0.95, application/json;q=0.9, text/html;q=0.85, application/xhtml+xml;q=0.8, text/plain;q=0.7, */*;q=0.5',
  'accept-language': 'en-US,en;q=0.9',
  'sec-ch-ua': `"Chromium";v="${UA_MAJOR}", "Google Chrome";v="${UA_MAJOR}", "Not?A_Brand";v="99"`,
  'sec-ch-ua-mobile': '?0',
  'sec-ch-ua-platform': '"Windows"',
  'sec-fetch-dest': 'document',
  'sec-fetch-mode': 'navigate',
  'sec-fetch-site': 'none',
  'upgrade-insecure-requests': '1',
};

export const HEAVY_RESOURCE_TYPES = new Set(['image', 'media', 'font']);
// Aborts heavy binary assets (images, video/audio, webfonts) on background read/extract tabs while
// letting document/script/XHR requests fall through to context routes (like AD_RE or test mocks).
export async function blockHeavyAssets(tab) {
  if (typeof tab?.route !== 'function') return false;
  await tab.route('**/*', (route) => (
    HEAVY_RESOURCE_TYPES.has(route.request().resourceType())
      ? route.abort('blockedbyclient').catch(() => {})
      : route.fallback().catch(() => {})
  )).catch(() => {});
  return true;
}

// Scans a balanced JSON object/array literal starting at `idx`, returning the raw slice or ''.
function sliceBalancedJson(src, idx, maxLen = 600000) {
  const open = src[idx];
  if (open !== '{' && open !== '[') return '';
  const limit = Math.min(src.length, idx + maxLen);
  let depth = 0;
  let inStr = false;
  let esc = false;
  for (let i = idx; i < limit; i++) {
    const ch = src[i];
    if (inStr) {
      if (esc) { esc = false; continue; }
      if (ch === '\\') { esc = true; continue; }
      if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') { inStr = true; continue; }
    if (ch === '{' || ch === '[') depth++;
    else if (ch === '}' || ch === ']') {
      depth--;
      if (depth === 0) return src.slice(idx, i + 1);
    }
  }
  return '';
}

// Extracts embedded SSR hydration JSON (__NEXT_DATA__, __INITIAL_STATE__, __APOLLO_STATE__, etc.)
// directly from raw HTML over plain HTTP before stripping script tags.
export function extractEmbeddedState(html, baseUrl = '') {
  const src = String(html || '').slice(0, 1500000);
  if (!src) return { lists: [], summary: '' };
  const blobs = [];
  const tryPush = (tag, rawJson) => {
    if (!rawJson || rawJson.length < 40 || rawJson.length > 800000) return;
    try { blobs.push({ tag, data: JSON.parse(rawJson) }); } catch { /* non-JSON JS literal */ }
  };

  const scriptTags = [
    ['next_data', /<script\b[^>]*id=["']__NEXT_DATA__["'][^>]*>([\s\S]*?)<\/script>/gi],
    ['nuxt_data', /<script\b[^>]*id=["']__NUXT_DATA__["'][^>]*>([\s\S]*?)<\/script>/gi],
    ['app_json', /<script\b[^>]*type=["']application\/json["'][^>]*id=["'][^"']*(?:state|data|props|product|initial|remix)[^"']*["'][^>]*>([\s\S]*?)<\/script>/gi],
  ];
  for (const [tag, re] of scriptTags) {
    for (const m of src.matchAll(re)) tryPush(tag, m[1].trim());
  }

  const assignRe = /\b(?:window\.|self\.)?(__(?:INITIAL_STATE|APOLLO_STATE|PRELOADED_STATE|NUXT|REMIX_CONTEXT|remixContext)__)\s*=\s*(?=[{\[])/g;
  for (const m of src.matchAll(assignRe)) {
    const start = m.index + m[0].length;
    tryPush(m[1].replace(/^__|__$/g, '').toLowerCase(), sliceBalancedJson(src, start));
  }

  // Next.js App Router RSC chunks (`self.__next_f.push([1, "..."])`)
  let rscChunks = 0;
  for (const m of src.matchAll(/self\.__next_f\.push\(\[\s*\d+\s*,\s*("(?:\\.|[^"\\]){20,250000}")\s*\]\)/g)) {
    if (++rscChunks > 30) break;
    try {
      const decoded = JSON.parse(m[1]);
      for (const line of String(decoded).split('\n')) {
        const idx = line.search(/(?:^|^[0-9a-f]+:)\s*[{\[]/i);
        const start = idx >= 0 ? line.indexOf(line.match(/[{\[]/)?.[0] || '{', idx) : line.search(/[{\[]/);
        if (start >= 0) tryPush('next_rsc', sliceBalancedJson(line, start));
      }
    } catch { /* ignore malformed RSC chunk */ }
  }

  let hostLabel = '';
  try { hostLabel = baseUrl ? new URL(baseUrl).hostname : ''; } catch { /* ignore */ }
  const lists = [];
  for (const { tag, data } of blobs) {
    for (const list of recordsIn(data, { max: 2 })) {
      lists.push({ ...list, source: `${hostLabel ? `${hostLabel}:` : ''}ssr:${tag}`.slice(0, 100) });
      if (lists.length >= 4) break;
    }
    if (lists.length >= 4) break;
  }
  return { lists, summary: lists.length ? appendCapturedJson('', lists, { minDomChars: Infinity }) : '' };
}

// Extracts per-variant availability from structured HTML/JSON on product pages (Shopify embedded
// product JSON, WooCommerce variation attributes, JSON-LD ProductGroup/Product offers).
export function extractProductVariants(html, _baseUrl = '') {
  const src = String(html || '').slice(0, 2000000);
  if (!src) return [];
  const out = [];
  const seen = new Set();
  const push = (v) => {
    const label = String(v?.label || '').replace(/\s+/g, ' ').trim();
    if (!label || typeof v?.available !== 'boolean') return;
    const key = `${label.toLowerCase()}|${v.sku || ''}`;
    if (seen.has(key)) return;
    seen.add(key);
    const price = v.price == null ? NaN : Number(v.price);
    const compareAt = v.compareAt == null ? NaN : Number(v.compareAt);
    const currency = String(v.currency || '').trim().toUpperCase().slice(0, 3);
    out.push({
      label: label.slice(0, 80),
      price: Number.isFinite(price) && price > 0 ? price : null,
      compareAt: Number.isFinite(compareAt) && compareAt > 0 ? compareAt : null,
      ...(currency ? { currency } : {}),
      available: v.available,
      sku: String(v.sku || '').trim().slice(0, 40),
    });
  };

  const pageHasShopifyMarker = /cdn\.shopify\.com|Shopify\.shop|shopify-section|data-product-json|ProductJson/i.test(src);
  const ZERO_DECIMAL_CURR = /^(?:JPY|KRW|VND|CLP|ISK|BIF|DJF|GNF|KMF|MGA|PYG|RWF|UGX|VUV|XAF|XOF|XPF)$/i;
  const detectShopifyCents = (node, scriptTag = '', variants = []) => {
    const cur = String(node?.currency || node?.priceCurrency || '').trim().toUpperCase();
    if (cur && ZERO_DECIMAL_CURR.test(cur)) return false;
    const hasShape = variants.some((v) => v && typeof v === 'object' && ('option1' in v || 'compare_at_price' in v || 'inventory_management' in v || 'requires_shipping' in v));
    const scriptMarker = /ProductJson|product-json|shopify/i.test(scriptTag);
    if ((pageHasShopifyMarker || scriptMarker) && hasShape) return true;
    const strongShape = variants.some((v) => v && typeof v === 'object' && 'option1' in v && ('compare_at_price' in v || 'inventory_management' in v || 'requires_shipping' in v));
    return strongShape && !cur;
  };

  const normPrice = (p, { shopifyCents = false, currency = '' } = {}) => {
    if (p == null || p === '') return null;
    if (typeof p === 'string') {
      const sym = p.match(/([$€£¥])/);
      const s = p.replace(/[$€£¥,\s]/g, '').replace(/[^\d.-]/g, '');
      const n = Number(s);
      if (!Number.isFinite(n)) return null;
      if (sym || s.includes('.')) return n;
      if (shopifyCents) return n / 100;
      if (currency) return n;
      return null;
    }
    if (typeof p === 'number') {
      if (!Number.isFinite(p)) return null;
      if (!Number.isInteger(p)) return p;
      if (shopifyCents) return p / 100;
      if (currency) return p;
      return null; // No evidence whether integer is cents or whole currency units
    }
    return null;
  };

  const walkVariants = (node, depth = 0, ctx = {}) => {
    if (!node || typeof node !== 'object' || depth > 5 || out.length >= 200) return;
    if (Array.isArray(node)) {
      for (const el of node) walkVariants(el, depth + 1, ctx);
      return;
    }
    const cur = String(node.currency || node.priceCurrency || ctx.currency || '').trim().toUpperCase();
    if (Array.isArray(node.variants) && node.variants.length) {
      const shopifyCents = detectShopifyCents(node, ctx.scriptTag || '', node.variants);
      for (const v of node.variants) {
        if (!v || typeof v !== 'object' || typeof v.available !== 'boolean') continue;
        const opts = [v.option1, v.option2, v.option3].filter((x) => x != null && String(x).trim() !== '' && String(x).toLowerCase() !== 'default title');
        const label = opts.length ? opts.join(' / ') : (v.title || v.name || '');
        if (!label || String(label).toLowerCase() === 'default title') continue;
        const vCur = String(v.currency || v.priceCurrency || cur || '').trim().toUpperCase();
        push({
          label,
          price: normPrice(v.price, { shopifyCents, currency: vCur }),
          compareAt: normPrice(v.compare_at_price, { shopifyCents, currency: vCur }),
          currency: vCur,
          available: v.available,
          sku: v.sku || '',
        });
      }
    }
    for (const k of ['product', 'initialProduct', 'productData', 'data', 'props', 'pageProps']) {
      if (node[k] && typeof node[k] === 'object') walkVariants(node[k], depth + 1, { ...ctx, currency: cur });
    }
  };

  // 1. Embedded <script type="application/json"> blobs (Shopify themes, Next.js, etc.)
  for (const m of src.matchAll(/<script\b([^>]*type=["']application\/json["'][^>]*)>([\s\S]*?)<\/script>/gi)) {
    const raw = m[2].trim();
    if (raw.length < 30 || raw.length > 600000 || !/"variants"\s*:/i.test(raw)) continue;
    try { walkVariants(JSON.parse(raw), 0, { scriptTag: m[1] || '' }); } catch { /* ignore malformed JSON */ }
  }

  // 2. Inline JS assignments holding product/variant JSON (e.g. `var meta = {"product":...}` or `product: {...}`)
  for (const m of src.matchAll(/\b(?:var\s+\w+\s*=\s*|window\.\w+\s*=\s*|"product"\s*:\s*)(?=\{[^{}]{0,2000}"variants"\s*:)/gi)) {
    const start = m.index + m[0].length;
    const raw = sliceBalancedJson(src, start, 400000);
    if (!raw || !/"available"\s*:\s*(?:true|false)/i.test(raw)) continue;
    try { walkVariants(JSON.parse(raw)); } catch { /* ignore non-JSON literal */ }
  }

  // 3. WooCommerce `data-product_variations="[...]"` HTML attribute
  for (const m of src.matchAll(/data-product_variations=(?:"([^"]{20,500000})"|'([^']{20,500000})')/gi)) {
    const raw = decodeEntitiesSimple(m[1] || m[2] || '');
    try {
      const list = JSON.parse(raw);
      if (!Array.isArray(list)) continue;
      for (const v of list) {
        if (!v || typeof v !== 'object' || typeof v.is_in_stock !== 'boolean') continue;
        const attrs = v.attributes && typeof v.attributes === 'object' ? Object.values(v.attributes).filter(Boolean).join(' / ') : '';
        push({
          label: attrs || v.sku || '',
          price: v.display_price ?? v.display_regular_price ?? null,
          compareAt: v.display_regular_price && Number(v.display_regular_price) > Number(v.display_price) ? v.display_regular_price : null,
          available: v.is_in_stock,
          sku: v.sku || '',
        });
      }
    } catch { /* ignore malformed variation JSON */ }
  }

  // 4. Schema.org JSON-LD ProductGroup.hasVariant / Product.offers with per-variant labels
  const ldBlocks = parseLd([...src.matchAll(/<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)].slice(0, 20).map((m) => m[1]));
  const walkLd = (x) => {
    if (!x || typeof x !== 'object' || out.length >= 200) return;
    if (Array.isArray(x)) { x.forEach(walkLd); return; }
    if (x['@graph']) walkLd(x['@graph']);
    const t = [].concat(x['@type'] || []).join(' ');
    if (/ProductGroup/.test(t) && Array.isArray(x.hasVariant)) {
      for (const v of x.hasVariant) {
        const offer = Array.isArray(v?.offers) ? v.offers[0] : v?.offers;
        const availStr = String(offer?.availability || v?.availability || '');
        if (!/InStock|OutOfStock|SoldOut/i.test(availStr)) continue;
        const label = [v.color, v.size, v.name].filter((s) => s && typeof s === 'string').filter((s, i, a) => i === 0 || !a[i - 1].includes(s)).join(' / ') || v.sku || '';
        push({ label, price: offer?.price ?? null, compareAt: null, currency: offer?.priceCurrency || '', available: /InStock/i.test(availStr), sku: v.sku || '' });
      }
    } else if (/Product/.test(t) && Array.isArray(x.offers) && x.offers.length > 1) {
      for (const o of x.offers) {
        const availStr = String(o?.availability || '');
        if (!/InStock|OutOfStock|SoldOut/i.test(availStr)) continue;
        const label = [o.name, o.size, o.sku ? `sku ${o.sku}` : ''].filter((s) => s && typeof s === 'string').join(' / ');
        if (!label) continue;
        push({ label, price: o?.price ?? null, compareAt: null, currency: o?.priceCurrency || '', available: /InStock/i.test(availStr), sku: o.sku || '' });
      }
    }
  };
  ldBlocks.forEach(walkLd);
  return out;
}

const fmtCurrencyAmount = (amount, currency) => {
  const c = String(currency || '').toUpperCase();
  if (!c || c === 'USD') return `$${amount.toFixed(2)}`;
  if (c === 'EUR') return `€${amount.toFixed(2)}`;
  if (c === 'GBP') return `£${amount.toFixed(2)}`;
  if (c === 'JPY') return `¥${Math.round(amount)}`;
  return `${c} ${amount.toFixed(2)}`;
};
export function formatVariantSummary(variants, { maxChars = 1200 } = {}) {
  const list = (Array.isArray(variants) ? variants : []).filter((v) => v && v.label && typeof v.available === 'boolean');
  if (!list.length) return '';
  const inStock = list.filter((v) => v.available);
  const outStock = list.filter((v) => !v.available);
  const fmtIn = (v) => {
    const p = v.price != null ? ` (${fmtCurrencyAmount(v.price, v.currency)}${v.compareAt && v.compareAt > v.price ? `, was ${fmtCurrencyAmount(v.compareAt, v.currency)}` : ''})` : '';
    return `${v.label}${p}`;
  };
  const lines = [`Product variants / availability (${inStock.length} in stock, ${outStock.length} out of stock):`];
  if (inStock.length) {
    const shown = inStock.slice(0, 25).map(fmtIn).join(', ');
    lines.push(`- In stock: ${shown}${inStock.length > 25 ? `, +${inStock.length - 25} more` : ''}`);
  } else {
    lines.push('- In stock: none');
  }
  if (outStock.length) {
    const shown = outStock.slice(0, 25).map((v) => v.label).join(', ');
    lines.push(`- Out of stock: ${shown}${outStock.length > 25 ? `, +${outStock.length - 25} more` : ''}`);
  }
  const text = lines.join('\n');
  return `${text.length > maxChars ? `${text.slice(0, maxChars - 3)}...` : text}\n\n`;
}

// Fetches Shopify's public `/products/<handle>.js` endpoint when a product page didn't embed
// per-variant stock in its HTML directly. General Shopify platform support, not site-specific.
async function fetchShopifyVariants(url, html, opts = {}) {
  if (opts.noVariantProbe) return '';
  const isLocal = /^https?:\/\/(?:127\.0\.0\.1|localhost)(?::|\/|$)/i.test(String(url || ''));
  if (isLocal && !opts.allowLocalVariantProbe) return '';
  let u;
  try { u = new URL(url); } catch { /* invalid URL: no variant probe */ return ''; }
  const m = u.pathname.match(/\/products\/([^/?#]+)\/?$/i);
  if (!m) return '';
  if (!/cdn\.shopify\.com|Shopify\.shop|shopify-section/i.test(String(html || ''))) return '';
  try {
    const r = await fetch(`${u.origin}/products/${m[1]}.js`, {
      headers: { accept: 'application/json', 'user-agent': UA_FALLBACK },
      signal: AbortSignal.timeout(5000),
    });
    if (!r.ok) return '';
    const data = await r.json();
    if (!Array.isArray(data?.variants) || !data.variants.length) return '';
    const variants = data.variants.map((v) => {
      const optsList = [v.option1, v.option2, v.option3].filter((x) => x != null && String(x).trim() !== '' && String(x).toLowerCase() !== 'default title');
      const label = optsList.length ? optsList.join(' / ') : String(v.title || '').trim();
      return {
        label,
        price: Number.isFinite(Number(v.price)) ? Number(v.price) / 100 : null,
        compareAt: Number.isFinite(Number(v.compare_at_price)) && Number(v.compare_at_price) > 0 ? Number(v.compare_at_price) / 100 : null,
        available: Boolean(v.available),
        sku: String(v.sku || ''),
      };
    }).filter((v) => v.label && v.label.toLowerCase() !== 'default title');
    return formatVariantSummary(variants);
  } catch { /* variant endpoint unavailable or blocked */ return ''; }
}

// Extracts OpenGraph/price metadata, RSS/Atom feeds, <link rel="next">, and publication/modified dates from HTML.
export function extractHtmlMetadata(html, baseUrl = '') {
  const head = String(html || '').slice(0, 120000);
  const abs = (href) => {
    const raw = String(href || '').trim();
    if (!raw || /^(?:javascript:|mailto:|#)/i.test(raw)) return '';
    try { const u = baseUrl ? new URL(raw, baseUrl) : new URL(raw); return /^https?:$/i.test(u.protocol) ? u.href : ''; } catch { return ''; }
  };
  const attr = (tag, name) => {
    const m = tag.match(new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i'));
    return decodeEntitiesSimple(m?.[1] ?? m?.[2] ?? m?.[3] ?? '').trim();
  };
  let price = '';
  let name = '';
  let published = '';
  let modified = '';
  const feeds = [];
  let nextUrl = '';
  for (const m of head.matchAll(/<meta\b[^>]*>/gi)) {
    const tag = m[0];
    const key = (attr(tag, 'property') || attr(tag, 'itemprop') || attr(tag, 'name')).toLowerCase();
    const content = attr(tag, 'content');
    if (!content) continue;
    if (!price && /^(?:product:price:amount|og:price:amount|price|twitter:data1)$/.test(key) && /\d/.test(content) && content.length < 40) price = content;
    if (!name && /^(?:og:title|twitter:title)$/.test(key)) name = content.slice(0, 160);
    const rawIso = content.match(/(?:^|[^0-9])(\d{4}-\d{2}-\d{2})(?=[^0-9]|$)/)?.[1]
      || (/^\d{10}$/.test(content) ? new Date(Number(content) * 1000).toISOString().slice(0, 10) : '');
    const iso = rawIso && /^19[7-9]\d|^20\d\d/.test(rawIso) ? rawIso : '';
    if (iso && !published && /^(?:article:published_time|og:published_time|pubdate|publish[-_]?date|datepublished|dc\.date\.issued|date)$/.test(key)) published = iso;
    if (iso && !modified && /^(?:article:modified_time|og:updated_time|datemodified|dc\.date\.modified|last[-_]?modified)$/.test(key)) modified = iso;
  }
  if (!published) {
    published = head.match(/<time\b[^>]*datetime=["'](\d{4}-\d{2}-\d{2})/i)?.[1] || '';
  }
  for (const m of head.matchAll(/<link\b[^>]*>/gi)) {
    const tag = m[0];
    const rel = attr(tag, 'rel').toLowerCase().split(/\s+/);
    const href = abs(attr(tag, 'href'));
    if (!href) continue;
    if (rel.includes('alternate') && /(rss|atom)\+xml/i.test(attr(tag, 'type')) && !feeds.includes(href) && feeds.length < 2) {
      feeds.push(href);
    }
    if (!nextUrl && rel.includes('next')) nextUrl = href;
  }
  return { shown: price ? { price, name } : null, feeds, nextUrl, published, modified };
}

// Runs @mozilla/readability via linkedom over plain HTTP HTML (with hidden-injection stripping) and formats clean Markdown.
export function readabilityExtract(html, baseUrl = '') {
  const src = stripHiddenHtml(html);
  if (!src || src.length > 1500000) return '';
  try {
    const wrapped = /<html\b/i.test(src.slice(0, 800)) ? src : `<!doctype html><html><body>${src}</body></html>`;
    const { document } = parseHTML(wrapped);
    if (!document?.body || !isProbablyReaderable(document)) return '';
    // Propagate wrapper code-language classes (e.g. Sphinx div.highlight-python, Docusaurus data-language)
    // onto <pre> before Readability parses/simplifies wrappers, and keep classes intact.
    for (const pre of [...document.body.querySelectorAll('pre')]) {
      let node = pre;
      for (let up = 0; up < 4 && node; up++, node = node.parentElement) {
        const cls = `${node.getAttribute?.('class') || ''} data-language=${node.getAttribute?.('data-language') || ''}`;
        const lm = cls.match(/data-language=([a-z0-9+#._-]+)|\b(?:language|lang|highlight)-([a-z0-9+#._-]+)/i);
        const lang = (lm?.[1] || lm?.[2] || '').toLowerCase();
        if (lang && !/^(?:none|text|plain|default|notranslate|nohighlight|block)$/.test(lang)) {
          pre.setAttribute('class', `${pre.getAttribute('class') || ''} language-${lang.replace(/^python\d+$/, 'python')}`.trim());
          break;
        }
      }
    }
    const parsed = new Readability(document, { keepClasses: true }).parse();
    const textLen = String(parsed?.textContent || '').replace(/\s+/g, ' ').trim().length;
    if (textLen < 400) return '';
    const md = htmlToMarkdown(parsed.content || '', baseUrl);
    return md.length >= 250 ? md : '';
  } catch { /* variant endpoint unavailable or blocked */ return ''; }
}

// Plain HTTP request + clean Markdown/text, for fast HTTP-first reads or pages the browser can't load.
// Converts RSS 2.0 / Atom XML feeds into a clean numbered list (title, date, link, snippet) without a browser.
export function parseFeedXml(xml = '') {
  const s = String(xml || '');
  if (!/<(rss|feed|rdf:RDF)\b/i.test(s.slice(0, 1000))) return null;
  const decode = (v) => String(v || '')
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
    .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&nbsp;/g, ' ')
    .replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
  const feedTitle = decode(s.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] || 'Feed');
  const entries = [...s.matchAll(/<(?:item|entry)\b[^>]*>([\s\S]*?)<\/(?:item|entry)>/gi)].slice(0, 30);
  if (!entries.length) return null;
  const rows = entries.map((m, i) => {
    const b = m[1];
    const title = decode(b.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] || '(untitled)');
    const link = decode(b.match(/<link[^>]*href=["']([^"']+)["'][^>]*\/?>/i)?.[1] || b.match(/<link[^>]*>([\s\S]*?)<\/link>/i)?.[1] || '');
    const date = decode(b.match(/<(?:pubDate|published|updated|dc:date)[^>]*>([\s\S]*?)<\/(?:pubDate|published|updated|dc:date)>/i)?.[1] || '').slice(0, 25);
    const desc = decode(b.match(/<(?:description|summary|content)[^>]*>([\s\S]*?)<\/(?:description|summary|content)>/i)?.[1] || '').slice(0, 180);
    const bare = (v) => v.toLowerCase().replace(/[^\p{L}\p{N}]/gu, ''); // Google News repeats the headline as the description
    return `${i + 1}. ${title}${date ? ` (${date})` : ''}${link ? ` — ${link}` : ''}${desc && !bare(title).includes(bare(desc)) ? `\n   ${desc}` : ''}`;
  });
  return { title: feedTitle, text: rows.join('\n') };
}

export const isStructuredUrl = (url) => /\.(rss|atom|xml|json|csv|tsv|xlsx|zip)($|\?)|[?&]format=rss\b|\/(feed|rss)(\/|$|\?)/i.test(String(url || ''));

// Parses CSV/TSV (respecting quoted commas) into a readable Markdown pipe table.
export function formatCsvPreview(raw = '', { delimiter = ',', maxRows = 80 } = {}) {
  const lines = String(raw || '').replace(/^\uFEFF/, '').split(/\r?\n/).filter((l) => l.trim());
  if (!lines.length) return '';
  const parseLine = (line) => {
    const cells = [];
    let cur = '';
    let inQ = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (ch === '"') {
        if (inQ && line[i + 1] === '"') { cur += '"'; i++; }
        else inQ = !inQ;
      } else if (ch === delimiter && !inQ) {
        cells.push(cur.replace(/\|/g, '/').replace(/\s+/g, ' ').trim());
        cur = '';
      } else {
        cur += ch;
      }
    }
    cells.push(cur.replace(/\|/g, '/').replace(/\s+/g, ' ').trim());
    return cells;
  };
  const rows = lines.slice(0, maxRows).map(parseLine);
  const cols = Math.max(1, rows[0]?.length || 1);
  const pad = (r) => Array.from({ length: cols }, (_, i) => r[i] || '').join(' | ');
  const out = [`| ${pad(rows[0])} |`, `| ${Array.from({ length: cols }, () => '---').join(' | ')} |`, ...rows.slice(1).map((r) => `| ${pad(r)} |`)];
  if (lines.length > maxRows) out.push(`\n[${lines.length - maxRows} more rows not shown]`);
  return out.join('\n');
}

// Safe best-effort ZIP archive inspector: lists entries and extracts small readable text/csv/json/md members.
export async function parseZipBuffer(buffer, { maxBytes = 60000 } = {}) {
  const tmpFile = path.join(os.tmpdir(), `agent-studio-zip-${Date.now()}-${Math.random().toString(36).slice(2)}.zip`);
  const exec = promisify(execFile);
  try {
    await fs.promises.writeFile(tmpFile, buffer);
    const py = process.platform === 'win32' ? 'python' : 'python3';
    const script = `import sys, json, zipfile
p, cap = sys.argv[1], int(sys.argv[2])
exts = ('.txt', '.md', '.csv', '.tsv', '.json', '.xml', '.yaml', '.yml')
with zipfile.ZipFile(p, 'r') as z:
  names = z.namelist()
  previews = []
  used = 0
  for n in names:
    if n.endswith('/') or '..' in n or n.startswith('/'): continue
    if not n.lower().endswith(exts): continue
    if used >= cap: break
    try:
      raw = z.read(n)[:cap - used]
      txt = raw.decode('utf-8', errors='replace')
      previews.append({"name": n, "text": txt})
      used += len(txt)
    except Exception:
      pass
  print(json.dumps({"entries": names[:100], "total": len(names), "previews": previews}))
`;
    const { stdout } = await exec(py, ['-c', script, tmpFile, String(maxBytes)], { windowsHide: true, timeout: 15000, maxBuffer: 2 * 1024 * 1024 });
    const parsed = JSON.parse(stdout.trim());
    const header = `ZIP archive (${parsed.total} entries):\n${(parsed.entries || []).slice(0, 40).map((n) => `- ${n}`).join('\n')}`;
    const body = (parsed.previews || []).map((p) => `\n## ${p.name}\n${p.text.slice(0, 12000)}`).join('\n');
    return `${header}${body ? `\n${body}` : ''}`;
  } catch { /* zip inspection fallback */ return 'ZIP archive downloaded (could not list contents cleanly without Python zipfile).'; } finally {
    await fs.promises.unlink(tmpFile).catch(() => { /* temp cleanup best-effort */ });
  }
}

const IMPIT_RETRY_CODES = new Set([400, 401, 403, 412, 429]);

// Detects thin client-rendered SPA shells (e.g. Angular/React bundle chrome) that have >=250 header/footer
// characters but lack real SSR/JSON-LD page content and need Playwright.
export function isSpaShellHtml(html = '', extractedText = '', { hasSsr = false, hasLd = false } = {}) {
  if (hasSsr || hasLd) return false;
  const cleanLen = String(extractedText || '').trim().length;
  if (cleanLen >= 1000) return false;
  const src = String(html || '');
  const scriptSrcCount = (src.match(/<script\b[^>]*\bsrc\s*=/gi) || []).length;
  const hasEmptyMount = /<(?:app-root|div\b[^>]*\bid=["'](?:root|app|__next|__nuxt)["'])[^>]*>\s*<\/(?:app-root|div)>/i.test(src) || /\bng-version=/i.test(src);
  if (hasEmptyMount && scriptSrcCount >= 4) return true;
  if (scriptSrcCount >= 8 && cleanLen < 900 && !/<(?:article|p)\b[^>]*>[^<]{160,}/i.test(src)) return true;
  return false;
}

// Zero-key official Stack Exchange API fallback when stackoverflow.com returns HTTP 403/Challenge.
async function fetchStackOverflowApi(url) {
  const m = String(url || '').match(/^https?:\/\/(?:www\.)?stackoverflow\.com\/questions\/(\d+)(?:\/|$)/i);
  if (!m) return null;
  const id = m[1];
  try {
    const [qRes, aRes] = await Promise.all([
      fetch(`https://api.stackexchange.com/2.3/questions/${id}?site=stackoverflow&filter=withbody`, { signal: AbortSignal.timeout(8000) }),
      fetch(`https://api.stackexchange.com/2.3/questions/${id}/answers?order=desc&sort=votes&site=stackoverflow&filter=withbody&pagesize=3`, { signal: AbortSignal.timeout(8000) }),
    ]);
    if (!qRes.ok) return null;
    const q = (await qRes.json())?.items?.[0];
    if (!q?.title) return null;
    const answers = aRes.ok ? ((await aRes.json())?.items || []) : [];
    const parts = [
      `# ${decodeEntitiesSimple(q.title)}`,
      `Score: ${q.score ?? 0} | Answers: ${q.answer_count ?? answers.length} | Tags: ${(q.tags || []).join(', ')}`,
      '',
      htmlToMarkdown(q.body || '', url),
    ];
    for (let i = 0; i < answers.length; i++) {
      const a = answers[i];
      parts.push('', `## Answer ${i + 1}${a.is_accepted ? ' (Accepted)' : ''} — Score ${a.score ?? 0}`, htmlToMarkdown(a.body || '', url));
    }
    const text = parts.join('\n').trim();
    return text.length >= 120 ? { status: 200, url, title: decodeEntitiesSimple(q.title), text, via: 'api', spaShell: false } : null;
  } catch { return null; }
}

// Decodes an HTTP response buffer honoring Content-Type / <meta charset> (ISO-8859-1, Windows-1252, UTF-8).
export function decodeHttpBuffer(buf, contentType = '') {
  const u8 = buf instanceof Uint8Array ? buf : Buffer.from(buf || '');
  let charset = String(contentType || '').match(/\bcharset\s*=\s*["']?([a-z0-9._-]+)/i)?.[1] || '';
  if (!charset) {
    const head = Buffer.from(u8.subarray(0, 2048)).toString('latin1');
    charset = head.match(/<meta\b[^>]*charset\s*=\s*["']?\s*([a-z0-9._-]+)/i)?.[1]
      || head.match(/<meta\b[^>]*content=["'][^"']*charset=([a-z0-9._-]+)/i)?.[1]
      || 'utf-8';
  }
  const norm = charset.trim().toLowerCase().replace(/^iso[-_]?8859[-_]?1$|^latin[-_]?1$/i, 'windows-1252');
  // Every label for it (cp1252, us-ascii, x-cp1252): Node's own decoder loses the euro sign and curly quotes (savefile.js).
  try { const d = new TextDecoder(norm, { fatal: false }); return d.encoding === 'windows-1252' ? decodeW1252(u8) : d.decode(u8); } catch { return new TextDecoder('utf-8', { fatal: false }).decode(u8); }
}

// Parses HTTP Retry-After header (seconds or HTTP date) into milliseconds, capped at maxMs.
export function parseRetryAfterMs(val, maxMs = 5000) {
  const s = String(val || '').trim();
  if (!s) return 0;
  if (/^\d+(?:\.\d+)?$/.test(s)) {
    const ms = Math.round(Number(s) * 1000);
    return ms > 0 && ms <= maxMs ? ms : 0;
  }
  const at = Date.parse(s);
  if (!Number.isFinite(at)) return 0;
  const delta = at - Date.now();
  return delta > 0 && delta <= maxMs ? delta : 0;
}

function metaRefreshTarget(html, finalUrl) {
  const s = String(html || '');
  if (!s || s.length > 20000) return '';
  const tag = s.match(/<meta\b[^>]*http-equiv\s*=\s*["']?refresh["']?[^>]*>/i)?.[0] || '';
  if (!tag) return '';
  const content = tag.match(/\bcontent\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i);
  const val = decodeEntitiesSimple(content?.[1] ?? content?.[2] ?? content?.[3] ?? '');
  const m = val.match(/^\s*(\d+(?:\.\d+)?)\s*;\s*url\s*=\s*['"]?([^"'\s>]+)/i);
  if (!m || Number(m[1]) > 5) return '';
  try {
    const resolved = new URL(m[2].trim(), finalUrl);
    if (!/^https?:$/i.test(resolved.protocol) || resolved.href === finalUrl) return '';
    return resolved.href;
  } catch { /* variant endpoint unavailable or blocked */ return ''; }
}

async function fetchWithImpitFallback(url, headers, opts = {}) {
  const isLocal = /^https?:\/\/(?:127\.0\.0\.1|localhost)(?::|\/|$)/i.test(String(url || ''));
  const allowImpit = !opts.noImpit && (opts.forceImpit || !isLocal);
  const isBinary = /\.(?:xlsx|zip|pdf)(?:$|\?)/i.test(String(url || ''));
  const fetchTimeout = isBinary ? 20000 : 8000;
  const impitTimeout = isBinary ? 20000 : 10000;

  // Preserve impit's own authentic Chrome headers/fingerprint; only forward conditional validators.
  const impitHeaders = {};
  if (headers['if-none-match']) impitHeaders['if-none-match'] = headers['if-none-match'];
  if (headers['if-modified-since']) impitHeaders['if-modified-since'] = headers['if-modified-since'];
  const callImpit = async () => {
    const client = await getImpitClient();
    const init = Object.keys(impitHeaders).length
      ? { headers: impitHeaders, timeout: impitTimeout }
      : { timeout: impitTimeout };
    return client.fetch(url, init);
  };

  if (opts.preferImpit && allowImpit) {
    try {
      const pre = await callImpit();
      if (pre && (pre.status < 400 || pre.status === 304)) return { res: pre, via: 'impit' };
    } catch { /* fall back to standard fetch below */ }
  }

  let res = null;
  let fetchErr = null;
  try {
    res = await fetch(url, { headers, redirect: 'follow', signal: AbortSignal.timeout(fetchTimeout) });
  } catch (e) {
    fetchErr = e;
  }
  if (res?.status === 429 && !opts._retried429) {
    const waitMs = parseRetryAfterMs(res.headers.get('retry-after'), 5000);
    if (waitMs > 0) {
      await new Promise((r) => setTimeout(r, waitMs));
      try {
        res = await fetch(url, { headers, redirect: 'follow', signal: AbortSignal.timeout(fetchTimeout) });
      } catch (e) {
        fetchErr = e;
      }
    }
  }
  if ((!res || IMPIT_RETRY_CODES.has(res.status)) && allowImpit) {
    try {
      const alt = await callImpit();
      if (alt && (!res || alt.status < res.status || alt.status === 304)) return { res: alt, via: 'impit' };
    } catch { /* keep original fetch response or error */ }
  }
  if (res) return { res, via: 'fetch' };
  throw fetchErr || new Error(`Fetch failed for ${url}`);
}

// Brief in-memory TTL cache for plain HTTP reads so repeated fetches in the same session are instant.
const PLAIN_FETCH_TTL_MS = 45000;
const PLAIN_FETCH_CACHE_MAX = 32;
const plainFetchCache = new Map();
export function clearPlainFetchCache() { plainFetchCache.clear(); }

export async function plainFetch(url, opts = {}) {
  const isLocal = /^https?:\/\/(?:127\.0\.0\.1|localhost)(?::|\/|$)/i.test(String(url || ''));
  const useTtlCache = !opts.fresh && opts.ttlCache !== false && (opts.ttlCache === 'always' || !isLocal);
  const ttlKey = String(url || '');
  if (useTtlCache && plainFetchCache.has(ttlKey)) {
    const hit = plainFetchCache.get(ttlKey);
    if (Date.now() - hit.at < PLAIN_FETCH_TTL_MS) return { ...hit.value, fromTtlCache: true };
    plainFetchCache.delete(ttlKey);
  }
  const shouldCache = opts.conditionalCache !== false
    && /^https?:\/\//i.test(String(url || ''))
    && (opts.conditionalCache === 'always' || !isLocal);
  const headers = { ...BROWSER_HTTP_HEADERS };
  const cached = shouldCache ? await cacheGetMeta(url).catch(() => null) : null;
  if (cached?.etag) headers['if-none-match'] = cached.etag;
  if (cached?.last_modified) headers['if-modified-since'] = cached.last_modified;

  const { res, via } = await fetchWithImpitFallback(url, headers, opts);
  const etag = String(res.headers.get('etag') || '').trim();
  const lastModified = String(res.headers.get('last-modified') || '').trim();
  if (res.status === 304 && cached?.text) {
    await cacheTouch(url, { etag: etag || cached.etag, lastModified: lastModified || cached.last_modified }).catch(() => {});
    return { status: 304, fromCache: true, url: cached.url || url, title: cached.title || '', text: cached.text, via, spaShell: false };
  }

  const ctype = String(res.headers.get('content-type') || '').toLowerCase();
  const finalUrl = res.url || url;
  const finish = async (out) => {
    const withMeta = { via, spaShell: false, ...out };
    if (useTtlCache && withMeta.status === 200 && !withMeta.spaShell && withMeta.text && withMeta.text.length <= 500000 && !detectBlock(withMeta.title, withMeta.text)) {
      plainFetchCache.set(ttlKey, { at: Date.now(), value: withMeta });
      if (plainFetchCache.size > PLAIN_FETCH_CACHE_MAX) plainFetchCache.delete(plainFetchCache.keys().next().value);
    }
    if (shouldCache && withMeta.status >= 200 && withMeta.status < 300 && !withMeta.spaShell && (etag || lastModified) && withMeta.text && withMeta.text.length >= 120 && !detectBlock(withMeta.title, withMeta.text)) {
      await cachePut(url, { title: withMeta.title, text: withMeta.text, etag, lastModified }).catch(() => {});
    }
    return withMeta;
  };

  if (res.status >= 400 && !isLocal) {
    const so = await fetchStackOverflowApi(url);
    if (so) return finish(so);
    const rawDoc = /^https?:\/\/github\.com\//i.test(url) ? discoverPrimaryDocUrl(url) : null;
    if (rawDoc) {
      const gh = await plainFetch(rawDoc, { ...opts, noImpit: true }).catch(() => null);
      if (gh && gh.status < 400 && gh.text?.length >= 120) return finish({ ...gh, url });
    }
  }

  const buf = Buffer.from(await res.arrayBuffer());
  if (ctype.includes('application/pdf') || /\.pdf(?:$|\?)/i.test(finalUrl) || (buf.length >= 5 && buf.subarray(0, 5).toString('ascii') === '%PDF-')) {
    if (buf.length > 15 * 1024 * 1024) throw new Error('PDF file exceeds 15 MB inline limit.');
    try {
      const parsedPdf = await pdfText(buf, { ocr: false });
      return finish({ status: res.status, url: finalUrl, title: `PDF (${parsedPdf.pages} pages)`, text: parsedPdf.text });
    } catch {
      return finish({ status: res.status, url: finalUrl, title: 'PDF (unreadable)', text: 'PDF document could not be parsed into readable text.' });
    }
  }
  if (ctype.includes('spreadsheetml') || /\.xlsx($|\?)/i.test(finalUrl)) {
    if (buf.length > 15 * 1024 * 1024) throw new Error('XLSX file exceeds 15 MB inline limit.');
    return finish({ status: res.status, url: finalUrl, title: `Spreadsheet (${path.basename(new URL(finalUrl).pathname) || 'data.xlsx'})`, text: await readXlsxBuffer(buf) });
  }
  if (ctype.includes('application/zip') || /\.zip($|\?)/i.test(finalUrl)) {
    if (buf.length > 15 * 1024 * 1024) throw new Error('ZIP file exceeds 15 MB inline limit.');
    return finish({ status: res.status, url: finalUrl, title: `ZIP (${path.basename(new URL(finalUrl).pathname) || 'archive.zip'})`, text: await parseZipBuffer(buf) });
  }
  const raw = decodeHttpBuffer(buf, ctype);
  if (ctype.includes('json') || (/^\s*[\[{]/.test(raw) && isStructuredUrl(finalUrl))) {
    try {
      const pretty = JSON.stringify(JSON.parse(raw), null, 2);
      return finish({ status: res.status, url: finalUrl, title: `JSON (${new URL(finalUrl).pathname})`, text: pretty });
    } catch { /* fall through to HTML/XML parser */ }
  }
  if (ctype.includes('text/csv') || ctype.includes('tab-separated-values') || /\.(csv|tsv)($|\?)/i.test(finalUrl)) {
    const delim = ctype.includes('tab-separated-values') || /\.tsv($|\?)/i.test(finalUrl) ? '\t' : ',';
    const table = formatCsvPreview(raw, { delimiter: delim });
    if (table) return finish({ status: res.status, url: finalUrl, title: `Table (${path.basename(new URL(finalUrl).pathname) || 'data.csv'})`, text: table });
  }
  const feed = parseFeedXml(raw);
  if (feed) return finish({ status: res.status, url: finalUrl, title: feed.title, text: feed.text });
  if (ctype.includes('xml') || /\.xml($|\?)/i.test(finalUrl)) {
    return finish({ status: res.status, url: finalUrl, title: `XML (${path.basename(new URL(finalUrl).pathname) || 'feed.xml'})`, text: raw.trim() });
  }
  if (ctype.includes('text/markdown') || ctype.includes('text/plain') || /\.(md|txt)($|\?)/i.test(finalUrl)) {
    const trimmed = raw.trim();
    const heading = trimmed.match(/^#\s+(.+)$/m)?.[1]?.trim() || path.basename(new URL(finalUrl).pathname) || finalUrl;
    return finish({ status: res.status, url: finalUrl, title: heading, text: trimmed });
  }
  const html = raw;
  if (!opts._metaRefreshHop && res.status >= 200 && res.status < 300) {
    const nextHop = metaRefreshTarget(html, finalUrl);
    if (nextHop) return plainFetch(nextHop, { ...opts, _metaRefreshHop: true });
  }
  const title = decodeEntitiesSimple(html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] || '').replace(/\s+/g, ' ').trim();
  const ld = [...html.matchAll(/<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)].slice(0, 20).map((m) => m[1]);
  const meta = extractHtmlMetadata(html, finalUrl);
  const ssr = extractEmbeddedState(html, finalUrl);
  const htmlMd = htmlToMarkdown(html, finalUrl);
  const readerMd = readabilityExtract(html, finalUrl);
  const hasSemanticRoot = /<(?:main|article)\b[^>]*>[\s\S]{300,}/i.test(html);
  const body = readerMd && (!hasSemanticRoot ? readerMd.length >= Math.min(250, htmlMd.length * 0.45) : readerMd.length >= htmlMd.length * 0.85)
    ? readerMd
    : (htmlMd || readerMd);
  const extractedVariants = extractProductVariants(html, finalUrl);
  const onlySkus = extractedVariants.length > 0 && extractedVariants.every((v) => /^sku\s+/i.test(v.label));
  let variantBlock = (!extractedVariants.length || onlySkus) ? await fetchShopifyVariants(finalUrl, html, opts) : '';
  if (!variantBlock) variantBlock = formatVariantSummary(extractedVariants);
  let text = pageFacts(withShownPrice(parseLd(ld), meta.shown)) + variantBlock + body;
  if (meta.published || meta.modified) {
    const dateLine = `Dates: ${[meta.published ? `published ${meta.published}` : '', meta.modified ? `updated ${meta.modified}` : ''].filter(Boolean).join(' · ')}`;
    if (!text.slice(0, 350).includes(meta.published || meta.modified)) text = `${dateLine}\n\n${text}`;
  }
  if (ssr.lists.length) text = appendCapturedJson(text, ssr.lists, { minDomChars: 4000 });
  const metaLines = [];
  if (meta.feeds.length) metaLines.push(`- Feeds: ${meta.feeds.join(' | ')}`);
  if (meta.nextUrl) metaLines.push(`- Next page: ${meta.nextUrl}`);
  if (metaLines.length) text = `${text.trimEnd()}\n\nPage discovery links:\n${metaLines.join('\n')}`;
  const spaShell = isSpaShellHtml(html, text, { hasSsr: ssr.lists.length > 0, hasLd: ld.length > 0 });
  return finish({ status: res.status, url: finalUrl, title, text, spaShell });
}

// Queries the Wayback CDX API for the newest HTTP 200 HTML snapshot timestamps, newest first.
async function latestWaybackTimestamps(url, cdxBase = 'https://web.archive.org') {
  try {
    const q = `${cdxBase.replace(/\/$/, '')}/cdx/search/cdx?url=${encodeURIComponent(url)}&output=json&filter=statuscode:200&filter=mimetype:text/html&collapse=digest&limit=-3`;
    const r = await fetch(q, { headers: { 'user-agent': UA_FALLBACK }, signal: AbortSignal.timeout(8000) });
    if (!r.ok) return [];
    const rows = await r.json();
    if (!Array.isArray(rows) || rows.length < 2) return [];
    const tsIdx = rows[0].indexOf('timestamp');
    if (tsIdx < 0) return [];
    return rows.slice(1).map((row) => String(row[tsIdx] || '')).filter((ts) => /^\d{8,14}$/.test(ts)).reverse();
  } catch { return []; }
}

// The Wayback Machine's most recent copy of a page, as text: { url, title, text, date } or null.
// Banks, insurers and rental sites block automated readers, but their public help and info pages are
// usually archived (in testing: USAA's joint-account and transfer FAQs, State Farm's bundling page,
// Turo's city listings). "id_" asks for the page as captured, without the archive's toolbar.
const archiveCache = new Map();
export async function readArchived(url, opts = {}) {
  if (!opts.noArchiveCache && archiveCache.has(url)) return archiveCache.get(url);
  const archiveBase = (opts.archiveBase || 'https://web.archive.org').replace(/\/$/, '');
  const cdxStamps = await latestWaybackTimestamps(url, opts.cdxBase || archiveBase);
  const candidates = [...new Set([...cdxStamps, String(new Date().getFullYear())])];
  let result = null;
  for (const stamp of candidates) {
    const page = await plainFetch(`${archiveBase}/web/${stamp}id_/${url}`, { conditionalCache: false }).catch(() => null);
    const ts = page?.url?.match(/\/web\/(\d{4})(\d\d)(\d\d)\d*id_\//) || stamp.match(/^(\d{4})(\d\d)(\d\d)/);
    if (page && page.status < 400 && ts && !detectBlock(page.title, page.text)) {
      result = { url: page.url.replace(/id_\//, '/'), title: page.title, text: page.text, date: `${ts[1]}-${ts[2]}-${ts[3]}` };
      break;
    }
  }
  if (!opts.noArchiveCache) {
    archiveCache.set(url, result);
    if (archiveCache.size > 30) archiveCache.delete(archiveCache.keys().next().value);
  }
  return result;
}

// Closes common cookie/consent banners and newsletter/promo modals so they don't block clicks, declining
// optional cookies when offered; never touches CAPTCHA, human-verification, or sign-in modals.
export async function dismissConsent(page) {
  await page.evaluate(() => {
    const reject = document.querySelector('#onetrust-reject-all-handler, #didomi-notice-disagree-button, [data-testid="uc-deny-all-button"], .fc-cta-do-not-consent');
    if (reject) { reject.click(); return; }
    const known = document.querySelector('#onetrust-accept-btn-handler, #didomi-notice-agree-button, [data-testid="uc-accept-all-button"], .fc-cta-consent, #truste-consent-button');
    const containers = [...document.querySelectorAll('[id*=cookie i], [class*=cookie i], [id*=consent i], [class*=consent i], [aria-label*=cookie i], [role=dialog], [aria-modal="true"]')];
    const label = (b) => (b.innerText || b.getAttribute('aria-label') || b.getAttribute('title') || '').trim();
    const isSensitive = (c) => Boolean(c.querySelector('input[type=password]')) || /captcha|verify (that )?you are (a )?human|are you a robot|security check|sign in to|log in to/i.test((c.innerText || '').slice(0, 400));
    for (const c of containers) {
      if (isSensitive(c)) continue;
      const no = [...c.querySelectorAll('button, a, [role=button]')].find((b) => /^(reject( all)?( cookies)?|decline( all)?( cookies)?|deny( all)?|(use |accept |allow )?(only )?(necessary|essential|required)( cookies)?( only)?|refuse( all)?|no,? thanks|maybe later|not now|skip|continue without signing in)$/i.test(label(b)));
      if (no) { no.click(); return; }
    }
    if (known) { known.click(); return; }
    for (const c of containers) {
      if (isSensitive(c)) continue;
      const btn = [...c.querySelectorAll('button, a, [role=button]')].find((b) => /^(accept( all)?( cookies)?|allow all( cookies)?|i agree|agree|got it|ok|okay|continue)$/i.test(label(b)));
      if (btn) { btn.click(); return; }
    }
    // Newsletter / promo / app-install overlays with an explicit Close / X button (never sign-in or CAPTCHA).
    const modals = [...document.querySelectorAll('[role=dialog], [aria-modal="true"], [class*=newsletter i], [id*=newsletter i], [class*=popup i], [class*=promo i]')];
    for (const m of modals) {
      const r = m.getBoundingClientRect();
      if (r.width < 40 || r.height < 40 || isSensitive(m)) continue;
      const closeBtn = [...m.querySelectorAll('button, [role=button], a')].find((b) => /^(close( dialog| modal| popup)?|dismiss|[×✕✖])$/i.test(label(b)));
      if (closeBtn) { closeBtn.click(); return; }
    }
  }).catch(() => { /* best-effort banner dismiss */ });
}

// Detects JS-only shell pages or SPA loading skeletons that need a short hydration wait or real browser.
export const HYDRATING_RE = /^(loading(\.{3}|…)?|please wait(\.{3}|…)?|fetching(\.{3}|…)?|one moment(\.{3}|…)?|initializing(\.{3}|…)?)$/i;
export const JS_REQUIRED_RE = /\b(you need to enable javascript|please enable javascript|javascript is required|enable javascript to (run|view)|this (site|app|page) requires javascript)\b/i;

export function isHydratingText(text = '') {
  const clean = String(text || '').replace(/\s+/g, ' ').trim();
  if (!clean) return true;
  if (clean.length < 180 && (HYDRATING_RE.test(clean) || /\bloading\b|\bplease wait\b|\bskeleton\b/i.test(clean))) return true;
  return false;
}

// A price that hasn't loaded: "--" or "Loading" right before "per month" (Dashlane and NordPass, 2026-12-24: Dashlane's hidden
// "$1.00" stand-in was then reported as its price).
const PENDING_PRICE = /(?:^|\n)[ \t]*(?:[$€£][ \t]*)?(?:-{2,3}|[–—]|-\.-{2}|Loading(?:\.{3}|…)?)[ \t]*\n\s*(?:\/|per)[ \t]?(?:month|mo|year|yr|user|seat|member)\b/i;
export const pricePending = (text) => PENDING_PRICE.test(String(text || ''));
// The page as it is read when that never changed: said in front, and without the stand-in.
export function withoutPendingPrice(text) {
  if (!pricePending(text)) return text;
  return `(Some prices on this page had not loaded; they show as "--" or "Loading". Don't state a price for those from this page: use another page or source, or say it couldn't be read.)\n\n${String(text).replace(/ · [^\n·]*, price shown on the page/g, '')}`;
}

export function needsJsBrowser(text = '') {
  const clean = String(text || '').replace(/\s+/g, ' ').trim();
  return clean.length < 400 && JS_REQUIRED_RE.test(clean);
}

// Brief SPA hydration wait (up to 2.5s) when a page shows loading/skeleton markers or aria-busy.
export async function waitForHydration(page, timeoutMs = 2500) {
  await page.waitForFunction(() => {
    const busy = document.querySelector('[aria-busy="true"], .skeleton, [class*="skeleton" i], [class*="spinner" i]');
    const text = (document.body?.innerText || '').replace(/\s+/g, ' ').trim();
    return text.length >= 240 && !busy && !/^(loading|please wait|fetching|one moment)/i.test(text);
  }, null, { timeout: timeoutMs }).catch(() => { /* continue with whatever rendered */ });
}

// ---- idle shutdown ----------------------------------------------------------------
// Up to three browsers (see KINDS) with a context per agent hold a few hundred MB of RAM each, and
// nothing used to close them. An agent's browser that sits unused for IDLE_MS while the agent isn't
// working is closed (its cookies are saved first); a browser with no contexts left is shut down.
// The next browser call starts it again (~2 s).
const IDLE_MS = 10 * 60 * 1000;
const FORM_KEEP_MS = 24 * 3600 * 1000;
const live = new Set(); // AgentBrowser instances
// Closes browsers unused for `idleMs` (the memory watchdog calls this with a short limit when RAM is low).
export async function closeIdleBrowsers(idleMs = IDLE_MS) {
  let closed = 0;
  for (const b of live) {
    if (!b.context && !Object.keys(b.side || {}).length) continue;
    if (Date.now() - b.lastUsed < idleMs || b.busy?.()) continue;
    // A form the agent filled in for the user stays open for them to check and submit (a filled job
    // application was closed 10 minutes after the agent finished, and "Take control" showed a blank
    // page, 2026-10-19). Only the low-memory watchdog (a shorter limit) still closes it.
    if (b.formFilledAt && Date.now() - b.formFilledAt < FORM_KEEP_MS && idleMs >= IDLE_MS) continue;
    await b.close().catch(() => {});
    closed++;
  }
  return closed;
}
setInterval(async () => {
  // Session sign-ins are saved every minute too, so a crash or power cut doesn't lose them.
  const running = await shared?.catch(() => null);
  if (running) await saveSessionCookies(running);
  await closeIdleBrowsers();
  // The Agent profile browser closes once no agent has a tab in it (its sign-ins stay saved).
  if (shared && ![...live].some((b) => b.onShared && b.ownPages.size)) {
    const ctx = await shared.catch(() => null);
    if (ctx && ![...live].some((b) => b.onShared && b.ownPages.size)) {
      shared = null;
      await saveSessionCookies(ctx);
      await ctx.close().catch(() => {});
      // Closed means the process is gone too (see endProfileProcesses), unless a new one already started.
      if (ctx.profileDir && !shared) setTimeout(() => { if (!shared) endProfileProcesses(ctx.profileDir); }, 5000);
    }
  }
  tidyBrowsers();
}, 60 * 1000).unref();
// Shuts the browsers nothing is open in. One asked for a moment ago is still on its way to its first page: closed right after its
// start, the task that asked for it failed with "Target page, context or browser has been closed" (2026-12-25).
export function tidyBrowsers(now = Date.now()) {
  for (const [kind, p] of Object.entries(browsers)) {
    if (now - (askedAt[kind] || 0) < 60 * 1000) continue;
    p.then(({ browser }) => {
      if (browser.contexts().length || Date.now() - askedAt[kind] < 1000) return;
      delete browsers[kind];
      browser.close().catch(() => {}); // gone already
    }).catch(() => {}); // it never started
  }
}

export class AgentBrowser {
  // busy(): true while the agent is working, so its page isn't closed mid-task.
  // downloadDir(): where files the site sends (a bank's transactions export) are saved.
  // onDownload(file, pageUrl): optional handling of a saved file; returns a note for the agent.
  // isolated: always its own browser, never the shared Agent profile (the price watcher).
  constructor({ onScreenshot, onPicker, id, busy, downloadDir, onDownload, isolated = false }) {
    this.isolated = isolated;
    this.onPicker = onPicker;
    this.ownPages = new Set(); // its tabs in the shared Agent profile
    this.onScreenshot = onScreenshot;
    this.busy = busy;
    this.downloadDir = downloadDir;
    this.onDownload = onDownload;
    this.downloading = new Set(); // saves in progress
    this.newDownloads = []; // saved, not yet reported to the agent
    this.context = null;
    this.page = null;
    this.internalTabs = 0;
    this.lastUsed = Date.now();
    this.mode = process.env.AGENT_STUDIO_HEADED === '1' ? 'headed' : 'headless';
    this.stateFile = id ? path.join(STATE_DIR, `${String(id).replace(/[^\w-]/g, '')}.json`) : null;
    live.add(this);
  }

  // Cookies and site storage, kept per agent: a sign-in or a passed check isn't lost on restart.
  get onShared() { return !!this.context && this.context === this.sharedCtx; }
  get wantsShared() { return !this.isolated && agentBrowserSetting() === 'shared'; }

  saveState() {
    if (this.onShared) return; // the Agent profile keeps its own cookies
    if (!this.stateFile || !this.context) return;
    clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => {
      fs.mkdirSync(STATE_DIR, { recursive: true });
      this.context?.storageState({ path: this.stateFile }).catch(() => {});
    }, 2000);
  }

  // Moves the agent's visible browser to another kind (see KINDS), keeping its cookies. Returns false
  // when that kind can't start on this computer.
  async switchTo(kind) {
    if (this.wantsShared) return kind === this.mode; // one browser: the Agent profile
    if (kind === this.mode) return true;
    try { await getBrowser(kind); } catch { return false; }
    this.checkAction();
    if (this.context) {
      if (this.stateFile) await this.context.storageState({ path: this.stateFile }).catch(() => {});
      this.checkAction();
      await this.context.close().catch(() => {});
    }
    this.checkAction();
    await this.side?.[kind]?.close().catch(() => {});
    if (this.side) delete this.side[kind];
    this.context = null;
    this.page = null;
    this.mode = kind;
    return true;
  }

  // A context in another kind of browser for background reads (the visible page stays where it is).
  async sideContext(kind) {
    this.side ||= {};
    if (!this.side[kind]) {
      const { browser, userAgent } = await getBrowser(kind);
      const state = this.stateFile && fs.existsSync(this.stateFile) ? this.stateFile : undefined;
      const make = (s) => browser.newContext({ viewport: VIEWPORT, acceptDownloads: false, userAgent, storageState: s, locale: 'en-US' }).then((c) => withStealth(c, userAgent));
      this.side[kind] = await make(state).catch(() => make(undefined));
    }
    return this.side[kind];
  }

  // "Take control" in the Browser panel: the user uses the agent's page like a normal browser (to
  // sign in, pass a human check, or anything else). x and y are fractions of the page view. Inputs run
  // one at a time, in order, so fast typing never arrives scrambled.
  userInput(input) {
    const run = (this.inputChain || Promise.resolve()).then(() => this.applyInput(input));
    this.inputChain = run.catch(() => {});
    return run;
  }

  // While the user is in control the page streams to the Browser panel as it changes (Chrome's
  // screencast, at most ~6 frames a second and only when something changes), so typing, cursors,
  // menus and redirects show live instead of one screenshot per action.
  async startLive() {
    const page = await this.getPage();
    if (this.live?.page === page) return;
    await this.stopLive();
    const cdp = await page.context().newCDPSession(page).catch(() => null);
    if (!cdp) return;
    const live = { cdp, page, last: 0, timer: null };
    this.live = live;
    cdp.on('Page.screencastFrame', ({ data, sessionId }) => {
      cdp.send('Page.screencastFrameAck', { sessionId }).catch(() => {});
      const now = Date.now();
      if (this.live !== live || now - live.last < 160) return;
      live.last = now;
      this.onScreenshot?.({ image: `data:image/jpeg;base64,${data}`, url: page.url(), title: '', live: true });
    });
    await cdp.send('Page.startScreencast', { format: 'jpeg', quality: 60, maxWidth: VIEWPORT.width, maxHeight: VIEWPORT.height }).catch(() => {});
    // Stop streaming once control lapses (3 minutes without input) or the page goes away.
    live.timer = setInterval(() => {
      if (this.userUntil < Date.now() || page.isClosed()) this.stopLive();
      else if (this.page && this.page !== page) this.startLive(); // a link opened a new tab
    }, 2000);
  }

  async stopLive() {
    const live = this.live;
    if (!live) return;
    this.live = null;
    clearInterval(live.timer);
    await live.cdp.send('Page.stopScreencast').catch(() => {});
    await live.cdp.detach().catch(() => {});
  }

  async applyInput({ action, x, y, text, key, dx, dy, url, path: dragPath, index }) {
    this.lastUsed = Date.now();
    // While the user is in control (until "Done", or 3 minutes after their last input) the agent's
    // browser tools wait: it can't read or change the page while the user signs in.
    if (action === 'release') {
      this.userUntil = 0;
      await this.stopLive();
      this.saveState();
      await this.screenshot();
      return;
    }
    this.userUntil = Date.now() + 3 * 60 * 1000;
    if (action === 'take') {
      // A browser closed while idle (or a page that went away) used to give the user a blank white
      // page to "control", with nothing to click. Reopen the last page the agent had instead.
      const open = this.page && !this.page.isClosed() && this.page.url() !== 'about:blank';
      if (!open && this.lastUrl) {
        const p = await this.getPage();
        await p.goto(this.lastUrl, { waitUntil: 'domcontentloaded', timeout: 30000 }).catch(() => {});
        this.reopened = true;
      }
      await this.startLive();
      return;
    }
    // "Open address" in the control bar: go anywhere yourself, also when no page is open yet.
    if (action === 'goto') {
      let u = String(url || '').trim();
      if (!/^https?:\/\//i.test(u)) u = `https://${u}`;
      try { u = new URL(u).href; } catch { throw new Error('That isn\'t a web address.'); }
      const p = await this.getPage();
      if (!this.live) this.startLive().catch(() => {});
      await p.goto(u, { waitUntil: 'domcontentloaded', timeout: 30000 }).catch(() => {});
      this.saveState();
      if (!this.live) { await p.waitForTimeout(1200); await this.screenshot(); }
      return;
    }
    const page = this.page && !this.page.isClosed() ? this.page : null;
    if (!page) throw new Error('No page is open in this agent\'s browser. Type an address in "Open address" first.');
    if (!this.live || this.live.page !== page) await this.startLive();
    const px = Math.round(Math.min(1, Math.max(0, Number(x) || 0)) * VIEWPORT.width);
    const py = Math.round(Math.min(1, Math.max(0, Number(y) || 0)) * VIEWPORT.height);
    const clamp = (n) => Math.max(-3000, Math.min(3000, Number(n) || 0));
    // A dropdown's list is a separate window Chrome doesn't stream, so a click on one opened a list the
    // user couldn't see (EnableComp's location dropdown, 2026-10-19). Its choices go to the panel
    // instead, and the user's pick is selected on the page.
    if (action === 'click' && this.onPicker) {
      const choices = await page.evaluate(([cx, cy]) => {
        const sel = document.elementFromPoint(cx, cy)?.closest('select');
        if (!sel || sel.disabled) return null;
        document.querySelectorAll('[data-as-pick]').forEach((e) => e.removeAttribute('data-as-pick'));
        sel.setAttribute('data-as-pick', '1');
        sel.focus();
        return { options: [...sel.options].map((o) => ({ text: o.text.trim() || '(blank)', disabled: o.disabled })), selected: sel.selectedIndex };
      }, [px, py]).catch(() => null);
      if (choices) { this.onPicker({ ...choices, x, y }); return; }
    }
    if (action === 'pick') {
      const sel = page.locator('[data-as-pick="1"]').first();
      if (await sel.count()) await sel.selectOption({ index: Math.max(0, Math.floor(Number(index) || 0)) }).catch(() => {});
    } else if (action === 'click') await page.mouse.click(px, py);
    else if (action === 'dblclick') await page.mouse.dblclick(px, py);
    else if (action === 'drag') {
      // The user's own drag (a slider, a puzzle piece): press, follow their path, release.
      const pts = (Array.isArray(dragPath) ? dragPath : []).slice(0, 100).map((p) => [Math.round(Math.min(1, Math.max(0, Number(p?.[0]) || 0)) * VIEWPORT.width), Math.round(Math.min(1, Math.max(0, Number(p?.[1]) || 0)) * VIEWPORT.height)]);
      if (pts.length >= 2) {
        await page.mouse.move(pts[0][0], pts[0][1]);
        await page.mouse.down();
        for (const [mx, my] of pts.slice(1)) await page.mouse.move(mx, my, { steps: 3 });
        await page.waitForTimeout(80);
        await page.mouse.up();
      }
    }
    else if (action === 'hold') { await page.mouse.move(px, py); await page.mouse.down(); await page.waitForTimeout(12000); await page.mouse.up(); }
    else if (action === 'type') await page.keyboard.type(String(text || '').slice(0, 500), { delay: 8 });
    // Editing and navigation keys, alone or with Ctrl/Shift/Alt (Ctrl+A, Shift+Tab); letters only with a
    // modifier (plain letters arrive as typed text).
    else if (action === 'key' && /^((Control|Shift|Alt|Meta)\+)*(Enter|Tab|Backspace|Delete|Escape|ArrowUp|ArrowDown|ArrowLeft|ArrowRight|Home|End|PageUp|PageDown|Space)$|^((Control|Meta)\+)(Shift\+)?[a-zA-Z]$/.test(key)) await page.keyboard.press(key.replace(/Space$/, ' '));
    else if (action === 'scroll' || action === 'wheel') {
      if (x !== undefined) await page.mouse.move(px, py);
      await page.mouse.wheel(clamp(dx), clamp(dy));
    } else if (action === 'back') await page.goBack({ timeout: 15000 }).catch(() => {});
    else if (action === 'forward') await page.goForward({ timeout: 15000 }).catch(() => {});
    else if (action === 'reload') await page.reload({ timeout: 30000 }).catch(() => {});
    this.saveState();
    if (this.live) return; // the page is streaming
    await page.waitForTimeout(700);
    await this.screenshot();
    this.saveState();
    // Pages often change a moment later (a check passing, a redirect after sign-in).
    setTimeout(() => this.screenshot(), 2500);
  }

  withCallSignal(signal, fn) { return browserCalls.run({ browser: this, signal }, fn); }
  get callSignal() { const call = browserCalls.getStore(); return call?.browser === this ? call.signal : undefined; }
  checkAction() {
    if (this.callSignal?.aborted) throw new Error('This browser step was stopped (time limit or stop) before it acted.');
    this.checkUser();
  }

  // Agent-facing browser actions call this first (see userInput).
  checkUser() {
    if (this.userUntil > Date.now()) throw new Error('The user is using this browser right now ("Take control"). Don\'t touch it: wait for their reply, then call browser_read.');
  }

  // Agent browser actions wait while the user is in control (up to 2.5 minutes, inside the 3-minute
  // tool limit), then go ahead on the page as the user left it. They used to fail at once, and agents
  // spent steps retrying or gave up mid sign-in.
  async waitForUser() {
    const signal = this.callSignal;
    const until = Date.now() + 150000;
    while (this.userUntil > Date.now() && Date.now() < until && !signal?.aborted) await new Promise((r) => setTimeout(r, 1000));
    // A step stopped at its time limit never acts later: a click waiting for the user's control used to run
    // once control came back, after the agent had moved on (Codex's review #3, 2026-11-08).
    if (signal?.aborted) throw new Error('This browser step was stopped (time limit or stop) before it acted.');
    this.checkUser(); // still in control after the wait: say so
  }

  // Opens a background tab that doesn't replace the agent's visible page (in `kind` of browser).
  async withTab(fn, kind = this.mode) {
    this.lastUsed = Date.now();
    let ctx;
    if (this.wantsShared) {
      await this.getPage();
      ctx = this.context; // background tabs open in the Agent profile too
    } else if (kind === this.mode) {
      await this.getPage();
      ctx = this.context;
    } else {
      ctx = await this.sideContext(kind);
    }
    this.internalTabs++;
    let tab;
    try {
      tab = await ctx.newPage();
    } finally {
      this.internalTabs--;
    }
    try {
      return await fn(tab);
    } finally {
      // Background reads (fetch_url, searches, deal lookups) show in the Browser panel too (2026-11-20: their windows
      // flashed on the taskbar while the panel said "No page open"). A snapshot of the page just read, before closing.
      const url = tab.url?.() || '';
      if (this.onScreenshot && /^https?:/.test(url)) {
        const data = await tab.screenshot({ type: 'jpeg', quality: 50, timeout: 4000 }).catch(() => null); // the page may be gone: no snapshot then
        if (data) this.onScreenshot({ image: `data:image/jpeg;base64,${data.toString('base64')}`, url, title: await tab.title().catch(() => ''), live: false }); // title is optional
      }
      await tab.close().catch(() => {});
    }
  }

  // Its tab in the shared Agent profile: downloads saved, links opening a new tab followed.
  watchPage(p) {
    this.ownPages.add(p);
    p.on('close', () => this.ownPages.delete(p));
    p.on('download', (d) => this.saveDownload(d));
    p.on('popup', (np) => {
      this.watchPage(np);
      if (this.internalTabs) return;
      this.page = np;
      np.waitForLoadState('domcontentloaded').then(() => this.screenshot()).catch(() => {});
    });
  }

  async getPage() {
    this.lastUsed = Date.now();
    if (this.page && !this.page.isClosed()) return this.page;
    if (this.wantsShared) {
      const mine = [...this.ownPages].filter((p) => !p.isClosed());
      const { ctx, page } = mine.length ? { ctx: await sharedContext(), page: mine.at(-1) } : await newPageOn(sharedContext);
      this.context = ctx;
      this.sharedCtx = ctx;
      this.mode = 'profile';
      this.page = page;
      if (!mine.length) this.watchPage(this.page);
      return this.page;
    }
    // Switched back to "separate per agent": leave the Agent profile.
    if (this.onShared) { this.context = null; this.sharedCtx = null; this.page = null; this.mode = 'headless'; }
    let { browser, userAgent } = await getBrowser(this.mode);
    if (!this.context) {
      const storageState = this.stateFile && fs.existsSync(this.stateFile) ? this.stateFile : undefined;
      const make = (state) => browser.newContext({ viewport: VIEWPORT, acceptDownloads: !!this.downloadDir, userAgent, storageState: state, locale: 'en-US' }).then((c) => withStealth(c, userAgent));
      this.context = await make(storageState).catch(() => make(undefined)).catch(async (e) => { // unreadable saved state: start fresh
        if (browser.isConnected()) throw e;
        delete browsers[this.mode]; // it died between its start and now: a new one, once
        ({ browser, userAgent } = await getBrowser(this.mode));
        return make(storageState);
      });
      // Follow links that open new tabs.
      this.context.on('page', (p) => {
        p.on('download', (d) => this.saveDownload(d));
        if (this.internalTabs) return;
        this.page = p;
        p.waitForLoadState('domcontentloaded').then(() => this.screenshot()).catch(() => {});
      });
    }
    const pages = this.context.pages();
    this.page = pages.length ? pages[pages.length - 1] : await this.context.newPage();
    return this.page;
  }

  // A file the page sent (a click on "Export" or "Download"), saved as downloads/<name> in the
  // agent's workspace. The next page listing reports it.
  saveDownload(d) {
    const job = (async () => {
      const dir = this.downloadDir?.();
      if (!dir) { await d.cancel().catch(() => {}); return; }
      fs.mkdirSync(dir, { recursive: true });
      const name = (d.suggestedFilename() || 'download').replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').slice(0, 120);
      let file = path.join(dir, name);
      for (let i = 2; fs.existsSync(file); i++) file = path.join(dir, name.replace(/(\.\w+)?$/, ` (${i})$1`));
      await d.saveAs(file);
      const size = fs.statSync(file).size;
      const maxBytes = this.maxDownloadBytes || 50 * 1024 * 1024;
      if (size > maxBytes) {
        fs.rmSync(file, { force: true });
        this.newDownloads.push(`REFUSED ${name} (${Math.max(1, Math.round(size / 1024))} KB exceeds limit of ${Math.max(1, Math.round(maxBytes / 1024))} KB)`);
        return;
      }
      let extra = '';
      try { extra = (await this.onDownload?.(file, d.page()?.url() || '')) || ''; } catch { /* optional */ }
      this.newDownloads.push(`${file} (${Math.max(1, Math.round(size / 1024))} KB)${extra ? `. ${extra}` : ''}`);
    })().catch(() => {}).finally(() => this.downloading.delete(job));
    this.downloading.add(job);
  }

  // Waits for downloads a click started (up to 30 s) and returns a line about them, once.
  async downloadsNote() {
    if (this.downloading.size) await Promise.race([Promise.all([...this.downloading]), new Promise((r) => setTimeout(r, 30000))]);
    if (!this.newDownloads.length) return '';
    const note = `Downloaded: ${this.newDownloads.join('; ')}. Read it with read_document, or import a statement with transactions.\n`;
    this.newDownloads = [];
    return note;
  }

  async settle(page) {
    await page.waitForLoadState('domcontentloaded', { timeout: 10000 }).catch(() => {});
    await page.waitForLoadState('networkidle', { timeout: 2500 }).catch(() => {});
  }

  async screenshot() {
    if (!this.page || this.page.isClosed() || this.page.url() === 'about:blank') return;
    this.lastUrl = this.page.url(); // reopened by "Take control" if the browser closes (see applyInput)
    try {
      const buf = await this.page.screenshot({ type: 'jpeg', quality: 60 });
      this.onScreenshot?.({
        image: `data:image/jpeg;base64,${buf.toString('base64')}`,
        url: this.page.url(),
        title: await this.page.title().catch(() => ''),
      });
    } catch { /* page navigating or closed */ }
  }

  // Base64 JPEG of the current viewport for vision models (null when no page is open).
  async capture() {
    await this.waitForUser();
    if (!this.page || this.page.isClosed() || this.page.url() === 'about:blank') return null;
    // No screenshots of sign-in pages for the model: they can show the username (and a password a
    // site displays in plain text).
    // The username step of a two-step sign-in (USAA, Google) counts too: it shows what the user typed.
    const signIn = await this.page.evaluate(() => !!document.querySelector('input[type=password]')
      || [...document.querySelectorAll('input')].some((el) => el.offsetParent && (/username|email|one-time-code/i.test(el.autocomplete || '')
        || /user.?(name|id)|login|logon|online.?id|member.?id|otp|passcode/i.test(`${el.name} ${el.id}`)))).catch(() => true);
    if (signIn) {
      throw new Error('This is a sign-in page, so no screenshot is taken (it could show the user\'s credentials). Use browser_read instead.');
    }
    await this.screenshot();
    return (await this.page.screenshot({ type: 'jpeg', quality: 70 })).toString('base64');
  }

  // Bounded smart wait for a CSS selector or visible text phrase (never throws on timeout).
  async waitForCondition(waitFor, waitMs = 5000) {
    const target = String(waitFor || '').trim();
    if (!target) return { matched: true, waitedMs: 0 };
    const page = await this.getPage();
    const budget = Math.min(10000, Math.max(500, Math.round(Number(waitMs) || 5000)));
    const t0 = Date.now();
    if (isCssSelector(target)) {
      const matched = await page.locator(target).first().waitFor({ state: 'visible', timeout: budget }).then(() => true, () => false);
      return { matched, waitedMs: Date.now() - t0 };
    }
    const alsoCheckTag = isSingleBareTag(target);
    const needle = target.toLowerCase();
    while (Date.now() - t0 < budget) {
      if (this.callSignal?.aborted) break;
      const found = await page.evaluate(({ want, tag }) => {
        const hasText = (doc) => String(doc?.body?.innerText || '').toLowerCase().includes(want);
        if (hasText(document)) return true;
        if (tag) {
          for (const el of document.querySelectorAll(tag)) {
            const r = el.getBoundingClientRect();
            const cs = getComputedStyle(el);
            if (r.width > 0 && r.height > 0 && cs.visibility !== 'hidden' && cs.display !== 'none') return true;
          }
        }
        for (const el of document.querySelectorAll('*')) {
          if (el.shadowRoot && String(el.shadowRoot.textContent || '').toLowerCase().includes(want)) return true;
        }
        for (const ifr of document.querySelectorAll('iframe')) {
          try { if (ifr.contentDocument && hasText(ifr.contentDocument)) return true; } catch { /* cross-origin iframe */ }
        }
        return false;
      }, { want: needle, tag: alsoCheckTag ? target : '' }).catch(() => { /* page navigating during poll */ return false; });
      if (found) return { matched: true, waitedMs: Date.now() - t0 };
      await new Promise((r) => setTimeout(r, 250));
    }
    return { matched: false, waitedMs: Date.now() - t0 };
  }

  async snapshot({ maxElements = 48, maxText = 1500, find = '', full = false, internal = false, waitFor = '', waitMs = 5000 } = {}) {
    await this.waitForUser();
    const page = await this.getPage();
    this.trackData(page);
    let waitNote = '';
    if (String(waitFor || '').trim()) {
      const w = await this.waitForCondition(waitFor, waitMs);
      if (!w.matched) waitNote = `Wait timed out after ${w.waitedMs}ms: "${String(waitFor).trim()}" did not appear.\n`;
    }
    await this.screenshot();
    const args = { maxElements, maxText, find: String(find || '').slice(0, 100) };
    // A page still navigating (weather.gov's forecast box goes to the forecast a moment after Enter) is
    // read again once it has loaded: the step failed with "Execution context was destroyed" though it
    // worked, three times in one round (2026-11-01).
    const s = await page.evaluate(snapshotScript, args).catch(async (err) => {
      if (!NAVIGATING.test(err.message)) throw err;
      await page.waitForLoadState('domcontentloaded', { timeout: 15000 }).catch(() => {});
      await page.waitForTimeout(500);
      return page.evaluate(snapshotScript, args);
    });
    this.onSignInPage = s.signIn;
    // What each number stood for, to find the element again if the page re-renders (resolveRef).
    this.listing = parseListing(s.elements);
    this.aliases = new Map();
    const records = (this.pageData || []).reduce((n, l) => n + l.rows.length, 0);
    const note = waitNote + (await this.downloadsNote()) + (s.signIn ? 'Sign-in page: never type a username, password or code yourself. If the task needs the user\'s account, call request_sign_in so they sign in here with "Take control".\n' : '')
      + (records && !s.signIn ? `This page also loaded ${records} records in the background (products, results, listings...): browser_data shows them as clean fields (names, prices, links).\n` : '')
      + choiceStepNote(s.text);
    const regionsLine = s.regions ? `Regions: ${s.regions}\n` : '';
    const head = `URL: ${s.url}\nTitle: ${s.title}\n${regionsLine}Position: ${s.position}\nScroll: y=${s.scrollY} height=${s.scrollHeight} viewport=${s.viewport}\n${note}${resultsText(s.results)}`;
    // The baseline is the last listing the model was shown: an internal refresh (resolveRef) neither compacts
    // nor moves it, or controls that refresh saw would never be shown (Codex's review, 2026-11-08).
    const compact = full || find || internal ? null : compactListing(this.lastListing, s);
    if (!internal) this.lastListing = { url: s.url, elements: s.elements || '', text: s.text };
    if (compact) return `${head}${compact}`;
    return `${head}\nInteractive elements (use the [number] as ref):\n${s.elements || '(none)'}\n\nMain text (beginning; use fetch_url to read the whole page):\n${s.text}`;
  }

  // Interstitial checks ("Just a moment...", "Checking your browser") usually clear by themselves in
  // a real browser after a few seconds; wait for that before calling the page blocked.
  async waitOutCheck(page) {
    for (let i = 0; i < 8; i++) {
      const title = await page.title().catch(() => '');
      const text = await page.evaluate(() => (document.body?.innerText || '').slice(0, 1500)).catch(() => '');
      if (!/just a moment|checking your browser|checking if the site connection is secure|verifying you are human|one moment, please|please wait while/i.test(`${title}\n${text}`)) return;
      await page.waitForTimeout(1500);
    }
  }

  // Multi-tab helpers belonging strictly to this agent.
  agentPages() {
    if (this.wantsShared) {
      const list = [...(this.ownPages || [])].filter((p) => p && !p.isClosed());
      if (this.page && !this.page.isClosed() && !list.includes(this.page)) list.push(this.page);
      return list;
    }
    return (this.context?.pages?.() || (this.page && !this.page.isClosed() ? [this.page] : [])).filter((p) => p && !p.isClosed());
  }

  async listTabs() {
    const pages = this.agentPages();
    if (!pages.length) return 'No tabs are open. Use browser_open to open a URL.';
    const lines = [];
    for (let i = 0; i < pages.length; i++) {
      const p = pages[i];
      const title = await p.title().catch(() => { /* tab may be navigating */ return ''; });
      const active = p === this.page ? ' [active]' : '';
      lines.push(`${i + 1}.${active} ${title || '(untitled)'} — ${p.url() || 'about:blank'}`);
    }
    return `Open tabs (${pages.length}):\n${lines.join('\n')}`;
  }

  async switchTab(index) {
    await this.waitForUser();
    const pages = this.agentPages();
    const i = Math.floor(Number(index)) - 1;
    if (!Number.isInteger(i) || i < 0 || i >= pages.length) {
      throw new Error(`Invalid tab index ${index}. There are ${pages.length} open tab(s); use browser_read with tabs="list" to see them.`);
    }
    this.page = pages[i];
    await this.page.bringToFront?.().catch(() => { /* focus optional */ });
    return `Switched to tab ${i + 1} of ${pages.length}.\n${await this.snapshot({ full: true })}`;
  }

  async closeTab(index) {
    await this.waitForUser();
    const pages = this.agentPages();
    if (!pages.length) return 'No tabs are open.';
    const idx = index == null ? pages.indexOf(this.page) : Math.floor(Number(index)) - 1;
    if (!Number.isInteger(idx) || idx < 0 || idx >= pages.length) {
      throw new Error(`Invalid tab index ${index}. There are ${pages.length} open tab(s).`);
    }
    const target = pages[idx];
    const closedUrl = target.url?.() || '';
    await target.close().catch(() => { /* already closed */ });
    const left = this.agentPages();
    this.page = left.length ? left.at(-1) : null;
    if (!left.length) return `Closed tab ${idx + 1} (${closedUrl}). No tabs remain open.`;
    return `Closed tab ${idx + 1} (${closedUrl}).\n${await this.listTabs()}`;
  }

  // Opens a URL in the agent's visible browser. On a bot wall it tries the other kinds of browser;
  // the Chrome window comes last, so a page that stays blocked is left in a real browser window for
  // the user to take over.
  async open(url, { newTab = false, waitFor = '', waitMs = 5000 } = {}) {
    await this.waitForUser();
    this.formFilledAt = 0; this.formUrl = ''; // leaving the filled form (if any): nothing left to keep open
    if (!/^[a-z]+:/i.test(url)) url = `https://${url}`;
    if (newTab) {
      const previous = await this.getPage();
      this.checkAction();
      if (!this.ownPages.has(previous)) this.watchPage(previous);
      const next = await previous.context().newPage();
      try { this.checkAction(); } catch (e) { await next.close().catch(() => { /* aborted before open */ }); throw e; }
      this.watchPage(next);
      this.page = next;
      return this.openOnce(url, { waitFor, waitMs });
    }
    if (this.wantsShared) return this.openOnce(url, { waitFor, waitMs }); // the Agent profile is the one browser
    const order = kindsFor(url, this.mode);
    const kinds = [...order.filter((k) => k !== 'headed'), ...order.filter((k) => k === 'headed')];
    let lastErr;
    for (const kind of kinds) {
      this.checkAction();
      if (!(await this.switchTo(kind))) continue;
      try {
        const snap = await this.openOnce(url, { waitFor, waitMs });
        siteKind.set(hostKey(url), kind);
        return snap;
      } catch (e) {
        lastErr = e;
        if (!isBlockError(e)) throw e;
      }
    }
    throw lastErr || new Error('No browser could start.');
  }

  // 2026-11-09: a second application must not navigate away from fields just entered in the first.
  // Keep these tabs alive in this context; switching browser kinds would discard their unsent state.
  async openFormTab(url) {
    await this.waitForUser();
    const previous=await this.getPage();
    this.checkAction();
    const next=await previous.context().newPage();
    try { this.checkAction(); } catch(e) { await next.close().catch(()=>{});throw e; }
    this.watchPage(next);this.page=next;this.formFilledAt=0;this.formUrl='';
    return this.openOnce(url);
  }

  // request_sign_in: opens a sign-in page for the user to use with "Take control". Given a home page,
  // it follows the site's "Sign in"/"Log on" link. A bot check doesn't stop it (the user can pass
  // that too). Returns the page listing and whether a sign-in form is showing.
  async openSignIn(url) {
    let snap;
    try {
      snap = await this.open(url);
    } catch (e) {
      if (!isBlockError(e) || !this.page || this.page.isClosed()) throw e;
      return { snap: `${e.message.split('. This site')[0]}. The user can get past it with "Take control".`, signIn: true };
    }
    if (!this.onSignInPage) {
      const page = await this.getPage();
      const link = page.locator('a:visible, button:visible, [role=button]:visible, [role=link]:visible').filter({ hasText: /^\W*(hello\W+)?(sign|log)\s?(in|on)\b/i }).first();
      if (await link.count().catch(() => 0)) {
        this.checkAction();
        await link.click({ timeout: 8000 }).catch(() => {});
        await page.waitForLoadState('domcontentloaded', { timeout: 15000 }).catch(() => {});
        await this.settle(page);
        await this.waitOutCheck(page);
        snap = await this.snapshot({ full: true });
        this.saveState();
      }
    }
    // Sign-in forms in script-heavy apps (State Farm) appear a few seconds after the page loads.
    const page = await this.getPage();
    if (!this.onSignInPage && await page.waitForSelector('input[type=password]:visible, input[autocomplete*=username]:visible, input[type=email]:visible', { timeout: 8000 }).catch(() => null)) {
      snap = await this.snapshot({ full: true });
    }
    const looksLikeSignIn = /\b(log|sign)[\s-]?(in|on)\b|login|logon|signin/i.test(`${page.url()} ${await page.title().catch(() => '')}`);
    return { snap, signIn: !!this.onSignInPage || looksLikeSignIn };
  }

  async openOnce(url, { timeoutMs = 20000, waitFor = '', waitMs = 5000 } = {}) {
    const page = await this.getPage();
    this.trackData(page);
    this.pageData = [];
    let partialNote = '';
    try {
      // One retry when a load is aborted (a new profile's first start once aborted the first load).
      this.checkAction();
      await page.goto(url, { waitUntil: 'domcontentloaded', timeout: timeoutMs }).catch(async (e) => {
        if (!/ERR_ABORTED/.test(e.message)) throw e;
        await page.waitForTimeout(1000);
        this.checkAction();
        await page.goto(url, { waitUntil: 'domcontentloaded', timeout: timeoutMs });
      });
    } catch (e) {
      // Slow pages (e.g. heavy search results with trackers/ads) often render usable content before
      // domcontentloaded fires. Return a partial snapshot instead of throwing a bare timeout.
      const landed = page.url?.() || '';
      if (isTimeoutError(e) && /^https?:/i.test(landed)) {
        const partialSnap = await this.snapshot({ full: true, waitFor, waitMs }).catch(() => { /* partial read best-effort */ return ''; });
        const partialMain = partialSnap.split('Main text')[1] || '';
        if (partialMain.replace(/\s+/g, ' ').trim().length >= 120 && !detectBlock(await page.title().catch(() => { /* title optional */ return ''; }), partialMain)) {
          return `Note: page load timed out before finishing; showing partial content loaded so far.\n${partialSnap}`;
        }
        partialNote = ' (partial content was still empty)';
      }
      throw new Error(`${e.message.split('\n')[0]}${partialNote}. The site may block automated browsers; try fetch_url (it falls back to a plain request and an archived copy) or another source.`);
    }
    await this.settle(page);
    await this.waitOutCheck(page);
    await waitForHydration(page, 2500);
    this.checkAction();
    await dismissConsent(page);
    let snap = await this.snapshot({ full: true, waitFor, waitMs }); // a page just opened is a full look (and the bot check reads its text)
    let mainText = snap.split('Main text')[1] || '';
    let blocked = detectBlock(await page.title().catch(() => { /* title optional */ return ''; }), mainText);
    // A page its scripts build after loading (MDN's search or SPA skeletons) is empty/loading at first: one more look.
    if ((blocked && /nearly empty/.test(blocked)) || (!blocked && isHydratingText(mainText))) {
      await page.waitForTimeout(2500);
      await dismissConsent(page);
      snap = await this.snapshot({ full: true });
      mainText = snap.split('Main text')[1] || '';
      blocked = detectBlock(await page.title().catch(() => { /* title optional */ return ''; }), mainText);
    }
    this.saveState();
    if (blocked) {
      throw new Error(`${new URL(page.url()).hostname}: ${blocked}. This site blocks automated access. The page stays open in your browser: if a person could get past it (a "press and hold" or checkbox check), call ask_user asking the user to open the Browser panel, press "Take control" and do it, then call browser_read (for a sign-in, call request_sign_in). Otherwise use other sources (fetch_url falls back to an archived copy).`);
    }
    return snap;
  }

  locator(ref) {
    return this.page.locator(`[data-agent-ref="${Number(ref)}"]`).first();
  }

  // Keeps the lists of records the page's own background requests return (recordsIn), until it moves to
  // another page; browser_data shows them.
  trackData(page) {
    if (!page || (this.tracked ||= new WeakSet()).has(page)) return;
    this.tracked.add(page);
    // A new document in the tab starts afresh; a site changing its address with scripts (search results,
    // filters) keeps what it loaded.
    page.on('request', (req) => { if (req.resourceType() === 'document' && req.frame() === page.mainFrame()) this.pageData = []; });
    page.on('response', async (res) => {
      try {
        const url = res.url();
        if (!['xhr', 'fetch'].includes(res.request().resourceType()) || res.status() !== 200 || PRIVATE_URL.test(url)) return;
        if (!/json/i.test(res.headers()['content-type'] || '') || Number(res.headers()['content-length'] || 0) > 3e6) return;
        const lists = recordsIn(await res.json());
        if (!lists.length) return;
        const u = new URL(url);
        (this.pageData ||= []).push(...lists.map((l) => ({ ...l, source: `${u.hostname}${u.pathname}`.slice(0, 100) })));
        if (this.pageData.length > 30) this.pageData.splice(0, this.pageData.length - 30);
      } catch { /* not JSON, or gone */ }
    });
  }

  // 2026-11-09: explicit table mode navigates only ordinary same-origin pagination links, never buttons.
  async collectTables(args={}) {
    return collectTablePages(async()=>{
      await this.waitForUser();const page=await this.getPage();
      const tables=await this.pageTables({dataOnly:true});
      const pagination=await page.evaluate(()=>{
        const visible=e=>e.getClientRects().length>0;
        const disabled=e=>e.disabled||e.closest('.disabled,[aria-disabled="true"]');
        const label=e=>(e.getAttribute('aria-label')||e.innerText||'').trim();
        const pager=e=>e.closest('[aria-label*="pagin" i],.pagination,.pager');
        const nextLabel=/^(?:next(?: page)?|[›»→>]|next\s*[›»→>])$/i;
        const anchors=[...document.querySelectorAll('a[href]')];
        const links=anchors.filter(a=>visible(a)&&!a.closest('form')&&!disabled(a)).filter(a=>a.rel.split(/\s+/).includes('next')||pager(a)&&nextLabel.test(label(a))).map(a=>a.href);
        const buttons=[...document.querySelectorAll('button,[role=button]')].some(b=>visible(b)&&!disabled(b)&&/^(?:next(?: page)?|load more|more results)$/i.test(label(b)));
        const finished=[...document.querySelectorAll('a,button,[role=button]')].some(e=>visible(e)&&pager(e)&&nextLabel.test(label(e))&&disabled(e));
        const numbered=anchors.some(a=>visible(a)&&pager(a)&&/^\d+$/.test(label(a)));
        return {links,unhandled:buttons||(!links.length&&numbered&&!finished)};
      });
      return {url:page.url(),tables,next:[...new Set(pagination.links)],unhandled:pagination.unhandled};
    },async url=>{this.checkAction();await this.open(url);}, {...args,signal:this.callSignal});
  }

  // browser_data: the best lists of records the current page loaded, or why there are none.
  pageDataText({ lists = 3 } = {}) {
    const best = [...(this.pageData || [])].sort((a, b) => b.score - a.score).slice(0, lists);
    if (!best.length) return 'This page loaded no lists of records in the background (it may build them into the page itself): read it with browser_read or fetch_url.';
    return `Data the page loaded in the background (from the site's own requests; the records behind what it shows):\n\n${best.map((l) => formatRecords(l, l.source)).join('\n\n')}\n\nThe values are the site's own. Links may be relative to the site; prices may be in cents if the field name says so.`;
  }

  // Locates [data-agent-ref="N"] in the main page or in an accessible same-origin child frame.
  async findRefLocator(ref) {
    const sel = `[data-agent-ref="${Number(ref)}"]`;
    const mainLoc = this.page.locator(sel).first();
    if (await mainLoc.count().catch(() => { /* frame may be navigating */ return 0; })) return mainLoc;
    if (typeof this.page.frames === 'function') {
      const mainFrame = this.page.mainFrame?.();
      for (const f of this.page.frames()) {
        if (f === mainFrame) continue;
        try {
          const fLoc = f.locator(sel).first();
          if (await fLoc.count().catch(() => { /* detached frame */ return 0; })) return fLoc;
        } catch { /* cross-origin or detached frame */ }
      }
    }
    return mainLoc;
  }

  // A ref from the latest listing, as an element now: { loc, ref, note } or null. Pages re-render (search
  // suggestions, results filling in, React redraws) and drop the numbers the listing put on them, and the
  // click failed with "No element with ref" (the only browser errors in lesson runs, 2026-10-30). Then the
  // page is listed again and the element with the same label (and kind) is used, once, by its new number;
  // the approval checks and the click that follows resolve to the same element (aliases), so a button
  // that commits the user can't slip past them under a new number.
  async resolveRef(ref) {
    if (!this.page) return null;
    const n = Number(ref);
    const alias = this.aliases?.get(n);
    const loc = await this.findRefLocator(alias ?? n);
    const there = await loc.count().catch(() => 0);
    if (alias !== undefined) return there ? { loc, ref: alias, note: this.aliasNote, entry: this.listing?.get(alias) } : null; // gone again: re-read
    if (there) return { loc, ref: n, note: '', entry: this.listing?.get(n) };
    const was = this.listing?.get(n);
    if (!was?.label) return null;
    await this.snapshot({ internal: true }); // a refresh the model doesn't see keeps the listing it last saw as the baseline
    // The same kind, label and place among its twins; or the only element with that label.
    const same = [...this.listing].filter(([, e]) => e.label === was.label);
    const found = (same.find(([, e]) => e.kind === was.kind && e.nth === was.nth) || (same.length === 1 ? same[0] : null))?.[0];
    if (!found) return null;
    this.aliases.set(n, found);
    this.aliasNote = `The page had changed since its last listing: ${was.kind} "${was.label}" (was [${n}]) is now [${found}].`;
    return { loc: await this.findRefLocator(found), ref: found, note: this.aliasNote, entry: this.listing?.get(found) };
  }

  // Format ambiguous candidate refs with nearby DOM context (heading/card/row/href) so the model can pick one.
  async formatAmbiguous(candidates = []) {
    const parts = [];
    for (const c of candidates.slice(0, 5)) {
      const loc = await this.findRefLocator(c.ref).catch(() => { /* locator lookup optional */ return null; });
      const ctx = loc ? await loc.evaluate((el) => {
        const box = el.closest('article, li, tr, .card, [class*="card" i], [class*="item" i], [class*="product" i], section, form') || el.parentElement;
        const head = box?.querySelector('h1, h2, h3, h4, [role=heading], legend, th, strong');
        const txt = String(head?.innerText || box?.innerText || '').replace(/\s+/g, ' ').trim();
        return txt.slice(0, 60);
      }).catch(() => { /* context optional */ return ''; }) : '';
      const href = c.entry?.href ? ` -> ${c.entry.href}` : '';
      parts.push(`[${c.ref}] ${c.entry?.kind || 'el'} "${c.entry?.label || ''}"${href}${ctx ? ` (near: ${ctx})` : ''}`);
    }
    return parts.join(', ');
  }

  // Checks if a caller-supplied ref disagrees with a caller-supplied label/text by inspecting the real DOM element.
  async inspectField(target = {}) {
    if (!this.page) return { resolved: false, isPersonal: false, displayLabel: String(target?.label || target?.text || '') };
    const hasRef = target?.ref != null && target?.ref !== '';
    const given = String(target?.label || target?.text || '').replace(/\s+/g, ' ').trim();
    const role = String(target?.role || '').trim();
    const found = await this.resolveTarget(hasRef ? { ref: target.ref } : { label: given, role });
    if (!found) {
      return {
        resolved: false,
        ambiguous: Boolean(this.lastAmbiguous?.length),
        isPersonal: false,
        displayLabel: given || (hasRef ? `ref ${target.ref}` : ''),
      };
    }
    const dom = await found.loc.evaluate((el) => {
      const labelTexts = [...(el.labels || [])].map((l) => (l.innerText || l.textContent || '').replace(/\s+/g, ' ').trim()).filter(Boolean);
      const labelledBy = (el.getAttribute('aria-labelledby') || '').split(/\s+/).filter(Boolean)
        .map((id) => (document.getElementById(id)?.innerText || '').replace(/\s+/g, ' ').trim()).filter(Boolean);
      const aria = (el.getAttribute('aria-label') || '').trim();
      const placeholder = (el.getAttribute('placeholder') || '').trim();
      const title = (el.getAttribute('title') || '').trim();
      const name = (el.getAttribute('name') || '').trim();
      const id = (el.getAttribute('id') || '').trim();
      const type = String(el.getAttribute('type') || '').toLowerCase();
      const autocomplete = String(el.getAttribute('autocomplete') || '').toLowerCase();
      const displayLabel = labelTexts[0] || aria || labelledBy[0] || placeholder || title || name || id || '';
      const allLabels = [...labelTexts, ...labelledBy, aria, placeholder, title, name, id].filter(Boolean);
      return { displayLabel, allLabels, name, id, type, autocomplete, placeholder };
    }).catch(() => { /* element gone */ return null; });
    if (!dom) {
      return { resolved: false, isPersonal: false, displayLabel: given || found.entry?.label || (hasRef ? `ref ${found.ref}` : '') };
    }
    // Check ref/label disagreement when BOTH ref and label were provided.
    if (hasRef && given) {
      const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
      const want = norm(given);
      const candidates = [...dom.allLabels, found.entry?.label || ''].map(norm).filter(Boolean);
      const agrees = want && candidates.some((c) => c === want || c.includes(want) || want.includes(c));
      if (want && candidates.length && !agrees) {
        throw new Error(`Target conflict: ref [${found.ref}] is "${dom.displayLabel || found.entry?.label || ''}", which does not match label "${given}". Refusing to guess; pass the matching ref or omit label.`);
      }
    }
    const personalAttrRe = /\b(first|last|full|given|family|middle|sur|your|passenger|traveler|guest|contact)?\s*name\b|\bbirth|\bdob\b|\bbday\b|\baddress\b|\bstreet\b|\bphone\b|\bmobile\b|\btel\b|\be-?mail\b|\bpassport\b|\bsocial.?sec|\bssn\b|\bgender\b|\bcc-/i;
    // name/id attributes are code names (phone_number, homeAddress): split them into words first. A bare "name"
    // word isn't enough there (item_name, file_name); a ZIP code alone is not asked about, as with labels.
    const codeWords = (t) => String(t || '').replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[_\-.[\]]+/g, ' ');
    const personalCodeRe = /\b(first|last|full|given|family|middle|sur|your|passenger|traveler|guest|contact) ?name\b|\bphone|\bmobile\b|\be ?mail\b|\baddress|\bstreet\b|\bbirth|\bdob\b|\bpassport\b|\bssn\b|\bgender\b/i;
    const isPersonal = dom.type === 'tel' || dom.type === 'email'
      || /\b(given-name|family-name|additional-name|name|email|tel|bday|street-address|address-line|sex|cc-)/i.test(dom.autocomplete)
      || [dom.name, dom.id].map(codeWords).some((t) => personalCodeRe.test(t) && !/\b(user ?name|search|promo|coupon|city|destination|hotel|property|company|airport)\b/i.test(t))
      || [...dom.allLabels, dom.displayLabel, found.entry?.label || '', given].some((s) => personalAttrRe.test(String(s || '')) && !/\b(user\s*name|search|promo|coupon|city|destination|hotel|property|company|airport)\b/i.test(String(s || '')));
    return {
      resolved: true,
      ref: found.ref,
      loc: found.loc,
      displayLabel: dom.displayLabel || found.entry?.label || given,
      name: dom.name,
      id: dom.id,
      type: dom.type,
      autocomplete: dom.autocomplete,
      placeholder: dom.placeholder,
      isPersonal,
    };
  }

  // Resolves a numeric ref OR a semantic target ({ ref, text, label, role }) to { loc, ref, note, entry } or null.
  async resolveTarget(target) {
    this.lastAmbiguous = null;
    if (!this.page) return null;
    if (typeof target === 'number' || (typeof target === 'string' && /^\d+$/.test(target.trim()))) {
      return this.resolveRef(Number(target));
    }
    if (target && typeof target === 'object') {
      const hasRef = target.ref != null && target.ref !== '';
      const want = String(target.text || target.label || '').trim();
      const role = String(target.role || '').trim();
      if (hasRef) {
        const refFound = await this.resolveRef(Number(target.ref));
        if (refFound && want) {
          const domLabels = await refFound.loc.evaluate((el) => [
            ...[...(el.labels || [])].map((l) => l.innerText || l.textContent || ''),
            el.getAttribute('aria-label') || '',
            el.getAttribute('placeholder') || '',
            el.getAttribute('title') || '',
            el.getAttribute('name') || '',
            el.getAttribute('id') || '',
          ].map((s) => String(s).replace(/\s+/g, ' ').trim()).filter(Boolean)).catch(() => { /* labels optional */ return []; });
          const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
          const wantN = norm(want);
          const allN = [...domLabels, refFound.entry?.label || ''].map(norm).filter(Boolean);
          if (wantN && allN.length && !allN.some((c) => c === wantN || c.includes(wantN) || wantN.includes(c))) {
            throw new Error(`Target conflict: ref [${refFound.ref}] is "${domLabels[0] || refFound.entry?.label || ''}", which does not match label "${want}". Refusing to guess; pass the matching ref or omit label.`);
          }
        }
        return refFound;
      }
      if (!want && !role) return null;
      let hit = matchListingTarget(this.listing, { text: want, role });
      if (!hit) {
        await this.snapshot({ find: want || role, internal: true }).catch(() => { /* internal refresh optional */ });
        hit = matchListingTarget(this.listing, { text: want, role });
      }
      if (hit?.ambiguous) {
        this.lastAmbiguous = hit.ambiguous;
        return null;
      }
      if (!hit) return null;
      const loc = await this.findRefLocator(hit.ref);
      const there = await loc.count().catch(() => { /* element check optional */ return 0; });
      if (!there) return null;
      return { loc, ref: hit.ref, note: `Matched ${hit.entry.kind} "${hit.entry.label}" as [${hit.ref}].`, entry: hit.entry };
    }
    return null;
  }

  // The element a ref or semantic target stands for now, or its old locator when it's gone (checks on it then fail).
  async at(ref) {
    if (ref && typeof ref === 'object') {
      return (await this.resolveTarget(ref))?.loc ?? this.locator(ref.ref ?? 0);
    }
    return (await this.resolveRef(ref))?.loc ?? this.locator(ref);
  }

  // The visible label of an element (text, value or aria-label), for approval checks.
  async labelOf(ref) {
    if (!this.page) return '';
    const resolved = typeof this.resolveTarget === 'function' ? await this.resolveTarget(ref) : null;
    if (!resolved && this.lastAmbiguous?.length) return this.lastAmbiguous[0]?.entry?.label || '';
    const loc = resolved?.loc ?? (await this.at(ref));
    return loc
      .evaluate((el) => (el.innerText || el.value || el.getAttribute('aria-label') || el.getAttribute('title') || '').trim().slice(0, 120), null, { timeout: 2000 })
      .catch(() => '');
  }

  // True when clicking this element answers a question: a radio, checkbox or list option, its label,
  // or a bare Yes/No button.
  async isChoice(ref) {
    if (!this.page) return false;
    return (await this.at(ref))
      .evaluate((el) => {
        const choice = (e) => e && ((e.tagName === 'INPUT' && /^(radio|checkbox)$/i.test(e.type)) || /^(radio|checkbox|option|menuitemradio|menuitemcheckbox|switch)$/i.test(e.getAttribute('role') || ''));
        if (choice(el) || choice(el.closest('[role]'))) return true;
        const label = el.closest('label');
        if (label && choice(label.control || label.querySelector('input'))) return true;
        return /^(yes|no)$/i.test((el.innerText || el.value || '').trim());
      }, null, { timeout: 2000 })
      .catch(() => false);
  }

  // True when clicking this element would likely submit a form (used for approval).
  async isSubmit(ref) {
    if (!this.page) return false;
    const resolved = typeof this.resolveTarget === 'function' ? await this.resolveTarget(ref) : null;
    const locs = resolved ? [resolved.loc] : (this.lastAmbiguous?.length ? await Promise.all(this.lastAmbiguous.map((c) => this.findRefLocator(c.ref))) : [await this.at(ref)]);
    for (const loc of locs) {
      const hit = await loc.evaluate((el) => {
        const t = (el.getAttribute('type') || '').toLowerCase();
        if (el.tagName === 'INPUT' && t === 'submit') return true;
        return el.tagName === 'BUTTON' && t !== 'button' && t !== 'reset' && !!el.form;
      }, null, { timeout: 2000 }).catch(() => false);
      if (hit) return true;
    }
    return false;
  }

  // A search form: one that asks for places, dates, guests or keywords and nothing personal (no
  // password, email, phone, name, address or card field, no message box). Submitting it only shows
  // results, so it needs no approval: a hunt for a hotel's direct rate stopped at every site's search
  // button (2026-10-24). ref is the field typed into or the button clicked.
  async isSearchForm(ref) {
    if (!this.page) return false;
    const resolved = typeof this.resolveTarget === 'function' ? await this.resolveTarget(ref) : null;
    if (!resolved && this.lastAmbiguous?.length) return false;
    return (resolved?.loc ?? (await this.at(ref)))
      .evaluate((el) => {
        const scope = el.form || el.closest('form, [role="search"]');
        const fields = scope ? [...scope.querySelectorAll('input, select, textarea')] : [el];
        const visible = fields.filter((f) => !['hidden', 'submit', 'button', 'reset', 'image'].includes((f.getAttribute('type') || '').toLowerCase()));
        const words = (f) => `${f.name || ''} ${f.id || ''} ${f.getAttribute('placeholder') || ''} ${f.getAttribute('aria-label') || ''} ${f.getAttribute('autocomplete') || ''}`.toLowerCase();
        const PERSONAL = /pass|e-?mail|phone|\btel\b|card|cvv|cvc|ssn|social|first.?name|last.?name|full.?name|given|family|address|street|postal|account|login|user|birth|bday|cc-/;
        if (visible.some((f) => f.tagName === 'TEXTAREA' || ['password', 'email', 'tel', 'file'].includes((f.getAttribute('type') || '').toLowerCase()) || PERSONAL.test(words(f)))) return false;
        const SEARCHY = /search|find|\bq\b|query|keyword|dest|location|where|city|place|date|check.?in|check.?out|arriv|depart|guest|adult|child|room|night/;
        return (scope && /search/i.test(`${scope.getAttribute('role') || ''} ${scope.getAttribute('action') || ''} ${scope.id || ''} ${scope.className || ''}`)) || (el.getAttribute('type') || '').toLowerCase() === 'search' || visible.some((f) => SEARCHY.test(words(f)));
      }, null, { timeout: 2000 })
      .catch(() => false);
  }

  // True when the element's form asks for personal details (name, email, phone, address, a password, a
  // file, a message box): sending it is a commitment however its button is labeled.
  async isPersonalForm(ref) {
    if (!this.page) return false;
    const resolved = typeof this.resolveTarget === 'function' ? await this.resolveTarget(ref) : null;
    const locs = resolved ? [resolved.loc] : (this.lastAmbiguous?.length ? await Promise.all(this.lastAmbiguous.map((c) => this.findRefLocator(c.ref))) : [await this.at(ref)]);
    for (const loc of locs) {
      const hit = await loc.evaluate((el) => {
        const scope = el.form || el.closest('form');
        if (!scope) return false;
        const words = (f) => `${f.name || ''} ${f.id || ''} ${f.getAttribute('placeholder') || ''} ${f.getAttribute('aria-label') || ''} ${f.getAttribute('autocomplete') || ''}`.toLowerCase();
        const PERSONAL = /pass|e-?mail|phone|mobile|\btel\b|card|cvv|cvc|ssn|social|first.?name|last.?name|full.?name|given|family|address|street|postal|account|login|user|birth|bday|cc-/;
        return [...scope.querySelectorAll('input, select, textarea')].some((f) => f.tagName === 'TEXTAREA' || ['password', 'email', 'tel', 'file'].includes((f.getAttribute('type') || '').toLowerCase()) || PERSONAL.test(words(f)));
      }, null, { timeout: 2000 }).catch(() => true);
      if (hit) return true;
    }
    return false;
  }

  async click(target) {
    await this.waitForUser();
    const page = await this.getPage();
    const targetDesc = typeof target === 'object' && target
      ? (target.ref != null ? `ref ${target.ref}` : `${target.role ? `${target.role} ` : ''}"${target.text || target.label || ''}"`)
      : `ref ${target}`;
    let found = await this.resolveTarget(target);
    if (!found) {
      if (this.lastAmbiguous?.length) {
        const list = await this.formatAmbiguous(this.lastAmbiguous);
        throw new Error(`Ambiguous target ${targetDesc}: multiple elements match. Candidates: ${list}. Call browser_click with the exact [ref] number.`);
      }
      const hintWords = typeof target === 'object' && target ? String(target.text || target.label || '').toLowerCase() : '';
      const close = hintWords && this.listing
        ? [...this.listing.entries()]
          .filter(([, e]) => e.label && e.label.toLowerCase().includes(hintWords.split(/\s+/)[0] || ''))
          .slice(0, 3)
          .map(([r, e]) => `[${r}] ${e.kind} "${e.label}"`)
        : [];
      const closeNote = close.length ? ` Closest elements: ${close.join(', ')}.` : '';
      throw new Error(`No element matching ${targetDesc}, and nothing with its label is on the page now.${closeNote} Call browser_read(find="...") to search the whole page and get a fresh ref.`);
    }
    const beforeUrl = (this.page || page).url?.() || '';
    const attemptClick = async (loc) => {
      try {
        this.checkAction();
        await loc.click({ timeout: 5000 });
        return '';
      } catch {
        this.checkAction();
        await dismissConsent(this.page || page);
        try {
          // A forced click lands on whatever is on top at that spot: on Google Flights a "Vacation rentals"
          // card covered the flight rows, and three clicks on flights opened Google's hotel search
          // (a-flight-booking-page, act-i1, 2026-11-06). When another element is on top, the element itself
          // gets the click (pointer, mouse and click events), not the cover.
          this.checkAction();
          await loc.scrollIntoViewIfNeeded({ timeout: 2000 }).catch(() => {});
          this.checkAction();
          const covered = await loc.evaluate((el) => {
            const r = el.getBoundingClientRect();
            const x = r.left + r.width / 2;
            const y = r.top + r.height / 2;
            const top = document.elementFromPoint(x, y);
            if (!top || top === el || el.contains(top) || top.contains(el)) return false;
            for (const type of ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click']) {
              const Ev = type.startsWith('pointer') && window.PointerEvent ? PointerEvent : MouseEvent;
              el.dispatchEvent(new Ev(type, { bubbles: true, cancelable: true, composed: true, view: window, clientX: x, clientY: y, button: 0 }));
            }
            return true;
          }, null, { timeout: 3000 });
          if (covered) return 'something covered it, so the element itself was clicked';
          this.checkAction();
          await loc.click({ timeout: 3000, force: true });
          return 'clicked through an overlay';
        } catch {
          this.checkAction();
          await loc.evaluate((el) => el.click(), null, { timeout: 3000 });
          return 'clicked via script because the element was covered or hidden';
        }
      }
    };
    let how = '';
    try {
      how = await attemptClick(found.loc);
    } catch (firstErr) {
      if (this.callSignal?.aborted || /This browser step was stopped|The user is using/.test(firstErr.message)) throw firstErr;
      // One-time retry after re-snapshot for detached / re-rendered elements.
      const prevEntry = found.entry;
      await this.snapshot({ internal: true }).catch(() => { /* re-snapshot best effort */ });
      const retryTarget = typeof target === 'object' && target && target.ref == null
        ? target
        : (prevEntry?.label ? { text: prevEntry.label, role: prevEntry.kind?.split('[')[0] } : target);
      const refound = await this.resolveTarget(retryTarget);
      if (!refound) throw new Error(`Click failed on ${targetDesc} after the page changed (${firstErr.message.split('\n')[0]}). Call browser_read to inspect the updated page.`);
      found = refound;
      how = await attemptClick(found.loc);
      how = `retried click after page re-rendered${how ? ` (${how})` : ''}`;
    }
    await this.settle(this.page || page);
    let afterUrl = (this.page || page).url?.() || '';
    if (afterUrl === beforeUrl) {
      await (this.page || page).waitForTimeout(300).catch(() => { /* optional SPA wait */ });
      afterUrl = (this.page || page).url?.() || '';
    }
    const navNote = afterUrl && beforeUrl && afterUrl !== beforeUrl ? `Navigated: ${beforeUrl} -> ${afterUrl}\n` : '';
    const snap = await this.snapshot();
    return `${found.note ? `Note: ${found.note}\n` : ''}${how ? `Note: ${how}.\n` : ''}${navNote}${snap}`;
  }

  // Opens the calendar of a date field and clicks the day: by its label ("Saturday, January 23, 2027",
  // data-date="2027-01-23"), or the day number under the month's heading; moves months with the
  // calendar's next/previous buttons. Returns a note, or '' if the calendar wasn't understood.
  async pickDate(loc, date) {
    const page = this.page;
    this.checkAction();
    await loc.click({ timeout: 3000, force: true }).catch(() => {});
    await page.waitForTimeout(500);
    const target = { y: date.getFullYear(), m: date.getMonth(), d: date.getDate() };
    for (let i = 0; i < 26; i++) {
      this.checkAction();
      const step = await page.evaluate(({ y, m, d }) => {
        const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
        const shown = (el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== 'hidden'; };
        const off = (el) => el.disabled || el.getAttribute('aria-disabled') === 'true' || /\bdisabled\b|unavailable|outside/i.test(el.className?.baseVal ?? el.className ?? '');
        const iso = `${y}-${String(m + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
        const us = [`${m + 1}/${d}/${y}`, `${String(m + 1).padStart(2, '0')}/${String(d).padStart(2, '0')}/${y}`];
        const label = new RegExp(`\\b${MONTHS[m]}\\s+${d}(st|nd|rd|th)?,?\\s+${y}\\b`, 'i');
        const cells = [...document.querySelectorAll('[aria-label], [title], [data-date], [data-day], [data-value], [datetime]')].filter(shown);
        const hit = cells.find((el) => !off(el) && (label.test(el.getAttribute('aria-label') || '') || label.test(el.getAttribute('title') || '') || [el.dataset.date, el.dataset.day, el.dataset.value, el.getAttribute('datetime')].some((v) => v && (v.startsWith(iso) || us.includes(v)))));
        if (hit) { hit.click(); return 'picked'; }
        // Month headings on screen ("January 2027"), for a plain grid of day numbers and for direction.
        const heads = [...document.querySelectorAll('h1,h2,h3,h4,h5,h6,div,span,th,caption,strong,b,p,button,label')].filter((el) => shown(el) && el.children.length <= 3 && el.textContent.length < 40)
          .map((el) => { const t = el.textContent.trim().toLowerCase().match(new RegExp(`^(${MONTHS.join('|')})\\s+(\\d{4})$`)); return t && { el, at: Number(t[2]) * 12 + MONTHS.indexOf(t[1]) }; }).filter(Boolean);
        const want = y * 12 + m;
        const here = heads.find((h) => h.at === want);
        if (here) {
          // The day number in the nearest container that holds that month's days (and not another heading).
          for (let box = here.el.parentElement, k = 0; box && k < 6; box = box.parentElement, k++) {
            if (heads.some((h) => h !== here && box.contains(h.el))) break;
            const day = [...box.querySelectorAll('button, td, a, [role="gridcell"], [role="button"], span, div')].find((el) => shown(el) && !off(el) && el.children.length <= 1 && el.textContent.trim() === String(d));
            if (day) { day.click(); return 'picked'; }
          }
        }
        if (!heads.length) return 'no calendar';
        const ahead = Math.min(...heads.map((h) => h.at)) > want;
        // The arrow inside the calendar (the nearest box around a month heading that has one).
        const isNav = (el) => {
          const t = `${el.getAttribute('aria-label') || ''} ${el.getAttribute('title') || ''} ${el.textContent.trim().length <= 2 ? el.textContent.trim() : ''} ${typeof el.className === 'string' ? el.className : ''}`.toLowerCase();
          return ahead ? /\b(prev|previous|back)\b|‹|«|←|^\s*<\s*$/.test(t) : /\bnext\b|forward|›|»|→|^\s*>\s*$/.test(t);
        };
        let nav = null;
        for (let box = heads[0].el.parentElement, k = 0; box && k < 7 && !nav; box = box.parentElement, k++) nav = [...box.querySelectorAll('button, a, [role="button"], span, div')].find((el) => shown(el) && !off(el) && isNav(el));
        if (!nav) return 'no calendar';
        nav.click();
        return 'moved';
      }, target);
      if (step === 'picked') { await page.waitForTimeout(400); return `Picked ${date.toDateString()} in the date picker.`; }
      if (step === 'no calendar') return '';
      await page.waitForTimeout(350);
    }
    return '';
  }

  // Sets a guest/room counter ("Adults  − 1 +") to n with its own buttons. loc is the count, its
  // label, or a button next to it. Returns a note, or '' if no counter was found. On Red Roof an agent
  // with the right dates couldn't add the second adult and ran out of time (2026-10-24).
  async setStepper(loc, n) {
    for (let i = 0; i < 12; i++) {
      this.checkAction();
      const step = await loc.evaluate((el, want) => {
        const PLUS = /\b(increase|increment|add|plus|more)\b|^\s*\+\s*$/i;
        const MINUS = /\b(decrease|decrement|remove|minus|fewer|less|subtract)\b|^\s*[-−–]\s*$/i;
        const words = (b) => `${b.getAttribute('aria-label') || ''} ${b.getAttribute('title') || ''} ${b.textContent.trim().length <= 2 ? b.textContent.trim() : ''} ${typeof b.className === 'string' ? b.className : ''}`;
        for (let box = el, k = 0; box && k < 5; box = box.parentElement, k++) {
          const buttons = [...box.querySelectorAll('button, [role="button"]')];
          const plus = buttons.find((b) => PLUS.test(words(b)) && !MINUS.test(words(b)));
          const minus = buttons.find((b) => MINUS.test(words(b)));
          if (!plus || !minus) continue;
          // The count: an input's value, or the number shown between the buttons.
          const input = box.querySelector('input');
          const shownText = [...box.querySelectorAll('span, div, output, p, strong, b')].find((x) => x.children.length === 0 && /^\d{1,2}$/.test(x.textContent.trim()));
          const now = Number(input?.value ?? shownText?.textContent.trim());
          if (!Number.isFinite(now)) continue;
          if (now === want) return 'done';
          const b = now < want ? plus : minus;
          if (b.disabled || b.getAttribute('aria-disabled') === 'true') return 'stuck';
          b.click();
          return 'moved';
        }
        return 'none';
      }, n).catch(() => 'none');
      if (step === 'done') return i ? `Set the count to ${n} with its + and − buttons.` : `The count is already ${n}.`;
      if (step !== 'moved') return '';
      await this.page.waitForTimeout(250);
    }
    return '';
  }

  // Typing falls back to clicking what doesn't take text, so "typing" into a form's Submit button sent the form
  // without the question a click on it asks (found in a review, 2026-12-21). Returns why this element can't be
  // typed into (or ticked, with check), or ''. Buttons that open a calendar or counter still work: only the ones
  // that send a form are refused here, and clickToType refuses the fallback click on every button and link.
  async notTypable(loc, { check = false } = {}) {
    const kind = await loc.evaluate((el) => {
      const type = (el.getAttribute('type') || '').toLowerCase();
      const role = (el.getAttribute('role') || '').toLowerCase();
      const own = el.tagName === 'LABEL' ? el.control : el;
      const tick = (own?.tagName === 'INPUT' && /^(checkbox|radio)$/i.test(own.type)) || /^(checkbox|radio|switch|menuitemcheckbox|menuitemradio)$/.test(role);
      const sends = (el.tagName === 'INPUT' && /^(submit|image)$/.test(type)) || (el.tagName === 'BUTTON' && !!el.form && el.type === 'submit');
      const button = el.tagName === 'BUTTON' || el.tagName === 'A' || (el.tagName === 'INPUT' && /^(submit|image|button|reset|file)$/.test(type)) || /^(button|link|menuitem|tab)$/.test(role);
      return { tick, sends, button };
    }, null, { timeout: 2000 }).catch(() => { /* element gone or unreadable: don't act on it */ return { unreadable: true }; });
    if (kind?.unreadable) return 'the element could not be checked';
    if (check) return kind?.tick ? '' : 'this is not a checkbox or radio button; use browser_click';
    if (kind?.sends) return 'this button sends the form, it is not a text field; use browser_click';
    this.lastTypeIsButton = Boolean(kind?.button);
    return '';
  }

  // Batch multi-field fill in one call with read-back verification. Refuses sign-in / secret fields.
  async fillFields(fields, submit = false) {
    await this.waitForUser();
    const page = await this.getPage();
    if (this.onSignInPage) {
      throw new Error('This is a sign-in page: never type credentials yourself. Call request_sign_in so the user signs in with "Take control".');
    }
    const list = (Array.isArray(fields) ? fields : []).slice(0, 15);
    if (!list.length) throw new Error('fields must be a non-empty array of { ref or label, text or check }.');
    const report = [];
    let okCount = 0;
    let lastLoc = null;
    for (const f of list) {
      const desc = f?.ref != null ? `[${f.ref}]` : `"${f?.label || ''}"`;
      const found = await this.resolveTarget({ ref: f?.ref, label: f?.label });
      if (!found) {
        if (this.lastAmbiguous?.length) {
          report.push(`- ${desc}: AMBIGUOUS (${await this.formatAmbiguous(this.lastAmbiguous)})`);
        } else {
          report.push(`- ${desc}: NOT FOUND (call browser_read(find="...") to refresh refs)`);
        }
        continue;
      }
      const { loc, entry } = found;
      const meta = await loc.evaluate((el) => ({
        tag: el.tagName,
        type: String(el.getAttribute('type') || '').toLowerCase(),
        secret: el.type === 'password'
          || /password|one-time-code|cc-(number|csc|exp)/i.test(el.autocomplete || '')
          || /pass|pin\b|otp|cvv|cvc|ssn|card.?num|secret|token|security.?code/i.test(`${el.name} ${el.id}`),
        label: (el.getAttribute('aria-label') || el.name || el.placeholder || el.id || '').trim().slice(0, 50),
      })).catch(() => { /* element gone */ return null; });
      if (!meta) { report.push(`- ${desc}: element disappeared`); continue; }
      if (meta.secret) { report.push(`- ${meta.label || desc}: REFUSED (secret/password field)`); continue; }
      const name = entry?.label || meta.label || desc;
      const cannot = await this.notTypable(loc, { check: typeof f.check === 'boolean' });
      if (cannot) { report.push(`- ${name}: REFUSED (${cannot})`); continue; }
      try {
        this.checkAction();
        await loc.scrollIntoViewIfNeeded({ timeout: 2000 }).catch(() => { /* scroll optional */ });
        if (typeof f.check === 'boolean') {
          await loc.setChecked(f.check, { timeout: 4000 }).catch(async () => {
            await loc.click({ timeout: 3000, force: true });
          });
          const actual = await loc.isChecked({ timeout: 2000 }).catch(() => { /* read-back failed */ return null; });
          if (actual === null) {
            report.push(`- ${name}: READ-BACK FAILED (could not verify checkbox state)`);
          } else if (actual !== f.check) {
            report.push(`- ${name}: MISMATCH (wanted ${f.check ? 'checked' : 'unchecked'}, actual ${actual ? 'checked' : 'unchecked'})`);
          } else {
            report.push(`- ${name}: ${actual ? 'checked' : 'unchecked'}`);
            okCount++;
            lastLoc = loc;
          }
          continue;
        }
        let val = String(f.text ?? '');
        // A box too short for a formatted phone number takes its digits, as in type().
        const max = await loc.evaluate((el) => (el.maxLength > 0 ? el.maxLength : 0)).catch(() => { /* no limit known */ return 0; });
        const digits = val.replace(/\D/g, '');
        if (max && val.length > max && /^[\d\s().+-]+$/.test(val) && digits.length >= 7 && digits.length <= max) val = digits;
        const normWs = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();
        const valuesMatch = (want, got) => {
          const w = normWs(want);
          const g = normWs(got);
          if (w === g) return true;
          if (meta.type === 'tel' && w.replace(/\D/g, '').length >= 7 && w.replace(/\D/g, '') === g.replace(/\D/g, '')) return true;
          if (/^-?\d[\d,]*(?:\.\d+)?$/.test(w) && /^-?\d[\d,]*(?:\.\d+)?$/.test(g) && Number(w.replace(/,/g, '')) === Number(g.replace(/,/g, ''))) return true;
          if (meta.type === 'date') {
            const pd = parseDateText(w);
            if (pd && g === pd) return true;
          }
          return false;
        };
        if (meta.tag === 'SELECT') {
          const index = await optionIndex(loc, val);
          const chosen = await loc.evaluate((el, idx) => ({
            text: el.options?.[idx]?.text?.trim() || '',
            value: el.options?.[idx]?.value || '',
          }), index).catch(() => { /* option metadata optional */ return null; });
          await loc.selectOption({ index }, { timeout: 5000 });
          const actual = await loc.evaluate((el) => ({
            text: el.selectedOptions?.[0]?.text?.trim() || '',
            value: el.value || '',
          })).catch(() => { /* read-back failed */ return null; });
          if (!actual) {
            report.push(`- ${name}: READ-BACK FAILED (could not verify selected option)`);
          } else if (chosen && (actual.text === chosen.text || actual.value === chosen.value)) {
            report.push(`- ${name}: "${actual.text || actual.value}"`);
            okCount++;
            lastLoc = loc;
          } else if (!chosen && (normWs(actual.text).toLowerCase() === normWs(val).toLowerCase() || normWs(actual.value).toLowerCase() === normWs(val).toLowerCase())) {
            report.push(`- ${name}: "${actual.text || actual.value}"`);
            okCount++;
            lastLoc = loc;
          } else {
            report.push(`- ${name}: MISMATCH (wanted "${val}", actual "${actual.text || actual.value}")`);
          }
          continue;
        }
        const date = parseDateText(val);
        if (date && meta.type !== 'date') {
          const picked = await this.pickDate(loc, date).catch(() => { /* date picker fallback */ return ''; });
          if (picked) { report.push(`- ${name}: ${picked}`); okCount++; lastLoc = loc; continue; }
        }
        if (/^\d{1,2}$/.test(val.trim()) && !/^(INPUT|TEXTAREA)$/.test(meta.tag)) {
          const set = await this.setStepper(loc, Number(val)).catch(() => { /* stepper fallback */ return ''; });
          if (set) { report.push(`- ${name}: ${set}`); okCount++; lastLoc = loc; continue; }
        }
        try {
          await loc.fill(val, { timeout: 5000 });
        } catch (err) {
          if (this.lastTypeIsButton) throw new Error('not a text field; use browser_click', { cause: err });
          await loc.click({ timeout: 3000, force: true });
          await (this.page || page).keyboard.press('Control+A');
          await (this.page || page).keyboard.type(val, { delay: 15 });
        }
        const actual = await loc.inputValue({ timeout: 2000 }).catch(() => { /* read-back failed */ return null; });
        if (actual === null) {
          report.push(`- ${name}: READ-BACK FAILED (element did not return a value)`);
        } else if (!valuesMatch(val, actual)) {
          report.push(`- ${name}: MISMATCH (wanted "${val}", actual "${actual}")`);
        } else {
          report.push(`- ${name}: "${actual}"`);
          okCount++;
          lastLoc = loc;
        }
      } catch (e) {
        report.push(`- ${name}: FAILED (${e.message.split('\n')[0]})`);
      }
    }
    let held = '';
    if (submit && okCount < list.length) {
      held = `NOT SUBMITTED: ${list.length - okCount} field(s) above are not filled as asked. Fix them, then submit.\n`;
      if (okCount > 0) this.formFilledAt = Date.now();
    } else if (submit && lastLoc) {
      this.checkAction();
      await lastLoc.press('Enter').catch(() => { /* enter fallback */ });
      await this.settle(this.page || page);
    } else if (okCount > 0) {
      this.formFilledAt = Date.now();
    }
    return `Filled ${okCount}/${list.length} fields:\n${report.join('\n')}\n${held}\n${await this.snapshot()}`;
  }

  // Structured item extraction across infinite scroll + safe same-origin Next links (with dedupe & caps).
  async collectItems({ max_pages = 3, max_scrolls = 3, max_items = 40 } = {}) {
    await this.waitForUser();
    const pageCap = Math.min(5, Math.max(1, Math.floor(Number(max_pages) || 3)));
    const scrollCap = Math.min(6, Math.max(0, Math.floor(Number(max_scrolls) ?? 3)));
    const itemCap = Math.min(80, Math.max(1, Math.floor(Number(max_items) || 40)));
    const extractCards = () => {
      const clean = (s) => (s || '').replace(/\s+/g, ' ').replace(/\$ ?(\d[\d,]*) \. (\d\d)(?!\d)/g, '$$$1.$2').trim();
      const PRICE = /(?:[$€£]\s?\d[\d,]*(?:\.\d\d)?|\d[\d,]*(?:\.\d\d)?\s?(?:USD|EUR|GBP)\b)/;
      const SKIP = 'header, nav, footer, aside, [role=navigation], [role=banner], [role=contentinfo], [role=dialog], [role=listbox], [role=menu]';
      const sig = (el) => `${el.tagName}.${[...el.classList].filter((c) => !/\d{3,}|active|selected|hover|focus/i.test(c)).sort().slice(0, 3).join('.')}`;
      const linkText = (a) => clean(a.innerText || a.getAttribute('aria-label') || a.querySelector('img')?.getAttribute('alt') || a.getAttribute('title') || '');
      const usable = (a) => !/^(javascript:|mailto:|tel:|#)/i.test(a.getAttribute('href') || '');
      const groups = new Map();
      for (const a of document.querySelectorAll('a[href]')) {
        if (!usable(a) || a.closest(SKIP)) continue;
        const r = a.getBoundingClientRect();
        if (r.width < 2 || r.height < 2 || linkText(a).length < 2) continue;
        for (let el = a, i = 0; el.parentElement && el.parentElement !== document.body && i < 8; el = el.parentElement, i++) {
          const p = el.parentElement;
          if (!groups.has(p)) groups.set(p, new Map());
          const bySig = groups.get(p);
          const s = sig(el);
          if (!bySig.has(s)) bySig.set(s, new Set());
          bySig.get(s).add(el);
        }
      }
      let best = null;
      let bestScore = 0;
      for (const bySig of groups.values()) {
        for (const cards of bySig.values()) {
          if (cards.size < 2) continue;
          const list = [...cards].filter((c) => { const n = (c.innerText || '').trim().length; return n >= 10 && n <= 2500; });
          if (list.length < 2) continue;
          const priced = list.filter((c) => PRICE.test(c.innerText || '')).length;
          const words = list.reduce((n, c) => n + Math.min(60, (c.innerText || '').split(/\s+/).length), 0) / list.length;
          const score = list.length * (priced >= list.length / 2 ? 3 : 1) * Math.min(1, words / 4);
          if (score > bestScore) { bestScore = score; best = list; }
        }
      }
      // Cards without links (quotes, reviews, comments): repeated blocks with the same class, never plain paragraphs.
      const linkless = !best;
      if (linkless) {
        for (const p of document.querySelectorAll('body, body *')) {
          if (p.children.length < 3 || p.closest(SKIP)) continue;
          const bySig = new Map();
          for (const el of p.children) {
            if (!/^(DIV|ARTICLE|SECTION|BLOCKQUOTE|LI)$/.test(el.tagName) || (!el.classList.length && el.tagName !== 'ARTICLE') || el.matches(SKIP) || !el.getClientRects().length) continue;
            const n = (el.innerText || '').trim().length;
            if (n < 20 || n > 2500) continue;
            const s = sig(el);
            if (!bySig.has(s)) bySig.set(s, []);
            bySig.get(s).push(el);
          }
          for (const list of bySig.values()) if (list.length >= 3 && list.length > bestScore) { bestScore = list.length; best = list; }
        }
      }
      if (!best) return [];
      const out = [];
      for (const card of best) {
        const heading = card.querySelector('h1, h2, h3, h4, [role=heading], [class*="title" i], [class*="name" i]');
        const linkEl = heading?.closest('a[href]') || heading?.querySelector('a[href]') || [...card.querySelectorAll('a[href]')].find((a) => usable(a) && linkText(a).length >= 2);
        const name = clean(heading?.innerText || linkEl?.getAttribute('title') || linkEl?.innerText || '').slice(0, 120) || (linkless ? clean(card.innerText).slice(0, 300) : '');
        let link = '';
        if (linkEl) {
          try { const u = new URL(linkEl.getAttribute('href'), location.href); if (/^https?:$/.test(u.protocol)) link = `${u.origin}${u.pathname}${u.search}`; } catch { /* ignore bad href */ }
        }
        if (!name) continue;
        const t = clean(card.innerText || '');
        const rating = t.match(/\b([0-5](?:\.\d)?) out of 5\b|\b([0-5]\.\d) ?(?:stars?|★)/i);
        out.push({ name, price: t.match(PRICE)?.[0] || '', rating: rating ? (rating[1] || rating[2]) : '', link });
        if (out.length >= 60) break;
      }
      return out;
    };
    const findNextLink = () => {
      const visible = (e) => e.getClientRects().length > 0;
      const disabled = (e) => e.disabled || e.closest('.disabled,[aria-disabled="true"]');
      const label = (e) => (e.getAttribute('aria-label') || e.innerText || '').trim();
      const pager = (e) => e.closest('[aria-label*="pagin" i],.pagination,.pager');
      const nextRe = /^(?:next(?: page)?|[›»→>]|next\s*[›»→>])$/i;
      const anchors = [...document.querySelectorAll('a[href]')].filter((a) => visible(a) && !a.closest('form') && !disabled(a));
      const hit = anchors.find((a) => (a.rel || '').split(/\s+/).includes('next') || (pager(a) && nextRe.test(label(a))) || nextRe.test(label(a)));
      return hit?.href || '';
    };
    const collected = [];
    const pages = [];
    const visited = new Set();
    let scrolls = 0;
    let perPage = 0; // distinct items on each page added up: what is over the total was repeated across pages
    let complete = false;
    let reason = '';
    let origin = '';
    for (let p = 0; p < pageCap; p++) {
      if (this.callSignal?.aborted) { reason = 'stopped'; break; }
      const page = await this.getPage();
      let u;
      try { u = new URL(page.url()); } catch { reason = 'Current page has no HTTP URL.'; break; }
      origin ||= u.origin;
      if (u.origin !== origin) { reason = 'Navigation left the original origin.'; break; }
      u.hash = '';
      if (visited.has(u.href)) { reason = 'pagination URL repeated'; break; }
      visited.add(u.href);
      pages.push(u.href);
      let cards;
      try { cards = await page.evaluate(extractCards); } catch (e) { reason = `page evaluation failed: ${e.message.split('\n')[0]}`; break; }
      collected.push(...(cards || []));
      let prevCount = dedupeItems(collected).items.length;
      let prevHeight = await page.evaluate(() => document.documentElement?.scrollHeight || document.body?.scrollHeight || 0).catch(() => { /* scrollHeight optional */ return 0; });
      let hitScrollCapGrowing = false;
      const pageStart = collected.length - (cards || []).length;
      for (let s = 0; s < scrollCap && prevCount < itemCap; s++) {
        if (this.callSignal?.aborted) { reason = 'stopped'; break; }
        // One step down (lists that swap cards out as you scroll), then the very bottom: many lists load
        // more only there, and a long first page looked finished after one step (20 of 60, 2026-12-21).
        await page.evaluate(() => window.scrollBy(0, innerHeight * 1.5)).catch(() => { /* scroll optional */ });
        await page.waitForTimeout(150);
        collected.push(...(await page.evaluate(extractCards).catch(() => { /* read again below */ return []; }) || []));
        await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight)).catch(() => { /* scroll optional */ });
        scrolls++;
        // Bounded poll for slow infinite-scroll lists (up to ~2400ms checking item count and scrollHeight).
        let nowCount = prevCount;
        let nowHeight = prevHeight;
        let evalErr = '';
        const pollEnd = Date.now() + 2400;
        while (Date.now() < pollEnd) {
          await page.waitForTimeout(400);
          try { cards = await page.evaluate(extractCards); } catch (e) { evalErr = e.message.split('\n')[0]; break; }
          collected.push(...(cards || []));
          nowCount = dedupeItems(collected).items.length;
          nowHeight = await page.evaluate(() => document.documentElement?.scrollHeight || document.body?.scrollHeight || 0).catch(() => { /* scrollHeight optional */ return prevHeight; });
          if (nowCount > prevCount || nowHeight > prevHeight) {
            // Brief settle if items just started arriving
            await page.waitForTimeout(200);
            try { cards = await page.evaluate(extractCards); collected.push(...(cards || [])); nowCount = dedupeItems(collected).items.length; } catch { /* keep prior batch */ }
            break;
          }
        }
        if (evalErr) { reason = `page evaluation failed: ${evalErr}`; break; }
        if (nowCount <= prevCount && nowHeight <= prevHeight) break;
        prevCount = nowCount;
        prevHeight = nowHeight;
        // Only a page that still grew gets here, in items or just in height (its new cards not drawn yet).
        if (s + 1 >= scrollCap && prevCount < itemCap) hitScrollCapGrowing = true;
      }
      perPage += dedupeItems(collected.slice(pageStart)).items.length;
      if (reason) break;
      const dedupedNow = dedupeItems(collected);
      if (dedupedNow.items.length >= itemCap) { reason = `reached max_items (${itemCap})`; break; }
      if (p + 1 >= pageCap) {
        const nextUrl = await page.evaluate(findNextLink).catch(() => { /* link check optional */ return ''; });
        if (nextUrl) reason = `reached max_pages (${pageCap}); more pages may remain`;
        else if (hitScrollCapGrowing) reason = `reached max_scrolls (${scrollCap}) while items were still loading`;
        else complete = true;
        break;
      }
      const nextUrl = await page.evaluate(findNextLink).catch(() => { /* link check optional */ return ''; });
      if (!nextUrl) {
        if (hitScrollCapGrowing) reason = `reached max_scrolls (${scrollCap}) while items were still loading`;
        else complete = true;
        break;
      }
      let target;
      try { target = new URL(nextUrl, u); } catch { reason = 'Invalid next-page URL.'; break; }
      target.hash = '';
      if (target.origin !== origin || !/^https?:$/.test(target.protocol) || target.username || target.password || /\b(?:delete|remove|logout|signout|submit|send|purchase|checkout|pay|confirm|book|reserve|order|buy|cancel|unsubscribe)\b/i.test(`${target.pathname} ${target.search}`)) {
        reason = 'Next link is not a proven read-only same-origin page.';
        break;
      }
      if (visited.has(target.href)) { reason = 'pagination URL cycle'; break; }
      this.checkAction();
      await this.open(target.href);
    }
    const { items } = dedupeItems(collected);
    const removed = Math.max(0, perPage - items.length);
    if (!items.length && complete) { complete = false; reason = 'no repeating cards were recognized, so the page may still hold items; use browser_read'; }
    return formatExtractedItems({ items: items.slice(0, itemCap), pages, scrolls, complete, reason, removed });
  }

  async type(ref, text, submit) {
    await this.waitForUser();
    const page = await this.getPage();
    const found = await this.resolveTarget(ref);
    if (!found) {
      if (this.lastAmbiguous?.length) {
        const list = await this.formatAmbiguous(this.lastAmbiguous);
        throw new Error(`Ambiguous target: multiple elements match. Candidates: ${list}. Call browser_type with the exact [ref] number.`);
      }
      throw new Error(`No element matching ${typeof ref === 'object' && ref ? JSON.stringify(ref) : `ref ${ref}`} is on the page now. Call browser_read(find="...") to refresh the element list.`);
    }
    const { loc } = found;
    const moved = found.note ? `Note: ${found.note}\n` : '';
    this.checkAction();
    const cannot = await this.notTypable(loc);
    if (cannot) throw new Error(`Nothing was typed: ${cannot}.`);
    const typeIsButton = this.lastTypeIsButton;
    const isSelect = await loc.evaluate((el) => el.tagName === 'SELECT');
    if (isSelect) {
      const index = await optionIndex(loc, String(text));
      this.checkAction();
      await loc.selectOption({ index }, { timeout: 5000 });
    }
    let how = '';
    // A date typed into a calendar widget: pick it in the calendar (see pickDate). Two hotel-chain
    // searches spent 20+ minutes clicking month arrows and counting day buttons (2026-10-24).
    const date = !isSelect && parseDateText(text);
    if (date && (await loc.evaluate((el) => (el.getAttribute('type') || '').toLowerCase() !== 'date').catch(() => false))) {
      const picked = await this.pickDate(loc, date).catch(() => '');
      if (picked) {
        if (submit) { this.checkAction(); await loc.press('Enter').catch(() => {}); await this.settle(this.page || page); }
        return `${moved}${picked}\n${await this.snapshot()}`;
      }
    }
    // A small number into something that isn't an editable box: a guest or room counter (setStepper).
    if (!isSelect && /^\d{1,2}$/.test(String(text).trim()) && (await loc.evaluate((el) => !(el.matches('input, textarea, [contenteditable="true"]') && !el.readOnly)).catch(() => false))) {
      const set = await this.setStepper(loc, Number(text)).catch(() => '');
      if (set) return `${moved}${set}\n${await this.snapshot()}`;
    }
    // A box that holds fewer characters than the text (maxlength): a phone number goes in as its digits alone,
    // which is what such a box wants. demoqa's Mobile box (10 characters) kept "615-555-01" of "615-555-0100",
    // and the agent asked the user about it instead of going on (act-p3's a-demo-form, 2026-11-08).
    const max = isSelect ? 0 : await loc.evaluate((el) => (el.maxLength > 0 ? el.maxLength : 0)).catch(() => 0);
    if (max && String(text).length > max) {
      const digits = String(text).replace(/\D/g, '');
      if (/^[\d\s().+-]+$/.test(String(text)) && digits.length >= 7 && digits.length <= max) {
        how += `Note: the box holds ${max} characters, so the number went in as its digits: ${digits}.\n`;
        text = digits;
      } else how += `Note: the box holds at most ${max} characters; it kept "${String(text).slice(0, max)}".\n`;
    }
    if (!isSelect) {
      try {
        this.checkAction();
        await loc.fill(text, { timeout: 5000 });
      } catch (fillErr) {
        if (typeIsButton) throw new Error('Nothing was typed: this is a button or link, not a text field; use browser_click.', { cause: fillErr });
        // Date pickers and custom widgets often reject fill() (read-only or covered inputs):
        // dismiss banners, focus by clicking, then type key by key like a person would.
        this.checkAction();
        await dismissConsent(this.page || page);
        try {
          this.checkAction();
          await loc.click({ timeout: 3000, force: true });
          this.checkAction();
          await (this.page || page).keyboard.press('Control+A');
          this.checkAction();
          await (this.page || page).keyboard.type(String(text), { delay: 20 });
          how += 'Note: the field did not accept text directly, so it was clicked and typed into key by key. For a date, type it as YYYY-MM-DD to have it picked in the calendar.\n';
        } catch (err) {
          throw new Error(`Could not type into element ${ref} (${err.message.split('\n')[0]}). It may be a read-only date picker or a custom widget: click it and use the options it shows, or set the value through the page's own controls.`);
        }
      }
    }
    // A number typed into a filter box (max price, min year, mileage) without Enter: a person's next click
    // leaves the box, and its "change" applies the filter. cars.com's max price box held "15000" and the
    // results never changed (h-cars-price, browse-hard-m1, 2026-11-06).
    if (!submit && !isSelect && /^\$?\s*[\d,.]+$/.test(String(text).trim())) {
      this.checkAction();
      await loc.evaluate((el) => { el.dispatchEvent(new Event('change', { bubbles: true })); el.blur?.(); }, null, { timeout: 2000 }).catch(() => {});
      await this.settle(this.page || page);
    }
    if (submit) {
      // A box that suggests as you type: the suggestion that is exactly the words typed is clicked, as a
      // person would (Enter before it came up sent census.gov's QuickFacts an empty search, browse-hard-6).
      const picked = isSelect ? '' : await this.pickSuggestion(loc, String(text)).catch(() => '');
      if (picked.startsWith('Picked')) { await this.settle(this.page || page); return `${moved}${how}${picked}\n${await this.snapshot()}`; }
      const before = (this.page || page).url();
      this.checkAction();
      await loc.press('Enter').catch(() => { this.checkAction(); return (this.page || page).keyboard.press('Enter'); });
      await this.settle(this.page || page);
      how += picked;
      // Enter that didn't search, in a search box: its own search button is pressed, as a person would.
      // npmjs.com's box kept its suggestion list open and Enter did nothing; b-npm then read the results
      // with fetch_url, which has no links, and its package links counted as made up (browse-p2, 2026-11-07).
      // Only search boxes: a form's submit button elsewhere can place an order (that asks first, by click).
      if (!isSelect && (this.page || page).url() === before) {
        // Only inside a real search form (a <form> or role="search" whose own words say search), and only a
        // button labeled for searching: a "Book now" button next to a search box was clicked as its submit
        // button, without the approval a booking click gets (found by Codex's review, 2026-11-08).
        this.checkAction();
        const pressed = await loc.evaluate((el) => {
          const form = el.form || el.closest('form, [role="search"]');
          if (!form) return '';
          const words = `${el.type || ''} ${el.name || ''} ${el.id || ''} ${el.placeholder || ''} ${el.getAttribute('aria-label') || ''} ${form.getAttribute('action') || ''} ${form.getAttribute('role') || ''} ${form.getAttribute('aria-label') || ''}`;
          if (!/\bsearch\b|^q$|\bq\b|query|keyword/i.test(words)) return '';
          const label = (b) => `${b.innerText || ''} ${b.value || ''} ${b.getAttribute('aria-label') || ''} ${b.title || ''}`;
          const COMMIT = /\b(book|buy|order|pay|purchase|checkout|check out|reserve|subscribe|sign ?(in|up)|log ?in|register|apply|submit|send|delete|remove|confirm|place)\b/i;
          const btn = [...form.querySelectorAll('button, input[type="submit"], [role="button"]')].find((b) => b !== el && b.offsetParent && !COMMIT.test(label(b)) && (/\bsearch\b|\bgo\b|\bfind\b/i.test(label(b)) || (/^\s*$/.test(label(b).replace(/[^\w]/g, '')) && /submit/i.test(b.type || ''))));
          if (btn) { btn.click(); return 'button'; }
          return '';
        }, null, { timeout: 3000 }).catch(() => '');
        if (pressed) {
          await (this.page || page).waitForURL((u) => String(u) !== before, { timeout: 4000 }).catch(() => {});
          await this.settle(this.page || page);
          if ((this.page || page).url() !== before) how += 'Note: Enter didn\'t search, so the box\'s own search button was pressed.\n';
        }
      }
    } else this.formFilledAt = Date.now(); // keep the filled form open for the user (see closeIdleBrowsers)
    return `${moved}${how}${await this.snapshot()}`;
  }

  // Suggestions a box showed for the words typed. One that is exactly those words (case, commas and spaces
  // aside) is clicked: "Picked ...". Otherwise a note naming them, or '' when there were none. Typed key by
  // key once when fill() alone brought none up (widgets that listen for keys).
  async pickSuggestion(loc, text) {
    const page = this.page;
    const OPTIONS = '[role="listbox"] [role="option"], ul.ui-autocomplete li, .autocomplete-suggestion, .tt-suggestion, [class*="suggest" i] li, [class*="autocomplete" i] li, [id*="suggest" i] li';
    const visible = async () => (await page.locator(OPTIONS).evaluateAll((els) => els.filter((e) => e.offsetParent && e.getBoundingClientRect().height > 0).map((e) => e.innerText.trim()).filter(Boolean).slice(0, 12)).catch(() => []));
    // A box that says it suggests (ARIA, or a class like jQuery UI's "ui-autocomplete-input" on census.gov)
    // gets up to 3 seconds for its list: on a busy machine QuickFacts' list came after the 0.8 used for
    // other boxes, Enter searched the box's own words, and Sumner County was never added (browse-hard-8).
    const suggests = await loc.evaluate((el) => !!(el.getAttribute('aria-autocomplete') || el.getAttribute('role') === 'combobox' || el.getAttribute('list') || el.getAttribute('aria-controls') || el.getAttribute('aria-owns'))
      || /autocomplete|typeahead|suggest/i.test(String(el.className || ''))).catch(() => false);
    const waitFor = async (ms) => {
      let list = [];
      for (const end = Date.now() + ms; !(list = await visible()).length && Date.now() < end;) await page.waitForTimeout(250);
      return list;
    };
    await page.waitForTimeout(800);
    let shown = await visible();
    if (!shown.length && suggests) shown = await waitFor(2200);
    if (!shown.length && suggests) {
      this.checkAction();
      await loc.fill('');
      this.checkAction();
      await loc.pressSequentially(text, { delay: 40 });
      shown = await waitFor(3000);
    }
    if (!shown.length) return '';
    const norm = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
    const i = shown.findIndex((s) => norm(s.split('\n')[0]) === norm(text));
    if (i >= 0) {
      const target = shown[i];
      this.checkAction();
      await page.locator(OPTIONS).filter({ hasText: target.split('\n')[0] }).first().click({ timeout: 3000 });
      return `Picked the box's suggestion "${target.split('\n')[0]}".`;
    }
    return `Note: the box suggested ${shown.slice(0, 5).map((s) => `"${s.split('\n')[0]}"`).join(', ')} as you typed; if Enter didn't search, type one of them exactly to pick it.\n`;
  }

  // Attaches a file to a file field. Upload fields are usually hidden behind an "Attach" button (so
  // they aren't in the element list), and clicking that button opens a file dialog the agent can't
  // use. With several fields, `field` picks the one whose surrounding text has those words
  // ("resume", "cover letter").
  async upload(filePath, field = '') {
    await this.waitForUser();
    const page = await this.getPage();
    const inputs = page.locator('input[type=file]');
    const n = await inputs.count();
    if (!n) throw new Error('This page has no file upload field. Open the form step that asks for the file first.');
    let idx = 0;
    if (n > 1 && field) {
      const near = await inputs.evaluateAll((els) => els.map((el) => {
        let text = `${el.getAttribute('aria-label') || ''} ${el.name || ''} ${el.id || ''} ${[...(el.labels || [])].map((l) => l.innerText).join(' ')}`;
        // The nearest text before the box (its heading), not a container's text: one container
        // naming both "Résumé" and "Cover letter" put the cover letter in Aerwave's résumé box.
        const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
        walker.currentNode = el;
        let before = '';
        while (before.length < 300 && walker.previousNode()) {
          const t = (walker.currentNode.textContent || '').replace(/\s+/g, ' ').trim();
          if (!t || /\.(docx?|pdf|rtf|txt|odt)\b/i.test(t)) continue;
          before = `${t} ${before}`;
          const all = [...before.matchAll(/r[eé]sum[eé]|curriculum vitae|\bcv\b|cover letter|photo|transcript|portfolio|writing sample/gi)];
          if (all.length) { text += ` ${all.at(-1)[0]}`; break; }
        }
        return text.toLowerCase().replace(/é/g, 'e');
      }));
      const words = String(field).toLowerCase().replace(/é/g, 'e').split(/\W+/).filter((w) => w.length > 2);
      const hit = near.findIndex((t) => words.every((w) => t.includes(w)));
      const loose = near.findIndex((t) => words.some((w) => t.includes(w)));
      idx = hit >= 0 ? hit : Math.max(0, loose);
    }
    this.checkAction();
    await inputs.nth(idx).setInputFiles(filePath);
    this.formFilledAt = Date.now();
    await this.settle(page);
    return `Attached ${path.basename(filePath)} to upload field ${idx + 1} of ${n}.\n${typeof this.uploadState === 'function' ? uploadReport(await this.uploadState().catch(() => [])) : ''}\n${await this.snapshot()}`;
  }

  // The visible tables on the current page, as cell texts per row: <table>s and the ARIA grids banks
  // build from divs (role="row" with role="cell"/"gridcell"/"columnheader"). Read-only.
  async pageTables({dataOnly=false}={}) {
    const page = await this.getPage();
    return page.evaluate((dataOnly) => {
      const visible = (el) => el.getClientRects().length > 0;
      const cell = (c) => (c.innerText || '').replace(/\s+/g, ' ').trim();
      const tables = [...document.querySelectorAll('table')].filter((t) => visible(t) && !t.parentElement?.closest('table')).map((t) => [...t.rows].filter(r=>!dataOnly||!r.closest('tfoot')).map((r) => [...r.cells].map(cell)));
      for (const g of document.querySelectorAll('[role="table"], [role="grid"], [role="treegrid"]')) {
        if (!visible(g) || g.closest('table')) continue;
        tables.push([...g.querySelectorAll('[role="row"]')].map((r) => [...r.querySelectorAll('[role="cell"], [role="gridcell"], [role="columnheader"], [role="rowheader"]')].map(cell)));
      }
      return tables.filter((t) => t.length > 1);
    },dataOnly).catch(() => []);
  }

  // What each upload box on the page holds now: [{ label, file }]. The label is the nearest heading
  // before the box ("Resume", "Cover letter"); the file is the one the browser holds for it, or the
  // file name the page shows right after it (sites that swap the box out once a file is attached).
  // On one application the cover letter went into the résumé box three times while every reply said
  // "Attached" (2026-10-19): the user had to spot it.
  async uploadState() {
    const page = await this.getPage();
    return page.locator('input[type=file]').evaluateAll((els) => els.map((el) => {
      const kind = /r[eé]sum[eé]|curriculum vitae|\bcv\b|cover letter|photo|transcript|portfolio|writing sample/gi;
      const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      walker.currentNode = el;
      let before = ''; let label = '';
      while (before.length < 300 && walker.previousNode()) {
        const t = (walker.currentNode.textContent || '').replace(/\s+/g, ' ').trim();
        if (!t || /\.(docx?|pdf|rtf|txt|odt)\b/i.test(t)) continue;
        before = `${t} ${before}`;
        const all = [...before.matchAll(kind)];
        if (all.length) { label = all.at(-1)[0]; break; }
      }
      label ||= `${el.getAttribute('aria-label') || ''} ${el.name || ''} ${el.id || ''}`.trim() || 'upload';
      let file = el.files?.[0]?.name || '';
      if (!file) {
        const after = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
        after.currentNode = el;
        for (let i = 0; i < 12 && after.nextNode(); i++) {
          const t = (after.currentNode.textContent || '').trim();
          if (kind.test(t) && !/\.(docx?|pdf|rtf|txt|odt)\b/i.test(t)) break; // the next box's heading
          const m = t.match(/[\w ().'-]+\.(docx?|pdf|rtf|txt|odt)\b/i);
          if (m) { file = m[0].trim(); break; }
        }
      }
      return { label: label.replace(/\s+/g, ' ').trim(), file };
    })).catch(() => []);
  }

  async scroll(direction) {
    await this.waitForUser();
    const page = await this.getPage();
    const dy = { up: -0.8, down: 0.8, top: -1e6, bottom: 1e6 }[direction] ?? 0.8;
    this.checkAction();
    await page.evaluate((d) => window.scrollBy(0, Math.abs(d) > 10 ? d : d * innerHeight), dy);
    await page.waitForTimeout(400);
    return this.snapshot();
  }

  async back() {
    await this.waitForUser();
    const page = await this.getPage();
    this.checkAction();
    const before = page.url();
    let late = '';
    try { await page.goBack({ waitUntil: 'domcontentloaded', timeout: 15000 }); }
    catch (err) {
      // 2026-11-09: Target/PyPI reached the prior URL but never finished loading. Read and verify
      // that destination instead of reporting a failed back and making the agent navigate again.
      if (!/Timeout/i.test(err.name || '') && !/Timeout \d+ms exceeded/i.test(err.message || '')) throw err;
      if (!page.url() || page.url() === before || page.isClosed()) throw err;
      late = 'Note: back navigation reached this URL before its load wait timed out. The current page was read below.\n';
    }
    await this.settle(page);
    return late + await this.snapshot();
  }

  // Loads a URL in a throwaway tab and returns its rendered text. A bot wall or a load failure is
  // retried in the other kinds of browser; the one that works is remembered for that site.
  // find: the page's passages that best match it instead of a 5,000-character slice (search.js).
  async readUrl(url, offset = 0, maxChars = 5000, find = '') {
    if (!/^[a-z]+:/i.test(url)) url = `https://${url}`;
    // 2026-11-08: pagination reopened the whole page for each slice (six Google Store reads in one
    // goal run). Continue the same snapshot instead: consistent offsets, no repeat load or bot check.
    // Only positive offsets reuse it; offset=0 (including a focused verification) always reads live.
    this.readPages ||= new Map();
    const saved = this.readPages.get(url);
    if (Number(offset) > 0 && saved && Date.now() - saved.at < 120000) {
      const note = saved.note + `(Continuing the snapshot read at ${new Date(saved.at).toISOString()}; use offset=0 for a fresh read.)\n`;
      return this.formatRead(saved.url, saved.title, saved.text, offset, maxChars, note, find);
    }
    this.readPages.delete(url);
    // Optional Aerolith engine (settings browserEngine "aerolith", see aerolith.js): its clean page text first; any
    // failure, near-empty page or bot wall falls through to the built-in reader below, unchanged.
    try {
      const { settings } = await import('./llm.js');
      if (settings.browserEngine === 'aerolith') {
        const { aerolithRead } = await import('./aerolith.js');
        const page = await aerolithRead(url, settings);
        if (page) {
          this.readPages.set(url, { ...page, note: '', at: Date.now() });
          if (this.readPages.size > 8) this.readPages.delete(this.readPages.keys().next().value);
          return this.formatRead(page.url, page.title, page.text, offset, maxChars, '', find);
        }
      }
    } catch { /* the built-in reader below */ }
    // Structured RSS/Atom/JSON feeds don't need a browser launch: fetch directly first.
    if (isStructuredUrl(url)) {
      const plain = await plainFetch(url).catch(() => { /* fall back to browser */ return null; });
      if (plain && plain.status < 400 && plain.text && !detectBlock(plain.title, plain.text)) {
        this.readPages.set(url, { ...plain, note: '', at: Date.now() });
        if (this.readPages.size > 8) this.readPages.delete(this.readPages.keys().next().value);
        return this.formatRead(plain.url, plain.title, plain.text, offset, maxChars, '', find);
      }
    }
    // HTTP-first fast path for normal public web pages when the domain isn't known to require JS.
    // Preserves Playwright-only paths when tests override withTab or hit local fixtures unless httpFirst === true.
    const host = hostKey(url);
    const tryHttpFirst = /^https?:\/\//i.test(url)
      && this.httpFirst !== false
      && (this.httpFirst === true || (this.withTab === AgentBrowser.prototype.withTab && !/^(127\.0\.0\.1|localhost)$/i.test(host)))
      && domainTransport(host) !== 'browser'
      && !isConnectedSite(host);
    if (tryHttpFirst) {
      const tHttp = Date.now();
      const learned = domainTransport(host);
      const plain = await domainSlot(host, () => plainFetch(url, { preferImpit: learned === 'impit' })).catch(() => { /* fall back to API/browser */ return null; });
      if (plain && (plain.status === 404 || plain.status === 410) && !plain.spaShell && !isExplicitBlock(plain.title, plain.text)) {
        throw new Error(`${host}: HTTP ${plain.status} Not Found.`);
      }
      if (plain && plain.status < 400 && !plain.spaShell && plain.text && plain.text.length >= 250 && !detectBlock(plain.title, plain.text) && !needsJsBrowser(plain.text) && !pricePending(plain.text)) {
        recordTransport(host, plain.via === 'impit' ? 'impit' : 'http', { ms: Date.now() - tHttp });
        this.readPages.set(url, { ...plain, note: '', at: Date.now() });
        if (this.readPages.size > 8) this.readPages.delete(this.readPages.keys().next().value);
        return this.formatRead(plain.url, plain.title, plain.text, offset, maxChars, '', find);
      }
      // Plain HTTP hit a JS SPA or bot wall: try Exa /contents or Tavily /extract (~400ms) before launching Chrome.
      const apiPage = await extractPageViaApi(url).catch(() => { /* api extraction fallback optional */ return null; });
      if (apiPage && apiPage.text && apiPage.text.length >= 250 && !detectBlock(apiPage.title, apiPage.text) && !pricePending(apiPage.text)) {
        const note = `(Read via ${apiPage.via === 'exa_contents' ? 'Exa contents' : 'Tavily extract'} because plain HTTP could not render ${host})\n`;
        this.readPages.set(url, { url: apiPage.url, title: apiPage.title, text: apiPage.text, note, at: Date.now() });
        if (this.readPages.size > 8) this.readPages.delete(this.readPages.keys().next().value);
        return this.formatRead(apiPage.url, apiPage.title, apiPage.text, offset, maxChars, note, find);
      }
    }
    let lastErr;
    const deadline = Date.now() + 50000;
    for (const kind of kindsFor(url, this.mode)) {
      if (lastErr && deadline - Date.now() < 8000) break;
      try {
        let page;
        const tBrowser = Date.now();
        const out = await this.readOnce(url, offset, maxChars, kind, find, (p) => { page = p; }, { deadline });
        if (tryHttpFirst && host) recordTransport(host, 'browser', { ms: Date.now() - tBrowser });
        // Remember only a successful completed read, bounded in size and count, never a bot wall.
        if (page && page.text.length <= 200000) {
          this.readPages.set(url, { ...page, at: Date.now() });
          if (this.readPages.size > 8) this.readPages.delete(this.readPages.keys().next().value);
        }
        siteKind.set(hostKey(url), kind);
        return out;
      } catch (err) {
        lastErr = err;
        if (!isBlockError(err)) throw err;
        // A browser that can't start isn't a site block: trying the next kinds cost 60 s each, and three
        // Steam reads hit the 180 s tool limit while Steam answered a plain request in 0.9 s
        // (2026-11-12, with a 50 GB model holding most of the RAM). Read it with a plain request now.
        if (BROWSER_START_FAILED.test(err.message)) {
          console.error(`[browser] ${kind} could not start for ${hostKey(url)}: ${err.message.split('\n')[0]}`);
          return this.readPlain(url, offset, maxChars, find, err);
        }
      }
    }
    if (!lastErr) return this.readPlain(url, offset, maxChars, find, new Error('No browser could start.'));
    throw lastErr;
  }

  // The page with a plain HTTP request, when no browser could start. A bot wall or JS-only shell still counts as blocked.
  async readPlain(url, offset, maxChars, find, cause) {
    const plain = await plainFetch(url).catch(() => { /* network failure handled below */ return null; });
    if (!plain || plain.status >= 400) throw new Error(`${cause.message.split('\n')[0]}${plain ? ` (plain request: HTTP ${plain.status})` : ''}`);
    const blocked = detectBlock(plain.title, plain.text);
    if (blocked) throw new Error(`${new URL(url).hostname}: ${blocked}. This site blocks automated access; use other sources.`);
    if (needsJsBrowser(plain.text)) throw new Error(`${new URL(url).hostname}: page requires JavaScript to render (plain HTTP returned a blank JS shell).`);
    return this.formatRead(plain.url, plain.title, plain.text, offset, maxChars, '(read with a plain request because the browser could not start)\n', find);
  }

  readOnce(url, offset, maxChars, kind, find = '', remember = null, { deadline = Date.now() + 45000 } = {}) {
    const remaining = () => Math.max(0, deadline - Date.now());
    const finish = (url, title, text, note = '') => {
      remember?.({ url, title, text, note });
      return this.formatRead(url, title, text, offset, maxChars, note, find);
    };
    return this.withTab(async (tab) => {
      await blockHeavyAssets(tab);
      const captured = [];
      const onRes = async (res) => {
        try {
          const resUrl = res.url();
          if (!['xhr', 'fetch'].includes(res.request().resourceType()) || res.status() !== 200 || PRIVATE_URL.test(resUrl)) return;
          if (!/json/i.test(res.headers()['content-type'] || '') || Number(res.headers()['content-length'] || 0) > 3e6) return;
          const lists = recordsIn(await res.json());
          if (!lists.length) return;
          const u = new URL(resUrl);
          for (const l of lists) {
            captured.push({ ...l, source: `${u.hostname}${u.pathname}`.slice(0, 100) });
            if (captured.length >= 12) break;
          }
        } catch { /* ignore non-JSON or detached responses */ }
      };
      tab.on?.('response', onRes);
      try {
        const reader = readability();
        const grab = () => (reader ? tab.evaluate(reader).catch(() => {}) : Promise.resolve()).then(() => tab.evaluate(() => {
          // Prefer the main content region over navigation chrome when the page marks one up. Wikipedia's
          // <main> starts with its toolbar ("Article Talk Read Edit View history Tools Appearance…").
          const main = document.querySelector('#mw-content-text') || document.querySelector('main, [role=main], article, #content');
          const source = main && main.innerText.length > 500 ? main : document.body;
          // No main region marked: an article page reads as the article Readability finds (only when it
          // judges the page an article, so result lists and shops keep their whole text).
          let article = '';
          if (source === document.body && window.__asReaderable?.(document)) {
            try { article = (new window.__asReadability(document.cloneNode(true)).parse()?.textContent || '').replace(/[ \t]+/g, ' ').replace(/\n\s*\n+/g, '\n\n').trim(); } catch { article = ''; }
            if (article.length < 500) article = '';
          }
          // Visible tables are read cell by cell (Node writes them with tableText): each is swapped for
          // a marker while the text is read, then put back.
          const tables = [];
          const swaps = [...(source?.querySelectorAll('table') || [])].filter((t) => !t.parentElement?.closest('table') && t.getClientRects().length).map((t) => {
            tables.push([...t.rows].map((r) => [...r.cells].map((c) => c.innerText)));
            const mark = document.createElement('div');
            mark.textContent = `⁣T${tables.length - 1}⁣`;
            t.replaceWith(mark);
            return [mark, t];
          });
          // Temporarily suppress invisible CSS prompt-injection traps (opacity:0, font-size:0, visibility:hidden,
          // off-screen left/top) before reading innerText, keeping Amazon/store .a-offscreen price tags intact.
          const hiddenRestores = [];
          const isTrappedHidden = (el) => {
            try {
              const cls = typeof el.className === 'string' ? el.className : '';
              if (/\ba-offscreen\b/.test(cls)) return false;
              const cs = getComputedStyle(el);
              if (cs.display === 'none') return false;
              if (cs.opacity === '0' || parseFloat(cs.fontSize) === 0 || cs.visibility === 'hidden') return true;
              if (/^(?:fixed|absolute)$/.test(cs.position)) {
                const r = el.getBoundingClientRect();
                if (r.right < -100 || r.bottom < -100) return true;
              }
            } catch { /* ignore detached node */ }
            return false;
          };
          for (const el of [...(source?.querySelectorAll('*') || [])].slice(0, 4000)) {
            const tag = el.tagName;
            if (tag === 'SCRIPT' || tag === 'STYLE' || tag === 'NOSCRIPT' || tag === 'TEMPLATE') continue;
            if (isTrappedHidden(el)) {
              hiddenRestores.push([el, el.style.getPropertyValue('display'), el.style.getPropertyPriority('display')]);
              el.style.setProperty('display', 'none', 'important');
            }
          }
          let rawInnerText = '';
          try {
            rawInnerText = article || (source?.innerText || '').replace(/[ \t]+/g, ' ').replace(/\n\s*\n+/g, '\n\n').trim();
          } finally {
            for (const [el, prevVal, prevPrio] of hiddenRestores) {
              if (prevVal) el.style.setProperty('display', prevVal, prevPrio);
              else el.style.removeProperty('display');
            }
          }
          // Pierce open Shadow DOM trees & accessible same-origin iframes (skipping hidden elements inside shadow roots).
          const extraParts = [];
          let shadowCount = 0;
          let extraChars = 0;
          const walkShadow = (root, depth) => {
            if (depth > 5 || shadowCount >= 80 || extraChars >= 12000 || !root?.querySelectorAll) return;
            for (const el of [...root.querySelectorAll('*')].slice(0, 1200)) {
              if (shadowCount >= 80 || extraChars >= 12000) break;
              if (el.shadowRoot) {
                shadowCount++;
                const visibleShadowText = (sr) => {
                  let out = '';
                  const w = document.createTreeWalker(sr, NodeFilter.SHOW_TEXT);
                  while (w.nextNode()) {
                    const tn = w.currentNode;
                    const pe = tn.parentElement;
                    if (!pe || /^(?:SCRIPT|STYLE|NOSCRIPT|TEMPLATE)$/i.test(pe.tagName)) continue;
                    const cs = getComputedStyle(pe);
                    if (cs.display === 'none' || cs.visibility === 'hidden' || cs.opacity === '0' || parseFloat(cs.fontSize) === 0) continue;
                    const chunk = (tn.textContent || '').replace(/\s+/g, ' ').trim();
                    if (chunk) out += (out ? ' ' : '') + chunk;
                  }
                  return out.trim();
                };
                const st = visibleShadowText(el.shadowRoot);
                if (st.length >= 20 && !rawInnerText.includes(st.slice(0, 40))) {
                  extraParts.push(st);
                  extraChars += st.length;
                }
                walkShadow(el.shadowRoot, depth + 1);
              }
            }
          };
          walkShadow(document.body || source, 0);
          for (const ifr of [...document.querySelectorAll('iframe')].slice(0, 5)) {
            if (extraChars >= 12000) break;
            try {
              const it = (ifr.contentDocument?.body?.innerText || '').replace(/[ \t]+/g, ' ').replace(/\n\s*\n+/g, '\n\n').trim();
              if (it.length >= 20 && !rawInnerText.includes(it.slice(0, 40))) {
                extraParts.push(it.slice(0, 4000));
                extraChars += it.length;
              }
            } catch { /* cross-origin iframe handled below via tab.frames() */ }
          }
          const text = extraParts.length ? `${rawInnerText}\n\n${extraParts.join('\n\n')}`.trim() : rawInnerText;
          for (const [mark, t] of swaps) mark.replaceWith(t);
          if (article) tables.length = 0;
          const ld = [...document.querySelectorAll('script[type="application/ld+json"]')].slice(0, 20).map((s) => s.textContent || '');
          // Stores without structured data still mark the price: product meta tags, microdata, and the
          // big stores' own price boxes (Amazon's buy box, Target's and Walmart's price elements).
          let shown = '';
          for (const s of ['meta[property="product:price:amount"]', 'meta[property="og:price:amount"]', '[itemprop="price"]', '#corePriceDisplay_desktop_feature_div .a-offscreen', '#corePrice_feature_div .a-offscreen', '.priceToPay .a-offscreen', '[data-test="product-price"]', '[data-testid="price-wrap"] [itemprop="price"]', '[data-seo-id="hero-price"]']) {
            const el = document.querySelector(s);
            const t = (el?.getAttribute('content') || el?.textContent || '').trim();
            if (/\d/.test(t) && t.length < 40) { shown = t; break; }
          }
          const named = document.querySelector('meta[property="og:title"]')?.getAttribute('content') || document.querySelector('h1')?.textContent || document.title;
          const links = [...document.querySelectorAll('a[href]')].slice(0, 600).map((a) => ({ text: (a.innerText || a.getAttribute('aria-label') || a.title || '').trim(), href: a.href }));
          const variantHtml = [...document.querySelectorAll('script[type="application/json"], [data-product_variations]')].slice(0, 12).map((el) => el.outerHTML).join('\n').slice(0, 300000);
          return { title: document.title, text, tables, ld, links, variantHtml, shown: shown ? { price: shown, name: String(named).trim().slice(0, 160) } : null };
        })).then(({ title, text, tables, ld, shown, links, variantHtml }) => {
          const parsedLd = parseLd(ld);
          const vBlock = formatVariantSummary(extractProductVariants(`${variantHtml}\n${ld.map((s) => `<script type="application/ld+json">${s}</script>`).join('\n')}`));
          return { title, text: pageFacts(withShownPrice(parsedLd, shown)) + vBlock + text.replace(/⁣T(\d+)⁣/g, (_, i) => `\n${tableText(tables[i])}\n`).replace(/\n\s*\n+/g, '\n\n').trim() + usefulLinks(links) };
        });

        let navStatus = 0;
        let navTimedOut = false;
        try {
          const navRes = await tab.goto(url, { waitUntil: 'domcontentloaded', timeout: Math.max(4000, Math.min(20000, remaining())) });
          navStatus = navRes?.status?.() || 0;
        } catch (e) {
          if (isTimeoutError(e) && /^https?:/i.test(tab.url?.() || '')) {
            const partial = await grab().catch(() => { /* partial read best-effort */ return null; });
            if (partial && partial.text && partial.text.replace(/\s+/g, ' ').trim().length >= 120 && !detectBlock(partial.title, partial.text)) {
              navTimedOut = true;
              return finish(tab.url(), partial.title, partial.text, '(partial read: page load timed out before finishing)\n');
            }
          }
          // Some sites reject the headless browser outright (e.g. ERR_HTTP2_PROTOCOL_ERROR); a plain request may still work.
          const plain = await plainFetch(url).catch(() => { /* network failure handled below */ return null; });
          if (!plain || plain.status >= 400) throw new Error(`${e.message.split('\n')[0]}${plain ? ` (plain request: HTTP ${plain.status})` : ''}`);
          const blocked = detectBlock(plain.title, plain.text, plain.status);
          if (blocked) throw new Error(`${new URL(url).hostname}: ${blocked}. This site blocks automated access; use other sources.`);
          if (needsJsBrowser(plain.text)) throw new Error(`${new URL(url).hostname}: page requires JavaScript to render and the browser could not load it.`);
          return finish(plain.url, plain.title, plain.text, '(read with a plain request because the browser could not load this page)\n');
        }
        await tab.waitForLoadState('networkidle', { timeout: 3000 }).catch(() => { /* networkidle optional */ });
        await this.waitOutCheck(tab);
        await waitForHydration(tab, 2000);
        await dismissConsent(tab);
        this.saveState();
        if (find) await openMatchingSections(tab, find);
        let { title, text } = await grab();
        // Fast-fail explicit bot walls or hard 403/404/410/429/503 instead of stalling 15s waiting for page growth;
        // slow SPAs without explicit block banners still wait normally.
        const skipStabilityWait = navTimedOut || isExplicitBlock(title, text) || navStatus === 403 || navStatus === 404 || navStatus === 410 || navStatus === 429 || navStatus === 503;
        // Search-result pages (cars, hotels, shops) often fill in results seconds after loading: a
        // Kayak car search read 679 characters at first. While a short page keeps growing, wait for it.
        for (let i = 0, stable = 0; !skipStabilityWait && i < 10 && text.length < 4000 && stable < 2 && remaining() > 4000; i++) {
          await tab.waitForTimeout(1500);
          const next = await grab();
          stable = next.text.length === text.length ? stable + 1 : 0;
          ({ title, text } = next);
        }
        // Prices that fill in late, on a page of any length.
        for (let i = 0; !skipStabilityWait && i < 6 && pricePending(text) && remaining() > 4000; i++) {
          await tab.waitForTimeout(1500);
          ({ title, text } = await grab());
        }
        let blocked = detectBlock(title, text, navStatus);
        if (blocked && remaining() >= 12000 && await warmUp(tab, url).catch(() => false)) {
          ({ title, text } = await grab());
          blocked = detectBlock(title, text);
        }
        if (blocked) throw new Error(`${new URL(tab.url()).hostname}: ${blocked}. This site blocks automated access; use other sources.`);
        // Extract visible text from cross-origin child frames (e.g. embedded job boards), skipping ads and CAPTCHAs.
        if (typeof tab.frames === 'function') {
          const mainFrame = tab.mainFrame?.();
          const frameChunks = [];
          let frameBudget = 6000;
          for (const f of tab.frames()) {
            if (frameChunks.length >= 3 || frameBudget <= 0) break;
            if (f === mainFrame) continue;
            const fUrl = String(f.url?.() || '');
            if (!fUrl || fUrl === 'about:blank' || AD_RE.test(fUrl) || /recaptcha|hcaptcha|turnstile|challenges\.cloudflare/i.test(fUrl)) continue;
            try {
              const fText = (await f.evaluate(() => (document.body?.innerText || '').replace(/[ \t]+/g, ' ').replace(/\n\s*\n+/g, '\n\n').trim()).catch(() => '')).slice(0, frameBudget);
              if (fText.length >= 40 && !text.includes(fText.slice(0, 40))) {
                frameChunks.push(fText);
                frameBudget -= fText.length;
              }
            } catch { /* detached frame */ }
          }
          if (frameChunks.length) text = `${text.trimEnd()}\n\n${frameChunks.join('\n\n')}`;
        }
        text = appendCapturedJson(text, captured);
        return finish(tab.url(), title, text);
      } finally {
        tab.off?.('response', onRes);
      }
    }, kind);
  }

  // Loads a results page in a background tab and runs `fn(arg)` in it until it returns
  // { items: [...] } with items (results pages fill in seconds after loading) or `waitMs` passes.
  // `scroll` loads more results first. Bot walls are retried in the other kinds of browser.
  async extract(url, fn, arg, { waitMs = 20000, scroll = false, maxTotalMs = 35000 } = {}) {
    let lastErr;
    const deadline = Date.now() + maxTotalMs;
    const remaining = () => Math.max(0, deadline - Date.now());
    for (const kind of kindsFor(url, this.mode)) {
      if (lastErr && remaining() < 8000) break;
      try {
        const out = await this.withTab(async (tab) => {
          await blockHeavyAssets(tab);
          let timedOut = false;
          let navStatus = 0;
          try {
            const navRes = await tab.goto(url, { waitUntil: 'domcontentloaded', timeout: Math.max(4000, Math.min(20000, remaining())) });
            navStatus = navRes?.status?.() || 0;
          } catch (e) {
            if (!isTimeoutError(e)) throw e;
            timedOut = true;
          }
          if (!timedOut) await this.waitOutCheck(tab);
          let res = null;
          const poll = async () => {
            const cap = Math.min(waitMs, Math.max(2000, remaining()));
            for (const t0 = Date.now(); Date.now() - t0 < cap;) {
              res = await tab.evaluate(fn, arg).catch(() => null);
              if (res?.items?.length) break;
              await tab.waitForTimeout(1500);
            }
          };
          await poll();
          // No results behind a bot check: the warm-up try (warmUp), then look again.
          if (!res?.items?.length && remaining() >= 12000
            && detectBlock(await tab.title().catch(() => { /* title optional */ return ''; }), await tab.evaluate(() => document.body?.innerText || '').catch(() => { /* body read optional */ return ''; }), navStatus)
            && await warmUp(tab, url).catch(() => { /* warm-up best-effort */ return false; })) await poll();
          if (res?.items?.length) {
            // Prices keep arriving for a few seconds after the first results show.
            if (scroll) for (let i = 0; i < 3 && remaining() > 3000; i++) { await tab.mouse.wheel(0, 2500); await tab.waitForTimeout(1200); }
            if (remaining() > 2500) await tab.waitForTimeout(2000);
            res = (await tab.evaluate(fn, arg).catch(() => null)) || res;
            if (timedOut) res = { ...res, partial: true };
          } else {
            const blocked = detectBlock(await tab.title().catch(() => ''), await tab.evaluate(() => document.body?.innerText || '').catch(() => ''), navStatus);
            if (blocked) throw new Error(`${new URL(url).hostname}: ${blocked}. This site blocks automated access.`);
            if (timedOut) return { items: [], partial: true, error: 'page load timed out before results appeared' };
          }
          this.saveState();
          return res || { items: [] };
        }, kind);
        siteKind.set(hostKey(url), kind);
        return out;
      } catch (err) {
        lastErr = err;
        if (!isBlockError(err)) throw err;
      }
    }
    throw lastErr || new Error('No browser could start.');
  }

  formatRead(url, title, text, offset, maxChars, note = '', find = '') {
    text = withoutPendingPrice(text);
    // The rows of the day the user asked about stand first (pageday.js), whatever part of the page is shown.
    const day = Number(offset) ? '' : dayNote(text, this.askedRequest?.() || ''), withDay = (out) => (day ? out.replace(/\nTitle: [^\n]*\n/, (t) => `${t}${day}`) : out);
    if (String(find || '').trim() && !Number(offset)) return withDay(focusedRead(url, title, text, String(find).trim(), note));
    const start = Math.max(0, Number(offset) || 0);
    const end = start + maxChars;
    const more = text.length > end ? `\n\n[${text.length - end} more characters. Call fetch_url again with offset=${end} to continue.]` : '';
    return withDay(`${note}URL: ${url}\nTitle: ${title}\nCharacters ${start}-${Math.min(end, text.length)} of ${text.length}\n\n${text.slice(start, end)}${more}`);
  }

  // Fallback search (see search.js). Returns [{ title, url, snippet }] or a message string.
  // Startpage (Google's results without tracking) in the agent's browser: the fallback when the free
  // engines are rate-limited. After a night of tests, Google, DuckDuckGo, Brave and Qwant refused
  // Ruvo's searches and Bing matched only a query's first word, while Startpage found every
  // failing query's answer (2026-10-20). Its own click-tracking links are dropped (the same pages
  // also come as plain links). [] when it shows no results (a check page, a block).
  async searchStartpage(query) {
    return this.withTab(async (tab) => {
      await tab.goto(`https://www.startpage.com/do/search?q=${encodeURIComponent(query)}`, { timeout: 20000, waitUntil: 'domcontentloaded' });
      await tab.waitForSelector('.result', { timeout: 8000 }).catch(() => {});
      return tab.evaluate(() => [...document.querySelectorAll('.result')].map((r) => ({
        title: r.querySelector('a.result-title h2, .wgl-title, h2, h3')?.innerText.trim(),
        url: r.querySelector('a.result-title, a.result-link, a[href^="http"]')?.href,
        snippet: r.querySelector('p.description, .description, p')?.innerText.trim(),
      })).filter((r) => r.title && r.url && !/^https?:\/\/(www\.)?startpage\.com\//.test(r.url)));
    });
  }

  async searchBing(query) {
    return this.withTab(async (tab) => {
      await tab.goto(`https://www.bing.com/search?adlt=strict&q=${encodeURIComponent(query)}`, { timeout: 20000 });
      await tab.waitForSelector('li.b_algo', { timeout: 6000 }).catch(() => {});
      const results = await tab.evaluate(() =>
        [...document.querySelectorAll('li.b_algo')].map((r) => ({
          title: r.querySelector('h2 a')?.innerText.trim(),
          url: r.querySelector('h2 a')?.href,
          snippet: r.querySelector('.b_caption p, p')?.innerText.trim(),
        })).filter((r) => r.title && r.url),
      );
      if (!results.length) {
        const text = await tab.evaluate(() => document.body.innerText.slice(0, 300)).catch(() => '');
        return `No results found. Search page said: ${text.replace(/\s+/g, ' ')}`;
      }
      return results.map((r) => ({ ...r, url: unwrapBingUrl(r.url) }));
    });
  }

  // Downloads a URL with this agent's cookies (so files behind a sign-in done with "Take control"
  // work too). Returns { status, url, contentType, disposition, body: Buffer }.
  async download(url, maxBytes) {
    this.lastUsed = Date.now();
    await this.getPage();
    const res = await this.context.request.get(url, { timeout: 180000, maxRedirects: 10, failOnStatusCode: false });
    const size = Number(res.headers()['content-length'] || 0);
    if (size > maxBytes) { await res.dispose(); throw new Error(`The file is ${Math.round(size / 1048576)} MB; the limit is ${Math.round(maxBytes / 1048576)} MB.`); }
    const body = await res.body();
    const out = { status: res.status(), url: res.url(), contentType: res.headers()['content-type'] || '', disposition: res.headers()['content-disposition'] || '', body };
    await res.dispose();
    this.saveState();
    return out;
  }

  // forget: also delete the saved cookies and sign-ins (when the agent itself is deleted).
  // "Sign out" in the Browser panel: closes the browser without saving and deletes every sign-in
  // (cookies, site storage) this agent's browser kept. The next page opens signed out.
  // In the shared Agent profile this signs every agent out of every site (the profile is deleted).
  async signOut() {
    this.readPages?.clear();
    clearTimeout(this.saveTimer);
    this.userUntil = 0;
    await this.stopLive();
    if (this.onShared || this.wantsShared) {
      await wipeSharedProfile();
      for (const b of live) if (b.onShared) { b.readPages?.clear(); b.context = null; b.sharedCtx = null; b.page = null; b.ownPages.clear(); }
      return;
    }
    await this.context?.close().catch(() => {});
    await Promise.all(Object.values(this.side || {}).map((c) => c.close().catch(() => {})));
    this.side = {};
    this.context = null;
    this.page = null;
    if (this.stateFile) fs.rmSync(this.stateFile, { force: true });
  }

  async close({ forget = false } = {}) {
    this.readPages?.clear();
    clearTimeout(this.saveTimer);
    await this.stopLive();
    if (this.onShared) {
      // Its own tabs only: the Agent profile stays open for other agents (and keeps its sign-ins).
      await Promise.all([...this.ownPages].map((p) => p.close().catch(() => {})));
      this.ownPages.clear();
      this.context = null;
      this.sharedCtx = null;
      this.page = null;
      if (forget) { live.delete(this); if (this.stateFile) fs.rmSync(this.stateFile, { force: true }); }
      return;
    }
    // Save cookies right away (a pending debounced save would be lost with the context).
    if (!forget && this.context && this.stateFile) {
      fs.mkdirSync(STATE_DIR, { recursive: true });
      await this.context.storageState({ path: this.stateFile }).catch(() => {});
    }
    if (forget) live.delete(this);
    await this.context?.close().catch(() => {});
    await Promise.all(Object.values(this.side || {}).map((c) => c.close().catch(() => {})));
    this.side = {};
    this.context = null;
    this.page = null;
    if (forget && this.stateFile) fs.rmSync(this.stateFile, { force: true });
  }
}
