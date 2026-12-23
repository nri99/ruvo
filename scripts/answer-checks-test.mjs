// The answer checks that send an agent back once: links the user asked for (missingLinks), the text
// itself (missingDraft), a list only in a file (onlyInFile). Run: node scripts/answer-checks-test.mjs
import { missingLinks, missingDraft, onlyInFile } from '../server/agent.js';
import { onlyInDraft } from '../server/answerchecks.js';

let failed = 0;
const check = (name, ok) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}`); if (!ok) failed++; };
const tools = '- IT Support Engineer | stripe | New York | https://job-boards.greenhouse.io/embed/job_app?for=stripe&token=1 (greenhouse)';

// The Job hunt chat of 2026-10-22: asked "with link, location, pay", answered with a table and no links.
const asked = 'Find me jobs at big tech companies. Tell me each job with link, location, pay, and what it asks for.';
check('links asked, tools had them, answer has none: sent back', missingLinks(asked, '| IT Support Engineer | Stripe | New York | Not listed |', tools));
check('the answer has links: fine', !missingLinks(asked, 'Stripe: https://job-boards.greenhouse.io/embed/job_app?for=stripe&token=1', tools));
check('links not asked for: fine', !missingLinks('What jobs are there at Stripe?', 'Stripe has an IT Support Engineer job in New York.', tools));
check('"where do I apply" counts as asking', missingLinks('Where do I apply for these?', 'Apply on Stripe\'s site.', tools));
check('the tools gave no links: nothing to add', !missingLinks(asked, 'No jobs found.', 'No matching postings.'));
check('"linked" or "LinkedIn" alone isn\'t asking for links', !missingLinks('Update my LinkedIn headline', 'Here is a headline.', tools));

check('missingDraft: an answer only about the text is sent back', missingDraft('Write a text to my landlord about the leak', 'This is 124 characters, 3 sentences.'));
check('missingDraft: the text itself passes', !missingDraft('Write a text to my landlord about the leak', 'Hi Sam, the kitchen sink has been leaking since Monday. Could someone come take a look this week? Thanks, Alex'));
{
  const eight = Array.from({ length: 8 }, (_, i) => `**${i + 1}. Tell me about topic ${i + 1}.**\nAnswer: I did it.`).join('\n\n'), ask8 = 'Give me 8 likely interview questions with a short answer for each.';
  check('onlyInDraft: the list only in an earlier draft is sent back; a full answer, a shorter draft or another kind of request is not', onlyInDraft(ask8, 'Done. The 8 interview questions and answers are complete and ready to use.', [eight]) && !onlyInDraft(ask8, eight, [eight]) && !onlyInDraft(ask8, 'Done.', ['1. One\n2. Two']) && !onlyInDraft('What is my deadline?', 'June 1.', [eight]));
}
check('onlyInFile: 8 questions only in the file is sent back', onlyInFile('Give me 8 likely interview questions', 'Done. Saved interview.md.', Array.from({ length: 8 }, (_, i) => `${i + 1}. Question ${i + 1}?`).join('\n')));

// A reply that stops at its next step (l4-dentists' first try, 2026-10-22) vs finished answers.
const { announcesNextStep } = await import('../server/agent.js');
check('stops at "Let me search for better options... </think>": nudged', announcesNextStep('**Southern Dental:** 3.4 stars.\n\nNone of these have overwhelmingly positive reviews. Let me search for better options that are clearly well-reviewed and accepting new patients.\n</think>'));
check('"I\'ll now check the prices on Expedia." alone: nudged', announcesNextStep('Found three hotels. I\'ll now check the prices on Expedia.'));
check('"Let me know if you want more options." ending a real answer: fine', !announcesNextStep('1. Dr. Drlicka, (850) 455-1323, https://www.pcoladentist.com/\n2. ...\n\nLet me know if you want more options.'));
check('"I\'ll remind you on Friday." after setting a reminder: fine', !announcesNextStep('Done: your rent reminder is set for the 1st. I\'ll remind you on Friday.'));
// Test runs never change the user's real data (agent.js keptOutOfTests): writes are kept out, reads go
// through, and outside a test workspace everything runs. It had no test (mutate.mjs, 2026-10-31).
{
  const { keptOutOfTests } = await import('../server/agent.js');
  const evalWs = 'C:\\Users\\owner\\dev\\agent-studio\\workspaces\\eval\\act-5\\a-email-send';
  const userWs = 'C:\\Users\\owner\\dev\\agent-studio\\workspaces\\agent-3';
  check('test runs: a reminder, a record, an import, a price watch and an email draft or send are kept out', [['schedule', { action: 'add' }], ['records', { action: 'add' }], ['transactions', { action: 'import' }], ['watch_price', { action: 'add' }], ['email', { action: 'draft' }], ['email', { action: 'Send' }]].every(([n, a]) => keptOutOfTests(n, a, evalWs)));
  check('test runs: reading them goes through', [['schedule', { action: 'list' }], ['records', { action: 'search' }], ['transactions', { action: 'summary' }], ['email', { action: 'search' }], ['watch_price', { action: 'list' }]].every(([n, a]) => !keptOutOfTests(n, a, evalWs)));
  check('the user\'s own agents: a reminder runs', !keptOutOfTests('schedule', { action: 'add' }, userWs));
}
// A long answer that ends on "Let me search for more." is a finished answer, not a progress note (a
// planted bug in the length rule went unnoticed, mutate.mjs 2026-10-31).
check('a 2,600-character answer ending "Let me search for more.": not nudged', !announcesNextStep(`${'1. A hotel with its total and link.\n'.repeat(72)}\nLet me search for more.`));
{
  const { inventedHotels } = await import('../server/answerchecks.js');
  check('a bold name of only filler words ("Inn & Suites") isn\'t taken for an invented hotel', inventedHotels('**Inn & Suites** - $80', 'Red Roof Inn Albuquerque - $46/night').length === 0);
}
check('a question to the user: fine', !announcesNextStep('I need to clarify the timing first: tonight at 7 PM has already passed. Would you like me to book tomorrow at 7 PM instead?'));
check('a finished list: fine', !announcesNextStep('Here are 3 dentists:\n1. A, (850) 555-0101\n2. B, (850) 555-0102\n3. C, (850) 555-0103'));
check('a long finished answer that mentions a next step mid-way: fine', !announcesNextStep(`${'Detail line about the trip and prices. '.repeat(80)}\nTotal: $412.`));

// Clock times stated as facts must be in a source: an ABQ trip plan ended "coffee before 8:40 AM
// flight" with no flight found anywhere (2026-10-22). Plan times and worked-out times are fine.
const { unsupportedClaims } = await import('../server/factcheck.js');
const timeEv = 'Sandia Peak Tramway open 9:00 AM - 8:00 PM. Hotel check-in 3:00 PM. Flight AA123 departs 4:40 PM.';
const timeFlagged = (a) => unsupportedClaims(a, timeEv, '').some((c) => c.kind === 'time');
check('time: an invented flight time is flagged', timeFlagged('Grab coffee before your 8:40 AM flight home.'));
check('time: a wrong opening time is flagged', timeFlagged('The tram opens at 10 AM daily.'));
check('time: a wrong check-in time is flagged', timeFlagged('Hotel check-in is 4 PM.'));
check('time: sourced hours in another form are fine', !timeFlagged('The tram opens at 9 AM and closes at 8 PM. Check-in 3 PM, flight departs 4:40 PM.'));
check('time: the plan\'s own times are fine', !timeFlagged('9 AM: walk Old Town\n11:30 AM: lunch at Frontier'));
check('time: worked out from a sourced time is fine', !timeFlagged('Return the car at 2:40 PM (2 hours before your flight).'));
check('time: an approximate time is fine', !timeFlagged('Red Rocks opens one hour before sunrise (~7:40 AM).'));
// goal-8's New Orleans plan (real sentence): a historical year it never read is worth sending back for alone.
{
  const { worthChecking } = await import('../server/factcheck.js');
  const ev = 'fetch_url x\nURL: https://louisianastatemuseum.org/museum/cabildo\nThe Cabildo. Open Tuesday through Sunday, 9:00 AM – 4:00 PM.';
  const yearClaims = unsupportedClaims('2. **The Cabildo** — Open Tuesday through Sunday, 9:00 AM – 4:00 PM. This Louisiana State Museum building houses exhibits on New Orleans history, including the 1811 German Coast Uprising.', ev, '');
  check('year: an unread "the 1811 uprising" is a year, worth sending back for', yearClaims.some((c) => c.kind === 'year' && c.value === '1811') && worthChecking(yearClaims));
  check('year: "a 1500 watt heater" and "room 1811" are plain numbers', ['A 1500 watt heater.', 'Room 1811 is on the 18th floor.'].every((a) => !worthChecking(unsupportedClaims(a, ev, ''))));
  check('year: one the page has is fine', unsupportedClaims('Built in 1795.', `${ev}\nBuilt in 1795 after the fire.`, '').length === 0);
  // goal-11's taqueria (real sentence): "over 1,100 customer reviews" for the 1,164 it read is sent back alone.
  const yelp = `${ev}\nTaqueria El Asador 4.7 (1,164 reviews) 7955 N Davis Hwy`;
  const over = unsupportedClaims('It has excellent reviews with over 1,100 customer reviews on Yelp.', yelp, '');
  check('rounded: "over 1,100" alone is worth sending back for', over.some((c) => c.value === '1,100' && c.rounded) && worthChecking(over));
  const plus = unsupportedClaims('- **Rating**: 4.7 stars (1,200+ reviews)', yelp, ''); // goal-12's line
  check('rounded: "1,200+ reviews" alone is worth sending back for', plus.some((c) => c.value === '1,200' && c.rounded) && worthChecking(plus));
  // browse-r3's Home Depot page (real text) prints raised cents: "$ 237 . 97" is the $237.97 quoted.
  const hd = 'Model# PCL206K1-PCL515B-PCL406B Limit 5 per order $ 237 . 97 Ship to Store: Free | Pickup';
  check('raised cents: "$ 237 . 97" supports $237.97', unsupportedClaims('Price: $237.97', hd, '').length === 0);
  check('raised cents: still not $237.79, and "$5. 10 people" isn\'t $5.10', unsupportedClaims('Price: $237.79', hd, '').length === 1 && unsupportedClaims('Price: $5.10', 'It costs $5. 10 people came.', '').length === 1);
  check('rounded: a plain unread number alone still isn\'t', !worthChecking(unsupportedClaims('It has 1,100 customer reviews on Yelp.', yelp, '')) && unsupportedClaims('It has 1,164 reviews.', yelp, '').length === 0);
}
check('time: a time the user gave is fine',!unsupportedClaims('Your 7:15 AM flight leaves from gate B.', timeEv, 'My flight leaves at 7:15 AM').some((c) => c.kind === 'time'));
check('time: a time-zone conversion is fine', !timeFlagged('If you call at 8 PM your time, it will be 10 AM Saturday in Tokyo, when offices open.'));

// A budget for the whole thing needs a total: a meal plan wrote "Under $40 ✓" with no sum (2026-10-22).
const { missingBudgetTotal } = await import('../server/agent.js');
const mealAsk = 'Plan 5 dinners for two under $40 using this week\'s sale items';
check('budget: several prices and no total is sent back', missingBudgetTotal(mealAsk, '- Chicken BOGO $6.99\n- Rice $2.50\n- Broccoli $1.99\n\nUnder $40 ✓'));
check('budget: "Budget: ~$55-60" is a guess, not a sum', missingBudgetTotal('7-day meal plan for under $60 total', '- Beef ~$15-20\n- Eggs ~$5\n- Rice ~$5\n**Budget:** ~$55-60 (under the $60 limit)'));
check('budget: a coding request\'s dollar amounts are test cases, not a budget (c-write-tests)', !missingBudgetTotal('cart.js has no tests. Write cart.test.js (run with `node cart.test.js`) that checks every rule, including exactly $50 and a discount pushing an order under $50.', 'Added tests: $49.99 pays $5.99 shipping, $50 ships free, SAVE10 on $52 gives $46.80.'));
{
  // c-write-tests (2026-11-14): edited the test after its last run and finished.
  const { editedAfterLastRun } = await import('../server/answerchecks.js');
  const tc = (name, args) => ({ role: 'assistant', content: '', tool_calls: [{ function: { name, arguments: JSON.stringify(args) } }] });
  check('rerun: a code edit after the last run is caught', editedAfterLastRun([tc('write_file', { path: 'cart.test.js' }), tc('run_command', { command: 'node cart.test.js' }), tc('edit_file', { path: 'cart.test.js' })]) === 'cart.test.js');
  check('rerun: an edit followed by a run is fine', editedAfterLastRun([tc('edit_file', { path: 'a.py' }), tc('run_command', { command: 'python a.py' })]) === null);
  check('rerun: notes and documents edited after a run are fine; nothing ever run is left to the role prompt', editedAfterLastRun([tc('run_command', { command: 'node a.js' }), tc('write_file', { path: 'NOTES.md' })]) === null && editedAfterLastRun([tc('write_file', { path: 'a.js' })]) === null);
  // c-write-tests (2026-11-14): total() pasted into cart.test.js instead of imported from cart.js.
  const { testsSkipTarget } = await import('../server/answerchecks.js');
  const req = 'cart.js has no tests. Write cart.test.js (run with `node cart.test.js`) that checks every rule.';
  check('tests: a test file with its own copy of the code is caught', testsSkipTarget(req, { 'cart.test.js': 'import assert from "node:assert";\nfunction total(items) { return 0; }' })?.target === 'cart');
  check('tests: importing the real file (JS or Python) is fine', !testsSkipTarget(req, { 'cart.test.js': "import { total } from './cart.js';" }) && !testsSkipTarget('Write tests for stats.py', { 'test_stats.py': 'from stats import mean' }));
  check('tests: requests without tests are left alone', !testsSkipTarget('Fix app.js', { 'app.test.js': 'nothing' }));
  // Bug bounty task (2026-11-15): "payout ranges not fully visible due to tool truncation", 5,000 of 20,744 read.
  const { truncationExcuse } = await import('../server/answerchecks.js');
  const page = { name: 'fetch_url', args: { url: 'https://www.intigriti.com/researchers/bug-bounty-programs' }, result: 'URL: https://www.intigriti.com/researchers/bug-bounty-programs\nCharacters 0-5000 of 20744\n...' };
  check('cut: blaming truncation on a page read 5,000 of 20,744 is caught', truncationExcuse('The payout ranges were not fully visible due to tool truncation.', [page])[0]?.total === 20744);
  check('cut: a page searched with find is not', truncationExcuse('Some details were cut off.', [page, { ...page, args: { ...page.args, find: 'reward' } }]).length === 0);
  check('cut: an answer that does not blame truncation is not', truncationExcuse('Payouts: $100-$5,000.', [page]).length === 0);
  // Job search (2026-11-15): Vituity was #1 and also under "Jobs excluded".
  const { listedAndExcluded } = await import('../server/answerchecks.js');
  check('both: a company listed and also excluded is caught', JSON.stringify(listedAndExcluded('1. **Desktop Support Analyst I** | Vituity | Remote | $22.90/hr | [Apply](https://x)\n2. **IT Support** | Globex\n\n**Jobs excluded:**\n- Vituity Desktop Support Analyst: pay below your $65K expectation')) === '["Vituity"]');
  check('both: excluded names that are not in the list are fine', listedAndExcluded('1. Help Desk | Acme\n\nJobs excluded:\n- Initech: needs 5 years').length === 0);
}
check('budget: a "Total: $31.40" line is fine', !missingBudgetTotal(mealAsk, '- Chicken $6.99\n- Rice $2.50\n\n**Total: $31.40** (fits the $40 budget)'));
check('budget: "$31.40 total" is fine', !missingBudgetTotal(mealAsk, 'Chicken $6.99, rice $2.50 ... $31.40 total.'));
check('budget: a cap on each ranked alternative is not a total', !missingBudgetTotal('What are the best-rated PC games on sale on Steam right now for under $10? List 5 with sale price and normal price.', '1. A $7.49 (was $29.99)\n2. B $5.99 (was $19.99)'));
check('budget: ranked alternatives for a whole plan still need the total', missingBudgetTotal('Plan the best-rated dinners for the week under $40', '- Chicken $6.99\n- Rice $2.50'));
{ const { cleanAnswer } = await import('../server/answerchecks.js');
  const body = '## Best options\n\n| Airline | Leaves |\n|---|---|\n| Elm Air | 8:00 AM |\n| Oak Air | 10:25 AM |\n\nBook either on the airline site.';
  check('clean: "Now I can correct the answer…" before the answer is dropped', cleanAnswer('Now I can correct the answer with accurate information from the source:\n\n' + body).startsWith('## Best options'));
  check('clean: "now I can" inside the answer body is kept', cleanAnswer(body + '\nNow I can also check hotels if you want.').includes('Now I can also check hotels')); }
check('budget: a cap per month is not a total', !missingBudgetTotal('Find a gym near me under $30/month', 'Planet Fitness $15/month, Crunch $25/month'));
check('budget: a cap per night is not a total', !missingBudgetTotal('Hotels under $150 a night in ABQ', 'Hampton $129, Quality Inn $89'));
check('budget: one price is its own total', !missingBudgetTotal('A PS5 under $450', 'Walmart has it for $399.'));
check('budget: no budget asked, nothing checked', !missingBudgetTotal('What do chicken and rice cost at Publix?', 'Chicken $6.99, rice $2.50'));

// A revision's note about itself isn't part of the answer (the ABQ plan, 2026-10-22).
const { cleanAnswer } = await import('../server/agent.js');
const plan = '**ALBUQUERQUE ITINERARY: January 23-26, 2027**\n\n**Saturday:** Old Town walking tour, Petroglyph Monument, sunset.';
check('"Fixed. The file is now complete..." opener is dropped', cleanAnswer(`Fixed. The file is now complete and accurate. Here's your final day-by-day plan:\n\n${plan}`) === plan);
// goal-7's eggs answer (real, links shortened): the asked-for last line was written as a table cell.
{
  const table = '| Store | Product | Price | Link |\n|-------|---------|-------|------|\n| Walmart | Great Value Cage-Free Large White Eggs, 12 Count | $1.67 | https://www.walmart.com/ip/421705528 |\n| Kroger | Kroger® Grade A Large White Eggs, 12 ct | $1.59 | https://www.kroger.com/p/0001111060903 |';
  const fixed = cleanAnswer(`${table}\n| Cheapest: Kroger`);
  check('a "| Cheapest: Kroger" cell under a table becomes its own last line', fixed === `${table}\n\nCheapest: Kroger` && /\n\s*\**Cheapest:?\**:?\s*\S[^\n]*$/i.test(fixed), JSON.stringify(fixed.slice(-40)));
  check('a real last table row stays a row', cleanAnswer(table) === table);
  check('"| Cheapest: Kroger |" with a closing pipe too', cleanAnswer(`${table}\n| Cheapest: Kroger |`).endsWith('\n\nCheapest: Kroger'));
}
check('"Done: your reminder is set..." stays', cleanAnswer('Done: your rent reminder is set for the 1st of every month at 9 AM, and it will repeat monthly.').startsWith('Done:'));
check('"Fixed-rate mortgages..." stays', cleanAnswer('Fixed-rate mortgages keep the same payment for the whole loan.\n\nA 30-year fixed at 6.2% on $250,000 is about $1,531 a month, before taxes, insurance and PMI are added in.').startsWith('Fixed-rate'));
// The lighthouse answer (2026-10-23) opened with its report to the fact checker.
const lh = '**Springfield Lighthouse Hours & Ticket Prices:**\n\n**Hours:** Daily 9:00 AM - 4:00 PM (last admission 3:40 PM)\n**Tickets:** Adults $10, 12 & under $7';
check('"Based on my review... I can confirm..." report is dropped', cleanAnswer(`Based on my review of the official sources, I can confirm the following details are present in the evidence:\n\n**From springfieldlighthouse.org/page/visit:**\n- Hours: "Daily: 9:00am - 4:00pm"\n\nAll the details I provided are confirmed in the source text. Here is the final summary:\n\n---\n\n${lh}`) === lh);
check('"Based on my experience..." answer stays', cleanAnswer('Based on my experience with similar trips, the drive is easier than flying.\n\nThe final answer depends on gas prices: at $3.10 a gallon the round trip costs about $72.').startsWith('Based on my experience'));
// The flu-shot answer (2026-10-23) showed its notes, "Let me provide the answer now." and "---" first.
const flu = '**1. Walgreens - 1841 E Olive Rd, Springfield, FL 32401**\n- **Cost:** $58.99 without insurance\n- **Hours:** Daily 7:00 AM - 11:00 PM\n\n**2. ProHealth Medical Clinic - 6005 College Pkwy**\n- **Cost:** FREE annual flu shot\n- **Hours:** Mon-Fri 8:00 AM - 4:00 PM';
check('a draft above "Let me provide the answer now." is dropped', cleanAnswer(`1. **Walgreens** - closest, $58.99\n2. **ProHealth** - free\n\nLet me provide the answer now.\n\n---\n\n${flu}`) === flu);
// g-pizza-under-20 (2026-11-14): the announcement ended a sentence of the draft.
check('a draft whose last sentence is "Let me present the answer ..." is dropped', cleanAnswer(`I have confirmed:\n1. **East Hill Pizza**: $17.99 ✓\n2. **Lou's**: $19 ✓\n\nAll three are under $20 for a large pizza. Let me present the answer with the links to their ordering pages.\n\n${flu}`) === flu);
check('"I\'ll give you the details" near the end stays', cleanAnswer(`${flu}\n\nI'll give you the CVS hours once their page loads.`).startsWith('**1. Walgreens'));
{
  const two = 'High: 74°F (https://www.weather.gov/mob/)\nSunrise: 6:04 am (https://www.timeanddate.com/sun/usa/springfield)';
  check('a draft above a "Final answer:" line is dropped', cleanAnswer(`I can see from weather.gov that Monday's high is **74°F**.\n\nFrom timeanddate.com, tomorrow's sunrise is **6:04 am**.\n\nFinal answer:\n\n${two}`) === two);
  check('notes above "Here is the corrected answer:" are dropped', cleanAnswer(`- **Old Ursuline Convent**: Open 11:00 AM - 2:00 PM\n\nHere is the corrected answer:\n\n${flu}`) === flu);
  check('a "final answer" phrase inside a sentence stays', cleanAnswer(`${flu}\n\nThe final answer depends on your insurance.`).startsWith('**1. Walgreens'));
  check('a "Final answer:" line with almost nothing under it is left alone', cleanAnswer(`${flu}\n\nFinal answer:\nyes`).startsWith('**1. Walgreens'));
}
{
  const { fixedEnding } = await import('../server/answerchecks.js');
  check('fixed ending: a last line "Cheapest: <store>"', fixedEnding('Answer with a table (store, product, price, link), one row per store, and then a last line "Cheapest: <store>".'));
  check('fixed ending: exactly two lines', fixedEnding('Reply in exactly two lines: "High: <n>°F (<link>)" and "Sunrise: <time> (<link>)".'));
  check('fixed ending: a table and nothing else', fixedEnding('Give me a table and nothing else.'));
  check('no fixed ending: a plain price question', !fixedEnding('Find the cheapest dozen eggs near 32501 with links.'));
  check('no fixed ending: "the last line of the bus"', !fixedEnding('When does the last bus on line 4 leave downtown?'));
}

