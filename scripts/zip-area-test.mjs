// The city of a ZIP, and totals worked out from the user's own file (2026-12-22 spot check of v0.31.0).
import { Agent } from '../server/agent.js';
import { farZipCandidates, requestZip, zipAreaIssues } from '../server/expertcheck.js';
import { evidenceRecords, fileTotals, groundingIssues } from '../server/grounding.js';
import { milesBetween, zipCityMismatch } from '../server/weather.js';

let failed = 0;
const check = (name, ok, detail = '') => { if (!ok) failed++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok || !detail ? '' : `: ${detail}`}`); };

// Real centers. Panama City to Tallahassee is about 83 miles, worked out separately (1 degree of longitude at
// 30.3 N is 59.7 miles: 1.33 degrees = 79.4, and 0.33 degrees of latitude = 22.8; together 82.6).
const at = (name, zip, latitude, longitude, admin1 = 'Florida') => ({ name: `${name} (ZIP ${zip})`, zip, latitude, longitude, admin1 });
const panama = at('Panama City', '32401', 30.16, -85.65), tallahassee = at('Tallahassee', '32303', 30.49, -84.32);
const destin = at('Destin', '32541', 30.39, -86.47), callaway = at('Callaway', '32404', 30.15, -85.57);
const centers = new Map([panama, tallahassee, destin, callaway].map((c) => [c.zip, c]));
check('distance matches the hand-worked figure', Math.abs(milesBetween(panama, tallahassee) - 82.6) < 1, String(milesBetween(panama, tallahassee)));

// The lookup says so when the city isn't the ZIP's.
const wrong = zipCityMismatch('Tallahassee', panama, [{ latitude: 30.44, longitude: -84.28 }]);
check('a city that is not the ZIP\'s is called out by name', /WRONG CITY/.test(wrong) && /ZIP 32401 is Panama City, Florida, not Tallahassee/.test(wrong), wrong);
check('the right city passes', zipCityMismatch('Panama City', panama, [{ latitude: 30.16, longitude: -85.66 }]) === '');
check('a neighbouring town passes', zipCityMismatch('Lynn Haven', panama, [{ latitude: 30.25, longitude: -85.65 }]) === '');
check('any same-named place near the ZIP is enough', zipCityMismatch('Springfield', panama, [{ latitude: 39.8, longitude: -89.6 }, { latitude: 30.15, longitude: -85.61 }]) === '');
check('an unknown city is not judged', zipCityMismatch('Nowhere', panama, []) === '');

// The answer check.
const gyms = 'Find me the cheapest gyms near ZIP 32401 that offer month-to-month memberships with no contract.';
const bad = '1. Planet Fitness: $15/month, 2810 Sharer Rd, Tallahassee, FL 32303\n2. Anytime Fitness: 856 N Tyndall Pkwy, Callaway, FL 32404';
const issues = zipAreaIssues(bad, gyms, centers);
check('an address 83 miles from the ZIP is caught, the near one is not', issues.length === 1 && issues[0].claim === '32303' && /Panama City, Florida/.test(issues[0].actual) && /Tallahassee \(32303, about 8\d miles away\)/.test(issues[0].actual), JSON.stringify(issues));
check('a state written out counts too', zipAreaIssues('2810 Sharer Rd, Tallahassee, Florida 32303', gyms, centers).length === 1);
check('nearby addresses pass', zipAreaIssues('856 N Tyndall Pkwy, Callaway, FL 32404', gyms, centers).length === 0);
check('a place whose distance is given passes', zipAreaIssues('The nearest one is in Tallahassee, FL 32303 (83 miles away)', gyms, centers).length === 0);
check('a wider search the user asked for passes', zipAreaIssues('Tallahassee, FL 32303', 'gyms within 100 miles of ZIP 32401', centers).length === 0);
check('Destin (50 miles) is far for a plain "near"', zipAreaIssues('Destin, FL 32541', gyms, centers).length === 1);
check('a ZIP with no known center is never judged', zipAreaIssues('Mobile, AL 36602', gyms, centers).length === 0 && zipAreaIssues(bad, gyms, new Map()).length === 0);
check('a city the user named is their choice', farZipCandidates('KFC, 5080 N 9th Ave, Springfield, FL 32303', 'food deals near Springfield, FL 32401').length === 0);
check('shipping between two ZIPs is not a search near one', requestZip('ship a box from 32401 to 90210') === null);
check('a number that is not a ZIP is ignored', requestZip('find a used car with under 60000 miles near me') === null);
check('near ZIP, in ST ZIP and around ZIP are read', ['gyms near ZIP 32401', 'dentists in Panama City, FL 32401', 'plumbers around 32401'].every((r) => requestZip(r) === '32401'));

// The agent's own check: a certain mistake it is sent back for.
const agent = (request, evidence) => ({ messages: [{ role: 'user', content: request }], currentRequest: () => request, evidence, workspace: 'C:/x', files: [], taskContext: {}, role: 'general' });
const claims = (request, answer, evidence) => Agent.prototype.factClaims.call(agent(request, evidence), answer);

check('two ZIPs near which to look are not judged by one of them', requestZip('gyms near ZIP 32401 or near ZIP 32303') === null);
{
  // The map is stood in for, so the test needs no network: only the ZIPs may be sent.
  const real = globalThis.fetch, asked = [];
  globalThis.fetch = async (url) => {
    const zip = new URL(url).searchParams.get('postalcode'), c = centers.get(zip);
    asked.push(zip);
    return { ok: true, json: async () => (c ? [{ lat: c.latitude, lon: c.longitude, address: { city: c.name.replace(/ \(.*/, ''), state: 'Florida' } }] : []) };
  };
  const a = agent(gyms, []);
  await Agent.prototype.measureZips.call(a, 'Callaway, FL 32404');
  check('nothing is looked up when every address is in the ZIP\'s mail area', asked.length === 0, asked.join());
  await Agent.prototype.measureZips.call(a, bad);
  globalThis.fetch = real;
  check('only the two ZIPs are looked up', asked.join() === '32401,32303', asked.join());
  const found = Agent.prototype.factClaims.call(a, bad).filter((c) => c.kind === 'wrong area');
  check('the agent is told the right city, as a certain mistake', found.length === 1 && /search for Panama City, Florida instead/.test(found[0].actual), JSON.stringify(found));
}

// Totals from the user's file.
const csv = { name: 'read_file', args: { path: 'expenses.csv' }, result: 'expenses.csv (lines 1-4 of 4)\ndate,item,amount\n2026-08-03,Coffee,4.50\n2026-08-10,Groceries,62.30\n2026-08-15,Gas,38.00\n2026-08-28,Dinner,41.25' };
const py = (code, result, status = 0) => ({ name: 'run_python', args: { code }, result: `[exit code ${status}]\n${result}` });
const ask = 'Tell me the total for each month in expenses.csv.';
const sum = "import pandas as pd\ndf = pd.read_csv('expenses.csv') # the user's file\nt = df['amount'].sum()\nprint(f\"August: ${t:.2f}\")";
const flagged = (ev, value = '$146.05', request = ask) => claims(request, `August: ${value}`, ev).some((c) => c.value === value);
check('a total worked out from the user\'s file is confirmed', !flagged([csv, py(sum, 'August: $146.05')]));
check('a total with a unit after it is read', fileTotals(evidenceRecords([csv, py(sum, 'x: $159.00/night, $1,204.50')])).has(159) && fileTotals(evidenceRecords([csv, py(sum, '$1,204.50')])).has(1204.5));
check('dates, counts and percentages are not amounts', [...fileTotals(evidenceRecords([csv, py(sum, '2026-08 10 rows 12.5% 08/10/2026')]))].length === 0);
const cleaned = "import pandas as pd\ndf = pd.read_csv('expenses.csv')\ndf.drop_duplicates().to_csv('clean.csv', index=False)\nprint('saved to clean.csv')";
check('a file made from the user\'s file by such a script still counts', !flagged([csv, py(cleaned, 'saved'), py(sum.replace('expenses.csv', 'clean.csv'), 'August: $146.05')]));

// Every way to slip in a made-up amount stays flagged.
const caught = {
  'a wrong total': [csv, py(sum, 'August: $146.50')],
  'a file nobody read': [py(sum, 'August: $146.05')],
  'a failed script': [csv, py(sum, 'August: $146.05', 1)],
  'a typed-in amount': [csv, py(`${sum}\nprint(t + 45.30)`, 'August: $146.05')],
  'a typed-in rate': [csv, py(`${sum}\nprint(t * 13)`, 'August: $146.05')],
  'a rate inside a printed string': [csv, py("import pandas as pd\ndf = pd.read_csv('expenses.csv')\nt = 1\nprint(f\"${t * 13}\")", 'August: $146.05')],
  'an amount in quotes': [csv, py(`${sum}\nx = float('146')`, 'August: $146.05')],
  'an amount printed as text': [csv, py("import pandas as pd\ndf = pd.read_csv('expenses.csv')\nprint('August: $146.05')", 'August: $146.05')],
  'a typed-in list': [csv, py(`${sum}\ny = [1, 2]`, 'August: $146.05')],
  'a page read by the script': [csv, py(`import requests\n${sum}`, 'August: $146.05')],
  'random numbers': [csv, py(`import random\n${sum}`, 'August: $146.05')],
  'a file named by a variable': [csv, py(`${sum}\nz = pd.read_csv(other)`, 'August: $146.05')],
  'a second file nobody read': [csv, py(`${sum}\nz = pd.read_csv('prices.csv')`, 'August: $146.05')],
  'a file the agent wrote itself': [csv, { name: 'write_file', args: { path: 'expenses.csv', content: 'x' }, result: 'Saved' }, py(sum, 'August: $146.05')],
  'a file a doubtful script rewrote': [csv, py("import pandas as pd\npd.DataFrame({'amount': [146, 0.05]}).to_csv('expenses.csv')", 'ok'), py(sum, 'August: $146.05')],
  'a file a command rewrote': [csv, { name: 'run_command', args: { command: 'echo 146.05 > expenses.csv' }, result: 'ok' }, py(sum, 'August: $146.05')],
};
for (const [name, ev] of Object.entries(caught)) check(`${name} is still not confirmed`, flagged(ev), JSON.stringify([...fileTotals(evidenceRecords(ev), ask)]));

// A fare per person beside the group's total.
const fare = 'Flights, 2 travelers (each fare is per person):\n1. $330 round trip — American, 1 stop — for 2 travelers: $660 total';
const fly = (answer) => groundingIssues(answer, [{ name: 'deal_search', args: {}, result: fare }], { request: 'cheapest flight for 2 people' }).map((i) => i.value);
const twice = '**Best option:** $330 round-trip per person ($660 total for 2 travelers)\n**Top picks at $330:** American';
check('the fare per person is confirmed beside the group total', !fly(twice).includes('$330'), JSON.stringify(fly(twice)));
const other = fare.replace('$330', '$400');
check('a price that does not make the total is not taken as per person', groundingIssues('**Best option:** $400 per person\n**Top picks at $400:** American', [{ name: 'deal_search', args: {}, result: other }], { request: 'flight for 2 people' }).some((i) => i.value === '$400'));

console.log(failed ? `${failed} check(s) failed` : 'all checks passed');
process.exit(failed ? 1 : 0);
