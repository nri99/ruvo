// Weekly-ad lines and what they come to, worked out by hand. 11 of these 24 were wrong when the file was written (2026-12-24).
process.env.TZ = 'America/Los_Angeles'; // three hours behind the ads' own time
const G = await import('../server/groceries.js');
let failed = 0;
const it = (o) => ({ merchant_name: 'Shop', name: 'Item', ...o });
const P = (n, o, want) => { const got = G.percentOff(it(o)); if (Math.abs(got - want) > 1) { failed++; console.log(`FAIL ${n} (want about ${want}% off; got ${got}%)`); } };
P('buy one get one free', { sale_story: 'Buy 1 Get 1 Free' }, 50);
P('BOGO', { sale_story: 'BOGO' }, 50);
P('buy two get one free', { sale_story: 'Buy 2 Get 1 Free' }, 33);
P('buy three get one free', { sale_story: 'Buy 3 Get 1 Free' }, 25);
P('buy two get two free', { sale_story: 'Buy 2, Get 2 Free' }, 50);
P('buy two get three free', { sale_story: 'Buy 2 Get 3 Free' }, 60);
P('buy one get one half off', { sale_story: 'Buy 1 Get 1 50% Off' }, 25);
P('BOGO 50% off', { sale_story: 'BOGO 50% OFF' }, 25);
P('buy two get one half off', { sale_story: 'Buy 2 Get 1 50% Off' }, 17);
P('$3 instead of $4', { current_price: 3, original_price: 4 }, 25);
P('save up to $1 on a $3 item', { current_price: 3, sale_story: 'SAVE UP TO $1.00' }, 25);
P('2 for $5, $3.99 each before', { current_price: 5, pre_price_text: '2 for', original_price: 3.99 }, 37);
P('10 for $10, $1.25 before', { current_price: 10, pre_price_text: '10/', original_price: 1.25 }, 20);
P('2 for $5, save $2.98 on 2', { current_price: 5, pre_price_text: '2/', sale_story: 'SAVE UP TO $2.98 ON 2' }, 37);
P('buy 5 and save $5 on $2.99 cheese', { current_price: 2.99, sale_story: 'buy 5 & save $5* over 2,000 items' }, 25);
P('buy one get two free', { sale_story: 'BUY 1 GET 2 FREE EQUAL OR LESSER VALUE' }, 67);
P('2 for $6 at the usual $3', { current_price: 6, pre_price_text: '2 for', original_price: 3 }, 0);
P('gluten-free bread', { name: 'Gluten Free Bread', current_price: 4 }, 0);
P('a typo in the ad', { current_price: 2.39, original_price: 42.39 }, 0);
P('no price at all', {}, 0);
P('20% off said in words', { sale_story: '20% Off' }, 20);
P('save 25%', { sale_story: 'SAVE 25%', current_price: 3 }, 25);
const F = (n, o, re) => { const got = G.formatItem(it(o)); if (!re.test(got)) { failed++; console.log(`FAIL text ${n} (${got})`); } };
F('10 for $10', { current_price: 10, pre_price_text: '10/' }, /10 for \$10\.00 \(\$1\.00 each\)/);
F('per pound', { current_price: 1.99, post_price_text: 'lb.' }, /\$1\.99 \/?lb/);
F('3 for $10', { current_price: 10, pre_price_text: '3 for' }, /\(\$3\.33 each\)/);
// The cheapest first: ten for ten dollars is a dollar each.
{ const at = Date.parse('2026-12-24T12:00:00Z'), ad = (name, o) => it({ name, valid_from: '2026-12-20T00:00:00Z', valid_to: '2026-12-30T00:00:00Z', merchant_name: 'Shop', ...o });
  const out = String(await G.groceryDeals({ zip: '60614', query: 'pasta' }, { now: at, adSource: async () => [ad('Barilla Pasta', { current_price: 1.79 }), ad('Ronco Pasta', { current_price: 10, pre_price_text: '10/' }), ad('Rana Pasta', { current_price: 6.99 })] }));
  const order = ['Ronco', 'Barilla', 'Rana'].map((x) => out.indexOf(x)); if (order.some((x) => x < 0) || order[0] > order[1] || order[1] > order[2]) { failed++; console.log(`FAIL the cheapest first (${out.replace(/\s+/g, ' ').slice(0, 400)})`); } }
{ // Asked for beef, the best beef deal is shown though it is small; the general list keeps to 25% and more.
  const at = Date.parse('2026-12-24T12:00:00Z'), ad = (name, o) => it({ name, valid_from: '2026-12-20T00:00:00Z', valid_to: '2026-12-30T00:00:00Z', ...o });
  const adSource = async (_z, q) => ({ beef: [ad('Beef Roast', { current_price: 9, original_price: 10 }), ad('Beef Stew Meat', { current_price: 8, original_price: 8.4 })], chicken: [ad('Chicken Thighs', { current_price: 2, original_price: 4 })] })[q] || [];
  const meats = String(await G.groceryDeals({ zip: '60614', query: 'meats' }, { now: at, adSource })), all = String(await G.groceryDeals({ zip: '60614' }, { now: at, adSource }));
  if (!/Beef Roast[^\n]*about 10% off/.test(meats) || /Stew/.test(meats) || !/Chicken Thighs[^\n]*about 50% off/.test(meats)) { failed++; console.log(`FAIL asked for meats, beef is there with its small markdown (${meats.slice(0, 500)})`); }
  if (/Beef/.test(all) || !/Chicken Thighs/.test(all)) { failed++; console.log(`FAIL the general list keeps to 25% and more (${all.slice(0, 500)})`); } }
{ // The user named a store: only its ad. Real saved ads of October 24, 2026 near 60614; what ALDI had is counted from the raw file.
  const fs = await import('node:fs'), fx = JSON.parse(fs.readFileSync(new URL('./fixtures/grocery-ads-60614.json', import.meta.url), 'utf8')), now = Date.parse(fx.capturedAt), adSource = async (_z, q) => fx.ads[q] || [];
  const say = (n, ok, info) => { if (!ok) { failed++; console.log(`FAIL ${n} (${String(info).slice(0, 500)})`); } }, lines = (t) => t.split('\n').filter((l) => l.startsWith('- '));
  const raw = new Set(Object.values(fx.ads).flat().filter((i) => i.merchant_name === 'ALDI' && Date.parse(i.valid_to) > now).map((i) => i.name.trim()));
  const all = String(await G.groceryDeals({ zip: '60614', stores: 'aldi' }, { now, adSource }));
  say('every line is of the store named, with both dates', lines(all).length >= 3 && lines(all).length <= raw.size && lines(all).every((l) => /^- ALDI: .*\(valid \w{3}, \w{3} \d+ to \w{3}, \w{3} \d+\)$/.test(l)), all);
  // ALDI's ad: 2026-10-21T04:00Z to 2026-10-28T03:59Z, so Wednesday the 21st to Tuesday the 27th (calendar), wherever this runs.
  say('the ad\'s days are the store\'s, not a day early', lines(all).every((l) => l.endsWith('(valid Wed, Oct 21 to Tue, Oct 27)')), lines(all)[0]);
  say('with the link of the store\'s own ad', /https:\/\/www\.aldi\.us\//.test(all) && !/https?:(?!\/\/www\.aldi\.us)/.test(all), all.slice(-400));
  const meat = String(await G.groceryDeals({ zip: '60614', query: 'meat or seafood', stores: ['Jewel Osco'] }, { now, adSource }));
  say('"meat or seafood" at one store reads the foods in both', lines(meat).length >= 3 && lines(meat).every((l) => l.startsWith('- Jewel-Osco: ')) && lines(meat).some((l) => /chicken|beef|pork|turkey/i.test(l)), meat);
  const none = String(await G.groceryDeals({ zip: '60614', query: 'chicken', stores: 'publix' }, { now, adSource }));
  say('a store without an ad there is said, with those that have one', /No ad of publix was found near 60614/.test(none) && /Jewel-Osco/.test(none) && !lines(none).length, none);
  const free = String(await G.groceryDeals({ zip: '60614' }, { now, adSource })); say('without a store nothing changes', new Set(lines(free).map((l) => l.split(':')[0])).size > 3, free); }
{ // Which store the question is about; the model leaves it out.
  const q = (t) => G.storesInQuestion(t).join(), want = [["What are 3 meat or seafood deals in this week's ALDI weekly ad for Springfield, TN 37172?", 'aldi'], ['Any good deals at Jewel Osco or Trader Joes this week?', "trader joe's,jewel-osco"], ["What's on sale at Sam’s Club?", "sam's club"], ['Food deals near me, but not at Walmart', ''], ['I want to target the best deals this week', ''], ['Giant deals on food this week', ''], ['What food deals are there near 37172?', ''], ['whats on sale at aldi this week', 'aldi'], ['best deals at winn dixie or h-e-b', 'winn-dixie,h-e-b'], ['deals on whole foods like beans and rice', ''], ['Is Kroger open today?', '']];
  for (const [t, w] of want) if (q(t) !== w) { failed++; console.log(`FAIL store in "${t}" (want "${w}"; got "${q(t)}")`); } }
console.log(`${failed ? 'FAIL' : 'ok  '} weekly-ad deals come to what they come to`);
console.log(failed ? `\n${failed} check(s) failed` : '\nall checks passed');
process.exit(failed ? 1 : 0);
