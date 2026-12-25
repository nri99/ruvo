// The itinerary tool's frame (server/directions.js), offline. Run: node scripts/directions-test.mjs
import { planFrame, formatFrame } from '../server/directions.js';
import { scheduleOutOfOrder } from '../server/factcheck.js';

let failed = 0;
const check = (name, ok, detail = '') => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}`); if (!ok) { failed++; if (detail) console.log(detail); } };

// l2-itinerary: land in Denver 1:15 PM Mar 12, fly home 9:30 AM Mar 15 (2026-10-23 regression).
const text = formatFrame(planFrame({ arrive: '2027-03-12 1:15 PM', depart: '2027-03-15 9:30 AM', sights: [{ name: 'Red Rocks Amphitheatre', hours: 2 }, { name: 'Denver Art Museum', hours: 3 }], drives: { airport: 30, 'Red Rocks Amphitheatre': 28, 'Denver Art Museum': 5 } }));
check('passes the schedule check (time order, one check-in and check-out)', scheduleOutOfOrder(text).length === 0, text);
check('four days, arrival and departure labeled', /Day 1 \(Friday, March 12\) — arrival/.test(text) && /Day 4 \(Monday, March 15\) — departure/.test(text));
check('one check-in on day 1, one check-out on the last day', (text.match(/Check in/g) || []).length === 1 && (text.match(/Check out/g) || []).length === 1 && text.indexOf('Check in') < text.indexOf('Day 2'));
check('car returned 7:15 AM, airport 7:30 AM for a 9:30 AM flight', /7:15 AM — Return the rental car/.test(text) && /7:30 AM — At the airport/.test(text));
check('each sight on its own day', /Day 2[^]*Red Rocks[^]*Day 3[^]*Denver Art Museum/.test(text), text);
const tight = formatFrame(planFrame({ arrive: '2027-03-12 6:00 PM', depart: '2027-03-13 8:00 AM', sights: [{ name: 'Big Museum', hours: 4 }] }));
check('a sight that fits nowhere is named, not squeezed in', /Didn't fit: Big Museum/.test(tight), tight);
let threw = false; try { planFrame({ arrive: 'March 12', depart: '2027-03-15 9:30 AM' }); } catch { threw = true; }
check('a time it can\'t read is an error', threw);

// The frame's arithmetic, worked out by hand: flight home 9:30 AM, at the airport 2 h before (7:30),
// car back 15 min before that (7:15), leave the hotel the drive + 15 min before 7:30.
{
  const { itinerary, drive } = await import('../server/directions.js');
  const base = { arrive: '2027-03-12 1:15 PM', depart: '2027-03-15 9:30 AM' };
  const t30 = formatFrame(planFrame(base));
  check('no airport drive time known: 30 min is assumed (leave the hotel 6:45 AM)', /6:45 AM — Check out of the hotel/.test(t30));
  const t50 = formatFrame(planFrame({ ...base, drives: { airport: 50 } }));
  check('a 50-minute airport drive: leave the hotel 6:25 AM', /6:25 AM — Check out of the hotel/.test(t50));
  check('no rental car: no car pick-up or return', !/rental car/.test(formatFrame(planFrame({ ...base, car: false }))));
  // A full day is 10 AM-7 PM (9 h). A sight of exactly 8.5 h with a 30-min drive fills it exactly.
  const exact = formatFrame(planFrame({ arrive: '2027-03-12 8:00 PM', depart: '2027-03-14 9:30 PM', sights: [{ name: 'Long Park', hours: 8.5 }], drives: { 'Long Park': 30 } }));
  check('a sight that exactly fills a full day still fits', /Long Park \(about 8\.5 h/.test(exact) && !/Didn't fit/.test(exact));
  const over = formatFrame(planFrame({ arrive: '2027-03-12 8:00 PM', depart: '2027-03-14 9:30 PM', sights: [{ name: 'Huge Park', hours: 9 }], drives: { 'Huge Park': 30 } }));
  check('one minute more and it doesn\'t', /Didn't fit: Huge Park/.test(over));
  const parsed = await itinerary({ ...base, sights: [{ name: 'Art Museum', hours: 3 }, { name: 'Zoo' }] }, null);
  check('sights with and without hours: 3 h given, 2.5 h assumed', /Art Museum \(about 3 h/.test(parsed) && /Zoo \(about 2\.5 h/.test(parsed));
  const fromText = await itinerary({ ...base, sights: 'Art Museum; Zoo, Aquarium' }, null);
  check('sights as text separated by ; or , are all placed', ['Art Museum', 'Zoo', 'Aquarium'].every((n) => fromText.includes(`${n} (about`)));
  // Landing at 9 AM leaves room on arrival day, but one sight still goes on the first full day.
  const early = formatFrame(planFrame({ arrive: '2027-03-12 9:00 AM', depart: '2027-03-15 6:00 PM', sights: [{ name: 'Museum', hours: 2 }] }));
  check('sights go on full days before the arrival day', early.indexOf('Museum') > early.indexOf('Day 2') && early.indexOf('Museum') < early.indexOf('Day 3'));
  check('directions need both places', await drive({ from: 'Columbus, OH' }).then(() => false, (e) => /Give from and to/.test(e.message)));
}

// Directions with the network replaced (Open-Meteo's geocoder, the map's name index and OSRM's router,
// answering in their own formats). Distances worked out by hand: 1,030,000 m = 640 mi, 33,840 s = 9 h 24 min.
{
  const { drive } = await import('../server/directions.js');
  const realFetch = globalThis.fetch;
  const asked = [];
  const json = (body) => ({ ok: true, status: 200, json: async () => body });
  const city = (name, admin1, latitude, longitude) => ({ name, admin1, country: 'United States', country_code: 'US', latitude, longitude, population: 100000 });
  const CITIES = { Springfield: [city('Springfield', 'Tennessee', 36.51, -86.88)], Atlanta: [city('Atlanta', 'Georgia', 33.749, -84.388)], Denver: [city('Denver', 'Colorado', 39.739, -104.985)], 'Red Rocks': [city('Red Rock', 'Arizona', 32.57, -111.35)] };
  globalThis.fetch = async (url) => {
    const u = String(url);
    asked.push(u);
    if (/geocoding-api\.open-meteo\.com/.test(u)) return json({ results: CITIES[decodeURIComponent(u.match(/name=([^&]*)/)[1])] || [] });
    if (/nominatim\.openstreetmap\.org/.test(u) && /Red%20Rocks/.test(u)) return json([{ lat: '39.6654', lon: '-105.2057', name: 'Red Rocks Amphitheatre', display_name: 'Red Rocks Amphitheatre, Morrison, Jefferson County, Colorado, United States', address: { amenity: 'Red Rocks Amphitheatre', town: 'Morrison', county: 'Jefferson County', state: 'Colorado', country_code: 'us' } }]);
    if (/nominatim/.test(u)) return json([]);
    if (/router\.project-osrm\.org/.test(u)) {
      if (u.includes('-86.88,36.51;-84.388,33.749')) return json({ code: 'Ok', routes: [{ distance: 1030000, duration: 33840 }] });
      if (u.includes('-105.2057,39.6654;-104.985,39.739')) return json({ code: 'Ok', routes: [{ distance: 25800, duration: 1680 }] });
      return json({ code: 'NoRoute', routes: [] });
    }
    throw new TypeError('fetch failed (offline test)');
  };
  try {
    const cities = await drive({ from: 'Springfield, TN', to: 'Atlanta, GA', round_trip: true });
    check('drive: city to city, miles and km, hours and minutes', /^Driving Springfield, Tennessee to Atlanta, Georgia \(city centers, fastest route, no traffic\): 640 miles \(1030 km\), about 9 h 24 min\./.test(cities), cities);
    check('drive: the round trip doubles both', /Round trip: 1280 miles, about 18 h 48 min of driving\./.test(cities), cities);
    asked.length = 0;
    const spot = await drive({ from: 'Red Rocks', to: 'Denver, CO' });
    check('drive: a landmark the town geocoder misses ("Red Rock", Arizona) is found by the map\'s name index, with its town and state', /^Driving Red Rocks Amphitheatre, Morrison, Colorado to Denver, Colorado \(from the places named, fastest route, no traffic\): 16 miles \(26 km\), about 0 h 28 min\./.test(spot), spot);
    check('drive: a bare name is looked up in the other end\'s state ("Red Rocks, CO")', asked.some((u) => /nominatim.*q=Red%20Rocks%2C%20CO/.test(u)), asked.join('\n'));
    const none = await drive({ from: 'Springfield, TN', to: 'Denver, CO' }).then(() => '', (e) => e.message);
    check('drive: no route is an error naming both places', /^No driving route found from Springfield, Tennessee to Denver, Colorado/.test(none), none);
  } finally {
    globalThis.fetch = realFetch;
  }
}

{ // Two free days, a 2 h, a 3 h and a 6 h sight: they all fit (the 6 h one was left out, 2026-12-24).
  const P = (sights) => planFrame({ arrive: '2027-03-12 1:15 PM', depart: '2027-03-15 6:40 PM', sights, drives: { airport: 40, Park: 100, Rocks: 28, Art: 5 } });
  const all = P([{ name: 'Rocks', hours: 2 }, { name: 'Art', hours: 3 }, { name: 'Park', hours: 6 }]), text = formatFrame(all);
  check('a long sight still fits when short ones are named first', all.unplaced.length === 0 && ['Rocks', 'Art', 'Park'].every((n) => new RegExp(`— ${n} \\(about`).test(text)), text);
  const busy = all.days.flatMap((d) => { const at = d.items.filter((x) => /^(Rocks|Art|Park) /.test(x.text)).map((x) => [x.time.getTime(), x.time.getTime() + Number(x.text.match(/about (\d)/)[1]) * 3600000]).sort((a, b) => a[0] - b[0]); return at.slice(1).filter((x, i) => x[0] < at[i][1]); });
  check('...and no two overlap', busy.length === 0, text);
  check('one too long for any day is still named', P([{ name: 'Rocks', hours: 2 }, { name: 'Trek', hours: 11 }]).unplaced.join() === 'Trek');
  const order = formatFrame(P([{ name: 'Rocks', hours: 2 }, { name: 'Art', hours: 3 }]));
  check('sights that all fit keep the order given', order.indexOf('— Rocks') < order.indexOf('— Art'), order);
}

console.log(failed ? `\n${failed} check(s) failed` : '\nall checks passed');
process.exit(failed ? 1 : 0);
