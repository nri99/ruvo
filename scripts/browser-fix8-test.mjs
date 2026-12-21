// Offline failing-first regression tests for the 8 bugs in .herd/fix8-brief.md:
// 1. browser_type approval privacy (ref vs label disagreement, real DOM attributes, string refs, missing listing, conservative fallback)
// 2. batch approval lists EVERY personal field and value (with and without submit:true)
// 3. fillFields read-back comparison (allows harmless masks/trimming, refuses mismatches and failed read-back)
// 4. extractProductVariants / formatVariantSummary price normalization & currency (Shopify cents vs generic JSON vs unknown)
// 5. matchListingTarget ambiguity for duplicate exact matches + candidate context + conservative approvals
// 6. collectItems scroll-cap PARTIAL, slow-list bounded wait, evaluate failure
// 7. dedupeItems / extractCards preserve full query (>80 chars) and case sensitivity in path/query
// 8. isCssSelector & waitForCondition treat plain text as text and ambiguous bare tags as either CSS or text
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright';
import {
  AgentBrowser,
  dedupeItems,
  extractProductVariants,
  formatVariantSummary,
  isCssSelector,
  matchListingTarget,
  parseListing,
  readabilityExtract,
  setAgentBrowserSetting,
} from '../server/browser.js';
import { createTools } from '../server/tools.js';

