// Offline tests for frontier browser capabilities in server/browser.js and server/tools/browser.js:
// semantic targeting (text/label/role), same-origin iframes, compact regions, smart waits & SPA nav,
// one-time click retry, batch fill with read-back & password refusal, paginated + infinite-scroll item
// extraction with dedupe, multi-tab management, plainFetch short-TTL cache, and download size cap.
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright';
import {
  AgentBrowser,
  clearPlainFetchCache,
  dedupeItems,
  formatExtractedItems,
  isCssSelector,
  matchListingTarget,
  parseListing,
  plainFetch,
} from '../server/browser.js';
import { createTools } from '../server/tools.js';

let failed = 0;
const check = (name, ok, detail = '') => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${!ok && detail ? ` (${detail})` : ''}`);
  if (!ok) failed++;
};

// 1. Pure helpers: matchListingTarget
{
  const listing = parseListing([
    '[1] button "Search"',
    '[2] a "Search results"',
    '[3] input[text] "Email address"',
    '[4] button "Next page"',
    '[5] button "Next step"',
    '[6] select "Country"',
    '[7] button "Delete"',
    '[8] a "Delete"',
  ].join('\n'));
  check('matchListingTarget: exact case-insensitive match', matchListingTarget(listing, { text: 'search' })?.ref === 1);
  check('matchListingTarget: role filters to link', matchListingTarget(listing, { text: 'search', role: 'link' })?.ref === 2);
  check('matchListingTarget: role filters exact collision', matchListingTarget(listing, { text: 'Delete', role: 'button' })?.ref === 7);
  check('matchListingTarget: unique word/prefix match', matchListingTarget(listing, { text: 'email' })?.ref === 3);
  check('matchListingTarget: ambiguous prefix returns ambiguous list', Array.isArray(matchListingTarget(listing, { text: 'Next' })?.ambiguous));
  check('matchListingTarget: missing returns null', matchListingTarget(listing, { text: 'Nonexistent' }) === null);
  check('matchListingTarget: role only with unique match', matchListingTarget(listing, { role: 'select' })?.ref === 6);
  check('matchListingTarget: null listing returns null', matchListingTarget(null, { text: 'x' }) === null);
}

// 2. Pure helpers: isCssSelector
{
  check('isCssSelector: #id, .class, [attr], tag.cls are CSS selectors',
    isCssSelector('#results') && isCssSelector('.product-card') && isCssSelector('[data-test="price"]') && isCssSelector('div.item'));
  check('isCssSelector: plain English phrases are text waits',
    !isCssSelector('Results loaded') && !isCssSelector('Showing 10 items') && !isCssSelector('Thank you'));
  check('isCssSelector: empty string is false', !isCssSelector(''));
}

// 3. Pure helpers: dedupeItems & formatExtractedItems
{
  const { items, removed } = dedupeItems([
    { name: 'Widget A', price: '$10.00', link: 'https://shop.test/a?utm_source=x#top' },
    { name: 'Widget A dup', price: '$10.00', link: 'https://shop.test/a?utm_medium=y' },
    { name: 'Widget B', price: '$20.00', link: '' },
    { name: 'Widget B', price: '$20.00', link: '' },
    { name: 'Widget C', price: '$30.00', rating: '4.5', link: 'https://shop.test/c' },
  ]);
  check('dedupeItems: strips tracking params and hashes and removes duplicates', items.length === 3 && removed === 2, `len=${items.length} removed=${removed}`);
  const formatted = formatExtractedItems({
    items,
    pages: ['https://shop.test/p1', 'https://shop.test/p2'],
    scrolls: 2,
    complete: true,
    removed,
  });
  check('formatExtractedItems: shows COMPLETE, counts, dedupe, and ratings',
    /^COMPLETE item extraction: 3 unique item\(s\) across 2 page\(s\), 2 scroll\(s\) \(2 duplicate\(s\) removed\)\./.test(formatted)
    && /4\.5 stars/.test(formatted)
    && /Page 2: https:\/\/shop\.test\/p2/.test(formatted), formatted);
  const partial = formatExtractedItems({ items: [], complete: false, reason: 'page cap' });
  check('formatExtractedItems: empty PARTIAL report explains reason',
    /^PARTIAL item extraction: 0 unique item\(s\)/.test(partial) && /Stopped: page cap/.test(partial) && /No repeating item cards/.test(partial), partial);
}

// Local HTTP fixture server for offline Playwright & plainFetch tests
let fetchHits = 0;
const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://127.0.0.1');
  if (url.pathname === '/cached') {
    fetchHits++;
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end(`<html><head><title>Cached Page</title></head><body><main><p>Hit number ${fetchHits} with enough readable body text for the cache test to store cleanly and avoid the short empty-page detector threshold of one hundred twenty characters.</p></main></body></html>`);
    return;
  }
  if (url.pathname === '/iframe-child') {
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end(`<html><body><button id="inside" onclick="this.textContent='Clicked Inside'">Inside Button</button></body></html>`);
    return;
  }
  if (url.pathname === '/main') {
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end(`<html><head><title>Main Fixture</title></head><body>
      <nav><a href="/other">Home</a></nav>
      <main>
        <h1>Fixture Heading</h1>
        <h2>Sub Section</h2>
        <p>Some visible fixture body text that is long enough to avoid the nearly empty check on openOnce.</p>
        <iframe src="/iframe-child" width="300" height="100"></iframe>
        <button id="spa" onclick="history.pushState({}, '', '/main?step=2'); setTimeout(() => { const d = document.createElement('div'); d.id='late'; d.textContent='SPA Ready'; document.body.appendChild(d); }, 350);">Go SPA</button>
        <form id="f">
          <label for="fname">First Name</label><input id="fname" name="fname" type="text">
          <label for="color">Color</label><select id="color" name="color"><option value="r">Red</option><option value="b">Blue</option></select>
          <label for="agree">Agree</label><input id="agree" name="agree" type="checkbox">
          <label for="pw">Password</label><input id="pw" name="password" type="password">
        </form>
        <button id="commit">Place Order</button>
      </main>
      <dialog open><p>Notice</p></dialog>
      <footer><a href="/about">About</a></footer>
    </body></html>`);
    return;
  }
  if (url.pathname === '/items') {
    const p = Number(url.searchParams.get('page') || 1);
    const itemsHtml = p === 1
      ? `<div class="grid">
          <div class="card"><h3><a href="/item/1">Alpha Book</a></h3><span>$12.99</span></div>
          <div class="card"><h3><a href="/item/2">Beta Book</a></h3><span>$15.50</span></div>
        </div>
        <div class="pagination"><a rel="next" href="/items?page=2">Next</a></div>
        <script>
          let added = false;
          window.addEventListener('scroll', () => {
            if (added) return;
            added = true;
            const g = document.querySelector('.grid');
            g.insertAdjacentHTML('beforeend', '<div class="card"><h3><a href="/item/2">Beta Book</a></h3><span>$15.50</span></div><div class="card"><h3><a href="/item/3">Gamma Book</a></h3><span>$19.00</span></div>');
          });
        </script>`
      : `<div class="grid">
          <div class="card"><h3><a href="/item/4">Delta Book</a></h3><span>$22.00</span></div>
          <div class="card"><h3><a href="/item/5">Epsilon Book</a></h3><span>$25.00</span></div>
        </div>
        <div class="card-spacer" style="height:20px"></div>
        <div class="pagination"><a rel="next" href="/checkout?pay=1">Next</a></div>`;
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end(`<html><head><title>Items p${p}</title></head><body style="height:2400px"><main><p>Catalog page ${p} displaying available books with titles, prices, and direct product links for extraction verification across scrolling and pagination.</p>${itemsHtml}</main></body></html>`);
    return;
  }
  if (url.pathname === '/dl-page') {
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end(`<html><body><main><p>Download fixture page with a public binary attachment that exceeds the configured test size cap so saveDownload refuses and removes it.</p><a href="/big.bin" download="big.bin">Download Big</a></main></body></html>`);
    return;
  }
  if (url.pathname === '/big.bin') {
    res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-disposition': 'attachment; filename="big.bin"' });
    res.end(Buffer.alloc(1024 * 60, 65)); // 60 KB
    return;
  }
  res.writeHead(404);
  res.end('not found');
});

await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const base = `http://127.0.0.1:${server.address().port}`;
const browser = await chromium.launch();
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ruvo-bf-'));

