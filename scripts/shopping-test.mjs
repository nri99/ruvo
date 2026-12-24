// deal_search kind "product": prices only from each store's own product page.
// Run: node scripts/shopping-test.mjs
import { readFileSync } from 'node:fs';
import { comparePrices, productLinks, titleMatch, storesFor, factPrices } from '../server/shopping.js';
import { pageFacts, withShownPrice } from '../server/browser.js';

let failed = 0;
const check = (name, ok, detail = '') => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${!ok && detail ? ` (${String(detail).slice(0, 300)})` : ''}`); if (!ok) failed++; };

check('"PS5 Slim disc" matches "PlayStation 5 Disc Console Slim"', titleMatch('PS5 Slim disc', 'PlayStation 5 Disc Console Slim') === 1);
check('stores named in the request are the ones checked', storesFor('is it cheaper at Costco or Home Depot?').join() === 'costco,homedepot');
check('no stores named: the big four', storesFor('where is it cheapest?').join() === 'walmart,target,bestbuy,amazon');
const links = productLinks('1. PS5 Slim Controller Charging Stand\n   https://www.walmart.com/ip/Stand/1\n   x\n2. PlayStation 5 Disc Console Slim - Walmart.com\n   https://www.walmart.com/ip/PlayStation-5-Disc-Console-Slim/17816601985\n   y\n3. PS5 deals\n   https://www.walmart.com/browse/ps5\n   z', 'walmart', 'PS5 Slim disc');
check('the console ranks above an accessory; category pages are skipped', links[0].url.includes('17816601985') && links.length === 2);
check('a price shown on the page (no structured data) becomes a fact', /\$649\.00, price shown on the page/.test(pageFacts(withShownPrice([], { price: '$649.00', name: 'PS5' }))));
check('"See price in cart" is not a price', withShownPrice([], { price: 'See price in cart', name: 'X' }).length === 0);
check('open-box prices are flagged as unclear', factPrices('Facts this page publishes (its structured data):\n- Product: PS5 · $649.99, in stock; $577.99, in stock (several prices and the page doesn\'t say which is new: check before quoting the lowest)\n\n').unclear);

// 2026-12-23: a $250 Latitude E5440 (2014) and a 5430 passed for a Latitude 5440, "Restored" for new, and a store whose product page
// hides its price was given up on though its own search page shows it.
{
  const one = (q, title) => productLinks(`1. ${title}\n   https://www.walmart.com/ip/x/123`, 'walmart', q)[0]?.variant || '';
  check('a neighbouring model is not the item', ['Dell Latitude E5440 i5 laptop', 'Dell Latitude 5430 laptop'].every((t) => one('Dell Latitude 5440 laptop', t) === 'a different model') && one('Dell Latitude 5440 laptop', 'Restored Dell Latitude 5440 laptop') === 'refurbished or used');
  const same = [['Dell Latitude 5440 laptop', 'Dell Latitude 5440 14" Laptop'], ['PS5 Slim', 'PlayStation 5 Slim console'], ['RTX 4070', 'MSI RTX4070 Ventus'], ['Ninja air fryer', 'Ninja Airfryer 5 qt'], ['AA batteries 24 pack', 'AA Batteries, 24 Count'], ['1000 piece puzzle', 'Puzzle, 1,000-Piece'], ['eggs 12 count', 'Large Eggs, 1 dozen'], ['LG C4 65 inch', 'LG C4 65" OLED TV']];
  check('the same item written another way is', same.every(([q, t]) => one(q, t) === ''), same.filter(([q, t]) => one(q, t)).map(([q, t]) => `${t}: ${one(q, t)}`).join(' | '));
  const find = async () => '1. Dell Latitude 5440 Laptop\n   https://www.walmart.com/ip/Dell-Latitude-5440/111\n   x';
  const hid = async () => 'URL: w\nTitle: Walmart\n\nno price here', list = (rows) => async () => rows.map(([t, p, n], i) => `${i + 1}. ${t} | $${p} | https://www.walmart.com/ip/a/${n}`).join('\n');
  const run = (rows) => comparePrices(null, 'Dell Latitude 5440 laptop', { stores: ['walmart'] }, { search: find, read: hid, open: list(rows) });
  const shown = await run([['Dell Latitude E5440 Laptop', '249.99', 1], ['Dell Latitude 5440 Laptop i5', '899.00', 2], ['Restored Dell Latitude 5440 Laptop', '624.99', 3]]);
  check('a hidden price is read from the store\'s own search page, for the right model, new before used', /Walmart: \$899\.00/.test(shown) && /Cheapest found: Walmart at \$899\.00/.test(shown), shown);
  const used = await run([['Dell Latitude E5440 Laptop', '249.99', 1], ['Restored Dell Latitude 5440 Laptop', '624.99', 3]]);
  check('only used ones there: shown as used, never as the cheapest', /\$624\.99.*NOT the same item: refurbished or used/.test(used) && !/Cheapest found/.test(used) && !/249\.99/.test(used), used);
  const none = await run([['Dell Latitude E5440 Laptop', '249.99', 1]]);
  check('nothing right there: no price is claimed', /doesn't show its price/.test(none) && !/\$249/.test(none), none);
}

