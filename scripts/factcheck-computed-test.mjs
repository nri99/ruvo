// Fix 2: computed numbers, user-given times, chained arithmetic, and pure run_python numeric outputs
// must not false-flag, while real unsupported prices, times, years, rounded bounds, wrong math, and
// admission echoes remain flagged. Expected values are worked out independently by hand.
import { Agent } from '../server/agent.js';
import { unsupportedClaims, worthChecking } from '../server/factcheck.js';
import { computedPythonNumbers, evidenceRecords, factEvidence, groundingIssues } from '../server/grounding.js';

let failed = 0;
const check = (name, ok, info = '') => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : ' ' + info}`);
  if (!ok) failed++;
};

const agentClaims = (req, ans, ev = [], role = 'general') => {
  const a = Object.assign(Object.create(Agent.prototype), {
    role,
    evidence: ev,
    messages: [{ role: 'user', content: req }],
    files: [],
    currentRequest: () => req,
    factualContext: () => req,
  });
  return a.factClaims(ans);
};

// 1. Train elapsed & stop subtraction: 9:40 -> 13:15 = 215 min; 2 * 7 = 14 min; 215 - 14 = 201 min.
{
  const req = 'A train leaves at 9:40 and arrives at 13:15. It made 2 stops of 7 minutes each. How many minutes was the train actually moving? Give just the number and a one-line reason.';
  const ans1 = '201\n\nTotal travel time is 215 minutes (9:40 to 13:15); subtract 14 minutes of stops (2 × 7) to get 201 minutes of actual moving time.';
  const ans2 = '201\n\nThe train was on the schedule from 9:40 to 13:15 (215 minutes total), minus 14 minutes of stops (2 × 7), leaving 201 minutes of actual moving time.';
  const c1 = agentClaims(req, ans1);
  const c2 = agentClaims(req, ans2);
  check('train elapsed & subtraction (phrasing 1) has zero false positives', c1.length === 0, JSON.stringify(c1));
  check('train elapsed & subtraction (phrasing 2) has zero false positives', c2.length === 0, JSON.stringify(c2));
  // Wrong answer (250) must still be flagged.
  const wrong = agentClaims(req, '250\n\nTotal travel time is 215 minutes (9:40 to 13:15); subtract 14 minutes to get 250.');
  check('wrong derived number (250) is still flagged', wrong.some((c) => c.value === '250'), JSON.stringify(wrong));
  // Grounding must not assign role='total' to clock time 13:15.
  const gi = groundingIssues('Total travel time is 215 minutes (9:40 to 13:15).', [], { request: req });
  check('grounding does not clash time 13:15 against "Total"', !gi.some((i) => /13:15/.test(String(i.value))), JSON.stringify(gi));
}

// 2. Smoke-test arrival time: 201 km / 67 km/h = 3 hours = 180 minutes; 9:40 + 3h = 12:40 PM.
{
  const req = 'A train leaves at 9:40 and travels 201 km at 67 km/h. When does it arrive?';
  const cPm = agentClaims(req, '12:40 (12:40 PM). At 67 km/h, 201 km takes 3 hours (180 minutes), so leaving at 9:40 it arrives at 12:40 PM.');
  const c24 = agentClaims(req, 'The train travels 201 km / 67 km/h = 3 hours, so leaving at 9:40 it arrives at 12:40.');
  check('derived arrival time 12:40 PM and 180 minutes are not flagged', cPm.length === 0, JSON.stringify(cPm));
  check('24h arrival time 12:40 with explicit division is not flagged', c24.length === 0, JSON.stringify(c24));
  // Unrelated invented arrival time (1:55 PM) must still be flagged.
  const badTime = agentClaims(req, 'At 67 km/h, 201 km takes 3 hours, so leaving at 9:40 it arrives at 1:55 PM.');
  check('wrong arrival time (1:55 PM) is still flagged', badTime.some((c) => c.kind === 'time' && /1:55/.test(c.value)), JSON.stringify(badTime));
  // 1-minute rounding tolerance on derived arrival times (12:41 PM allowed, 12:42 PM flagged).
  const oneMin = agentClaims(req, 'At 67 km/h, 201 km takes 3 hours, so leaving at 9:40 it arrives at 12:41 PM.');
  const twoMin = agentClaims(req, 'At 67 km/h, 201 km takes 3 hours, so leaving at 9:40 it arrives at 12:42 PM.');
  check('derived arrival time within 1 min (12:41 PM) passes and 2 min off (12:42 PM) is flagged',
    !oneMin.some((c) => c.kind === 'time') && twoMin.some((c) => c.kind === 'time'),
    JSON.stringify({ oneMin, twoMin }));
}

// 3. Explicit equation with units: 12 hours × €65 = €780.00.
{
  const req = 'Make an invoice: 12 hours of consulting at €65 per hour, plus 19% VAT.';
  const c = unsupportedClaims('12 hours × €65 = €780.00 (net)', '', req, new Date('2026-11-01T12:00:00Z'));
  check('explicit equation with unit words backs 780.00', !c.some((x) => /780/.test(x.value)), JSON.stringify(c));
  const wrongEq = unsupportedClaims('12 hours × €65 = €810.00 (net)', '', req, new Date('2026-11-01T12:00:00Z'));
  check('wrong explicit equation (810.00) is still flagged', wrongEq.some((x) => /810/.test(x.value)), JSON.stringify(wrongEq));

  // Explicit +, -, * and / equations and chained 2-step arithmetic in the same sentence.
  const opsReq = 'Budget uses 120 and 30 and 5.';
  const opsAns = '120 + 30 = 150, 150 - 20 = 130, 30 * 5 = 150, 120 / 30 = 4.';
  const opsClaims = unsupportedClaims(opsAns, '', opsReq, new Date('2026-11-01T12:00:00Z'));
  check('explicit +, -, *, / equations back derived numbers',
    !opsClaims.some((x) => x.value === '150' || x.value === '4'), JSON.stringify(opsClaims));

  const chainReq = 'Items: 40, 25, and 15.';
  const chainAns = 'Add 40 and 25 to get 65, then add 15 to get 80.';
  const chainClaims = unsupportedClaims(chainAns, '', chainReq, new Date('2026-11-01T12:00:00Z'));
  check('chained 2-step same-sentence arithmetic backs 65 and 80',
    chainClaims.length === 0, JSON.stringify(chainClaims));
}

// 4. Pure run_python numeric output backs plain numbers (primes), never prices/admission/writes/network.
{
  const req = 'Write a Python file primes.py with nth_prime(n). Report nth_prime(1000) and nth_prime(10000).';
  const pyEv = [{ name: 'run_python', args: { code: 'from primes import nth_prime\nprint(nth_prime(1000), nth_prime(10000))' }, result: '[exit code 0]\n7919 104729' }];
  const recs = evidenceRecords(pyEv, { request: req });
  check('computedPythonNumbers extracts 7919 and 104729 and excludes code literals',
    JSON.stringify(computedPythonNumbers(recs).sort()) === JSON.stringify(['104729', '7919']),
    JSON.stringify(computedPythonNumbers(recs)));
  check('primes run_python output backs 7919 and 104729 via factClaims',
    agentClaims(req, 'nth_prime(1000) = 7919\nnth_prime(10000) = 104729', pyEv).length === 0);

  // Prices printed by run_python must NEVER be accepted from [Computed numbers].
  const pricePy = [{ name: 'run_python', args: { code: 'print(f"${41.47:.2f}", 7919)' }, result: '[exit code 0]\n$41.47 7919' }];
  const priceClaims = agentClaims('Compare prices', 'Total is $41.47.', pricePy);
  check('run_python printed price ($41.47) stays flagged', priceClaims.some((c) => c.kind === 'price' && c.value === '$41.47'), JSON.stringify(priceClaims));

  // Failed, network, or file-writing run_python must NOT emit computed numbers.
  const badPy = [
    { name: 'run_python', args: { code: 'print(7919)' }, result: '[exit code 1]\n7919' },
    { name: 'run_python', args: { code: 'import requests\nprint(8888)' }, result: '[exit code 0]\n8888' },
    { name: 'run_python', args: { code: 'open("x.txt","w").write("1")\nprint(9999)' }, result: '[exit code 0]\n9999' },
  ];
  check('failed/network/write run_python emits no computed numbers',
    computedPythonNumbers(evidenceRecords(badPy)).length === 0);

  // Underscore code literal (1_000) and trailing zero (100.00 vs 100) are excluded; genuine computed values kept.
  const litPy = [{ name: 'run_python', args: { code: 'n = 1_000\nprint(n, 100.00, n * 3 + 456)' }, result: '[exit code 0]\n1000 100.00 3456' }];
  check('computedPythonNumbers excludes underscore code literals and trims trailing zeros',
    JSON.stringify(computedPythonNumbers(evidenceRecords(litPy))) === JSON.stringify(['3456']),
    JSON.stringify(computedPythonNumbers(evidenceRecords(litPy))));

  // Temperature role guard: unrelated label must not clash with high/low temperature.
  const tempGi = groundingIssues('Total forecast is 72°F high.', ['High 72°F, Low 55°F.'], { request: 'Weather forecast' });
  check('grounding allows matching temperature role without false clash',
    !tempGi.some((i) => /72/.test(String(i.value))), JSON.stringify(tempGi));

  // Computed numbers never leak into admission/year/rounded-bound checks.
  const fe = factEvidence([{ name: 'run_python', args: { code: 'print("Free admission", 1811, 1200)' }, result: '[exit code 0]\nFree admission 1811 1200' }]);
  check('factEvidence isolates computed numbers line and excludes years', !/\b1811\b/.test(fe) && !/Free admission/.test(fe), fe);
  const roundedCheck = unsupportedClaims('It has over 1,200 reviews.', '[Computed numbers: 1200]', '', new Date('2026-11-01T12:00:00Z'));
  check('rounded bound ("over 1,200") is not exempted by computed numbers', roundedCheck.some((c) => c.rounded && worthChecking([c])), JSON.stringify(roundedCheck));
  const yearCheck = unsupportedClaims('Built in the 1811 uprising.', '[Computed numbers: 1811]', '', new Date('2026-11-01T12:00:00Z'));
  check('historical year (1811) is not exempted by computed numbers', yearCheck.some((c) => c.kind === 'year' && c.value === '1811'), JSON.stringify(yearCheck));
}

// 5. Existing factcheck invariants remain strict.
{
  const invTime = unsupportedClaims('Grab coffee before your 8:40 AM flight home.', 'Tram opens 9:00 AM.', '', new Date('2026-11-01T12:00:00Z'));
  check('invented flight time without derivation stays flagged', invTime.some((c) => c.kind === 'time' && /8:40/.test(c.value)));
  const invPrice = unsupportedClaims('Subtotal is $200, 10% off = $180.', '', 'Calculate invoice', new Date('2026-11-01T12:00:00Z'));
  check('unsourced price arithmetic stays flagged in unsupportedClaims', invPrice.some((c) => c.value === '$200') && invPrice.some((c) => c.value === '$180'));
}

console.log(failed ? `\n${failed} check(s) failed` : '\nall checks passed');
process.exitCode = failed ? 1 : 0;
