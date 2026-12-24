// Flip alerts & resale arbitrage tests: exact flip profit/ROI/fee math (money.js),
// product price parsing + background flip watch alerts (watches.js), toolpicker routing,
// and the flip-alerts playbook. Runs in a temp AGENT_STUDIO_DATA dir with no network/browser.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-studio-flip-'));
process.env.AGENT_STUDIO_DATA = tmpDir;

const { moneyMath, flipMetrics } = await import('../server/money.js');
const { addWatch, loadWatches, removeWatch, checkDue, cheapestProductOf } = await import('../server/watches.js');
const {
  ebaySoldUrl, ebayNewBinUrl, craigslistSearchUrl, craigslistRssUrl, craigslistSubdomain,
  parseCraigslistRss, analyzeComps, soldComps, searchListings, parseListingResults,
} = await import('../server/resale.js');
const { createTools } = await import('../server/tools.js');
const { shortlist } = await import('../server/toolpicker.js');

let failed = 0;
const check = (name, ok, info = '') => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok || !info ? '' : ` (${info})`}`);
  if (!ok) failed++;
};
const near = (a, b, eps = 0.01) => Math.abs(a - b) <= eps;

// 2026-11-27 loop: models fill unused fields with 0 or "". A filler fee_percent: 0 must not erase the platform's fee
// (eBay on $340: 13.25% = $45.05 + $0.30 = $45.35), but a real custom fee without a platform still applies (5% of $340 = $17).
{
  const filler = flipMetrics({ buy_price: 229.99, sell_price: 340, platform: 'ebay', fee_percent: 0, fixed_fee: '' });
  check('filler fee_percent 0 keeps the eBay preset fee', near(filler.platformFee, 45.35), String(filler.platformFee));
  const custom = flipMetrics({ buy_price: 100, sell_price: 340, fee_percent: 5 });
  check('a real custom fee still applies', near(custom.platformFee, 17), String(custom.platformFee));
  const override = flipMetrics({ buy_price: 100, sell_price: 340, platform: 'ebay', fee_percent: 10 });
  check('a nonzero custom fee overrides the preset', near(override.platformFee, 34), String(override.platformFee));
}
// 2026-11-27 loop: eBay's sold page came back with no listings at all (sign-in/bot wall) and comps said "no matching
// completed sales found" for a common GPU. An empty page is not evidence of zero sales.
{
  const out = await soldComps(null, { query: 'RTX 4070', condition: 'used' }, { extract: async () => ({ items: [] }) });
  check('an empty eBay sold page is reported as unreadable, not as no sales', /couldn't read/i.test(out) && !/no matching completed sales/i.test(out), out.slice(0, 160));
}

try {
  // 1. Exact flip profit math (independently computed expected values)
  {
    // Buy $200 + 7% tax ($14) + $0 shipping = $214.00 total buy
    // Sell $350 on eBay: 13.25% ($46.375) + $0.30 = $46.68 fee + $15 ship = $61.68 selling cost
    // Net payout = 350 - 61.68 = $288.32; Net profit = 288.32 - 214 = $74.32
    // Max pre-tax buy for $75 min profit = (288.32 - 75) / 1.07 = $199.36
    const m = flipMetrics({
      buy_price: 200, sell_price: 350, platform: 'ebay',
      buy_tax_percent: 7, sell_shipping: 15, min_profit: 75,
    });
    check('eBay flip math: totalBuy, platformFee, netProfit, meetsTarget=false',
      near(m.totalBuy, 214) && near(m.platformFee, 46.68) && near(m.netProfit, 74.32) && m.meetsTarget === false && near(m.maxBuyPreTax, 199.36),
      JSON.stringify(m));

    const out = await moneyMath({
      action: 'flip', buy_price: 190, sell_price: 350, platform: 'ebay',
      buy_tax_percent: 7, sell_shipping: 15, min_profit: 75,
    });
    check('money action flip PASS formatting includes net profit, ROI, and PASS',
      out.includes('PASS') && out.includes('$85.02') && out.includes('eBay (13.25% + $0.30)'),
      out);

    // Poshmark under $15 flat $2.95 vs >= $15 20%
    const poshLow = flipMetrics({ buy_price: 4, sell_price: 12, platform: 'poshmark' });
    const poshHigh = flipMetrics({ buy_price: 20, sell_price: 50, platform: 'poshmark' });
    check('Poshmark flat $2.95 under $15 and 20% at/above $15',
      near(poshLow.platformFee, 2.95) && near(poshLow.netProfit, 5.05) && near(poshHigh.platformFee, 10) && near(poshHigh.netProfit, 20));

    // Facebook shipped $0.80 minimum fee vs 10%
    const fbMin = flipMetrics({ buy_price: 2, sell_price: 6, platform: 'facebook_shipped' });
    const fbPct = flipMetrics({ buy_price: 20, sell_price: 60, platform: 'facebook_shipped' });
    check('Facebook shipped $0.80 min fee and 10% above $8',
      near(fbMin.platformFee, 0.80) && near(fbPct.platformFee, 6.00));

    // Local cash 0% and custom override
    const local = flipMetrics({ buy_price: 100, sell_price: 160, platform: 'local' });
    const custom = flipMetrics({ buy_price: 100, sell_price: 200, platform: 'ebay', fee_percent: 5, fixed_fee: 1 });
    check('local 0% fee and custom fee_percent/fixed_fee override',
      near(local.platformFee, 0) && near(local.netProfit, 60) && near(custom.platformFee, 11) && near(custom.netProfit, 89));

    let badErr = '';
    try { flipMetrics({ buy_price: 10, sell_price: 20, platform: 'bogus_site' }); } catch (e) { badErr = e.message; }
    check('unknown platform throws a clear error', /Unknown platform/i.test(badErr), badErr);
  }

  // 2. cheapestProductOf parses comparePrices output and skips non-matching variants
  {
    const sample = [
      'Prices for "Sony WH-1000XM5", each read from the store\'s own product page just now (before tax and shipping):',
      'COUNTS: STORES WITHOUT COMPARABLE PRICE=1',
      '- Walmart: $249.00 [NOT the same item: refurbished or used; this store\'s search showed no exact match]: Sony WH-1000XM5 Refurb https://www.walmart.com/ip/111',
      '- Best Buy: $279.99: Sony WH-1000XM5 Wireless Headphones https://www.bestbuy.com/site/222',
      '- Target: $299.99: Sony WH-1000XM5 Wireless Headphones https://www.target.com/p/333',
      '- Amazon: the page doesn\'t show its price to automated readers; open the link to see it https://www.amazon.com/dp/B09XS7JWHH',
    ].join('\n');
    const best = cheapestProductOf(sample);
    check('cheapestProductOf skips variant and picks cheapest comparable store + URL',
      best?.price === 279.99 && best?.store === 'Best Buy' && best?.url === 'https://www.bestbuy.com/site/222',
      JSON.stringify(best));
    check('cheapestProductOf returns null when no comparable price exists',
      cheapestProductOf('No store page showed a price.') === null);
  }

  // 3. Product flip watch lifecycle + background checkDue alerts + pricehistory recording
  {
    const t0 = Date.parse('2026-11-27T12:00:00Z');
    const w = addWatch({
      agentId: 'flip-agent',
      kind: 'product',
      args: { query: 'Sony WH-1000XM5', stores: ['bestbuy', 'walmart'] },
      everyHours: 6,
      flip: { sell_price: 340, min_profit: 60, platform: 'ebay', buy_tax_percent: 7, sell_shipping: 12 },
      best: { price: 299.99, store: 'Best Buy', url: 'https://www.bestbuy.com/site/222', line: 'Best Buy: $299.99 — https://www.bestbuy.com/site/222' },
    });
    // Override lastCheck to t0 for deterministic clock
    const saved = loadWatches();
    saved[0].lastCheck = t0;
    fs.writeFileSync(path.join(tmpDir, 'watches.json'), JSON.stringify(saved, null, 1));

    const alerts = [];
    const alert = (watch, msg, important) => alerts.push({ id: watch.id, msg, important });

    // 3a. Flat price -> no alert
    let priceNow = 299.99;
    const mockSearch = async () => `- Best Buy: $${priceNow.toFixed(2)}: Sony WH-1000XM5 https://www.bestbuy.com/site/222`;
    await checkDue(null, alert, { now: () => t0 + 7 * 3600000, runSearch: mockSearch });
    check('flat price emits no alert', alerts.length === 0, JSON.stringify(alerts));

    // 3b. Price drops to $199.99 -> totalBuy $213.99, sell $340 -> fee $45.35 + $12 ship -> net payout $282.65 -> profit $68.66 >= $60!
    priceNow = 199.99;
    await checkDue(null, alert, { now: () => t0 + 14 * 3600000, runSearch: mockSearch });
    check('crossing into flip profit target emits important Flip alert with profit, ROI, store and link',
      alerts.length === 1 && alerts[0].important === true && /Flip alert for Sony WH-1000XM5/.test(alerts[0].msg)
      && alerts[0].msg.includes('$199.99 at Best Buy') && alerts[0].msg.includes('$68.66 net profit')
      && alerts[0].msg.includes('https://www.bestbuy.com/site/222'),
      JSON.stringify(alerts));

    // 3c. Price stays at $199.99 -> no duplicate spam
    await checkDue(null, alert, { now: () => t0 + 21 * 3600000, runSearch: mockSearch });
    check('steady profitable price does not spam duplicate flip alerts', alerts.length === 1, JSON.stringify(alerts));

    // 3d. Price drops further to $189.99 (+$10.70 profit) -> fires updated Flip alert
    priceNow = 189.99;
    await checkDue(null, alert, { now: () => t0 + 28 * 3600000, runSearch: mockSearch });
    check('materially better flip price emits updated Flip alert', alerts.length === 2 && /Flip alert/.test(alerts[1].msg), JSON.stringify(alerts));

    // 3e. Price history was recorded in AGENT_STUDIO_DATA/price-history.json
    const hist = JSON.parse(fs.readFileSync(path.join(tmpDir, 'price-history.json'), 'utf8'));
    check('product watch records lowest price in price-history.json',
      hist['product sony wh-1000xm5']?.some((e) => e.p === 189.99),
      JSON.stringify(hist));

    // 3f. removeWatch removes it
    check('removeWatch removes the product watch', removeWatch(w.id) && loadWatches().length === 0);
  }

  // 4. eBay Sold Comps & Sell-Through (resale.js)
  {
    check('URL builders: eBay sold, eBay BIN, and Craigslist subdomains',
      ebaySoldUrl('RTX 4070', { condition: 'used' }).includes('LH_Sold=1&LH_Complete=1&_sop=13&LH_ItemCondition=3000')
      && ebayNewBinUrl('RTX 4070', { maxPrice: 400 }).includes('LH_BIN=1&_sop=10&_udhi=400')
      && craigslistSubdomain('San Francisco, CA') === 'sfbay'
      && craigslistSubdomain('Denver, CO 80202') === 'denver'
      && craigslistSearchUrl('RTX 4070', { city: 'Denver, CO', maxPrice: 350 }).startsWith('https://denver.craigslist.org/search/sss?query=RTX%204070&sort=date&max_price=350'));

    const fixedNow = Date.parse('2026-11-27T12:00:00Z');
    const rawSales = [
      // Clean sales: totals 420, 440, 450, 460, 480 -> P25=440, median=450, P75=460, avgShip=10
      { title: 'NVIDIA RTX 4070 Founders Edition 12GB', price: 410, shipping: 10, soldDate: 'Nov 26, 2026', condition: 'Pre-Owned', url: 'https://www.ebay.com/itm/1001' },
      { title: 'ASUS Dual RTX 4070 12GB GPU', price: 440, shipping: 0, soldDate: 'Nov 25, 2026', condition: 'Pre-Owned', url: 'https://www.ebay.com/itm/1002' },
      { title: 'MSI RTX 4070 Ventus 2X 12GB', price: 435, shipping: 15, soldDate: 'Nov 24, 2026', condition: 'Pre-Owned', url: 'https://www.ebay.com/itm/1003' },
      { title: 'Gigabyte RTX 4070 Windforce 12GB', price: 450, shipping: 10, soldDate: 'Nov 22, 2026', condition: 'Pre-Owned', url: 'https://www.ebay.com/itm/1004' },
      { title: 'PNY RTX 4070 12GB Graphics Card', price: 465, shipping: 15, soldDate: 'Nov 20, 2026', condition: 'Open Box', url: 'https://www.ebay.com/itm/1005' },
      // Should be filtered: parts, empty box, accessory, unrelated, outlier
      { title: 'NVIDIA RTX 4070 12GB FOR PARTS NOT WORKING', price: 120, shipping: 10, soldDate: 'Nov 26, 2026', condition: 'For parts or not working', url: 'https://www.ebay.com/itm/2001' },
      { title: 'GIGABYTE GeForce RTX 4070 SUPER (BOX)', price: 30, shipping: 8, soldDate: 'Nov 25, 2026', condition: 'Pre-Owned', url: 'https://www.ebay.com/itm/2002' },
      { title: 'RTX 4070 Replacement Heatsink Cooling Fan Shroud', price: 35, shipping: 5, soldDate: 'Nov 24, 2026', condition: 'Used', url: 'https://www.ebay.com/itm/2005' },
      { title: 'RTX 4070 Power Cable Adapter', price: 15, shipping: 0, soldDate: 'Nov 24, 2026', condition: 'New', url: 'https://www.ebay.com/itm/2003' },
      { title: 'GTX 1060 6GB Graphics Card', price: 80, shipping: 10, soldDate: 'Nov 23, 2026', condition: 'Pre-Owned', url: 'https://www.ebay.com/itm/2004' },
    ];
    const stats = analyzeComps('RTX 4070', rawSales, { now: () => fixedNow });
    check('analyzeComps filters junk/parts/(BOX)/heatsink/accessories and computes P25, median, shipping, velocity',
      stats.count === 5 && stats.skipped === 5 && near(stats.p25, 440) && near(stats.median, 450)
      && near(stats.p75, 460) && near(stats.avgShipping, 10) && stats.velocity === 'Steady',
      JSON.stringify(stats));

    let calls = 0;
    const retryReport = await soldComps(null, { query: 'RTX 4070', condition: 'used' }, {
      now: () => fixedNow,
      extract: async (u) => {
        calls++;
        return u.includes('LH_ItemCondition=3000') ? { items: [] } : { items: rawSales };
      },
    });
    check('soldComps retries without condition filter when conditioned sold search returns 0 items',
      calls === 2 && retryReport.includes('Conservative comp (25th percentile): $440.00'),
      `calls=${calls} ${retryReport.slice(0, 120)}`);

    const compReport = await soldComps(null, { query: 'RTX 4070' }, {
      now: () => fixedNow,
      extract: async () => ({ items: rawSales }),
    });
    check('soldComps formats conservative P25, median, sell-through, and tip',
      compReport.includes('Conservative comp (25th percentile): $440.00')
      && compReport.includes('Median sold total: $450.00')
      && compReport.includes('Sell-through pace:')
      && compReport.includes('https://www.ebay.com/itm/1001'),
      compReport);

    const blockedReport = await soldComps(null, { query: 'RTX 4070' }, {
      extract: async () => { throw new Error('www.ebay.com: bot check'); },
    });
    check('soldComps surfaces site block errors instead of claiming 0 sales',
      /couldn't read eBay sold listings \(www\.ebay\.com: bot check\)/.test(blockedReport),
      blockedReport);
  }

  // 5. Craigslist + eBay BIN listing scanner & sniping watch (resale.js + watches.js)
  {
    const stubExtract = async (url) => {
      if (url.includes('craigslist.org')) {
        return {
          items: [
            { title: 'NVIDIA RTX 4070 12GB works great', price: 310, shipping: 0, location: 'Denver', url: 'https://denver.craigslist.org/sop/d/rtx-4070/111.html' },
            { title: 'RTX 4070 empty box only', price: 20, shipping: 0, location: 'Denver', url: 'https://denver.craigslist.org/sop/d/box/222.html' },
          ],
        };
      }
      return {
        items: [
          { title: 'ASUS RTX 4070 12GB GPU', price: 325, shipping: 15, url: 'https://www.ebay.com/itm/555001' },
          { title: 'MSI RTX 4070 broken for parts', price: 110, shipping: 10, url: 'https://www.ebay.com/itm/555002' },
        ],
      };
    };
    const listingText = await searchListings(null, { query: 'RTX 4070', source: 'both', city: 'Denver, CO', max_price: 360 }, { extract: stubExtract, fetchRss: async () => '' });
    const parsed = parseListingResults(listingText);
    check('searchListings merges Craigslist + eBay BIN cheapest first and filters junk/parts',
      parsed.length === 2
      && parsed[0].price === 310 && parsed[0].store.startsWith('Craigslist') && parsed[0].url.includes('111.html')
      && parsed[1].price === 340 && parsed[1].store === 'eBay BIN' && parsed[1].url.includes('555001'),
      JSON.stringify(parsed));

    // Craigslist structured RSS feed parsing (no browser needed!)
    const sampleRss = `<?xml version="1.0" encoding="UTF-8"?><rdf:RDF><item><title><![CDATA[NVIDIA RTX 4070 12GB (Denver) $295]]></title><link>https://denver.craigslist.org/sop/d/rtx-4070/777.html</link><dc:date>2026-11-27T10:00:00Z</dc:date></item></rdf:RDF>`;
    const rssItems = parseCraigslistRss(sampleRss);
    check('craigslistRssUrl and parseCraigslistRss parse structured RSS without browser',
      craigslistRssUrl('RTX 4070', { city: 'Denver' }).endsWith('&format=rss')
      && rssItems.length === 1 && rssItems[0].price === 295 && rssItems[0].location === 'Denver' && rssItems[0].url.includes('777.html'),
      JSON.stringify(rssItems));
    let browserCalledForCl = false;
    const rssScan = await searchListings(null, { query: 'RTX 4070', source: 'craigslist', city: 'Denver' }, {
      fetchRss: async () => sampleRss,
      extract: async () => { browserCalledForCl = true; return { items: [] }; },
    });
    check('searchListings uses Craigslist RSS first and skips browser when RSS succeeds',
      !browserCalledForCl && rssScan.includes('$295.00') && rssScan.includes('777.html'), rssScan);

    // Sniping watch: 0.25h interval, baseline seenUrls, alert ONLY on NEW qualifying listings
    const t0 = Date.parse('2026-11-27T12:00:00Z');
    const sw = addWatch({
      agentId: 'snipe-agent',
      kind: 'listing',
      args: { query: 'RTX 4070', source: 'both', city: 'Denver, CO', max_price: 360 },
      everyHours: 0.25,
      flip: { sell_price: 440, min_profit: 80, platform: 'ebay', sell_shipping: 15 },
      best: parsed[0],
      seenUrls: parsed.map((p) => p.url),
    });
    check('listing watch allows 0.25h (15 min) sniping interval and stores seenUrls',
      sw.everyHours === 0.25 && sw.seenUrls?.length === 2, JSON.stringify(sw));

    const saved = loadWatches();
    saved[0].lastCheck = t0;
    fs.writeFileSync(path.join(tmpDir, 'watches.json'), JSON.stringify(saved, null, 1));

    const snipeAlerts = [];
    const onAlert = (watch, msg, important) => snipeAlerts.push({ id: watch.id, msg, important });

    // 5a. Same listings -> 0 alerts
    await checkDue(null, onAlert, { now: () => t0 + 20 * 60000, runSearch: async () => listingText });
    check('listing watch does not re-alert on baselined seenUrls', snipeAlerts.length === 0, JSON.stringify(snipeAlerts));

    // 5b. Brand-new $260 Craigslist listing drops -> sell $440 - $58.60 eBay fee - $15 ship = $366.40 payout -> $106.40 net profit >= $80!
    const withNewSnipe = [
      'Live listings for "RTX 4070" (2 matches, cheapest first):',
      '1. $260.00 (Craigslist denver, Aurora) — NVIDIA RTX 4070 12GB mint https://denver.craigslist.org/sop/d/rtx-4070/999.html',
      '2. $310.00 (Craigslist denver, Denver) — NVIDIA RTX 4070 12GB works great https://denver.craigslist.org/sop/d/rtx-4070/111.html',
    ].join('\n');
    await checkDue(null, onAlert, { now: () => t0 + 40 * 60000, runSearch: async () => withNewSnipe });
    check('new qualifying listing triggers Flip snipe alert with exact profit, ROI, source, and URL',
      snipeAlerts.length === 1 && snipeAlerts[0].important === true
      && snipeAlerts[0].msg.includes('Flip snipe for')
      && snipeAlerts[0].msg.includes('$260.00 on Craigslist')
      && snipeAlerts[0].msg.includes('$106.40 net profit')
      && snipeAlerts[0].msg.includes('999.html'),
      JSON.stringify(snipeAlerts));

    // 5c. Next check still sees 999.html -> no duplicate snipe alert
    await checkDue(null, onAlert, { now: () => t0 + 60 * 60000, runSearch: async () => withNewSnipe });
    check('seen snipe listing does not fire a duplicate alert', snipeAlerts.length === 1, JSON.stringify(snipeAlerts));
    check('removeWatch cleans up listing watch', removeWatch(sw.id) && loadWatches().length === 0);
  }

  // 6. Toolpicker routing for flip/comps/sniping prompts + playbook exists
  {
    const available = Object.keys(createTools({ workspace: process.cwd(), messages: [], currentRequest: () => '', browser: { page: null } }));
    const flipTools = new Set(shortlist('Check eBay sold comps and snipe Craigslist Denver for RTX 4070 flips over $80 net profit', available)?.names || available);
    check('sold comps / Craigslist snipe prompt selects deal_search, watch_price, and money',
      ['deal_search', 'watch_price', 'money'].every((t) => flipTools.has(t)),
      [...flipTools].join(','));
    const pbPath = path.resolve('playbooks/flip-alerts.md');
    check('playbooks/flip-alerts.md exists with comps and listing sniping instructions',
      fs.existsSync(pbPath) && /kind: "comps"/.test(fs.readFileSync(pbPath, 'utf8')) && /kind: "listing"/.test(fs.readFileSync(pbPath, 'utf8')));
  }
