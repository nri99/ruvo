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
  usefulLinks,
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

// 3b. Pure helpers: usefulLinks length boundary (50 non-PDF, 100 PDF), dedupe, protocol filter
{
  const ok50 = 'tickets ' + 'a'.repeat(42); // exact length 50
  const bad51 = 'tickets ' + 'a'.repeat(43); // exact length 51
  const ok100 = 'Report ' + 'b'.repeat(93); // exact length 100
  const bad101 = 'Report ' + 'b'.repeat(94); // exact length 101
  const out = usefulLinks([
    { text: ok50, href: 'https://example.test/t50/#sec' },
    { text: ok50, href: 'https://example.test/t50/' }, // duplicate after stripping hash/slash
    { text: bad51, href: 'https://example.test/t51' },
    { text: ok100, href: 'https://example.test/doc100.pdf' },
    { text: bad101, href: 'https://example.test/doc101.pdf' },
    { text: 'tickets', href: 'javascript:alert(1)' },
  ]);
  check('usefulLinks: includes exact 50-char non-PDF and excludes 51-char',
    out.includes(ok50) && !out.includes(bad51), out);
  check('usefulLinks: includes exact 100-char PDF and excludes 101-char',
    out.includes(ok100) && !out.includes(bad101), out);
  check('usefulLinks: deduplicates hash/trailing slash and drops non-http href',
    out.split('\n- ').length - 1 === 2 && !out.includes('javascript:'), out);
}

