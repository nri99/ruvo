// Grocery, pharmacy and dollar-store weekly-ad prices near a ZIP code, from Flipp: it hosts most US
// stores' own digital circulars (Publix, Winn-Dixie, ALDI, Walmart, Target, Rouses, CVS, Dollar
// General...) with each item's sale dates. Plain JSON, no browser and no model. Measured 2026-10-18
// for 37172 (Springfield): 13 stores' current ads. In-app digital coupons are not in the ads.
const API = 'https://backflipp.wishabi.com/flipp/items/search';

// An ad's first day is midnight on the East Coast ("2026-12-23T05:00:00+00:00"): in Chicago that is still the evening before, and every
// "starts" was a day early west of it (found 2026-12-24).
const day = (ms) => new Date(ms).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'America/New_York' });
const FREEISH = /\bbogo\b|buy\s*(\d|one)\s*get\s*(\d|one)|b\dg\d|\bfree\b/i;
// "free" that describes the product, not the price, and "BOGO 50% off" (the second one is half price).
// "Buy 1 get 2nd for $1" isn't free either: CVS's beef jerky with no ad price was listed as "buy one,
// get one free" and half off, four times over (60614, 2026-11-06).
const NOT_PRICE = /(gluten|sugar|fat|dairy|lactose|nut|grain|cage|antibiotic|hormone|nitrate|dye|caffeine|bpa|fragrance|bleach|aluminum|rawhide|smoke|cruelty|damage|streak)[- ]free|free[- ](range|assembly|shipping|delivery)|free (&|and) clear|bogo\s*\d+\s*%|get\s*(\d|one)\s*\d+\s*%|get\s*(the\s*|a\s*)?(\d(st|nd|rd|th)?|one|second|another)\s*(one\s*|item\s*)?(for|at)\s*\$|get\s*(the\s*)?(\d(st|nd|rd|th)|second|another)\s*(one\s*)?(\d+\s*%|half)/i;
// The same ad item listed twice with other capitals or an asterisk ("SINGLE ITEM PRICE" and "Single Item
// Price" for Jewel-Osco's Riceland Rice took two of rice's three places, 60614, 2026-11-06).
const sameKey = (text) => String(text).toLowerCase().replace(/[^a-z0-9$.%]+/g, ' ').trim();

// "10/" or "2 for" before a price: the price is for that many. "Ronco Pasta $10.00 ... 10/" was read
// as $10 each, buy 10 = $100 (2026-10-24): it's 10 for $10, $1.00 each.
const MULTI = /^\s*(\d+)\s*(?:\/|for)\s*$/i;
const forHowMany = (it) => Math.max(1, Number((String(it.pre_price_text || '').match(MULTI) || [])[1]) || 1);
// The price of one: ten for ten dollars came last among the cheapest, as $10 (found 2026-12-24).
const priceOfOne = (it) => (Number(it.current_price) || 0) / forHowMany(it);
export function formatItem(it) {
  const cur = Number(it.current_price);
  const n = Number((String(it.pre_price_text || '').match(MULTI) || [])[1]) || 0;
  const unit = it.post_price_text ? ` ${it.post_price_text.trim().toLowerCase().replace(/^per\s+/, '/').replace(/\.$/, '')}` : '';
  const price = cur > 0 ? (n > 1 ? `${n} for $${cur.toFixed(2)} ($${(cur / n).toFixed(2)} each)${unit}` : `${it.pre_price_text && /for/i.test(it.pre_price_text) ? `${it.pre_price_text.trim().toLowerCase()} ` : ''}$${cur.toFixed(2)}${unit}`) : '';
  const deal = [price, it.sale_story, it.pre_price_text && !/for/i.test(it.pre_price_text) && !MULTI.test(it.pre_price_text) ? it.pre_price_text : ''].filter(Boolean).join(', ').replace(/\s+/g, ' ');
  return `${it.merchant_name}: ${String(it.name).replace(/\s+/g, ' ').trim()}${deal ? ` — ${deal}` : ''}`;
}