// What the owner's own watches really listed (2026-12-23): sold items, neighbouring models, a screwdriver kit, a plush cow.
{
  const { filterListings, otherModel, hoursLeft } = await import('../server/resale.js');
  const keep = (q, title, condition = 'used') => filterListings(q, [{ title, price: 20 }], { condition }).kept.length === 1;
  const yes = [['New Nintendo 3DS XL', 'New Nintendo 3DS XL Red Console with Super Smash Bros'], ['Sony WH-1000XM4', 'Sony WH-1000XM4 Bluetooth Headphones'], ['TI-84 Plus CE', 'Ti 84 Plus Ce Graphing Calculator'], ['RTX 4070', 'MSI RTX 4070 Ventus 2X 12GB'], ['iPhone 13', 'Apple iPhone 13 128GB Blue'], ['Dell Latitude 5440 16GB', 'Dell Latitude 5440 i7 laptop'], ['KitchenAid mixer', 'KitchenAid Artisan stand mixer red'], ['Sony WH-1000XM4', 'Sony WH-1000XM4 headphones with case and cable'], ['TI-84 Plus CE', 'TI-84 Plus CE calculator w/ charger']];
  const no = [['New Nintendo 3DS XL', 'Nintendo 3DS XL'], ['New Nintendo 3DS XL', 'New Nintendo 3DS XL Edition Box & Manual (No console)'], ['New Nintendo 3DS XL', 'Nintendo 3DS Switch Screwdriver Kit Repair Tool'], ['Sony WH-1000XM4', 'SOLD Sony WH-1000XM4'], ['Sony WH-1000XM4', 'Sony WH-1000XM5 Wireless Headphones'], ['Sony WH-1000XM4', 'Sony WH-CH720N Wireless Headphones'], ['TI-84 Plus CE', 'Way to Celebrate Plush Cow Face Journal'], ['TI-84 Plus CE', 'TI-84 calculator'], ['TI-84', 'TI-841 thing calculator'], ['RTX 4070', 'Gigabyte RTX 4070 Ti Gaming'], ['iPhone 13', 'iPhone 13 Pro Max 256GB'], ['Sony WH-1000XM4', 'Hard case with strap for Sony WH-1000XM4'], ['Sony WH-1000XM4', 'Stand for Sony WH-1000XM4'], ['TI-84 Plus CE', 'Charger cable for TI-84 Plus CE']];
  check('the model asked for is kept', yes.every(([q, t]) => keep(q, t)), yes.filter(([q, t]) => !keep(q, t)).map(([q, t]) => `${t}: ${otherModel(q, t, { condition: 'used' })}`).join(' | '));
  check('sold items, other models and things for it are dropped', !no.some(([q, t]) => keep(q, t)), no.filter(([q, t]) => keep(q, t)).map(([, t]) => t).join(' | '));
  check('"New" is only part of the name when a used one is wanted', keep('New balance shoes 990', 'Balance shoes 990', 'new') && !keep('New Nintendo 3DS XL', 'Nintendo 3DS XL', 'used'));
  check('time left is read', hoursLeft('3d 23h') === 95 && Math.abs(hoursLeft('2h 30m') - 2.5) < 1e-9 && hoursLeft('') === null);
  const row = (itemId, currentPrice, remainingTime, more = {}) => ({ itemId, title: 'Texas Instruments TI-84 Plus CE Calculator', currentPrice, remainingTime, numBids: 1, shippingPrice: 0, buyNowPrice: 0, ...more });
  const text = await searchListings(null, { query: 'TI-84 Plus CE', source: 'shopgoodwill', condition: 'used' }, { fetchShopGoodwill: async () => ({ searchResults: { items: [row(1, 7.99, '3d 23h'), row(2, 18, '2h 5m'), row(3, 30, '5d 1h', { buyNowPrice: 30 })] } }) });
  const priced = parseListingResults(text);
  check('an opening bid is no price: only an auction about to end or a buy-now one counts', priced.length === 2 && priced.map((x) => x.price).join() === '18,30' && /still running[\s\S]*\$7\.99 bid, 1 bid, 3d 23h left/.test(text), text);
}

