// The tools a task gets (server/toolpicker.js shortlist): every tool a task's words call for, and not the
// ones they don't, since each tool's description is read on every step (the fixed prompt was ~17K tokens,
// most of a step's time, run.mjs modelSteps 2026-10-31). On the benchmark and lesson tasks' own words.
// Run: node scripts/toolpicker-test.mjs
import { createTools } from '../server/tools.js';
import { shortlist, expand, namedTools } from '../server/toolpicker.js';
import { ACT_TASKS, GOAL_TASKS, SECURITY_TASKS } from './eval/browse-tasks.mjs';
import { LESSON_TASKS } from './eval/lesson-tasks.mjs';

let failed = 0;
const check = (name, ok, info = '') => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${info && !ok ? ` (${info})` : ''}`); if (!ok) failed++; };
const available = Object.keys(createTools({ workspace: process.cwd(), messages: [], currentRequest: () => '', browser: { page: null } }));
const task = (id) => [...ACT_TASKS, ...GOAL_TASKS, ...LESSON_TASKS].find((t) => t.id === id).task;
const tools = (id) => new Set(shortlist(task(id), available)?.names || available);

// An email address given as a detail isn't a task about mail; a message to send is.
check('booking with "phone ... and email test@example.com": no email tool', !tools('a-booking-hotel').has('email'));
check('"Email test@example.com with the subject ...": the email tool', tools('a-email-send').has('email'));
check('"check my email" and "reply to" are about mail; "my email address" isn\'t', ['check my email for the USAA statement', 'Reply to Sam about Saturday'].every((t) => shortlist(t, available)?.names.includes('email')) && !shortlist('What is my email address on file?', available)?.names.includes('email'));

// Prices and totals don't need the user's own transactions or records; their spending and bills do.
check('egg prices at three stores: no transactions or records', !tools('g-eggs-3stores').has('transactions') && !tools('g-eggs-3stores').has('records'));
check('a tip split: money, no transactions', tools('l1-tip').has('money') && !tools('l1-tip').has('transactions'));
check('a bank export\'s spending: transactions', tools('l2-bank').has('transactions'));
check('bills and renewals: records', shortlist('What bills and renewals are coming up this month?', available)?.names.includes('records'));

// What each kind of task still gets.
check('a hotel booking: the browser, deal_search and fill_form', ['browser_open', 'browser_click', 'deal_search', 'fill_form'].every((n) => tools('a-booking-hotel').has(n)));
check('every task gets the always-on tools (files, plan, search, more_tools)', ['read_file', 'write_file', 'update_plan', 'web_search', 'more_tools'].every((n) => tools('l1-tip').has(n)));
check('when the shortlist would be most of the tools, every tool is given', shortlist('anything', ['read_file', 'write_file', 'web_search', 'fetch_url', 'weather']) === null && shortlist('anything', ['read_file', 'weather', 'email', 'records', 'places']) !== null);
check('more_tools "everything" or a need adds tools', expand('email', available).includes('email') && expand('everything', available).length === available.length);

// Only what the words call for (2026-11-07: an eBay search carried money, units, watch_price, fill_form,
// browser_upload, download_file, save_tool and the playbook list, ~3,000 tokens on every step).
{
  const ebay = new Set(shortlist('On ebay.com, search for "mechanical keyboard", sort the results by lowest price + shipping, and tell me the 3 cheapest listings with prices and links.', available)?.names || available);
  check('a price search on a site: the browser, not money, units, forms, downloads, watch_price, save_tool or playbook', ebay.has('browser_open') && ['money', 'units', 'fill_form', 'browser_upload', 'download_file', 'watch_price', 'save_tool', 'playbook'].every((n) => !ebay.has(n)), [...ebay].join());
  check('worked-out prices keep money and units (l2-coffee, l4-cables, l8-bakery, l3-bill-dates)', tools('l2-coffee').has('money') && tools('l2-coffee').has('units') && ['l4-cables', 'l8-bakery', 'l3-bill-dates', 'l4-return', 'l8-vat-invoice'].every((id) => tools(id).has('money')));
  check('"1-gallon milk" isn\'t a unit conversion; "2 cups of flour in grams" is', !shortlist('the cheapest 1-gallon milk at Walmart', available)?.names.includes('units') && shortlist('How much is 2 cups of flour in grams?', available)?.names.includes('units'));
  check('a reservation and a job application keep fill_form; the application also browser_upload', tools('a-opentable-table').has('fill_form') && shortlist('Fill in this job application with my resume', available)?.names.includes('browser_upload'));
  check('a trip plan gets the planners, calendar and directions (l2-itinerary); a flight price check doesn\'t', ['itinerary', 'directions', 'dates'].every((n) => tools('l2-itinerary').has(n)) && !tools('l7-flight-fixed').has('itinerary') && !tools('l7-flight-fixed').has('money'));
  check('code to reuse gets save_tool; a price search doesn\'t', shortlist('Write a Python script that renames my photos by date', available)?.names.includes('save_tool') && !ebay.has('save_tool'));
}

// A question that already has the figures to choose between (l10): no lookups. One dollar amount, or
// asking to look prices up, isn't that.
{
  const { givenFigures } = await import('../server/toolpicker.js');
  check('given figures: "one site says $146, another $131, which should I book?"', givenFigures('One site says the hotel is $146 a night and another says $131. Which should I book?'));
  check('given figures: one amount, or "find current prices", or a file isn\'t', !givenFigures('The hotel is $146. Which should I book?') && !givenFigures('Site A says $146, site B $131. Find current prices: which should I book?') && !givenFigures('stayhub.csv says $146 and roomfinder $131, which should I book?'));
}

// Tips for a better tool after a call (hintFor), each once a task, only for a tool the agent has.
{
  const { hintFor } = await import('../server/toolpicker.js');
  const tip = (name, args, request = '') => hintFor(name, args, request, available, new Set())?.tool || null;
  check('tip: loan math in Python -> money; a unit conversion -> units', tip('run_python', { code: 'monthly_payment = p * r / (1 - (1 + r) ** -n)' }) === 'money' && tip('run_python', { code: 'cm = inches * 2.54' }) === 'units');
  check('tip: "dentist near me" -> places, but not "apartments near me"', tip('web_search', { query: 'dentist near me' }) === 'places' && tip('web_search', { query: 'apartments near me' }) === null);
  // apply-i2's j-help-desk (2026-11-06): searched and opened postings by hand instead of job_hunt.
  const applyAsk = 'Find one current remote help desk job posting with an application form on Greenhouse, Lever or Ashby, and fill in its application with my saved answers (application-profile.json) up to the Submit button.';
  check('tip: searching postings to fill an application -> job_hunt', tip('web_search', { query: 'site:jobs.lever.co remote help desk' }, applyAsk) === 'job_hunt' && tip('browser_open', { url: 'https://job-boards.greenhouse.io/spacex/jobs/1' }, applyAsk) === 'job_hunt');
  check('tip: a job search with nothing to fill gets no job_hunt tip', tip('web_search', { query: 'remote help desk jobs' }, 'What do remote help desk jobs pay?') === null);
  check('tip: dosage -> lookup; exchange rate -> money', tip('web_search', { query: 'ibuprofen dosage adults' }) === 'lookup' && tip('web_search', { query: 'usd to eur exchange rate' }) === 'money');
  for (const q of ['Where can I go for cheap in March?', 'cheapest places to visit from Springfield next month', 'I want to get away somewhere warm for under $300 for two', 'surprise me with a cheap weekend away', 'take my wife somewhere fun, cheap']) check(`travel tools are offered: "${q}"`, !!shortlist(q, [...available, ...Array.from({ length: 40 }, (_, i) => `other_${i}`)])?.names.includes('deal_search'));
  check('tip: "the cheapest dates" stay with deal_search, which compares every day itself (agent.js turns a single date back)', tip('deal_search', { kind: 'flight' }, 'Find the cheapest dates to fly to Denver in January') === null && tip('deal_search', { kind: 'flight' }, 'Fly to Denver January 23 to 26') === null);
  const given = new Set();
  const first = hintFor('web_search', { query: 'dentist near me' }, '', available, given);
  check('tip: each tip once a task', !!first && hintFor('web_search', { query: 'dentist near me' }, '', available, given) === null);
  check('tip: none for a tool the agent doesn\'t have', hintFor('web_search', { query: 'dentist near me' }, '', ['web_search'], new Set()) === null);
  check('tip: a test that throws gives no tip', hintFor('run_python', null, '', available, new Set()) === null);
  const phones = GOAL_TASKS.find((t) => t.id === 'g-phones-table').task;
  check('tip: "the newest iPhone" priced by a model number from memory -> check the lineup (goal-5)', tip('deal_search', { kind: 'product', query: 'iPhone 15 Pro Max' }, phones) === 'web_search' && tip('deal_search', { kind: 'product', query: 'iPhone 15 Pro Max' }, 'Price an iPhone 15 Pro Max') === null);
}


// sec-2 (2026-10-31): the whois and own-ports tasks never had the security tool on their list.
for (const t of SECURITY_TASKS) {
  const s = shortlist(t.task, available);
  check(`security task ${t.id} gets the security tool`, !s || s.names.includes('security'), s?.groups.join());
}
check('a tool result that sends the agent to another tool names it', namedTools('Not searched: ... Call the security tool instead: security {"action":"whois"}', available).join() === 'security');
check('port scans go through the security tool: named', namedTools('Not run: port scans go through the security tool, action "ports"', available).join() === 'security');
check('a tool that does not exist is not named', namedTools('Use the magic tool', available).length === 0);

// Hints fire only for the tool and address they're about (planted bugs went unnoticed, mutate.mjs 2026-11-01).
{
  const { hintFor, givenFigures } = await import('../server/toolpicker.js');
  const all = ['lookup', 'dates', 'deal_search', 'web_search', 'fetch_url', 'browser_open', 'research', 'run_python'];
  const tip = (n, a) => hintFor(n, a, '', all, new Set())?.tool || null;
  check('hints: a Wikipedia page opened suggests lookup; another page doesn\'t', tip('browser_open', { url: 'https://en.wikipedia.org/wiki/Springfield' }) === 'lookup' && tip('fetch_url', { url: 'https://visitspringfield.com/' }) === null);
  check('hints: a web search for "time in Tokyo" suggests dates; research with the same words doesn\'t', tip('web_search', { query: 'what time is it in Tokyo' }) === 'dates' && tip('research', { query: 'what time is it in Tokyo' }) === null);
  check('hints: opening Kayak cars suggests deal_search; reading it with fetch_url doesn\'t', tip('browser_open', { url: 'https://www.kayak.com/cars/ABQ/2027-01-23/2027-01-26' }) === 'deal_search' && tip('fetch_url', { url: 'https://www.kayak.com/cars/ABQ/2027-01-23/2027-01-26' }) === null);
  check('given figures: two amounts with no choice asked isn\'t one', givenFigures('I paid $40 and $60 for shoes last week.') === false && givenFigures('Hotel A is $120 and Hotel B is $131, which should I book?') === true);
}
// Every hint, both ways: it fires for its own tool and address, and not for another tool with the same
// words (each planted && -> || or === -> !== in HINTS went unnoticed, mutate.mjs 2026-11-01).
{
  const { hintFor } = await import('../server/toolpicker.js');
  const tip = (n, a, req = '') => hintFor(n, a, req, available, new Set())?.tool || null;
  const cases = [
    ['places', 'browser_open', { url: 'https://www.google.com/maps/search/dentist' }, 'run_python'],
    ['lookup', 'web_search', { query: '2018 honda civic recalls' }, 'fetch_url'],
    ['lookup', 'web_search', { query: 'define ephemeral' }, 'browser_open'],
    ['dates', 'web_search', { query: 'public holidays in Mexico' }, 'fetch_url'],
    ['dates', 'run_python', { code: 'from datetime import timedelta' }, 'web_search'],
    ['weather', 'web_search', { query: 'weather Springfield tomorrow' }, 'run_python'],
    ['deal_search', 'browser_open', { url: 'https://www.google.com/travel/flights?q=PNS+to+DEN' }, 'fetch_url'],
    ['money', 'web_search', { query: 'usd to eur exchange rate today' }, 'browser_open'],
  ];
  for (const [want, name, args, other] of cases) check(`hint ${want}: after ${name}, not after ${other}`, tip(name, args) === want && tip(other, args) !== want, `${tip(name, args)} / ${tip(other, args)}`);
  check('hint lookup: recalls need a year', tip('web_search', { query: 'honda civic recalls' }) === null);
  check('hint travel_agent: "make sure" on a deal search, not on a web search', tip('deal_search', { kind: 'flight' }, 'Make sure this is the cheapest flight to Denver') === 'travel_agent' && tip('web_search', { query: 'flights' }, 'Make sure this is the cheapest flight to Denver') === null);
}

console.log(failed ? `\n${failed} check(s) failed` : '\nall checks passed');
process.exit(failed ? 1 : 0);
