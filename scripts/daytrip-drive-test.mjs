// day_trip: the place asked for comes first when it is a sight, the better of two same-named map entries is kept, a
// wreck is no stop, and real driving minutes (not straight lines) decide what's near (2026-11-19 tool tour: "Fort
// Negley" got Fort Granger and a lighthouse across the bay channel, and never Fort Negley).
import { dayTrip, driveMatrix } from '../server/daytrip.js';
let failed = 0;
const check = (name, ok, info = '') => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : ' ' + info}`); if (!ok) failed++; };
const el = (name, lat, lon, tags) => ({ lat, lon, tags: { name, ...tags } });
const C = { lat: 36.1433, lon: -86.7756 };
const map = [
  el('Fort Negley', 36.1430, -86.7750, { historic: 'fort', website: 'https://nps.example/negley' }), // weak copy first
  el('Fort Negley', 36.1431, -86.7753, { tourism: 'museum', website: 'https://nps.example/negley', wikidata: 'Q1', wikipedia: 'en:Fort Negley' }),
  el('Fort Granger', 36.1640, -86.7820, { historic: 'fort', website: 'https://nps.example/granger', wikidata: 'Q2', wikipedia: 'en:Fort Granger', 'name:es': 'x', 'name:fr': 'x' }),
  el('Springfield Lighthouse', 36.1620, -86.7930, { tourism: 'attraction', website: 'https://light.example', wikidata: 'Q3' }),
  el('Old Steamboat', 36.1360, -86.7950, { historic: 'wreck', website: 'https://wreck.example', wikidata: 'Q4' }),
  el('Battery Hill', 36.1420, -86.7800, { tourism: 'attraction', website: 'https://nps.example/worth' }),
];
const deps = {
  route: async () => ({ a: { name: 'Springfield' }, b: { latitude: C.lat, longitude: C.lon, label: 'Fort Negley' }, r: { distance: 29000, duration: 44 * 60 } }),
  overpass: async (q) => (/restaurant/.test(q) ? [] : map),
  today: new Date(2026, 10, 19),
  // Across the channel by road: Granger and the lighthouse are ~50 minutes from anything on the island.
  driveMatrix: async (points) => (a, b) => {
    const island = (p) => p === points[0] || p.lon > -86.785 && p.lat < 36.151;
    return island(a) === island(b) ? 10 : 55;
  },
};
const out = await dayTrip({ from: 'Springfield, TN', to: 'Fort Negley, TN', date: '2026-11-22', stops: 3, lunch: false }, deps);
const stops = out.split('\n').filter((l) => /^\d+\. \d/.test(l) && !/leave|drive home/.test(l));
check('the place asked for is the first stop', /Fort Negley/.test(stops[0] || ''), stops.join(' | '));
check('...using its better map entry (the museum, with its 2-hour visit)', /Fort Negley \(museum\)/.test(stops[0] || ''), stops[0]);
check('a stop across the channel (50+ minutes by road) is left out', !/Granger|Lighthouse/.test(out), stops.join(' | '));
check('a wreck is never a stop', !/Massachusetts/.test(out));
check('a nearby stop by road is kept', /Battery Hill/.test(out), stops.join(' | '));
check('the note says why fewer stops fit', /within 45 minutes' drive/.test(out), out.slice(-400));
// driveMatrix reads the router's table: seconds -> minutes (5-minute steps, +5 to park); no route = unreachable.
const fake = async () => ({ ok: true, json: async () => ({ code: 'Ok', durations: [[0, 600, null], [600, 0, 3000], [null, 3000, 0]] }) });
const a = { lat: 1, lon: 1 }, b = { lat: 1, lon: 2 }, c = { lat: 1, lon: 3 };
const h = await driveMatrix([a, b, c], fake);
check('router seconds become planned minutes', h(a, b) === 15 && h(b, c) === 55, `${h(a, b)} ${h(b, c)}`);
check('no road between two points means unreachable', h(a, c) === 999);
check('a router error gives no matrix (straight lines are used)', (await driveMatrix([a, b], async () => ({ ok: false }))) === null);
console.log(failed ? `\n${failed} check(s) failed` : '\nall checks passed');
process.exitCode = failed ? 1 : 0;
