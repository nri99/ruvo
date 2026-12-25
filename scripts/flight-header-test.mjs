// deal_search flights: the header names who the search is for. A 2-traveler search said "1 adult" in its header while
// every line gave the total for 2 (GPT-6.2-Sol travel run, 2026-11-20); the header must agree with the lines.
import { flightHeader } from '../server/deals.js';
let failed = 0;
const check = (name, ok, info = '') => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : ' ' + info}`); if (!ok) failed++; };
const now = new Date(2026, 10, 20, 7, 51);
const two = flightHeader({ from: 'BNA', to: 'MCO', depart: '2026-12-04', ret: '2026-12-06', n: 2, now });
check('2 travelers: the header never says 1 adult', !/\b1 adult\b/.test(two), two);
check('...it names the group and that fares are per person', /\b2 travelers\b/.test(two) && /per person/.test(two), two);
check('...and keeps the trip and the time read', /BNA to MCO, 2026-12-04 returning 2026-12-06/.test(two) && /7:51 AM/.test(two), two);
const one = flightHeader({ from: 'BNA', to: 'ATL', depart: '2026-12-04', n: 1, now });
check('1 traveler, one way: "1 adult"', /one way, 1 adult, cheapest first/.test(one), one);
const four = flightHeader({ from: 'BNA', to: 'BNA', depart: '2026-12-04', ret: '2026-12-06', n: 4, now });
check('4 travelers: "4 travelers", "all 4"', /\b4 travelers\b/.test(four) && /all 4\b/.test(four), four);
console.log(failed ? `\n${failed} check(s) failed` : '\nall checks passed');
process.exitCode = failed ? 1 : 0;
