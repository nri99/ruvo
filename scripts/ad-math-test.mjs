// Weekly-ad lines and what they come to, worked out by hand. 11 of these 24 were wrong when the file was written (2026-12-24).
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
console.log(`${failed ? 'FAIL' : 'ok  '} weekly-ad deals come to what they come to`);
console.log(failed ? `\n${failed} check(s) failed` : '\nall checks passed');
process.exit(failed ? 1 : 0);
