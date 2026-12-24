// The day_trip tool (server/daytrip.js), offline: opening hours read, stops open at their planned times,
// lunch near noon, every time and link written out. Run: node scripts/daytrip-test.mjs
import { parseHours, openFor, planDay, tripDate, dayTrip, clock } from '../server/daytrip.js';

let failed = 0;
const check = (name, ok, detail = '') => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${!ok && detail ? ` (${detail})` : ''}`); if (!ok) failed++; };
// Offline: the map's name index (Nominatim) answers from `nominatimAnswers`; any other request (a real
// router or map server the stubs were meant to replace) fails.
const nominatimAsked = [];
let nominatimAnswers = {};
globalThis.fetch = async (url) => {
  const u = String(url);
  if (/nominatim\.openstreetmap\.org\/search/.test(u)) {
    const q = decodeURIComponent(u.match(/[?&]q=([^&]*)/)[1]);
    nominatimAsked.push(q);
    return { ok: true, status: 200, json: async () => nominatimAnswers[q] || [] };
  }
  throw new TypeError(`fetch failed (offline test): ${u.slice(0, 80)}`);
};

// Opening hours as OpenStreetMap writes them.
const daily = parseHours('Mo-Su 09:00-17:00');
check('hours: every day 9-5', daily.every((d) => d.length === 1 && d[0][0] === 540 && d[0][1] === 1020));
const museum = parseHours('Tu-Sa 10:00-17:00; Su 12:00-17:00; Mo off');
check('hours: closed Monday, Sunday from noon, Saturday 10-5', museum[1].length === 0 && museum[0][0][0] === 720 && museum[6][0][0] === 600);
const split = parseHours('Mo-Fr 11:00-14:00,17:00-22:00; Sa,Su 10:00-23:00');
check('hours: lunch and dinner on weekdays, all day on weekends', split[3].length === 2 && split[3][1][0] === 1020 && split[0][0][1] === 1380);
check('hours: a list of days and a range ("Mo,We-Fr")', JSON.stringify(parseHours('Mo,We-Fr 09:00-18:00').map((d) => d.length)) === '[0,1,0,1,1,1,0]');
check('hours: past midnight', parseHours('Fr-Sa 18:00-02:00')[5][0][1] === 1560);
check('hours: 24/7 and a bare time range mean every day', parseHours('24/7')[2][0][1] === 1440 && parseHours('09:00-17:00')[4][0][0] === 540);
check('hours: public-holiday rules are skipped', parseHours('Mo-Su 10:00-18:00; PH off')[6][0][0] === 600);
// Real New Orleans records (OpenStreetMap, 2026-11-06): the Jazz Museum, a cemetery's dated closures, a tour note.
check('hours: "Mo,PH off" still closes Mondays', JSON.stringify(parseHours('Tu-Su 09:00-16:00; Mo,PH off').map((d) => d.length)) === '[1,0,1,1,1,1,1]');
check('hours: dated closures (Dec 25, easter, 4th Thursday) are skipped', parseHours('Mo-Sa 09:00-15:30; Su,PH 09:00-12:30; Dec 25 off; easter-47 days off; Nov Th[4] off')?.[6][0][1] === 930);
check('hours: a quoted note leaves the times (We-Mo wraps past Sunday; closed Tuesday)', JSON.stringify(parseHours('We-Mo 10:00-16:00 "by appointment, tours every day except Wednesday"')?.map((d) => d.length)) === '[1,1,0,1,1,1,1]');
check('hours: a special day ("Dec 30 10:00-15:00") is skipped, a season isn\'t read', parseHours('Mo-Su 10:00-17:00; Dec 30 10:00-15:00; Jan 01 off')?.[6][0][1] === 1020 && parseHours('Apr-Oct Mo-Su 09:00-18:00') === null);
check('hours: forms it can\'t read give null (shown as written, not checked)', parseHours('sunrise-sunset') === null && parseHours('Jan-Mar Mo-Fr 09:00-17:00') === null && parseHours('') === null);
check('open for a visit: inside, past closing, unknown', openFor(daily, 6, 600, 720) === true && openFor(daily, 6, 960, 1080) === false && openFor(null, 6, 600, 700) === null);
check('clock', clock(705) === '11:45 AM' && clock(780) === '1:00 PM' && clock(0) === '12:00 AM');

// The plan: arrive 11:45 AM on a Saturday; a museum closed Saturdays is never picked; lunch comes first
// (it's past 11:30); the 3 sights follow, each open for its whole visit.
const at = (lat, lon) => ({ lat, lon });
const s = (name, hours, score, minutes = 60, pos = at(29.95, -90.07)) => ({ name, kind: 'attraction', link: `https://${name.replace(/\W/g, '').toLowerCase()}.example/`, hours, week: parseHours(hours), score, minutes, ...pos });
const sights = [s('Closed Saturday Museum', 'Mo-Fr 09:00-17:00', 9, 120), s('Big Museum', 'Mo-Su 09:00-17:00', 8, 120), s('Old Fort', 'Sa-Su 10:00-16:00', 6), s('Garden', '', 5), s('Night Club Tour', 'Mo-Su 20:00-23:00', 7)];
const lunches = [s('Diner', 'Mo-Su 07:00-15:00', 3), s('Dinner Only', 'Mo-Su 17:00-22:00', 5)];
const plan = planDay({ arrive: 705, sights, lunches, stops: 3, day: 6, startAt: at(29.95, -90.07) });
const names = plan.rows.map((r) => r.stop.name);
check('plan: lunch first when arriving after 11:30, at a place open for lunch', plan.rows[0].lunch && names[0] === 'Diner', names.join(', '));
check('plan: 3 sights, none closed at its time', plan.rows.filter((r) => !r.lunch).length === 3 && !names.includes('Closed Saturday Museum') && !names.includes('Night Club Tour'), names.join(', '));
check('plan: in time order, no overlaps', plan.rows.every((r, i) => i === 0 || r.start >= plan.rows[i - 1].end));
check('plan: every visit fits the place\'s hours that day', plan.rows.every((r) => r.open !== false));
const early = planDay({ arrive: 540, sights, lunches, stops: 3, day: 6, startAt: at(29.95, -90.07) });
check('plan: arriving at 9, a sight comes before lunch', !early.rows[0].lunch && early.rows.some((r) => r.lunch && r.start >= 690), early.rows.map((r) => `${clock(r.start)} ${r.stop.name}`).join('; '));

