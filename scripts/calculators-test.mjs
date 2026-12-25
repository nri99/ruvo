// Dates, money and units against a second, independent way of working each one out (counting day by day, month by month,
// published conversion factors). 1,952 random cases with a fixed seed, in a time zone that changes its clock: one in eleven
// date sums over an autumn change was a day early when this was written (2026-12-24).
process.env.TZ = 'America/Chicago';
const { createTools } = await import('../server/tools.js');
const agent = { workspace: '.', messages: [], extraTools: [], currentRequest: () => '', hub: { broadcast() {} } }, tools = createTools(agent);
const ask = async (n, a) => { try { const r = await tools[n].run(a, {}); return typeof r === 'string' ? r : r?.text ?? JSON.stringify(r); } catch (e) { return `ERROR ${e.message}`; } };
let s = 99; const R = (n) => { s = (s * 1103515245 + 12345) % 2147483648; return Math.floor((s / 2147483648) * n); };
const seen = {}; let cases = 0;
const bug = (name, args, want, got) => { (seen[name] ||= { n: 0, args: JSON.stringify(args), want, got: String(got).replace(/\s+/g, ' ').slice(0, 260) }).n++; };
const iso = (d) => d.toISOString().slice(0, 10), day = (y, m, d) => new Date(Date.UTC(y, m, d)), nums = (t) => (String(t).match(/-?\d[\d,]*(?:\.\d+)?/g) || []).map((x) => Number(x.replace(/,/g, '')));
const shows = (t, w) => { const [y, m, d] = w.split('-').map(Number); return t.includes(w) || t.includes(`${['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'][m - 1]} ${d}, ${y}`); };
const has = (t, v, eps = 0.005) => nums(t).some((n) => Math.abs(Math.abs(n) - Math.abs(v)) <= eps + 1e-9);
const MD = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31], len = (y, m) => (m === 1 && ((y % 4 === 0 && y % 100 !== 0) || y % 400 === 0) ? 29 : MD[m]);
for (let i = 0; i < 400; i++) { // adding: days by counting, months to the same day or the month's last
  const y = 2020 + R(12), m = R(12), d = 1 + R(len(y, m)), start = iso(day(y, m, d)), unit = ['days', 'weeks', 'months', 'years'][R(4)], amount = R(80) - 40; cases++;
  let want; if (unit === 'days' || unit === 'weeks') { const x = day(y, m, d); for (let k = 0; k < Math.abs(amount) * (unit === 'weeks' ? 7 : 1); k++) x.setUTCDate(x.getUTCDate() + Math.sign(amount)); want = iso(x); } else { const all = y * 12 + m + amount * (unit === 'years' ? 12 : 1), yy = Math.floor(all / 12), mm = all - yy * 12; want = iso(day(yy, mm, Math.min(d, len(yy, mm)))); }
  const a = { action: 'add', date: start, amount, unit }, got = await ask('dates', a); if (!shows(got, want)) bug('dates add', a, want, got); }
for (let i = 0; i < 300; i++) { // between: every day counted
  const a0 = day(2020 + R(10), R(12), 1 + R(28)), n = R(900), b0 = new Date(+a0 + n * 864e5), a = { action: 'between', start: iso(a0), end: iso(b0) }, got = await ask('dates', a); cases++;
  if (n && !new RegExp(`(?<!\\d)${n.toLocaleString('en-US')}(?:\\b)|(?<!\\d)${n}\\b`).test(got)) bug('dates between', a, `${n} days`, got); }