// A watch and an auction: seen at its opening bid days ago, it is news again in its last hours, and never called a price to buy at.
{
  const said = [], url = 'https://shopgoodwill.com/item/77', t0 = Date.now();
  const w = addWatch({ agentId: 'auction-agent', kind: 'listing', args: { query: 'TI-84 Plus CE', source: 'shopgoodwill', condition: 'used' }, everyHours: 1, below: 22, seenUrls: [url], best: { price: 8.47, title: 'Calculator screwdriver kit', url: 'https://x.example' } });
  const text = `Live listings\n\n1. $18.00 (ShopGoodwill, auction bid, 2h 5m left) — Texas Instruments TI-84 Plus CE ${url}`;
  const look = (hours, answer) => checkDue(null, (_w, msg) => said.push(msg), { now: () => t0 + hours * 3600000, runSearch: async (_b, _k, a) => (a.query === 'TI-84 Plus CE' ? answer : '') });
  await look(2, 'Live listings\n\nNo matching listings found right now.');
  check('a saved "cheapest" that is not the item is forgotten', !loadWatches().find((x) => x.id === w.id).best);
  await look(4, text); await look(6, text);
  const mine = said.filter((m) => m.includes(url));
  check('an auction about to end is told once, as a bid', mine.length === 1 && /auction: the bid so far, 2h 5m left; it can still go up/.test(mine[0]), JSON.stringify(mine));
  removeWatch(w.id);
}

} finally {
  fs.rmSync(tmpDir, { recursive: true, force: true });
}

console.log(failed ? `\n${failed} check(s) failed` : '\nall checks passed');
process.exitCode = failed ? 1 : 0;