// The PS5 check of 2026-10-22: Amazon's page showed no price, and its "price" came from an old snippet.
const search = async (q) => (q.includes('walmart') ? '1. PlayStation 5 Disc Console Slim - Walmart.com\n   https://www.walmart.com/ip/PlayStation-5-Disc-Console-Slim/17816601985\n   Mar 30, 2026 ... $499'
  : q.includes('bestbuy') ? '1. PlayStation 5 Slim Console – 1TB - Best Buy\n   https://www.bestbuy.com/product/playstation-5-slim-console-1tb/JXHQ37TYLC\n   z'
    : q.includes('amazon') ? '1. PlayStation 5 console (slim)\n   https://www.amazon.com/PlayStation-5-console-slim/dp/B0CL61F39H?ref=x\n   $649 from Amazon (Mar 30, 2026)' : 'No results found.');
const read = async (u) => (u.includes('walmart') ? 'URL: w\nFacts this page publishes (its structured data):\n- Product: PlayStation 5 Disc Console Slim · $649.00, price shown on the page\n\nbody'
  : u.includes('bestbuy') ? 'Facts this page publishes (its structured data):\n- Product: PS5 · $649.99, in stock, sold by Best Buy\n\n' : 'URL: amazon\nTitle: Amazon.com\n\nSee all buying options');