try {
  // 4. plainFetch brief TTL cache
  {
    clearPlainFetchCache();
    fetchHits = 0;
    const r1 = await plainFetch(`${base}/cached`, { ttlCache: 'always', conditionalCache: false, noImpit: true });
    const r2 = await plainFetch(`${base}/cached`, { ttlCache: 'always', conditionalCache: false, noImpit: true });
    check('plainFetch TTL cache: 2nd call hits cache without hitting server', !r1.fromTtlCache && r2.fromTtlCache === true && fetchHits === 1, `hits=${fetchHits}`);
    const r3 = await plainFetch(`${base}/cached`, { ttlCache: 'always', conditionalCache: false, noImpit: true, fresh: true });
    check('plainFetch TTL cache: fresh: true bypasses cache', !r3.fromTtlCache && fetchHits === 2, `hits=${fetchHits}`);
    clearPlainFetchCache();
    const r4 = await plainFetch(`${base}/cached`, { ttlCache: 'always', conditionalCache: false, noImpit: true });
    check('plainFetch TTL cache: clearPlainFetchCache resets', !r4.fromTtlCache && fetchHits === 3, `hits=${fetchHits}`);
  }

  // 5. Same-origin iframe, Regions summary, click by text/role, SPA nav & waitForCondition
  {
    const context = await browser.newContext({ acceptDownloads: true });
    const page = await context.newPage();
    const ab = Object.assign(new AgentBrowser({ stateFile: null }), {
      context,
      page,
      downloadDir: () => tmpDir,
      maxDownloadBytes: 1024 * 10, // 10 KB cap for test
    });
    page.on('download', (d) => ab.saveDownload(d));
    ab.onSignInPage = false;

    const snap = await ab.openOnce(`${base}/main`);
    check('snapshot includes compact Regions summary', /Regions:.*nav.*main.*dialog.*Fixture Heading/.test(snap), snap.slice(0, 400));
    check('snapshot includes same-origin iframe button', /"Inside Button".*\(iframe\)/.test(snap), snap);

    // Click inside same-origin iframe by text + role
    const clickIframe = await ab.click({ text: 'Inside Button', role: 'button' });
    check('click by text+role clicks inside same-origin iframe', /Clicked Inside/.test(clickIframe), clickIframe.slice(0, 600));

    // Click SPA button and verify Navigated note + smart waitFor
    const clickSpa = await ab.click({ text: 'Go SPA', role: 'button' });
    check('click detects SPA pushState navigation', /Navigated:.*\/main -> .*\/main\?step=2/.test(clickSpa), clickSpa.slice(0, 400));

    const waitedText = await ab.waitForCondition('SPA Ready', 2500);
    check('waitForCondition matches visible text', waitedText.matched === true, JSON.stringify(waitedText));
    const waitedSel = await ab.waitForCondition('#late', 1500);
    check('waitForCondition matches CSS selector', waitedSel.matched === true, JSON.stringify(waitedSel));
    const waitedMiss = await ab.waitForCondition('Definitely Never Appears', 550);
    check('waitForCondition times out cleanly without throwing', waitedMiss.matched === false, JSON.stringify(waitedMiss));

    // Missing element error suggests browser_read
    let missErr = '';
    try { await ab.click({ text: 'Nonexistent Widget' }); } catch (e) { missErr = e.message; }
    check('missing target error tells agent to call browser_read', /browser_read/.test(missErr), missErr);

    // 6. Batch fillFields with read-back & password refusal
    ab.onSignInPage = false; // main page has a demo password input in fixture; test direct field refusal
    const fillOut = await ab.fillFields([
      { label: 'First Name', text: 'Alex' },
      { label: 'Color', text: 'Blue' },
      { label: 'Agree', check: true },
      { label: 'Password', text: 'secret123' },
    ]);
    check('fillFields fills text, select, checkbox with read-back and refuses password',
      /Filled 3\/4 fields:/.test(fillOut)
      && /"Alex"/.test(fillOut)
      && /"Blue"/.test(fillOut)
      && /: checked/.test(fillOut)
      && /REFUSED \(secret\/password field\)/.test(fillOut),
      fillOut.slice(0, 500));

    // 7. Approval gates in tools/browser.js still fire for text targets & batch personal fields
    const agent = {
      id: 'bf-test', name: 'bf-test', role: 'general', workspace: tmpDir,
      browser: ab, messages: [], extraTools: [],
      currentRequest: () => 'Fill out the form',
      recordFileChange: () => {}, setActivity: () => {},
      askUser: async () => '', hub: { broadcast: () => {} },
    };
    const tools = createTools(agent);
    const commitApp = await tools.browser_click.approval({ text: 'Place Order', role: 'button' });
    check('tools browser_click approval catches commit button by text', commitApp?.critical === true && /Place Order/.test(commitApp.reason), JSON.stringify(commitApp));
    const batchApp = await tools.browser_type.approval({ fields: [{ label: 'Email address', text: 'a@b.com' }] });
    check('tools browser_type approval catches personal field in batch fill', Boolean(batchApp), JSON.stringify(batchApp));
    const batchSubmitApp = await tools.browser_type.approval({ fields: [{ label: 'First Name', text: 'Alex' }], submit: true });
    check('tools browser_type approval catches submit=true in batch fill', batchSubmitApp?.critical === true, JSON.stringify(batchSubmitApp));

    // 8. Paginated + infinite-scroll item extraction (refuses unsafe checkout Next link)
    await ab.openOnce(`${base}/items?page=1`);
    const itemsOut = await ab.collectItems({ max_pages: 3, max_scrolls: 2, max_items: 20 });
    check('collectItems extracts items across scroll + pagination with dedupe and stops on unsafe checkout Next link',
      /PARTIAL item extraction: 5 unique item\(s\) across 2 page\(s\)/.test(itemsOut)
      && /Alpha Book/.test(itemsOut)
      && /Gamma Book/.test(itemsOut)
      && /Delta Book/.test(itemsOut)
      && /Epsilon Book/.test(itemsOut)
      && /read-only same-origin/.test(itemsOut),
      itemsOut);

    // 9. Multi-tab: open newTab, listTabs, switchTab, closeTab
    const t2 = await ab.open(`${base}/main`, { newTab: true });
    check('open with newTab opens second tab', /Main Fixture/.test(t2));
    const tabList = await ab.listTabs();
    check('listTabs reports 2 open tabs with active marker', /Open tabs \(2\):/.test(tabList) && /\[active\]/.test(tabList), tabList);
    const switched = await ab.switchTab(1);
    check('switchTab switches to tab 1', /Switched to tab 1 of 2/.test(switched), switched.slice(0, 200));
    const closed = await ab.closeTab(2);
    check('closeTab closes tab 2 and leaves 1 tab', /Closed tab 2/.test(closed) && /Open tabs \(1\):/.test(closed), closed);

    // 10. Download size cap enforcement
    await ab.openOnce(`${base}/dl-page`);
    await page.click('a[download]');
    const note = await ab.downloadsNote();
    check('saveDownload refuses and deletes file exceeding maxDownloadBytes', /REFUSED big\.bin/.test(note) && !fs.existsSync(path.join(tmpDir, 'big.bin')), note);

    await context.close();
  }
} finally {
  await browser.close();
  server.close();
  fs.rmSync(tmpDir, { recursive: true, force: true });
}

console.log(failed ? `\n${failed} check(s) failed` : '\nall checks passed');
process.exitCode = failed ? 1 : 0;
