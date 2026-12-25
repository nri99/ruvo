// The expert's final check and the booking-channel rule (server/expertcheck.js, agent.js expertCorrect).
// Real answer of 2026-11-12 (ask run 23-55-17): "The $40 total from Kayak already includes the waiver" and
// "Book through Kayak's Hertz deal" for a USAA member's under-25 fee. Run: node scripts/expert-check-test.mjs
import fs from 'node:fs';
import { bookingChannelIssue, expertCorrection, BOOKING_CHANNEL_RULE } from '../server/expertcheck.js';

let failed = 0;
const check = (name, ok) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}`); if (!ok) failed++; };

const real = `## Cheapest Rental Car at ABQ: Hertz

**Total: $40** (base rate with USAA under-25 fee waived)

**USAA Under-25 Fee Waiver:**
- Hertz explicitly waives young renter fees for USAA members aged 18-24
- Source: https://www.hertz.com/us/en/deals-and-offers/us-offers/usaa-everyday-savings
- The $40 total from Kayak already includes the waiver (no additional fee)

**Where to Book:**
- Book through Kayak's Hertz deal: https://www.kayak.com/cars/ABQ/2027-01-23-17h/2027-01-26-07h?sort=price_a
- Click the "View deal" button for Hertz in the results`;
check('the real answer is caught: Kayak price said to include the USAA waiver', !!bookingChannelIssue(real));
check('it names the booking site', /kayak/i.test(bookingChannelIssue(real)?.actual || ''));
// Same answer without the "already includes" line: still sends the user to Kayak for a USAA waiver.
const sentToKayak = real.replace(/- The \$40 total from Kayak[^\n]*\n/, '');
check('sending a USAA member to Kayak for the waiver is caught too', !!bookingChannelIssue(sentToKayak));

const right = `**Cheapest: Hertz Kia Niro, $40 total on Kayak** (Jan 23 5:00 PM to Jan 26 7:00 AM, priced as 3 days).
Kayak's $40 does not include the USAA waiver: booked on Kayak, Hertz's under-25 fee applies.
To get the under-25 fee waived, book through USAA's Hertz offer: https://www.hertz.com/us/en/deals-and-offers/us-offers/usaa-everyday-savings (the price there can differ from $40).`;
check('a correct answer (book through USAA\'s offer, Kayak price without it) passes', bookingChannelIssue(right) === null);
const both = `Hertz waives the young renter fee for USAA members.
Book through USAA's Hertz link to get it: https://www.hertz.com/us/en/deals-and-offers/us-offers/usaa-everyday-savings
Kayak lists the same car at $40: https://www.kayak.com/cars/ABQ`;
check('a Kayak price listed next to booking through USAA passes', bookingChannelIssue(both) === null);
check('no member perk at all: booking on Kayak is fine', bookingChannelIssue('Cheapest: $38 total via Expedia for a Thrifty Chevrolet Trax. Book on Expedia: https://www.expedia.com/x') === null);
check('a hotel answer with a AAA rate at the hotel\'s own site passes', bookingChannelIssue('Booking.com has the Hyatt at $120 a night. AAA discount: 10% off when you book on hyatt.com with your AAA number.') === null);
check('the review and the expert are told the rule', /booking or comparison site/.test(BOOKING_CHANNEL_RULE));

// expertCorrection: the expert's reply.
check('"ANSWER OK" keeps the answer', expertCorrection('ANSWER OK') === null);
check('an empty reply keeps the answer', expertCorrection('') === null);
check('a corrected answer is taken from between its markers', expertCorrection('Problems found.\nCORRECTED ANSWER:\nBook through USAA\'s Hertz link; the price there can differ from Kayak\'s $40.\nEND') === 'Book through USAA\'s Hertz link; the price there can differ from Kayak\'s $40.');
check('a missing END still gives the answer', expertCorrection('CORRECTED ANSWER:\nThe cheapest is $38 at Thrifty plus its under-25 fee.') === 'The cheapest is $38 at Thrifty plus its under-25 fee.');
check('thinking text never becomes the answer', expertCorrection('<think>CORRECTED ANSWER: draft that is long enough</think>ANSWER OK') === null);
check('a near-empty correction is ignored', expertCorrection('CORRECTED ANSWER:\nok\nEND') === null);