// Local HTTP fixture server for offline Playwright & plainFetch tests
let fetchHits = 0;
let errHits = 0;
const openResponses = new Set();
const slow69 = 'S'.repeat(69); // "(beginning; use fetch_url to read the whole page):\n" (50) + " " (1) + 69 = 120
const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://127.0.0.1');
  if (url.pathname === '/cached') {
    fetchHits++;
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end(`<html><head><title>Cached Page</title></head><body><main><p>Hit number ${fetchHits} with enough readable body text for the cache test to store cleanly and avoid the short empty-page detector threshold of one hundred twenty characters.</p></main></body></html>`);
    return;
  }
  if (url.pathname === '/err') {
    errHits++;
    res.writeHead(503, { 'content-type': 'text/plain' });
    res.end(`Service unavailable attempt ${errHits}`);
    return;
  }
  if (url.pathname === '/many-results') {
    const cards = Array.from({ length: 12 }, (_, i) => {
      const n = i + 1;
      return `<div class="card"><h3><a href="/p/${n}">Product ${n}</a></h3><span>$${10 + n}.00</span></div>`;
    }).join('');
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end(`<html><head><title>Many Results</title></head><body><main><p>Catalog listing twelve distinct priced products to verify that snapshot pageResults caps output at ten items.</p><div class="grid">${cards}</div></main></body></html>`);
    return;
  }
  if (url.pathname === '/short-cards') {
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end(`<html><head><title>Short Cards</title></head><body><main><p>Catalog with two minimal ten-character cards verifying the extractCards minimum length boundary.</p><div class="grid"><div class="card"><a href="/s/1">Item 01</a> $9</div><div class="card"><a href="/s/2">Item 02</a> $9</div></div></main></body></html>`);
    return;
  }
  if (url.pathname === '/article-cards') {
    const pods = Array.from({ length: 6 }, (_, i) => `<article class="card"><h3><a href="/a/${i + 1}">Catalog Book ${i + 1}</a></h3><p>$${10 + i}.99 In stock</p></article>`).join('');
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end(`<html><head><title>Article Catalog</title></head><body><header><h1>Catalog Store</h1></header><section>${pods}</section></body></html>`);
    return;
  }
  if (url.pathname === '/slow-120') {
    openResponses.add(res);
    res.on('close', () => openResponses.delete(res));
    res.writeHead(200, { 'content-type': 'text/html' });
    res.write(`<html><head><title>Slow Fixture</title></head><body><main><p>${slow69}</p></main>`);
    // Intentionally never end() so domcontentloaded times out after partial HTML is rendered.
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
          <label for="dob">Birth Date</label><input id="dob" name="dob" type="date">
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
    res.end(`<html><body><main><p>Download fixture page with a public binary attachment that exceeds the configured test size cap so saveDownload refuses and removes it.</p><a id="big" href="/big.bin" download="big.bin">Download Big</a> <a id="small" href="/small.bin" download="small.bin">Download Small</a></main></body></html>`);
    return;
  }
  if (url.pathname === '/big.bin') {
    res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-disposition': 'attachment; filename="big.bin"' });
    res.end(Buffer.alloc(1024 * 60, 65)); // 60 KB
    return;
  }
  if (url.pathname === '/small.bin') {
    res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-disposition': 'attachment; filename="small.bin"' });
    res.end(Buffer.alloc(1024 * 2, 66)); // 2 KB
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
    errHits = 0;
    try { await plainFetch(`${base}/err`, { ttlCache: 'always', conditionalCache: false, noImpit: true }); } catch { /* expected 503 */ }
    try { await plainFetch(`${base}/err`, { ttlCache: 'always', conditionalCache: false, noImpit: true }); } catch { /* expected 503 */ }
    check('plainFetch TTL cache: non-200 error responses are not cached', errHits === 2, `errHits=${errHits}`);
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
    const waitedEmpty = await ab.waitForCondition('', 500);
    check('waitForCondition empty condition matches immediately with waitedMs 0', waitedEmpty.matched === true && waitedEmpty.waitedMs === 0, JSON.stringify(waitedEmpty));

    // Missing element error suggests browser_read
    let missErr = '';
    try { await ab.click({ text: 'Nonexistent Widget' }); } catch (e) { missErr = e.message; }
    check('missing target error tells agent to call browser_read', /browser_read/.test(missErr), missErr);

    // 6. Batch fillFields with read-back, date, uncheck, password refusal, empty/sign-in guards
    ab.onSignInPage = false; // main page has a demo password input in fixture; test direct field refusal
    const fillOut = await ab.fillFields([
      { label: 'First Name', text: 'Alex' },
      { label: 'Birth Date', text: '1999-05-14' },
      { label: 'Color', text: 'Blue' },
      { label: 'Agree', check: true },
      { label: 'Password', text: 'secret123' },
    ]);
    check('fillFields fills text, date, select, checkbox with read-back and refuses password',
      /Filled 4\/5 fields:/.test(fillOut)
      && /"Alex"/.test(fillOut)
      && /"1999-05-14"/.test(fillOut)
      && /"Blue"/.test(fillOut)
      && /: checked/.test(fillOut)
      && /REFUSED \(secret\/password field\)/.test(fillOut),
      fillOut.slice(0, 600));
    ab.onSignInPage = false; // snapshot() above flagged the demo password input as a sign-in page
    const uncheckOut = await ab.fillFields([{ label: 'Agree', check: false }]);
    check('fillFields unchecks checkbox with read-back', /Filled 1\/1 fields:/.test(uncheckOut) && /: unchecked/.test(uncheckOut), uncheckOut.slice(0, 300));
    ab.onSignInPage = false;
    let emptyFillErr = '';
    try { await ab.fillFields([]); } catch (e) { emptyFillErr = e.message; }
    check('fillFields rejects empty array', /non-empty array/i.test(emptyFillErr), emptyFillErr);
    ab.onSignInPage = true;
    let signInFillErr = '';
    try { await ab.fillFields([{ label: 'First Name', text: 'Bob' }]); } catch (e) { signInFillErr = e.message; }
    check('fillFields refuses sign-in pages', /request_sign_in/.test(signInFillErr), signInFillErr);
    ab.onSignInPage = false;

    // 6b. pageResults caps extracted results at 10 items
    await ab.openOnce(`${base}/many-results`);
    const manySnap = await ab.snapshot({ full: true });
    const manyBlock = (manySnap.split('Results ')[1] || '').split('\nInteractive elements')[0];
    check('snapshot pageResults caps at 10 items',
      /Product 10/.test(manyBlock) && !/Product 11/.test(manyBlock) && !/Product 12/.test(manyBlock),
      manyBlock.slice(0, 500));

    // 6c. collectItems includes repeating cards at the 10-character minimum length
    await ab.openOnce(`${base}/short-cards`);
    const shortOut = await ab.collectItems({ max_pages: 1, max_scrolls: 0, max_items: 10 });
    check('collectItems extracts 10-char cards at min boundary and marks COMPLETE',
      /COMPLETE item extraction: 2 unique item\(s\)/.test(shortOut) && /Item 01/.test(shortOut) && /Item 02/.test(shortOut),
      shortOut);

    // 6c2. Multiple short <article> cards without <main>/#content must NOT trigger "nearly empty"
    const articleSnap = await ab.openOnce(`${base}/article-cards`);
    check('openOnce reads full body on catalog pages with multiple short <article> cards',
      /Catalog Book 1/.test(articleSnap) && /Catalog Book 6/.test(articleSnap),
      articleSnap.slice(0, 500));

    // 6d. openOnce returns partial content when a slow page has at least 120 chars of text
    const partialOut = await ab.openOnce(`${base}/slow-120`, { timeoutMs: 800 });
    check('openOnce returns partial snapshot at exact 120-char Main text boundary',
      /showing partial content loaded so far/.test(partialOut) && partialOut.includes(slow69),
      partialOut.slice(0, 400));

    // Reload /main for approval tests below
    await ab.openOnce(`${base}/main`);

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
    await ab.openOnce(`${base}/items?page=1`);
    const cappedItems = await ab.collectItems({ max_pages: 1, max_scrolls: 0, max_items: 1 });
    check('collectItems respects max_items cap and reports PARTIAL',
      /PARTIAL item extraction: 1 unique item\(s\)/.test(cappedItems) && /reached max_items \(1\)/.test(cappedItems),
      cappedItems);

    // 9. Multi-tab: open newTab, listTabs, switchTab, closeTab, guards
    const t2 = await ab.open(`${base}/main`, { newTab: true });
    check('open with newTab opens second tab', /Main Fixture/.test(t2));
    const tabList = await ab.listTabs();
    check('listTabs reports 2 open tabs with active marker', /Open tabs \(2\):/.test(tabList) && /\[active\]/.test(tabList), tabList);
    let badSwitchErr = '';
    try { await ab.switchTab(99); } catch (e) { badSwitchErr = e.message; }
    check('switchTab rejects out-of-range index', /1 and 2|invalid|range|no tab/i.test(badSwitchErr), badSwitchErr);
    const switched = await ab.switchTab(1);
    check('switchTab switches to tab 1', /Switched to tab 1 of 2/.test(switched), switched.slice(0, 200));
    const closed = await ab.closeTab(2);
    check('closeTab closes tab 2 and leaves 1 tab', /Closed tab 2/.test(closed) && /Open tabs \(1\):/.test(closed), closed);

    // 10. Download size cap enforcement (refuses over cap, keeps under cap)
    await ab.openOnce(`${base}/dl-page`);
    await Promise.all([page.waitForEvent('download'), page.click('#big')]); // announced a moment after the click
    const note = await ab.downloadsNote();
    check('saveDownload refuses and deletes file exceeding maxDownloadBytes', /REFUSED big\.bin/.test(note) && !fs.existsSync(path.join(tmpDir, 'big.bin')), note);
    await Promise.all([page.waitForEvent('download'), page.click('#small')]); // announced a moment after the click
    const smallNote = await ab.downloadsNote();
    check('saveDownload keeps file under maxDownloadBytes', /small\.bin/.test(smallNote) && !/REFUSED/.test(smallNote) && fs.existsSync(path.join(tmpDir, 'small.bin')), smallNote);

    const lastClosed = await ab.closeTab(1);
    check('closeTab closes last tab cleanly and reports none remaining', /Closed tab 1/.test(lastClosed) && /No tabs remain open/.test(lastClosed), lastClosed);
    const noTabs = await ab.closeTab(1);
    check('closeTab when no tabs are open reports No tabs are open', noTabs === 'No tabs are open.', noTabs);

    await context.close();
  }
} finally {
  for (const r of openResponses) { try { r.destroy(); } catch { /* ignore */ } }
  await browser.close();
  server.close();
  fs.rmSync(tmpDir, { recursive: true, force: true });
}

console.log(failed ? `\n${failed} check(s) failed` : '\nall checks passed');
process.exitCode = failed ? 1 : 0;