for (let i = 0; i < 120; i++) { // the next Fridays, the next 31sts
  const from = day(2024 + R(4), R(12), 1 + R(28)), wd = R(7), a = { action: 'occurrences', weekday: ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'][wd], after: iso(from), count: 3 }, want = []; const x = new Date(+from); while (want.length < 3) { x.setUTCDate(x.getUTCDate() + 1); if (x.getUTCDay() === wd) want.push(iso(x)); }
  const got = await ask('dates', a); cases++; if (!want.every((w) => shows(got, w))) bug('dates weekdays', a, want.join(), got);
  const dom = 1 + R(31), b = { action: 'occurrences', day_of_month: dom, after: iso(from), count: 3 }, w2 = []; let y = from.getUTCFullYear(), m = from.getUTCMonth(); while (w2.length < 3) { const c = day(y, m, Math.min(dom, len(y, m))); if (+c > +from) w2.push(iso(c)); if (++m > 11) { m = 0; y++; } }
  const g2 = await ask('dates', b); cases++; if (!w2.every((w) => shows(g2, w))) bug('dates day of month', b, w2.join(), g2); }
for (let i = 0; i < 200; i++) { // a bill with tax and tip
  const amount = (500 + R(40000)) / 100, tax = R(1100) / 100, tip = R(30), people = 1 + R(8), onTotal = R(2) === 1, taxed = amount * tax / 100, tipped = (onTotal ? amount + taxed : amount) * tip / 100, total = Math.round((amount + taxed + tipped) * 100) / 100, a = { action: 'split', amount, tax_percent: tax, tip_percent: tip, people, tip_on_total: onTotal }, got = await ask('money', a); cases++;
  if (!has(got, total, 0.011)) bug('money split total', a, total, got); if (!has(got, total / people, 0.011)) bug('money split each', a, total / people, got); }
for (let i = 0; i < 150; i++) { // a loan, month by month
  const amount = 1000 + R(400000), rate = [0, R(2500) / 100][R(6) ? 1 : 0], months = 6 + R(355), r = rate / 1200, pay = r ? amount * r / (1 - (1 + r) ** -months) : amount / months, a = { action: 'loan', amount, rate, months }, got = await ask('money', a); cases++;
  if (!has(got, pay, 0.011)) bug('money loan payment', a, pay.toFixed(2), got); if (!has(got, pay * months - amount, Math.max(1.01, months * 0.0051))) bug('money loan interest', a, (pay * months - amount).toFixed(2), got); }
for (let i = 0; i < 150; i++) { // saving every month
  const amount = R(20000), monthly = R(1500), rate = R(900) / 100, months = 1 + R(240); let end = amount, begin = amount; for (let k = 0; k < months; k++) { end = end * (1 + rate / 1200) + monthly; begin = (begin + monthly) * (1 + rate / 1200); }
  const a = { action: 'savings', amount, monthly, rate, months }, got = await ask('money', a); cases++; if (!has(got, end, Math.max(0.02, end * 1e-6)) && !has(got, begin, Math.max(0.02, end * 1e-6))) bug('money savings', a, `${end.toFixed(2)} or ${begin.toFixed(2)}`, got); }
for (let i = 0; i < 200; i++) { // percent up or down
  const from = 1 + R(100000) / 10, to = R(100000) / 10, p = ((to - from) / from) * 100, a = { action: 'percent', from, to }, got = await ask('money', a); cases++; if (!has(got, p, 0.051)) bug('money percent', a, p.toFixed(2), got); }
for (let i = 0; i < 200; i++) { // a late rent, day by day
  const amount = 500 + R(3000), after = 1 + R(6), paid = 1 + R(28), fee = R(150), per = R(3) ? R(25) : 0, cap = R(3) ? 0 : 50 + R(200); let late = 0; for (let d = 1; d <= paid; d++) if (d > after) late += d === after + 1 ? fee : per; if (cap) late = Math.min(late, cap);
  const a = { action: 'late_fee', amount, due_day: 1, late_after_day: after, paid_day: paid, fee, per_day: per, ...(cap ? { cap } : {}) }, got = await ask('money', a); cases++; if (!has(got, amount + late)) bug('money late fee', a, amount + late, got); }
const U = [['miles', 'km', 1.609344], ['km', 'miles', 1 / 1.609344], ['lb', 'kg', 0.45359237], ['kg', 'lb', 1 / 0.45359237], ['oz', 'g', 28.349523125], ['ft', 'm', 0.3048], ['in', 'cm', 2.54], ['yd', 'm', 0.9144], ['cups', 'ml', 236.5882365], ['tbsp', 'ml', 14.78676478], ['tsp', 'ml', 4.92892159], ['gal', 'l', 3.785411784], ['fl oz', 'ml', 29.5735295625], ['pint', 'ml', 473.176473], ['quart', 'l', 0.946352946], ['sq ft', 'sq m', 0.09290304], ['acre', 'sq m', 4046.8564224], ['hectare', 'acre', 2.4710538147], ['mph', 'km/h', 1.609344], ['knots', 'mph', 1.150779448], ['m/s', 'km/h', 3.6], ['kcal', 'kJ', 4.184], ['stone', 'lb', 14], ['ton', 'lb', 2000], ['tonne', 'kg', 1000], ['nautical miles', 'km', 1.852], ['GB', 'MB', 1000], ['GiB', 'MiB', 1024], ['cups', 'tbsp', 16], ['tbsp', 'tsp', 3], ['gal', 'cups', 16], ['mm', 'in', 1 / 25.4], ['sq miles', 'acres', 640], ['kWh', 'kJ', 3600]];
for (const [from, to, k] of U) for (const value of [1, 2.5, 137]) { const a = { value, from, to }, got = await ask('units', a), w = value * k; cases++; if (!has(got, w, Math.max(0.006, w * 0.0006))) bug(`units ${from} to ${to}`, a, w, got); }
for (const [f, c] of [[32, 0], [212, 100], [-40, -40], [98.6, 37], [350, 176.67]]) { const a = { value: f, from: 'F', to: 'C' }, got = await ask('units', a); cases++; if (!has(got, c, 0.06)) bug('units F to C', a, c, got); const b = { value: c, from: 'C', to: 'F' }, g = await ask('units', b); cases++; if (!has(g, f, 0.1)) bug('units C to F', b, f, g); }
let failed = Object.keys(seen).length;
for (const [k, v] of Object.entries(seen)) console.log(`FAIL ${k}: ${v.n} cases, e.g. ${v.args} (want ${v.want}; got ${v.got})`);
const changes = new Date(2026, 0, 1).getTimezoneOffset() !== new Date(2026, 6, 1).getTimezoneOffset();
if (!changes) failed++;
console.log(`${changes ? 'ok  ' : 'FAIL'} the test runs in a time zone that changes its clock`);
if (cases < 1900) failed++;
console.log(`${cases >= 1900 ? 'ok  ' : 'FAIL'} ${cases} cases compared`);
console.log(failed ? `\n${failed} check(s) failed` : '\nall checks passed');
process.exit(failed ? 1 : 0);