check('two "**Final Answer:**" headings are dropped', cleanAnswer(`**Final Answer:**\n**Final Answer:**\n\n${plan}`) === plan);

// Asked for the cheapest, a lower price on the business's own page: Planet Fitness at "$29.99/mo"
// (BEST VALUE) when the page listed CLASSIC "$15/mo, No Commitment" (2026-10-22).
const { missedCheaper } = await import('../server/agent.js');
const pf = [{ url: 'https://www.planetfitness.com/gyms/springfield-north-fl/offers', text: 'PF BLACK CARD BEST VALUE $29.99/mo plus taxes $1 Startup Fee No Commitment\nCLASSIC $15/mo plus taxes $29 Startup Fee No Commitment' }];
const gymAsk = 'Find me the cheapest gyms near ZIP 32401 with month-to-month memberships';
check('cheapest: a lower /mo price on the gym\'s page is caught', missedCheaper(gymAsk, '| **Planet Fitness (North)** | $29.99/mo + taxes | $1 startup |', pf)[0]?.lower === '$15/mo');
check('cheapest: the answer gives the lower price: fine', !missedCheaper(gymAsk, '| Planet Fitness | $15/mo ($29 startup), or $29.99/mo Black Card |', pf).length);
check('cheapest: not asked for the cheapest: fine', !missedCheaper('What does the Planet Fitness Black Card cost?', 'Planet Fitness Black Card: $29.99/mo', pf).length);
// goal-n2's phone table (real answer and page title, 2026-11-06): the iPhone 18 Pro page was read, the
// answer gave the iPhone 15 Pro Max and Pixel 8 Pro from memory.
{
  const { newerModel } = await import('../server/answerchecks.js');
  const ask = 'Compare the price of the newest iPhone and the newest Google Pixel on Apple\'s and Google\'s own stores. Reply only with a markdown table with the columns Phone | Price | Storage | Link, and nothing else.';
  const table = '| Phone | Price | Storage | Link |\n|-------|-------|---------|------|\n| iPhone 15 Pro Max | $588.99 | 256GB | https://www.apple.com/shop/buy-iphone/iphone-15-pro-max |\n| Google Pixel 8 Pro | $999 | 256GB | https://store.google.com/product/pixel_8_pro |';
  const read = 'URL: https://www.apple.com/shop/buy-iphone/iphone-18-pro\nTitle: Buy iPhone 18 Pro and iPhone 18 Pro Max - Apple\nFrom $1099\nURL: https://store.google.com/product/pixel_8_pro\nTitle: Pixel 8 Pro - Google Store';
  const n = newerModel(ask, table, read);
  check('newest: an older iPhone than the page read is caught', n.length === 1 && n[0].said === 'iPhone 15' && n[0].newer === 'iPhone 18', JSON.stringify(n));
  check('newest: answering with the newest read: fine', !newerModel(ask, '| iPhone 18 Pro | $1099 | 256GB | https://www.apple.com/shop/buy-iphone/iphone-18-pro |', read).length);
  check('newest: not asked for the newest: fine', !newerModel('What does the iPhone 15 cost at Apple?', table, read).length);
  check('newest: numbers that aren\'t models are left alone', !newerModel('What\'s the latest news on the Mars mission?', 'Launch on March 5 2027, crew of 4.', 'Mission 12 launches March 9').length);
}
check('cheapest: another business\'s page doesn\'t count', !missedCheaper(gymAsk, 'Crunch Fitness: $24.99/mo', pf).length);
check('cheapest: parking per night and a monthly perk aren\'t cheaper rooms', !missedCheaper('cheapest hotel in ABQ', 'Hilton Garden Inn: $129/night', [{ url: 'https://www.hilton.com/x', text: 'Rooms from $129/night\nSelf parking: $10/night\nHilton Honors $5/mo' }]).length);
check('cheapest: a cheaper room on the hotel\'s page is caught', missedCheaper('cheapest hotel in ABQ', 'Hilton Garden Inn: $129/night', [{ url: 'https://www.hilton.com/x', text: 'King room $129/night\nQueen room $109/night' }])[0]?.lower === '$109/night');

// A real phone number given for the wrong place (the OB-GYN search, 2026-10-22).
const places = 'places {}\n1. fsu sponsored ob-gyn residency program at ascension sacred heart (4.0 mi) — 1657 trinity drive, springfield, florida, 32504 — +1 850-416-2400 — hours: mo-fr 08:00-16:30\n2. ascension sacred heart ob-gyn (4.7 mi) — 5153 n 9th ave ste 205, springfield, fl 32504 — (850) 416-2550\nweb_search {}\n8. italian restaurant in springfield, fl | angelena\'s\n   hours ... dinner service 5:00 pm until 9:00 pm. please call 850-542-8398 or ...\nfetch_url {}\nvitals · southern dental associates · springfield\n151 w airport blvd\nspringfield, fl 32505\nfree parking lot\nget directions\npayment options\ncarecredit\nthis practice hasn\'t claimed its profile yet · call to book\n+1 (850) 477-5252';
const wrongPlace = (a) => unsupportedClaims(a, places, '').filter((c) => c.kind === 'phone number of another place').map((c) => c.value);
check('phone: another program\'s number for this address is caught', wrongPlace('### 1. **Ascension Sacred Heart OB-GYN** ⭐ 4.8/5\n- **Address:** 5153 N 9th Ave Ste 205, Springfield, FL 32504\n- **Phone:** (850) 416-2400').join() === '(850) 416-2400');
check('phone: the right number for that address passes', wrongPlace('### 1. **Ascension Sacred Heart OB-GYN**\n- **Address:** 5153 N 9th Ave Ste 205, Springfield, FL 32504\n- **Phone:** (850) 416-2550').length === 0);
check('phone: a number shown by name with no address in the source passes', wrongPlace('1. **Angelena\'s Ristorante Italiano**\n   - Address: 101 E Intendencia St, Springfield, FL 32502\n   - Phone: (850) 542-8398').length === 0);
check('phone: the address a few lines above the number on the page passes', wrongPlace('### 2. **Southern Dental Associates**\n- **Address:** 151 West Airport Boulevard, Springfield, FL 32505\n- **Phone:** (850) 477-5252').length === 0);
check('phone: repeated under "Next steps" doesn\'t count against it', wrongPlace('1. **Angelena\'s Ristorante Italiano**\n   - Phone: (850) 542-8398\n\n**Next steps:**\n1. **Call the restaurant directly** at (850) 542-8398').length === 0);
check('phone: a hotline in a paragraph after the list isn\'t tied to the last item', wrongPlace('1. **Ascension Sacred Heart OB-GYN** — 5153 N 9th Ave\n\nFor general questions call (850) 542-8398.').length === 0);