// A day in town from 8 AM (Denver, 2026-11-06): the museum opening at 10 isn't planned for 8:10.
{
  const ten = s('Opens At Ten', 'Mo-Su 10:00-17:00', 9, 120);
  const p = planDay({ arrive: 480, sights: [ten, s('Opens At Nine', 'Mo-Su 09:00-16:00', 4)], lunches: [], stops: 2, day: 6, startAt: at(29.95, -90.07) });
  check('plan: waits for opening time rather than planning a closed place', p.rows.length === 2 && p.rows.every((r) => r.open === true) && p.rows[0].start >= 540, p.rows.map((r) => `${clock(r.start)} ${r.stop.name}`).join('; '));
}
check('trip date: three letters name the day ("Sat", "sun")', tripDate('Sat', new Date(2026, 10, 6)).date.getDate() === 7 && tripDate('sun', new Date(2026, 10, 6)).date.getDate() === 8);
check('trip date: a weekday is the next one',tripDate('Saturday', new Date(2026, 10, 6)).date.getDate() === 7 && tripDate('saturday', new Date(2026, 10, 7)).date.getDate() === 7 && tripDate('2027-01-23').day === 6);

// The whole tool with the map and router stubbed: the drive, the stops with their links and hours, the
// drive home, and the note to call the times planned.
const el = (name, tags, lat = 29.95, lon = -90.07) => ({ lat, lon, tags: { name, ...tags } });
const stub = {
  route: async () => ({ a: { name: 'Springfield' }, b: { latitude: 29.95, longitude: -90.07, label: 'New Orleans, Louisiana' }, r: { distance: 324000, duration: 3 * 3600 + 43 * 60 } }),
  overpass: async (q) => (/restaurant/.test(q)
    ? [el('Napoleon House', { amenity: 'restaurant', cuisine: 'creole', website: 'https://www.napoleonhouse.com/', opening_hours: 'Mo-Su 11:00-22:00' })]
    : [el('The National WWII Museum', { tourism: 'museum', website: 'https://www.nationalww2museum.org/', opening_hours: 'Mo-Su 09:00-17:00', wikidata: 'Q1', 'addr:housenumber': '945', 'addr:street': 'Magazine Street' }),
      el('French Market', { tourism: 'attraction', website: 'https://www.frenchmarket.org/', opening_hours: 'Mo-Su 10:00-18:00', wikidata: 'Q2' }),
      el('Jackson Square', { leisure: 'park', wikipedia: 'en:Jackson Square (New Orleans)', wikidata: 'Q3', opening_hours: 'Mo-Su 08:00-18:00' }),
      el('No Link Place', { tourism: 'attraction' }),
      el('Weekday Gallery', { tourism: 'gallery', website: 'https://gallery.example/', opening_hours: 'Mo-Fr 10:00-17:00', wikidata: 'Q4' })]),
};
const out = await dayTrip({ from: 'Springfield, FL', to: 'New Orleans, LA', date: 'Saturday' }, { ...stub, today: new Date(2026, 10, 6) });
check('tool: the drive and the leaving time', /Driving: 201 miles, about 3 h 43 min each way/.test(out) && /1\. 8:00 AM: leave Springfield, FL; arrive about 11:45 AM\./.test(out), out);
check('tool: lunch and 3 sights, each with its Saturday hours and own link', /Lunch at Napoleon House \(restaurant, creole\)\. Saturday hours: 11:00 AM - 10:00 PM \(listed as "Mo-Su 11:00-22:00"\)\. https:\/\/www\.napoleonhouse\.com\//.test(out)
  && /The National WWII Museum \(museum\), 945 Magazine Street\. Saturday hours: 9:00 AM - 5:00 PM/.test(out) && out.includes('https://en.wikipedia.org/wiki/Jackson_Square_(New_Orleans)'), out);
