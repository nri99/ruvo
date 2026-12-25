// Tool arguments as a small model sends them (2026-11-19 tool tour): near-miss parameter names and enum values are
// mapped, a missing required parameter is a plain error (web_search {q} had searched the word "undefined"), and
// plain-English values work: holiday dates, currency names, "15% of 80", CVE nicknames.
import { normalizeArgs, withArgAliases } from '../server/argaliases.js';
import { dateMath } from '../server/datetools.js';
import { moneyMath, currencyCode } from '../server/money.js';
import { CVE_NICKNAMES } from '../server/security.js';
let failed = 0;
const check = (name, ok, info = '') => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : ' ' + info}`); if (!ok) failed++; };
const schema = (props, required = []) => ({ function: { parameters: { type: 'object', properties: props, required } } });
const s = (t = 'string') => ({ type: t });

check('q -> query', normalizeArgs(schema({ query: s() }, ['query']), { q: 'pizza' }).args.query === 'pizza');
check('city -> location', normalizeArgs(schema({ location: s(), days: s('number') }, ['location']), { city: 'Springfield, TN' }).args.location === 'Springfield, TN');
const dir = normalizeArgs(schema({ from: s(), to: s() }, ['from', 'to']), { start: 'Springfield', end: 'Mobile' }).args;
check('start/end -> from/to', dir.from === 'Springfield' && dir.to === 'Mobile' && !('start' in dir), JSON.stringify(dir));
check('an alias that is itself a parameter is left alone (dates has from and start)', normalizeArgs(schema({ from: s(), start: s() }), { start: '2026-11-19' }).args.from === undefined);
check('a given value is never overwritten by an alias', normalizeArgs(schema({ query: s() }), { query: 'a', q: 'b' }).args.query === 'a');
const kind = { type: 'string', enum: ['car', 'flight', 'hotel', 'rental', 'grocery', 'gas', 'product'] };
check('enum plural "flights" -> flight', normalizeArgs(schema({ kind }), { kind: 'flights' }).args.kind === 'flight');
check('enum case "Hotel" -> hotel', normalizeArgs(schema({ kind }), { kind: 'Hotel' }).args.kind === 'hotel');
check('enum synonym "rental car" -> car', normalizeArgs(schema({ kind }), { kind: 'rental car' }).args.kind === 'car');
check('level "junior" -> entry', normalizeArgs(schema({ level: { type: 'string', enum: ['entry', 'mid', 'any'] } }), { level: 'junior' }).args.level === 'entry');
check('an unknown enum value is passed on for the tool to explain', normalizeArgs(schema({ kind }), { kind: 'boat' }).args.kind === 'boat');
check('a number sent as text', normalizeArgs(schema({ days: s('number') }), { days: '3' }).args.days === 3 && normalizeArgs(schema({ radius_miles: s('number') }), { radius_miles: '10 miles' }).args.radius_miles === 10);
check('a still-missing required name is reported', normalizeArgs(schema({ query: s() }, ['query']), {}).missing.join() === 'query');
let seen = null;
const tools = withArgAliases({ web_search: { schema: schema({ query: s() }, ['query']), run: (a) => { seen = a; return 'ok'; } } });
const err = await Promise.resolve().then(() => tools.web_search.run({})).then(() => '', (e) => e.message);
check('a tool run without its required parameter is an error, not a search for "undefined"', /web_search needs query/.test(err) && seen === null, err);
await tools.web_search.run({ q: 'pizza' });
check('the wrapped run gets the mapped arguments', seen?.query === 'pizza');

const xmas = dateMath({ action: 'between', start: '2026-11-19', end: 'Christmas 2026' });
check('"Christmas 2026" is December 25, 2026 (36 days after Nov 19)', /Fri, December 25, 2026/.test(xmas) && /: 36;/.test(xmas), xmas);
check('Thanksgiving 2027 is the 4th Thursday of November (Nov 25)', /Thu, November 25, 2027/.test(dateMath({ action: 'add', date: 'Thanksgiving 2027', amount: 0, unit: 'days' })));
check('Labor Day 2027 is the 1st Monday of September (Sep 6)', /Mon, September 6, 2027/.test(dateMath({ action: 'add', date: 'labor day 2027', amount: 0, unit: 'days' })));
check('Memorial Day 2027 is the last Monday of May (May 31)', /Mon, May 31, 2027/.test(dateMath({ action: 'add', date: 'Memorial Day 2027', amount: 0, unit: 'days' })));
check('currency names', currencyCode('dollars') === 'USD' && currencyCode('yen') === 'JPY' && currencyCode('euros') === 'EUR' && currencyCode('gbp') === 'GBP');
check('"15% of 80" = 12', /15% of 80 = 12 /.test(await moneyMath({ action: 'percent', amount: 80, percent: 15 })), await moneyMath({ action: 'percent', amount: 80, percent: 15 }));
check('a percent change still works', /up 25\.00%/.test(await moneyMath({ action: 'percent', from: 80, to: 100 })));
const timeout = Object.assign(new Error('fetch failed'), { cause: Object.assign(new Error('Connect Timeout Error (attempted address: neverssl.com:80, timeout: 10000ms)'), { code: 'UND_ERR_CONNECT_TIMEOUT' }) });
const failing = withArgAliases({ site: { schema: schema({ target: s() }, ['target']), run: async () => { throw timeout; } } });
const msg = await failing.site.run({ target: 'http://neverssl.com' }).then(() => '', (e) => e.message);
check('"fetch failed" says why and where', /fetch failed \(neverssl\.com:80\): the site didn't answer within the time limit/.test(msg) && /UND_ERR_CONNECT_TIMEOUT/.test(msg), msg);
const other = withArgAliases({ t: { schema: schema({}), run: async () => { throw new Error('No place called "X"'); } } });
check('other errors are unchanged', (await other.t.run({}).then(() => '', (e) => e.message)) === 'No place called "X"');
check('CVE nicknames', CVE_NICKNAMES.log4shell === 'CVE-2021-44228' && CVE_NICKNAMES.heartbleed === 'CVE-2014-0160');
console.log(failed ? `\n${failed} check(s) failed` : '\nall checks passed');
process.exitCode = failed ? 1 : 0;
