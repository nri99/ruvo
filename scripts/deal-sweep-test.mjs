// Broader deal searches (2026-11-23): several places and a date range in one deal_search call, run as single searches
// (at most 8, dates spread across the range) and ranked by the cheapest price each showed. Expected dates worked out
// with a calendar: Sep 1..Oct 31, 2027 is 61 days; 8 spread evenly are every 60/7 ≈ 8.57 days.
const s = await import('../server/dealsweep.js');
const { createTools } = await import('../server/tools.js');
let failed = 0;
const check = (name, ok, info = '') => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : ' ' + info}`); if (!ok) failed++; };
check('a plain search is left alone', s.expandDealSweep({ kind: 'flight', from: 'PNS', to: 'SFO', depart: '2027-09-22' }) === null && s.expandDealSweep({ kind: 'gas', zip: '32501' }) === null);
const air = s.expandDealSweep({ kind: 'flight', from: 'PNS, MOB', to: 'SFO,SMF', depart: '2027-09-22', return: '2027-09-25', travelers: 2 });
check('several airports: every pair, the other settings kept', air.length === 4 && air.map((a) => `${a.from}-${a.to}`).join(' ') === 'PNS-SFO PNS-SMF MOB-SFO MOB-SMF' && air.every((a) => a.return === '2027-09-25' && a.travelers === 2), JSON.stringify(air));
const range = s.expandDealSweep({ kind: 'flight', from: 'PNS', to: 'SFO', depart: '2027-09-01..2027-10-31', nights: 3, travelers: 2 });
check('a date range: 8 dates from first to last, each return 3 nights later', range.length === 8 && range[0].depart === '2027-09-01' && range.at(-1).depart === '2027-10-31' && range[0].return === '2027-09-04' && range.at(-1).return === '2027-11-03' && !('nights' in range[0]), JSON.stringify(range.map((r) => r.depart)));
check('the dates in between are spread evenly (Sep 10, Sep 18, Sep 27, ...)', range[1].depart === '2027-09-10' && range[2].depart === '2027-09-18' && range[3].depart === '2027-09-27', range.map((r) => r.depart).join(' '));
const both = s.expandDealSweep({ kind: 'flight', from: 'PNS,MOB', to: 'SFO', depart: '2027-09-01..2027-10-31', nights: 3 });
check('places times dates never exceed 8 searches (2 airports: 4 dates each)', both.length === 8 && both.filter((b) => b.from === 'MOB').length === 4);
check('a range with a fixed return and no nights is refused clearly', (() => { try { s.expandDealSweep({ kind: 'flight', from: 'PNS', to: 'SFO', depart: '2027-09-01..2027-09-30', return: '2027-09-04' }); return false; } catch (e) { return /nights/.test(e.message); } })());
check('flight range without destination (to) throws clearly instead of returning 0 combinations', (() => { try { s.expandDealSweep({ kind: 'flight', from: 'PNS', depart: '2027-01-01..2027-01-31', nights: 2, travelers: 1 }); return false; } catch (e) { return /destination|to\b/i.test(e.message); } })());
check('flight sweep without origin (from) throws clearly', (() => { try { s.expandDealSweep({ kind: 'flight', to: 'SFO, OAK', depart: '2027-01-05', nights: 2 }); return false; } catch (e) { return /departure|from\b/i.test(e.message); } })());
check('hotel range without where throws clearly', (() => { try { s.expandDealSweep({ kind: 'hotel', checkin: '2027-01-01..2027-01-07', nights: 2 }); return false; } catch (e) { return /destination|where\b/i.test(e.message); } })());
const hotels = s.expandDealSweep({ kind: 'hotel', where: 'Sacramento, CA', checkin: '2027-09-01..2027-09-07', nights: 2 });
check('hotels: a check-in range with nights gives checkouts 2 nights later ("Sacramento, CA" is one place)', hotels.length === 7 && hotels.every((h) => h.where === 'Sacramento, CA') && hotels[0].checkout === '2027-09-03' && hotels.at(-1).checkin === '2027-09-07', JSON.stringify(hotels.map((h) => [h.where, h.checkin])));
const two = s.expandDealSweep({ kind: 'hotel', where: 'Sacramento, CA, San Jose, CA', checkin: '2027-09-22', checkout: '2027-09-25' });
check('"Sacramento, CA, San Jose, CA" is two places; a semicolon also separates', two.map((h) => h.where).join(' | ') === 'Sacramento, CA | San Jose, CA' && s.expandDealSweep({ kind: 'hotel', where: 'Paris; Lyon', checkin: '2027-09-22', checkout: '2027-09-25' }).length === 2, JSON.stringify(two.map((h) => h.where)));
check('the cheapest price a result shows (skipping its header line)', s.firstPrice('Flights PNS to SFO, 2 travelers, $ shown per person\n1. United $487 per person, $974 total\n2. Delta $512') === 487 && s.firstPrice('Hotels\nno offers') === null && s.firstPrice('h\n$1,175 total') === 1175);
// Through the real tool: each combination searched once, ranked cheapest first.
const agent = { id: 't', name: 't', role: 'general', model: 'x', workspace: '.', browser: null, messages: [], extraTools: [], currentRequest: () => '', recordFileChange: () => {}, setActivity: () => {}, askUser: async () => '', hub: { broadcast: () => {} } };
const ds = createTools(agent).deal_search;
const fares = { SFO: 517, SMF: 487, OAK: 0 };
const asked = [];
ds.search = async (a) => { asked.push(`${a.from}-${a.to}`); if (a.to === 'OAK') throw new Error('Google Flights showed no results'); return `Flights ${a.from} to ${a.to}, ${a.depart}\n1. Some Air $${fares[a.to]} per person`; };
const out = await ds.run({ kind: 'flight', from: 'PNS', to: 'SFO,SMF,OAK', depart: '2027-09-22', return: '2027-09-25', travelers: 2 });
check('deal_search runs each combination once', asked.join(' ') === 'PNS-SFO PNS-SMF PNS-OAK', asked.join(' '));
check('...and ranks them: SMF $487 first, SFO $517, the failed one last with its reason', /1\. PNS → SMF.*\$487/.test(out) && /2\. PNS → SFO.*\$517/.test(out) && /3\. PNS → OAK.*failed \(Google Flights showed no results\)/.test(out), out.slice(0, 500));
// Several at once, safely: at most 2, 1 when memory is low, one at a time after a block; results in input order.
const timed = async (items, opts, blockAt = -1) => {
  let now = 0, max = 0, afterBlock = 0, blocked = false;
  const out = await s.runAll(items, async (x) => {
    now++; max = Math.max(max, now); if (blocked) afterBlock = Math.max(afterBlock, now);
    await new Promise((r) => setTimeout(r, 30));
    now--;
    if (x === blockAt) { blocked = true; return 'Header\nThe site showed a bot check (captcha)'; }
    return `Header\n$${100 + x}`;
  }, opts);
  return { out, max, afterBlock };
};
const pair = await timed([1, 2, 3, 4], {});
check('at most 2 searches at a time; results in the order given, with their prices', pair.max === 2 && pair.out.map((r) => r.price).join(',') === '101,102,103,104', JSON.stringify({ max: pair.max, p: pair.out.map((r) => r.price) }));
check('low memory (under 2 GB free): one at a time', (await timed([1, 2, 3], { freeMem: 1.5e9 })).max === 1);
const blk = await timed([1, 2, 3, 4, 5, 6], {}, 1);
check('after a site blocks, the rest run one at a time, and all still run', blk.afterBlock === 1 && blk.out.filter(Boolean).length === 6, JSON.stringify({ afterBlock: blk.afterBlock, n: blk.out.filter(Boolean).length }));
// A stuck search: stopped (its signal aborts) and skipped with a note after the per-search limit; the rest still count.
{
  let aborted = false;
  const t0 = Date.now();
  const out = await s.runAll([1, 2, 3], (x, signal) => (x === 2 ? new Promise((resolve) => { signal.addEventListener('abort', () => { aborted = true; }); setTimeout(() => resolve('h\n$1'), 5000); }) : Promise.resolve(`h\n$${100 + x}`)), { each: 150 });
  check('a search past its time limit is stopped and skipped; the others still return, without waiting for it', aborted && /took longer than .* stopped and skipped/.test(out[1].error) && out[0].price === 101 && out[2].price === 103 && Date.now() - t0 < 2000, JSON.stringify(out));
}
// The whole call's budget: searches not started in time are skipped with a note; finished ones are kept.
{
  let clock = 0;
  const out = await s.runAll([1, 2, 3, 4, 5], async (x) => { clock += 5; return `h\n$${100 + x}`; }, { limit: 1, total: 12, now: () => clock });
  check('past the call\'s budget the rest aren\'t started, and say why; the finished ones are kept', out.slice(0, 3).every((r) => r.price) && out.slice(3).every((r) => /not started: .*budget ran out/.test(r.error)), JSON.stringify(out.map((r) => r.price || r.error)));
}
// travel_agent with several airports: one call scans each pair (2 at a time) and ranks them.
agent.evidence = [];
const ta = createTools(agent).travel_agent;
const realRun = ta.run;
const scanned = [];
ta.run = async function (f, c) { if (!String(f.to).includes(',') && !String(f.from).includes(',')) { scanned.push(f.to); return `flight ${f.from} to ${f.to}\n1. Cheapest $${{ SFO: 517, OAK: 498, SJC: 421 }[f.to]} per person`; } return realRun.call(this, f, c); };
const taOut = await ta.run({ command: 'flight', from: 'PNS', to: 'SFO, OAK, SJC', month: '2027-09', nights: '3', travelers: 2 }, {});
check('travel_agent: "SFO, OAK, SJC" scans all three in one call', scanned.sort().join(' ') === 'OAK SFO SJC', scanned.join(' '));
check('...ranked cheapest first: SJC $421, OAK $498, SFO $517, each with its month', /1\. PNS → SJC, 2027-09: cheapest shown \$421/.test(taOut) && /2\. PNS → OAK/.test(taOut) && /3\. PNS → SFO/.test(taOut), taOut.slice(0, 400));
// The fact check gets each airport's full result, though the agent sees only the ranked list.
check('each airport\'s full result goes to the fact check\'s copy (details beyond the short list included)', agent.evidence.length === 3 && agent.evidence.every((e) => /^travel_agent \{/.test(e)) && agent.evidence.some((e) => /PNS to SJC\n1\. Cheapest \$421/.test(e)), JSON.stringify(agent.evidence).slice(0, 300));
const long = Array.from({ length: 40 }, (_, i) => `line ${i}: Delta ${i}:00 AM, $${500 + i}`).join('\n');
const ev2 = { evidence: [] };
s.keepForFactCheck(ev2, 'deal_search', [{ args: { to: 'SJC' }, text: `Flights\n${long}` }, { args: { to: 'OAK' }, error: 'failed' }]);
check('...in full (line 39 of 40, cut from the agent\'s list, is kept); failed searches add nothing', ev2.evidence.length === 1 && /line 39: Delta 39:00 AM, \$539/.test(ev2.evidence[0]) && !/line 39/.test(s.sweepSummary([{ args: { kind: 'flight', from: 'PNS', to: 'SJC', depart: '2027-09-04' }, text: `Flights\n${long}`, price: 500 }])));
console.log(failed ? `\n${failed} check(s) failed` : '\nall checks passed');
process.exitCode = failed ? 1 : 0;