let failed = 0;
const check = (name, ok, detail = '') => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${!ok && detail ? ` (${detail})` : ''}`);
  if (!ok) failed++;
};

// ---- Gaps a held-out planted-bug run found (2026-12-21) ----
{
  // The settings file is a stand-in: this test must never touch the real one.
  const { readFileSync, writeFileSync } = fs;
  const saved = [];
  let results;
  try {
    fs.readFileSync = () => '{"theme":"dark","agentBrowser":"shared"}';
    fs.writeFileSync = (_file, text) => { saved.push(JSON.parse(text)); };
    results = ['separate', 'shared', 'nonsense'].map((v) => setAgentBrowserSetting(v));
  } finally { Object.assign(fs, { readFileSync, writeFileSync }); }
  check('browser setting: separate is kept, anything else is shared, other settings stay',
    results.join() === 'separate,shared,shared' && saved.map((x) => x.agentBrowser).join() === 'separate,shared,shared' && saved.every((x) => x.theme === 'dark'), JSON.stringify(saved));
  check('readabilityExtract: a page that is no article gives nothing', readabilityExtract(`<html><body><div>${'<p>Short card text, well under the length of a real paragraph, with a price and a link to open.</p>'.repeat(12)}</div></body></html>`) === '');
}

// ---- Bug 4: extractProductVariants & formatVariantSummary (pure) ----
{
  // Generic non-Shopify JSON with integer price 120 and explicit USD currency => keep 120 (NOT 1.20)
  const genericUsdHtml = `<html><body><script type="application/json">${JSON.stringify({
    product: {
      title: 'Desk Lamp',
      currency: 'USD',
      variants: [{ title: 'Black', price: 120, available: true, sku: 'DL-1' }],
    },
  })}</script></body></html>`;
  const gUsd = extractProductVariants(genericUsdHtml);
  check('fix8-4: generic JSON with currency USD keeps integer 120', gUsd.length === 1 && gUsd[0].price === 120, JSON.stringify(gUsd));

  // Generic non-Shopify JSON with bare integer 120 and NO currency/decimal/Shopify evidence => omit price (null)
  const genericNoEvidenceHtml = `<html><body><script type="application/json">${JSON.stringify({
    product: {
      title: 'Mystery Item',
      variants: [{ title: 'Standard', price: 120, available: true, sku: 'M-1' }],
    },
  })}</script></body></html>`;
  const gNoEv = extractProductVariants(genericNoEvidenceHtml);
  check('fix8-4: bare integer price with no Shopify/currency evidence is omitted (null)', gNoEv.length === 1 && gNoEv[0].price === null, JSON.stringify(gNoEv));

  // Shopify product JSON with cents < 100 and >= 100
  const shopifyHtml = `<html><head><link href="https://cdn.shopify.com/s/files/1/theme.css"></head><body><script type="application/json" id="ProductJson-1">${JSON.stringify({
    product: {
      title: 'Sticker Pack',
      variants: [
        { option1: 'Mini', price: 75, compare_at_price: 99, available: true, sku: 'ST-M' },
        { option1: 'Jumbo', price: 11199, compare_at_price: 16000, available: true, sku: 'ST-J' },
      ],
    },
  })}</script></body></html>`;
  const shop = extractProductVariants(shopifyHtml);
  check('fix8-4: Shopify cents under 100 convert accurately (75 -> 0.75, 99 -> 0.99)',
    shop.length === 2 && shop[0].price === 0.75 && shop[0].compareAt === 0.99 && shop[1].price === 111.99,
    JSON.stringify(shop));

  // Non-USD currency must NOT print "$"
  const eurHtml = `<html><body><script type="application/json">${JSON.stringify({
    product: {
      title: 'EU Jacket',
      currency: 'EUR',
      variants: [{ title: 'M', price: 89.5, available: true, sku: 'EU-M' }],
    },
  })}</script></body></html>`;
  const eur = extractProductVariants(eurHtml);
  const eurText = formatVariantSummary(eur);
  check('fix8-4: EUR variant summary never prints "$"', !eurText.includes('$') && /€|EUR/i.test(eurText) && /89\.50/.test(eurText), eurText);

  const gbpHtml = `<html><body><script type="application/ld+json">${JSON.stringify({
    '@type': 'ProductGroup',
    name: 'UK Boot',
    hasVariant: [{ '@type': 'Product', size: '9', offers: { price: '120', priceCurrency: 'GBP', availability: 'https://schema.org/InStock' } }],
  })}</script></body></html>`;
  const gbpText = formatVariantSummary(extractProductVariants(gbpHtml));
  check('fix8-4: GBP variant summary never prints "$"', !gbpText.includes('$') && /£|GBP/i.test(gbpText) && /120\.00/.test(gbpText), gbpText);
}

// ---- Bug 5: matchListingTarget ambiguity for exact duplicates (pure) ----
{
  const listing = parseListing([
    '[1] button "Add to cart"',
    '[2] button "Add to cart"',
    '[3] button "Add to cart"',
    '[4] a "Docs" -> https://example.test/docs',
    '[5] a "Docs" -> https://example.test/docs',
    '[6] a "Details" -> https://example.test/a',
    '[7] a "Details" -> https://example.test/b',
  ].join('\n'));
  const cart = matchListingTarget(listing, { text: 'Add to cart' });
  check('fix8-5: 3 exact "Add to cart" buttons return ambiguous', Array.isArray(cart?.ambiguous) && cart.ambiguous.length === 3, JSON.stringify(cart));
  const docs = matchListingTarget(listing, { text: 'Docs', role: 'link' });
  check('fix8-5: duplicate links to identical href resolve as same target', docs?.ref === 4 || docs?.ref === 5, JSON.stringify(docs));
  const details = matchListingTarget(listing, { text: 'Details', role: 'link' });
  check('fix8-5: duplicate links with different hrefs return ambiguous', Array.isArray(details?.ambiguous) && details.ambiguous.length === 2, JSON.stringify(details));
}

// ---- Bug 7: dedupeItems full query & case sensitivity (pure) ----
{
  const longBase = 'https://shop.test/product?pad=' + 'x'.repeat(85);
  const { items: longItems } = dedupeItems([
    { name: 'P1', price: '$10', link: `${longBase}&id=1` },
    { name: 'P2', price: '$10', link: `${longBase}&id=2` },
    { name: 'P3', price: '$10', link: `${longBase}&id=3` },
    { name: 'P4', price: '$10', link: `${longBase}&id=4` },
    { name: 'P5', price: '$10', link: `${longBase}&id=5` },
  ]);
  check('fix8-7: dedupeItems keeps 5 links differing after char 80 of query', longItems.length === 5, `len=${longItems.length}`);

  const { items: caseItems, removed: caseRemoved } = dedupeItems([
    { name: 'A', price: '$10', link: 'https://shop.test/item?v=aB1' },
    { name: 'B', price: '$10', link: 'https://shop.test/item?v=Ab1' },
    { name: 'C', price: '$10', link: 'https://shop.test/Item/aB' },
    { name: 'D', price: '$10', link: 'https://shop.test/Item/Ab' },
    { name: 'E', price: '$10', link: 'HTTPS://SHOP.TEST/item?v=aB1&utm_source=ads' },
  ]);
  check('fix8-7: dedupeItems preserves case in path/query while deduping origin & tracking params',
    caseItems.length === 4 && caseRemoved === 1, `len=${caseItems.length} removed=${caseRemoved}`);
}

// ---- Bug 8: isCssSelector plain text vs real CSS selectors (pure) ----
{
  for (const phrase of ['Form submitted', 'Total: $5', 'Select a size', 'Table of contents', 'Results: 12']) {
    check(`fix8-8: isCssSelector false for plain text "${phrase}"`, isCssSelector(phrase) === false);
  }
  for (const sel of ['#results', '.card', '[data-id="1"]', 'div.item', 'ul > li', 'input:checked']) {
    check(`fix8-8: isCssSelector true for CSS selector "${sel}"`, isCssSelector(sel) === true);
  }
}

// ---- Live offline Playwright fixtures for Bugs 1, 2, 3, 5, 6, 7, 8 ----
let formsSent = 0;
const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://127.0.0.1');
  if (url.pathname === '/sends') {
    if (req.method === 'POST') formsSent++;
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end(`<main><p>${'Readable words for the page. '.repeat(8)}</p><form method="post" action="/sends">
      <label>Color<input name="color"></label><label>Size<input name="size" oninput="this.value=''"></label>
      <label>Code<input name="code" maxlength="10"></label><label>Agree to terms<input type="checkbox" name="agree"></label>
      <button type="button" onclick="document.title='opened'">More options</button><button>Finish</button></form></main>`);
    return;
  }
  if (url.pathname === '/quotes' || url.pathname === '/prose') { // 12 link-free cards, or an article's paragraphs
    res.writeHead(200, { 'content-type': 'text/html' });
    const body = url.pathname === '/quotes'
      ? Array.from({ length: 12 }, (_, i) => `<div class="quote"><span>Saying number ${i + 1} is worth a thought.</span> <small>Author ${i + 1}</small> <a class="tag">life</a></div>`).join('')
      : Array.from({ length: 6 }, (_, i) => `<p class="para">Paragraph ${i + 1} of a story that is only text and not a list.</p>`).join('');
    res.end(`<main><p>${'Readable words for the page. '.repeat(8)}</p><div>${body}</div></main>`);
    return;
  }
  if (url.pathname === '/late-cards') { // the page gets taller at once; the new cards are drawn 5 s later
    res.writeHead(200, { 'content-type': 'text/html' });
    const cards = (from) => Array.from({ length: 5 }, (_, i) => `<div class="card" style="height:300px"><a href="/i/${from + i}">Late Item ${from + i}</a> costs $5.00</div>`).join('');
    res.end(`<main><p>${'Readable words for the page. '.repeat(8)}</p><div id="g">${cards(1)}</div><div id="gap"></div></main>
      <script>let once = false; onscroll = () => { if (once) return; once = true; gap.style.height = '1500px'; setTimeout(() => { gap.remove(); g.insertAdjacentHTML('beforeend', ${JSON.stringify(cards(6))}); }, 5000); };</script>`);
    return;
  }
  if (url.pathname === '/code-names') {
    res.writeHead(200, { 'content-type': 'text/html' });
    const names = ['phone_number', 'user_email', 'homeAddress', 'item_name', 'zip', 'quantity'];
    res.end(`<main><p>${'Readable words for the page. '.repeat(8)}</p><form method="post">${names.map((n, i) => `<label>Box ${i + 1}<input name="${n}"></label>`).join('')}</form></main>`);
    return;
  }
  if (url.pathname === '/bottom-list') { // 20 cards at a time, 60 in all, more only at the very bottom
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end(`<main><p>${'Readable words for the page. '.repeat(8)}</p><div id="g"></div></main><script>
      let n = 0, busy = false;
      const add = () => { for (let k = 0; k < 20; k++) { n++; g.insertAdjacentHTML('beforeend', '<div class="card" style="height:300px"><h3><a href="/i/' + n + '">Bottom Item ' + n + '</a></h3>$' + n + '.00</div>'); } };
      add();
      onscroll = () => { if (busy || n >= 60 || scrollY + innerHeight < document.documentElement.scrollHeight - 200) return; busy = true; setTimeout(() => { add(); busy = false; }, 300); };
    </script>`);
    return;
  }
  if (url.pathname === '/privacy-form') {
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end(`<html><head><title>Privacy Form</title></head><body><main>
      <p>Fixture form for verifying approval checks against real element labels, hidden personal attributes, disagreements, and multi-field prompts.</p>
      <form id="pf">
        <label for="phone">Phone</label><input id="phone" name="phone" type="tel">
        <label for="color">Color</label><input id="color" name="color" type="text">
        <label for="neutral_email">Field A</label><input id="neutral_email" name="contact_email" type="email" autocomplete="email" placeholder="Email address">
        <label for="fname">First Name</label><input id="fname" name="first_name" type="text">
        <label for="email">Email</label><input id="email" name="email" type="email">
        <label for="note">Notes</label><input id="note" name="note" type="text">
        <label for="opt">Subscribe</label><input id="opt" name="opt" type="checkbox">
      </form>
    </main></body></html>`);
    return;
  }
  if (url.pathname === '/readback-form') {
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end(`<html><head><title>Readback Form</title></head><body><main>
      <p>Fixture form testing honest read-back verification, harmless reformatting, prevented checkboxes, reset selects, and detached inputs.</p>
      <form id="rf">
        <label for="reject">Reject Box</label><input id="reject" type="text">
        <label for="tel">Phone Mask</label><input id="tel" type="tel">
        <label for="trim">Trimmed Name</label><input id="trim" type="text">
        <label for="dt">Event Date</label><input id="dt" type="date">
        <label for="num">Amount</label><input id="num" type="text">
        <label for="stubborn">Stubborn Check</label><input id="stubborn" type="checkbox">
        <label for="reset_sel">Reset Select</label><select id="reset_sel"><option value="a">Alpha</option><option value="b">Beta</option></select>
        <label for="vanish">Vanish Input</label><input id="vanish" type="text">
      </form>
      <script>
        document.getElementById('reject').addEventListener('input', (e) => { e.target.value = 'BLOCKED'; });
        document.getElementById('tel').addEventListener('input', (e) => {
          const d = e.target.value.replace(/\\D/g, '');
          if (d.length === 10) e.target.value = '(' + d.slice(0,3) + ') ' + d.slice(3,6) + '-' + d.slice(6);
        });
        document.getElementById('trim').addEventListener('input', (e) => { e.target.value = e.target.value.trim(); });
        document.getElementById('num').addEventListener('input', (e) => {
          if (e.target.value === '1000') e.target.value = '1,000';
        });
        document.getElementById('stubborn').addEventListener('click', (e) => { e.preventDefault(); });
        document.getElementById('reset_sel').addEventListener('change', (e) => { e.target.value = 'a'; });
        document.getElementById('vanish').addEventListener('input', (e) => { e.target.remove(); });
      </script>
    </main></body></html>`);
    return;
  }
  if (url.pathname === '/ambig') {
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end(`<html><head><title>Ambiguous Controls</title></head><body><main>
      <p>Fixture page with duplicate exact labels across different product cards and multiple Place Order buttons for conservative approvals.</p>
      <div class="card"><h3>Red Mug</h3><button onclick="this.dataset.hit='1'">Add to cart</button></div>
      <div class="card"><h3>Blue Bowl</h3><button onclick="this.dataset.hit='2'">Add to cart</button></div>
      <div class="card"><h3>Green Plate</h3><button onclick="this.dataset.hit='3'">Add to cart</button></div>
      <div class="card"><h3>Draft A</h3><button>Place Order</button></div>
      <div class="card"><h3>Draft B</h3><button>Place Order</button></div>
    </main></body></html>`);
    return;
  }
  if (url.pathname === '/grow-cap') {
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end(`<html><head><title>Scroll Cap</title></head><body style="height:2400px"><main>
      <p>Fixture infinite-scroll catalog that appends five new items on every scroll so hitting max_scrolls while growing must report PARTIAL.</p>
      <div class="grid" id="g">
        ${Array.from({ length: 10 }, (_, i) => `<div class="card"><h3><a href="/g/${i + 1}">Grow Item ${i + 1}</a></h3><span>$${10 + i}.00</span></div>`).join('')}
      </div>
      <script>
        let next = 11, scrolling = false;
        window.addEventListener('scroll', () => {
          if (scrolling || next > 35) return;
          scrolling = true;
          setTimeout(() => {
            const g = document.getElementById('g');
            for (let k = 0; k < 5; k++, next++) {
              g.insertAdjacentHTML('beforeend', '<div class="card"><h3><a href="/g/' + next + '">Grow Item ' + next + '</a></h3><span>$' + (10 + next) + '.00</span></div>');
            }
            document.body.style.height = (parseInt(document.body.style.height) + 600) + 'px';
            scrolling = false;
          }, 80);
        });
      </script>
    </main></body></html>`);
    return;
  }
  if (url.pathname === '/slow-scroll') {
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end(`<html><head><title>Slow Scroll</title></head><body style="height:2400px"><main>
      <p>Fixture infinite-scroll catalog that appends five new items after a 1500ms delay to verify bounded waiting past 600ms.</p>
      <div class="grid" id="g">
        ${Array.from({ length: 5 }, (_, i) => `<div class="card"><h3><a href="/ss/${i + 1}">Slow Item ${i + 1}</a></h3><span>$${20 + i}.00</span></div>`).join('')}
      </div>
      <script>
        let added = false;
        window.addEventListener('scroll', () => {
          if (added) return;
          added = true;
          setTimeout(() => {
            const g = document.getElementById('g');
            for (let k = 6; k <= 10; k++) {
              g.insertAdjacentHTML('beforeend', '<div class="card"><h3><a href="/ss/' + k + '">Slow Item ' + k + '</a></h3><span>$' + (20 + k) + '.00</span></div>');
            }
          }, 1500);
        });
      </script>
    </main></body></html>`);
    return;
  }
  if (url.pathname === '/long-links') {
    const pad = 'a'.repeat(85);
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end(`<html><head><title>Long Links</title></head><body><main>
      <p>Catalog with five products whose URL query strings exceed eighty characters and differ only at the end.</p>
      <div class="grid">
        ${Array.from({ length: 5 }, (_, i) => `<div class="card"><h3><a href="/product?padding=${pad}&item=${i + 1}">Long Link ${i + 1}</a></h3><span>$${30 + i}.00</span></div>`).join('')}
      </div>
    </main></body></html>`);
    return;
  }
  if (url.pathname === '/wait-page') {
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end(`<html><head><title>Wait Page</title></head><body><main>
      <p>Form submitted</p>
      <p>Total: $5</p>
      <p>Select a size</p>
      <p>Table of contents</p>
      <p>Results: 12</p>
      <ul id="list"><li>One</li></ul>
      <input id="chk" type="checkbox" checked>
      <form id="bare"><input type="text" value="ok"></form>
    </main></body></html>`);
    return;
  }
  res.writeHead(404);
  res.end('not found');
});

await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const base = `http://127.0.0.1:${server.address().port}`;
const browser = await chromium.launch();
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ruvo-fix8-'));