check('tool: no place without a link, none closed that day', !/No Link Place|Weekday Gallery/.test(out), out);
check('tool: the drive home and the note to call the times planned', /drive home; back in Springfield about/.test(out) && /say "planned"/.test(out), out);
check('tool: no "to" is an error that says what to give', await dayTrip({}).then(() => false, (e) => /Give to/.test(e.message)));
// Leaving at another time: "9:30 AM" and "1 PM".
{
  const late = await dayTrip({ from: 'Springfield, FL', to: 'New Orleans, LA', date: 'Saturday', start: '9:30 AM' }, { ...stub, today: new Date(2026, 10, 6) });
  const pm = await dayTrip({ from: 'Springfield, FL', to: 'New Orleans, LA', date: 'Saturday', start: '1 PM', stops: 1 }, { ...stub, today: new Date(2026, 10, 6) });
  check('tool: the leaving time given is used', /1\. 9:30 AM: leave Springfield, FL; arrive about 1:15 PM/.test(late) && /1\. 1:00 PM: leave/.test(pm), `${late.split('\n')[2]} / ${pm.split('\n')[2]}`);
}
// What the user likes moves a matching place up (jazz over a better-known museum).
{
  const out2 = await dayTrip({ to: 'New Orleans, LA', date: 'Saturday', stops: 1, lunch: false, start: '10:00 AM', interests: 'jazz' }, {
    findPlace: async () => ({ latitude: 29.95, longitude: -90.07, name: 'New Orleans' }), today: new Date(2026, 10, 6),
    overpass: async () => [el('Famous Museum', { tourism: 'museum', website: 'https://famous.example/', opening_hours: 'Mo-Su 09:00-17:00', wikidata: 'Q9', wikipedia: 'en:Famous' }),
      el('Jazz Hall', { tourism: 'attraction', website: 'https://jazz.example/', opening_hours: 'Mo-Su 09:00-17:00' })],
  });
  check('tool: interests pick the place that matches them', /Jazz Hall/.test(out2) && !/Famous Museum/.test(out2), out2);
}
// All Overpass servers busy: the map's name index fills in, for the sights and the lunch spot.
{
  const asked = [];
  const out3 = await dayTrip({ from: 'Springfield, FL', to: 'New Orleans, LA', date: 'Saturday', stops: 1 }, {
    ...stub, today: new Date(2026, 10, 6), overpass: async () => null,
    nominatim: async (words) => { asked.push(words.join('/')); return /restaurant/.test(words.join()) ? [el('Name Index Diner', { amenity: 'restaurant', website: 'https://diner.example/', opening_hours: 'Mo-Su 07:00-15:00' })] : [el('Name Index Museum', { tourism: 'museum', website: 'https://nim.example/', opening_hours: 'Mo-Su 09:00-17:00' })]; },
  });
  check('tool: with Overpass down, the name index gives the sights and lunch', /Name Index Museum/.test(out3) && /Lunch at Name Index Diner/.test(out3) && asked.length === 2, `${asked} ${out3}`);
  const none = await dayTrip({ to: 'Nowhere', date: 'Saturday' }, { findPlace: async () => ({ latitude: 0, longitude: 0, name: 'Nowhere' }), overpass: async () => null, nominatim: async () => null }).then((s) => s, (e) => `ERR ${e.message}`);
  check('tool: both down is an error that says what to do instead', /^ERR The OpenStreetMap map servers are busy\. Use web_search/.test(none), none);
}
// The name index itself (Nominatim's jsonv2 answers, as for New Orleans): a place's website and hours
// come in its extratags, its kind in category/type, its street in address.
{
  nominatimAnswers = {
    museum: [{ lat: '29.9430', lon: '-90.0705', name: 'The National WWII Museum', category: 'tourism', type: 'museum', address: { house_number: '945', road: 'Magazine Street', city: 'New Orleans' }, extratags: { website: 'https://www.nationalww2museum.org/', opening_hours: 'Mo-Su 09:00-17:00', wikidata: 'Q1542330' } }],
    restaurant: [{ lat: '29.9566', lon: '-90.0652', name: 'Napoleon House', category: 'amenity', type: 'restaurant', address: { road: 'Chartres Street' }, extratags: { website: 'https://www.napoleonhouse.com/', opening_hours: 'Mo-Su 11:00-22:00', cuisine: 'creole' } }],
  };
  const out4 = await dayTrip({ to: 'New Orleans, LA', date: 'Saturday', stops: 1, start: '10:00 AM' }, {
    findPlace: async () => ({ latitude: 29.95, longitude: -90.07, name: 'New Orleans' }), today: new Date(2026, 10, 6), overpass: async () => null,
  });
  check('name index: a museum with its own website, address and Saturday hours', /The National WWII Museum \(museum\), 945 Magazine Street\. Saturday hours: 9:00 AM - 5:00 PM/.test(out4) && out4.includes('https://www.nationalww2museum.org/'), out4);
  check('name index: lunch from it too, with its website', /Lunch at Napoleon House \(restaurant, creole\)/.test(out4) && out4.includes('https://www.napoleonhouse.com/'), out4);
  check('name index: asked for museums, attractions, parks, zoos, then a restaurant', nominatimAsked.join('/') === 'museum/tourist attraction/park/zoo/restaurant', nominatimAsked.join('/'));
}
// A thin plan must not hide the unscheduled portion of the requested work.
{
  const partial=await dayTrip({to:'Fixture City',date:'Saturday',stops:3,lunch:true,start:'10:00 AM'}, {findPlace:async()=>({latitude:29.95,longitude:-90.07,name:'Fixture City'}),today:new Date(2026,10,6),overpass:async()=>[el('Generated Gallery',{tourism:'gallery',website:'https://gallery.example/'})]});
  check('day-trip status carries unscheduled stops and missing lunch',/COUNTS: STOPS NOT SCHEDULED=2; LUNCH NOT PLANNED=1; HOURS NOT VERIFIED=1/.test(partial),partial);
}
// The router given is the one used (never the real one: it would go online).
{
  const out5 = await dayTrip({ from: 'Mobile, AL', to: 'New Orleans, LA', date: 'Saturday', stops: 1, lunch: false }, { ...stub, route: async () => ({ a: { name: 'Mobile' }, b: { latitude: 29.95, longitude: -90.07, label: 'New Orleans, Louisiana' }, r: { distance: 233000, duration: 2 * 3600 + 5 * 60 } }), today: new Date(2026, 10, 6) })
    .then((s) => s, (e) => `ERR ${e.message}`);
  check('tool: the given router\'s drive (145 miles, 2 h 5 min)', /Driving: 145 miles, about 2 h 5 min each way/.test(out5), out5);
}