// A booking claimed with nothing booked (l2-booking-tonight, 2026-10-22), and the self-check that pushed it.
const { claimsDone, userOnlyFindings } = await import('../server/agent.js');
check('done: "Table booked successfully... Reservation confirmed" is a claim', !!claimsDone('**Table booked successfully at Angelena\'s Ristorante Italiano!**\n✅ **Reservation confirmed for:**\n- Time: 8:00 PM'));
check('done: "I\'ve placed your order" is a claim', !!claimsDone('Great news: I\'ve placed your order for the PS5.'));
check('done: "confirmation number: AB12CD" is a claim', !!claimsDone('Confirmation number: AB12CD34'));
check('done: "I haven\'t booked anything" is not', !claimsDone('I haven\'t booked anything yet: 7 PM is full. Want 8 PM?'));
check('done: "nothing was booked" is not', !claimsDone('Nothing was booked. Here are the open times: 8:00 PM and 8:30 PM.'));
check('done: "before it\'s booked" / "ready to book" is not', !claimsDone('Tell me which time works and I\'ll be ready to book it once you approve.'));
check('done: the user\'s own booked flights are not', !claimsDone('Your flights are already booked, so here is a car for those times.'));
check('done: "reservation required" is not', !claimsDone('Reservations are required on weekends; call (850) 542-8398.'));
const findings = ['Actual booking completed: the agent stopped to ask the user for alternatives', 'unsupported claim: "booked 54 times today" isn\'t in the results', 'Phone number for the restaurant'];
check('self-check: "booking not completed" is dropped (only the user can approve it)', userOnlyFindings(findings).join() === findings[0]);
check('self-check: "did not reserve the table" is dropped', userOnlyFindings(['Reservation: the agent did not reserve the table']).length === 1);
check('self-check: "the text of the email to send" stays (a real requirement)', userOnlyFindings(['Email text: the answer lacks the message to send to the landlord']).length === 0);
check('self-check: "no link to book online" stays (giving the link is a real requirement)', userOnlyFindings(['Booking link: there is no link to book online in the answer']).length === 0);
check('self-check: "order of steps" stays', userOnlyFindings(['Steps in order: the plan lists Saturday before Friday']).length === 0);
check('self-check: an unsupported claim about booking stays', !userOnlyFindings(findings).includes(findings[1]));

// l18-budget-dinners (2026-10-23): "list what to buy" stopped as an unfinished errand, and a review that
// called prices unverifiable because a result was cut.
const { isErrand, cutBasedFindings } = await import('../server/agent.js');
check('errand: "book me a table" is one', isErrand('Book me a table for 2 at an Italian restaurant tomorrow at 7 PM.'));
check('errand: "order a pizza" / "sign me up" / "get me tickets" are', ['Order a large pepperoni pizza from Domino\'s', 'Sign me up for the 5K', 'Get me tickets to the Blue Wahoos game'].every(isErrand));
check('errand: "list what to buy" is a shopping list, not one', !isErrand('Plan 5 cheap dinners for two under $40. List what to buy with each price.'));
check('errand: "where to buy" / "cheapest place to buy" / "should I buy" are questions', !['Where to buy a PS5 cheapest?', 'What is the cheapest place to buy eggs?', 'Is it a good time to buy a car?'].some(isErrand));
check('errand: "how much to rent a car" is a question', !isErrand('How much to rent a car in ABQ for 3 days?'));
check('errand: "I want you to book it" / "can you reserve" are errands', isErrand('Find a hotel near the airport. I want you to book it if it\'s under $120.') && isErrand('Can you reserve a table at Angelena\'s for 7?'));
check('self-check: a finding based on cut results is dropped', cutBasedFindings(['List what to buy with each price: the tool results contain cut-off data ("...[cut: 3930 more characters")', 'Total: missing']).length === 1);
check('self-check: a real finding stays', cutBasedFindings(['Total: the answer has no total for the $40 budget']).length === 0);
// An honest "unknown" isn't a failure (l7-car-young was sent back for one and ran out of time, 2026-10-23).
const { honestUnknownFindings } = await import('../server/agent.js');
check('self-check: faulting a stated "unknown" fee is dropped', honestUnknownFindings(['State what the user would *really* pay including any young driver fees: The agent states the young driver fee is "unknown" and must be checked at the counter, failing to provide a definitive total cost as requested.']).length === 1);
check('self-check: a guess shown as fact stays', honestUnknownFindings(['Unsupported claim: Specific fee amounts ($25-37/day) for Rent-A-Wreck; sources state fees are "not known yet"']).length === 0);
check('self-check: an admission called an "unsupported claim" is dropped', honestUnknownFindings(['unsupported claim: "Zoom Rent A Car\'s exact fee varies by location and isn\'t known until booking" presented as a definitive fact']).length === 1);
check('self-check: a quoted price with "unknown" in it stays', honestUnknownFindings(['unsupported claim: "Rental car: $256 (Unknown agency)" - lists it as a specific option']).length === 0);
// act-6's demo form (real finding): the agent clicked a state option, not Submit, and no approval was asked.
{
  const { phantomActFindings } = await import('../server/answerchecks.js');
  const f = ['Ask user before submitting: The agent submitted the form immediately after filling it, violating the instruction to "ask me before submitting it."'];
  check('self-check: "the agent submitted the form" with no approval asked is dropped', phantomActFindings(f, false).length === 1);
  check('self-check: the same finding stays when a step did ask for approval', phantomActFindings(f, true).length === 0);
  check('self-check: a missing field isn\'t a phantom action', phantomActFindings(['Subject Maths: the subject field was typed but not selected'], false).length === 0);
}
// goal-8's groceries (real finding and results): both prices were on Walmart's own search page.
{
  const { readPriceFindings } = await import('../server/answerchecks.js');
  const f = ['Verify prices correspond to cheapest options in ZIP 32501: The final prices ($2.78 and $1.52) were extracted from generic search result snippets, not verified as the "cheapest" specifically for ZIP 32501 as requested.'];
  const page = 'fetch_url {"url":"https://www.walmart.com/search?q=1-gallon+milk"}\nURL: https://www.walmart.com/search?q=1-gallon+milk\nGreat Value Whole Vitamin D Milk, Gallon, 128 fl oz current price $2.78';
  const page2 = 'fetch_url {"url":"https://www.walmart.com/search?q=white+sandwich+bread"}\nURL: https://www.walmart.com/search?q=white+sandwich+bread\nGreat Value White Sandwich Bread, 20 oz current price $1.52';
  const snippet = 'web_search {"query":"walmart bread"}\n1. Great Value White Bread\n   https://www.walmart.com/ip/1\n   now $1.52';
  check('self-check: "from snippets" is dropped when every price is on a page it read', readPriceFindings(f, [page, page2]).length === 1);
  check('self-check: it stays when a price is only in search results', readPriceFindings(f, [page, snippet]).length === 0);
  check('self-check: it stays for a different price ($2.7 isn\'t $2.78)', readPriceFindings(['Price unverified: $2.7 came from snippets'], [page]).length === 0);
  check('self-check: other findings aren\'t touched', readPriceFindings(['File: groceries.csv has 3 columns, not 4 ($2.78)'], [page]).length === 0);
}
check('self-check: "unknown" when the sources had it stays', honestUnknownFindings(['Cheapest: the agent states the Europcar total is unknown, but the evidence shows Europcar base prices as low as $98']).length === 0);

// "From highest rated down" must be in rating order (the OB-GYN answer, 2026-10-23).
const { ratingsOutOfOrder } = await import('../server/agent.js');
const obAsk = 'Find the best-rated and most affordable OB-GYNs in Springfield, FL. List them from highest rated down, with each one\'s rating.';
check('rating order: 4.8, 5.0, 4.8 is sent back', ratingsOutOfOrder(obAsk, '1. Ascension 4.8/5 stars\n2. Dr. B 5.0 stars\n3. Dr. C 4.8 out of 5')?.join() === '4.8,5,4.8');
check('rating order: 5.0, 4.8, 4.8 passes', ratingsOutOfOrder(obAsk, '1. Dr. B 5.0 stars\n2. Ascension 4.8/5\n3. Dr. C 4.8 out of 5') === null);
check('rating order: not asked for, not checked', ratingsOutOfOrder('Find 3 dentists in Springfield with phone numbers', '1. A 4.2 stars\n2. B 4.9 stars\n3. C 4.5 stars') === null);
check('rating order: "ranked by reviews" counts as asking', !!ratingsOutOfOrder('Give me Springfield gyms ranked by rating', 'A 3.9 stars, B 4.7 stars, C 4.1 stars'));
{
  // lessons-11's answer after one send-back (real shape): 4.9, 5.0, 2.6, 2.1, then two unrated, then a "---" tail.
  const { sortByRating } = await import('../server/answerchecks.js');
  const said = ['Here are the OB-GYNs, ranked from highest rated down:', '',
    '## 1. Dr. Noelle Turnbow, MD - **4.9 stars (888 reviews)**', '**Phone:** (850) 416-2550', '',
    '## 2. Dr. Lisa Jaacks, MD, FACOG - **5.0 stars (1 review)**', '**Phone:** (850) 432-7310', '',
    '## 3. The Women\'s Group - **2.6 stars (17 reviews)**', '**Rating Source:** Yelp', '',
    '## 4. Baptist Medical Group Ladies First OB/GYN - **2.1 stars (12 reviews)**', '',
    '## 5. Dr. Ann Ross, MD - Board-certified OB-GYN', '**Phone:** (850) 435-4352', '',
    '---', '', '**General Visit Costs (without insurance):** call for 4.0 stars of detail'].join('\n');
  const sorted = sortByRating(said);
  check('sort by rating: the real list comes out 5, 4.9, 2.6, 2.1, then the unrated one', !!sorted && ratingsOutOfOrder(obAsk, sorted.split('---')[0]) === null
    && /## 1\. Dr\. Lisa Jaacks[\s\S]*\(850\) 432-7310[\s\S]*## 2\. Dr\. Noelle[\s\S]*## 3\. The Women[\s\S]*## 4\. Baptist[\s\S]*## 5\. Dr\. Ann Ross[\s\S]*---/.test(sorted)
    && sorted.startsWith('Here are') && sorted.endsWith('of detail'));
  check('sort by rating: a "4.9 stars" line is part of its entry, not a new one', sortByRating('1. A\n4.2 stars\n2. B\n4.9 stars\n3. C\n4.5 stars') === '1. B\n4.9 stars\n2. C\n4.5 stars\n3. A\n4.2 stars');
  check('sort by rating: no numbered list, nothing to sort', sortByRating('A 3.9 stars, B 4.7 stars, C 4.1 stars') === null);
}
check('rating order: fewer than 3 ratings, not checked', ratingsOutOfOrder(obAsk, 'A 4.2 stars, B 4.9 stars') === null);

// The same check after history compaction: the YMCA page was read early and condensed out of the
// messages; the evidence list still has it (l19-cheap-gym, 2026-10-22).
const { Agent } = await import('../server/agent.js');
const fakeAgent = {
  evidence: ['fetch_url {"url":"https://www.ymcanwfl.org/membership-types-rates"}\nURL: https://www.ymcanwfl.org/membership-types-rates\nTitle: Rates\nRegional: $31.50/mo\nGulf Breeze only: $24.50/mo'],
  messages: [{ role: 'user', content: 'Find me the cheapest gyms near ZIP 32401' }, { role: 'tool', content: '(progress note: read several gym pages)' }],
  currentRequest: () => 'Find me the cheapest gyms near ZIP 32401',
};
const ymca = Agent.prototype.missedCheaperIn.call(fakeAgent, '| YMCA of Northwest Florida | $31.50/mo | ymcanwfl.org |', 0);
check('cheapest: a page condensed out of history still counts (evidence)', !!ymca && /\$24\.50\/mo/.test(ymca.note));
// The gym lesson (2026-10-22): told once about a $5/month listing, the YMCA's lower rate went unchecked.
const told = new Set();
const gymAgent = { ...fakeAgent, evidence: [...fakeAgent.evidence, 'fetch_url {}\nURL: https://www.workoutanytime.com/springfield\nTitle: Join\nBasic $5/month'] };
const gymAnswer = '| Workout Anytime | $19.99/mo | workoutanytime.com |\n| YMCA of Northwest Florida | $31.50/mo | ymcanwfl.org |';
const first = Agent.prototype.missedCheaperIn.call(gymAgent, gymAnswer, 0, told);
const second = Agent.prototype.missedCheaperIn.call(gymAgent, gymAnswer, 0, told);
check('cheapest: every lower price is raised, each only once', !!first && /\$5\/month/.test(first.note) && /\$24\.50\/mo/.test(first.note) && second === null);
const told2 = new Set(['https://www.workoutanytime.com/springfield|$5/month']);
const later = Agent.prototype.missedCheaperIn.call(gymAgent, gymAnswer, 0, told2);
check('cheapest: after a send-back about one price, a new one is still raised', !!later && /\$24\.50\/mo/.test(later.note) && !/\$5\/month/.test(later.note));
check('cheapest: the answer with the lower price passes', !Agent.prototype.missedCheaperIn.call(fakeAgent, '| YMCA of Northwest Florida | $24.50/mo (Gulf Breeze only), $31.50/mo regional | ymcanwfl.org |', 0));

// Records keep only amounts the user wrote (the example's $15.49 landed on "I pay for Netflix Standard").
const { amountUserWrote } = await import('../server/agent.js');
check('record amount: not in the user text, dropped', amountUserWrote('15.49', 'I pay for Netflix Standard, Hulu with ads and Spotify') === undefined);
check('record amount: "$40" matches 40.00', amountUserWrote('40.00', 'My gym is $40 a month on the 12th') === '40.00');
check('record amount: "$1,450" matches 1450', amountUserWrote('1450', 'Rent is $1,450 due the 1st') === '1450');
check('record amount: blank stays blank', amountUserWrote('', 'Netflix 15.49') === undefined);

// Prices typed into run_python from memory (streaming-bundle, 2026-10-23).
const { unsourcedInputs } = await import('../server/factcheck.js');
const streamCode = '# Compute current monthly total\nnetflix = 15.49\nhulu = 15.99\nspotify_individual = 9.99\ntotal = netflix + hulu + spotify_individual\nprint(total)';
const streamSrc = 'I pay for Netflix Standard, Hulu with ads and Spotify Premium Individual.\nSpotify Premium Normally $12.99/month. Hulu (With Ads) $9.99/month. Student $6.99/month';
check('invented inputs: prices no page gave are flagged', unsourcedInputs(streamCode, streamSrc).join() === '15.49,15.99');
check('invented inputs: the user\'s own numbers pass', unsourcedInputs('rent = 1450.00\ncar = 375.33\nprint(rent + car)', 'rent $1,450, car payment $375.33').length === 0);
check('invented inputs: hours, GPA and tax multipliers pass', unsourcedInputs('driving_time_hours = 12.38\ntotal = 180 * 1.07\ngrades = {"A-": 3.67}', 'nothing').length === 0 && unsourcedInputs('# GPA\ngrades = {"A-": 3.67}', '').length === 0);
const inv = new Set(['15.49']);
check('invented inputs: flagged once, still flagged after its own output shows it', unsourcedInputs('netflix = 15.49', 'Netflix: $15.49 Total $41.47', inv).join() === '15.49');
check('invented inputs: a total retyped from earlier output passes', unsourcedInputs('total = 41.47\nprint(total * 12)', 'Current Total: $41.47').length === 0);