const out = await comparePrices(null, 'PS5 Slim disc', { request: 'Walmart, Target, Best Buy or Amazon' }, { search, read });
check('Walmart and Best Buy prices from their pages', /Walmart: \$649\.00/.test(out) && /Best Buy: \$649\.99/.test(out));
check('Amazon: no price made up from the old snippet', /Amazon: the page doesn't show its price/.test(out) && !/Amazon: \$/.test(out) && !/\$499/.test(out));
check('Target: says nothing was found', /Target: no product page found/.test(out));
check('cheapest is named, among stores that showed a price', /Cheapest found: Walmart at \$649\.00 \(of the 2 stores/.test(out));
check('Amazon links lose their tracking', /amazon\.com\/PlayStation-5-console-slim\/dp\/B0CL61F39H(\s|$)/.test(out));
// goal-4's eggs (2026-10-31): a third grocery store. Kroger's page and its fact line as read live; stores
// the search doesn't read are named, not dropped.
{
  const kroger = await comparePrices(null, 'dozen large eggs', { stores: ['walmart', 'kroger', 'everman'] }, {
    search: async (q) => (q.includes('kroger') ? '1. Kroger® Grade A Large White Eggs, 12 ct\n   https://www.kroger.com/p/kroger-grade-a-large-white-eggs/0001111060903\n   x' : 'No results found.'),
    read: async () => 'Facts this page publishes (its structured data):\n- Product: Kroger® Grade A Large White Eggs, 12 ct · $1.59, in stock\n\n',
  });
  check('grocery: Kroger\'s egg price from its own page', /Kroger: \$1\.59/.test(kroger));
  check('grocery: a store the search doesn\'t read is named, with the ones it does', /everman: not a store this search reads \(it reads .*Kroger/.test(kroger));
  check('grocery: Kroger named in a request is checked', storesFor('eggs at Walmart or Kroger').join() === 'walmart,kroger');
  // goal-5: Costco had no egg page; the untried grocery chains are named.
  const costco = await comparePrices(null, 'dozen large eggs', { stores: ['walmart', 'costco'] }, {
    search: async (q) => (q.includes('walmart') ? '1. Great Value Large White Eggs, 12 Count\n   https://www.walmart.com/ip/Great-Value-Large-White-Eggs-12-Count/145051970\n   x' : 'No results found.'),
    read: async () => 'Facts this page publishes (its structured data):\n- Product: Great Value Large White Eggs, 12 Count · $1.67, price shown on the page\n\n',
  });
  check('grocery: a food with a store unpriced names the grocery chains not tried', /Costco: no product page found[\s\S]*grocery chains this search also reads: Kroger, Publix/.test(costco), costco);
  // goal-8 (2026-11-01): the web search found no product page at any store; each store with its own
  // search page names it, and a failed search says so.
  const none = await comparePrices(null, '1-gallon milk', { stores: ['walmart', 'aldi'] }, { search: async (q) => { if (q.includes('aldi')) throw new Error('rate limited'); return 'No results found.'; }, read: async () => '' });
  check('nothing found: the store\'s own search page to read instead', /Walmart: no product page found in search; read the store's own search page instead: https:\/\/www\.walmart\.com\/search\?q=1-gallon\+milk/.test(none), none);
  check('a failed search says it failed', /ALDI: the web search failed(\n|$)/.test(none), none);
  // goal-p2 (2026-11-07): with no product page in the web search, the store's own search page is read
  // here (Walmart's real pages for milk and bread, read 2026-11-07): the cheapest matching listing, its link.
  const fx = (q) => readFileSync(new URL(`./fixtures/walmart-search-${q}.txt`, import.meta.url), 'utf8');
  const opened = [];
  const open = async (u) => { opened.push(u); return fx(/milk/.test(u) ? '1+gallon+milk' : 'white+sandwich+bread'); };
  const milk = await comparePrices(null, '1 gallon milk', { stores: ['walmart'] }, { search: async () => 'No results found.', read: async () => '', open });
  check('no page in the web search: Walmart\'s own search page gives the cheapest gallon of milk and its link', /Walmart: \$2\.78[^\n]*Great Value[^\n]*Milk, Gallon[^\n]*https:\/\/www\.walmart\.com\/ip\/Great-Value-Whole-Vitamin-D-Milk-Gallon-Plastic-Jug-128-Fl-Oz\/10450114(\s|$)/.test(milk) && opened[0] === 'https://www.walmart.com/search?q=1+gallon+milk', milk);
  const bread = await comparePrices(null, 'white sandwich bread', { stores: ['walmart'] }, { search: async () => '', read: async () => '', open });
  check('...and the cheapest white sandwich bread, not a pricier loaf', /Walmart: \$1\.52[^\n]*White[^\n]*Bread[^\n]*walmart\.com\/ip\/Great-Value-White/.test(bread), bread);
  const nothing = await comparePrices(null, 'PS5 Slim disc', { stores: ['walmart'] }, { search: async () => '', read: async () => '', open: async () => fx('1+gallon+milk') });
  check('a search page with nothing matching falls back to naming the page', /Walmart: no product page found in search; read the store's own search page instead/.test(nothing), nothing);
  check('"1gal" in a title is "1-gallon"', titleMatch('1-gallon milk', 'Vitamin D Whole Milk - 1gal - Good & Gather™ : Target') === 1 && titleMatch('2 lb ground beef', 'Ground Beef 2lbs') === 1);
  const { groceryAlternatives } = await import('../server/shopping.js');
  check('grocery: not for a gadget, nor when every store priced', groceryAlternatives('PS5 Slim disc', ['walmart'], [{ store: 'Walmart' }]) === '' && groceryAlternatives('eggs', ['walmart'], [{ store: 'Walmart', price: 1.67 }]) === '');
  check('grocery: a $0 price (none read) still lists the other grocers', /Kroger/.test(groceryAlternatives('eggs', ['walmart'], [{ store: 'Walmart', price: 0 }])));
}
// A page whose title covers 3 of the query's 5 words (60%) is the cutoff that's still read; 2 of 5 isn't
// (made-up listings; a planted off-by-one went unnoticed, mutate.mjs 2026-10-31).
{
  const one = (title) => async () => `1. ${title}\n   https://www.homedepot.com/p/acme-drill/123456\n   x`;
  const page = async () => 'Facts this page publishes (its structured data):\n- Product: Acme drill · $89.00, in stock\n\n';
  const read3 = await comparePrices(null, 'Acme cordless drill 20V brushless', { stores: ['homedepot'] }, { search: one('Acme Cordless Drill Set'), read: page });
  check('shopping: a title with 60% of the words is read', /Home Depot: \$89\.00/.test(read3), read3.slice(0, 200));
  const read2 = await comparePrices(null, 'Acme cordless drill 20V brushless', { stores: ['homedepot'] }, { search: one('Acme Cordless Saw'), read: page });
  check('shopping: 40% isn\'t, and the closest title is named', /no page that matches .*closest: Acme Cordless Saw/.test(read2), read2.slice(0, 200));
}

// The first live run (2026-10-22): bundles at Walmart and Amazon, the digital edition at Target.
const { variantOf } = await import('../server/shopping.js');
check('a bundle is a different item', variantOf('PS5 Slim disc', 'PlayStation 5 Disc Console Slim - Marvel\'s Spider-Man 2 Bundle') === 'a bundle');
check('digital asked as disc is a different item', variantOf('PS5 Slim disc', 'PlayStation 5 Digital Console Slim') === 'the digital edition');
check('a reseller\'s console with skins is a different item', variantOf('PlayStation 5 Slim disc version', 'PlayStation 5 Slim Disc Version, 1TB SSD, AMD Ryzen Zen 8 Cores, Wireless Controller, Customized Full Body Skins') === 'a listing with add-ons');
check('the plain console is the item', variantOf('PS5 Slim disc', 'PlayStation 5 Disc Console Slim') === '');
check('a console with an extra controller is a bundle (l20-store-prices, $824.49 at Walmart)', variantOf('PlayStation 5 Slim disc version', 'PlayStation 5 Slim Console with Cosmic Red DualSense') !== '' && variantOf('PS5 DualSense controller', 'DualSense Wireless Controller with charging cable') === '');
// 2026-11-08: standard included controllers are not extras; a color alone proves no additional item.
for (const title of ['Nintendo Switch OLED Model with White Joy-Con Controllers', 'Nintendo Switch OLED with Joy-Con', 'PlayStation 5 Slim Console with DualSense controller', 'PlayStation 5 Slim Console with White DualSense', 'PS5 Slim Console with a White DualSense controller', 'PS5 Slim Console with Sony DualSense Wireless Controller']) {
  check(`normally included controller is not a bundle: ${title}`, variantOf(/Switch/.test(title) ? 'Nintendo Switch OLED' : 'PS5 Slim', title) === '');
}
for (const extra of ['extra DualSense controller', 'additional Cosmic Red DualSense', 'second wireless controller', '2x DualSense controllers', '2 x wireless controllers', '2×DualSense controllers', 'controllers x2', 'headset', 'two games']) {
  check(`added controller, headset or game is a bundle: ${extra}`, !!variantOf('PS5 Slim', `PlayStation 5 Slim Console with ${extra}`));
}
check('an added headset after a plus sign is a bundle', !!variantOf('PS5 Slim', 'PlayStation 5 Slim Console + gaming headset'));
check('a requested controller quantity is kept', variantOf('PS5 Slim with 2x DualSense controllers', 'PlayStation 5 Slim Console with 2x DualSense controllers') === '');
check('a requested bundle can contain extra controllers', variantOf('PS5 Slim bundle', 'PlayStation 5 Slim Console with an extra DualSense controller') === '');
check('a bundle the user asked for is the item', variantOf('PS5 bundle', 'PS5 Slim Spider-Man 2 Bundle') === '');
const ranked = productLinks('1. PlayStation 5 Disc Console Slim - Spider-Man 2 Bundle\n   https://www.walmart.com/ip/Bundle/5113183758\n   x\n2. PlayStation 5 Disc Console Slim\n   https://www.walmart.com/ip/PlayStation-5-Disc-Console-Slim/17816601985\n   y', 'walmart', 'PS5 Slim disc');
check('the plain console ranks above the bundle', ranked[0].url.includes('17816601985'));
const bundled = await comparePrices(null, 'PS5 Slim disc', { stores: ['walmart', 'bestbuy'] }, {
  search: async (q) => (q.includes('walmart') ? '1. PlayStation 5 Disc Console Slim - Spider-Man 2 Bundle\n   https://www.walmart.com/ip/Bundle/5113183758\n   x' : '1. PlayStation 5 Slim Console Disc\n   https://www.bestbuy.com/product/ps5/JXHQ37TYLC\n   z'),
  read: async (u) => `Facts this page publishes (its structured data):\n- Product: PS5 · ${u.includes('walmart') ? '$849.99' : '$649.99, new'}\n\n`,
});
check('only a bundle at a store: labeled, and not called the cheapest', /Walmart: \$849\.99 \[NOT the same item: a bundle/.test(bundled) && /Cheapest found: Best Buy at \$649\.99/.test(bundled));

// Food goes to the grocery ads, not store product pages (l18-budget-dinners, 2026-10-22).
const { isFood } = await import('../server/shopping.js');
check('food: rice, eggs, chicken breasts are food', ['rice 1 lb', 'eggs dozen', 'chicken breasts 2 lb', 'frozen vegetables'].every(isFood));
check('food: a rice cooker, coffee maker or PS5 is not', !['rice cooker', 'Keurig coffee maker', 'PS5 Slim disc', 'air fryer'].some(isFood));

// A cut title hides the add-ons; the address names them (Walmart, 2026-10-23).
const cut = productLinks('1. PlayStation 5 Slim Disc Version, 1TB SSD, AMD Ryzen Zen 8 Cores ...\n   https://www.walmart.com/ip/PlayStation-5-Slim-Disc-Version-PS5-Gaming-Console-Customized-Full-Body-Skins-C/5297072607\n   x', 'walmart', 'PlayStation 5 Slim disc version');
check('add-ons named only in the address are caught', cut[0]?.variant === 'a listing with add-ons', JSON.stringify(cut[0]));

// The same deal_search again in one task comes back at once with a note (l7-car-young, 2026-10-23).
// A food query with no ZIP answers without any network call, so this runs offline.
const { createTools, dealKey } = await import('../server/tools.js');
const fs = await import('node:fs'); const os = await import('node:os'); const path = await import('node:path');
const tools = createTools({ workspace: fs.mkdtempSync(path.join(os.tmpdir(), 'ds-')), messages: [], currentRequest: () => 'Plan cheap dinners', browser: { page: null } });
const once = await tools.deal_search.run({ kind: 'product', query: 'rice 1 lb' });
const twice = await tools.deal_search.run({ query: 'Rice 1 lb ', kind: 'product' });
const other = await tools.deal_search.run({ kind: 'product', query: 'eggs dozen' });
check('deal_search: the same search again returns the earlier result with a note', /already ran this exact search/.test(twice) && twice.endsWith(once));
check('deal_search: a different search runs normally', !/already ran/.test(other));
// travel_agent prices a young driver's car with deal_search itself and keeps it under the same key, so
// the agent asking for that car again gets it at once (l9-young-booked re-ran it, 2026-10-29). The
// travel agent's own args, and the agent's from that run (other order, a number given as a number):
const agent2 = { workspace: fs.mkdtempSync(path.join(os.tmpdir(), 'ds-')), messages: [], currentRequest: () => 'I am 22', browser: { page: null } };
const tools2 = createTools(agent2);
agent2.taskMemo = { searches: new Set(), reads: new Set(), deals: new Map([[dealKey({ kind: 'car', where: 'ABQ', pickup: '2026-12-14 17:00', dropoff: '2026-12-17 06:00', driver_age: 22 }), 'Car rentals at ABQ, 2026-12-14 17:00 to 2026-12-17 06:00 (3 rental days), cheapest first']]) };
const again = await tools2.deal_search.run({ kind: 'car', where: 'ABQ', pickup: '2026-12-14 17:00', dropoff: '2026-12-17 06:00', driver_age: 22 });
check('deal_search: a car the travel agent already priced comes back at once', /already ran this exact search/.test(again) && /Car rentals at ABQ/.test(again));
check('dealKey: the order and case of arguments do not matter, the values do', dealKey({ b: 'X ', a: 1 }) === dealKey({ a: '1', b: 'x' }) && dealKey({ a: 1 }) !== dealKey({ a: 2 }));

// The note after a price is kept with it (a planted bug went unnoticed, mutate.mjs 2026-11-01).
{
  const f = factPrices('Facts this page publishes (its structured data):\n- Product: PlayStation 5 Slim · $649.00, price shown on the page\n\n');
  check('fact prices: the price and its note', f.prices[0]?.value === 649 && f.prices[0]?.note === 'price shown on the page');
}


// 2026-11-08: serial search discovery, bounded overlapping product reads, unchanged evidence/order.
{
  let searches = 0, maxSearches = 0, reads = 0, maxReads = 0, overlap = false;
  const seen = [];
  const stores = ['walmart', 'target', 'bestbuy', 'amazon'];
  const urls = ['https://www.walmart.com/ip/PS5/1', 'https://www.target.com/p/ps5/-/A-1', 'https://www.bestbuy.com/product/ps5/1', 'https://www.amazon.com/dp/B0CL61F39H'];
  const result = await comparePrices(null, 'PS5', { stores }, {
    search: async (q) => {
      searches++; maxSearches = Math.max(maxSearches, searches); overlap ||= reads > 0;
      await new Promise((r) => setTimeout(r, 5));
      searches--; const i = stores.findIndex((s) => q.includes(s));
      return `1. PS5\n   ${urls[i]}\n   Old price $1`;
    },
    read: async (url) => {
      reads++; maxReads = Math.max(maxReads, reads); seen.push(url);
      await new Promise((r) => setTimeout(r, 20));
      reads--; return 'Facts this page publishes (its structured data):\n- Product: PS5 · $500.00, in stock\n\n';
    },
  });
  check('price pipeline: searches stay serial while product reads overlap them', maxSearches === 1 && overlap);
  check('price pipeline: at most two product pages, every store still verified', maxReads === 2 && seen.length === 4 && urls.every((u) => seen.includes(u)));
  const rows = result.split('\n').filter((l) => l.startsWith('- '));
  check('price pipeline: stable requested order and only live page prices', rows.length === 4 && ['Walmart', 'Target', 'Best Buy', 'Amazon'].every((s, i) => rows[i].startsWith('- ' + s + ': $500.00')) && !result.includes('$1'));
  const partial = await comparePrices(null, 'PS5', { stores: ['walmart', 'target'] }, {
    search: async (q) => `1. PS5\n   ${q.includes('walmart') ? urls[0] : urls[1]}`,
    read: async (u) => { if (u.includes('walmart')) throw new Error('blocked'); return 'Facts this page publishes:\n- Product: PS5 · $500.00, in stock\n\n'; },
  });
  check('price pipeline: one failed page does not discard another verified price', /Walmart: the page couldn't be read/.test(partial) && /Target: \$500\.00/.test(partial));
}


// Own-search pages still use one visible tab; its load can overlap the next serial web search.
{
  let opening = 0, maxOpen = 0, overlap = false, searches = 0;
  const result = await comparePrices(null, 'milk', { stores: ['walmart', 'target', 'amazon'] }, {
    search: async () => { searches++; overlap ||= opening > 0; await new Promise((r) => setTimeout(r, 5)); overlap ||= opening > 0; return 'No results found.'; },
    open: async () => { opening++; maxOpen = Math.max(maxOpen, opening); await new Promise((r) => setTimeout(r, 20)); opening--; return 'No results'; },
  });
  check('price pipeline: own-search fallback overlaps the next web lookup', overlap && searches === 3);
  check('price pipeline: own-search navigations stay serial, every store retained', maxOpen === 1 && /Walmart: no product page/.test(result) && /Target: no product page/.test(result) && /Amazon: no product page/.test(result));
}

// Last: Walmart stays left alone from here on.
  { let opened = 0; const wall = async () => { opened++; return 'URL: https://www.walmart.com/blocked?url=x\nTitle: Robot or human?\n\nPress & hold'; };
    const { resting } = await import('../server/shopping.js');
    const deps = { search: async () => '1. Dell Latitude 5440 Laptop\n   https://www.walmart.com/ip/Dell-Latitude-5440/111\n   x', read: async () => 'URL: w\nTitle: Walmart\n\nno price here', open: wall }, a = await comparePrices(null, 'Dell Latitude 5440 laptop', { stores: ['walmart'] }, deps), b = await comparePrices(null, 'Dell Latitude 5440 laptop', { stores: ['walmart'] }, deps);
    check('a store that asks for a human check is left alone and that is said', [a, b].every((x) => /human check right now/.test(x)) && opened === 1 && resting('walmart') && !resting('walmart', Date.now() + 3700000) && !resting('target'), `${opened} ${a}`); }
console.log(failed ? `\n${failed} check(s) failed` : '\nall checks passed');
process.exit(failed ? 1 : 0);