// How much an item is marked down, from the ad itself: buy one get one free is half off (buy two get
// one, a third); else the ad's regular price, else its "SAVE UP TO $X" (on the "2 FOR" total when it
// says "ON 2"). Ads have typos (Publix chicken thighs $2.39 "was $42.39"), so a markdown over 70% is
// not trusted.
// "Buy 3 get 1 free" is a quarter off, "buy one get one 50% off" too, and "2 for $5" is compared with the regular price of one.
const COUNT_WORDS = { one: 1, two: 2, three: 3, four: 4, five: 5 };
export function percentOff(it) {
  const s = `${it.name} ${it.sale_story || ''} ${it.pre_price_text || ''}`, count = (w) => Number(w) || COUNT_WORDS[String(w).toLowerCase()] || 1;
  const half = s.match(/(?:\bbogo\b|\bb1g1\b|buy\s*(\d|one|two|three|four)[\s,]*get\s*(?:the\s*|a\s*)?(\d|one|two|three|second|another)(?:st|nd|rd|th)?(?:\s*(?:one|item))?)\s*(?:at\s*)?(?:(\d{1,2})\s*%|(half))\s*(?:off|price)?/i);
  if (half) { const buy = count(half[1]), get = /second|another/i.test(half[2] || '') || /2\s*nd/i.test(half[0]) ? 1 : count(half[2]); return Math.round(((half[4] ? 50 : Number(half[3])) * get) / (buy + get)); }
  if (!NOT_PRICE.test(s)) {
    const m = s.match(/buy\s*(\d|one|two|three|four|five)[\s,]*get\s*(\d|one|two|three|four|five)/i) || s.match(/\bb(\d)g(\d)\b/i);
    if (m) return Math.round((count(m[2]) * 100) / (count(m[1]) + count(m[2])));
    if (/\bbogo\b/i.test(s)) return 50;
  }
  const n = forHowMany(it), cur = priceOfOne(it), orig = Number(it.original_price) || 0;
  let pct = 0;
  if (cur > 0 && orig > cur) pct = (orig - cur) / orig * 100;
  else {
    const save = String(it.sale_story || '').match(/save(?: up to)? \$(\d+(?:\.\d\d)?)(?:\s*on\s*(\d+))?/i), words = s.match(/\b(\d{1,2})\s*%\s*off\b|\bsave\s*(?:up to\s*)?(\d{1,2})\s*%/i);
    // What is saved is for all of them: "SAVE UP TO $2.98 ON 2", "Buy 5 & save $5" is a dollar each (it was read as 63% off $2.99 cheese).
    const many = String(it.sale_story || '').match(/buy\s*(\d{1,2})\s*(?:&|and|,|\+)?\s*save\s*\$/i)?.[1], each = save ? Number(save[1]) / (Number(save[2]) || Number(many) || n) : 0;
    if (cur > 0 && each > 0) pct = each / (cur + each) * 100;
    else if (words && !NOT_PRICE.test(s)) pct = Number(words[1] || words[2]);
  }
  return pct > 70 ? 0 : Math.round(pct);
}

let fetchAds = null;
async function adItems(z, q) {
  const url = `${API}?locale=en-us&postal_code=${z}&q=${encodeURIComponent(q)}`;
  const res = await fetch(url, { headers: { 'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)', accept: 'application/json' }, signal: AbortSignal.timeout(20000) });
  if (!res.ok) throw new Error(`the weekly-ad service answered ${res.status}`);
  return (await res.json()).items || [];
}