// agent.js wiring (running it needs models).
const src = fs.readFileSync(new URL('../server/agent.js', import.meta.url), 'utf8');
check('a wrong booking channel is a certain mistake the fact check sends back and then names', /kind: 'booking channel'/.test(src) && /'proof link', 'booking channel'/.test(src));
check('wrap-up answers (fix time over) get the expert\'s final check', /A wrap-up answer skips the review below, so the expert checks it here/.test(src) && (src.match(/await this\.expertCorrect\(turnStart\(\), content, expertFindings, abort\.signal\)/g) || []).length === 2);
check('a revised answer after the expert\'s send-back gets its final check, once', /content !== expertSeen && !expertFinal/.test(src) && /expertFinal = true;/.test(src));
check('small lookups are reviewed by the expert too; only tool-less short replies are not', /\(turnCalls\.length \|\| content\.length > 400\)/.test(src) && !/const smallLookup/.test(src));
check('the expert\'s correction replaces the answer the user sees', /msg\.content = content = fixed;\s+this\.updateEvent\(ev, \{ content \}\);/.test(src));
check('the expert lists only problems (writing costs it ~0.14 s a word)', /const terse = reviewModelFor\(this\.model\) !== this\.model;/.test(src) && /write one line per problem only/.test(src));
check('the expert plan is off unless settings.expertPlan is true (4-5 min, no gain measured), except for coding tasks (2026-11-14)', /if \(settings\.expertPlan !== true && !coding\) return;/.test(src));
// Food run 3 (2026-11-13T02-32): deal_search kind "grocery" for restaurant deals started the 8-page research
// limit, and the run ended before reading one chain's deals page.
const { dealFitsRequest } = await import('../server/agent.js');
const food = 'Find the best food deals I can get tonight or tomorrow near Springfield, TN 37172: fast-food app deals and restaurant specials (BOGO, value meals, daily specials, happy hour food).';
check('grocery ads do not answer a restaurant/fast-food request', dealFitsRequest('grocery', food) === false);
check('grocery ads still answer a grocery request; other kinds unaffected', dealFitsRequest('grocery', 'Cheapest chicken breast in this week\'s ads near 37172?') && dealFitsRequest('car', food));
check('a mismatched deal_search does not start the research limit and points to chains\' deals pages', /if \(name === 'deal_search' && !dealFitsRequest\(args\?\.kind, this\.currentRequest\(\)\)\) return '[^']*mcdonalds\.com/.test(src.replace(/\\'/g, '’')) || /dealFitsRequest\(args\?\.kind, this\.currentRequest\(\)\)\) return '\\n\\n\[Ruvo\] These are grocery stores/.test(src));
// Food run 2026-11-13T19-13: a Tampa Bay-only Chick-fil-A reward listed for Springfield.
const { wrongAreaIssues } = await import('../server/expertcheck.js');
const req = 'Find the best food deals I can get tonight or tomorrow near Springfield, TN 37172: fast-food app deals';
check('a deal limited to another area is caught', wrongAreaIssues('- **Where:** Participating Tampa Bay-area Chick-fil-A restaurants', req).length === 1);
check('the user\'s own area, and plain addresses, pass', wrongAreaIssues('- Where: Springfield-area locations\n- KFC, 5080 N 8th Ave, Springfield, TN 37049', req).length === 0);
check('the location check feeds the fact check and its certain-mistake list', /kind: 'wrong area'/.test(src) && /'booking channel', 'wrong area'\]/.test(src));
const deals = fs.readFileSync(new URL('../server/deals.js', import.meta.url), 'utf8');
check('deal_search says a member waiver never comes with the Kayak price', /NOT on Kayak or another booking site, where the under-25 fee still applies/.test(deals) && /book through the waiver\\'s own offer page/.test(deals));

// A final-check correction that drops rows it never called wrong (phone comparison, 2026-11-15).
{
  const { correctedOrNoted } = await import('../server/expertcheck.js');
  const before = '| Phone | Price | Storage |\n|---|---|---|\n| iPhone 16 | $799 | 128GB |\n| iPhone 16 | $899 | 256GB |\n| iPhone 16 | $1,099 | 512GB |\n| Pixel 11 | $899 | 256GB |\n| Pixel 11 | $1,299 | 1TB |';
  const after = '| Phone | Price | Storage |\n|---|---|---|\n| iPhone 16 | $799 | 128GB |\n| Pixel 11 | $899 | 256GB |';
  const reason = 'The 1TB price for Pixel 11 ($1,299) is not supported by any evidence.';
  const out = correctedOrNoted(before, after, reason);
  check('a correction that drops 2 rows it never called wrong keeps the original, noting the named problem', out.startsWith(before) && /\*\*Expert check:\*\* \$1,299 may be wrong/.test(out), out.slice(-160));
  check('a correction that only removes what it named is used', correctedOrNoted('| A | $10 |\n| B | $20 |\n| C | $30 |', '| A | $10 |\n| C | $30 |', 'B at $20 is not in any source') === '| A | $10 |\n| C | $30 |');
  check('a correction that rewords but keeps every row is used', correctedOrNoted('- Kroger eggs $2.99 (link https://kroger.com/e)', '- Kroger eggs: $2.99 (https://kroger.com/e)', '') === '- Kroger eggs: $2.99 (https://kroger.com/e)');
  check('no correction stays no correction', correctedOrNoted(before, null, '') === null);
  // Job search #3 (2026-11-15): the expert removed an Africa-only job, naming the company but no price or link.
  const jobs = '1. Help Desk | Acme | $20/hr | https://a.com/1\n2. Support Engineer | D2B | Remote (Africa Only) | https://b.com/2\n3. IT Tech | Globex | https://c.com/3';
  const jobsFixed = '1. Help Desk | Acme | $20/hr | https://a.com/1\n3. IT Tech | Globex | https://c.com/3';
  check('a removal the reasoning explains by company name is used', correctedOrNoted(jobs, jobsFixed, 'D2B is limited to Africa; remove it.') === jobsFixed);
}
// A correction that removes values the tools returned (g-mexican-dinner, 2026-11-15).
{
  const { correctedOrNoted } = await import('../server/expertcheck.js');
  const before = '**Taqueria El Asador**\n- **Address:** 7955 N Center Hwy, Springfield, TN, 37172\n- **Phone:** (615) 696-3232\n- **Rating:** 4.7 stars';
  const after = '**Taqueria El Asador**\n- **Address:** Not confirmed in the available evidence.\n- **Phone:** Not confirmed in the available evidence.\n- **Rating:** 4.7 stars';
  const evidence = 'Facts this page publishes (its structured data): - Restaurant: Taqueria El Asador · 7955 N Center Hwy, Springfield, TN, 37172 · (615) 696-3232';
  check('a correction that removes a phone and address the tools returned keeps the original', correctedOrNoted(before, after, '', evidence).startsWith(before));
  check('without them in the evidence, removing unsourced values is allowed', correctedOrNoted(before, after, '', 'Taqueria El Asador 4.7 stars') === after);
}
// A side item listed as the food asked for (g-pizza-under-20, 2026-11-14).
{
  const { wrongItemIssues, wrongAreaIssues } = await import('../server/expertcheck.js');
  const req = 'Find 3 pizza places in Springfield, TN that sell a large pizza for under $20';
  check('a side ("Cheesy Bread - Large") listed as the pizza is caught', wrongItemIssues('| **East Hill Pizza** | Cheesy Bread - Large | $17.99 |', req).length === 1);
  check('real pizzas are not flagged, even with a free soda or a pizza-named place', wrongItemIssues('| **Domino\'s Pizza** | Large Hand Tossed Pizza | $12.99 |\n| Lou\'s Pizza Shop | 19"-20" Cheese Pie | $19 |\n- Pizza Hut: Large Pepperoni $14.99 (includes a free soda)', req).length === 0);
  check('the location check passes it on to the agent', wrongAreaIssues('| East Hill Pizza | Cheesy Bread - Large | $17.99 |', req).some((w) => /side/.test(w.actual)));
  check('requests for other things are left alone', wrongItemIssues('| Hotel | breakfast and drinks | $99 |', 'cheapest hotel in Albuquerque, NM').length === 0);
}

console.log(failed ? `\n${failed} check(s) failed` : '\nall checks passed');
process.exitCode = failed ? 1 : 0;
