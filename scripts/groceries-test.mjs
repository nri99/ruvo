// Weekly-ad rows: what a buy-one-get-one costs for two, and how much an item is marked down.
// Run: node scripts/groceries-test.mjs
import { bogoPay, percentOff } from '../server/groceries.js';

let failed = 0;
const check = (name, ok) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}`); if (!ok) failed++; };

// A meal plan "under $40" listed 14 BOGO lines with no price and claimed the budget (2026-10-22).
check('BOGO "SAVE UP TO $6.99 LB": up to $6.99/lb for two', bogoPay({ sale_story: 'SAVE UP TO $6.99 LB, Buy 1 Get 1 FREE*' }) === 'up to $6.99/lb');
check('BOGO "SAVE UP TO $5.65": up to $5.65 for two', bogoPay({ sale_story: 'SAVE UP TO $5.65, Buy 1 Get 1 FREE*' }) === 'up to $5.65');
check('BOGO with an ad price: that price', bogoPay({ current_price: 4.99, sale_story: 'BOGO' }) === '$4.99');
check('BOGO with no price anywhere: nothing made up', bogoPay({ sale_story: 'BOGO BUY ONE GET ONE FREE*' }) === '');
check('percentOff: BOGO is half off', percentOff({ name: 'Chicken BOGO', sale_story: 'Buy 1 Get 1 FREE' }) === 50);
check('percentOff: "gluten-free" is not a price', percentOff({ name: 'Gluten-Free Bread', current_price: 4, original_price: 5 }) === 20);
check('percentOff: an ad typo over 70% is not trusted', percentOff({ name: 'Chicken Thighs', current_price: 2.39, original_price: 42.39 }) === 0);

// Multi-buy prices: "10/" before $10.00 is 10 for $10 (2026-10-24).
const { formatItem } = await import('../server/groceries.js');
check('"10/" $10: 10 for $10, $1.00 each', formatItem({ merchant_name: 'Albertsons', name: 'Ronco Pasta', current_price: 10, pre_price_text: '10/', sale_story: 'SAVE up to $11.90 When You Buy 10' }) === 'Albertsons: Ronco Pasta — 10 for $10.00 ($1.00 each), SAVE up to $11.90 When You Buy 10');
check('"2 for" $5: each price shown', formatItem({ merchant_name: 'Publix', name: 'Cereal', current_price: 5, pre_price_text: '2 for' }).includes('2 for $5.00 ($2.50 each)'));
check('a single price stays as it was', formatItem({ merchant_name: 'Publix', name: 'Eggs', current_price: 2.99 }) === 'Publix: Eggs — $2.99');
// Planted bugs here went unnoticed (mutate.mjs, 2026-10-31).
check('a $0 price isn\'t shown as $0.00', formatItem({ merchant_name: 'Publix', name: 'Eggs', current_price: 0, sale_story: 'BOGO' }) === 'Publix: Eggs — BOGO');
check('"1/" before a price is just the price', formatItem({ merchant_name: 'Publix', name: 'Eggs', current_price: 2.99, pre_price_text: '1/' }) === 'Publix: Eggs — $2.99');

// Real weekly ads (scripts/fixtures/grocery-ads-60614.json, public ad data saved 2026-10-24), read as if
// it were that day. Each expected answer is worked out from the raw ads here, not from the code.
{
  const fs = await import('node:fs');
  const fx = JSON.parse(fs.readFileSync(new URL('./fixtures/grocery-ads-60614.json', import.meta.url), 'utf8'));
  const now = Date.parse(fx.capturedAt);
  const src = async (_z, q) => fx.ads[q] || [];
  const { groceryDeals } = await import('../server/groceries.js');
  const running = (it) => !(Date.parse(it.valid_from) > now) && !(Date.parse(it.valid_to) < now);
  const out = await groceryDeals({ zip: '60614', query: 'chicken' }, { adSource: src, now });
  const items = out.split('\n').filter((l) => /^- /.test(l));
  const chicken = fx.ads.chicken.filter((it) => running(it) && /chicken/i.test(it.name) && Number(it.current_price) > 0);
  const cheapest = chicken.sort((a, b) => a.current_price - b.current_price)[0];
  check('ads: the cheapest chicken on sale today is near the top', items.slice(0, 3).some((l) => l.includes(cheapest.name.trim().slice(0, 30)) && l.includes(`$${Number(cheapest.current_price).toFixed(2)}`)));
  check('ads: every chicken line is chicken, none listed twice', items.length >= 10 && items.every((l) => /chicken/i.test(l)) && new Set(items).size === items.length);
  const expired = fx.ads.chicken.filter((it) => Date.parse(it.valid_to) < now).map((it) => it.name.trim());
  check('ads: no sale that ended before today', !items.some((l) => expired.some((n) => n && l.includes(n) && !chicken.some((c) => c.name.trim() === n))));
  const general = (await groceryDeals({ zip: '60614' }, { adSource: src, now })).split('\n').filter((l) => /^- /.test(l));
  const pcts = general.map((l) => Number((l.match(/about (\d+)% off/) || [])[1])).filter((n) => !Number.isNaN(n));
  // Deals with a price come first, then those the ad gives none for; in each part the biggest markdown leads (buy one get one: 50).
  const off = (l) => (/\[buy one, get one free/.test(l) ? 50 : Number((l.match(/about (\d+)% off\]/) || [])[1])), withPrice = (l) => /\$\d/.test(l.split(' — ')[1] || '');
  const parts = [general.filter(withPrice), general.filter((l) => !withPrice(l))].map((p) => p.map(off));
  check('ads: this week\'s biggest deals come most marked down first', pcts.length >= 5 && parts.every((p) => p.length && p.every((x, i) => !Number.isNaN(x) && (!i || x <= p[i - 1]))) && general.findIndex((l) => !withPrice(l)) === parts[0].length, JSON.stringify(parts));
  // Over 90% off is bad ad data, not a deal (a $9.99 ribeye "was $139.86", a case price): my first
  // version of this check expected it and was wrong.
  const deepest = Object.values(fx.ads).flat().filter((it) => running(it) && it.original_price > it.current_price && it.current_price > 0).map((it) => ({ it, off: (it.original_price - it.current_price) / it.original_price })).filter((x) => x.off <= 0.9).sort((a, b) => b.off - a.off)[0];
  check('ads: the deepest markdown in the ads is listed', general.some((l) => l.includes(deepest.it.name.trim().slice(0, 25))));
  check('ads: weekly deals are at least 25% off', pcts.every((p) => p >= 25));
  // Each food keeps its biggest markdowns: buy-one-get-one (half off) beats a 27-45% sale of the same food.
  // A planted sort bug kept the smaller ones and no test noticed (mutate.mjs, 2026-10-30).
  check('ads: each food\'s half-off deals are kept (Président cheese, Hanover vegetables)', general.some((l) => /Président Pub Cheese.*buy one, get one free/.test(l)) && general.some((l) => /Hanover Frozen Vegetables.*buy one, get one free/.test(l)));
  const bogo = (await groceryDeals({ zip: '60614', query: 'bogo' }, { adSource: src, now })).split('\n').filter((l) => /^- /.test(l));
  const bogoCount = Object.values(fx.ads).flat().filter((it) => running(it) && /buy 1 get 1 free|buy one,? get one free|bogo/i.test(`${it.sale_story} ${it.pre_price_text}`)).length;
  // "Buy 1 get 2 free" is the better one of them and leads.
  check('ads: asked for BOGO, buy-one-get-one deals lead', bogoCount > 0 && bogo.slice(0, 5).every((l) => /buy (?:1|one),? get (?:\d|one).{0,40}free/i.test(l)) && off(bogo[0]) >= 50, bogo[0]);
  const meats = (await groceryDeals({ zip: '60614', query: 'meats' }, { adSource: src, now })).split('\n').filter((l) => /^- /.test(l));
  check('ads: "meats" reads chicken, beef, pork and turkey ads', meats.length >= 5 && meats.some((l) => /beef|steak|ribeye/i.test(l)) && meats.some((l) => /chicken/i.test(l)));
  // Several foods in one query found nothing: "meat eggs bread cereal" was searched as one phrase (l12, 2026-12-18).
  const several = await groceryDeals({ zip: '60614', query: 'meat eggs bread cereal' }, { adSource: src, now });
  const severalLines = several.split('\n').filter((l) => /^- /.test(l));
  const fromAds = (food) => fx.ads[food].filter(running).map((it) => String(it.name || '').trim().slice(0, 25)).filter(Boolean);
  const has = (food) => severalLines.some((l) => fromAds(food).some((n) => l.includes(n)));
  check('ads: "meat eggs bread cereal" reads each food: meat, eggs, bread and cereal deals', /^Biggest deals on meat eggs bread cereal/.test(several) && ['chicken', 'beef', 'pork'].some(has) && has('eggs') && has('bread') && has('cereal'), several.slice(0, 300));
  const onlyCoffee = fromAds('coffee').filter((n) => !['chicken', 'beef', 'pork', 'ground turkey', 'eggs', 'bread', 'cereal'].some((f) => fromAds(f).includes(n)));
  check('ads: ...and nothing it didn\'t ask for (no coffee-only items)', !severalLines.some((l) => onlyCoffee.some((n) => l.includes(n))));
  const { foodList } = await import('../server/groceries.js');
  check('foodList: one food, a kind, or a word that isn\'t a food is searched as written', foodList('eggs') === null && foodList('meat') === null && foodList('chicken breast') === null && foodList('ground turkey') === null && foodList('bogo') === null);
  check('foodList: "chicken, milk and bread" and "dairy & produce" are lists', String(foodList('chicken, milk and bread')) === 'chicken,milk,bread' && String(foodList('dairy & produce')) === 'milk,cheese,butter,eggs,yogurt,fruit,vegetables');
  check('foodList: two foods are a list too ("eggs and cereal")', String(foodList('eggs and cereal')) === 'eggs,cereal');
  // A sale that hasn't started is listed after the ones running now (made-up items: the saved ads had none).
  const later = await groceryDeals({ zip: '60614', query: 'apples' }, { now, adSource: async () => [
    { name: 'Gala Apples', merchant_name: 'Store A', current_price: 0.79, valid_from: new Date(now + 3 * 864e5).toISOString(), valid_to: new Date(now + 9 * 864e5).toISOString() },
    { name: 'Honeycrisp Apples', merchant_name: 'Store B', current_price: 1.99, valid_from: new Date(now - 864e5).toISOString(), valid_to: new Date(now + 5 * 864e5).toISOString() },
  ] });
  const al = later.split('\n').filter((l) => /^- /.test(l));
  check('ads: a sale starting later comes after one running now, even if cheaper', /Honeycrisp/.test(al[0]) && /Gala/.test(al[1]) && /starts/.test(al[1]));
  const atStart = await groceryDeals({ zip: '60614', query: 'apples' }, { now, adSource: async () => [{ name: 'Gala Apples', merchant_name: 'Store A', current_price: 0.79, valid_from: new Date(now).toISOString(), valid_to: new Date(now + 5 * 864e5).toISOString() }] });
  check('ads: a sale that starts this very moment is running, not "starts"', /Gala/.test(atStart) && !/starts/.test(atStart));
  // The ad's link (goal-7, 2026-11-01): each listed chain with a known weekly-ad page gets it; others don't.
  const { adLinks } = await import('../server/groceries.js');
  const pub = await groceryDeals({ zip: '37172', query: 'meat' }, { now, adSource: async (_z, w) => (w === 'chicken' ? [
    { name: 'Just Bare Chicken Thighs', merchant_name: 'Publix', sale_story: 'BOGO SAVE UP TO $5.69', valid_from: new Date(now - 864e5).toISOString(), valid_to: new Date(now + 3 * 864e5).toISOString() },
    { name: 'Chicken Wings', merchant_name: 'Rouses Supermarkets', current_price: 3.99, original_price: 9.99, valid_from: new Date(now - 864e5).toISOString(), valid_to: new Date(now + 864e5).toISOString() },
  ] : []) });
  check('ads: a listed Publix deal comes with Publix\'s own weekly-ad link', pub.includes('Publix: https://www.publix.com/savings/weekly-ad') && !/Rouses Supermarkets: https/.test(pub));
  check('ads: one item\'s search links the ad too', (await groceryDeals({ zip: '37172', query: 'eggs' }, { now, adSource: async () => [{ name: 'Eggs', merchant_name: 'Winn-Dixie', current_price: 2.99, valid_from: new Date(now - 864e5).toISOString(), valid_to: new Date(now + 864e5).toISOString() }] })).includes('Winn-Dixie: https://www.winndixie.com/weeklyad'));
  check('ads: no known ad page, no link line', adLinks(['Store A', 'Rouses Supermarkets']) === '');
  const { percentOff } = await import('../server/groceries.js');
  check('ads: "Save $4" on a $6 price is 40% off', Math.round(percentOff({ name: 'x', current_price: 6, sale_story: 'Save $4' })) === 40);
  check('ads: a ZIP code is required', await groceryDeals({ query: 'eggs' }, { adSource: src, now }).then(() => false, (e) => /zip/i.test(e.message)));
  // "Sensible Portions Veggie Straws, Chips or Puffs" led vegetables at 59% off (2026-10-24).
  check('ads: veggie straws and vegetable juice aren\'t the vegetable deal', !general.some((l) => /veggie straws|vegetable juice/i.test(l)));
}

// Real weekly ads for the same ZIP two weeks later (scripts/fixtures/grocery-ads-60614-1106.json, saved
// 2026-11-06), when Jewel-Osco's ad gave 13 buy-one-get-one deals no price at all. Expected lines are
// worked out from the raw ads here.
{
  const fs = await import('node:fs');
  const fx = JSON.parse(fs.readFileSync(new URL('./fixtures/grocery-ads-60614-1106.json', import.meta.url), 'utf8'));
  const now = Date.parse(fx.capturedAt);
  const { groceryDeals, percentOff } = await import('../server/groceries.js');
  const out = await groceryDeals({ zip: '60614' }, { adSource: async (_z, q) => fx.ads[q] || [], now });
  const rows = out.split('\n').filter((l) => /^- /.test(l));
  // CVS: "Buy 1 get 2nd for $1 WITH CARD" on jerky with no price was listed four times as BOGO, half off.
  const jerky = fx.ads.beef.find((it) => /get 2nd for \$1/i.test(it.sale_story || ''));
  check('ads 11-06: "buy 1, get the 2nd for $1" isn\'t free or half off', !!jerky && percentOff(jerky) === 0 && !rows.some((l) => /jerky/i.test(l)));
  check('ads 11-06: the same ad item in other capitals is listed once', rows.filter((l) => /^- Jewel-Osco: Riceland Rice —/.test(l)).length === 1);
  // Deals with a price in the ad, 25%+ off (worked out by hand from the raw ads: $3.99 Stok cold brew was
  // 33% off from $5.99, $16.29 San Francisco Bay coffee 29% off from $22.99) were pushed off the 25 lines
  // by price-less BOGOs.
  check('ads 11-06: priced deals aren\'t pushed off by BOGOs with no price', rows.some((l) => /Stok Cold Brew Coffee — \$3\.99/.test(l)) && rows.some((l) => /San Francisco Bay .* — \$16\.29/.test(l)));
  const firstBare = rows.findIndex((l) => !/\$\d/.test(l));
  check('ads 11-06: priced lines first, then the ones with no price', firstBare > 0 && rows.slice(firstBare).every((l) => !/\$\d/.test(l)));
  // Every food whose ad has a 25%+ deal keeps one (pasta and butter only had price-less BOGOs).
  check('ads 11-06: each food with a deal keeps one, priced or not', rows.some((l) => /pasta/i.test(l)) && rows.some((l) => /butter/i.test(l)) && rows.some((l) => /ground turkey/i.test(l)) && rows.length === 25);
}

// Planted-bug edge: general search drops NOT_GROCERY chains (Best Buy), while an explicit item search keeps them.
{
  const { groceryDeals } = await import('../server/groceries.js');
  const now = Date.UTC(2027, 4, 10, 12, 0, 0);
  const adSource = async (_z, q) => {
    if (q !== 'deals' && q !== 'milk') return [];
    return [
      { name: 'Gallon Milk', merchant_name: 'Best Buy', current_price: 2.99, valid_from: new Date(now - 864e5).toISOString(), valid_to: new Date(now + 3 * 864e5).toISOString() },
      { name: 'Whole Milk', merchant_name: 'Publix', current_price: 3.49, valid_from: new Date(now - 864e5).toISOString(), valid_to: new Date(now + 3 * 864e5).toISOString() },
    ];
  };
  const specific = await groceryDeals({ zip: '60614', query: 'milk' }, { adSource, now });
  const general = await groceryDeals({ zip: '60614', query: 'deals' }, { adSource, now });
  check('specific item query keeps NOT_GROCERY stores while general query drops them',
    specific.includes('Best Buy: Gallon Milk') && !general.includes('Best Buy:') && general.includes('Publix: Whole Milk'));
}

console.log(failed ? `\n${failed} check(s) failed` : '\nall checks passed');
process.exit(failed ? 1 : 0);
