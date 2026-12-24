// 2026-11-08: continuations must keep their original offsets without repeating network loads.
// First-page/focused verification still reads live. All pages are fulfilled locally, never online.
import { chromium } from 'playwright';
import { AgentBrowser } from '../server/browser.js';
let failed = 0;
const check = (name, ok) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}`); if (!ok) failed++; };
const browser = await chromium.launch();
const context = await browser.newContext();
let loads = 0;
let body = 'Original product price $10. ' + 'Verified detail. '.repeat(400);
await context.route('https://read.example/**', async (route) => { loads++; await route.fulfill({ contentType: 'text/html', body: '<title>Product</title><main>' + body + '</main>' }); });
const make = () => Object.assign(Object.create(AgentBrowser.prototype), {
  mode: 'headless', saveState() {}, waitOutCheck: async () => {},
  withTab: async (fn) => { const page = await context.newPage(); try { return await fn(page); } finally { await page.close(); } },
});
try {
  const b = make(), url = 'https://read.example/product?size=1';
  const first = await b.readUrl(url, 0, 100);
  const full = b.readPages.get(url).text;
  const next = await b.readUrl(url, 100, 100);
  check('continuation reuses the complete rendered page with the exact requested slice', loads === 1 && next.includes(full.slice(100, 200)) && /Characters 100-200/.test(next));
  check('continuation discloses the snapshot time and fresh-read command', /snapshot read at .*offset=0 for a fresh read/.test(next));
  body = 'Updated product price $20. ' + 'Verified detail. '.repeat(400);
  const fresh = await b.readUrl(url, 0, 100);
  check('a first-page read always checks the live page again', loads === 2 && fresh.includes('$20') && first.includes('$10'));
  await b.readUrl(url, 0, 100, 'Updated product price');
  check('a focused first-page verification also checks live', loads === 3);
  b.readPages.get(url).at = Date.now() - 120001;
  await b.readUrl(url, 100, 100);
  check('a continuation older than two minutes is fetched again', loads === 4);
  await b.readUrl('https://read.example/product?size=2', 100, 100);
  check('query parameters stay distinct', loads === 5);
  await make().readUrl(url, 100, 100);
  check('browser instances never share snapshots', loads === 6);
  const tab = b.withTab;
  b.withTab = async () => { throw new Error('network unavailable'); };
  const refused = await b.readUrl(url).then(() => false, () => true);
  b.withTab = tab;
  await b.readUrl(url, 100, 100);
  check('a failed fresh read removes the old snapshot', refused && loads === 7);
  for (let i = 0; i < 9; i++) await b.readUrl('https://read.example/page-' + i, 0, 100);
  check('at most eight pages are retained, oldest evicted', b.readPages.size === 8 && !b.readPages.has('https://read.example/page-0'));
  body = 'Oversized document. '.repeat(12000);
  const before = loads;
  await b.readUrl(url, 0, 100);
  await b.readUrl(url, 100, 100);
  check('oversized pages are not retained and still read correctly', !b.readPages.has(url) && loads === before + 2);
  body = 'Verified product price $20. ' + 'Detail. '.repeat(100);
  const started = performance.now();
  await b.readUrl(url, 0, 100);
  const liveMs = Math.round(performance.now() - started), liveLoads = loads;
  const continued = performance.now();
  const part = await b.readUrl(url, 100, 100);
  const continuedMs = Math.round(performance.now() - continued);
  check('a short page continuation preserves evidence without repeating its stability waits', loads === liveLoads && part.includes(b.readPages.get(url).text.slice(100, 200)));
  console.log(`fixture timing: short page live=${liveMs}ms continuation=${continuedMs}ms; all original load/stability checks kept`);
  Object.defineProperty(b, 'wantsShared', { value: false });
  b.stopLive = async () => {};
  await b.signOut();
  check('signing out clears snapshots from the prior signed-in state', b.readPages.size === 0);
  await b.readUrl(url);
  await b.close();
  check('closing the browser also clears snapshots', b.readPages.size === 0);
  // 2026-11-12: the Agent browser couldn't start (a 50 GB model held the RAM); three Steam reads each spent
  // 60 s per browser kind and hit the 180 s limit while a plain request answered in 0.9 s.
  const http = await import('node:http');
  const site = http.createServer((req, res) => {
    res.setHeader('content-type', 'text/html');
    res.end(req.url.startsWith('/wall') ? '<title>Just a moment...</title><main>Checking your browser before accessing. Verify you are human.</main>' : '<title>Steam Search</title><main>PEAK -38% $7.99 $4.95 Potato Please -10% $9.99 $8.99 ' + 'Another game listed with its release date and price. '.repeat(40) + '</main>');
  });
  await new Promise((r) => site.listen(0, '127.0.0.1', r));
  const local = `http://127.0.0.1:${site.address().port}`;
  const down = make();
  let tries = 0;
  down.withTab = async () => { tries++; throw new Error('The Agent profile browser did not start'); };
  const started2 = performance.now();
  const read = await down.readUrl(`${local}/search`, 0, 500).catch((e) => `threw: ${e.message}`);
  check('a browser that cannot start: the page is read with a plain request at once', /PEAK -38% \$7\.99 \$4\.95/.test(read) && /plain request because the browser could not start/.test(read) && tries === 1 && performance.now() - started2 < 5000);
  const wall = await down.readUrl(`${local}/wall`, 0, 500).then(() => 'read', (e) => e.message);
  check('a bot wall read that way still counts as blocked', /blocks automated access/.test(wall));
  const other = make();
  other.withTab = async () => { throw new Error('net::ERR_CONNECTION_RESET at https://x.test'); };
  const blockedRead = await other.readUrl(`${local}/search`, 0, 500).then(() => 'read', (e) => e.message);
  check('control: a site block (not a browser start) keeps the old behaviour', /ERR_CONNECTION_RESET/.test(blockedRead));
  { // Prices that load late, or never (Dashlane and NordPass, 2026-12-24).
    const plans = (script) => `<title>Plans</title><meta property="product:price:amount" content="1.00"><main><h2>Premium</h2><div id="p">--</div><div>Per month, billed annually</div><p>${'What the plan includes. '.repeat(250)}</p></main><script>${script}</script>`;
    let html = '';
    await context.route('https://plans.example/**', (route) => route.fulfill({ contentType: 'text/html', body: html }));
    html = plans("setTimeout(() => { document.getElementById('p').textContent = '$4.99'; }, 6500)");
    const late = await make().readUrl('https://plans.example/late', 0, 3000);
    check('a price that loads late is waited for', /\$4\.99/.test(late) && !/had not loaded/.test(late), late.slice(0, 400));
    html = plans('');
    const never = await make().readUrl('https://plans.example/never', 0, 3000);
    check('a price that never loads is said, and the hidden stand-in is not given as the price', /had not loaded/.test(never) && !/1\.00/.test(never), never.slice(0, 400));
    const { pricePending } = await import('../server/browser.js');
    check('ordinary dashes, loading words and real prices are left alone', !['$4.99\nper month', 'Notes\n--\nPersonal plans start at $3 per month', 'Loading dock hours\nper month', '| -- | -- |\nper month', '$0\n/month'].some(pricePending) && ['--\n\n Per month', 'Loading\n/month', '$--\n/mo'].every(pricePending));
  }
  site.close();
} finally { await browser.close(); }
console.log(failed ? `\n${failed} check(s) failed` : '\nall checks passed');
process.exit(failed ? 1 : 0);
