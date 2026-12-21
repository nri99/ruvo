// Offline tests for shopping/browser fixes: variant availability extraction, Shopify/WooCommerce/JSON-LD
// parsing, ProductGroup facts, empty seller cleanup, bot-wall HTTP status detection, HTML entity decoding,
// hidden-radio swatch visibility in snapshotScript, and partial-result recovery on slow/timed-out loads.
// Run: node scripts/browser-shopping-fixes-test.mjs
import http from 'node:http';
import { chromium } from 'playwright';
import {
  AgentBrowser,
  detectBlock,
  extractProductVariants,
  formatVariantSummary,
  isTimeoutError,
  pageFacts,
  plainFetch,
} from '../server/browser.js';

let failed = 0;
const check = (name, ok, detail = '') => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${!ok && detail ? ` — ${detail}` : ''}`);
  if (!ok) failed++;
};

// 1. pageFacts: empty seller omitted, ProductGroup hasVariant summarized, >4 offers summarized cleanly.
const emptySeller = pageFacts([{
  '@type': 'Product',
  name: 'Trail Shoe',
  brand: { name: 'Altra' },
  offers: { '@type': 'Offer', price: '109.99', priceCurrency: 'USD', availability: 'https://schema.org/InStock', seller: {}, priceValidUntil: '2026-12-21' },
}]);
check('empty seller object does not produce "sold by ,"', !/sold by\s*,/i.test(emptySeller) && /\$109\.99, in stock, until 2026-12-21/.test(emptySeller), emptySeller);

const productGroup = pageFacts([{
  '@type': 'ProductGroup',
  name: "Women's Running Shoe",
  brand: { name: 'Altra' },
  hasVariant: [
    { '@type': 'Product', size: '6.5 D Wide', color: 'Black', offers: { price: '111.99', priceCurrency: 'USD', availability: 'https://schema.org/OutOfStock' } },
    { '@type': 'Product', size: '7 D Wide', color: 'Black', offers: { price: '111.99', priceCurrency: 'USD', availability: 'https://schema.org/InStock' } },
    { '@type': 'Product', size: '7.5 D Wide', color: 'Black', offers: { price: '124.99', priceCurrency: 'USD', availability: 'https://schema.org/InStock' } },
  ],
}]);
check('ProductGroup summarizes in-stock and out-of-stock variants', /2 in stock/.test(productGroup) && /7 D Wide/.test(productGroup) && /\$111\.99/.test(productGroup) && /1 out of stock/.test(productGroup) && /6\.5 D Wide/.test(productGroup), productGroup);

const productGroupNoVariants = pageFacts([{
  '@type': 'ProductGroup',
  name: 'Plain Group',
  brand: { name: 'Altra' },
  offers: { '@type': 'Offer', price: '129.99', priceCurrency: 'USD', availability: 'https://schema.org/InStock' },
}]);
check('ProductGroup without hasVariant still renders offer cleanly', /Plain Group · by Altra · \$129\.99, in stock/.test(productGroupNoVariants), productGroupNoVariants);

const manyOffers = pageFacts([{
  '@type': 'Product',
  name: 'Many Size Shoe',
  offers: [
    { '@type': 'Offer', name: '6', price: '111.99', availability: 'https://schema.org/OutOfStock' },
    { '@type': 'Offer', name: '6.5', price: '111.99', availability: 'https://schema.org/OutOfStock' },
    { '@type': 'Offer', name: '7', price: '111.99', availability: 'https://schema.org/InStock' },
    { '@type': 'Offer', name: '7.5', price: '111.99', availability: 'https://schema.org/OutOfStock' },
    { '@type': 'Offer', name: '8', price: '111.99', availability: 'https://schema.org/InStock' },
  ],
}]);
check('product with >4 offers summarizes in-stock labels instead of truncating to 4 anonymous entries', /2 in stock \(7 \$111\.99, 8 \$111\.99\)/.test(manyOffers) && /3 out of stock/.test(manyOffers), manyOffers);

// 2. extractProductVariants + formatVariantSummary (Shopify embedded JSON, WooCommerce, JSON-LD).
const shopifyHtml = `<html><body><script type="application/json" id="ProductJson-1">${JSON.stringify({
  product: {
    title: 'Torin 8 Wide',
    variants: [
      { option1: '6.5', option2: 'Wide', price: 11199, compare_at_price: 16000, available: false, sku: 'T8-65W' },
      { option1: '7', option2: 'Wide', price: 11199, compare_at_price: 16000, available: true, sku: 'T8-70W' },
      { option1: '8', option2: 'Wide', price: 11199, compare_at_price: 16000, available: true, sku: 'T8-80W' },
    ],
  },
})}</script></body></html>`;
const shopifyVariants = extractProductVariants(shopifyHtml);
check('Shopify embedded JSON extracts exact per-variant availability and cents prices',
  shopifyVariants.length === 3
  && shopifyVariants[0].label === '6.5 / Wide' && shopifyVariants[0].available === false && shopifyVariants[0].price === 111.99
  && shopifyVariants[1].label === '7 / Wide' && shopifyVariants[1].available === true && shopifyVariants[1].compareAt === 160,
  JSON.stringify(shopifyVariants));

const shopifySummary = formatVariantSummary(shopifyVariants);
check('formatVariantSummary separates in-stock and out-of-stock clearly',
  /\(2 in stock, 1 out of stock\)/.test(shopifySummary)
  && /In stock: 7 \/ Wide \(\$111\.99, was \$160\.00\), 8 \/ Wide \(\$111\.99, was \$160\.00\)/.test(shopifySummary)
  && /Out of stock: 6\.5 \/ Wide/.test(shopifySummary),
  shopifySummary);

const wooPayload = JSON.stringify([
  { is_in_stock: false, display_price: 94.5, display_regular_price: 145, sku: 'LP9-65', attributes: { attribute_size: '6.5', attribute_width: 'Wide' } },
  { is_in_stock: true, display_price: 94.5, display_regular_price: 145, sku: '', attributes: { attribute_size: '7', attribute_width: 'Wide' } },
  { is_in_stock: true, display_price: 99, display_regular_price: 145, sku: 'LP9-SKUONLY', attributes: {} },
]).replace(/"/g, '&quot;');
const wooVariants = extractProductVariants(`<form data-product_variations="${wooPayload}"></form>`);
check('WooCommerce data-product_variations extracts availability, attributes, and sku fallback',
  wooVariants.length === 3
  && wooVariants[0].available === false
  && wooVariants[1].available === true && wooVariants[1].label === '7 / Wide' && wooVariants[1].price === 94.5 && wooVariants[1].compareAt === 145
  && wooVariants[2].label === 'LP9-SKUONLY',
  JSON.stringify(wooVariants));

const ldHtml = `<script type="application/ld+json">${JSON.stringify({
  '@type': 'ProductGroup',
  name: 'Shoe',
  hasVariant: [
    { color: 'Gray', size: '6.5', offers: { price: '103.97', availability: 'https://schema.org/OutOfStock' } },
    { color: 'Gray', size: '7', offers: { price: '103.97', availability: 'https://schema.org/InStock' } },
  ],
})}</script>`;
const ldVariants = extractProductVariants(ldHtml);
check('JSON-LD ProductGroup variants extracted when no Shopify/Woo JSON present',
  ldVariants.length === 2 && ldVariants[0].available === false && ldVariants[1].available === true && ldVariants[1].price === 103.97,
  JSON.stringify(ldVariants));

check('empty or non-product HTML yields no variants', extractProductVariants('<html><body>Hello world</body></html>').length === 0);
check('formatVariantSummary returns empty string for empty list', formatVariantSummary([]) === '');

// 3. detectBlock + isTimeoutError.
check('detectBlock catches Akamai reference error', /bot check/.test(detectBlock('Access Denied', 'You don\'t have permission to access Reference #18.abc123def') || ''));
check('detectBlock catches HTTP 403 short body without banner text', /HTTP 403/.test(detectBlock('Error', 'Forbidden', 403) || ''));
check('detectBlock catches HTTP 429 short body', /HTTP 429/.test(detectBlock('Slow down', 'Too many requests', 429) || ''));
check('detectBlock catches HTTP 503 with bot check', /HTTP 503/.test(detectBlock('Just a moment...', 'Checking your browser', 503) || ''));
check('detectBlock does not flag normal page with reCAPTCHA privacy notice', detectBlock('Recalls Lookup', 'Enter your VIN to check safety recalls on your vehicle. '.repeat(5) + 'This site is protected by reCAPTCHA and the Google Privacy Policy and Terms of Service apply.', 200) === null);
check('isTimeoutError matches Playwright timeout errors', isTimeoutError(new Error('page.goto: Timeout 20000ms exceeded.')) && isTimeoutError(new Error('request timed out')) && !isTimeoutError(new Error('net::ERR_CONNECTION_RESET')));

// 4. Local HTTP fixtures: HTML entity decoding + Shopify sidecar + timed-out partial reads.
const server = http.createServer((req, res) => {
  if (req.url === '/entities') {
    res.setHeader('content-type', 'text/html; charset=utf-8');
    res.end('<title>Torin 8 &ndash; Wide &mdash; Sale &rsquo;26</title><main>' + 'Product details for running shoes with cushioning and fit. '.repeat(8) + '</main>');
    return;
  }
  if (req.url === '/products/demo-shoe') {
    res.setHeader('content-type', 'text/html; charset=utf-8');
    res.end('<html><head><title>Demo Shoe</title><link rel="stylesheet" href="https://cdn.shopify.com/theme.css">'
      + '<script type="application/ld+json">' + JSON.stringify({
        '@type': 'Product',
        name: 'Demo Shoe',
        offers: [
          { '@type': 'Offer', sku: 'D65', price: '99.00', availability: 'https://schema.org/OutOfStock' },
          { '@type': 'Offer', sku: 'D70', price: '99.00', availability: 'https://schema.org/InStock' },
        ],
      }) + '</script></head><body><main>Demo Shoe product description. Great trail grip and comfort. '.repeat(12) + '</main></body></html>');
    return;
  }
  if (req.url === '/products/demo-shoe.js') {
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({
      title: 'Demo Shoe',
      variants: [
        { option1: '6.5', option2: 'Wide', price: 9900, compare_at_price: 15000, available: false, sku: 'D65' },
        { option1: '7', option2: 'Wide', price: 9900, compare_at_price: 15000, available: true, sku: 'D70' },
      ],
    }));
    return;
  }
  if (req.url === '/slow-partial') {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.write('<html><head><title>Slow Results</title></head><body><main><ul>'
      + '<li class="s-item"><a href="https://example.test/item/1"><h3>Altra Lone Peak 9 Wide 7</h3></a><span class="s-item__price">$103.97</span></li>'
      + '<li class="s-item"><a href="https://example.test/item/2"><h3>Altra Torin 8 Wide 6.5</h3></a><span class="s-item__price">$111.99</span></li>'
      + '</ul><p>' + 'Loaded partial search result details for shopper verification. '.repeat(6) + '</p></main>');
    // Intentionally keep socket open so domcontentloaded never fires before timeout.
    setTimeout(() => { try { res.end('</body></html>'); } catch { /* closed */ } }, 12000);
    return;
  }
  res.writeHead(404);
  res.end('not found');
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;

const entPage = await plainFetch(`${base}/entities`, { conditionalCache: false, noImpit: true });
check('plainFetch decodes &ndash;, &mdash;, and &rsquo; in title', entPage.title === "Torin 8 \u2013 Wide \u2014 Sale '26", entPage.title);

const shopifySidecar = await plainFetch(`${base}/products/demo-shoe`, { conditionalCache: false, noImpit: true, allowLocalVariantProbe: true });
check('plainFetch enriches Shopify product pages from /products/<handle>.js',
  /Product variants \/ availability \(1 in stock, 1 out of stock\)/.test(shopifySidecar.text)
  && /In stock: 7 \/ Wide \(\$99\.00, was \$150\.00\)/.test(shopifySidecar.text)
  && /Out of stock: 6\.5 \/ Wide/.test(shopifySidecar.text),
  shopifySidecar.text.slice(0, 400));

// 5. Playwright checks: hidden-radio swatches in snapshotScript + partial recovery on openOnce/readOnce/extract.
const browser = await chromium.launch();
try {
  const ctx = await browser.newContext();
  const make = (page = null) => Object.assign(Object.create(AgentBrowser.prototype), {
    mode: 'headless',
    page,
    saveState() {},
    waitOutCheck: async () => {},
    waitForUser: async () => {},
    checkAction() {},
    trackData() {},
    settle: async () => {},
    screenshot: async () => {},
    downloadsNote: async () => '',
    withTab: async (fn) => { const p = await ctx.newPage(); try { return await fn(p); } finally { await p.close().catch(() => {}); } },
  });

  // Hidden-radio swatch labels
  const swatchPage = await ctx.newPage();
  await swatchPage.setContent(`
    <style>.sr-only { position: absolute; width: 1px; height: 1px; opacity: 0; }</style>
    <main>
      <input type="radio" id="s65" name="size" class="sr-only" disabled>
      <label for="s65" class="sold-out">6.5 Wide</label>
      <input type="radio" id="s70" name="size" class="sr-only" checked>
      <label for="s70">7 Wide</label>
      <button aria-pressed="true">Women's</button>
      <button aria-disabled="true">8.5 Wide</button>
    </main>
  `);
  const swatchSnap = await make(swatchPage).snapshot({ full: true });
  check('snapshotScript lists visually-hidden radio swatch labels with selected/unavailable state',
    /option "6\.5 Wide" \(unavailable\)/.test(swatchSnap)
    && /option "7 Wide" \(selected\)/.test(swatchSnap)
    && /button "Women's" \(selected\)/.test(swatchSnap)
    && /button "8\.5 Wide" \(disabled\)/.test(swatchSnap),
    swatchSnap);
  await swatchPage.close();

  // openOnce partial recovery on slow page
  const openPage = await ctx.newPage();
  const openOut = await make(openPage).openOnce(`${base}/slow-partial`, { timeoutMs: 2500 });
  check('openOnce returns partial snapshot when slow page times out after streaming HTML',
    /showing partial content loaded so far/.test(openOut) && /Altra Lone Peak 9 Wide 7/.test(openOut),
    openOut.slice(0, 300));
  await openPage.close();

  // readOnce partial recovery on slow page
  const readOut = await make().readOnce(`${base}/slow-partial`, 0, 2000, 'headless', '', null, { deadline: Date.now() + 4500 });
  check('readOnce returns partial text when slow page times out after streaming HTML',
    /partial read: page load timed out/.test(readOut) && /Altra Torin 8 Wide 6\.5/.test(readOut),
    readOut.slice(0, 300));

  // extract partial recovery on slow page
  const extOut = await make().extract(`${base}/slow-partial`, () => {
    const items = [...document.querySelectorAll('li.s-item')].map((el) => ({
      title: el.querySelector('h3')?.innerText || '',
      price: el.querySelector('.s-item__price')?.innerText || '',
    }));
    return { items };
  }, null, { waitMs: 2000, maxTotalMs: 4500 });
  check('extract returns partial items when slow page times out before domcontentloaded',
    extOut.partial === true && Array.isArray(extOut.items) && extOut.items.length === 2 && extOut.items[0].price === '$103.97',
    JSON.stringify(extOut));

  await ctx.close();
} finally {
  await browser.close();
  server.close();
}

console.log(failed ? `\n${failed} check(s) failed` : '\nall checks passed');
process.exit(failed ? 1 : 0);
