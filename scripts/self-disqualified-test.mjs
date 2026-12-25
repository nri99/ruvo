// selfDisqualified: a recommended item whose own text admits it doesn't fit the request is caught; deal conditions,
// other people's eligibility and items under an "excluded" heading are not (cases from real 2026-11-13..16 answers).
import { selfDisqualified, DISQUALIFIED_NOTE } from '../server/answerchecks.js';
let failed = 0;
const check = (name, ok, info = '') => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : ' ' + info}`); if (!ok) failed++; };
const hit = (req, ans) => selfDisqualified(req, ans);

const steam = 'What are the best-rated PC games on sale on Steam right now for under $10?';
check('a table row at its regular price, for an "on sale" request', hit(steam, '| 1 | Hades | $6.24 | $24.99 | 98% |\n| 2 | Terraria | $9.99 | $9.99 | 97% - *At regular price* |').map((x) => x.item).join() === '2 Terraria $9.99 $9.99 97% - At regular price');
check('"not on sale" in a numbered item', hit(steam, '1. Hades - $6.24 (was $24.99)\n2. Terraria - $9.99, not currently on sale').length === 1);
check('the same words for a request that is not about sales are fine', hit('Best PC games under $10?', '1. Terraria - $9.99, not on sale right now').length === 0);
check('a notes line under the table is not part of the last row', hit(steam, '| 1 | Hades | $6.24 | $24.99 |\n\n- Terraria: no active discount').length === 0);

const food = 'Find the best food deals tonight near Springfield, TN 37172';
check('a deal for another area', hit(food, '### 5. Chick-fil-A free entree\n- Where: Participating Tampa Bay-area restaurants').map((x) => x.phrase).join() === 'Tampa Bay-area restaurants');
check('the user\'s own area is fine', hit(food, '### 1. Pizza Hut\n- Where: Springfield-area locations only').length === 0);
check('"buy a dozen at regular price, get one for 13 cents" is a deal condition', hit(food, '### 1. Krispy Kreme 13c dozen\n- Price: Buy any dozen at regular price, get a dozen for 13 cents\n- What you get: a dozen for 13 cents (plus your choice of dozen at regular price)').length === 0);
check('an expired offer for "tonight"', hit(food, '1. **KFC $4.99 meal** - the promotion has ended (through Nov 9)\n2. **Taco Bell** $5 box').map((x) => x.phrase).join() === 'promotion has ended');
check('"no expiration" / "never expired" are not "expired"', hit(food, '1. **Wendys** free fries, never expired codes\n2. **BK** coupon, not expired').length === 0);

const jobs = 'Find remote cybersecurity jobs posted in the last 3 days that I can realistically get';
check('a remote job limited to another region', hit(jobs, '**6. Technical Support Engineer** | D2B | Remote (Africa Only) | Pay not stated').map((x) => x.phrase).join() === '(Africa Only)');
check('"Remote (US Only)" is fine', hit(jobs, '1. SOC Analyst | Acme | Remote (US Only)').length === 0);
check('a remote job that requires relocation', hit(jobs, '1. Analyst | Acme | Remote\n   - note: requires relocation to Denver').length === 1);
check('"you are not eligible" about the user', hit(jobs, '1. **Analyst II** - you are not eligible (needs a clearance)').length === 1);
check('eligibility of other things is fine', hit('Find 5 public bug bounty programs for a beginner', '1. **Eternal** - some assets are not eligible for bounty').length === 0);

check('items under an "excluded" heading are left alone', hit(steam, '1. Hades - $6.24 (was $24.99)\n\n### Excluded\n1. Terraria - not on sale').length === 0);
check('a clean answer has no findings', hit(food, '### 1. Krispy Kreme\n- 13 cents a dozen tonight\n### 2. Burger King\n- $3.99 nuggets meal through Nov 15').length === 0);
check('the note names each item and what to do', /"5\. Chick.*" \(Tampa Bay-area restaurants\).*Replace it with one that fits/.test(DISQUALIFIED_NOTE([{ item: '5. Chick-fil-A', phrase: 'Tampa Bay-area restaurants' }])));
console.log(failed ? `\n${failed} check(s) failed` : '\nall checks passed');
process.exitCode = failed ? 1 : 0;
