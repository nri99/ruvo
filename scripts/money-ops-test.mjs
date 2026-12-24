// Comprehensive tests for the Passive Savings Pack & Active Income Pack:
// purchase/booking email parsing, bill-creep detection + scripts, early renewal scanning,
// multi-feed resale (ShopGoodwill, eBay typo, FB gating), auto-comp refresh, velocity scoring,
// flip inventory/ledger lifecycle, weekly staples digest, and early-bird job scout.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'as-moneyops-'));
process.env.AGENT_STUDIO_DATA = tmp;

let failed = 0;
const check = (name, ok, info = '') => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : ` (${info})`}`);
  if (!ok) failed++;
};

try {
  const moneyops = await import('../server/moneyops.js');
  const records = await import('../server/records.js');
  const watches = await import('../server/watches.js');
  const resale = await import('../server/resale.js');

  // 1. Purchase & travel confirmation parsing (Passive Savings)
  const amz = moneyops.parsePurchaseEmail({
    subject: 'Your Amazon.com order of Sony WH-1000XM5 Headphones',
    from: 'auto-confirm@amazon.com',
    text: 'Thanks for your order #112-9999999-8888888.\nItem: Sony WH-1000XM5 Wireless Headphones\nOrder Total: $329.99',
    date: '2026-12-02T10:00:00Z',
  });
  check('parsePurchaseEmail extracts retail order item, store, price & 30d window without order number',
    amz?.kind === 'product' && amz.store === 'amazon' && amz.paidPrice === 329.99 && amz.expiresAt === '2027-01-01' && !amz.args.query.includes('112-9999999'),
    JSON.stringify(amz));

  const car = moneyops.parsePurchaseEmail({
    subject: 'Hertz Reservation Confirmation at MSY',
    from: 'reservations@hertz.com',
    text: 'Your car rental reservation confirmation at MSY.\nPick-up Date: 2027-03-10\nReturn Date: 2027-03-14\nEstimated Total: $284.50',
  });
  check('parsePurchaseEmail extracts refundable car booking with airport and dates',
    car?.kind === 'car' && car.args.where === 'MSY' && car.paidPrice === 284.50 && car.expiresAt === '2027-03-10',
    JSON.stringify(car));

  const promo = moneyops.parsePurchaseEmail({
    subject: 'Flash sale: up to 50% off Sony WH-1000XM5',
    from: 'deals@store.com',
    text: 'Back in stock! Price: $299.99. Unsubscribe from daily deals.',
  });
  check('parsePurchaseEmail ignores marketing/flash-sale promos', promo === null);

  { // The day on the PC's clock, and only days that exist (2026-12-24).
    const night = new Date(2026, 11, 23, 23, 30);
    check('late in the evening it is still today', records.today(night) === '2026-12-23' && records.today(new Date(2026, 0, 5, 0, 5)) === '2026-01-05', records.today(night));
    const one = records.addRecord({ kind: 'bill', title: 'Due tonight', amount: 5, due: '2026-12-23' });
    check('a bill due today is still listed at 11:30 PM', records.upcoming(3, night).some((r) => r.title === 'Due tonight'));
    records.removeRecord((one.record || one).id);
    const bad = ['2027-02-30', '2027-13-01', '4/31/2027', 'June 31', '2027-02-29'].filter((d) => records.normalizeDate(d) !== null);
    check('a day that does not exist is refused; real ones, and a leap-day birthday, are kept', !bad.length && records.normalizeDate('2028-02-29') === '2028-02-29' && /^20(28|32|36|40)-02-29$/.test(records.normalizeDate('February 29')) && records.normalizeDate('3/3/2027') === '2027-03-03' && records.normalizeDate('') === '', bad.join());
  }
  { // A watch whose item is at the target already says so: no alert would come for that price (2026-12-24).
    const at = watches.targetNote({ price: 249.99 }, 250), above = watches.targetNote({ price: 260 }, 250);
    check('a watch already at its target says so at once', /ALREADY AT THE TARGET: \$249\.99/.test(at) && /ALREADY/.test(watches.targetNote({ price: 250 }, 250)), at);
    check('above it, or with no price found, it names the target; without a target it adds nothing', /Alert at or below \$250/.test(above) && !/ALREADY/.test(above + watches.targetNote(null, 250)) && watches.targetNote({ price: 5 }, null) === '');
    const tool = fs.readFileSync(new URL('../server/tools/travel.js', import.meta.url), 'utf8');
    check('all three kinds of watch use it', tool.split('targetNote(best, w.below)').length === 4 && !/lerted? at or below/.test(tool));
  }
  // 2. Bill creep detection + records update provenance + negotiation script
  records.addRecord({ kind: 'bill', title: 'Cox Internet', amount: 65, every: 'monthly', due: '2026-12-15', provider: 'Cox' });
  const r2 = records.addRecord({ kind: 'bill', title: 'Cox Internet', amount: 85, every: 'monthly', due: '2027-01-15', provider: 'Cox' });
  const creep = moneyops.detectBillCreep(r2.previous, r2.record);
  const noCreep = moneyops.detectBillCreep({ kind: 'bill', amount: 65 }, { kind: 'bill', amount: 66 });
  check('records.addRecord returns previous snapshot and detectBillCreep flags +$20/mo (+31%) = $240/yr with script',
    r2.updated && r2.previous?.amount === 65 && creep?.delta === 20 && creep?.annualDelta === 240 && /Cox/i.test(creep?.script || '') && noCreep === null,
    JSON.stringify(creep));

  // 3. Early renewal scanner (4-14 day horizon) + deduplication
  const fakeNow = () => Date.parse('2026-12-02T12:00:00Z');
  records.addRecord({ kind: 'subscription', title: 'Adobe Creative Cloud', amount: 59.99, every: 'monthly', due: '2026-12-12', provider: 'Adobe' });
  records.addRecord({ kind: 'policy', title: 'Renters Insurance', amount: 180, every: 'yearly', due: '2026-12-04', provider: 'Lemonade' });
  const renewals1 = moneyops.scanUpcomingRenewals(records.loadRecords(), { now: fakeNow });
  const renewals2 = moneyops.scanUpcomingRenewals(records.loadRecords(), { now: fakeNow });
  const adobeRenewal = renewals1.find((r) => /Adobe Creative Cloud/.test(r.title));
  check('scanUpcomingRenewals flags 10d subscription, skips 2d item, avoids fake hike claim, and deduplicates repeat runs',
    Boolean(adobeRenewal) && !renewals1.some((r) => /Renters Insurance/.test(r.title)) && !/increased from/i.test(adobeRenewal?.draft || '') && renewals2.length === 0,
    JSON.stringify(renewals1));

  // 4. Resale typo generator, ShopGoodwill JSON feed, FB Marketplace Connected Sites gate
  const typos = resale.ebayTypoQueries('Nintendo Switch OLED');
  check('ebayTypoQueries generates distinct typo queries on longest token',
    typos.length >= 2 && typos.every((q) => !/^Nintendo Switch OLED$/i.test(q)),
    JSON.stringify(typos));

  const sgOut = await resale.searchListings(null, { query: 'Nikon D3500', source: 'shopgoodwill,fb_marketplace', max_price: 300 }, {
    fbConnected: false,
    fetchShopGoodwill: async () => ({
      searchResults: {
        items: [
          { itemId: 901, title: 'Nikon D3500 DSLR Camera Body Tested', currentPrice: 165, shippingPrice: 12 },
          { itemId: 902, title: 'Nikon D3500 Broken For Parts', currentPrice: 40, shippingPrice: 10 },
        ],
      },
    }),
  });
  check('searchListings scans ShopGoodwill JSON, filters parts, and surfaces helpful FB Connected Sites note',
    sgOut.includes('$177.00 (ShopGoodwill') && !sgOut.includes('For Parts') && sgOut.includes('Connected Sites in Settings'),
    sgOut);

  // 5. Auto-comp refresh, velocity scoring, expiry, and Action Queue integration in watches.js
  const scoreFast = moneyops.scoreFlipOpportunity({ netProfit: 60, roiPct: 60, salesPerWeek: 6 });
  const scoreSlow = moneyops.scoreFlipOpportunity({ netProfit: 60, roiPct: 60, salesPerWeek: 0.4 });
  check('scoreFlipOpportunity ranks fast sell-through higher than slow items at same profit', scoreFast > scoreSlow);

  const wFlip = watches.addWatch({
    agentId: 'flip-test',
    kind: 'listing',
    args: { query: 'Steam Deck 512GB', source: 'ebay_bin' },
    everyHours: 0.5,
    flip: { sell_price: 320, min_profit: 60, platform: 'local' },
    best: { price: 290, store: 'eBay BIN', url: 'https://www.ebay.com/itm/1', line: 'eBay BIN: $290' },
    seenUrls: ['https://www.ebay.com/itm/1'],
    autoComps: true,
  });
  const wExpired = watches.addWatch({
    agentId: 'exp-test',
    kind: 'product',
    args: { query: 'Old Order Item', stores: ['amazon'] },
    expiresAt: '2026-12-01',
    best: { price: 100, store: 'Amazon', line: 'Amazon: $100' },
  });
  const savedW = watches.loadWatches();
  savedW.find((x) => x.id === wFlip.id).lastCheck = 0;
  savedW.find((x) => x.id === wFlip.id).compsRefreshedAt = 0;
  fs.writeFileSync(path.join(tmp, 'watches.json'), JSON.stringify(savedW, null, 1));

  const alerts = [];
  await watches.checkDue(null, (w, msg, imp) => alerts.push({ w, msg, imp }), {
    now: () => Date.parse('2026-12-02T12:00:00Z'),
    refreshComps: async () => ({ stats: { count: 8, p25: 340, median: 365, salesPerWeek: 6.2, velocity: 'Fast' } }),
    runSearch: async () => [
      'Live listings for "Steam Deck 512GB" (1 matches):',
      '',
      '1. $240.00 (eBay BIN) — Steam Deck 512GB Clean Bundle https://www.ebay.com/itm/999',
    ].join('\n'),
  });
  const afterW = watches.loadWatches().find((x) => x.id === wFlip.id);
  const flipAct = moneyops.getMoneyStatus().actions.find((a) => a.kind === 'flip_snipe' && a.url.includes('999'));
  check('watches.checkDue expires past post-purchase watch, auto-refreshes P25 comps, alerts & queues flip with draft',
    !watches.loadWatches().some((x) => x.id === wExpired.id)
    && afterW?.flip?.sell_price === 340
    && alerts.some((a) => /Stopped watching/.test(a.msg))
    && flipAct?.estDollars === 100
    && /RESALE LISTING DRAFT:/.test(flipAct?.draft || ''),
    JSON.stringify({ sellPrice: afterW?.flip?.sell_price, flipAct }));

  // 6. Resolve Action -> ROI Ledger + Flip Inventory lifecycle + Stale Inventory nudge
  moneyops.resolveMoneyAction(flipAct.id, { status: 'done', realizedDollars: 95 });
  const item = moneyops.addFlipItem({ title: 'Sony A7 II Body', buyPrice: 400, buyShip: 15, estSellPrice: 560, platform: 'local' });
  moneyops.markFlipListed(item.id, { listingPrice: 550 });
  const stateNow = moneyops.loadMoneyOps();
  stateNow.inventory.find((x) => x.id === item.id).listedAt = new Date(Date.parse('2026-11-10T12:00:00Z')).toISOString();
  fs.writeFileSync(path.join(tmp, 'money-ops.json'), JSON.stringify(stateNow, null, 1));
  const stale = moneyops.checkStaleInventory({ now: () => Date.parse('2026-12-02T12:00:00Z') });
  const sold = moneyops.markFlipSold(item.id, { soldPrice: 525 });
  const sum = moneyops.ledgerSummary();
  check('inventory sold + resolved action auto-post net profit to ROI ledger and stale (>14d) inventory is flagged',
    stale.length === 1 && sold.netProfit === 110 && sum.totalEarned === 205,
    JSON.stringify({ stale: stale.length, netProfit: sold?.netProfit, sum }));

  // 7. Weekly Staples Digest + Early-Bird Job Scout (zero-GPU)
  const staples = await moneyops.runWeeklyStaplesDigest(null, { weeklyStaples: { zip: '32401', items: ['chicken breast', 'eggs'] } }, {
    now: fakeNow,
    runGrocery: async (q) => `Weekly ads for ${q}:\n- Publix: ${q} BOGO $2.99`,
    runGas: async () => 'Cheapest: Circle K, 100 Main St at $2.79/gal.',
  });
  check('runWeeklyStaplesDigest combines grocery ads + gas and queues grocery_digest action',
    staples.summary.includes('Publix') && staples.summary.includes('$2.79/gal') && staples.action.kind === 'grocery_digest');

  const jobCfg = moneyops.updateMoneyConfig({
    dailyJobScout: { enabled: true, query: 'Security Analyst', location: 'Remote', minPay: 70000, remoteOnly: true, seenUrls: [] },
  });
  const scout1 = await moneyops.runEarlyBirdJobScout({ dailyJobScout: jobCfg.dailyJobScout }, {
    now: fakeNow,
    tracker: [{ key: 'acme|old role', url: 'https://jobs.example.com/old', apply: '' }],
    searchJobs: async () => [
      '- Junior Helpdesk | SlowCo | $45k Remote | https://jobs.example.com/1',
      '- SOC Analyst | SecureOps | $85k-$100k · Remote | https://jobs.example.com/2',
      '- Onsite Analyst | BankCorp | $90k · New York | https://jobs.example.com/3',
    ].join('\n'),
  });
  const scout2 = await moneyops.runEarlyBirdJobScout(moneyops.loadMoneyOps().config, {
    now: fakeNow,
    tracker: [],
    searchJobs: async () => '- SOC Analyst | SecureOps | $85k-$100k · Remote | https://jobs.example.com/2',
  });
  check('runEarlyBirdJobScout filters minPay/remoteOnly, queues top lead, and dedupes seen URLs',
    scout1.added === 1 && scout2.added === 0 && /SecureOps/.test(scout1.items[0].title),
    JSON.stringify({ s1: scout1.added, s2: scout2.added }));

  assert.equal(failed, 0);
} finally {
  fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}
console.log(failed ? `\n${failed} check(s) failed` : '\nall checks passed');
process.exitCode = failed ? 1 : 0;