try {
  const context = await browser.newContext();
  const page = await context.newPage();
  const ab = Object.assign(new AgentBrowser({ stateFile: null }), { context, page });
  const agent = {
    id: 'fix8-test', name: 'fix8-test', role: 'general', workspace: tmpDir,
    browser: ab, messages: [], extraTools: [],
    currentRequest: () => 'Fill out the form',
    recordFileChange: () => {}, setActivity: () => {},
    askUser: async () => '', hub: { broadcast: () => {} },
  };
  const tools = createTools(agent);

  // ---- Bugs 1 & 2: privacy approval + batch approval ----
  {
    await ab.openOnce(`${base}/privacy-form`);
    const refOf = (lbl) => [...ab.listing.entries()].find(([, e]) => e.label.toLowerCase().includes(lbl.toLowerCase()))?.[0];
    const phoneRef = refOf('Phone');
    const colorRef = refOf('Color');
    const neutralEmailRef = refOf('Field A');
    const fnameRef = refOf('First Name');
    const emailRef = refOf('Email');

    // Disagreement: ref=Phone, label=Color must refuse (not return null)
    let disagreeApp = '';
    try { await tools.browser_type.approval({ ref: phoneRef, label: 'Color', text: '850-555-0100' }); } catch (e) { disagreeApp = e.message; }
    check('fix8-1: approval refuses ref/label disagreement (Phone vs Color)', /disagree|mismatch|conflict|does not match/i.test(disagreeApp), disagreeApp);

    let disagreeRun = '';
    try { await tools.browser_type.run({ ref: phoneRef, label: 'Color', text: '850-555-0100' }); } catch (e) { disagreeRun = e.message; }
    check('fix8-1: run refuses ref/label disagreement (Phone vs Color)', /disagree|mismatch|conflict|does not match/i.test(disagreeRun), disagreeRun);

    // Ref only
    const refOnly = await tools.browser_type.approval({ ref: phoneRef, text: '850-555-0100' });
    check('fix8-1: ref-only Phone triggers approval', Boolean(refOnly), JSON.stringify(refOnly));

    // String ref
    const strRef = await tools.browser_type.approval({ ref: String(phoneRef), text: '850-555-0100' });
    check('fix8-1: string ref Phone triggers approval', Boolean(strRef), JSON.stringify(strRef));

    // Label only & partial label
    const lblOnly = await tools.browser_type.approval({ label: 'Phone', text: '850-555-0100' });
    check('fix8-1: label-only Phone triggers approval', Boolean(lblOnly), JSON.stringify(lblOnly));
    const partialLbl = await tools.browser_type.approval({ label: 'Pho', text: '850-555-0100' });
    check('fix8-1: partial label "Pho" resolving to Phone triggers approval', Boolean(partialLbl), JSON.stringify(partialLbl));

    // Neutral visible label ("Field A") with type=email / name=contact_email / autocomplete=email
    const hiddenPersonal = await tools.browser_type.approval({ ref: neutralEmailRef, text: 'a@b.com' });
    check('fix8-1: neutral label with real email attrs triggers approval', Boolean(hiddenPersonal), JSON.stringify(hiddenPersonal));

    // Missing listing entry for ref
    const savedEntry = ab.listing.get(phoneRef);
    ab.listing.delete(phoneRef);
    const missingListing = await tools.browser_type.approval({ ref: phoneRef, text: '850-555-0100' });
    ab.listing.set(phoneRef, savedEntry);
    check('fix8-1: deleted listing entry still inspects DOM and triggers approval', Boolean(missingListing), JSON.stringify(missingListing));

    // Unresolved target judged conservatively
    const unresolved = await tools.browser_type.approval({ ref: 9999, text: '850-555-0100' });
    check('fix8-1: unresolved ref triggers conservative approval', Boolean(unresolved), JSON.stringify(unresolved));
    const unresolvedLbl = await tools.browser_type.approval({ label: 'Nonexistent Field', text: 'secret' });
    check('fix8-1: unresolved label triggers conservative approval', Boolean(unresolvedLbl), JSON.stringify(unresolvedLbl));

    // Disagreement in batch fields
    let batchDisagree = '';
    try { await tools.browser_type.approval({ fields: [{ ref: phoneRef, label: 'Color', text: '850-555-0100' }] }); } catch (e) { batchDisagree = e.message; }
    check('fix8-1: batch approval refuses ref/label disagreement', /disagree|mismatch|conflict|does not match/i.test(batchDisagree), batchDisagree);

    // Bug 2: batch approval lists EVERY personal field and value (submit:false AND submit:true)
    const batchAll = await tools.browser_type.approval({
      fields: [
        { ref: colorRef, text: 'Blue' },
        { ref: fnameRef, text: 'Alex' },
        { ref: phoneRef, text: '850-555-0100' },
        { ref: emailRef, text: 'alex@example.test' },
      ],
    });
    const batchReason = String(batchAll?.reason || batchAll || '');
    check('fix8-2: batch approval lists every personal field and value',
      batchReason.includes('Alex') && batchReason.includes('850-555-0100') && batchReason.includes('alex@example.test'),
      batchReason);

    const batchSub = await tools.browser_type.approval({
      fields: [
        { ref: fnameRef, text: 'Alex' },
        { ref: phoneRef, text: '850-555-0100' },
      ],
      submit: true,
    });
    const subReason = String(batchSub?.reason || '');
    check('fix8-2: batch submit:true approval lists every personal field and value',
      batchSub?.critical === true && subReason.includes('Alex') && subReason.includes('850-555-0100'),
      subReason);
  }

  // ---- Bug 3: fillFields read-back comparison ----
  {
    await ab.openOnce(`${base}/readback-form`);
    const out = await ab.fillFields([
      { label: 'Reject Box', text: 'Hello' },
      { label: 'Phone Mask', text: '8505550100' },
      { label: 'Trimmed Name', text: '  Alex  ' },
      { label: 'Event Date', text: '2026-05-14' },
      { label: 'Amount', text: '1000' },
      { label: 'Stubborn Check', check: true },
      { label: 'Reset Select', text: 'Beta' },
      { label: 'Vanish Input', text: 'Ghost' },
    ]);
    check('fix8-3: fillFields counts ONLY verified matches (4/8)', /Filled 4\/8 fields:/.test(out), out.slice(0, 700));
    check('fix8-3: rejected text field reports MISMATCH and actual "BLOCKED"', /Reject Box.*MISMATCH.*BLOCKED/i.test(out), out.slice(0, 700));
    check('fix8-3: prevented checkbox reports MISMATCH', /Stubborn Check.*MISMATCH/i.test(out), out.slice(0, 700));
    check('fix8-3: reset select reports MISMATCH with Alpha', /Reset Select.*MISMATCH.*Alpha/i.test(out), out.slice(0, 700));
    check('fix8-3: vanished input reports read-back failure (not "Ghost")', /Vanish Input.*(?:READ-BACK FAILED|FAILED|mismatch)/i.test(out) && !/Vanish Input: "Ghost"/.test(out), out.slice(0, 700));
  }

  // ---- Bug 5: ambiguous click/type errors with candidate context + approval safety ----
  {
    await ab.openOnce(`${base}/ambig`);
    let clickErr = '';
    try { await ab.click({ text: 'Add to cart' }); } catch (e) { clickErr = e.message; }
    check('fix8-5: ambiguous click lists candidate refs with nearby context',
      /ambiguous|multiple/i.test(clickErr) && /Red Mug/.test(clickErr) && /Blue Bowl/.test(clickErr) && /\[\d+\]/.test(clickErr),
      clickErr);
    const placeApp = await tools.browser_click.approval({ text: 'Place Order' });
    check('fix8-5: browser_click approval stays critical on ambiguous Place Order buttons',
      placeApp?.critical === true && /Place Order/i.test(placeApp.reason || ''),
      JSON.stringify(placeApp));
  }

  // Typing or ticking must never send a form: only a click (which asks) or submit does.
  {
    const run = async (args) => {
      await ab.openOnce(`${base}/sends`);
      ab.onSignInPage = false;
      formsSent = 0;
      const out = await tools.browser_type.run(args).then(String, (e) => `THROWS ${e.message}`);
      await page.waitForTimeout(400);
      return out;
    };
    let out = await run({ fields: [{ label: 'Finish', text: 'yes' }] });
    check('fix9: batch text into a Submit button is refused and sends nothing', formsSent === 0 && /Finish: REFUSED/.test(out), `${formsSent} ${out.slice(0, 200)}`);
    out = await run({ fields: [{ label: 'Finish', check: true }] });
    check('fix9: batch tick on a Submit button is refused and sends nothing', formsSent === 0 && /Finish: REFUSED/.test(out), `${formsSent} ${out.slice(0, 200)}`);
    out = await run({ label: 'Finish', text: 'yes' });
    check('fix9: single text into a Submit button is refused and sends nothing', formsSent === 0 && /^THROWS Nothing was typed/.test(out), `${formsSent} ${out.slice(0, 200)}`);
    out = await run({ label: 'More options', text: 'yes' });
    check('fix9: text into another button does not click it', /^THROWS Nothing was typed/.test(out) && await page.title() !== 'opened', out.slice(0, 200));
    out = await run({ fields: [{ label: 'Size', text: '7' }, { label: 'Color', text: 'Blue' }], submit: true });
    check('fix9: a form with a field that did not take is not sent', formsSent === 0 && /NOT SUBMITTED: 1 field/.test(out), `${formsSent} ${out.slice(0, 300)}`);
    out = await run({ fields: [{ label: 'Color', text: 'Blue' }], submit: true });
    check('fix9: a form filled as asked is sent once', formsSent === 1, `${formsSent} ${out.slice(0, 200)}`);
    out = await run({ fields: [{ label: 'Code', text: '850-555-0100' }, { label: 'Agree to terms', check: true }] });
    check('fix9: a 10-character box takes the number as digits; the checkbox still ticks', /Filled 2\/2/.test(out) && await page.inputValue('[name=code]') === '8505550100' && await page.isChecked('[name=agree]'), out.slice(0, 300));
    await ab.openOnce(`${base}/sends`);
    ab.formUrl = `${base}/sends`;
    const guarded = await tools.browser_type.run({ fields: [{ label: 'Agree to terms', check: true }] }).then(String, (e) => e.message);
    ab.formUrl = null;
    check('fix9: ticking boxes on a form fill_form already filled is left to the user', /for the user to answer/.test(guarded) && !await page.isChecked('[name=agree]'), guarded.slice(0, 200));
  }

  {
    await ab.openOnce(`${base}/quotes`);
    const quotes = await ab.collectItems({ max_pages: 1, max_scrolls: 1 });
    check('items: cards without links are collected, and re-reads are not called duplicates',
      /^COMPLETE item extraction: 12 unique/.test(quotes) && /Saying number 12 .*Author 12/.test(quotes) && !/duplicate/.test(quotes), quotes.slice(0, 300));
    await ab.openOnce(`${base}/late-cards`);
    const late = await ab.collectItems({ max_pages: 1, max_scrolls: 1 });
    check('items: a page that grew before its new cards were drawn is PARTIAL', /^PARTIAL item extraction: 5 unique/.test(late), late.slice(0, 300));
    await ab.openOnce(`${base}/prose`);
    const prose = await ab.collectItems({ max_pages: 1, max_scrolls: 1 });
    check('items: plain paragraphs are not items, and finding none is never COMPLETE', /^PARTIAL item extraction: 0 unique/.test(prose), prose.slice(0, 300));
  }

  // Fields whose visible label says nothing: the code name in the page decides (1-3 personal, 4-6 not).
  {
    await ab.openOnce(`${base}/code-names`);
    const asks = [];
    for (let ref = 1; ref <= 6; ref++) asks.push(Boolean(await tools.browser_type.approval({ fields: [{ ref, text: 'sample value' }] })));
    check('fix8-1: phone_number, user_email, homeAddress ask; item_name, zip, quantity do not',
      JSON.stringify(asks) === JSON.stringify([true, true, true, false, false, false]), JSON.stringify(asks));
    await ab.openOnce(`${base}/bottom-list`);
    const all = await ab.collectItems({ max_pages: 1, max_scrolls: 6, max_items: 80 });
    check('fix8-6: a list that loads more only at the bottom is read to its real end', /^COMPLETE item extraction: 60 unique/.test(all) && /Bottom Item 60\b/.test(all), all.slice(0, 200));
    await ab.openOnce(`${base}/bottom-list`);
    const some = await ab.collectItems({ max_pages: 1, max_scrolls: 1, max_items: 80 });
    check('fix8-6: the same list stopped after one scroll says PARTIAL', /^PARTIAL item extraction: 40 unique/.test(some), some.slice(0, 200));
  }

  // ---- Bug 6: collectItems scroll-cap PARTIAL, slow-list wait, evaluate failure ----
  {
    await ab.openOnce(`${base}/grow-cap`);
    const growOut = await ab.collectItems({ max_pages: 1, max_scrolls: 2, max_items: 50 });
    check('fix8-6: collectItems reports PARTIAL when scroll cap hit while growing',
      /^PARTIAL item extraction:/.test(growOut) && /max_scrolls/i.test(growOut),
      growOut.slice(0, 400));

    await ab.openOnce(`${base}/slow-scroll`);
    const slowOut = await ab.collectItems({ max_pages: 1, max_scrolls: 2, max_items: 20 });
    check('fix8-6: collectItems waits past 600ms for slow 1500ms scroll list',
      /Slow Item 10/.test(slowOut) && /10 unique item\(s\)/.test(slowOut),
      slowOut.slice(0, 400));

    // Simulate evaluate failure
    const fakePage = {
      url: () => `${base}/grow-cap`,
      isClosed: () => false,
      evaluate: async () => { throw new Error('eval boom'); },
      waitForTimeout: async () => {},
    };
    const brokenAb = Object.assign(new AgentBrowser({ stateFile: null }), { page: fakePage });
    const evalFailOut = await brokenAb.collectItems({ max_pages: 1, max_scrolls: 1, max_items: 10 });
    check('fix8-6: evaluate failure reports PARTIAL (never COMPLETE)',
      /^PARTIAL item extraction:/.test(evalFailOut) && /fail|error/i.test(evalFailOut),
      evalFailOut);
  }

  // ---- Bug 7: extractCards preserves long query (>80 chars) ----
  {
    await ab.openOnce(`${base}/long-links`);
    const longOut = await ab.collectItems({ max_pages: 1, max_scrolls: 0, max_items: 10 });
    check('fix8-7: collectItems keeps all 5 products with >80-char query strings',
      /5 unique item\(s\)/.test(longOut) && /Long Link 1/.test(longOut) && /Long Link 5/.test(longOut),
      longOut);
  }

  // ---- Bug 8: waitForCondition plain text, CSS selectors, and unclear bare tag ----
  {
    await ab.openOnce(`${base}/wait-page`);
    for (const phrase of ['Form submitted', 'Total: $5', 'Select a size', 'Table of contents', 'Results: 12']) {
      const w = await ab.waitForCondition(phrase, 800);
      check(`fix8-8: waitForCondition matches text "${phrase}"`, w.matched === true, JSON.stringify(w));
    }
    for (const sel of ['ul > li', 'input:checked']) {
      const w = await ab.waitForCondition(sel, 800);
      check(`fix8-8: waitForCondition matches CSS "${sel}"`, w.matched === true, JSON.stringify(w));
    }
    const bareTag = await ab.waitForCondition('form', 800);
    check('fix8-8: waitForCondition matches bare tag "form" via CSS or text fallback', bareTag.matched === true, JSON.stringify(bareTag));
  }

  await context.close();
} finally {
  await browser.close();
  server.close();
  fs.rmSync(tmpDir, { recursive: true, force: true });
}

console.log(failed ? `\n${failed} check(s) failed` : '\nall checks passed');
process.exitCode = failed ? 1 : 0;