// Food people buy every week. Asked for "food deals this week", an agent searched only "bogo" and
// "free" and answered with Splenda, turkey burgers and "various free items - check ads", missing BOGO
// chicken breasts and $1.99/lb chicken thighs in the same ads (2026-10-18). A general request reads
// these too and ranks them by how much they're marked down.
const STAPLES = ['chicken', 'beef', 'pork', 'ground turkey', 'eggs', 'milk', 'cheese', 'butter', 'bread', 'rice', 'pasta', 'cereal', 'coffee', 'fruit', 'vegetables'];
// Kinds of food, read as the foods in them: the first lesson-12 run searched "meat" and got lunch meat
// and jerky at full price while BOGO chicken breasts and pork tenderloin were in the same ads.
const KINDS = [
  [/^(meats?|proteins?|meat (deals|sales?))$/i, ['chicken', 'beef', 'pork', 'ground turkey']],
  [/^(dairy|dairy (products|deals))$/i, ['milk', 'cheese', 'butter', 'eggs', 'yogurt']],
  [/^(produce|fruits? (and|&) vegetables|fresh produce)$/i, ['fruit', 'vegetables']],
  [/^(breakfast)$/i, ['eggs', 'cereal', 'bread', 'coffee', 'milk']],
  [/^(seafood|fish)$/i, ['shrimp', 'salmon', 'fish']],
];
const GENERAL = /^(bogo|b1g1|buy one get one( free)?|free( food| items?| groceries)?|deals?|sales?|on sale|specials?|best deals?|food( deals?)?|grocer(y|ies)( deals?)?|weekly ads?|ads?|everything|all|staples)$/i;
// Several foods in one query ("meat eggs bread cereal", "chicken, milk and bread"): the ad search reads a query as one
// phrase and found nothing for l12-grocery-week's "I mostly buy meat, eggs, bread and cereal" (2026-12-18). Returns
// the foods to read one by one (a kind like "meat" as its foods), or null when the query is one food, or has a word
// that isn't a food (searched as written).
const FOODS = new Set([...STAPLES, ...KINDS.flatMap(([, w]) => w), 'turkey', 'ham', 'bacon', 'sausage', 'steak', 'potatoes', 'apples', 'bananas', 'juice', 'tortillas', 'flour', 'sugar', 'beans', 'soup', 'oatmeal', 'peanut butter', 'frozen pizza', 'lunch meat']);
const asFood = (w) => (FOODS.has(w) ? w : FOODS.has(`${w}s`) ? `${w}s` : FOODS.has(w.replace(/s$/, '')) ? w.replace(/s$/, '') : null);
export function foodList(q) {
  const parts = String(q || '').toLowerCase().replace(/[.!?]/g, ' ').split(/\s*(?:,|;|\/|&|\band\b|\bor\b|\bplus\b)\s*/).map((x) => x.trim()).filter(Boolean);
  const words = [];
  for (const part of parts) {
    const toks = part.split(/\s+/);
    for (let i = 0; i < toks.length;) {
      const two = i + 1 < toks.length ? toks.slice(i, i + 2).join(' ') : '';
      const kind2 = two && KINDS.find(([re]) => re.test(two))?.[1];
      const kind1 = KINDS.find(([re]) => re.test(toks[i]))?.[1];
      if (two && asFood(two)) { words.push(asFood(two)); i += 2; } else if (kind2) { words.push(...kind2); i += 2; } else if (kind1) { words.push(...kind1); i += 1; } else if (asFood(toks[i])) { words.push(asFood(toks[i])); i += 1; } else return null;
    }
  }
  const out = [...new Set(words)];
  return out.length >= 2 && parts.join(' ').split(/\s+/).length >= 2 ? out : null;
}
const NOT_GROCERY = /^(best buy|home depot|lowe'?s|jcpenney|kohl'?s|macy'?s|michaels|cabela'?s|bass pro|ace hardware|petsmart|petco|staples|office depot|harbor freight|tractor supply|academy|dick'?s|ulta|bath & body works|big lots|at home|hobby lobby|joann)/i;

function row(it, now) {
  const s = `${it.name} ${it.sale_story || ''} ${it.pre_price_text || ''}`;
  const from = Date.parse(it.valid_from);
  return { text: formatItem(it), from, to: Date.parse(it.valid_to), now: !(from > now), freeish: FREEISH.test(s) && !NOT_PRICE.test(s), price: priceOfOne(it) || Infinity, pct: percentOff(it), pay2: bogoPay(it), food: /food|beverage|grocer/i.test(`${it._L1 || ''} ${it._L2 || ''}`), store: it.merchant_name || '' };
}
// What two of a buy-one-get-one item cost: the ad's price, else its "SAVE UP TO $X" (the free one's
// regular price, so about what you pay for both). A meal plan "under $40" listed 14 BOGO lines with no
// price and claimed the budget without a total (2026-10-22).
export function bogoPay(it) {
  const cur = Number(it.current_price) || 0;
  if (cur > 0) return `$${cur.toFixed(2)}${it.post_price_text && /lb/i.test(it.post_price_text) ? '/lb' : ''}`;
  const m = String(it.sale_story || '').match(/save up to \$(\d+(?:\.\d\d)?)(\s*(?:\/\s*)?lb)?/i);
  return m ? `up to $${m[1]}${m[2] ? '/lb' : ''}` : '';
}
const tag = (r) => (r.pct === 50 && r.freeish ? `buy one, get one free${r.pay2 ? `, ${r.pay2} for 2` : ''}` : `about ${r.pct}% off`);
const when = (r) => (r.now ? `through ${day(r.to)}` : `starts ${day(r.from)}, through ${day(r.to)}`);

// An ad item named with the food that isn't that food: "Chicken of the Sea" tuna bundled with pork
// and beans led a "meat" sweep as its biggest markdown (2026-10-20).
const NOT_THE_FOOD = {
  chicken: /chicken of the sea|chicken (noodle |& rice |and rice )?soup|chicken (broth|stock|bouillon|base|flavou?r)|\bramen\b|\bnissin\b|cup noodles/i,
  beef: /beef (broth|stock|bouillon|base|flavou?r)|\bramen\b|\bnissin\b|cup noodles/i,
  pork: /pork (and|&|n') beans|pork rinds|cracklins/i,
  'ground turkey': /turkey (broth|stock)|turkey bacon/i,
  eggs: /egg (noodles|rolls?|white frittatas?|bites)|eggnog|easter eggs|frittatas?/i,
  rice: /rice krispies|rice cakes?|rice-a-roni|rice a roni/i,
  bread: /bread ?crumbs|breading/i,
  cheese: /cheese ?cake|cheez-?it|cheese (crackers|puffs|curls)|mac(aroni)? (and|&) cheese/i,
  butter: /peanut butter|butterfinger|butter ?milk|apple butter/i,
  // New Holland "Dragon's Milk" is a beer (Publix Liquors, 60614, 2026-10-24).
  milk: /milk chocolate|milky way|milk bone|\bbeer\b|\bstout\b/i,
  // "Sensible Portions Veggie Straws, Chips or Puffs" led vegetables at 59% off, ahead of BOGO Hanover
  // frozen vegetables (60614, 2026-10-24).
  vegetables: /veggie (straws|chips|crisps|puffs)|vegetable (juice|chips|crackers|oil)|\bv8\b/i,
  coffee: /coffee ?mate|coffee creamer|creamer/i,
};
// Deals the ad gives a price for: a buy-one-get-one with no price anywhere can't be quoted or added up.
const priced = (r) => r.price < Infinity || !!r.pay2;
// Up to `max` rows. Each food keeps its biggest deal; the other places go to deals the ad gives a price
// for (or to `lead`, when asked for something else first), then the rest. Jewel-Osco's ad near 60614 had
// 13 price-less BOGO lines that pushed $3.99 cold brew and $16.29 coffee off the list (2026-11-06), while
// the only vegetable deal (BOGO frozen vegetables, no price) must stay on it.
async function staplesSweep(z, now, words = STAPLES, { max = 25, lead = priced } = {}) {
  const lists = await Promise.all(words.map((w) => fetchAds(z, w).then((items) => ({ w, items })).catch(() => ({ w, items: [] }))));
  const seen = new Set();
  const best = [];
  const out = [];
  for (const { w, items } of lists) {
    const picks = [], small = [];
    for (const it of items) {
      if (!(Date.parse(it.valid_to) > now) || NOT_GROCERY.test(it.merchant_name || '')) continue;
      if (NOT_THE_FOOD[w]?.test(String(it.name || ''))) continue;
      const r = row(it, now);
      if (seen.has(sameKey(r.text))) continue;
      if (r.pct < 25) { if (r.pct > 0) small.push(r); continue; }
      seen.add(sameKey(r.text));
      picks.push(r);
    }
    // A food that was asked for keeps its best deal, also a small one: "meats" had no beef at all once "buy 5 & save $5" was read
    // as the dollar each it is (2026-12-24). The general list stays at 25% and more.
    if (!picks.length && words !== STAPLES && small.length) { const r = small.sort((a, b) => b.pct - a.pct || a.price - b.price)[0]; seen.add(sameKey(r.text)); picks.push(r); }
    // The biggest markdowns for each food, so one food (coffee) can't fill the whole list.
    const top = picks.sort((a, b) => b.pct - a.pct || a.price - b.price).slice(0, 3);
    best.push(...top.slice(0, 1));
    out.push(...top.slice(1));
  }
  const order = (a, b) => lead(b) - lead(a) || b.pct - a.pct || a.price - b.price;
  const rows = [...best.sort(order), ...out.sort(order)].slice(0, max).sort(order);
  return { rows, read: lists.filter((l) => l.items.length).length, total:seen.size };
}

// Each chain's own weekly-ad page (each opened 200 on 2026-11-01): asked for "the ad's link", goal-7
// had only Flipp's data and answered "available at Publix's weekly ad page" with no link.
const AD_PAGES = [
  [/^publix\b/i, 'https://www.publix.com/savings/weekly-ad'],
  [/^winn-?dixie\b/i, 'https://www.winndixie.com/weeklyad'],
  [/^target\b/i, 'https://www.target.com/weekly-ad'],
  [/^cvs\b/i, 'https://www.cvs.com/weeklyad'],
  [/^walgreens\b/i, 'https://www.walgreens.com/offers/offers.jsp/weeklyad'],
  [/^aldi\b/i, 'https://www.aldi.us/weekly-specials/our-weekly-ads/'],
  [/^dollar general\b/i, 'https://www.dollargeneral.com/deals/weekly-ads'],
  [/^whole foods\b/i, 'https://www.wholefoodsmarket.com/sales-flyer'],
];
export function adLinks(stores) {
  const links = [...new Set(stores)].map((s) => { const page = AD_PAGES.find(([re]) => re.test(s))?.[1]; return page && `${s}: ${page}`; }).filter(Boolean);
  return links.length ? `Each store's own weekly ad (link these when the user asks for the ad): ${links.join(' · ')}` : '';
}

// Tests hand in saved ads and a fixed time (adSource, now); everyone else gets the live weekly ads.
// One store's own ad: "3 meat deals in this week's ALDI ad" got the best deals of every other store and the note "Not in this
// week's ads: aldi", though ALDI had an ad there; the agent took it from a third site (found 2026-12-24). Everything of it that fits the foods asked for, small markdowns and plain prices too.
// The store the user asked about, read from the question itself: the 9B left "stores" out in three runs of three.
const CHAINS = ['aldi', 'lidl', 'kroger', 'publix', 'winn-dixie', 'walmart', 'target', 'cvs', 'walgreens', 'rite aid', 'dollar general', 'family dollar', 'whole foods', 'meijer', 'food lion', 'sprouts', 'costco', "sam's club", 'safeway', 'albertsons', 'h-e-b', 'giant eagle', 'giant food', 'wegmans', "trader joe's", 'jewel-osco', "mariano's", 'harris teeter', 'piggly wiggly', 'ingles', 'hy-vee', 'shoprite', 'stop & shop', 'save a lot', 'fresh market', 'food 4 less', 'ralphs', 'fred meyer', 'king soopers', "smith's", "fry's", 'vons', 'rouses', 'winco', 'market basket', 'ruler foods', 'fresh thyme', "heinen's"];
const ALSO_WORDS = new Set(['target', 'sprouts', 'ingles', 'fresh market', 'market basket', "smith's", "fry's", 'ruler foods', 'whole foods']);
export function storesInQuestion(request) {
  const t = String(request || '').replace(/https?:\S+/g, ' ').replace(/[’]/g, "'");
  if (!/\b(?:ads?|flyers?|circulars?|weekly|deals?|sales?|specials?|on sale)\b/i.test(t)) return [];
  return CHAINS.filter((c) => {
    const m = t.match(new RegExp(`(^|[^A-Za-z])(${c.replace(/[.&]/g, '\\$&').replace(/[- ]/g, '[- ]?').replace(/'/g, "'?")})(?![a-z])`, 'i'));
    if (!m || (ALSO_WORDS.has(c) && !/[A-Z]/.test(m[2]))) return false; // "target" the verb, "fresh market" the place; "aldi" is always the store
    return !/\b(?:not|no|except|besides|without|other than|instead of|like|than)\s+(?:at\s+|from\s+|the\s+)?$/i.test(t.slice(0, m.index + m[1].length));
  });
}
const nameKey = (s) => String(s).toLowerCase().replace(/[^a-z0-9]/g, '');
async function storeAds(z, now, stores, q, words) {
  const lists = await Promise.all(words.map((w) => fetchAds(z, w).then((items) => items.map((it) => ({ it, w }))).catch(() => [] /* one food couldn't be read: the others count */))), all = lists.flat(), seen = new Set(), rows = [];
  const mine = (it) => stores.some((s) => nameKey(it.merchant_name).startsWith(s) || (s.length > 4 && nameKey(it.merchant_name).includes(s)));
  for (const { it, w } of all) {
    if (!mine(it) || !(Date.parse(it.valid_to) > now) || NOT_THE_FOOD[w]?.test(String(it.name || ''))) continue;
    const r = row(it, now), k = sameKey(r.text); if (seen.has(k)) continue; seen.add(k); rows.push(r);
  }
  const names = stores.join(', '), there = [...new Set(all.map(({ it }) => String(it.merchant_name).trim()))].sort();
  if (!rows.length) return all.some(({ it }) => mine(it)) || !there.length ? `No ${q || 'everyday food'} in the ad of ${names} near ${z} this week.` : `No ad of ${names} was found near ${z}. Say so. Stores with an ad there: ${there.slice(0, 20).join(', ')}.`;
  rows.sort((a, b) => (b.now - a.now) || b.pct - a.pct || a.price - b.price);
  const ad = adLinks(rows.map((r) => r.text.split(':')[0]));
  return [`This week's ad of ${[...new Set(rows.map((r) => r.text.split(':')[0]))].join(', ')} near ZIP ${z}${q ? `, items for "${q}"` : ', everyday foods'} (${rows.length} found; only this store, as asked), biggest markdown first:`,
    `COUNTS: OFFERS NOT SHOWN=${Math.max(0, rows.length - 25)}`, `SCOPE: ${names} near ${z}`,
    ...rows.slice(0, 25).map((r) => `- ${r.text}${r.pct ? ` [${tag(r)}]` : ''} (valid ${day(r.from)} to ${day(r.to)})`),
    ...(ad ? ['', `${ad} Give this link as the ad's link, not another site's.`] : []),
    '', 'Prices are the store\'s ad price; in-app digital coupons are not included. Quote items from these lines (item, price, dates). If a kind of food asked for is not among them, say it is not in this ad.'].join('\n');
}

export async function groceryDeals({ zip, query, where, stores }, { adSource = adItems, now: at = Date.now() } = {}) {
  // An ad with no product name (an image-only ad) was listed as "Store: undefined" (2026-10-24).
  fetchAds = async (z, w) => (await adSource(z, w)).filter((it) => String(it.name || '').trim());
  const z = String(zip || where || '').match(/\b\d{5}\b/)?.[0];
  const q = String(query || '').trim();
  if (!z) throw new Error('Give zip (the 5-digit ZIP code), and query: an item ("chicken", "eggs"), or leave query out for this week\'s biggest everyday-food deals.');
  const now = at;
  const stamp = new Date().toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
  const kind = foodList(q) || KINDS.find(([re]) => re.test(q))?.[1];
  const named = (Array.isArray(stores) ? stores : String(stores || '').split(',')).map(nameKey).filter(Boolean);
  if (named.length) return storeAds(z, now, named, GENERAL.test(q) ? '' : q, kind || (!q || GENERAL.test(q) ? STAPLES : [q]));
  if (kind) {
    const { rows, read, total } = await staplesSweep(z, now, kind, { max: 20 });
    if (!rows.length) return `No marked-down ${q} in this week's ads near ${z} (read ${kind.join(', ')}). Try one item, like "${kind[0]}".`;
    return [`Biggest deals on ${q} in this week's ads near ZIP ${z} (${read} of ${kind.length} read ${stamp}: ${kind.join(', ')}), most marked down first, then deals the ad gives no price for. Lead with these:`,
      `COUNTS: FOODS WITHOUT AD ITEMS=${kind.length-read}; OFFERS NOT SHOWN=${Math.max(0,total-20)}`,`SCOPE: ${q} near ${z}`,
      ...rows.slice(0, 20).map((r) => `- ${r.text} [${tag(r)}] (${when(r)})`),
      ...(adLinks(rows.slice(0, 20).map((r) => r.store)) ? ['', adLinks(rows.slice(0, 20).map((r) => r.store))] : []),
      '', 'Prices are each store\'s ad price; in-app digital coupons, rewards and rebates are not included. "BOGO" means buy one, get one free (you pay for one). Sale dates are the ad\'s own. Quote items from these lines (store, item, price, end date).'].join('\n');
  }
  const general = !q || GENERAL.test(q);
  const out = [];
  if (q) {
    const seen = new Set();
    const rows = [];
    for (const it of await fetchAds(z, q)) {
      if (!(Date.parse(it.valid_to) > now)) continue; // ended
      const r = row(it, now);
      if (seen.has(sameKey(r.text)) || (general && NOT_GROCERY.test(r.store))) continue;
      seen.add(sameKey(r.text));
      rows.push(r);
    }
    rows.sort((a, b) => (b.now - a.now) || (b.freeish - a.freeish) || (general ? b.food - a.food : 0) || (a.price - b.price));
    if (rows.length) {
      const stores = [...new Set(rows.map((r) => r.store))];
      const n = general ? 12 : 25;
      out.push(`Weekly-ad items matching "${q}" near ZIP ${z} (${rows.length} found at ${stores.length} store${stores.length > 1 ? 's' : ''}: ${stores.join(', ')}), read ${stamp} from the stores' own digital ads (via Flipp). Running now first, then buy-one-get-one/free, then cheapest:`,
        `COUNTS: OFFERS NOT SHOWN=${Math.max(0,rows.length-n)}`,`SCOPE: ${q} near ${z}`,
        ...rows.slice(0, n).map((r) => `- ${r.text} (${when(r)})`),
        rows.length > n ? `(${rows.length - n} more not shown${general ? '' : ': search a narrower word'}.)` : '');
    } else if (!general) {
      return `No weekly-ad items matching "${q}" near ${z} right now. Try a simpler word (one item, like "chicken"), or leave query out for this week's biggest everyday-food deals.`;
    }
  }
  if (general) {
    // Asked for buy-one-get-one or free items: those lead (they came after 63%-off cheese, 2026-10-24).
    const { rows, read, total } = await staplesSweep(z, now, STAPLES, /bogo|b1g1|buy one|free/i.test(q) ? { lead: (r) => r.freeish } : {});
    if (rows.length) {
      out.push('', `Biggest everyday-food deals in this week's ads near ZIP ${z} (${read} of ${STAPLES.length} staple foods read ${stamp}: ${STAPLES.join(', ')}), most marked down first, then deals the ad gives no price for. Lead with these: they're what people buy every week.`,
        `COUNTS: FOODS WITHOUT AD ITEMS=${STAPLES.length-read}; OFFERS NOT SHOWN=${Math.max(0,total-25)}`,`SCOPE: staple-food sweep near ${z}`,
        ...rows.slice(0, 25).map((r) => `- ${r.text} [${tag(r)}] (${when(r)})`));
    } else if (!out.length) {
      return `No weekly-ad deals could be read near ${z} right now. Try one item, like "chicken".`;
    }
  }
  const shown = out.join('\n');
  const ads = adLinks(AD_PAGES.flatMap(([re]) => [...shown.matchAll(/^- ([^:\n]+):/gm)].map((m) => m[1]).filter((s) => re.test(s))));
  if (ads) out.push('', ads);
  out.push('', 'Prices are each store\'s ad price; in-app digital coupons, rewards and rebates are not included. "BOGO" means buy one, get one free (you pay for one). Sale dates are the ad\'s own. Quote items from these lines (store, item, price, end date); never write "various items, check ads".');
  return out.join('\n').replace(/^\n+/, '');
}
