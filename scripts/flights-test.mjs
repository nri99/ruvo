// Flight results (server/deals.js flightDeals) and the price history they keep (server/pricehistory.js),
// in a scratch data folder, never the user's. The flights are the real BNA to DEN results of goal-1
// (2026-10-31), written back in the aria-label form Google Flights gives them. Run: node scripts/flights-test.mjs
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'flights-'));
process.env.AGENT_STUDIO_DATA = dir;
const started = Date.now();
const { flightDeals } = await import('../server/deals.js');
const { recordPrice, priceContext } = await import('../server/pricehistory.js');
const { siteStatus } = await import('../server/sitehealth.js');

let failed = 0;
const check = (name, ok, info = '') => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${info && !ok ? ` (${info})` : ''}`); if (!ok) failed++; };

const flight = (price, airline, leaves, arrives, duration, layover, city, bags) => `From ${price} US dollars round trip total. 1 stop flight with ${airline}. Leaves Springfield International Airport at ${leaves} on Saturday, January 23 and arrives at Denver International Airport at ${arrives} on Saturday, January 23. Total duration ${duration}. Layover (1 of 1) is a ${layover} layover at ${city} Airport in ${city}. ${bags} carry-on bags included.`;
const items = [
  flight(357, 'United', '6:46 AM', '11:37 AM', '5 hr 51 min', '1 hr 5 min', 'Houston', 0),
  flight(357, 'American', '12:03 PM', '4:32 PM', '5 hr 29 min', '1 hr 8 min', 'Dallas', 1),
  flight(357, 'Delta', '10:28 AM', '5:38 PM', '8 hr 10 min', '3 hr 32 min', 'Atlanta', 1),
];
const browser = { extract: async () => ({ items, insight: 'Prices are currently high' }) };
const args = { from: 'BNA', to: 'DEN', depart: '2027-01-23', return: '2027-01-26' };

const one = await flightDeals(browser, { ...args, travelers: 1 });
check('flights: each fare with its airline and times', /1\. \$357 round trip — United, 1 stop flight|1\. \$357 round trip — United/.test(one) && /leaves 6:46 AM/.test(one) && /arrives 11:37 AM/.test(one), one.split('\n')[4]);
check('flights: one traveler, no per-person note or totals', !/per person/.test(one) && !/travelers:/.test(one));
check('flights: Google\'s price insight is passed on', /Google's price insight: Prices are currently high/.test(one));
// goal-6: a round trip says the times are outbound and the return is picked on the link; one way doesn't.
check('flights: round trip says the return is chosen on the page', /the outbound flights; Google Flights shows the return flights after one is picked/.test(one) && !/outbound flights; Google/.test(await flightDeals(browser, { ...args, return: undefined })));
const two = await flightDeals(browser, { ...args, travelers: 2 });
check('flights: two travelers, each line shows the total for both', /for 2 travelers: \$714 total/.test(two));
check('flights: two travelers, prices are said to be per person', /Prices are per person; totals for 2/.test(two));
check('flights: a search that worked marks Google Flights as working', siteStatus('google-flights') === 'working');
check('flights: nothing read, it says so and offers Kayak', /No flights could be read[\s\S]*kayak\.com\/flights\/BNA-DEN/.test(await flightDeals({ extract: async () => ({ items: [] }) }, args)));
check('flights: one empty search alone doesn\'t mark it broken', siteStatus('google-flights') !== 'broken');
await flightDeals({ extract: async () => ({ items: [] }) }, args);
check('flights: two in a row do', siteStatus('google-flights') === 'broken');

// Price history: the cheapest price per day, compared with earlier checks.
const key = 'flight BNA-DEN 2027-01-23..2027-01-26';
const saved = JSON.parse(fs.readFileSync(path.join(dir, 'price-history.json'), 'utf8'));
check('history: the search recorded its cheapest price for today', saved[key]?.length === 1 && saved[key][0].p === 357);
recordPrice(key, 400, 'Google Flights');
check('history: a higher price the same day doesn\'t replace the low', JSON.parse(fs.readFileSync(path.join(dir, 'price-history.json'), 'utf8'))[key][0].p === 357);
recordPrice(key, 340, 'Google Flights');
check('history: a lower price the same day does', JSON.parse(fs.readFileSync(path.join(dir, 'price-history.json'), 'utf8'))[key][0].p === 340);
const all = JSON.parse(fs.readFileSync(path.join(dir, 'price-history.json'), 'utf8'));
all[key].unshift({ d: '2026-10-20', p: 380, src: 'Google Flights' }, { d: '2026-10-25', p: 350, src: 'Google Flights' });
all['flight BNA-DEN 2027-02-06..2027-02-09'] = [{ d: '2026-10-30', p: 290, src: 'Google Flights' }];
fs.writeFileSync(path.join(dir, 'price-history.json'), JSON.stringify(all));
const ctx = priceContext(key, 340);
check('history: earlier checks give their range and how today compares', /Earlier checks of this same search \(2, 2026-10-20 to 2026-10-25\): \$350 to \$380\. Today's \$340 is the lowest so far \(\$10 below the earlier low\)/.test(ctx), ctx);
check('history: equal to the earlier low says so', /equal to the lowest so far/.test(priceContext(key, 350)));
check('history: above it says by how much', /\$30 above the lowest seen/.test(priceContext(key, 380)));
check('history: a cheaper date on the same route is named', /Same route on other dates, last checked: \$290 for 2027-02-06\.\.2027-02-09/.test(ctx), ctx);
check('history: no cheaper date, nothing about other dates', !/other dates/.test(priceContext(key, 280)));
check('history: a new search has no history line', priceContext('flight AAA-BBB 2027-03-01', 100) === '');
recordPrice(key, 0, 'x'); recordPrice('', 100, 'x'); recordPrice(key, NaN, 'x');
check('history: no price, no key or a bad number is not recorded', JSON.parse(fs.readFileSync(path.join(dir, 'price-history.json'), 'utf8'))[key].length === 3);
const appFile = new URL('../data/price-history.json', import.meta.url);
check('history: the app\'s own price history wasn\'t written', !fs.existsSync(appFile) || fs.statSync(appFile).mtimeMs < started);
// Boundaries planted bugs slipped past (mutate.mjs, 2026-10-31).
const read = () => JSON.parse(fs.readFileSync(path.join(dir, 'price-history.json'), 'utf8'));
recordPrice(key, 340, 'Kayak');
check('history: the same low price later in the day keeps where it was first seen', read()[key].at(-1).src === 'Google Flights');
check('history: a cheaper date at the same price as today isn\'t named', !/other dates/.test(priceContext('flight BNA-DEN 2027-02-06..2027-02-09', 290)) && !/other dates/.test(priceContext(key, 290)));
const old = read(); old['flight BNA-ATL 2026-09-01'] = [{ d: '2026-08-20', p: 200, src: 'x' }]; fs.writeFileSync(path.join(dir, 'price-history.json'), JSON.stringify(old));
recordPrice(key, 339, 'Google Flights');
check('history: a search for a trip over a month past is dropped', !read()['flight BNA-ATL 2026-09-01'] && !!read()[key]);
{
  const recentDate = new Date(Date.now() - 10 * 86400000).toISOString().slice(0, 10);
  const recentKey = `flight SEA-DEN ${recentDate}`;
  const state = read();
  state[recentKey] = [{ d: '2026-11-25', p: 250, src: 'x' }];
  fs.writeFileSync(path.join(dir, 'price-history.json'), JSON.stringify(state));
  recordPrice(key, 338, 'Google Flights');
  check('history: a trip only 10 days past is retained while >30 days past is pruned', !!read()[recentKey]);
}

// Sources that keep failing rest (sitehealth.js fromSource): an error is recorded as a failure, an empty
// answer as working, and a resting source isn't called.
{
  const { fromSource, siteStatus: status } = await import('../server/sitehealth.js');
  check('sources: an empty answer still worked', (await fromSource('test-feed', async () => [])).value.length === 0 && status('test-feed') === 'working');
  const err = await fromSource('test-feed', async () => { throw new Error('HTTP 503'); });
  await fromSource('test-feed', async () => { throw new Error('HTTP 503'); });
  check('sources: an error is recorded and given back', err.error === 'HTTP 503' && status('test-feed') === 'broken');
  let called = false;
  const rest = await fromSource('test-feed', async () => { called = true; return [1]; }, { empty: ['none'] });
  check('sources: a source resting after two failures isn\'t called', !called && rest.skipped === true && rest.value[0] === 'none');
}
// A data folder that doesn't exist yet (a new install, a moved data folder) is made, with its parents.
{
  const { checked } = await import('../server/sitehealth.js');
  const fresh = path.join(dir, 'new-install', 'data');
  process.env.AGENT_STUDIO_DATA = fresh;
  recordPrice('flight BNA-DEN 2027-03-06..2027-03-09', 312, 'Google Flights');
  checked('google-flights', true);
  check('new data folder: price history and site health are written into it', JSON.parse(fs.readFileSync(path.join(fresh, 'price-history.json'), 'utf8'))['flight BNA-DEN 2027-03-06..2027-03-09']?.[0]?.p === 312 && JSON.parse(fs.readFileSync(path.join(fresh, 'site-health.json'), 'utf8'))['google-flights']?.ok === true);
  const stale = path.join(dir, 'stale-health');
  fs.mkdirSync(stale, { recursive: true });
  fs.writeFileSync(path.join(stale, 'site-health.json'), JSON.stringify({
    'old-site': { at: new Date(Date.now() - 35 * 86400000).toISOString(), ok: true, fails: 0 },
    'recent-site': { at: new Date(Date.now() - 10 * 86400000).toISOString(), ok: true, fails: 0 },
  }));
  process.env.AGENT_STUDIO_DATA = stale;
  check('siteStatus expires entries older than 30 days to unknown while keeping recent ones',
    siteStatus('old-site') === 'unknown' && siteStatus('recent-site') === 'working');
  process.env.AGENT_STUDIO_DATA = dir;
}

// A hotel search with no adults given searches for 2 (Booking.com's own default), with 1 at least.
{
  const { hotelDeals } = await import('../server/deals.js');
  const empty = { extract: async () => ({ items: [] }) };
  const url = async (adults) => ((await hotelDeals(empty, { where: 'Rio Rancho', checkin: '2027-01-23', checkout: '2027-01-26', adults })).match(/group_adults=(\d+)/) || [])[1];
  check('hotels: adults left blank or 0 means 2; 3 stays 3', (await url('')) === '2' && (await url(0)) === '2' && (await url(3)) === '3');
}

// Asked to go on to the booking page, the flight table says to open the link and keep going, not to answer
// with it (act-p4's a-flight-booking-page offered to open the page and never did, 2026-11-08).
{
  const { wantsBookingStep, BOOKING_STEP, RETURN_TIMES } = await import('../server/deals.js');
  const { ACT_TASKS } = await import('./eval/browse-tasks.mjs');
  check('booking step: "go to the booking page for it" and "the last step of booking" go on', wantsBookingStep(ACT_TASKS.find((t) => t.id === 'a-flight-booking-page').task) && wantsBookingStep('pick the cheapest hotel and go to the last step of booking it'));
  check('booking step: a plain price search doesn\'t', !wantsBookingStep('Find the cheapest round-trip flight from Springfield to Denver, leaving March 12, 2027 and coming back March 16, 2027, for 2 people.') && !wantsBookingStep('Is there a booking fee on Google Flights?'));
  check('booking step: the note says to open it and pick the flights', /Open the link above with browser_open/.test(BOOKING_STEP) && /Don't offer to open it/.test(BOOKING_STEP) && RETURN_TIMES !== BOOKING_STEP);
}

fs.rmSync(dir, { recursive: true, force: true });
console.log(failed ? `\n${failed} check(s) failed` : '\nall checks passed');
process.exit(failed ? 1 : 0);
