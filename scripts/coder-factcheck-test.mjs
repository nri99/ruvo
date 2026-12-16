// Fact check on coding answers (2026-11-16 c-trace-pricing-bugs): "$100" quoted from the user's own request was flagged
// as a scope mismatch and the agent sent back; "0%" was flagged although the code holds the rate as 0. Synthetic
// evidence shaped like that run's file reads.
import { Agent } from '../server/agent.js';
import { shownArithmetic } from '../server/factcheck.js';
let failed = 0;
const check = (name, ok, info = '') => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : ' ' + info}`); if (!ok) failed++; };
const request = 'Customers reported two pricing bugs in this order app: (1) a €95 order from Florida should ship free, because it is over the $100 free-shipping threshold, but it is charged shipping; (2) orders that come in through the API with the region in lowercase (like "fl") get no sales tax. Find the causes and fix them.';
const evidence = [
  'read_file {"path":"src/pricing/shipping.js"}\nimport { FREE_SHIP_USD, SHIP_FEE_USD } from \'../config.js\';\nexport function shipping(subtotalUSD) { return subtotalUSD >= FREE_SHIP_USD ? 0 : SHIP_FEE_USD; }',
  'read_file {"path":"src/pricing/tax.js"}\nconst RATES = { FL: 0.06, NY: 0.08, OR: 0 };\nexport function tax(amountUSD, region) { return amountUSD * (RATES[region] ?? 0); }',
  'read_file {"path":"src/services/order.js"}\nconst sub = subtotal(order.items);\nconst subUSD = toUSD(sub, order.currency);\nconst ship = shipping(sub);',
  'run_command {"command":"node test.js"}\n[exit code 0]\nok',
];
const answer = 'All tests pass.\n\n**Bug 1:**\n- **Cause:** In `src/services/order.js` line 13, `shipping(sub)` passed the subtotal in the order\'s currency (EUR) to the shipping function, which expects USD. A €95 subtotal compared against the $100 USD threshold as 95 < 100, incorrectly triggering the shipping fee.\n- **Fix:** `shipping(subUSD)`.\n\n**Bug 2:**\n- **Cause:** `RATES` has uppercase keys, so a lowercase "fl" lookup returned undefined, defaulting to 0% tax.\n- **Fix:** `region?.toUpperCase()`.';
const agentAs = (role) => Object.assign(Object.create(Agent.prototype), { evidence, role, messages: [{ role: 'user', content: request }], currentRequest: () => request, approvalAsked: false, workspace: process.cwd() });
const coder = agentAs('coder').factClaims(answer).map((c) => `${c.kind}:${c.value}`);
check('a coding answer quoting $100 from the request and 0% from the code is not sent back', coder.length === 0, JSON.stringify(coder));
const general = agentAs('general').factClaims(answer).map((c) => `${c.kind}:${c.value}`);
check('the same answer outside a coding task still trips the rules (the exception is coder-only)', general.length > 0, JSON.stringify(general));
const invented = agentAs('coder').factClaims(answer.replace('$100 USD threshold', '$250 USD threshold')).map((c) => c.value);
check('a threshold the request never gave is still flagged in a coding answer', invented.some((v) => /250/.test(v)), JSON.stringify(invented));
// 2026-12-16 invoice demo: the coder showed its arithmetic ("$200, 10% off = $180, then 8% tax on $180 = $194.40")
// and was sent back over "$180". Expected values worked out by hand: 200 x 0.90 = 180, 180 x 1.08 = 194.40.
{
  const demoReq = 'The 10% discount test fails. Find the bug, fix it, and run the tests.';
  const demoEv = [
    'read_file {"path":"test/invoice.test.js"}\nconst cart = [{ price: 40, qty: 4 }, { price: 20, qty: 2 }];\ntest(\'10% discount then 8% tax\', () => assert.equal(total(cart, { discount: 10, taxRate: 0.08 }), 194.4));',
    'run_command {"command":"npm test"}\n[exit code 0]\n# pass 3',
  ];
  const as = (role) => Object.assign(Object.create(Agent.prototype), { evidence: demoEv, role, messages: [{ role: 'user', content: demoReq }], currentRequest: () => demoReq, approvalAsked: false, workspace: '' });
  const say = (s) => `All 3 tests pass. For the test case: subtotal is $200, ${s}, matching the expected value.`;
  const good = as('coder').factClaims(say('10% off = $180, then 8% tax on $180 = $194.40')).map((c) => c.value);
  check('a price the coding answer computes correctly in plain sight is not flagged', !good.includes('$180') && !good.includes('$194.40'), JSON.stringify(good));
  check('the input of that calculation is still checked on its own', good.includes('$200'), JSON.stringify(good));
  const wrong = as('coder').factClaims(say('10% off = $170, then 8% tax on $170 = $183.60')).map((c) => c.value);
  check('a wrongly computed price is still flagged', wrong.includes('$170'), JSON.stringify(wrong));
  const bare = as('coder').factClaims('All tests pass. The order total is $180 now.').map((c) => c.value);
  check('a price stated without working is still flagged', bare.includes('$180'), JSON.stringify(bare));
  const other = as('general').factClaims(say('10% off = $180, then 8% tax on $180 = $194.40')).map((c) => c.value);
  check('outside coding tasks, worked-out prices are still checked (the exception is coder-only)', other.includes('$180'), JSON.stringify(other));
  check('shownArithmetic: subtraction written out (200 - 200 * 0.10 = $180)', shownArithmetic('The fix gives 200 - 200 * 0.10 = $180.', '$180'));
  check('shownArithmetic: a result that does not follow from the numbers is not backed', !shownArithmetic('subtotal is $200, 10% off = $175', '$175'));
  check('shownArithmetic: a value not written as a result is not backed, even when the numbers happen to fit',
    !shownArithmetic('With a $200 cart and 10% off, the free-shipping threshold is $180', '$180'));
  check('shownArithmetic: numbers from an earlier sentence do not count', !shownArithmetic('The cart is $200 and the rate is 10%. The total = $180', '$180'));
}

console.log(failed ? `\n${failed} check(s) failed` : '\nall checks passed');
process.exitCode = failed ? 1 : 0;
