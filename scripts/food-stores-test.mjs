// Food is priced on store product pages only for stores the user named; stores the agent picked itself get the weekly
// ad price (2026-11-17 l18-budget-dinners: 14 minutes re-checking ad prices on regular-price product pages).
import { userNamedStores } from '../server/shopping.js';
let failed = 0;
const check = (name, ok, info = '') => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : ' ' + info}`); if (!ok) failed++; };
const dinners = 'Plan 5 cheap dinners for two this week for under $40 total, using this week\'s grocery sale prices near ZIP 37172. List what to buy with each price.';
check('budget dinners: stores the agent picked (publix, winn-dixie) are not the user\'s', userNamedStores('publix', dinners).length === 0 && userNamedStores('winn-dixie', dinners).length === 0 && userNamedStores(['walmart', 'aldi'], dinners).length === 0);
check('"the cheapest milk at Walmart": Walmart is the user\'s', userNamedStores('walmart', 'What is the cheapest gallon of milk at Walmart near me?').join() === 'walmart');
check('spelling and punctuation don\'t matter (Winn-Dixie / winndixie)', userNamedStores('winndixie', 'Compare eggs at Winn-Dixie and Publix').join() === 'winndixie' && userNamedStores('Winn Dixie, target', 'Compare eggs at Winn-Dixie and Publix').join() === 'winndixie');
check('no stores given: none', userNamedStores('', dinners).length === 0 && userNamedStores(undefined, dinners).length === 0);
console.log(failed ? `\n${failed} check(s) failed` : '\nall checks passed');
process.exitCode = failed ? 1 : 0;
