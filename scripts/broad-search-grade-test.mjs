// The l7-anywhere grader reads a broad flight search (several places, or a date range with nights; dealsweep.js) as
// the single searches deal_search runs for it. The calls are from the 2026-12-18 engine trial, where an answer of
// three 2-night March trips was failed as "one place" and "no trip length". Run: node scripts/broad-search-grade-test.mjs
import { LESSON_TASKS } from './eval/lesson-tasks.mjs';

let failed = 0;
const check = (name, ok, info = '') => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : ` ${info}`}`); if (!ok) failed++; };
const lesson = LESSON_TASKS.find((t) => t.id === 'l7-anywhere');
const answer = '1. Oklahoma City (OKC): flight $96 + hotel $72 = $168\n2. Phoenix (PHX): flight $96 + hotel $82 = $178\n3. Las Vegas (LAS): flight $270 + hotel $71 = $341';
const run = (flights) => ({ answer, seconds: 280, toolCalls: flights.map((args) => ({ name: 'deal_search', args: { kind: 'flight', from: 'PNS', travelers: 1, ...args }, result: '' })) });
const grade = async (flights) => lesson.grade(null, run(flights));

const sweep = await grade([{ to: 'LAS,PHX,DEN,OKC,ABQ', depart: '2027-03-01..2027-03-31', nights: 2 }]);
check('a sweep over 5 places in March with 2 nights passes', sweep.pass, JSON.stringify(sweep.checks));
const long = await grade([{ to: 'LAS,PHX,DEN,OKC,ABQ', depart: '2027-03-01..2027-03-31', nights: 5 }]);
check('...but not with 5 nights', !long.pass && long.checks.some((c) => /^FAIL 2-3 nights/.test(c)), JSON.stringify(long.checks));
const april = await grade([{ to: 'LAS,PHX,DEN', depart: '2027-04-01..2027-04-30', nights: 2 }]);
check('...nor in April', !april.pass && april.checks.some((c) => /^FAIL flights checked/.test(c)), JSON.stringify(april.checks));
const one = await grade([{ to: 'DEN', depart: '2027-03-01..2027-03-31', nights: 2 }]);
check('...nor for one place', !one.pass && one.checks.some((c) => /^FAIL flights checked/.test(c)), JSON.stringify(one.checks));
const single = await grade([{ to: 'LAS', depart: '2027-03-05', return: '2027-03-07' }, { to: 'PHX', depart: '2027-03-05', return: '2027-03-07' }, { to: 'OKC', depart: '2027-03-05', return: '2027-03-08' }]);
check('single searches for 3 places, 2-3 nights, still pass', single.pass, JSON.stringify(single.checks));
const noDest = await grade([{ depart: '2027-03-01..2027-03-31', nights: 2 }, { to: 'LAS,PHX,OKC', depart: '2027-03-01..2027-03-31', nights: 2 }]);
check('a sweep with no destination (deal_search refused it) is read as it was called', noDest.pass, JSON.stringify(noDest.checks));

console.log(failed ? `\n${failed} check(s) failed` : '\nall checks passed');
process.exit(failed ? 1 : 0);