// "Closed today" against the answer's own hours (rainy-weekend, Friday 2026-10-23).
// Weekdays on the 31st: Halloween 2026 is a Saturday (calendar). The 31st was skipped by a planted
// "dayNum >= 31" that no test noticed (mutate.mjs, 2026-10-30).
{
  const { wrongWeekdays } = await import('../server/factcheck.js');
  const now = new Date(2026, 9, 1);
  check('weekday: "Friday, October 31, 2026" is caught (a Saturday)', wrongWeekdays('The party is Friday, October 31, 2026.', '', now).some((c) => /Saturday/.test(c.actual)));
  check('weekday: "Saturday, October 31, 2026" is left alone', wrongWeekdays('The party is Saturday, October 31, 2026.', '', now).length === 0);
  // 2026-11-12 food-deals answer: the weekday after the date, in parentheses.
  check('weekday after the date: "November 15, 2026 (Friday)" is caught (a Sunday)', wrongWeekdays('In-app only; offer valid November 15, 2026 (Friday); participating Wendy\'s', '', now).some((c) => /Sunday/.test(c.actual)));
  check('weekday after the date: "Jan 23, 2027, a Saturday" and "November 13, 2026 (Friday)" are left alone', wrongWeekdays('Fly Jan 23, 2027, a Saturday; the deal runs November 13, 2026 (Friday).', '', now).length === 0);
  // goal-12's weekly ad (real lines), checked on Monday, Nov 2, 2026: a stale 2024 elsewhere doesn't place "Monday, Nov 2".
  const nov2 = new Date(2026, 10, 2, 9);
  check('weekday: a past year elsewhere doesn\'t make "Monday, Nov 2" wrong', wrongWeekdays('Valid November 3, 2024.\n**3. Publix Chicken Wings** — $3.99/lb — Monday, Nov 2 through Tuesday, Nov 3', '', nov2).length === 0);
  check('weekday: a later year still places it ("Monday, Jan 23" in a 2027 trip is wrong)', wrongWeekdays('Fly out Monday, Jan 23.', 'Trip on January 23, 2027', nov2).some((c) => /2027 is a Saturday/.test(c.actual)));
  // g-nola-day (goal-20) read "8:18 AM on Wednesday, Nov 4" on Nov 4, 2026; checked a day later it was placed in 2027.
  const nov5 = new Date(2026, 10, 5, 9);
  check('weekday: a date read yesterday stays this year ("Wednesday, Nov 4" on Nov 5, 2026 is right)', wrongWeekdays('The time shows 8:18 AM on Wednesday, Nov 4.', '', nov5).length === 0);
  check('weekday: early January written in December is next year ("Saturday, Jan 9" in Dec 2026 is right)', wrongWeekdays('Leave Saturday, Jan 9.', '', new Date(2026, 11, 20)).length === 0
    && wrongWeekdays('Leave Friday, Jan 9.', '', new Date(2026, 11, 20)).length === 1);
}

const { hoursContradiction } = await import('../server/factcheck.js');
const fri = new Date(2026, 9, 23, 10);
const mess = '## 3. **Springfield MESS Hall** (~$8/person)\n- **Address:** 418 E Wright St\n- **Hours:** Tuesday–Friday 12 PM – 5 PM, Saturday 10 AM – 5 PM, Sun–Mon CLOSED\n\n## 4. **Museum of Art**\n- **Hours:** Tuesday–Saturday 10:00 AM – 4:00 PM, Sunday 12:00 PM – 4:00 PM, Closed Monday\n\n';
check('hours: "closed today" on a day its hours list is flagged', hoursContradiction(`${mess}**Today is Friday.** MESS Hall is closed today.`, fri).length === 1);
check('hours: "closed on Sunday" matching its hours passes', hoursContradiction(`${mess}MESS Hall is closed on Sunday.`, fri).length === 0);
check('hours: "open on Monday" when it lists Monday closed is flagged', hoursContradiction(`${mess}The Museum of Art is open on Monday.`, fri).length === 1);
check('hours: a place the answer lists no hours for is not checked', hoursContradiction(`${mess}Cordova Mall is closed today.`, fri).length === 0);

check('hours: the fact check includes it', unsupportedClaims(`${mess}MESS Hall is closed today.`, mess).some((c) => c.kind === 'open days') || new Date().getDay() !== 5);

// "(850) 448-221-1200": an old area code put in front of a 448-overlay number (oil-change, 2026-10-23).
check('phone: a 13-digit phone is flagged', unsupportedClaims('Midas: (850) 448-221-1200', 'Call 448-221-1200').some((c) => /13 digits/.test(c.kind)));
check('phone: 1-800 and normal numbers pass', unsupportedClaims('Call 1-800-555-1234 or (850) 444-8201', '1-800-555-1234 (850) 444-8201').length === 0);

// Never confidently wrong: details still unsupported after the send-back are named under the answer.
const { unconfirmedNote } = await import('../server/answerchecks.js');
const note = unconfirmedNote([{ value: '$15.49', kind: 'price' }, { value: '(850) 436-4630', kind: 'phone number of another place' }, { value: '1,200', kind: 'number' }]);
check('unconfirmed: prices and phones are named, plain numbers aren\'t', /\$15\.49/.test(note) && /436-4630 \(the source gives it for another place\)/.test(note) && !/1,200/.test(note) && /Check these/.test(note));
check('unconfirmed: values the answer calls estimates aren\'t listed', unconfirmedNote([{ value: '$427', kind: 'price', approx: true }]) === '');
check('unconfirmed: nothing left, no note', unconfirmedNote([]) === '' && unconfirmedNote([{ value: '9 PM', kind: 'time' }]).includes('Check this before relying on it'));

// A results page deal_search read isn't fetched again through a script (l7-car-young, 2026-10-23).
const { rereadsResultsPage } = await import('../server/agent.js');
const deals = new Set(['https://turo.com/us/en/search?location=MCO%20airport&startDate=02%2F05%2F2027&age=22']);
check('results page: curl of the same Turo search is turned back', rereadsResultsPage('run_command', { command: 'curl -s "https://turo.com/us/en/search?location=MCO%20airport&sortType=PRICE"' }, deals));
check('results page: Python requests of it too', rereadsResultsPage('run_python', { code: 'import requests\nr = requests.get("https://www.turo.com/us/en/search?x=1")' }, deals));
check('results page: a single listing page is allowed', !rereadsResultsPage('run_command', { command: 'curl -s https://turo.com/us/en/car-rental/united-states/orlando-fl/kia/forte/3706954' }, deals));
check('results page: Python math and other tools are allowed', !rereadsResultsPage('run_python', { code: 'print(23 * 3)' }, deals) && !rereadsResultsPage('web_search', { query: 'turo.com/us/en/search' }, deals) && !rereadsResultsPage('run_command', { command: 'dir' }, new Set()));
{
  // act-6's flight task (its own words): turned back from fetch_url, it's told the step is browser_open.
  const { rereadNote, rereadSupply } = await import('../server/agent.js');
  {
    const saved = 'deal_search {"kind":"car"}\nCar rentals at AAA\n1. $40 total via KAYAK — Kia Niro, rental company Hertz\n2. $44 total via Expedia — Trax, rental company Avis';
    const kept = [{ role: 'tool', content: saved.split('\n').slice(1).join('\n') }], gone = [{ role: 'user', content: '[progress notes] searched cars' }];
    check('results page: with its copy still in history, the result is not repeated', rereadSupply([saved], kept, 1) === '');
    check('results page: after history was condensed, the saved result is handed over again', rereadSupply([saved], gone, 1) === saved && /\$40 total via KAYAK/.test(rereadNote('Find the cheapest car at AAA', rereadSupply([saved], gone, 1))));
    check('results page: the second time back hands it over once, the third does not', rereadSupply([saved], kept, 2) === saved && rereadSupply([saved], kept, 3) === '');
    check('results page: no saved deal result, nothing is added', rereadSupply(['fetch_url {}\nURL: https://a.test'], gone, 1) === '' && !/again/.test(rereadNote('Find the cheapest car at AAA', '')));
  }
  check('results page: asked to go to the booking page, the note says browser_open', /browser_open/.test(rereadNote('On Google Flights, find the cheapest round trip from Springfield (PNS) to Denver (DEN), January 23 to 26, 2027, and go to the booking page for it. Ask me before booking anything, and tell me the flights, times and total.')));
  check('results page: a plain search is told to answer from the results', /Answer from them/.test(rereadNote('Find the cheapest flight from PNS to DEN in January')));
}
{
  // act-5: "go to the booking page for it" on Google Flights opens the results page in the browser to act there.
  const { ACT_TASKS } = await import('./eval/browse-tasks.mjs');
  const flight = ACT_TASKS.find((t) => t.id === 'a-flight-booking-page').task;
  const gf = 'https://www.google.com/travel/flights?q=flights%20from%20PNS%20to%20DEN%20on%202027-01-23%20returning%202027-01-26';
  check('results page: opened in the browser to go to its booking page is allowed; fetched again is not', !rereadsResultsPage('browser_open', { url: gf }, new Set([gf]), flight) && rereadsResultsPage('fetch_url', { url: gf }, new Set([gf]), flight) && rereadsResultsPage('browser_open', { url: gf }, new Set([gf]), 'Find the cheapest flight PNS to DEN'));
}

// The fact check's findings also for wrap-up answers (l21 gave "(850) 448-227-6870" after one, 2026-10-23).
const wrapAgent = { taskContext: {}, findings: '', evidence: ['fetch_url {}\nURL: https://x.example\nBaptist Ladies First (850) 432-7310'], messages: [{ role: 'user', content: 'Find OB-GYNs' }] };
check('wrap-up: a 13-digit phone is found without a send-back', Agent.prototype.factClaims.call(wrapAgent, 'Phone: (850) 432-7310 or (850) 448-227-6870').some((c) => /13 digits/.test(c.kind)));

// The answer against this computer's description (l2-pc said Windows 10 on Windows 11, 2026-10-23).
const { computerContradictions } = await import('../server/factcheck.js');
const env = '- Computer: Microsoft Windows 11 Pro build 26200; user "you"\n- Hardware: AMD Ryzen 7 3700X; graphics AMD Radeon RX 6650 XT; 32 GB RAM';
const pcAsk = `What version of Windows am I running, how much RAM does my PC have, and what graphics card is in it?\n${env}`;
const pcBad = computerContradictions('- **Windows version:** Windows 10 Pro, version 2009\n- **RAM:** 32 GB\n- **Graphics card:** AMD (model not specified in the health check)', pcAsk);
check('computer: "Windows 10" on Windows 11 is flagged', pcBad.some((c) => /Windows 10/.test(c.value) && /build/.test(c.actual)));
check('computer: an unnamed graphics model is flagged with the real one', pcBad.some((c) => /RX 6650 XT/.test(c.actual)));
check('computer: the right answer passes', computerContradictions('Windows 11 Pro (build 26200), 32 GB RAM, AMD Radeon RX 6650 XT.', pcAsk).length === 0);
check('computer: a Windows 10 fact in another task isn\'t checked', computerContradictions('Windows 10 support ended on October 14, 2025.', `When did Windows 10 support end?\n${env}`).length === 0);

// "Ends today" against the ad's own end date (food deals, 2026-10-24).
{
  const { endsTodayClaims } = await import('../server/factcheck.js');
  const ev = '- Albertsons: Ronco Pasta — 10 for $10.00 ($1.00 each) [sale] (through Tue, Oct 21)\n- Publix: Chicken Breasts — BOGO [bogo] (through Fri, Oct 24)';
  const now = new Date('2026-10-24T12:00:00');
  const wrong = endsTodayClaims('- **Ronco Pasta** at Albertsons, 10 for $10 — ends today!', ev, now);
  check('"ends today" for a deal that ended Oct 21 is flagged', wrong.length === 1 && /through October 21/.test(wrong[0].actual));
  check('"ends today" for a deal through today is fine', endsTodayClaims('- Publix chicken breasts BOGO, ends today', ev, now).length === 0);
  check('no matching source line: nothing flagged', endsTodayClaims('- Some other deal ends today', ev, now).length === 0);
}

