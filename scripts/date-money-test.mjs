// Work moved from the model to code: free time between appointments, and late fees under an
// agreement's rules. Run: node scripts/date-money-test.mjs
import { freeSlots } from '../server/datetools.js';
import { lateFee } from '../server/money.js';

let failed = 0;
const check = (name, ok, info = '') => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${info && !ok ? ` (${info})` : ''}`); if (!ok) failed++; };

// l5-free-slot (2026-10-22): the agent missed Wednesday 11:00-12:30.
const cal = 'date,start,end,event\n2026-10-20,09:00,10:30,Standup\n2026-10-20,10:30,12:00,Client call\n2026-10-20,12:00,13:00,Lunch\n2026-10-20,13:00,14:00,Budget\n2026-10-20,14:30,16:00,Training\n2026-10-20,16:00,17:00,Inbox\n2026-10-21,09:00,11:00,Workshop\n2026-10-21,12:30,13:30,Lunch with Sam\n2026-10-21,13:30,17:00,Project work';
const free90 = freeSlots({ busy: cal, minutes: 90 });
check('90 minutes: only Wednesday 11:00 AM-12:30 PM', /Tuesday, Oct 20: none/.test(free90) && /Wednesday, Oct 21: 11:00 AM-12:30 PM \(90 min\)/.test(free90), free90);
check('30 minutes: Tuesday 2:00-2:30 PM shows', /Tuesday, Oct 20: 2:00 PM-2:30 PM/.test(freeSlots({ busy: cal, minutes: 30 })));
check('overlapping appointments are merged', /9:00 AM-10:00 AM/.test(freeSlots({ busy: '2026-10-22,10:00,12:00\n2026-10-22,11:00,13:00', minutes: 30, to: '14:00' })) && /1:00 PM-2:00 PM/.test(freeSlots({ busy: '2026-10-22,10:00,12:00\n2026-10-22,11:00,13:00', minutes: 30, to: '14:00' })));
check('12-hour times are read', /9:00 AM-10:00 AM/.test(freeSlots({ busy: '2026-10-22,10:00 AM,2:30 PM', minutes: 60, to: '5 PM' })));
check('a day with nothing booked is all free', /Thursday, Oct 22: 9:00 AM-5:00 PM \(480 min\)/.test(freeSlots({ busy: '', days: '2026-10-22', minutes: 60 })));

// l2-lease (2026-10-22): $75 + $10 per additional day after the 5th, paid on the 7th: $85, not $95.
check('late fee: paid the 7th, late after the 5th: $85, total $1,535', /Late fee: \$75\.00 \+ 1 x \$10\.00 = \$85\.00/.test(lateFee({ amount: 1450, due_day: 1, late_after_day: 5, paid_day: 7, fee: 75, per_day: 10, cap: 150 })) && /\$1,535\.00/.test(lateFee({ amount: 1450, due_day: 1, late_after_day: 5, paid_day: 7, fee: 75, per_day: 10, cap: 150 })));
check('late fee: the first late day is the base fee only', /= \$75\.00\./.test(lateFee({ late_after_day: 5, paid_day: 6, fee: 75, per_day: 10 })));
check('late fee: capped', /capped at \$150\.00/.test(lateFee({ amount: 1450, late_after_day: 5, paid_day: 20, fee: 75, per_day: 10, cap: 150 })));
check('late fee: on time is not late', /not late/.test(lateFee({ amount: 1450, late_after_day: 5, paid_day: 5, fee: 75 })));

// Every money and date feature, against answers worked out independently of this code (standard
// amortization and annuity formulas, a calendar): before 2026-10-24 only late fees and free slots were
// tested, and the planted-bug check showed none of the rest were.
{
  const { moneyMath } = await import('../server/money.js');
  const { dateMath } = await import('../server/datetools.js');
  const has = async (f, a, ...want) => { const out = String(await f(a)); return want.every((w) => out.includes(w)) || out; };
  const fails = async (f, a, re) => { try { await f(a); return false; } catch (e) { return re.test(e.message); } };
  check('loan: $20,000 at 6% for 5 years is $386.66 a month, $3,199.36 interest', (await has(moneyMath, { action: 'loan', amount: 20000, rate: 6, years: 5 }, '$386.66', '$3,199.36')) === true);
  check('loan: a down payment comes off the amount', (await has(moneyMath, { action: 'loan', amount: 25000, down_payment: 5000, rate: 6, years: 5 }, '$386.66')) === true);
  check('loan: 0% is the amount over the months', (await has(moneyMath, { action: 'loan', amount: 1200, rate: 0, months: 12 }, '$100.00', 'Total interest: $0.00')) === true);
  check('savings: $100 a month at 5% for 10 years is $15,528.23', (await has(moneyMath, { action: 'savings', monthly: 100, rate: 5, years: 10 }, '$15,528.23', '$3,528.23')) === true);
  check('savings: that goal needs $100.00 a month', (await has(moneyMath, { action: 'savings', goal: 15528.23, rate: 5, years: 10 }, 'deposit $100.00 a month')) === true);
  check('split: $100 + 10% tax + 20% tip on the pre-tax bill, 4 people = $32.50 each', (await has(moneyMath, { action: 'split', amount: 100, people: 4, tax_percent: 10, tip_percent: 20 }, '$130.00', '$32.50')) === true);
  check('split: three ways', (await has(moneyMath, { action: 'split', amount: 90, people: 3 }, '$30.00')) === true);
  check('percent: 80 to 60 is down 25%, 50 to 75 up 50%', (await has(moneyMath, { action: 'percent', from: 80, to: 60 }, 'down 25.00%')) === true && (await has(moneyMath, { action: 'percent', from: 50, to: 75 }, 'up 50.00%')) === true);
  check('a missing amount is asked for, not taken as $0', await fails(moneyMath, { action: 'split', people: 3 }, /Give amount/));
  check('an unknown action is refused', await fails(moneyMath, { action: 'divide' }, /./));
  check('dates: Jan 31 + 1 month is Feb 28 (no Feb 31)', (await has(dateMath, { action: 'add', date: '2027-01-31', amount: 1, unit: 'months' }, 'February 28, 2027')) === true);
  check('dates: 3 weeks after Mar 10 is Mar 31; 10 days back from Mar 5 is Feb 23', (await has(dateMath, { action: 'add', date: '2027-03-10', amount: 3, unit: 'weeks' }, 'March 31, 2027')) === true && (await has(dateMath, { action: 'add', date: '2027-03-05', amount: -10, unit: 'days' }, 'February 23, 2027')) === true);
  check('dates: an unknown action is refused, not taken as time_in', (() => { try { dateMath({ action: 'bogus' }); return false; } catch (e) { return /action must be/.test(e.message); } })());
  check('dates: Jan 1 to Mar 1, 2027 is 59 days and 2 whole months', (await has(dateMath, { action: 'between', start: '2027-01-01', end: '2027-03-01' }, '59 days', '2 whole months')) === true);
  check('dates: a range with no end is asked for', await fails(dateMath, { action: 'between', start: '2027-01-01' }, /needs end/));
  check('dates: "the 31st" in February is Feb 28', (await has(dateMath, { action: 'occurrences', day_of_month: 31, after: '2027-01-15', count: 3 }, 'January 31, 2027', 'February 28, 2027', 'March 31, 2027')) === true);
  check('dates: the Fridays after Jan 1, 2027 are Jan 8 and 15', (await has(dateMath, { action: 'occurrences', weekday: 'Friday', after: '2027-01-01', count: 2 }, 'January 8, 2027', 'January 15, 2027')) === true);
  const tmr = new Date(); tmr.setDate(tmr.getDate() + 1);
  check('dates: "tomorrow" + 0 days is tomorrow', (await has(dateMath, { action: 'add', date: 'tomorrow', amount: 0, unit: 'days' }, tmr.toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' }))) === true);
  check('dates: "until" stops the list', (await (async () => { const o = String(await dateMath({ action: 'occurrences', weekday: 'Friday', after: '2027-01-01', until: '2027-01-20', count: 10 })); return o.includes('January 15, 2027') && !o.includes('January 22, 2027'); })()));
  // "Up to" a day that is itself one of them includes it, in the list (the heading names that day too): Jan 15, 2027 is a Friday (mutate.mjs: > for >= went unnoticed).
  check('dates: "until" a Friday includes that Friday', (await has(dateMath, { action: 'occurrences', weekday: 'Friday', after: '2027-01-01', until: '2027-01-15', count: 10 }, '- Fri, January 8, 2027', '- Fri, January 15, 2027')) === true);
  check('dates: "the 15th" up to Feb 15 includes Feb 15', (await has(dateMath, { action: 'occurrences', day_of_month: 15, after: '2027-01-01', until: '2027-02-15' }, '- Fri, January 15, 2027', '- Mon, February 15, 2027')) === true);
  // Names that aren't currencies are refused before any request, on either side (mutate.mjs: || for && went
  // unnoticed). Common names ("dollars", "euros") are mapped to codes since 2026-11-19 (arg-aliases-test).
  check('convert: an unknown name to EUR is refused with how to say it', await fails(moneyMath, { action: 'convert', amount: 10, from: 'doubloons', to: 'EUR' }, /3-letter currency codes/));
  check('convert: USD to an unknown name is refused too', await fails(moneyMath, { action: 'convert', amount: 10, from: 'USD', to: 'gold coins' }, /3-letter currency codes/));
  { // By a calendar, December 25, 2027 and June 19, 2027 are Saturdays and July 4, 2027 is a Sunday; the service gives the day off.
    const { holidayRows } = await import('../server/datetools.js'), h = (date, name, more = {}) => ({ date, name, localName: name, counties: null, ...more });
    const list = [h('2027-06-18', 'Juneteenth National Independence Day'), h('2027-07-05', 'Independence Day'), h('2027-09-06', 'Labour Day', { localName: 'Labor Day' }), h('2027-10-11', 'Some State Day', { counties: ['US-AL'] }), h('2027-12-24', 'Christmas Day')];
    const us = holidayRows(list, 'US', 2027).join('\n');
    check('holidays: the day itself, with the day off beside it', /- Sat, December 25, 2027: Christmas Day \(falls on a weekend; the day off is Fri, December 24, 2027\)/.test(us) && /Sun, July 4, 2027: Independence Day .*Mon, July 5/.test(us) && /Sat, June 19, 2027: Juneteenth.*Fri, June 18/.test(us) && /Mon, September 6, 2027: Labor Day$/m.test(us) && !/Some State/.test(us), us);
    check('holidays: a date that is the day itself has no note, another country is left as given', !/day off/.test(holidayRows([h('2026-12-25', 'Christmas Day')], 'US', 2026).join()) && holidayRows([h('2027-12-27', 'Christmas Day')], 'GB', 2027).join() === '- Mon, December 27, 2027: Christmas Day');
    check('holidays: "after" counts from the day itself', holidayRows(list, 'US', 2027, new Date(2027, 11, 25)).length === 1);
  }
  check('holidays 2027: MLK Jan 18, Memorial Day May 31, Thanksgiving Nov 25', (await has(dateMath, { action: 'holidays', year: 2027 }, 'January 18, 2027', 'May 31, 2027', 'November 25, 2027')) === true);
}

// share: whole items split evenly. The l8-chores list (2026-10-29: the model cut chores into pieces);
// the most even whole-chore split, worked out by hand, is 155 / 165 / 175.
{
  const { moneyMath } = await import('../server/money.js');
  const chores = [['dishes', 140], ['laundry', 60], ['vacuuming', 45], ['taking out trash', 15], ['cleaning the bathroom', 40], ['yard work', 90], ['walking the dog', 105]].map(([name, amount]) => ({ name, amount }));
  const out = String(await moneyMath({ action: 'share', names: ['Kid 1', 'Kid 2', 'Kid 3'], items: chores }));
  const rows = out.split('\n').filter((l) => /^Kid \d, /.test(l));
  check('share: every chore once, whole', rows.length === 7 && chores.every((c) => rows.filter((r) => r.includes(`, ${c.name}, ${c.amount}`)).length === 1));
  const totals = [...out.matchAll(/^- Kid \d: (\d+)/gm)].map((x) => Number(x[1])).sort((x, y) => x - y);
  check('share: the most even split (155, 165, 175; 20 apart)', totals.join() === '155,165,175' && /Most minus least: 20\./.test(out));
  const cost = String(await moneyMath({ action: 'share', people: 2, money: true, items: [{ name: 'gas', amount: 10 }, { name: 'food', amount: 7 }, { name: 'tolls', amount: 5 }, { name: 'parking', amount: 4 }, { name: 'snacks', amount: 4 }] }));
  check('share: costs between 2 people can come out exactly even ($15.00 each)', (cost.match(/: \$15\.00 \(/g) || []).length === 2 && /Most minus least: \$0\.00/.test(cost));
  const many = Array.from({ length: 40 }, (_, i) => ({ name: `box ${i + 1}`, amount: ((i * 37) % 23) + 1 }));
  const t0 = Date.now();
  const big = String(await moneyMath({ action: 'share', people: 4, items: many }));
  check('share: 40 items between 4 people is quick and close to even', Date.now() - t0 < 2000 && Number(big.match(/Most minus least: ([\d.]+)/)[1]) <= 1);
  // Too many items to try every split (2^22): biggest-first alone gives 7 vs 5; a swap evens it to 6 and 6.
  const long = [3, 3, 2, 2, 2, ...new Array(17).fill(0)].map((amount, i) => ({ name: `item ${i + 1}`, amount }));
  check('share: long lists are evened out by swaps (6 and 6, not 7 and 5)', /Most minus least: 0\./.test(String(await moneyMath({ action: 'share', people: 2, items: long }))));
  check('share: an item with no amount is refused, not counted as 0', await moneyMath({ action: 'share', people: 2, items: [{ name: 'a', amount: 3 }, { name: 'b' }] }).then(() => false, (e) => /amount for b/.test(e.message)));
}

// compare: true totals over the same stretch, worked out by hand.
{
  const { moneyMath } = await import('../server/money.js');
  const gyms = String(await moneyMath({ action: 'compare', months: 12, options: [
    { name: 'Planet Fitness', price: 15, per: 'month', fees: [{ name: 'sign-up', amount: 1, per: 'once' }, { name: 'annual fee', amount: 49, per: 'year' }], rating: 4.1, reviews: 900 },
    { name: 'YMCA', price: 31.5, per: 'month', rating: 4.6, reviews: 300 },
    { name: 'Crunch', price: 12.99, per: 'month', fees: [{ name: 'enrollment', amount: 49.99, per: 'once' }, { name: 'annual fee', amount: 59.99, per: 'year' }], rating: 3.9 },
  ] }));
  // 15x12+1+49 = 230; 12.99x12+49.99+59.99 = 265.86; 31.5x12 = 378.
  check('compare: gyms over a year with every fee (230, 265.86, 378), cheapest first', /1\. Planet Fitness: \$230\.00[\s\S]*2\. Crunch: \$265\.86[\s\S]*3\. YMCA: \$378\.00/.test(gyms));
  check('compare: the lowest monthly price isn\'t the cheapest once fees count', /Cheapest: Planet Fitness at \$230\.00, \$35\.86 less than Crunch/.test(gyms));
  check('compare: best rated and best value named', /Best rated: YMCA \(4\.6\/5\)/.test(gyms) && /Best value \(cheapest rated 4\/5 or better\): Planet Fitness/.test(gyms));
  // 3 nights: 129x3 + 25x3 resort fee = 462; 149x3 = 447.
  const hotels = String(await moneyMath({ action: 'compare', nights: 3, options: [{ name: 'Hotel A', price: 129, per: 'night', fees: [{ name: 'resort fee', amount: 25, per: 'night' }], rating: 8.4 }, { name: 'Hotel B', price: 149, per: 'night', rating: 7.6 }] }));
  check('compare: a resort fee per night makes the cheaper rate cost more (447 vs 462)', /1\. Hotel B: \$447\.00[\s\S]*2\. Hotel A: \$462\.00/.test(hotels) && /over 3 nights/.test(hotels));
  check('compare: 10-point ratings: best value is 8/10 or better', /Best value \(cheapest rated 8\/10 or better\): Hotel A/.test(hotels));
  // 2 years: 10/month x 24 + 100 once = 340 vs 25/month x 24 = 600.
  check('compare: over 24 months, a yearly fee counts twice', /\$340\.00/.test(String(await moneyMath({ action: 'compare', months: 24, options: [{ name: 'A', price: 10, per: 'month', fees: [{ name: 'setup', amount: 100, per: 'once' }] }, { name: 'B', price: 25, per: 'month' }] }))) && /B: \$318\.00/.test(String(await moneyMath({ action: 'compare', months: 24, options: [{ name: 'A', price: 20, per: 'month' }, { name: 'B', price: 10, per: 'month', fees: [{ name: 'yearly', amount: 39, per: 'year' }] }] }))));
  const bad = async (a) => moneyMath(a).then(() => false, () => true);
  check('compare: one option, an unknown "per" or a missing price is refused', await bad({ action: 'compare', options: [{ name: 'A', price: 1, per: 'month' }] }) && await bad({ action: 'compare', options: [{ name: 'A', price: 1, per: 'fortnight' }, { name: 'B', price: 2, per: 'month' }] }) && await bad({ action: 'compare', options: [{ name: 'A', per: 'month' }, { name: 'B', price: 2, per: 'month' }] }));
}

// time_in: the hour difference to a city, signed the right way. Kolkata is UTC+5:30 all year; this
// computer's own offset is read independently (getTimezoneOffset). The city comes from a stand-in geocoder.
{
  const { dateMath } = await import('../server/datetools.js');
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    if (/geocoding-api\.open-meteo\.com/.test(String(url))) return { ok: true, status: 200, json: async () => ({ results: [{ name: 'Kolkata', admin1: 'West Bengal', country: 'India', country_code: 'IN', latitude: 22.57, longitude: 88.36, timezone: 'Asia/Kolkata', population: 4631392 }] }) };
    throw new TypeError('fetch failed (offline test)');
  };
  try {
    const out = await dateMath({ action: 'time_in', location: 'Kolkata' });
    const diff = 5.5 + new Date().getTimezoneOffset() / 60; // Kolkata minus here, in hours
    const want = diff === 0 ? 'Same time.' : `Kolkata is ${Math.abs(diff)} hour${Math.abs(diff) === 1 ? '' : 's'} ${diff > 0 ? 'ahead' : 'behind'}.`;
    check('time_in: the difference to Kolkata (UTC+5:30), ahead or behind the right way', out.endsWith(want), `${out} | expected ${want}`);
  } finally {
    globalThis.fetch = realFetch;
  }
}


{ // Product recalls before a resale (2026-12-24): made-up answers in the agency's own form.
  const { productRecalls } = await import('../server/lookup.js');
  const rec = (RecallID, RecallDate, Title, Description, Name) => ({ RecallID, RecallDate: `${RecallDate}T00:00:00`, Title, Description, Products: [{ Name }], RemedyOptions: [{ Option: 'Refund' }], URL: `https://www.cpsc.gov/${RecallID}` });
  const list = [rec(1, '2019-04-12', 'Acme Recalls Sleepers', 'All Acme Dreamy sleepers.', 'Dreamy Sleepers'), rec(2, '2021-05-05', 'Acme Recalls Treadmills', 'Model TR02 only.', 'Acme Runner treadmill'), rec(3, '2023-01-09', 'Acme Reannounces Recall of Dreamy Sleepers', 'All of them.', 'Sleepers')], asked = [];
  const get = async (u) => { asked.push(u); return list; };
  const hit = await productRecalls('Acme Dreamy sleeper', get);
  check('recalls: each matching one once, newest first, nothing else', /^2 CPSC recall/.test(hit) && hit.indexOf('2023-01-09') < hit.indexOf('2019-04-12') && !/Treadmills/.test(hit) && /Selling a recalled product is illegal/.test(hit) && asked.every((u) => u.startsWith('https://www.saferproducts.gov/')), hit);
  const none = await productRecalls('Acme toaster', get);
  check('recalls: no match is never called safe, near ones are named as not the same', /^No CPSC recall names all/.test(none) && /not proof it is safe/.test(none) && /Closest, not the same/.test(none) && /doesn't name: toaster/.test(none), none);
  check('recalls: nothing to look up is an error', /needs query/.test(await productRecalls('the a', get).then(() => '', (e) => e.message)));
}
{ // Costs named in the caller's own words (2026-12-24): counted or refused, never dropped.
  const { compareOffers, flipProfit } = await import('../server/money.js');
  const threw = (f) => { try { f(); return ''; } catch (e) { return e.message; } };
  const two = (b) => compareOffers({ options: [{ name: 'A', price: 359, shipping: 0 }, { name: 'B', price: 340, ...b }] });
  check('shipping beside the price decides which is cheapest', /1\. A: \$359\.00[\s\S]*2\. B: \$365\.00/.test(two({ shipping: 25 })) && /Cheapest: A/.test(two({ shipping: '$25' })), two({ shipping: 25 }));
  const gym = compareOffers({ options: [{ name: 'G', price: 20, per: 'month', annual_fee: 49, sign_up_fee: 10 }, { name: 'H', price: 26, per: 'month' }] });
  check('a yearly and a one-time fee are counted once over 12 months', /G: \$299\.00/.test(gym) && /H: \$312\.00/.test(gym), gym);
  check('a discount or a percentage it can\'t place is refused, not skipped', /"discount"/.test(threw(() => two({ discount: 20 }))) && /"tax_percent"/.test(threw(() => two({ tax_percent: 7 }))));
  check('notes and ratings change nothing', /B: \$340\.00/.test(two({ note: 'free returns', store: 'X', rating: 4 })));
  const f = flipProfit({ buy_price: 250, sell_price: 420, shipping: 18 });
  check('a flip counts the shipping given and says no selling fee was', /Net profit: \$152\.00/.test(f) && /NO SELLING FEE IS COUNTED/.test(f) && /eBay the net profit would be \$\d+/.test(f), f);
  const local = flipProfit({ buy_price: 100, sell_price: 150, platform: 'local' });
  check('a local sale needs no such warning', /Net profit: \$50\.00/.test(local) && !/NO SELLING FEE|No shipping/.test(local), local);
  check('a cost a flip can\'t place is refused', /"repair_cost"/.test(threw(() => flipProfit({ buy_price: 1, sell_price: 2, repair_cost: 5 }))) && /not "shipping" as well/.test(threw(() => flipProfit({ buy_price: 1, sell_price: 2, shipping: 5, sell_shipping: 5 }))));
}

console.log(failed ? `\n${failed} check(s) failed` : '\nall checks passed');
process.exitCode = failed ? 1 : 0; // not process.exit: right after a web request it crashes Node on Windows (exit 127)