{ // Holidays (2026-12-24): a New Year's Day plan went to a museum whose listing says "PH closed".
  const D = await import('../server/daytrip.js'), ny = new Date(2027, 0, 1), say = (t, d) => JSON.stringify(D.hoursOn(t, d, D.holidayOn(d)));
  // Worked out on a calendar: 2027-05-31, 2027-09-06, 2026-11-26, 2027-01-18.
  check('holidays by the calendar', D.holidayOn(new Date(2027, 4, 31)) === 'Memorial Day' && !D.holidayOn(new Date(2027, 4, 24)) && D.holidayOn(new Date(2027, 8, 6)) === 'Labor Day' && D.holidayOn(new Date(2026, 10, 26)) === 'Thanksgiving' && !D.holidayOn(new Date(2026, 10, 19)) && D.holidayOn(new Date(2027, 0, 18)) === 'Martin Luther King Jr. Day' && !D.holidayOn(new Date(2027, 6, 4), false) && D.holidayOn(ny, false) === "New Year's Day");
  check('a holiday rule counts on a holiday only', say('Tu-Su 09:00-16:00; Mo closed; PH closed', ny) === '[]' && say('Tu-Su 09:00-16:00; PH closed', new Date(2027, 0, 8)) === undefined && say('Mo-Fr 09:00-17:00; PH 10:00-14:00', ny) === '[[600,840]]' && say('Mo,PH off', ny) === '[]' && say('Tu-Su 09:00-16:00', ny) === undefined);
  check('a dated rule counts on its dates only', say('Mo-Su 09:00-17:00; Dec 24,25,Jan 1 off', ny) === '[]' && say('Mo-Su 09:00-17:00; Dec 24-Jan 2 off', ny) === '[]' && say('Mo-Su 09:00-17:00; Dec 24-Jan 2 off', new Date(2027, 0, 3)) === undefined && say('Nov Th[4] off', new Date(2026, 10, 26)) === '[]' && say('Nov Th[4] off', new Date(2026, 10, 19)) === undefined && say('Dec 31 10:00-15:00', new Date(2026, 11, 31)) === '[[600,900]]');
  const el = (name, hours) => ({ type: 'node', lat: 29.95, lon: -90.07, tags: { name, tourism: 'museum', website: `https://${name[0]}.example`, opening_hours: hours } });
  const plan = (date, us = 'US') => dayTrip({ to: 'Fixture City', date, stops: 2, lunch: false, start: '10:00 AM' }, { today: new Date(2026, 11, 24), findPlace: async () => ({ latitude: 29.95, longitude: -90.07, name: 'Fixture City', country_code: us }), overpass: async () => [el('Closed Museum', 'Mo-Su 09:00-17:00; PH closed'), el('Silent Museum', 'Mo-Su 09:00-17:00')] });
  const jan1 = await plan('2027-01-01'), jan8 = await plan('2027-01-08');
  check('a place closed on the holiday is not planned, one that says nothing is named to check', !/: Closed Museum/.test(jan1) && /: Silent Museum/.test(jan1) && /This is New Year's Day.*Silent Museum don't say/.test(jan1), jan1);
  check('an ordinary Friday is planned as before', /: Closed Museum/.test(jan8) && !/many places close/.test(jan8), jan8);
}

console.log(failed ? `\n${failed} check(s) failed` : '\nall checks passed');
process.exit(failed ? 1 : 0);
