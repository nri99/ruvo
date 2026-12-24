// Product prices across stores, each read from the store's own product page right now. A PS5 price
// check gave Amazon's "current price" from a search snippet dated seven months earlier, when Amazon's
// own page showed no price (2026-10-22). Here a price comes only from the product page itself (its
// structured data or its marked price box, see browser.js pageFacts); a store whose page hides the
// price says so, with the link. Used by deal_search kind "product".
import { webSearch } from './search.js';

export const STORES = {
  walmart: { name: 'Walmart', host: 'walmart.com', product: /^https?:\/\/(www\.)?walmart\.com\/ip\//i, search: 'https://www.walmart.com/search?q=' },
  target: { name: 'Target', host: 'target.com', product: /^https?:\/\/(www\.)?target\.com\/p\//i },
  bestbuy: { name: 'Best Buy', host: 'bestbuy.com', product: /^https?:\/\/(www\.)?bestbuy\.com\/(site|product)\//i },
  amazon: { name: 'Amazon', host: 'amazon.com', product: /^https?:\/\/(www\.)?amazon\.com\/(.+\/)?(dp|gp\/product)\/[A-Z0-9]{10}/i, search: 'https://www.amazon.com/s?k=' },
  costco: { name: 'Costco', host: 'costco.com', product: /^https?:\/\/(www\.)?costco\.com\/.+\.product\.\d+\.html/i },
  homedepot: { name: 'Home Depot', host: 'homedepot.com', product: /^https?:\/\/(www\.)?homedepot\.com\/p\//i },
  lowes: { name: "Lowe's", host: 'lowes.com', product: /^https?:\/\/(www\.)?lowes\.com\/pd\//i },
  // Grocery chains that sell online: goal-4 asked for eggs at "one more grocery store", tried a third
  // store 30 times, and every one was dropped as unknown (2026-10-31).
  kroger: { name: 'Kroger', host: 'kroger.com', product: /^https?:\/\/(www\.)?kroger\.com\/p\//i },
  samsclub: { name: "Sam's Club", host: 'samsclub.com', product: /^https?:\/\/(www\.)?samsclub\.com\/(ip|p)\//i },
  aldi: { name: 'ALDI', host: 'aldi.us', product: /^https?:\/\/(www\.)?aldi\.us\/product\//i },
  wholefoods: { name: 'Whole Foods', host: 'wholefoodsmarket.com', product: /^https?:\/\/(www\.)?wholefoodsmarket\.com\/product\//i },
  publix: { name: 'Publix', host: 'publix.com', product: /^https?:\/\/(www\.)?publix\.com\/pd\//i },
};
export const DEFAULT_STORES = ['walmart', 'target', 'bestbuy', 'amazon'];

// Groceries: priced from weekly ads (groceries.js), not store product pages. Everyday foods by name;
// a gadget or appliance that names a food ("rice cooker", "coffee maker", "egg cooker") isn't one.
const FOOD = /\b(rice|pasta|spaghetti|noodles|beans|lentils|eggs?|milk|bread|tortillas?|chicken|beef|pork|turkey|ham|bacon|sausage|fish|salmon|tuna|shrimp|cheese|butter|yogurt|cereal|oats|oatmeal|flour|sugar|coffee|tea|vegetables?|veggies|broccoli|carrots?|potato(es)?|onions?|tomato(es)?|lettuce|spinach|peppers?|fruit|bananas?|apples?|oranges?|berries|grapes|sauce|soup|peanut butter|juice|chips|snacks?|frozen pizza|groceries|produce|meat)\b/i;
const NOT_FOOD = /\b(cooker|maker|machine|grinder|blender|mixer|toaster|oven|fryer|kettle|grill|pan|pot|skillet|dispenser|container|storage|bowl|plate|mug|press|scale|thermometer|console|game|toy|shirt|book)s?\b/i;
export const isFood = (query) => FOOD.test(String(query)) && !NOT_FOOD.test(String(query));
// The stores the USER named, out of those the agent passed. Food is priced on a store's own product pages only for
// stores the user asked about ("the cheapest milk at Walmart"); a store the agent picked itself gets this week's ad
// price instead. 2026-11-17 l18-budget-dinners: with the ad prices in hand, the agent re-checked each item on
// Publix, Winn-Dixie, Walmart and ALDI product pages (regular prices, never matching the ad) for 14 minutes and ran
// out of time without a total.
const storeKey = (s) => String(s).toLowerCase().replace(/[^a-z]/g, '');
export const userNamedStores = (stores, request) => {
  const said = storeKey(request);
  return (Array.isArray(stores) ? stores : String(stores || '').split(',')).map(storeKey).filter((s) => s && said.includes(s));
};

// Store keys from what the user wrote ("Best Buy, Walmart"), else the default four.
export function storesFor(text = '') {
  const t = String(text).toLowerCase().replace(/[^a-z]/g, '');
  const named = Object.keys(STORES).filter((k) => t.includes(k) || t.includes(STORES[k].name.toLowerCase().replace(/[^a-z]/g, '')));
  return named.length ? named : DEFAULT_STORES;
}

const STOP = new Set(['the', 'a', 'an', 'and', 'or', 'for', 'with', 'of', 'in', 'on', 'to', 'new', 'buy', 'price', 'cheapest', 'console', 'version', 'edition']);
// Sizes written as one word count as the unit: Target's "Whole Milk - 1gal" is "1-gallon milk" (goal-8).
const UNITS = { gal: 'gallon', gals: 'gallon', gallons: 'gallon', ct: 'count', lbs: 'lb', pound: 'lb', pounds: 'lb', ounce: 'oz', ounces: 'oz' };
const words = (s) => String(s).toLowerCase().replace(/[^a-z0-9 ]/g, ' ').replace(/(\d)([a-z])/g, '$1 $2').split(/\s+/)
  .map((w) => UNITS[w] || w).filter((w) => w.length > 1 && !STOP.has(w));
// How much of the query a product title covers (0-1): "PS5 Slim disc" vs "PlayStation 5 Slim Console".
export function titleMatch(query, title) {
  const q = words(query).map((w) => (w === 'ps5' ? 'playstation' : w));
  const t = new Set(words(title).flatMap((w) => (w === 'ps5' ? ['playstation', '5'] : [w])));
  if (!q.length) return 0;
  return q.filter((w) => t.has(w) || [...t].some((x) => x.startsWith(w) || w.startsWith(x))).length / q.length;
}

const flatTitle = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');
// The model asked for, not its neighbour: a WH-1000XM3 is not a WH-1000XM4, a 3DS XL is not a New 3DS XL (2026-12-23: half of
// what a watch called "Sony WH-1000XM4" listed was another model or already sold). '' when it is that model, else what's missing.
const VARIANT = ['xl', 'xs', 'ce', 'pro', 'max', 'plus', 'ultra', 'mini', 'lite', 'oled', 'slim', 'air', 'se', 'ti', 'super'];
export function otherModel(query, title, { condition = '', digits = 1 } = {}) {
  const alike = (s) => String(s || '').toLowerCase().replace(/\bps ?([2-5])\b/g, 'playstation $1');
  const q = alike(query), t = alike(title), flat = flatTitle(t), words = new Set(t.match(/[a-z0-9]+/g) || []);
  const asked = new Set(q.match(/[a-z0-9]+/g) || []);
  // "wh-1000xm4", "ti-84", "3ds", "5440": a word with a digit in it, however the title spaces it.
  let before = '';
  for (const w of q.match(/[a-z0-9]+(?:-[a-z0-9]+)*/g) || []) {
    const prev = before; before = w;
    if (!/\d/.test(w) || /^(19|20)\d\d$|^\d{1,5}(gb|tb|mb|in|inch|mm|cm|ft|pack|pk|ct|v|w|wh|hz|mah|oz|lb|lbs|qt|ml|l|g|kg|k|p)$/.test(w)) continue;
    const last = w.split('-').filter((x) => /\d/.test(x)).at(-1);
    if (last.length < digits) continue; // "2 pack", "12 count": stores write those many ways
    // "ti-84" is not in "ti-841", and "4070" is in "RTX 4070 12GB" and "RTX4070"; a Latitude E5440 (2014) is no Latitude 5440 (2023).
    const lead = (w.split('-').length > 1 ? w.split('-').at(-2) : prev).replace(/[^a-z]/g, '');
    if (/^\d+$/.test(last) ? !new RegExp('(?<![a-z0-9])(?:' + (lead || '-') + ')?' + last + '(?!\\d)').test(t.replace(/(\d),(?=\d{3})/g, '$1')) : !flat.includes(last)) return w;
    // "RTX 4070 Ti" or "iPhone 13 Pro" when the plain one was asked for.
    const more = t.match(new RegExp('(?<![a-z0-9])' + last + '[ -]?(ti|super|xt|xl|pro|max|plus|ultra|mini|lite|oled|se)\\b'))?.[1];
    if (more && !asked.has(more)) return 'not the ' + more;
  }
  for (const v of VARIANT) if (asked.has(v) && !words.has(v) && !(v === 'plus' && t.includes('+')) && !(v === 'air' && /\bair/.test(t)) && !new RegExp('\\d' + v + '\\b').test(t)) return v;
  // "New Nintendo 3DS XL", used: "New" is part of its name.
  if (/^new\b/.test(q) && String(condition).toLowerCase() === 'used' && !words.has('new')) return 'new';
  return '';
}

// A listing that isn't the item asked for: a bundle (a game or extras included), the digital edition
// when the disc one was asked for, or the reverse. Asked for the PS5 Slim disc, the first live run
// priced Walmart's Spider-Man 2 bundle ($849.99) and Amazon's Astro Bot bundle ($999.99) and Target's
// digital edition (2026-10-22). Returns what's different, or ''.
export function variantOf(query, title) {
  const q = String(query).toLowerCase();
  const t = String(title).toLowerCase();
  if (/\bbundle\b|\bwith\b.+\b(game|bundle|edition)\b|\bcombo\b|\bkit\b/.test(t) && !/\b(bundle|combo|kit)\b/.test(q)) return 'a bundle';
  // 2026-11-08: consoles normally include controllers. "With White Joy-Con Controllers" or "with
  // DualSense" alone is not evidence of extras; require extra/quantity wording, or an added headset/game.
  const controller = '(?:dualsense|controllers?|joy[- ]?cons?|gamepads?)';
  const extraController = new RegExp(`\\b(?:extra|additional|second|2nd|two|2)\\s+(?:[\\w-]+\\s+){0,4}${controller}\\b|\\b2\\s*[x×]\\s*(?:[\\w-]+\\s+){0,4}${controller}\\b|\\b${controller}\\s*[x×]\\s*2\\b`);
  // A PS5 comes with a white DualSense: one in another color named after "with" is a second controller
  // (Walmart's "PS5 Slim Console with Cosmic Red DualSense", $824.49, lessons-p3's l20-store-prices).
  // Only a real color counts, not "a White", "Sony" or "Wireless" (Codex's review-2 #4).
  const coloredDualsense = /\bwith\s+(?:an?\s+)?(?:cosmic|midnight|starlight|nova|galactic|volcanic|sterling|cobalt|chroma|grey|gray|camo(?:uflage)?|red|blue|black|pink|purple|silver|indigo|teal|pearl)\b(?:\s+[a-z-]+){0,2}\s+dualsense\b/;
  if (coloredDualsense.test(t) && !/\bdualsense\b/.test(q) && !/\b(bundle|combo|kit)\b/.test(q)) return 'a bundle with an extra controller';
  const withHeadset = /(?:\bwith\b|[+&])[^,|]{0,40}\bheadsets?\b/;
  const withGame = /(?:\bwith\b|[+&])[^,|]{0,40}\bgames?\b/;
  if (!/\b(bundle|combo|kit)\b/.test(q) && ((extraController.test(t) && !extraController.test(q))
    || (withHeadset.test(t) && !/\bheadsets?\b/.test(q)) || (withGame.test(t) && !/\bgames?\b/.test(q)))) return 'a bundle with an extra controller, headset or game';
  // A reseller's listing with add-ons: Walmart's "$819.99 PlayStation 5 Slim ... Customized Full Body
  // Skins" (2026-10-22), sold well above the console's price.
  if (/\b(skins?|decals?|customi[sz]ed|wraps?|charging station|controller charger|accessor(y|ies) (set|pack)|starter pack)\b/.test(t) && !/\b(skin|decal|custom|wrap|charger|accessor)/.test(q)) return 'a listing with add-ons';
  if (/\bdigital\b/.test(t) && /\bdisc\b/.test(q)) return 'the digital edition';
  if (/\bdisc\b/.test(t) && /\bdigital\b/.test(q) && !/\bdigital\b/.test(t)) return 'the disc edition';
  if (/\b(renewed|refurbished|restored|pre-?owned|used)\b/.test(t) && !/\b(renewed|refurbished|restored|pre-?owned|used)\b/.test(q)) return 'refurbished or used';
  return '';
}

// The store's product pages among formatted search results ("1. Title\n   url\n   snippet"), the
// best title match first. Accessories and bundles that only mention the product rank lower.
export function productLinks(searchText, store, query) {
  const s = STORES[store];
  const out = [];
  for (const m of String(searchText).matchAll(/^\d+\.\s+(.+)\n\s+(\S+)/gm)) {
    const [title, url] = [m[1].replace(/\s*\(\w{3} \d{1,2}, \d{4}\)$/, ''), m[2]];
    if (!s.product.test(url)) continue;
    const accessory = /\b(case|cover|skin|stand|charger|controller|headset|cable|mount|bag|screen protector|replacement|parts?)\b/i.test(title) && !/\b(case|cover|skin|stand|charger|controller|headset|cable|mount|bag)\b/i.test(query);
    // The title in search results can be cut ("... AMD Ryzen Zen 8 Cores ..."), so the address's own
    // words count too: Walmart's ".../PlayStation-5-Slim-...-Customized-Full-Body-Skins-C/5297072607".
    const slug = (() => { try { return decodeURIComponent(new URL(url).pathname).replace(/[-_/]+/g, ' '); } catch { return ''; } })();
    const variant = variantOf(query, `${title} ${slug}`) || (!isFood(query) && otherModel(query, `${title} ${slug}`, { digits: 3 }) ? 'a different model' : '');
    out.push({ url: url.replace(/[?#].*$/, (q) => (/amazon/.test(url) ? '' : q)), title, variant, score: titleMatch(query, title) - (accessory ? 0.5 : 0) - (variant ? 0.3 : 0) });
  }
  return out.sort((a, b) => b.score - a.score);
}

// A store that shows a "Robot or human?" page is left alone for an hour, and the answer says why: never worked around, and not
// asked again for the next item on the list (Walmart after a few searches, 2026-12-23).
const ROBOT = /\/blocked\?|^Title: *(robot or human|access denied|are you a (human|robot)|verify you are (a )?human|just a moment)|press (&|and) hold to confirm/im;
const asked = new Map();
export const resting = (key, now = Date.now()) => now - (asked.get(key) ?? -Infinity) < 3600000;
export function noteRobotPage(key, page, now = Date.now()) { const hit = ROBOT.test(String(page).slice(0, 1500)); if (hit) asked.set(key, now); return hit; }
// Products on a store's own search page, from the browser's "Results on this page" lines ("1. <name> |
// $2.78 | 4.6 stars | <link>"), scored like search results (productLinks): [{ url, title, price, score, variant }].
export async function searchPageListings(url, store, query, open) {
  const page = String(await open(url));
  if (noteRobotPage(store, page)) return [];
  const rows = [];
  for (const m of page.matchAll(/^\d+\.\s+(.+?) \| \$([\d,]+(?:\.\d\d)?)(?: \|[^\n]*?)? \| (https?:\/\/\S+)\s*$/gm)) {
    const title = m[1].replace(/^[^,]*\b(bought|pick|best ?seller|sponsored|rollback|popular)\b[^,]*,\s*/i, '').replace(/,?\s*(Price|Now|Current price)\s+\$[\d,.]+.*$/i, '').trim();
    const link = m[3].replace(/[?#].*$/, (q) => (/walmart\.com/.test(m[3]) ? '' : q));
    rows.push({ title, price: Number(m[2].replace(/,/g, '')), link });
  }
  const found = productLinks(rows.map((r, i) => `${i + 1}. ${r.title}\n   ${r.link}`).join('\n'), store, query);
  return found.map((f) => ({ ...f, price: rows.find((r) => r.link === f.url || r.link.startsWith(f.url))?.price })).filter((f) => Number.isFinite(f.price));
}

// The price lines from a read page's "Facts this page publishes" section.
export function factPrices(pageText) {
  const facts = String(pageText).split('Facts this page publishes')[1]?.split('\n\n')[0] || '';
  const product = facts.split('\n').find((l) => /^- (Product|Vehicle|SoftwareApplication)/.test(l)) || '';
  const prices = [...product.matchAll(/\$([\d,]+(?:\.\d\d)?)(?:, ([a-z ]+?))?(?=[,;·]|$)/g)].map((m) => ({ value: Number(m[1].replace(/,/g, '')), note: m[2] || '' }));
  return { line: product.replace(/^- \w+: /, ''), prices, unclear: /doesn't say which is new/.test(product) };
}

export async function comparePrices(browser, query, { stores, request = '' } = {}, deps = {}) {
  const search = deps.search || webSearch;
  const read = deps.read || ((url) => browser.readUrl(url, 0, 6000));
  const keys = (stores?.length ? stores : storesFor(request)).filter((k) => STORES[k]);
  // 2026-11-08: serial web searches can overlap independent store reads, at most two stores in flight.
  // Visible-tab fallbacks share a queue so two own-search pages never navigate over each other.
  let ownPage = Promise.resolve();
  const openOwn = (url) => {
    const next = ownPage.then(() => (deps.open || ((u) => browser.open(u)))(url));
    ownPage = next.catch(() => {});
    return next;
  };
  const rows = (stores || []).filter((k) => !STORES[k]).map((k) => ({ store: k, status: `not a store this search reads (it reads ${Object.values(STORES).map((s) => s.name).join(', ')}); try its own site with fetch_url, or another store from that list` }));
  const pending = [];
  for (const key of keys) {
    if (pending.length >= 2) await pending[pending.length - 2];
    const s = STORES[key];
    let failed = false;
    const found = productLinks(await search(`${query} site:${s.host}`, browser).catch(() => { failed = true; return ''; }), key, query);
    const good = found.filter((f) => f.score >= 0.6);
    pending.push((async () => {
      // With nothing found, the store's own search page: goal-8's web search found no product page at any
      // of eight stores for milk and bread, and the agent gave up on Walmart, whose search page it had
      // read with the prices on it (2026-11-01).
      const own = s.search ? `; read the store's own search page instead: ${s.search}${encodeURIComponent(query).replace(/%20/g, '+')}` : '';
      // The store's own search page, read here: goal-p2's web search found no Walmart page for milk or bread,
      // the agent was told to read Walmart's search page and instead searched weekly ads 30 times until its
      // time ran out (2026-11-07); that page lists every product with its price and link.
      const wary = () => ({ store: s.name, url: good[0]?.url, status: 'the store is asking for a human check right now, so it was left alone; the user can open it themselves, and it can be tried again in an hour' });
      if (resting(key)) return wary();
      if (!good.length && s.search && (deps.open || browser?.open)) {
        const listed = await searchPageListings(`${s.search}${encodeURIComponent(query).replace(/%20/g, '+')}`, key, query, openOwn).catch(() => []);
        const best = listed.filter((l) => l.score >= 0.6 && !l.variant).sort((a, b) => a.price - b.price)[0];
        if (best) return { store: s.name, url: best.url, title: best.title, price: best.price, note: `the cheapest of ${listed.filter((l) => l.score >= 0.6 && !l.variant).length} matching listings on ${s.name}'s own search page` };
      }
      if (resting(key)) return wary();
      if (!good.length) return { store: s.name, status: found.length ? `no page that matches "${query}" (closest: ${found[0].title})${own}` : `${failed ? 'the web search failed' : 'no product page found in search'}${own}` };
      for (const f of good.slice(0, 2)) {
        let page;
        try { page = await read(f.url); } catch (e) { return { store: s.name, url: f.url, title: f.title, status: `the page couldn't be read (${String(e.message).split('\n')[0].slice(0, 100)}); open the link` }; }
        if (noteRobotPage(key, page)) return wary();
        const { line, prices, unclear } = factPrices(page);
        if (prices.length) {
          const main = prices[0];
          return { store: s.name, url: f.url, title: f.title, variant: f.variant, price: main.value, note: [main.note, unclear ? `other prices on the page (${prices.slice(1, 4).map((p) => `$${p.value}`).join(', ')}) may be open-box or refurbished` : ''].filter(Boolean).join('; '), line };
        }
      }
      // The product page keeps its price from readers, the store's own search page often shows it (Walmart, 2026-12-23).
      if (s.search && (deps.open || browser?.open)) {
        const listed = (await searchPageListings(`${s.search}${encodeURIComponent(query).replace(/%20/g, '+')}`, key, query, openOwn).catch(() => [])).filter((l) => l.score >= 0.6 && l.variant !== 'a different model').sort((a, b) => a.price - b.price); // unread: said below
        const same = listed.filter((l) => !l.variant), best = same[0] || listed[0];
        if (best) return { store: s.name, url: best.url, title: best.title, variant: best.variant, price: best.price, note: `the cheapest of ${(same[0] ? same : listed).length} matching listings on ${s.name}'s own search page` };
      }
      if (resting(key)) return wary();
      return { store: s.name, url: good[0].url, title: good[0].title, status: `${good[0].variant ? `only ${good[0].variant} came up (${good[0].title}), and its` : 'the'} page doesn't show its price to automated readers (reading it again won't either); give the user the link to see it` };
    })());
  }
  rows.push(...await Promise.all(pending));
  return formatComparison(query, rows) + groceryAlternatives(query, keys, rows);
}

// Food a store had no price for: the grocery chains this search reads that weren't tried. goal-5 asked for
// eggs at "one more grocery store", tried Costco (no page), and put a made-up Winn-Dixie link in its
// table (2026-10-31); Kroger's page had them at $1.59.
const GROCERS = ['kroger', 'publix', 'samsclub', 'aldi', 'wholefoods'];
export function groceryAlternatives(query, tried, rows) {
  if (!isFood(query) || rows.every((r) => r.price > 0)) return '';
  const left = GROCERS.filter((k) => !tried.includes(k));
  return left.length ? `\nFor a store without a price, grocery chains this search also reads: ${left.map((k) => STORES[k].name).join(', ')} (stores: "${left.slice(0, 2).join(', ')}").` : '';
}

export function formatComparison(query, rows) {
  // Bundles and other editions are shown, but only the item asked for can be the cheapest.
  const priced = rows.filter((r) => r.price > 0 && !r.variant).sort((a, b) => a.price - b.price);
  const lines = [`Prices for "${query}", each read from the store's own product page just now (before tax and shipping):`];
  lines.push(`COUNTS: STORES WITHOUT COMPARABLE PRICE=${rows.length-priced.length}`);
  for (const r of rows) {
    lines.push(r.price > 0
      ? `- ${r.store}: $${r.price.toFixed(2)}${r.note ? ` (${r.note})` : ''}${r.variant ? ` [NOT the same item: ${r.variant}; this store's search showed no exact match]` : ''}: ${r.title} ${r.url}`
      : `- ${r.store}: ${r.status}${r.url ? ` ${r.url}` : ''}`);
  }
  if (priced.length) {
    const low = priced.filter((r) => r.price === priced[0].price).map((r) => r.store);
    lines.push('', `Cheapest found: ${low.join(' and ')} at $${priced[0].price.toFixed(2)}${priced.length < rows.length ? ` (${priced.length === 1 ? 'the only store' : `of the ${priced.length} stores`} whose page showed this item's price)` : ''}.`);
  } else lines.push('', 'No store page showed a price to an automated reader; give the links and say so.');
  lines.push('Quote only these prices. A store without a price here has no confirmed price: say so, never fill it in from search snippets or articles (they are often months old). Check that each listing is the same item (new, same model) before calling one cheapest.');
  return lines.join('\n');
}
