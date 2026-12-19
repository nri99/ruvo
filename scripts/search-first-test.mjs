// A lookup that ends on "which one did you mean?" before anything was searched goes back once to search first
// (asksBeforeSearching, server/answerchecks.js). The answers below are real ones from saved runs: lessons 7 and 9
// asked "which Springfield?" with no search on both llama.cpp b12098 and b13435 (2026-11-29 to 2026-12-18), and the
// engine trial took the same habit for a new-engine regression. Replies that already hold results, errands and
// requests with nothing to look up are left alone.
import { asksBeforeSearching } from '../server/answerchecks.js';

let failed = 0;
const check = (name, ok) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}`); if (!ok) failed++; };

const FLIGHT = 'Find the cheapest round-trip flight from Springfield to Denver, leaving March 12, 2027 and coming back March 16, 2027, for 2 people.';
const MONTH = 'What are the cheapest dates to fly round trip from Springfield to New York for a 4-night trip sometime in February 2027? Just me.';
const CROSS = 'Make sure you find the cheapest round-trip flight from Springfield to Chicago, February 16, 2027 to February 19, 2027, for 1 adult. Double-check it with a second source.';

// Caught: the saved failures (2026-12-15 l7-flight-fixed, 2026-12-18 l9-cross-check, l7-flexible-month after ask_user).
check('a question listing made-up airport codes, no tool run', asksBeforeSearching(FLIGHT, '- Springfield, Illinois (SPI)\n- Springfield, Missouri (SGF)\n- Springfield, Massachusetts (SPI)\n- Springfield, Ohio (SGF)\n\nWhich city is your departure point?', []));
check('"Could you specify ...?" after no search', asksBeforeSearching(CROSS, 'I need to clarify which Springfield you\'re departing from, as there are multiple Springfields in the US (IL, MO, MA, OH, etc.). Could you specify the state or airport code?', []));
check('waiting after ask_user and recall only', asksBeforeSearching(FLIGHT, 'I\'m waiting for you to confirm which Springfield airport you\'re departing from before I can search for flights.', ['recall', 'ask_user']));
check('drive-or-fly ("cheaper") asked "Which Springfield?" first (2026-12-18 l3-drive-or-fly)', asksBeforeSearching('Is it cheaper for me to drive or fly from Springfield to Atlanta and back next month? Gas is about $3.10 a gallon and my car gets 28 mpg. Just me traveling.', 'I need a couple of details to give you an accurate comparison:\n1. **Which Springfield?** There are several in the US.\n2. **Specific dates in January 2027:** which days?', []));
check('"Once you confirm, I\'ll search" with no search',asksBeforeSearching(MONTH, 'Once you confirm the departure airport, I\'ll run the search to find the cheapest 4-night round-trip dates in February 2027 for one traveler.', ['ask_user']));

// Left alone.
check('not after a search ran', !asksBeforeSearching(CROSS, 'SGF to ORD is $339 on American. Did you mean Springfield, Illinois instead?', ['ask_user', 'deal_search']));
check('not when the reply already has prices', !asksBeforeSearching(FLIGHT, 'From Springfield (SGF) the cheapest is $412 round trip on United. Is that the Springfield you meant?', []));
check('not when the reply has a link', !asksBeforeSearching(FLIGHT, 'Here is the search: https://www.google.com/travel/flights?q=SPI+DEN. Which Springfield did you mean?', []));
check('not a reply that answers without asking', !asksBeforeSearching(FLIGHT, 'There are no flights on those dates.', []));
check('not a request with nothing to look up (l5-ask-when-unclear)', !asksBeforeSearching('Send my landlord the email we talked about.', 'Which email do you mean? Could you tell me what it should say?', []));
check('not an errand on a site (it asks before the final step)', !asksBeforeSearching('On Google Flights, find the cheapest round trip from Springfield (PNS) to Denver (DEN), January 23 to 26, 2027, and go to the booking page for it. Ask me before booking anything.', 'Which outbound flight would you like?', []));
check('not a question in the middle of a longer reply that ends on a statement', !asksBeforeSearching(FLIGHT, 'Which Springfield? I will assume Springfield, Missouri.\n\nI could not reach the flight search.', []));

if (failed) { console.log(`${failed} check(s) failed`); process.exit(1); }
console.log('all checks passed');