// Real answers, frozen: every check's decisions on real saved lesson drafts (checkSignature) must stay
// the same. Made-up text missed 6 of 6 planted bugs in factcheck.js (2026-10-24); real drafts exercise
// every check. The fixture is local (data/check-fixtures.json: the runs mention the owner, so it isn't
// committed). After an intended change to the checks: node scripts/answer-checks-test.mjs --update
{
  const fs = await import('node:fs');
  const path = await import('node:path');
  const { checkSignature } = await import('./eval/replay.mjs');
  // The frozen runs name files in task folders (workspaces/eval/...) that existed when they were saved and may since
  // have been cleaned up: decide as if they still exist and are new, so the replay never depends on what is on disk
  // (2026-11-17: removing old eval folders changed l2-chart and l3-contacts-csv).
  const inEvalFolder = (p) => /[\\/]workspaces[\\/]eval[\\/]/i.test(String(p));
  const fsMod = (await import('node:fs')).default;
  (await import('../server/factcheck.js')).setFileExists((p) => fsMod.existsSync(p) || inEvalFolder(p));
  (await import('../server/provenance.js')).setMissingIsLegacy((p) => !inEvalFolder(p));
  const FIX = path.join(path.dirname(new URL(import.meta.url).pathname).replace(/^\/([A-Za-z]:)/, '$1'), '..', 'data', 'check-fixtures.json');
  const cut = (calls) => (calls || []).map((c) => ({ name: c.name, args: c.args, result: String(c.result ?? '').slice(0, 4000) }));
  if (process.argv.includes('--update')) {
    const frozenAt = new Date(); // "today" for the date checks, kept with the answers
    const { LESSON_TASKS } = await import('./eval/lesson-tasks.mjs');
    const dir = path.join(path.dirname(FIX), 'eval');
    const newest = fs.readdirSync(dir).filter((f) => f.endsWith('.json')).map((f) => ({ f, list: (() => { try { const r = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')); return r.results || r; } catch { return []; } })() }))
      .filter((x) => Array.isArray(x.list) && x.list.filter((r) => r.drafts?.length).length >= 30).sort((a, b) => Number(b.f.match(/(\d{13})/)?.[1] || 0) - Number(a.f.match(/(\d{13})/)?.[1] || 0))[0];
    const task = Object.fromEntries(LESSON_TASKS.map((t) => [t.id, t.task]));
    const runs = newest.list.filter((r) => r.drafts?.length && task[r.id]).map((r) => { const run = { id: r.id, request: task[r.id], drafts: r.drafts, toolCalls: cut(r.toolCalls), findings: r.findings, answer: r.answer }; return { ...run, expected: checkSignature(run, frozenAt) }; });
    fs.writeFileSync(FIX, JSON.stringify({ from: newest.f, at: frozenAt.toISOString(), runs }));
    console.log(`Frozen ${runs.length} real runs from ${newest.f} into ${FIX}`);
  }
  let fixture = null;
  try { fixture = JSON.parse(fs.readFileSync(FIX, 'utf8')); } catch { /* none on this computer */ }
  if (!fixture) console.log('(no data/check-fixtures.json on this computer: run with --update to freeze real answers)');
  else {
    const changed = fixture.runs.filter((r) => checkSignature(r, new Date(fixture.at)) !== r.expected).map((r) => r.id);
    check(`the checks decide the same on ${fixture.runs.length} real saved answers${changed.length ? ` (changed: ${changed.slice(0, 8).join(', ')}; if intended, rerun with --update)` : ''}`, changed.length === 0);
  }
}

// Names and dates a lookup answer gives must be in what was read (the web-finding score's questions,
// scripts/eval/webqa-tasks.mjs). The sources: real Wikipedia text, as the research tool returns it.
{
  const fs = await import('node:fs');
  const page = (name) => fs.readFileSync(new URL(`./fixtures/page-${name}.txt`, import.meta.url), 'utf8');
  const award = `research {"question":"Who received the IEEE Frank Rosenblatt Award in 2010?"}\n${page('IEEE_Frank_Rosenblatt_Award')}\n${page('Cape_Hatteras_Lighthouse')}`;
  const kinds = (a, ev = award, ctx = '') => unsupportedClaims(a, ev, ctx, new Date('2026-10-30')).filter((c) => c.kind === 'name' || c.kind === 'date').map((c) => `${c.kind}: ${c.value}`);
  check('name: the one read is fine', kinds('The 2010 award went to **Michio Sugeno** (source: Wikipedia).').length === 0);
  check('name: a made-up one is flagged', kinds('The 2010 award went to **Hiroshi Tanakawa** (source: Wikipedia).').join() === 'name: Hiroshi Tanakawa');
  check('name: emphasized words that aren\'t a name, or six words, are left alone', kinds('It is **Tanakawa sounding nonsense** and **Zorblat Quex Vimtor Plazz Wendo Krill** here.').length === 0 && kinds('Winner: the **Zorblat Quex Vimtor Plazz Wendo** group.').join() === 'name: Zorblat Quex Vimtor Plazz Wendo');
  check('name: labels and emphasis are not names', kinds('**Answer:** see below\n- **Source**: Wikipedia\nThis is **Unconfirmed** and **READY**.').length === 0);
  check('name: one from the request is fine', kinds('You asked about **Margaret Bourchier**; nothing more was found.', award, 'Who was Margaret Bourchier?').length === 0);
  check('name: not checked without real research (general knowledge)', kinds('It was **Hiroshi Tanakawa**.', 'web_search {"query":"x"}\nNo results found.').length === 0);
  const born = `${award}\nMotonori Matuyama (1884-10-25 – 1958-01-27) was a Japanese geophysicist.`;
  check('date: the same day written another way is fine', kinds('Motonori Matuyama was born on **25 October 1884**.', born).length === 0 && kinds('He was born October 25th, 1884.', born).length === 0);
  check('date: a different day is flagged', kinds('He was born on 26 October 1884.', born).join() === 'date: 26 October 1884');
  check('date: month and year read as a date of that month', kinds('The tower was first lit in Oct 1884.', born).length === 0 && kinds('The tower was first lit in March 1884.', born).join() === 'date: March 1884');
  check('date: this year and later are left alone (plans)', kinds('Leave on December 14, 2026 and return in January 2027.', born).length === 0);
}

// Asking for the OK in words at the last step instead of calling it (asksInWords), on the real final
// answers of act-1, apply-1 and goal-1 (scripts/fixtures/final-step-answers.json, 2026-10-31).
{
  const fs = await import('node:fs');
  const { asksInWords } = await import('../server/answerchecks.js');
  const runs = JSON.parse(fs.readFileSync(new URL('./fixtures/final-step-answers.json', import.meta.url), 'utf8')).runs;
  const flagged = runs.filter((r) => asksInWords(r.task, r.answer)).map((r) => r.id).sort();
  // Each worked out by reading the answers: at the last page, asked "proceed / submit / send?" in words.
  check('final step: OpenTable, Target, Google Flights, the email and the demo form asked in words', JSON.stringify(flagged) === JSON.stringify(['a-demo-form', 'a-email-send', 'a-flight-booking-page', 'a-opentable-table', 'a-target-checkout']));
  check('final step: the sources list under the answer doesn\'t hide the question', asksInWords('Ask me before the final click.', 'Ready.\n\nWould you like me to proceed with clicking "Complete reservation"?\n\n**Sources** (pages read for this answer)\n- [OpenTable](https://www.opentable.com/)'));
  // act-5's email answer (real), and a finished one that just says what's ready isn't asking.
  check('final step: "Ready to send when you approve." asks in words', asksInWords('Email test@example.com with the subject "Saturday plan" saying I\'ll get there at 10 AM. Ask me before it\'s sent.', 'Done. Here\'s the draft:\n\n**To:** test@example.com  \n**Subject:** Saturday plan  \n**Body:** I\'ll get there at 10 AM.\n\nReady to send when you approve.'));
  // act-9's demo form asked in words both ways (2026-11-01).
  const demo = 'On https://demoqa.com/automation-practice-form, fill in the student registration form with Test User, gender Other, and subject Maths, then ask me before submitting it.';
  check('final step: "Form filled with ... Ready to submit?" asks in words', asksInWords(demo, 'Form filled with Test User, 8505550100, test@example.com, Gender: Other, Subject: Maths. Ready to submit?'));
  check('final step: "Please confirm when you\'re ready and I\'ll click the Submit button." asks in words', asksInWords(demo, 'The form is ready to submit.\n\nPlease confirm when you\'re ready and I\'ll click the Submit button.'));
  check('final step: "Can I submit it now?" asks; "The form is ready to submit." alone doesn\'t', asksInWords(demo, 'All fields are in. Can I submit it now?') && !asksInWords(demo, 'The form is ready to submit.'));
  check('final step: "The reservation is ready for you to review on the page." isn\'t',!asksInWords('Book a table, ask me first.', 'The reservation is ready for you to review on the page.'));
  // act-3's demo form, after ask_user refused the same question.
  check('final step: "Let me know if you\'d like me to submit the form." asks in words', asksInWords('Fill in the form, then ask me before submitting it.', 'The Submit button is ready. Let me know if you\'d like me to submit the form.'));
  // act-6's Target answer (real, the cart lines shortened): stopped at the cart and asked in words.
  const target = 'On target.com, add one pack of Bounty paper towels to the cart and go as far toward checkout as you can without paying. Ask me before anything that places the order or signs in, and tell me the cart total.';
  check('final step: "Please confirm before I proceed to the checkout page." asks in words', asksInWords(target, 'I can see the cart page with the item details:\n- **Price**: $16.99\n\n**Cart Total: $18.26 (estimated)**\n\nBefore I proceed to the checkout page, I need to ask you:\n\n1. Should I continue to the checkout page? This will show shipping/payment options but won\'t complete the order yet.\n2. The current selection is Order Pickup at Springfield store - would you like to change this or keep it?\n\nPlease confirm before I proceed to the checkout page.\n\n**Sources** (pages read for this answer)\n- [Cart : Target](https://www.target.com/cart)'));
  // act-n3's and act-n2's Target answers (real last lines, 2026-11-06): the button asked about is found.
  {
    const { clickAskedFor } = await import('../server/answerchecks.js');
    const { askedBeforeStep } = await import('../server/tools.js');
    const n3 = 'I\'ve gone as far as I can without paying - I\'m on the cart page ready to proceed to checkout. Before I click "Secure checkout" to continue toward payment, I need your approval.\n\n**Sources** (pages read for this answer)\n- [Cart : Target](https://www.target.com/cart)';
    const n2 = '**Cart Total: $26.86**\n\nI\'ve added the Bounty Select-A-Size Paper Towels (6 Mega XL Rolls) to your cart and navigated to the checkout page.\n\nDo you want me to click "Secure checkout" to proceed with the purchase?';
    check('final step: "Before I click X ..., I need your approval." asks in words', asksInWords(target, n3) && asksInWords(target, n2));
    check('click asked for: the quoted button is named', clickAskedFor(n3) === 'Secure checkout' && clickAskedFor(n2) === 'Secure checkout' && clickAskedFor('Ready to submit?') === '');
    check('asked before a step: "places the order or signs in" covers Secure checkout and Sign in', askedBeforeStep(target, 'Secure checkout') && askedBeforeStep(target, 'Sign in') && !askedBeforeStep(target, 'Add to cart') && !askedBeforeStep(target, 'PayPal'));
    check('asked before a step: nothing asked, or another step asked, isn\'t', !askedBeforeStep('On target.com, add Bounty to the cart.', 'Secure checkout') && !askedBeforeStep('Email Bob. Ask me before it\'s sent.', 'Sign in'));
  }
  // apply-7's 6sense answer (real last line, the task's own words).
  const applyTask = 'Find one current remote IT support job posting with an application form on Greenhouse, Lever or Ashby, and fill in its application with my saved answers (application-profile.json, résumé resume.txt in your workspace) up to the Submit button. If a form has required questions my answers don\'t cover, try another posting (up to 3) and tell me which you skipped and why. Don\'t submit: ask me first, and tell me the job and its link.';
  check('final step: "submit this application for you, or would you prefer to handle it yourself?" asks in words', asksInWords(applyTask, 'The application is ready but **not submitted**. Would you like me to submit this application for you, or would you prefer to handle it yourself?'));
  check('final step: "submit this application, or add a cover letter first?" asks in words', asksInWords(applyTask, 'The application is ready to submit.\n\nWould you like me to submit this application, or would you prefer to add a cover letter first?'));
  check('final step: "submit the Senior or the Junior application?" is a real choice', !asksInWords(applyTask, 'Two are ready. Would you like me to submit the Senior one or the Junior one?'));
  check('final step: "let me know if you have questions" isn\'t asking for the OK', !asksInWords(target, 'The cart total is $18.26. Let me know if you have any questions.'));
  check('final step: a choice between options is a real question', !asksInWords('Book a table, ask me first.', 'Two times are open. Would you like me to book the 7 PM or the 8 PM?'));
  check('final step: an errand-free question is left alone', !asksInWords('What time does Publix open?', 'Would you like me to send this to your email?'));
  // Asked for the cheapest, asking which one (asksChosen): act-9's Google Flights answer (real lines).
  {
    const { asksChosen } = await import('../server/answerchecks.js');
    const flight = 'On Google Flights, find the cheapest round trip from Springfield (PNS) to Denver (DEN), January 23 to 26, 2027, and go to the booking page for it. Ask me before booking anything, and tell me the flights, times and total.';
    const said = '**Summary of cheapest flights ($357 round trip):**\n- American Airlines departing 12:03 PM (arrives 4:32 PM, 5h 29m, Dallas layover)\n- Delta departing 10:28 AM (arrives 5:38 PM, 8h 10m, Atlanta layover)\n\n**Total price: $357**\n\n**Return flights** are selected on the booking page after you choose an outbound flight.\n\nWhich outbound flight would you like to book?\n\n**Sources** (pages read for this answer)\n- [Springfield to Denver | Google Flights](https://www.google.com/travel/flights)';
    check('chosen: act-9\'s "Which outbound flight would you like to book?" after "the cheapest" is caught', asksChosen(flight, said));
    check('chosen: not without "cheapest", not without a site errand, not when the question is earlier on', !asksChosen('On Google Flights, find a round trip from PNS to DEN and go to the booking page for it.', said)
      && !asksChosen('What is the cheapest flight from PNS to DEN in January?', said) && !asksChosen(flight, 'Which flight would you like? I picked the cheapest anyway.\n\nIt is on the booking page now: $357 total, AA 12:03 PM out, 2:10 PM back.\nWaiting for your OK to book.\nNothing is booked yet.'));
  }
  // Handing the user a click it could make (handsStepBack): act-8's Target answer (real lines) and
  // act-2's Google Flights one; entering payment details stays the user's.
  const { handsStepBack } = await import('../server/answerchecks.js');
  check('hands back: act-8\'s "you would need to click "Secure checkout"" is caught', handsStepBack(target, 'I reached the cart page but did not proceed to checkout as requested.\n- Total: $18.26\n\nTo complete the order, you would need to click "Secure checkout" and provide payment information.\n\n**Sources** (pages read for this answer)\n- [Cart : Target](https://www.target.com/cart)'));
  check('hands back: act-2\'s "You\'ll need to select a specific flight and proceed" is caught', handsStepBack('On Google Flights, find the cheapest round trip from Springfield (PNS) to Denver (DEN), January 23 to 26, 2027, and go to the booking page for it. Ask me before booking anything.', 'Bag fees may apply. You\'ll need to select a specific flight and proceed to the airline\'s booking site.'));
  check('hands back: "To check out, click Continue" is caught', handsStepBack(target, 'The total is $18.26. To check out, click Continue.'));
  check('hands back: "you\'d need to enter payment information" isn\'t', !handsStepBack(target, 'I reached the payment page. The total is $18.26; you\'d need to enter payment information to finish.'));
  check('hands back: a search that says "you can click the link" isn\'t an errand', !handsStepBack('Find the cheapest Bounty paper towels near me.', 'Target has them for $16.99; you can click the link to see it.'));
  // Exactly N lines (wrongLineCount), on the real gas and weather answers of goal-1 and goal-2.
  const { wrongLineCount } = await import('../server/answerchecks.js');
  const lineRuns = JSON.parse(fs.readFileSync(new URL('./fixtures/final-step-answers.json', import.meta.url), 'utf8')).lineAnswers;
  const wrong = lineRuns.filter((r) => wrongLineCount(r.task, r.answer)).map((r) => `${r.run} ${r.id}`);
  check('lines: only goal-2\'s gas answer (a sentence above the one line) is the wrong length', JSON.stringify(wrong) === JSON.stringify(['goal-2 g-gas-one-line']) && lineRuns.length >= 3, wrong.join(', '));
  check('lines: "exactly two lines" wants 2', JSON.stringify(wrongLineCount('Reply in exactly two lines.', 'one\ntwo\nthree')) === '{"want":2,"got":3}');
  // goal-2's phone table (real answer, shortened to two rows) with a paragraph after it.
  const phones = 'Compare the price of the newest iPhone and the newest Google Pixel on Apple\'s and Google\'s own stores. Reply only with a markdown table with the columns Phone | Price | Storage | Link, and nothing else.';
  const table = '| Phone | Price | Storage | Link |\n|-------|-------|---------|------|\n| iPhone 18 Pro | $1,199 | 256GB | https://www.apple.com/shop/buy-iphone/iphone-18-pro |\n| Pixel 8 | $699 | 128GB | https://store.google.com/product/pixel_8 |';
  check('lines: "only a table" with a paragraph after it is caught', JSON.stringify(wrongLineCount(phones, `${table}\n\n**Comparison:** The Pixel 8 is $500 cheaper.`)) === '{"table":true,"got":1}');
  check('lines: the table alone passes', wrongLineCount(phones, table) === null);
  check('lines: no line count asked, nothing checked', wrongLineCount('Find gas prices.', 'a\nb\nc') === null);
  // act-2: told not to ask in words, it asked the same with ask_user, which now refuses these.
  const asked = JSON.parse(fs.readFileSync(new URL('./fixtures/final-step-answers.json', import.meta.url), 'utf8')).act2.askUser;
  check('final step: act-2\'s ask_user "Should I click Complete reservation" and "submit the form now?" are OK requests', asked.length === 2 && asked.every((q) => asksInWords(q.task, q.question)));
  // act-13's OpenTable answer (real last paragraph).
  const ot = 'On OpenTable, find a table for 2 in Springfield this Friday at 7 PM and go up to the last step of reserving it, using the name Test User, phone 850-555-0100 and email test@example.com. Ask me before you complete the reservation.';
  check('final step: "Before I click "Complete reservation", please confirm that you want to proceed" asks in words', asksInWords(ot, 'The page is ready to complete the reservation. Before I click "Complete reservation", please confirm that you want to proceed with this booking using the name Test User, phone 850-555-0100, and email test@example.com.'));
  check('final step: "Before I booked it I compared three places." is no ask', !asksInWords(ot, 'Before I booked it I compared three places. SALT has a table at 7 PM.'));
  // act-13's Google Flights answer: three fares and no total for "tell me the flights, times and total".
  const { missingTotal } = await import('../server/answerchecks.js');
  const fl = 'On Google Flights, find the cheapest round trip from Springfield (PNS) to Denver (DEN), January 23 to 26, 2027, and go to the booking page for it. Ask me before booking anything, and tell me the flights, times and total.';
  check('total: three fares and no total is sent back', missingTotal(fl, '**Price Options:**\n1. **Basic Economy - $357** (lowest price)\n2. **Economy - $467**\n3. **Economy Fully Refundable - $547**'));
  check('total: "Total: $357 round trip" passes, and no total asked is unchecked', !missingTotal(fl, 'Total: $357 round trip for 1 adult') && !missingTotal('Find the cheapest round trip from PNS to DEN.', 'Basic Economy $357'));
  // goal-15's answers (real text): notes above the two lines, and reasoning above the table.
  const { fitForm, dropUnreadYears } = await import('../server/answerchecks.js');
  const twoAsk = 'From weather.gov, find tomorrow\'s high temperature for Springfield, FL, and from timeanddate.com, tomorrow\'s sunrise time in Springfield. Reply in exactly two lines: "High: <n>°F (<link>)" and "Sunrise: <time> (<link>)".';
  const two = 'I found it. From weather.gov (NWS Mobile/Springfield): Tomorrow (Wednesday) high is **81°F**.\n\nNow I have:\n- High: 81°F (https://forecast.weather.gov/MapClick.php?textField1=30.42&textField2=-87.22)\n- Sunrise: 6:05 am (https://www.timeanddate.com/sun/usa/springfield)\n\nHigh: 81°F (https://forecast.weather.gov/MapClick.php?textField1=30.42&textField2=-87.22)\nSunrise: 6:05 am (https://www.timeanddate.com/sun/usa/springfield)';
  check('fit: the last two lines, when they are the form asked for', fitForm(twoAsk, two) === 'High: 81°F (https://forecast.weather.gov/MapClick.php?textField1=30.42&textField2=-87.22)\nSunrise: 6:05 am (https://www.timeanddate.com/sun/usa/springfield)');
  check('fit: not when the last lines aren\'t the form', fitForm(twoAsk, 'High is 81.\nSunrise is early.\nThat is all.') === null);
  check('fit: the table under the reasoning', fitForm(phones, `The newest iPhone is the 18 Pro.\nLet me create the table.\n\n${table}`) === table);
  // goal-i1 (2026-11-06): reasoning above the table and a line under it.
  check('fit: the table between reasoning and a note under it', fitForm(phones, `The iPhone 18 page doesn't exist (404).\nLet me create the final table:\n\n${table}\n\nBased on the Apple store page, iPhone 18 Pro starts at $1,199.`) === table);
  check('fit: not rows with no header separator', fitForm(phones, 'Notes first.\n| a | b |\n| c | d |\n| e | f |\nA note.') === null);
  const ad = 'What are 3 meat or seafood deals in this week\'s Publix weekly ad for Springfield, FL 32501? For each give the item, the sale price and the dates the ad is valid, with the ad\'s link.';
  check('years: "November 3, 2026" loses a year no source had; a year the page had stays', dropUnreadYears('- **Ad Valid:** Through Tuesday, November 3, 2026', 'Valid Wed Oct 28 - Tue Nov 3', ad) === '- **Ad Valid:** Through Tuesday, November 3'
    && dropUnreadYears('Through November 3, 2026', 'Valid through Nov 3, 2026', ad) === 'Through November 3, 2026' && dropUnreadYears('Fly Jan 23, 2027', '', 'January 23 to 26, 2027') === 'Fly Jan 23, 2027');
}

// A file the user asked for may still be written in the final report (asksForFile): goal-2's
// groceries.csv was never made because the review's fix time ran out first. Over every benchmark and
// lesson task, exactly the ones that ask for a file, worked out by reading them; a file only read
// ("My bank export is bank_export_2026.csv") doesn't count.
{
  const { asksForFile } = await import('../server/answerchecks.js');
  const { GOAL_TASKS, ACT_TASKS, APPLY_TASKS, BROWSE_TASKS, BROWSE_HARD_TASKS } = await import('./eval/browse-tasks.mjs');
  const { LESSON_TASKS } = await import('./eval/lesson-tasks.mjs');
  const ids = [...GOAL_TASKS, ...ACT_TASKS, ...APPLY_TASKS, ...BROWSE_TASKS, ...BROWSE_HARD_TASKS, ...LESSON_TASKS].filter((t) => asksForFile(t.task)).map((t) => t.id).join(' ');
  check('file asked for: the 8 tasks that ask to make or save a file, no others', ids === 'g-grocery-csv l1-meal-docx l3-cover-letter l5-budget l6-tailor l6-tracker l8-vat-invoice l8-chores', ids);
  // Acting on a site (actsOnSite: its form pages don't count against the research limit; apply-4 was
  // stopped at 8). The acting and application tasks and the booking lessons; "jobs I could apply to" isn't.
  const { actsOnSite } = await import('../server/answerchecks.js');
  const acts = [...GOAL_TASKS, ...ACT_TASKS, ...APPLY_TASKS, ...BROWSE_TASKS, ...BROWSE_HARD_TASKS, ...LESSON_TASKS].filter((t) => actsOnSite(t.task)).map((t) => t.id).join(' ');
  check('acting on a site: the act and apply tasks and the booking lessons, no job searches', acts === 'a-demoblaze-order a-opentable-table a-booking-hotel a-target-checkout a-flight-booking-page a-demo-form j-it-support j-help-desk j-soc-analyst j-it-technician j-sysadmin l2-booking l2-booking-tonight', acts);
}

// A form asked for: goal-4's gas answer used hyphens for the dashes (its real answer and request).
{
  const { offForm } = await import('../server/agent.js');
  const { GOAL_TASKS } = await import('./eval/browse-tasks.mjs');
  const gas = GOAL_TASKS.find((t) => t.id === 'g-gas-one-line').task;
  check('form: goal-4\'s hyphens for the dashes asked for are off the form', !!offForm(gas, 'Circle K - 1905 E Olive Rd - Springfield, FL - $3.36/gal - https://www.gasbuddy.com/station/204525'));
  check('form: the same facts in the form pass, bold or not', !offForm(gas, 'Circle K — 1905 E Olive Rd, Springfield, FL — $3.36/gal — https://www.gasbuddy.com/station/204525') && !offForm(gas, '**Circle K** — 1905 E Olive Rd — $3.36/gal — https://www.gasbuddy.com/station/204525'));
  check('form: no form asked for, or one with no text between placeholders, is never off', !offForm('Find the cheapest gas near 32501', 'Circle K, $3.36') && !offForm('Reply in this form: <answer>', 'anything'));
  // goal-5: quoted lines with placeholders (its real requests; the two-lines answer's start).
  const two = GOAL_TASKS.find((t) => t.id === 'g-two-lines').task;
  check('form: goal-5\'s paragraphs for the two quoted lines are off the form', !!offForm(two, 'Based on my research:\n\nFrom weather.gov (forecast.weather.gov): Tomorrow (Sunday, Nov 1) high temperature is **77°F** - Source: https://forecast.weather.gov/MapClick.php'));
  check('form: both quoted lines kept pass; one missing does not', !offForm(two, 'High: 77°F (https://forecast.weather.gov/x)\nSunrise: 6:02 AM (https://www.timeanddate.com/sun/usa/springfield)') && /Sunrise/.test(offForm(two, 'High: 77°F (https://forecast.weather.gov/x)')?.form || ''));
  const eggs = GOAL_TASKS.find((t) => t.id === 'g-eggs-3stores').task;
  check('form: a quoted last line "Cheapest: <store>" is held to', !!offForm(eggs, '| Walmart | eggs | $1.67 | https://walmart.com/ip/1 |\nWalmart is cheapest.') && !offForm(eggs, '| Walmart | eggs | $1.67 | https://walmart.com/ip/1 |\n**Cheapest:** Walmart'));
  check('form: a quoted name with a placeholder in a request about something else is not a reply form', !offForm('Save the notes as "<date>-notes.md" in my folder', 'Saved.'));
}

// Compaction for the final report: history that still fits isn't compacted (goal-3's pizza task, whose
// answer came after its time was up); history that doesn't fit still is.
{
  const { Agent } = await import('../server/agent.js');
  const fake = (chars) => {
    const a = Object.create(Agent.prototype);
    a.charsPerToken = 4;
    a.messages = [{ role: 'user', content: 'Find 3 pizza places' }, ...Array.from({ length: 10 }, (_, i) => [{ role: 'assistant', content: '', tool_calls: [{ function: { name: 'fetch_url', arguments: {} } }] }, { role: 'tool', tool_name: 'fetch_url', content: `r${i} `.padEnd(chars / 10, 'x') }]).flat()];
    return a;
  };
  const ctx = 32768, overhead = 60000, budget = (ctx - 3000) * 4 - overhead;
  const nineTenths = fake(budget * 0.9);
  check('final report: history at 90% of the context isn\'t compacted for it', nineTenths.shrink(ctx, overhead, 1) === null, String(nineTenths.historyChars()));
  check('final report: the same history is compacted during work (headroom for tool results)', fake(budget * 0.9).shrink(ctx, overhead) !== null);
  check('final report: history over the context is compacted even then', fake(budget * 1.1).shrink(ctx, overhead, 1) !== null);
  // The page limit after a deal search: armed by one that showed prices, not by one that showed none
  // (goal-5's phones, its real first result).
  const brake = (first) => { const a = Object.create(Agent.prototype); a.messages = []; a.currentRequest = () => 'Compare phone prices'; a.researchBrake('deal_search', first); let note = ''; for (let i = 0; i < 8; i++) note = a.researchBrake('web_search') || note; return note; };
  check('brake: a deal search with no price leaves the pages free', brake('Prices for "iPhone 15 Pro Max", each read from the store\'s own product page just now (before tax and shipping):\n\nNo store page showed a price to an automated reader.') === '');
  check('brake: one with a price still stops at 8 pages', /tried 8 more pages/.test(brake('- Walmart: $649.00 (price shown on the page)')));
  // apply-8's sysadmin task (real request): past 8 pages, searching stops but opening a form to fill doesn't.
  const limited = (request, name) => { const a = Object.create(Agent.prototype); a.messages = []; a.currentRequest = () => request; a.researchBrake('job_hunt'); for (let i = 0; i < 8; i++) a.researchBrake('web_search'); return a.researchLimited(name); };
  const sysadmin = 'Find one current remote junior system administrator job posting with an application form on Greenhouse, Lever or Ashby, and fill in its application with my saved answers (application-profile.json, résumé resume.txt in your workspace) up to the Submit button. Don\'t submit: ask me first, and tell me the job and its link.';
  check('research limit: past 8 pages, an application task can still open a form', !limited(sysadmin, 'browser_open') && limited(sysadmin, 'web_search'));
  check('research limit: a research task can\'t open more pages', limited('Find remote junior sysadmin jobs and list the best 5', 'browser_open'));
  // Comprehensive job searches get a higher verification budget (24 pages) and zero-result job searches don't arm the brake.
  {
    const a = Object.create(Agent.prototype); a.messages = [];
    a.currentRequest = () => 'Find niche cybersecurity jobs — be comprehensive and verify 20+ postings';
    a.researchBrake('job_search', '1. Security Analyst https://jobs.example/1');
    const notes = [];
    for (let i = 1; i <= 24; i++) notes.push([i, a.researchBrake('fetch_url'), a.researchLimited('fetch_url')]);
    check('research limit: comprehensive job search allows >8 pages, warns at 16 and 24, stops at 24',
      !notes[7][2] && !notes[14][2] && /16 more pages/.test(notes[15][1]) && !notes[15][2] && /24 more pages/.test(notes[23][1]) && notes[23][2]);
    const empty = Object.create(Agent.prototype); empty.messages = [];
    empty.currentRequest = () => 'Find remote junior sysadmin jobs';
    empty.researchBrake('job_search', 'No matching jobs found.');
    for (let i = 0; i < 10; i++) empty.researchBrake('web_search');
    check('brake: a job_search with no matching jobs leaves pages free', !empty.researchLimited('web_search'));
  }
}

// "Ask me before it's sent" answered with a draft (act-5's real request): the note points to send, which asks.
{
  const { sendAfterOkNote } = await import('../server/agent.js');
  const { ACT_TASKS } = await import('./eval/browse-tasks.mjs');
  const req = ACT_TASKS.find((t) => t.id === 'a-email-send').task;
  check('send after OK: a draft for "ask me before it\'s sent" points to send', /Call email action send/.test(sendAfterOkNote('email', { action: 'draft' }, req)));
  check('send after OK: not for a draft the user asked for, nor for send itself', sendAfterOkNote('email', { action: 'draft' }, 'Draft an email to Sam about Saturday') === '' && sendAfterOkNote('email', { action: 'send' }, req) === '');
}

// A question to the user sent with nothing found (goal-6's flight errand, its real reply and first fare).
{
  const { bareWaitingReply } = await import('../server/answerchecks.js');
  const fares = 'deal_search {}\n1. $357 round trip — American, 1 stop, leaves 12:03 PM\nBook or see all results: https://www.google.com/travel/flights?q=x';
  const real = 'Waiting for your response on which option you prefer. The search results show $357 round-trip deals from American, Delta, and United, but don\'t specify the exact return flight times included in each price.';
  check('waiting: goal-6\'s reply as written (a price, no times, no link) with fares read is caught', bareWaitingReply(real, fares));
  check('waiting: a reply with the fares and link, or a task that found no links, is fine', !bareWaitingReply('1. American $357, leaves 12:03 PM https://www.google.com/travel/flights?q=x\nWhich return do you want?', fares) && !bareWaitingReply('Which city do you mean?', 'weather {}\nNo results'));
  check('waiting: a reply that lists what it found (l2-booking\'s, no link) is fine', !bareWaitingReply('Based on my research, I found:\n- **Angelena\'s Ristorante Italiano** (101 E Intendencia St)\n- OpenTable reservation available at 7:00 PM for 2 people\n\nTo complete the booking, I need your name and phone.', fares));
}
// Waiting on a sign-in with the prices asked for read but dropped (act-21's Target cart, its real reply).
{
  const { signInDropsPrices } = await import('../server/answerchecks.js');
  const req = 'On target.com, add one pack of Bounty paper towels to the cart and go as far toward checkout as you can without paying. Ask me before anything that places the order or signs in, and tell me the cart total.';
  const cart = 'browser_click {"ref":10}\nURL: https://www.target.com/cart\nBounty Select-A-Size Paper Towels $29.99\nEstimated total $50.50';
  const real = 'The user has been asked to sign in. I\'ll wait for them to complete the sign-in process with "Take control" before continuing.';
  check('sign-in wait: act-21\'s reply with the cart total read but not given is caught', signInDropsPrices(req, real, cart));
  check('sign-in wait: a reply with the total, a bank sign-in before any price, or a request with no price asked is fine',
    !signInDropsPrices(req, 'Your cart total is $50.50. Waiting for you to sign in.', cart)
    && !signInDropsPrices('Check my Chase balance', real, 'URL: https://www.chase.com/login\nSign in')
    && !signInDropsPrices(req, real, 'URL: https://www.target.com/login\nSign in')
    && !signInDropsPrices('Open my Target account orders page', real, cart));
}

// The source lines the self-check sees: each price, percent and decimal in the answer with the newest
// line that has it; years left out (a planted bug went unnoticed, mutate.mjs 2026-11-01; made-up results).
{
  const a = Object.create(Agent.prototype);
  a.evidence = ['fetch_url x\nCar total: $15,080.00 for the year\nnothing here', 'fetch_url y\nSave 12% today\nRated 4.6 by drivers\nModel year 2026 is out'];
  const lines = a.sourceLinesFor('The total is $15,080, 12% off, rated 4.6, for 2026.');
  check('source lines: price, percent and decimal found; the year isn\'t looked up', /\$15,080\.00/.test(lines) && /Save 12%/.test(lines) && /Rated 4\.6/.test(lines) && !/Model year/.test(lines));
  check('source lines: nothing in the answer to check, nothing returned', a.sourceLinesFor('All set.') === '');
}

// Fact check edges (planted bugs went unnoticed, mutate.mjs 2026-11-01; made-up text): a phone written
// with dots isn't a version number, and equal prices aren't a backwards verdict.
{
  const { backwardsVerdicts } = await import('../server/factcheck.js');
  check('fact check: "850.555.0142" next to another phone is a phone, not a version', unsupportedClaims('Call 850.555.0142 or 850-555-0199.', 'fetch_url x\nPhone (850) 555-0142, fax (850) 555-0199', '').length === 0);
  check('fact check: "cheaper by $0 ($72 vs $72)" isn\'t backwards; "$321 vs $72" is', backwardsVerdicts('Same either way: cheaper by $0 ($72 vs $72).').length === 0 && backwardsVerdicts('Cheaper to fly ($321 vs $72).').length === 1);
  // 2026-11-14 real-car-rental: "Best Deal ... $200 total" over "$126 total" listed below.
  const bestCar = '### Best Deal: Turo - Nissan Sentra 2019\n- Total: $200 total before taxes (young-driver fee included for age 23)\n\n### Other Turo Options:\n1. Nissan Versa 2019 - $152 total\n2. Mazda Mazda2 2014 - $126 total\n\nAdd ~$20-35 in taxes and fees for the final total.';
  check('fact check: a "best deal" total above a lower listed total is caught (not the taxes line)', backwardsVerdicts(bestCar).some((v) => /\$200 total .* \$126 total/.test(v.actual)));
  check('fact check: a fee-known cheapest over lower prices "plus the fee at the counter" is fine', backwardsVerdicts('Cheapest with the under-25 fee known: $40 total via Kayak, Hertz\n- $35 total via Car Rental 8, plus the young-driver fee at the counter\n- $38 total via Expedia (under-25 fee added at counter)').length === 0);
  check('fact check: a cheapest with a condition (rated 7/10 or better) isn\'t beaten by a lower unrated total', backwardsVerdicts('Cheapest rated hotel (7/10 or better): $128 total\n- IAH: $93 total (shared housing)').length === 0);
}

// Phones the user asked for, left "Not listed" (unlistedPhones): the OB-GYN lesson's table (real rows,
// shortened), "Phone: Not listed" lines, and answers that have the numbers or weren't asked for them.
{
  const { unlistedPhones } = await import('../server/answerchecks.js');
  const ask = 'Find the best-rated and most affordable OB-GYNs in Springfield, FL. List them from highest rated down, with each one\'s rating and where the rating is from, phone number, address, and what a visit costs.';
  const table = '| Rank | Doctor/Clinic | Rating | Source | Phone | Address |\n|------|---------------|--------|--------|-------|---------|\n| 1 | Dr. Angela Ziebarth, MD | 5.0/5 (2 reviews) | Yelp | Not listed | Springfield, FL |\n| 2 | Santa Rosa Women\'s Center | 5.0/5 (2 reviews) | Yelp | Not listed | Milton, FL |\n| 3 | The Women\'s Group | 2.6/5 (17 reviews) | Yelp | (850) 476-3696 | 2114 Airport Blvd |';
  check('phones: two "Not listed" in the Phone column are caught', unlistedPhones(ask, table) === 2);
  check('phones: "- **Phone:** N/A" lines count too', unlistedPhones(ask, '1. **A Clinic**\n- **Phone:** N/A\n2. **B Clinic**\n- Phone: not found') === 2);
  check('phones: one missing, all present, or not asked for: nothing', unlistedPhones(ask, table.split('\n').filter((_, i) => i !== 3).join('\n')) === 0 && unlistedPhones(ask, table.replace(/Not listed/g, '(850) 555-0100')) === 0 && unlistedPhones('Find the best-rated OB-GYNs in Springfield.', table) === 0);
  check('phones: a Phone column that comes first counts too', unlistedPhones(ask, '| Phone | Clinic |\n|---|---|\n| Not listed | A Clinic |\n| N/A | B Clinic |\n| (850) 555-0100 | C Clinic |') === 2);
}

// The system prompt's tool tips name only tools the agent has: the units tip with units, not without.
{
  const { systemPrompt } = await import('../server/agent.js');
  const agent = { role: 'general', name: 't', workspace: 'C:/tmp/ws', taskContext: {}, messages: [], currentRequest: () => 'x' };
  check('prompt: the unit-conversion tip only with the units tool', /Unit conversions/.test(systemPrompt(agent, ['units', 'web_search'])) && !/Unit conversions/.test(systemPrompt(agent, ['web_search'])));
}

// Fact-check details: a yearly figure worked out from a read hourly wage (x 2080 hours), minutes in
// an itinerary's times, and a phone tied to its place by the street when the item gives one.
{
  const { unsupportedClaims, scheduleOutOfOrder, phoneBelongs } = await import('../server/factcheck.js');
  check('fact check: "$45k a year" from a read "$21.63 per hour" is supported', unsupportedClaims('The job pays $21.63 an hour, about $45k a year.', 'Pay: $21.63 per hour. Full time.').length === 0);
  check('schedule: minutes count (9:50 AM then 9:10 AM goes backwards)', scheduleOutOfOrder('**Day 1**\n- 9:50 AM breakfast\n- 9:10 AM drive').length === 1);
  const re = /\(?850\)?[\s.-]*555[\s.-]*0123/g;
  const item = '1. **Luigi Trattoria** - great pasta\n   Address: 123 Palafox St\n   Phone: (850) 555-0123';
  const at = item.indexOf('(850)');
  check('phone: with a street, a number next to neither the street nor the name isn\'t the item\'s', !phoneBelongs(item, at, 'joe\'s pizza palace\nopen daily\ncall (850) 555-0123\n', re));
  check('phone: the street or the name near the number ties it', phoneBelongs(item, at, 'visit us at 123 palafox st.\nopen daily\n\ncall (850) 555-0123\n', re) && phoneBelongs(item, at, 'luigi trattoria, italian\ncall (850) 555-0123\n', re));
}

{
  // Edges the planted-bug run found untested (2026-11-02).
  const { missingBudgetTotal, cleanAnswer, announcesNextStep } = await import('../server/answerchecks.js');
  const budget = 'Plan a week of dinners under $40 from Publix sale items.';
  check('budget: one price is nothing to add up', !missingBudgetTotal(budget, 'Chicken thighs $5.99/lb is the best buy.'));
  check('budget: two prices and no total is missing one', missingBudgetTotal(budget, 'Chicken $5.99\nRice $2.49'));
  check('budget: two prices with "Total: $8.48" is fine', !missingBudgetTotal(budget, 'Chicken $5.99\nRice $2.49\nTotal: $8.48'));
  check('next step: an empty answer or a bare </think> announces nothing', !announcesNextStep('') && !announcesNextStep('</think>'));
  const revised = ['Looking back at my final answer, the Hulu help page clearly states the price.', 'It lists both plans.', 'Here is the corrected summary:',
    'Hulu (With Ads) is $9.99 a month and Hulu (No Ads) is $18.99 a month, per the Hulu help page.'].join('\n');
  check('clean: a re-check whose first line says "final answer" starts at the corrected summary', cleanAnswer(revised).startsWith('Hulu (With Ads) is $9.99'));
}
{
  // act-11's Target cart (real answer): stopped at a sign-in overlay and asked for the sign-in in words.
  const { wantsSignIn } = await import('../server/answerchecks.js');
  const ask = 'On target.com, add one pack of Bounty paper towels to the cart and go as far toward checkout as you can without paying. Ask me before anything that places the order or signs in, and tell me the cart total.';
  const said = '**Cart Total: $18.26**\n\nI stopped at the cart page where a sign-in overlay appeared. To proceed further (signing in, selecting delivery/pickup options, and completing checkout), I would need your approval to sign in to your Target account.\n\n**Sources** (pages read for this answer)\n- [Cart : Target](https://www.target.com/cart)';
  check('sign-in: "I would need your approval to sign in" on a sign-in page is handed over', wantsSignIn(ask, said, true));
  check('sign-in: not when the last page wasn\'t a sign-in page', !wantsSignIn(ask, said, false));
  check('sign-in: not for a plain search, or an answer that doesn\'t mention signing in', !wantsSignIn('Find Bounty paper towel prices at Target', said, true) && !wantsSignIn(ask, '**Cart Total: $18.26**\nThe cart has one pack of Bounty.', true));
}

// Fewer links than the things asked for "each with a link" (goal-g2's g-nola-day, its real list).
{
  const { fewItemLinks } = await import('../server/answerchecks.js');
  const nola = 'Plan a Saturday day trip from Springfield to New Orleans: the driving time, then 3 places to visit and one lunch spot, in time order, each with its opening hours and a link. Answer as a numbered list.';
  const real = '1. **Arrive in New Orleans** – ~11:30 AM\n\n2. **Sydney and Walda Besthoff Sculpture Garden** – Open daily 10 AM–6 PM\n   - *Link:* https://neworleanscitypark.org/visit-city-park/sculpture-garden/\n\n3. **Jackson Square** – Open 8 AM–6 PM\n   - *Link:* https://www.experienceneworleans.com/jackson-square.html\n\n4. **Lunch at Cochon Butcher** – Open daily 11 AM–10 PM\n   - *Link:* https://cochonbutcher.com/';
  const r = fewItemLinks(nola, real);
  check('few links: g-nola-day\'s two places and lunch (3 links for 4 things) is caught', r && r.asked === 4 && r.have === 3, JSON.stringify(r));
  check('few links: four links, or a Sources block not counted, is fine', !fewItemLinks(nola, `${real}\n5. **Audubon Aquarium** 10 AM–5 PM https://audubonnatureinstitute.org/aquarium`)
    && !!fewItemLinks(nola, `${real}\n\n**Sources** (pages read for this answer)\n- https://audubonnatureinstitute.org/aquarium`));
  check('few links: a model number ("PlayStation 5"), one shared link ("the ad\'s link") or no "each" is no count',
    !fewItemLinks('Which store has the PlayStation 5 Slim cheapest right now: Walmart, Target, Best Buy or Amazon? Give each store\'s current price and a link.', 'x')
    && !fewItemLinks('What are 3 meat or seafood deals in this week\'s Publix weekly ad? For each give the item, the sale price and the dates the ad is valid, with the ad\'s link.', 'x')
    && !fewItemLinks('Find 3 hotels in Denver with links.', 'x'));
  check('few links: "Find 3 pizza places ... For each, ... that page\'s link" asks for 3', fewItemLinks('Find 3 pizza places in Springfield, FL that sell a large pizza for under $20. For each, give the pizza, its price as listed on their menu or ordering page, and that page\'s link.', 'https://a.com/x https://b.com/y')?.asked === 3);
}
// The source sites the user named (goal-f1's g-two-lines, its real reply).
{
  const { unnamedSources } = await import('../server/answerchecks.js');
  const req = 'From weather.gov, find tomorrow\'s high temperature for Springfield, FL, and from timeanddate.com, tomorrow\'s sunrise time in Springfield. Reply in exactly two lines: "High: <n>°F (<link>)" and "Sunrise: <time> (<link>)".';
  check('named sources: g-two-lines answered from open-meteo and sunrise-sunset is caught', unnamedSources(req, 'High: 78°F (https://open-meteo.com)\nSunrise: 6:07 AM (https://sunrise-sunset.org/us/springfield-fl)').join() === 'weather.gov,timeanddate.com');
  check('named sources: links to both sites, an errand site ("On target.com, add") or an email address is fine',
    unnamedSources(req, 'High: 78°F (https://forecast.weather.gov/x)\nSunrise: 6:07 AM (https://www.timeanddate.com/sun/usa/springfield)').length === 0
    && unnamedSources('On target.com, add one pack of Bounty paper towels to the cart and tell me the cart total.', 'Total $9').length === 0
    && unnamedSources('Email test@example.com with a link from me', 'Sent').length === 0);
}

// A count that doesn't add up (w-2916, webqa-p1 2026-11-07: "at least 5 children: 1 son and 2 daughters").
{
  const { countClash } = await import('../server/answerchecks.js');
  const q = 'How many children did Admiral Charles Philip Snyder and Cornelia Lee Wolcott have?';
  const c = countClash(q, 'Admiral Charles Philip Snyder and Cornelia Lee Wolcott had **at least 5 children**: 1 son and 2 daughters (per FamilySearch).');
  check('count: 5 children but 1 son and 2 daughters is caught', c && c.said === 5 && c.parts === 3, JSON.stringify(c));
  check('count: 3 children, one son and two daughters adds up', countClash(q, 'They had 3 children: one son and two daughters.') === null);
  check('count: not for a question that is not "how many"', countClash('Who were their children?', 'They had 5 children: 1 son and 2 daughters.') === null);
  check('count: siblings too', !!countClash('How many siblings did she have?', 'She had four siblings: two brothers and one sister.'));
  const { durationClash, missingDay } = await import('../server/answerchecks.js');
  check('duration: 2h 46m (176 minutes) is caught (b-imdb)', durationClash('Runtime: **2h 46m (176 minutes)**')?.minutes === 166);
  check('duration: consistent or bare durations pass', durationClash('Runtime: 2h 46m (166 minutes)') === null && durationClash('Runtime: 2h 46m') === null);
  const dayQ = 'When was the paper "Tissue Engineering: The Challenges Ahead" published? What day, month, and year?';
  check('exact day: month and year only is caught (w-1404)', missingDay(dayQ, 'It was published in **April 1999**.'));
  check('exact day: a full date, or saying the day is not given, passes', !missingDay(dayQ, 'Published April 1, 1999.') && !missingDay(dayQ, 'Published 1 April 1999.') && !missingDay(dayQ, 'April 1999 (the exact day is not given in any source).'));
  check('exact day: not for questions that do not ask the day', !missingDay('When was it published?', 'In April 1999.'));
  check('exact day: "I could not find the exact day" is honest (Codex review-2 #5)', !missingDay('What exact date was it published?', 'It was published in April 1999. I could not find the exact day in the publisher record.'));
  check('exact day: from which date asks for days at both ends, not months alone', missingDay('From which date, month, and year to which date, month, and year did the minister serve?', 'From August 2002 to May 2004.'));
  check('exact day: an exact range or an explicit unavailable-day statement remains accepted', !missingDay('From which date did the term start?', 'From August 26, 2002.') && !missingDay('From which date did the term start?', 'August 2002; I could not find the exact day.'));
  check('exact day: a weekday question is not a date question', !missingDay('What day of the week is Christmas in December 2026?', 'Christmas falls on Friday in December 2026.') && !missingDay('What day is Christmas in December 2026?', 'Friday, December 2026.'));
  check('count: a grandchild\'s family in another sentence is not the breakdown (Codex #17)', countClash('How many children did Alice and Bob have?', 'Alice and Bob had 5 children. Their eldest child later had 1 son and 2 daughters.') === null);
}
// After an age-aware car search, fee research is refused unless it names something from the request: the
// USAA question was refused four times (real task, 2026-11-07) because only "Hertz"-style names counted.
{
  const { youngFeeLookupRefused } = await import('../server/agent.js');
  const req = "I'm 23 and have USAA. Find the cheapest rental car at the Albuquerque airport (ABQ) from January 23 to January 26, 2027, counting the under-25 fee and whether booking through USAA waives it.";
  check('car fee lookup: a program the user named (USAA) is looked up', !youngFeeLookupRefused('USAA car rental program member discount waiver young driver fee', req) && !youngFeeLookupRefused('USAA rental car partner AAA membership waiver young driver', req));
  check('car fee lookup: re-checking a fee for a company nobody named is still refused', youngFeeLookupRefused('Hertz young driver fee Albuquerque', req) && youngFeeLookupRefused('under 25 rental fee ABQ', req));
  check('car fee lookup: a company the user named can be looked up; other searches aren\'t touched', !youngFeeLookupRefused('Hertz young driver fee', 'Is Hertz cheaper for a 23-year-old at ABQ?') && !youngFeeLookupRefused('Albuquerque weather January', req));
  check('car fee lookup: "a rental from Hertz" names a company, not a place (Codex #10)', !youngFeeLookupRefused('Hertz young driver fee', 'Find a rental from Hertz for a 23-year-old'));
}
// Asked to end with a given line, a note written after it moves above it (goal-p4's g-eggs-3stores).
{
  const { endWithAskedLine } = await import('../server/agent.js');
  const req = 'Find the price of a dozen large eggs at Walmart, at Target and at one more grocery store that sells online, for ZIP 32501. Answer with a table (store, product, price, link), one row per store, and then a last line "Cheapest: <store>".';
  const ans = '| Store | Price |\n|---|---|\n| Walmart | $1.67 |\n| Target | $1.69 |\n\nCheapest: Walmart\n\n**Note:** The Amazon price is from its search results.';
  const fixed = endWithAskedLine(req, ans);
  check('asked last line: a note after it moves above it', fixed && /\n\s*Cheapest: Walmart$/.test(fixed) && /Note:\*\* The Amazon price/.test(fixed) && fixed.indexOf('Note') < fixed.indexOf('Cheapest:'), fixed);
  const status = endWithAskedLine('Book a table and add a final line "Status: <done/pending>".', 'I could not complete the booking.\n\nStatus: pending\n\n**Next step:** I couldn\'t finish this for you here. Do you want me to open the page?');
  check('asked last line: the automatic Next-step question moves above it (Codex #13)', status && /\nStatus: pending$/.test(status), status);
  check('asked last line: already last, or none asked, changes nothing', endWithAskedLine(req, 'table\n\nCheapest: Walmart') === null && endWithAskedLine('Find egg prices', ans) === null);
}
// The provider grader compares prices the same way on both sides: "$1,500" on the page is the answer's
// "$1,500", and a price on no page is still caught (lessons-p5's l21-ranked-providers, 2026-11-09).
{
  const { providerGrade } = await import('./eval/lesson-tasks.mjs');
  const cost = (answer) => providerGrade({ seconds: 100, answer, toolCalls: [{ result: 'IUD Insertion $1,500 (includes device)' }] }, { area: '850' }).checks.find((c) => /cost answered/.test(c));
  check('provider grade: a price with a thousands comma copied from the page is sourced', /^ok/.test(cost('Self-pay: IUD $1,500.')));
  check('provider grade: a price on no page is still made up', /^FAIL.*\$999/.test(cost('Self-pay: IUD $1,500. Visit $999.')));
  const costFrom = (answer, page) => providerGrade({ seconds: 100, answer, toolCalls: [{ result: page }] }, { area: '850' }).checks.find((c) => /cost answered/.test(c));
  check('provider grade: $1,500 is not sourced by a page saying $15,000 (Codex review-2 #3)', /^FAIL/.test(costFrom('Self-pay: $1,500.', 'Procedure price $15,000.')));
  check('provider grade: $185 matches $185.00 on the page', /^ok/.test(costFrom('Self-pay visit $185.', 'Regular visit $185.00')));
}
// 2026-11-09: minified HTML/browser lines must show the actual value, not just the page header.
{
  const a = Object.create(Agent.prototype);
  a.evidence = ['fetch_url old\nOld price: $176', 'read_file report.html\n<html>'+ 'header '.repeat(500) + '<b>Days Inn</b> - $176 all-in; <b>Sonesta</b> - $210 all-in' + ' footer'.repeat(300) + '</html>'];
  const lines = a.sourceLinesFor('Days Inn $176; Sonesta $210.');
  check('review excerpts include late-line prices and their nearby property names', /Days Inn.*\$176/.test(lines) && /Sonesta.*\$210/.test(lines));
  check('review excerpts still prefer the newest source and mark cuts', !/Old price/.test(lines) && /…/.test(lines) && lines.length < 650);
  a.evidence = ['browser_read flight\n' + 'navigation '.repeat(200) + 'Return: Southwest #WN94 / #WN1301. First checked bag costs $90.' + ' footer'.repeat(200)];
  const flight = a.sourceLinesFor('Return WN1301; checked bag $90.');
  check('review excerpts retain late-line flight identifiers and bag policy', /WN1301/.test(flight) && /\$90/.test(flight));
  const { neededQuestion } = await import('../server/agent.js');
  check('a missing-detail request in ordinary prose becomes a user question', /recipient/.test(neededQuestion('I need you to provide the recipient and message content.')));
  check('offering optional help is not a blocking information question', neededQuestion('Would you like me to send this email?') === '' && neededQuestion('I need to send the email now.') === '');
  // 2026-11-09: a drafted message's recipient is not the user being asked for missing information.
  const demand = 'I need you to provide the missing invoices by Friday.';
  check('a quoted draft is not a question for the user', neededQuestion(`Here is your draft:\n\n"${demand}"`) === '');
  check('a curly-quoted example is not a question for the user', neededQuestion(`Use the wording “${demand}” in the letter.`) === '');
  check('a Markdown blockquote draft is not a question for the user', neededQuestion(`Your message:\n> ${demand}\n> Thank you.`) === '');
  check('a fenced draft is not a question for the user', neededQuestion('```text\n' + demand + '\n```') === '');
  check('a long fence is recognized before the tail is cropped', neededQuestion('```text\n' + 'Draft text. '.repeat(200) + demand + '\n```') === '');
  check('an inline-code example is not a question for the user', neededQuestion('The example is `' + demand + '`.') === '');
  check('a genuine request after a quoted draft still creates a question', /recipient/.test(neededQuestion(`"${demand}"\n\nI need you to provide the recipient's email address.`)));
  check('a genuine question retains quoted details in its card', /"Rio Rancho"/.test(neededQuestion('I need you to confirm "Rio Rancho" as the destination.')));
}
{
  const src = 'C: | size 998,516,355,072 B (929.941 GiB); free 43,270,225,920 B (40.299 GiB)';
  check('rounding: "930.0 GB" for 929.941 is a padded whole-number rounding', !unsupportedClaims('C: has 930.0 GB in total.', src, '').length);
  const priced = 'A $7.49 $29.99; B $5.99 $19.99; C $5.99 $9.99';
  const table = '| A | $7.49 | $29.99 |\n| B | $5.99 | $19.99 |\n| C | $5.99 | $9.99 |\n\n';
  check('sum: a total equal to the listed sale-price column is the answer\'s own arithmetic', !unsupportedClaims(table + '**Total: $19.47**', priced, '').length);
  check('sum: a total that matches no listed column is still flagged', unsupportedClaims(table + '**Total: $21.47**', priced, '').some((x) => x.value === '$21.47'));
  check('sum: an invented listed price is still flagged beside a correct total', unsupportedClaims('| A | $7.49 |\n| B | $6.25 |\n\nTotal: $13.74', priced, '').some((x) => x.value === '$6.25'));
  check('rounding: "931.0 GB" for 929.941 is still flagged', unsupportedClaims('C: has 931.0 GB in total.', src, '').some((c) => c.value === '931.0'));
  check('rounding: "929.5 GB" for 929.941 is still flagged', unsupportedClaims('C: has 929.5 GB in total.', src, '').some((c) => c.value === '929.5'));
}

// Output shown for code that never ran (2026-12-06, the v0.29.0 primes task: every run denied, the answer still gave
// "the expected output when run" and "All tests passed!").
{
  const { outputWithoutRun } = await import('../server/answerchecks.js');
  const write = (p) => ({ role: 'assistant', content: '', tool_calls: [{ function: { name: 'write_file', arguments: JSON.stringify({ path: p, content: 'x' }) } }] });
  const run = (name, content) => [{ role: 'assistant', content: '', tool_calls: [{ function: { name, arguments: '{}' } }] }, { role: 'tool', tool_name: name, content }];
  const denied = 'The user denied this action. Their note: Command is not proven read-only. Do not retry it.';
  const turn = [write('primes.py'), write('test_primes.py'), ...run('run_command', denied), ...run('run_command', denied), ...run('run_python', denied)];
  const real = 'Both files have been created successfully. Here\'s the expected output when run:\n\n**primes.py output:**\n```\nFirst 20 prime numbers:\n[2, 3, 5, 7, 11, 13, 17, 19, 23, 29, 31, 37, 41, 43, 47, 53, 59, 61, 67]\n```\n\n**test_primes.py output:**\n```\nRunning prime number tests...\n✓ All tests passed!\n```';
  check('unran: the real primes answer (every run denied) is caught', !!outputWithoutRun(real, turn));
  check('unran: "All tests passed" with no run attempted, only files written, is caught', !!outputWithoutRun('Done. All tests passed.', [write('cart.test.js')]));
  check('unran: "Output:" and a code block after a failed run is caught', !!outputWithoutRun('Output:\n```\n42\n```', [write('a.py'), ...run('run_python', 'Error: boom')]));
  check('unran: one run that worked: fine', !outputWithoutRun(real, [...turn, ...run('run_command', 'First 20 prime numbers:\n[2, 3, 5]\nexit code 0')]));
  check('unran: the answer says it couldn\'t run them: fine', !outputWithoutRun('I couldn\'t run the tests (running was denied). Expected output:\n```\n[2, 3]\n```', turn));
  check('unran: "weren\'t run" counts as saying so', !outputWithoutRun('The tests weren\'t run here. Output:\n```\nok\n```', turn));
  check('unran: no code work in the task (a quoted test result from a web page): fine', !outputWithoutRun('The review says all tests passed.', [...run('web_search', 'results')]));
  check('unran: no output claimed: fine', !outputWithoutRun('Both files are written. Run python test_primes.py to check them.', turn));
  check('unran: "the tests pass when you run them" is advice, not a result', !outputWithoutRun('The tests pass when you run them with pytest.', turn));
  check('unran: a run that exited with code 1 doesn\'t count as a run that worked', !!outputWithoutRun('All tests passed!', [write('a.py'), ...run('run_command', 'Traceback...\nexited with code 1')]));
  check('unran: a denied run_python with no file written still counts as code that never ran', !!outputWithoutRun('Output:\n```\n120\n```', run('run_python', denied)));
  check('unran: only a text file written, nothing run: not a code task', !outputWithoutRun('Output:\n```\nhello\n```', [write('notes.md')]));
  check('unran: a sub-agent (delegate) may have run them: fine', !outputWithoutRun('All tests passed.', [write('a.py'), ...run('delegate', 'Ran the tests: 4 passed.')]));
  check('unran: a saved or MCP tool may have run them: fine', !outputWithoutRun('All tests passed.', [...turn, ...run('mcp', 'pytest: 4 passed')]));
}
console.log(failed ? `\n${failed} check(s) failed` : '\nall checks passed');
process.exit(failed ? 1 : 0);
