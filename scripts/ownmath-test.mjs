// Tests for server/ownmath.js: sums Ruvo proves itself are not sent back, anything it can't prove still is. The expected
// values are worked out by hand. Run: node scripts/ownmath-test.mjs
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { evaluate, ignoredInputs, ownNumbersOnly, provenValues, saidInFile } from '../server/ownmath.js';
import { namedInWorkspace } from '../server/tools/files.js';
import { doubtList, lineOf, ownNumbersNote, sourceLines } from '../server/claimsources.js';
import { Agent } from '../server/agent.js';

let failed = 0;
const check = (name, ok, detail = '') => { if (!ok) failed++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : ` (${detail})`}`); };
const money = (args, text) => ({ name: 'money', kind: 'derived', args, text });
const file = (text) => ({ name: 'read_file', kind: 'source', args: { path: 'a.txt' }, text });
const tip = money({ action: 'split', amount: 86.4, people: 3, tip_percent: 18 }, 'Bill $86.40 + tip 18% $15.55 = $101.95\n- Each of 3 people pays $33.98 (tip $5.18 each)');
const ask = 'Dinner was $86.40. Add an 18% tip and split it between 3 people.';

{ const p = provenValues('Each pays $33.98 of $101.95.', [tip], ask); // 86.40 x 1.18 = 101.952; / 3 = 33.984
  check('a result of Ruvo\'s own calculator on the user\'s numbers is proven', p('$101.95') && p('$33.98') && p('$15.55'));
  check('a value the calculator did not give is not', !p('$102.95') && !p('$34') && !p('$101.90')); }
check('a calculator fed a number from nowhere proves nothing', !provenValues('$118.00', [money({ amount: 100, tip_percent: 18 }, '$118.00')], 'How much with an 18% tip?')('$118.00'));
check('nor does a written-out sum on an amount nobody gave', !provenValues('$100 × 18% = $18', [], 'How much is an 18% tip?')('$18'));
{ const p = provenValues('12 months × $145 = $1,740 more a year, so $1,740 + $250 = $1,990.', [file('The rent goes up by $145 a month. One-time fee: $250.')], 'What does that cost in a year?');
  check('written-out sums from a file, one built on the other', p('$1,740') && p('$1,990')); }
{ const p = provenValues('12 × $145 = $1,840. The deposit of $900 + $145 = $1,045.', [file('The rent goes up by $145 a month.')], 'What does that cost in a year?');
  check('a wrong sum, and a right one that starts from an unknown amount, stay unproven', !p('$1,840') && !p('$1,045') && !p('$900')); }
check('percentages: 20% of $650 is $130', provenValues('Coinsurance: 20% of $650 = $130.', [file('You pay 20%. The bill is $650.')], 'What do I owe?')('$130'));
// 2026-12-24: the script ran without an error and gave a year of $85 a month as $12,240 (right: $1,020).
{ const p = provenValues('A year costs $12,240.', [file('$85 a month'), { name: 'run_python', kind: 'derived', args: { code: 'print(85 * 12 * 12)' }, text: '[exit code 0]\n12240' }], 'What is a year?');
  check('a script\'s output alone proves nothing', !p('$12,240') && !p('12240')); }
check('with a web page in play nothing is proven here: the scope checks decide', !provenValues('$101.95', [tip, { name: 'fetch_url', kind: 'source', args: {}, text: 'x' }], ask)('$101.95'));
check('evaluate: order of operations, brackets, percent, no plain number', Math.abs(evaluate('2 + 3 × 4').value - 14) < 1e-9 && evaluate('(1,450 + 50) / 2').value === 750 && Math.abs(evaluate('200 × 18%').value - 36) < 1e-9 && evaluate('5') === null && evaluate('5 + ') === null && evaluate('5 / 0') === null);

// The whole check, as an answer meets it.
const claims = (answer, evidence, request) => { const a = Object.assign(Object.create(Agent.prototype), { evidence, messages: [{ role: 'user', content: request }], files: [], events: [], role: 'general', workspace: 'C:/ws', taskMemo: null }); a.currentRequest = () => request; a.factualContext = () => ''; a.groundingOptions = () => ({ request, context: '', workspace: 'C:/ws', authoredPaths: [], history: [] }); return a.factClaims(answer).map((c) => c.value); };
const ev = [`money ${JSON.stringify(tip.args)}\n${tip.text}`];
const right = claims('Each person pays **$33.98**. The total comes to $101.95 ($86.40 bill + $15.55 tip), split evenly among 3 people with each contributing $33.98.', ev, ask);
check('the fact check lets the right tip answer through', right.length === 0, right.join(', '));
const wrong = claims('Each person pays **$36.98**. The total comes to $110.95 ($86.40 bill + $15.55 tip), split among 3 people.', ev, ask);
check('and still stops a wrong one', wrong.includes('$110.95') && wrong.includes('$36.98'), wrong.join(', '));

// ---- real answers that were doubted wrongly (2026-12-24, six everyday questions on the live 9B)
const py = (code, text) => ({ name: 'run_python', kind: 'derived', args: { code }, text: `[exit code 0]\n${text}` });
check('a subtraction after a multiplication: $60 × 24 - $200', provenValues('$1,240 total ($60 × 24 - $200 gift card)', [file('$60 a month with a $200 gift card')], 'over 2 years')('$1,240'));
const plan = file('Health plan 2026. Deductible: $1,500 a year. Emergency room copay: $250 a visit, paid first. After the deductible you pay 20% and the plan pays 80%. Out-of-pocket maximum: $6,000.');
{ const good = '- Emergency room copay: **$250**\n- Deductible: **$1,500**\n- Out-of-pocket maximum: $6,000\n- Total: $250 + $1,500 = $1,750';
  check('numbers a one-line file says about the same thing count', ['$250', '$1,500', '$6,000'].every((v) => saidInFile(v, good, [plan])));
  const swapped = '- Deductible: $250\n- Emergency room copay: $1,500';
  check('taken from the sentence next to it they do not', !saidInFile('$250', swapped, [plan]) && !saidInFile('$1,500', swapped, [plan]) && !saidInFile('$300', '- Deductible: $300', [plan]));
  const twice = '**You pay $2,030.**\n- **Coinsurance:** $280 (20% of remaining $1,400)\nThe rule: "After the deductible you pay 20% and the plan pays 80%"';
  check('said twice, one sentence that clearly names it is enough', saidInFile('20%', twice, [plan]) && !saidInFile('20%', '- **Coinsurance:** $280 (20% of remaining $1,400)', [plan]) && !saidInFile('$250', 'Emergency room copay: $250.\nYearly deductible: $250.', [plan]));
  check('nor with a web page in play', !saidInFile('$250', good, [plan, { name: 'fetch_url', kind: 'source', text: '' }])); }
{ const code = 'rent = 1450\nfee = 75 + 3 * 10\nprint(f"Total owed: ${rent + fee:.2f}")', lines = file('Rent is $1,450. The late fee is $75, plus $10 a day.');
  check('a script on the user\'s own numbers, a general number used once', provenValues('You owe $1,555.', [lines, py(code, 'Total owed: $1555.00')], 'I pay on the 9th, 3 days late')('$1,555'));
  const twice = py('print(85 * 12 * 12)', 'Total cost over a year: $12240');
  check('the same general number twice is no proof, not even after the answer writes it itself', !provenValues('$85 × 12 = $1,020. The script said $12,240.', [file('$85 a month'), twice], 'What is a year?')('$12,240'));
  check('nor is an amount a script made up', !provenValues('$118', [py('amount = 100\nprint(amount * 118 / 100)', '118.0')], 'How much with an 18% tip?')('$118'));
  const fixed = py('print(85 * 12)', 'Total cost over a year: $1020');
  check('a run corrected by a later one counts for nothing', !provenValues('$12,240', [file('$85, 12 payments'), twice, fixed], 'a year?')('$12,240') && provenValues('$1,020', [file('$85, 12 payments'), twice, fixed], 'a year?')('$1,020')); }
{ const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'ruvo-named-'));
  try {
    fs.writeFileSync(path.join(ws, 'lease.txt'), 'x');
    check('a named file in the workspace is not looked for in the user\'s own documents', /is in your workspace/.test(namedInWorkspace('lease.txt', ws)) && /is in your workspace/.test(namedInWorkspace('read lease.txt', ws)) && namedInWorkspace('lease pets deposit', ws) === '' && namedInWorkspace('other.txt', ws) === '' && namedInWorkspace('lease.txt', '') === '');
  } finally { fs.rmSync(ws, { recursive: true, force: true }); } }

// ---- numbers the user gave and no calculation used
{ const rules = file('You earn 1.25 PTO days a month. Up to 5 unused days carry over.'), ask = 'I was hired on March 16, 2026 and took 4 days off. How many carry over?';
  const without = py('earned = 9 * 1.25  # 4 days off do not count\nprint("4 days", earned - 5)', '6.25'), withIt = py('print(9 * 1.25 - 4 - 5)', '2.25');
  check('days off left out of the calculation are found, also when only a comment or a text names them', ignoredInputs(ask, '6.25 forfeited', [rules, without]).map((x) => x.value).join() === '4');
  check('used in the script, or in a sum in the answer, they are not', !ignoredInputs(ask, '2.25', [rules, withIt]).length && !ignoredInputs(ask, '11.25 - 4 = 7.25', [rules, without]).length);
  check('a condition, a date or a changed unit is no left-out number', !ignoredInputs('Shipping is free on orders over $25. I paid 20% over 2 years since May 4.', 'x', [rules, py('print(50 * 0.2 * 24)', '240')]).length); }

// ---- the note that sends an answer back (2026-12-24: 20 of 22 saved answers about the user's own numbers were followed by a web search)
const lease = file('Late fee: $75 after the 5th day, plus $10 for each additional day.\nMonthly rent is $1,450.');
check('own numbers only: files and calculators yes; a web page, or no tool at all, no', ownNumbersOnly([lease, tip]) && !ownNumbersOnly([lease, { name: 'web_search' }]) && !ownNumbersOnly([]) && !ownNumbersOnly([{ name: 'user' }]));
const doubt = { value: '$95', kind: 'price' }, draft = 'Your late fee on the 7th:\n- The late fee is $95 for one additional day';
{ const [q] = sourceLines(doubt, draft, [lease]);
  check('the source line about the doubted thing is quoted, not another line with a price', q?.text.startsWith('Late fee: $75') && q.from === 'a.txt' && !q.same, JSON.stringify(q)); }
check('nothing about it: said plainly', /\$12 \(price\)\n {2}Nothing you read mentions this\./.test(doubtList([{ value: '$12', kind: 'price' }], 'Parking garage downtown: $12', [`read_file {"path":"a.txt"}\n${lease.text}`])));
check('the line of a value comes with its heading', lineOf('**Fees**\nfirst\n- Late: $95', '$95') === '**Fees** - Late: $95' && lineOf('x', '$95') === '');
{ const note = ownNumbersNote([doubt], draft, [`read_file {"path":"a.txt"}\n${lease.text}`], { tools: ['money', 'dates', 'run_python'] });
  check('the note names the doubt, quotes the file, rules out the web and sends sums and days to the tools', /\$95 \(price\)/.test(note) && /Late fee: \$75/.test(note) && /do not search the web/.test(note) && /a sum with money and a date or a number of days with dates/.test(note)); }
check('it never names a tool the agent does not have', /a sum with run_python and a date or a number of days with run_python/.test(ownNumbersNote([doubt], draft, [], { tools: ['run_python', 'web_search'] })) && !/run_python|with money|with dates/.test(ownNumbersNote([doubt], draft, [], { tools: ['read_file'] })));
check('ten long doubts stay a short note', ownNumbersNote(Array.from({ length: 30 }, () => doubt), draft, [`read_file {"path":"a.txt"}\n${`${lease.text} ${'more about the late fee for one additional day '.repeat(40)}\n`.repeat(50)}`]).length < 6000);

console.log(failed ? `\n${failed} check(s) failed` : '\nall checks passed');
process.exit(failed ? 1 : 0);
