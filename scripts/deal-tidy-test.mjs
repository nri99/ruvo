// deal_search tidy-ups from the 2026-11-19 tool tour: a job-board result ("Now Hiring", indeed.com hotel jobs) is not a
// hotel, and at the same gas price the fresher report is named cheapest (Circle K 14 minutes ago, not Shell 1 day ago).
import { otherHotels } from '../server/deals.js';
import { parseStations, ageMinutes } from '../server/gas.js';
let failed = 0;
const check = (name, ok, info = '') => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : ' ' + info}`); if (!ok) failed++; };
const hotels = otherHotels([
  { title: 'Now Hiring: Hotel Jobs in Rio Rancho, NM', url: 'https://www.indeed.com/q-hotel-jobs-l-rio-rancho,-nm-jobs.html' },
  { title: 'Front Desk Agent - Hotel Careers', url: 'https://jobs.example-hotels.com/careers/123' },
  { title: 'El Verde Inn | Boutique Hotel by Rio Rancho, NM', url: 'https://elverdeinn.com/king-suite/' },
], [], 'Rio Rancho, NM');
check('a job board result is not a hotel', !hotels.some((h) => /hiring|careers|indeed/i.test(`${h.name} ${h.url}`)), JSON.stringify(hotels));
check('a real inn is still listed', hotels.some((h) => /elverdeinn/.test(h.url)), JSON.stringify(hotels));
check('report ages read as minutes', ageMinutes('14 minutes ago') === 14 && ageMinutes('2 hours ago') === 120 && ageMinutes('1 day ago') === 1440 && ageMinutes('an hour ago') === 60 && ageMinutes('') === Infinity);
const page = ['GasBuddy', 'Search', 'Results', 'near 37172',
  'Shell', '12', '1900 E 9 Mile Rd', 'Springfield, TN', '$2.95', 'driver1', '1 day ago',
  'Circle K', '40', '1905 E Walnut Rd', 'Springfield, TN', '$2.95', 'driver2', '14 minutes ago',
  'Walmart', '7', '1505 E Ten Mile Rd', 'Springfield, TN', '$3.02', 'driver3', '1 hour ago'].join('\n');
const st = parseStations(page);
check('at the same price the fresher report comes first', st[0]?.name === 'Circle K' && st[1]?.name === 'Shell', st.map((s) => `${s.name} ${s.age}`).join(' | '));
check('price still decides first', st[2]?.name === 'Walmart');
console.log(failed ? `\n${failed} check(s) failed` : '\nall checks passed');
process.exitCode = failed ? 1 : 0;
