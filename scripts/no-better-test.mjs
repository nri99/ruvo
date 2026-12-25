// "Find a cheaper deal" when none exists (2026-11-23): the review's "matched ... rather than beating it" isn't missing
// work when the answer says nothing cheaper turned up. Findings and answers worded as in the real chats.
const { noBetterFindings } = await import('../server/answerchecks.js');
let failed = 0;
const check = (name, ok, info = '') => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : ' ' + info}`); if (!ok) failed++; };
const f1 = 'Find a cheaper deal: The lowest fare found matched the $722 round-trip price for two rather than beating it.';
const f2 = 'Find a better deal in fall 2027: The October 9–12 fare matched the earlier $842 total for two; it did not beat it.';
const other = 'provide hotel options for Sacramento, CA (the answer only shows a new search command)';
const honest = 'I searched 12 more dates and three airports but found nothing cheaper than the **$722** round trip for two.';
check('the answer says nothing cheaper turned up: "rather than beating it" isn\'t missing work', JSON.stringify(noBetterFindings([f1, other], honest)) === JSON.stringify([f1]));
check('"$842 is still the cheapest": "did not beat it" isn\'t either', noBetterFindings([f2], 'After checking October and November, **$842 is still the cheapest** total for two.').length === 1);
check('an answer that claims a new deal without saying none is cheaper: the finding stands', noBetterFindings([f1], 'Here is a great deal: $722 round trip for two on Delta.').length === 0);
check('other findings always stand', noBetterFindings([other], honest).length === 0);
// An "assumption" the owner's memory notes answer (2026-11-23, Health insurance agent).
const { memoryFindings } = await import('../server/answerchecks.js');
const mf = 'unsupported claim: The answer assumes the couple lives in Springfield ZIP 37172, but the request gives no location.';
const memory = 'About me: I live in Springfield, TN 37172. Married.';
check('an assumption the memory notes answer (the ZIP) isn\'t missing work', JSON.stringify(memoryFindings([mf, other], memory)) === JSON.stringify([mf]));
check('without memory, or when the memory says something else, the finding stands', memoryFindings([mf], '').length === 0 && memoryFindings([mf], 'About me: I live in Denver, CO 80202.').length === 0);
check('a finding that isn\'t about an assumption stands even if it names a remembered place', memoryFindings(['Give the premiums for Springfield plans with sources'], memory).length === 0);
const wife = 'unsupported claim: The answer assumes the user is traveling with their wife, which the request does not state.';
check('"traveling with their wife" isn\'t missing work when memory says married to a wife', memoryFindings([wife], 'About me: I live in Springfield. My wife is 30.').length === 1);
check('...but stands when memory never mentions a wife ("wifely" doesn\'t count)', memoryFindings([wife], 'About me: I live in Springfield, a wifely town.').length === 0);
console.log(failed ? `\n${failed} check(s) failed` : '\nall checks passed');
process.exitCode = failed ? 1 : 0;
