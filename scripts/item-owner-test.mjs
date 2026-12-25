// An ad row "Store: Item — $price" owns its price under the store and the item: an answer's "Chicken drumsticks: 2 lbs
// @ $1.29/lb" is confirmed by "Rouses Supermarkets: Chicken Drumsticks or Thighs — $1.29 lb", while the same price
// given to another store is still caught (2026-11-17 l18-budget-dinners: 9 correct ad prices sent back as unsupported).
import { assessGrounding } from '../server/grounding.js';
let failed = 0;
const check = (name, ok, info = '') => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : ' ' + info}`); if (!ok) failed++; };
const ev = ['deal_search {"kind":"grocery","zip":"37172"}\n- Rouses Supermarkets: Chicken Drumsticks or Thighs — $1.29 lb, SAVE up to $1.70 LB [about 57% off] (through Wed, Nov 18)\n- Rouses Supermarkets: Pork Chops Value Pack — $1.57 lb, SAVE $1.92 LB [about 55% off] (through Wed, Nov 18)\n- Publix: Just Bare Chicken Breast Fillets BOGO* — SAVE UP TO $8.79, Buy 1 Get 1 FREE*'];
const issues = (answer) => assessGrounding(answer, ev, { request: 'Plan 5 cheap dinners for two this week for under $40 total near ZIP 37172.' }).issues.map((i) => `${i.kind}:${i.value}`);
check('item named with quantity math: confirmed', issues('Chicken drumsticks: ~2 lbs @ $1.29/lb = $2.58').length === 0, JSON.stringify(issues('Chicken drumsticks: ~2 lbs @ $1.29/lb = $2.58')));
check('short item name with math: confirmed', issues('Chicken: $1.29/lb x 2 = $2.58').length === 0, JSON.stringify(issues('Chicken: $1.29/lb x 2 = $2.58')));
check('another item from the same store: confirmed', issues('Pork chops: 2 lbs at $1.57/lb').length === 0, JSON.stringify(issues('Pork chops: 2 lbs at $1.57/lb')));
check('store and item both named: confirmed', issues('Rouses Supermarkets: chicken thighs $1.29 lb').length === 0);
check('the price given to another store is still caught', issues('Publix: Chicken drumsticks $1.29/lb').some((i) => i.includes('$1.29')), JSON.stringify(issues('Publix: Chicken drumsticks $1.29/lb')));
check('a price on the wrong item is still caught', issues('Pork chops: $1.29/lb').some((i) => i.includes('$1.29')), JSON.stringify(issues('Pork chops: $1.29/lb')));
console.log(failed ? `\n${failed} check(s) failed` : '\nall checks passed');
process.exitCode = failed ? 1 : 0;
