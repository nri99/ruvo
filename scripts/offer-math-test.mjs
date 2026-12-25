// Comparing offers, sharing costs, payoff plans and resale profit against a second way of working each out. Fixed seed.
const { moneyMath, flipMetrics, amortization } = await import('../server/money.js');
const ask = async (a) => { try { return String(await moneyMath(a)); } catch (e) { return `ERROR ${e.message}`; } };
let s = 4242; const R = (n) => { s = (s * 1103515245 + 12345) % 2147483648; return Math.floor((s / 2147483648) * n); };
const seen = {}; let cases = 0;
const bug = (k, args, want, got) => { (seen[k] ||= { n: 0, args: JSON.stringify(args), want, got: String(got).replace(/\s+/g, ' ').slice(0, 330) }).n++; };
const c = (n) => Math.round(n * 100 + 1e-6) / 100, usd = (n) => `$${c(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
// ---- offers: every payment written down one by one
for (let i = 0; i < 300; i++) {
  const months = [1, 6, 12, 18, 24, 36][R(6)], options = Array.from({ length: 2 + R(3) }, (_, k) => ({ name: `Plan ${'ABCDE'[k]}`, price: 500 + R(9000), per: ['month', 'year', 'once'][R(3)], fees: R(2) ? [{ name: 'sign-up', amount: R(9000), per: 'once' }, { name: 'service', amount: R(5000), per: ['month', 'year'][R(2)] }] : [] }));
  const pays = (per) => { let n = 0; for (let m = 0; m < months; m++) if (per === 'month' || (per === 'year' && m % 12 === 0) || (per === 'once' && m === 0)) n++; return n; };
  const totals = options.map((o) => [o.name, (o.price * pays(o.per) + o.fees.reduce((x, f) => x + f.amount * pays(f.per), 0)) / 100]).sort((x, y) => x[1] - y[1]);
  const a = { action: 'compare', months, options: options.map((o) => ({ ...o, price: o.price / 100, fees: o.fees.map((f) => ({ ...f, amount: f.amount / 100 })) })) }, got = await ask(a); cases++;
  for (const [name, t] of totals) if (!got.includes(`${name}: ${usd(t)}`)) { bug('compare total', a, `${name} ${usd(t)}`, got.slice(got.indexOf('Compared over'))); break; }
  if (totals[1][1] - totals[0][1] > 0.01 && !got.includes(`Cheapest: ${totals[0][0]} at`)) bug('compare cheapest', a, totals[0][0], got);
}
// ---- as a model writes them
const T = async (name, a, want) => { cases++; const got = await ask({ action: 'compare', ...a }); for (const w of want) if (!got.includes(w)) { bug(name, a, w, got.startsWith('ERROR') ? got : got.slice(got.indexOf('Compared over'))); return; } };
await T('prices as text', { months: 12, options: [{ name: 'A', price: '$45.00', per: 'monthly' }, { name: 'B', price: '1,200', per: 'yearly' }] }, ['A: $540.00', 'B: $1,200.00']);
await T('"/mo" and "per month"', { months: 12, options: [{ name: 'A', price: 45, per: '/mo' }, { name: 'B', price: 40, per: 'per month' }] }, ['A: $540.00', 'B: $480.00']);
await T('insurance every six months', { months: 12, options: [{ name: 'A', price: 634, per: '6 months' }, { name: 'B', price: 110, per: 'month' }] }, ['A: $1,268.00', 'B: $1,320.00']);
await T('quarterly', { months: 12, options: [{ name: 'A', price: 90, per: 'quarter' }, { name: 'B', price: 35, per: 'month' }] }, ['A: $360.00', 'B: $420.00']);
await T('every two weeks (26 a year)', { months: 12, options: [{ name: 'A', price: 20, per: 'biweekly' }, { name: 'B', price: 45, per: 'month' }] }, ['A: $520.00', 'B: $540.00']);
await T('a hotel with a resort fee a night', { nights: 3, options: [{ name: 'A', price: 120, per: 'night', resort_fee: 30 }, { name: 'B', price: 140, per: 'night' }] }, ['A: $450.00', 'B: $420.00', 'Cheapest: B']);
{ const a = { action: 'compare', months: 24, options: [{ name: 'A', price: 45 }, { name: 'B', price: 30, fees: [{ name: 'activation', amount: 35 }] }] }, got = await ask(a); cases++; if (!/ERROR.*\bper\b/.test(got) && !got.includes('A: $1,080.00')) bug('a plan over 24 months without saying "per month" counts as one payment', a, 'a question, or $1,080.00', got.slice(got.indexOf('Compared over'))); }
{ const a = { action: 'compare', options: [{ name: 'A', price: 799 }, { name: 'B', price: 749, shipping: 60 }] }, got = await ask(a); cases++; if (!got.includes('Cheapest: A at $799.00')) bug('two things bought once', a, 'A at $799.00', got); }
// ---- sharing: every way tried
for (let i = 0; i < 120; i++) {
  const k = 2 + R(2), items = Array.from({ length: 3 + R(5) }, (_, j) => ({ name: `i${j}`, amount: 1 + R(60) })), a = { action: 'share', items, people: k }; let best = Infinity;
  for (let code = 0; code < k ** items.length; code++) { const t = Array(k).fill(0); let x = code; for (const it of items) { t[x % k] += it.amount; x = Math.floor(x / k); } best = Math.min(best, t.reduce((p, y) => p + y * y, 0)); }
  const got = await ask(a), sums = [...got.matchAll(/^- Person \d+: ([\d.]+)/gm)].map((m) => Number(m[1])), given = [...got.matchAll(/^Person \d+, (i\d+), /gm)].map((m) => m[1]); cases++;
  if (sums.reduce((p, y) => p + y * y, 0) !== best || given.sort().join() !== items.map((x) => x.name).sort().join()) bug('share most even', a, best, got);
}
// ---- payoff with an extra payment, month by month in cents
for (let i = 0; i < 150; i++) {
  const amount = 500 + R(30000), rate = R(2900) / 100, monthly_payment = Math.ceil(amount * (rate / 1200) + 20 + R(600)), extra_payment = R(2) ? R(200) : 0, a = { amount, rate, monthly_payment, extra_payment };
  let b = amount * 100, interest = 0, m = 0; while (b > 0 && m < 1300) { const x = Math.floor((b * rate) / 1200 + 0.5 + 1e-9); interest += x; b = b + x - Math.min(b + x, (monthly_payment + extra_payment) * 100); m++; }
  cases++; if (m >= 1200) continue; let got; try { got = amortization(a); } catch (e) { got = { error: e.message }; }
  if (got.months !== m || Math.abs(got.interest - interest / 100) > 0.02 * m + 0.01) bug('payoff', a, `${m} months, ${interest / 100}`, JSON.stringify({ months: got.months, interest: got.interest, error: got.error }));
}
// ---- resale profit: money in, money out
for (let i = 0; i < 200; i++) {
  const plat = [['ebay', 13.25, 0.3], ['mercari', 10, 0], ['stockx', 12, 0], ['local', 0, 0]][R(4)], buy = R(20000) / 100, sell = 1 + R(40000) / 100, tax = R(3) ? 0 : 7.5, ship = R(2) ? R(1500) / 100 : 0;
  const want = c(c(sell - c(sell * plat[1] / 100 + plat[2]) - ship) - c(buy + c(buy * tax / 100))), a = { buy_price: buy, sell_price: sell, platform: plat[0], buy_tax_percent: tax, sell_shipping: ship }, got = flipMetrics(a); cases++;
  if (Math.abs(got.netProfit - want) > 0.011) bug(`flip ${plat[0]}`, a, want, got.netProfit);
}
let failed = Object.keys(seen).length;
for (const [k, v] of Object.entries(seen)) console.log(`FAIL ${k}: ${v.n} cases, e.g. ${v.args.slice(0, 260)} (want ${v.want}; got ${v.got})`);
if (cases < 770) failed++;
console.log(`${cases < 770 ? 'FAIL' : 'ok  '} ${cases} offers, shares, payoffs and profits compared`);
console.log(failed ? `\n${failed} check(s) failed` : '\nall checks passed');
process.exit(failed ? 1 : 0);
