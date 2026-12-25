// A misspelled place resolves to the closest real name within 2 letters, in the given state (2026-11-19 tool tour:
// "Sprngfield TN" found nothing for weather, places and directions). A stand-in geocoder; no network.
import { findPlace, editDistance } from '../server/weather.js';
let failed = 0;
const check = (name, ok, info = '') => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : ' ' + info}`); if (!ok) failed++; };
check('edit distance', editDistance('sprngfield', 'springfield') === 1 && editDistance('albuquerqe', 'albuquerque') === 1 && editDistance('abc', 'xyz') === 3);
const P = (name, admin1, population) => ({ name, admin1, country: 'United States', country_code: 'US', latitude: 30, longitude: -87, timezone: 'America/Chicago', population });
const DB = [P('Springfield', 'Tennessee', 54000), P('Springfield', 'Oklahoma', 100), P('Sprin', 'Tennessee', 10), P('Penrose', 'Colorado', 3000), P('Pendleton', 'Oregon', 17000)];
globalThis.fetch = async (url) => {
  const name = decodeURIComponent(new URL(url).searchParams.get('name') || '').toLowerCase();
  const results = DB.filter((p) => p.name.toLowerCase() === name || (name.length <= 4 && p.name.toLowerCase().startsWith(name)));
  return { ok: true, json: async () => ({ results }) };
};
const fl = await findPlace('Sprngfield TN');
check('"Sprngfield TN" -> Springfield, Tennessee', fl.name === 'Springfield' && fl.admin1 === 'Tennessee', JSON.stringify(fl));
const any = await findPlace('Springfeld');
check('without a state, the bigger place of that name wins', any.name === 'Springfield' && any.admin1 === 'Tennessee', JSON.stringify(any));
const err = await findPlace('Xqzzville, TN').then(() => '', (e) => e.message);
check('a name nothing is close to is still an error', /No place called "Xqzzville"/.test(err), err);
const exact = await findPlace('Springfield, OK');
check('an exact name keeps its state', exact.admin1 === 'Oklahoma', JSON.stringify(exact));
console.log(failed ? `\n${failed} check(s) failed` : '\nall checks passed');
process.exitCode = failed ? 1 : 0;
