// "Where can I go cheaply" and whole-trip totals (server/tripfinder.js), and the pace Ruvo keeps with Google
// (server/googlepace.js). A made-up Explore page stands in for Google's, with its real card layout (2026-12-23): slow lists,
// "Oops", a date menu and the unusual-traffic page. Nothing goes online. Run: node scripts/trip-finder-test.mjs
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'trips-'));
process.env.AGENT_STUDIO_DATA = dir;
const T = await import('../server/tripfinder.js'), P = await import('../server/googlepace.js');
const { flightDeals } = await import('../server/deals.js');
let failed = 0;
const check = (name, ok, info = '') => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : ` (${String(info).slice(0, 900)})`}`); if (!ok) failed++; };
const fails = async (fn) => { try { await fn(); return ''; } catch (e) { return e.message; } };
const fresh = () => fs.rmSync(path.join(dir, 'google-travel.json'), { force: true });

// ---- What the request asks for ----
check('a request for hotels too gets whole-trip totals; one that rules them out, or never mentions them, does not', T.wantsHotelToo('Give me the 3 cheapest places with the total for flights and hotel.') && T.wantsHotelToo('somewhere cheap to go, and a place to stay') && !T.wantsHotelToo('Where can I fly for cheap? No hotel, I am staying with friends') && !T.wantsHotelToo('cheapest places to fly, flights only, I have a hotel') && !T.wantsHotelToo('Where can I fly for cheap in March?'));
check('the number of people comes from the request', T.peopleIn('a 4-night trip for 2 people') === 2 && T.peopleIn('the three of us') === 3 && T.peopleIn('3 cheapest places for a 4-night trip') === 0 && T.peopleIn('a plane for 180 people') === 0);
{
  const { createTools } = await import('../server/tools.js');
  const asks = async (request, args) => { const t = createTools({ workspace: dir, currentRequest: () => request, browser: {}, messages: [], evidence: [] }).deal_search; t.search = async (a) => JSON.stringify(a); return JSON.parse(await t.run(args)); };
  const real = await asks('Where can I go for cheap for a 4-night trip in March 2027, for 2 people? Give me the 3 cheapest places with the total for flights and hotel.', { kind: 'anywhere', from: 'ICT', month: '2027-03', nights: 4 });
  check('the search the agent really sent (2026-12-23) becomes one whole-trip search for both people', real.kind === 'trip' && real.travelers === 2 && real.month === '2027-03' && real.nights === 4, JSON.stringify(real));
  const nowhere = await asks('Where can I fly for cheap in March for 4 nights?', { kind: 'flight', from: 'ICT', month: '2027-03', nights: 4 });
  check('flights with a month and no destination is that search too', nowhere.kind === 'anywhere', JSON.stringify(nowhere));
  const plain = await asks('Where can I fly for cheap in March for 4 nights?', { kind: 'anywhere', from: 'ICT', month: '2027-03', nights: 4 }), given = await asks('a trip for 2 people with a hotel', { kind: 'trip', from: 'ICT', travelers: 3 });
  check('a fares-only question stays a fares-only search, and a number of travelers already given is kept', plain.kind === 'anywhere' && plain.travelers === undefined && given.travelers === 3, JSON.stringify([plain, given]));
}

// ---- The pace kept with Google ----
const t0 = Date.parse('2027-01-05T10:00:00');
check('pace: nothing searched, nothing held back', P.googleRests(t0) === '');
for (let i = 0; i < 39; i++) P.countGoogle(t0 + i * 1000);
check('pace: 39 searches in an hour are fine, the 40th is the last', P.googleRests(t0 + 60000) === '' && (P.countGoogle(t0 + 50000), /not "no flights"/.test(P.googleRests(t0 + 60000))));
check('pace: an hour later it may search again', P.googleRests(t0 + 3700000) === '');
fresh();
check('pace: an ordinary failure is not a block', !P.noteGoogleBlock('page load timed out before results appeared', t0) && P.googleRests(t0) === '');
check('pace: Google\'s own check makes it rest for 3 hours, and only that long', P.noteGoogleBlock('www.google.com: unusual traffic. This site blocks automated access.', t0) && /1:00 PM/.test(P.googleRests(t0 + 1000)) && P.googleRests(t0 + 2.9 * 3600000) !== '' && P.googleRests(t0 + 3.1 * 3600000) === '');
fresh();
let opened = 0;
const wall = { extract: async () => { opened++; throw new Error('www.google.com: unusual traffic. This site blocks automated access.'); } };
const trip = { from: 'ICT', to: 'DEN', depart: '2027-02-04', return: '2027-02-08' };
const b1 = await flightDeals(wall, trip), b2 = await flightDeals(wall, trip);
check('flights: a block is called a block, not "no flights", and the next search is not sent', /Google asked this PC to slow down/.test(b1) && !/No flights could be read/.test(b1) && /Not searched/.test(b2) && /kayak\.com\/flights\/ICT-DEN/.test(b2) && opened === 1, `${opened} ${b1}`);
fresh();

// ---- Dates ----
const now = new Date(2026, 11, 23);
check('dates: a month by name or number, with the trip length', JSON.stringify([T.datesFor({ month: 'march', nights: 3 }, now), T.datesFor({ month: '2027-02', nights: 7 }, now), T.datesFor({ nights: 14 }, now)]) === JSON.stringify([{ month: 'March', length: 'Weekend' }, { month: 'February', length: '1 week' }, { month: '', length: '2 weeks' }]));
check('dates: exact dates stay exact', JSON.stringify(T.datesFor({ depart: '2027-03-09', return: '2027-03-13', month: 'May' }, now)) === JSON.stringify({ depart: '2027-03-09', ret: '2027-03-13' }));
check('dates: a month past the page\'s six is refused, and so is a word that is no month', /next 6 months, not July 2027/.test(await fails(() => T.datesFor({ month: 'July' }, now))) && /not December 2027/.test(await fails(() => T.datesFor({ month: '2027-12' }, now))) && /must be a month/.test(await fails(() => T.datesFor({ month: 'summer' }, now))) && T.datesFor({ month: 'May' }, now).month === 'May');

// ---- The Explore page ----
const pw = await chromium.launch({ headless: true });
const ctx = await pw.newContext();
const card = ([place, price, from, to, a, b, stops = 'Nonstop']) => `<li data-code="/m/x"><h3>${place}</h3><div>${stops}</div><div>1 hr 45 min</div><div role="img" aria-label="Breeze"></div>${price ? `<span aria-label="${price} US dollars" data-gs="${Buffer.from(`\x0a\x1f4HB\xff${from}-${to}:${a}_${b}\x1a`, 'latin1').toString('base64').replace(/\+/g, '-').replace(/\//g, '_')}">$${price}</span>` : ''}</li>`;
const before = [['Miami', 108, 'ICT', 'FLL', '2027-01-09', '2027-01-17'], ['Québec City', 0, 'ICT', 'YQB', '', '']];
const march = [['Denver', 253, 'ICT', 'DEN', '2027-03-04', '2027-03-08', '1 stop'], ['Orlando', 1118, 'ICT', 'MCO', '2027-03-06', '2027-03-07'], ['Tampa', 118, 'ICT', 'TPA', '2027-03-05', '2027-03-08']];
const exact = [['Portland', 420, 'ICT', 'PDX', '2027-03-09', '2027-03-13'], ['Charleston', 348, 'ICT', 'CHS', '2027-03-09', '2027-03-13'], ['Denver', 284, 'ICT', 'DEN', '2027-03-09', '2027-03-13'], ['Portland', 310, 'ICT', 'PWM', '2027-03-09', '2027-03-13']];
let mode = '', loads = [];
await ctx.route('**/*', (route) => {
  const u = new URL(route.request().url()); loads.push(u.searchParams.get('q'));
  if (mode !== 'wall' && /travel\/flights/.test(u.pathname)) {
    // The calendar: prices for two months at a time, 100 + 10 x the day of the month, 90 on March 11 (a Thursday); blank when opened too early.
    const blank = mode === 'noprices' || (mode === 'late' && loads.length === 1), to = u.searchParams.get('q').match(/ to (\S+)/)[1];
    return route.fulfill({ contentType: 'text/html', body: `<body><span id="f"></span><input aria-label="Departure" id="dep"><div id="cal"></div><button id="nx" hidden>Next</button><script>
      const add = (m) => { for (let d = 1; d <= 28; d++) { const iso = '2027-0' + m + '-' + String(d).padStart(2, '0'), p = m > 4 ? 0 : (iso === '2027-03-11' ? 90 : 100 + d * 10) + ${to === 'OAK' ? 1000 : 0}; document.getElementById('cal').insertAdjacentHTML('beforeend', '<div data-iso="' + iso + '"><i aria-label="day">' + d + '</i>' + (p && !${blank} ? '<b aria-label=", ' + p.toLocaleString('en-US') + ' US dollars">$</b>' : '') + '</div>'); } };
      setTimeout(() => { document.getElementById('f').setAttribute('aria-label', 'From 300 US dollars round trip'); }, 150);
      document.getElementById('dep').onclick = () => { add(1); add(2); document.getElementById('nx').hidden = false; }; let at = 2; document.getElementById('nx').onclick = () => { add(++at); add(++at); };
    </script></body>` });
  }
  const home = (u.searchParams.get('q') || '').match(/from (\S+)/)?.[1] || 'ICT';
  if (mode === 'wall') return route.fulfill({ contentType: 'text/html', body: '<p>Our systems have detected unusual traffic from your computer network.</p>' });
  if (mode === 'empty') return route.fulfill({ contentType: 'text/html', body: '<p>Explore</p>' });
  const oops = mode === 'oops' && loads.length === 1;
  const swap = (l) => l.map((x) => [x[0], x[1] && (home === 'OKC' ? x[1] - 50 : x[1]), home, ...x.slice(3)]);
  return route.fulfill({ contentType: 'text/html; charset=utf-8', body: `<body><button id="chip">1-week trip in the next 6 months</button><div id="menu" role="dialog" hidden><button role="tab" id="exact">Specific dates</button><button>March</button><button>Weekend</button><input aria-label="Departure" id="d1"><input aria-label="Return" id="d2"><button id="done">Done</button></div><p id="msg">${oops ? 'Oops, something went wrong.' : ''}</p><ol id="list"></ol><script>
    const L = document.getElementById('list'), sets = ${JSON.stringify({ before: swap(before).map(card), march: swap(march).map(card), exact: swap(exact).map(card) })}; let picked = [];
    const show = (rows) => rows.forEach((r, i) => setTimeout(() => L.insertAdjacentHTML('beforeend', r), 60 + i * 60));
    if (!${oops}) show(sets.before);
    document.getElementById('chip').onclick = () => { document.getElementById('menu').hidden = false; };
    for (const b of document.querySelectorAll('#menu button')) b.addEventListener('click', () => picked.push(b.textContent));
    document.getElementById('done').onclick = () => { const f = document.getElementById('d1').value === '3/9/2027' && document.getElementById('d2').value === '3/13/2027'; setTimeout(() => { L.innerHTML = ''; show(f ? sets.exact : picked.includes('March') && picked.includes('Weekend') ? sets.march : []); }, 200); };
  </script></body>` });
});
const browser = { withTab: async (fn) => { const p = await ctx.newPage(); try { return await fn(p); } finally { await p.close(); } } };
const o = { now, pause: 120 };
const go = async (args, m = '') => { mode = m; loads = []; return T.anywhereDeals(browser, args, o); };

const any = await go({ from: 'ICT', travelers: 2 });
check('anywhere: a place with its real airport, dates, nights, total and link; a place with no fare is left out', /1\. \$108 — Miami \(ICT to FLL\), 2027-01-09 to 2027-01-17 \(8 nights\), Nonstop, 1 hr 45 min, Breeze — for 2: \$216 — https:\/\/www\.google\.com\/travel\/flights\?q=flights%20from%20ICT%20to%20FLL%20on%202027-01-09%20returning%202027-01-17/.test(any) && /1 places/.test(any) && !/bec City/.test(any), any);
const m = await go({ from: 'ICT', month: 'March', nights: 4 });
check('anywhere: the month and length are chosen on the page, the old list is not reported, and a 1-night trip does not answer 4 nights', /1\. \$118 — Tampa/.test(m) && /2\. \$253 — Denver .*1 stop/.test(m) && !/Orlando|Miami/.test(m) && /trips of about 4 nights, in March/.test(m), m);
const low = await go({ from: 'ICT', month: 'March', nights: 4, max_price: 200 });
check('anywhere: a price limit holds', /Tampa/.test(low) && !/Denver/.test(low), low);
const two = await go({ from: 'ICT, OKC', month: 'March', nights: 4 });
check('anywhere: of two home airports, each place keeps the cheaper one', /1\. \$68 — Tampa \(OKC to TPA\)/.test(two) && (two.match(/Tampa/g) || []).length === 1 && loads.length === 2, two);
const oops = await go({ from: 'ICT' }, 'oops');
check('anywhere: "Oops, something went wrong" is loaded once more', /Miami/.test(oops) && loads.length === 2, `${loads.length} ${oops}`);
check('anywhere: an empty page is said to have shown nothing, after two loads', /showed no places/.test(await fails(() => go({ from: 'ICT' }, 'empty'))) && loads.length === 2, loads.length);
check('anywhere: without a home airport it asks for one', /Give from/.test(await fails(() => go({}))));

// ---- Whole trips ----
const hotels = { Denver: 303, Charleston: 200, Tampa: 177 }, asked = [];
const row = (i, price, name, score, n, extra = '') => `${i}. $${price} before tax for 4 nights, 2 adults (about $10/night before tax) — ${name}: rated ${score}/10 (good) from ${n} reviews, 2 miles from downtown${extra} — https://www.booking.com/hotel/us/x.html?checkin=1`;
const hotel = async (a) => { asked.push(a); const p = hotels[a.where.split(/,| [A-Z]{3}$/)[0]]; if (!p) throw new Error('Booking.com did not answer'); return ['Hotels in X', '', row(1, 20, 'Your great stay', 10, 3), row(2, 30, 'City Hostel', 9, '2,000'), row(3, 40, 'Bad Inn', 4.2, 900), row(3, 45, 'Paradise RV', 9.8, 65), row(4, p - 50, 'Far Inn', 8, 400).replace('2 miles', '18.4 miles'), row(5, p, 'Fair Inn', 7.5, '1,653')].join('\n'); };
mode = ''; const tripArgs = { from: 'ICT', to: 'Denver, CO; CHS; Portland; Reno', depart: '2027-03-09', return: '2027-03-13', travelers: 2 };
const { places } = await import('../server/dealsweep.js');
const t = await T.tripDeals(browser, tripArgs, { ...o, hotel, places });
check('trip: total = both fares + the hotel, ranked by total rather than by fare', /1\. \$871 total before hotel tax — Denver/.test(t) && /2\. \$896 total before hotel tax — Charleston/.test(t) && /Flights: \$568 for 2 \(\$284 each/.test(t), t);
check('trip: a stay almost nobody reviewed, a hostel and a badly rated inn and one 18 miles out are not the hotel counted', /Fair Inn, rated 7\.5\/10 from 1,653 reviews/.test(t) && !/great stay|Hostel|Bad Inn|Far Inn|Paradise RV/.test(t));
check('trip: a hotel that could not be read gives no total, and comes last', /3\. Portland \(PWM\): flights \$620 .*hotel not known: Booking\.com did not answer, so no total/.test(t), t);
check('trip: a name two cities share shows both, each with its own airport\'s hotels', /Portland \(PDX\): flights \$840/.test(t) && ['Portland PWM', 'Portland PDX', 'Charleston CHS'].every((w) => asked.some((a) => a.where === w)), JSON.stringify(asked.map((a) => a.where)));
check('trip: a far hotel counts only when none is nearer, and is said to be far', T.hotelFor(row(1, 99, 'Far Inn', 8, 400).replace('2 miles', '18.4 miles')).miles === 18.4 && T.hotelFor([row(1, 90, 'A', 8, 400).replace('2 miles', '30 miles'), row(2, 99, 'B', 8, 400).replace('2 miles', '12 miles')].join('\n')).name === 'B' && /18\.4 miles from the center \(far out/.test(T.tripText([{ place: 'X', to: 'XXX', from: 'ICT', depart: '2027-03-09', return: '2027-03-13', price: 10, flights: 20, total: 119, hotel: T.hotelFor(row(1, 99, 'Far Inn', 8, 400).replace('2 miles', '18.4 miles')) }])));
check('trip: a place Google did not show is named, not dropped', /Not on Google's Explore page for these dates: Reno/.test(t), t);
check('trip: the hotel search gets the trip\'s own dates, group and the state the user gave', asked.some((a) => a.where === 'Denver, CO' && a.checkin === '2027-03-09' && a.checkout === '2027-03-13' && a.adults === 2 && a.quick === true), JSON.stringify(asked[0]));
asked.length = 0;
const some = await T.tripDeals(browser, { from: 'ICT', to: 'anywhere', month: 'March', nights: 4 }, { ...o, hotel, places });
check('trip: with no place named, the cheapest ones are priced', /1\. \$413 total .*Tampa/.test(some) && asked.length === 2, some);
check('trip: a total with tax is not called "before tax"', T.hotelFor('1. $350 total with tax ($303 before tax, hotel page) for 4 nights — Fair Inn: rated 8/10 (very good) from 99 reviews — https://b.com').taxed === true && T.hotelFor('1. about $350 with tax, estimated at 15% ($303 before tax) for 4 nights — Fair Inn: rated 8/10 (very good) from 99 reviews').total === 350 && T.hotelFor(row(1, 303, 'Fair Inn', 8, 99)).taxed === false && T.hotelFor('No hotel results') === null);
check('anywhere is understood in plain words, and a real place is not', ['', 'anywhere', 'Anywhere', 'somewhere warm'].every((x) => T.isAnywhere({ to: x })) && !T.isAnywhere({ to: 'Denver' }));

// ---- The cheapest dates ----
const live = [], flight = async (a) => { live.push(a); return 'Flights header\n1. $95 round trip — Frontier, Nonstop, 0 carry-on bags included\n2. $140 round trip — Delta, 1 stop, 1 carry-on bag included'; };
const span = { from: ['ICT'], to: ['DEN'], start: '2027-02-10', end: '2027-04-20', nights: 4 };
const dates = async (a, m = '') => { mode = m; loads = []; live.length = 0; fresh(); return T.cheapestDates(browser, { ...span, ...a }, { flight, pause: 60 }); };
const d1 = await dates({ travelers: 2 });
// Worked out from a 2027 calendar: Feb 10-28 is 19 days, March 1-28 is 28, April 1-20 is 20 = 67; March 11 is a Thursday, 4 nights on is Monday the 15th.
check('dates: every day in the range is compared, months ahead, and none outside it', /67 departure days compared/.test(d1) && /1\. \$90 — Thu 2027-03-11 to Mon 2027-03-15 — for 2: \$180/.test(d1) && !/2027-02-0|2027-04-2[1-9]/.test(d1), d1);
check('dates: the cheapest of each month is named', /March 2027 \$90 \(2027-03-11\); April 2027 \$110 \(2027-04-01\); February 2027 \$200 \(2027-02-10\)/.test(d1), d1);
check('dates: the cheapest day is looked up as it is now', live.length === 1 && live[0].depart === '2027-03-11' && live[0].return === '2027-03-15' && live[0].travelers === 2 && /checked now ---\nFlights header/.test(d1), JSON.stringify(live));
const fri = await dates({ leave: T.leaveDays('friday, Sat') });
check('dates: only the weekdays asked for', /1\. \$120 — Fri 2027-04-02/.test(fri) && !/— (Sun|Mon|Tue|Wed|Thu) 2027/.test(fri) && /leaving Fri or Sat/.test(fri), fri);
check('dates: a word that is no weekday is refused', /must be weekdays/.test(await fails(() => T.leaveDays('soon'))) && T.leaveDays('').length === 0 && T.leaveDays('Thu, Fri and thursday').join() === 'Thu,Fri');
const pairs = await dates({ to: ['OAK', 'SFO'] });
check('dates: two destinations are ranked together', /1\. \$90 — ICT to SFO, Thu/.test(pairs) && loads.length === 2 && live[0].to === 'SFO', pairs);
check('dates: a calendar that opened without prices is opened once more', /67 departure days/.test(await dates({}, 'late')) && loads.length === 2);
check('dates: one that never shows prices is left to the day-by-day search', await dates({}, 'noprices') === null && loads.length === 2);
check('dates: too many pairs are left to it too', await dates({ to: ['A', 'B', 'C', 'D', 'E'] }) === null && loads.length === 0);
check('dates: a block stops it, said as a block', /slow down/.test(await fails(() => dates({ to: ['OAK', 'SFO'] }, 'wall'))) && loads.length === 1);
fresh();
const { expandDealSweep } = await import('../server/dealsweep.js');
const days = expandDealSweep({ kind: 'flight', from: 'ICT', to: 'DEN', depart: '2027-03-01..2027-03-31', nights: 3, leave_on: 'Thu, Fri' });
check('sweep: the day-by-day search keeps to the weekdays too', days.length === 8 && days.every((x) => ['04', '05', '11', '12', '18', '19', '25', '26'].includes(x.depart.slice(8)) && !('leave_on' in x)), days.map((x) => x.depart).join());

// ---- The leading trips' fares are looked up again ----
const fare = (p, bag) => `x\n1. $${p} round trip — Frontier, Nonstop, 0 carry-on bags included\n2. $${bag} round trip — Delta, 1 stop, 1 carry-on bag included`;
mode = ''; const looked = [];
const again = await T.tripDeals(browser, { ...tripArgs, to: 'Denver; CHS' }, { ...o, hotel, places, flight: async (a) => { looked.push(a.to); return a.to === 'DEN' ? fare(400, 450) : fare(348, 360); } });
check('trip: a fare that went up moves the trip down, with both prices and the carry-on fare shown', /1\. \$896 total .*Charleston/.test(again) && /2\. \$1,103 total .*Denver/.test(again) && /\$400 each, ICT to DEN; checked now, was listed at \$284; the fare with a carry-on is \$450 each, \$50 more/.test(again) && /Fares already include taxes/.test(again) && looked.join() === 'DEN,CHS', again);
const dead = await T.tripDeals(browser, { ...tripArgs, to: 'Denver; CHS' }, { ...o, hotel, places, flight: async () => { throw new Error('offline'); } });
check('trip: a fare that could not be looked up is said to be unchecked', (dead.match(/not checked now/g) || []).length === 2 && /\$871 total/.test(dead), dead);

// ---- Car, carry-on and the drive to a farther airport ----
const carText = (rows) => ['Car rentals at DEN', '', ...rows.map(([p, more = ''], i) => `${i + 1}. $${p} total via Expedia — Kia Soul (Standard), rental company Alamo, DEN: Denver, Shuttle${more}`)].join('\n');
check('car: bait prices are passed over, by the day', T.carFor(carText([[14], [79], [80], [120]]), { days: 4 }).total === 80 && T.carFor(carText([[14], [79]]), { days: 1 }).total === 79 && T.carFor(carText([[90, ' [UNUSUALLY LOW: confirm]'], [140]]), { days: 4 }).total === 140 && T.carFor(carText([[14]]), { days: 4 }) === null && /Kia Soul .*Alamo/.test(T.carFor(carText([[90]]), { days: 4 }).what));
const youngText = `${carText([[90]])}\nCheapest with a known under-25 fee: $100 total via Kayak — Corolla, rental company Alamo + under-25 fee $25/day x 4 = about $200 total`;
check('car: a young driver gets the price with the fee, or none', T.carFor(youngText, { young: true, days: 4 }).total === 200 && T.carFor(carText([[90]]), { young: true, days: 4 }) === null && T.carFor('Cheapest with a known under-25 fee: $150 total via Turo — 2014 Ford Focus, Tampa, FL', { young: true }).total === 150);
const withCar = await T.tripDeals(browser, { ...tripArgs, to: 'Denver; CHS' }, { ...o, hotel, places, car: async (r) => (r.to === 'DEN' ? { total: 160, what: 'via Expedia — Kia Soul' } : null) });
// 2 x $284 + $303 + $160 = $1,031
check('trip: the car is in the total, and a trip whose car could not be priced has none', /1\. \$1,031 total .*Denver/.test(withCar) && /Car: \$160 via Expedia/.test(withCar) && /2\. Charleston \(CHS\): flights \$696 .*hotel \$200: no rental car .*so no total/.test(withCar) && /plus a rental car/.test(withCar) && !/a car or rides/.test(withCar), withCar);
const carry = await T.tripDeals(browser, { ...tripArgs, to: 'Denver; CHS', carry_on: true }, { ...o, hotel, places, flight: async (a) => (a.to === 'DEN' ? fare(284, 437) : fare(348, 360)) });
// Denver 2 x 437 + 303 = 1,177; Charleston 2 x 360 + 200 = 920
check('trip: with carry-ons the order follows the fares that include them', /1\. \$920 total .*Charleston/.test(carry) && /2\. \$1,177 total .*Denver/.test(carry) && /\$874 for 2 \(\$437 each with a carry-on; \$284 without/.test(carry) && /Not included: checked bags/.test(carry), carry);
const noBag = await T.tripDeals(browser, { ...tripArgs, to: 'Denver', carry_on: true }, { ...o, hotel, places, flight: async () => 'x\n1. $284 round trip — Frontier, Nonstop, 0 carry-on bags included' });
check('trip: an unknown carry-on fare is not passed off as included', /\$871 total/.test(noBag) && /carry-on fare not known, so NOT included/.test(noBag), noBag);
const roads = []; const route = async (a, b) => { roads.push(`${a}>${b}`); if (/TUL/.test(b)) throw new Error('no route'); return { r: { distance: 200 * 1609.344, duration: 4 * 3600 } }; };
// 400 miles / 25 mpg x $3 = $48. Fares from OKC are $50 less each: Denver 2 x 234 + 303 + 48 = 819.
const far = await T.tripDeals(browser, { ...tripArgs, from: 'ICT, OKC', to: 'Denver', gas_price: 3, mpg: 25 }, { ...o, hotel, places, route });
check('trip: flying from a farther airport counts the drive there', /1\. \$819 total .*Denver/.test(far) && /Drive to OKC: 200 miles each way \(about 4\.0 hours\), about \$48 in gas round trip/.test(far) && roads.join() === 'ICT airport>OKC airport', far);
const lost = await T.tripDeals(browser, { ...tripArgs, from: 'ICT, TUL', to: 'Denver' }, { ...o, hotel, places, route });
check('trip: a drive that could not be looked up is said to be left out', /The drive to TUL could not be looked up/.test(lost) && !/Drive to TUL/.test(lost), lost);

// ---- Watching for a cheap trip anywhere ----
const W = await import('../server/watches.js'), told = [];
W.addWatch({ agentId: 'a', kind: 'anywhere', args: { from: 'ICT', month: 'March', nights: 4 }, everyHours: 12, below: 100, best: { price: 118, line: '$118 — Tampa' } });
await W.checkDue(null, (w, msg) => told.push(msg), { now: () => Date.now() + 13 * 3600000, runSearch: async () => 'Cheapest places\n\n1. $89 — Orlando (ICT to MCO), 2027-03-04 to 2027-03-08' });
check('watch: a cheaper place to fly is told, with the place', told.length === 1 && /89/.test(told[0]) && /Orlando/.test(told[0]) && /cheapest place to fly from ICT, March, about 4 nights/.test(W.loadWatches()[0].title), `${told} ${W.loadWatches()[0]?.title}`);

const wallSaid = await fails(() => go({ from: 'ICT' }, 'wall')), sent = loads.length;
check('blocked: said plainly, and nothing more is sent to Google', /Google asked this PC to slow down/.test(wallSaid) && sent === 1 && /slow down/.test(await fails(() => go({ from: 'ICT' }))) && loads.length === 0, wallSaid);

await pw.close();
fs.rmSync(dir, { recursive: true, force: true });
console.log(failed ? `\n${failed} check(s) failed` : '\nall checks passed');
process.exit(failed ? 1 : 0);
