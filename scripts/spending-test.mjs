// Subscriptions, bills and spending from a made-up year of statements; what should come out was decided first, by hand.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
process.env.TZ = 'America/Chicago';
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ruvo-spend-'));
process.env.AGENT_STUDIO_DATA = path.join(tmp, 'data');
process.env.AGENT_STUDIO_TRANSACTIONS_FILE = path.join(tmp, 't.json');
const { categorize, readStatement, recurring, summary } = await import('../server/transactions.js');
let failed = 0;
const say = (n, ok, got) => { if (!ok) failed++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${n}${ok ? '' : ` (got ${String(got).replace(/\s+/g, ' ').slice(0, 330)})`}`); };
const two = (n) => String(n).padStart(2, '0'), M = (day, desc, amounts, from = 1) => amounts.map((a, i) => [`2026-${two(from + i)}-${two(day)}`, desc, a]).filter((r) => r[2]);
const rows = [
  ...M(5, 'NETFLIX.COM 866-579-7172 CA', [-15.49, -15.49, -15.49, -15.49, -15.49, -15.49, -17.99, -17.99, -17.99, -17.99, -17.99, -17.99]),
  ...M(9, 'GULF ELECTRIC COMPANY WEB PMT', [-142.1, -131.5, -98.2, -84.7, -91.3, -128.8, -171.4, -178.9, -150.2, -101.6, -88.4, -119.3]),
  ...M(3, 'APPLE.COM/BILL 866-712-7753 CA', Array(12).fill(-2.99)), ...M(18, 'APPLE.COM/BILL 866-712-7753 CA', Array(12).fill(-10.99)),
  ...M(12, 'HULU 877-8244858 CA', [-9.99, -9.99, -9.99, -9.99]), // canceled after April
  ...M(1, 'OAKWOOD APARTMENTS RENT', Array(12).fill(-1450)),
  ...M(20, 'SPOTIFY P2A3B4C5D6', [-11.99, -11.99, -11.99], 1), ...M(20, 'SPOTIFY P9F8E7D6C5', Array(9).fill(-11.99), 4),
  ['2026-02-10', 'STATE FARM INSURANCE', -612], ['2026-08-10', 'STATE FARM INSURANCE', -634],
  ['2026-03-14', 'AMAZON PRIME*2K4AB1', -139], ['2025-03-14', 'AMAZON PRIME*1K4AB1', -139],
  ...Array.from({ length: 12 }, (_, i) => { const d = new Date(2026, 6, 17 + i * 14); return [`${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`, 'FORD MOTOR CREDIT AUTO LOAN', -210.5]; }),
  ['2026-01-04', 'PUBLIX #1234', -82.11], ['2026-01-19', 'PUBLIX #1234', -45.02], ['2026-02-02', 'PUBLIX #0077', -133.9], ['2026-04-27', 'PUBLIX #1234', -20.4], ['2026-09-13', 'PUBLIX #1234', -61.75],
  ['2026-06-02', 'CHIPOTLE 1423', -13.4], ['2026-07-05', 'CHIPOTLE 1423', -12.9], ['2026-08-01', 'CHIPOTLE 1423', -14.1],
];
const f = path.join(tmp, 's.csv');
fs.writeFileSync(f, `Date,Description,Amount\n${rows.map((r) => `${r[0]},${r[1]},${r[2]}`).join('\n')}\n2026-12-28,PAYROLL ACME,2500.00\n`);
const list = readStatement(f), rec = recurring(list), of = (re) => rec.filter((r) => re.test(r.title)), line = (l) => l.map((r) => `${r.title} ${r.amount} ${r.every} ${r.kind}${r.ended ? ' ended' : ''}`).join(' ; ') || 'nothing';
say('Netflix after its price went up', line(of(/NETFLIX/)) === 'NETFLIX.COM 866-579-7172 CA 17.99 monthly subscription', line(of(/NETFLIX/)));
say('an electric bill that differs every month is a bill', of(/ELECTRIC/).length === 1 && of(/ELECTRIC/)[0].kind === 'bill' && of(/ELECTRIC/)[0].every === 'monthly', line(of(/ELECTRIC/)));
say('two Apple subscriptions are two', of(/APPLE/).map((r) => `${r.amount} ${r.every}`).sort().join() === '10.99 monthly,2.99 monthly', line(of(/APPLE/)));
say('Hulu, canceled in April, is not a running subscription', !of(/HULU/).some((r) => !r.ended), line(of(/HULU/)));
say('rent', of(/OAKWOOD/).map((r) => `${r.amount} ${r.every} ${r.kind}`).join() === '1450 monthly bill', line(of(/OAKWOOD/)));
say('Spotify with a new code each time is one', of(/SPOTIFY/).map((r) => `${r.amount} ${r.every}`).join() === '11.99 monthly', line(of(/SPOTIFY/)));
say('insurance every six months', of(/STATE FARM/).map((r) => `${r.amount} ${r.every}`).join() === '634 every 6 months', line(of(/STATE FARM/)));
say('a yearly membership', of(/PRIME/).map((r) => `${r.amount} ${r.every}`).join() === '139 yearly', line(of(/PRIME/)));
say('a loan every two weeks', of(/FORD/).map((r) => `${r.amount} ${r.every}`).join() === '210.5 biweekly', line(of(/FORD/)));
say('groceries are no subscription', !of(/PUBLIX/).length, line(of(/PUBLIX/)));
say('three burritos are no subscription or bill', !of(/CHIPOTLE/).some((r) => r.kind !== 'repeat purchase'), line(of(/CHIPOTLE/)));
{ // through the tool: what they cost a month (15.49 to 17.99 + 2.99 + 10.99 + 11.99 + 139 a year / 12), and what stopped
  const { createTools } = await import('../server/tools.js'), t = createTools({ workspace: tmp, model: 'local', messages: [], extraTools: [], currentRequest: () => '', hub: { broadcast() {} } }).transactions;
  const out = String(await t.run({ action: 'recurring', path: f, save: false }, {}));
  say('the monthly sum counts the yearly one with a twelfth: 43.96 + 11.58', /Subscriptions \(about \$55\.54 a month\)/.test(out), out.slice(0, 200));
  say('a canceled one is named as such', /No longer charged[^\n]*HULU[^\n]*2026-04-12/.test(out), out.slice(-300)); }
{ // checking and card together: nothing counts twice
  const a = [['2026-05-01', 'PAYROLL ACME', 2500], ['2026-05-02', 'OAKWOOD APARTMENTS RENT', -1450], ['2026-05-20', 'CHASE CREDIT CRD AUTOPAY', -300], ['2026-05-21', 'TRANSFER TO SAVINGS', -200], ['2026-05-05', 'PUBLIX #1', -100], ['2026-05-06', 'TARGET 0012', -230], ['2026-05-08', 'TARGET 0012 REFUND', 30], ['2026-05-20', 'PAYMENT THANK YOU', 300]];
  fs.writeFileSync(f, `Date,Description,Amount\n${a.map((r) => r.join(',')).join('\n')}\n`); const s = summary({ list: readStatement(f) });
  say('spent 1,750 (rent 1450, food 100, shop 230 less 30 back), income 2,500', /2026-05: spent \$1750\.00, income \$2500\.00/.test(s), s); }
const C = { Groceries: ['WM SUPERCENTER #1234', 'WAL-MART #5678', 'ALDI 72012', 'TRADER JOE S #123', 'KROGER #456', 'SAMS CLUB #6789', 'COSTCO WHSE #0123', 'WINN-DIXIE #0456', 'WHOLEFDS MKT 10234', 'INSTACART', 'LIDL #1102', 'SPROUTS FARMERS MAR', 'PIGGLY WIGGLY #9'],
  'Gas and auto': ['SHELL OIL 57444', 'SHELL SERVICE STATION', 'COSTCO GAS #0123', 'SAMSCLUB FUEL 6789', 'KROGER FUEL CTR 456', 'CIRCLE K # 07452', 'EXXONMOBIL 9983', 'CHEVRON 0093', 'WM FUEL 1234', '7-ELEVEN 34567', 'BUC-EE S #41', 'AUTOZONE #1234', 'VALVOLINE INSTANT OIL', 'MURPHY USA 7123'],
  Dining: ['MCDONALD S F1234', 'STARBUCKS STORE 01234', 'TST* THE OYSTER BAR', 'SQ *CORNER COFFEE', 'DOORDASH*CHIPOTLE', 'UBER EATS', 'CHICK-FIL-A #01234', 'WAFFLE HOUSE 0123', 'FIVE GUYS 1234', 'ZAXBYS 01234', 'DOMINO S 1234', 'IHOP #1234', 'WINGSTOP 123', 'JERSEY MIKES 1201'],
  Travel: ['DELTA AIR 0062345678901', 'SOUTHWES 5262345678901', 'UBER TRIP', 'LYFT *RIDE SUN 9PM', 'AIRBNB HMABCD1234', 'HAMPTON INN', 'ENTERPRISE RENT-A-CAR', 'HOLIDAY INN EXPRESS'],
  Shopping: ['AMZN MKTP US*2K3AB4', 'TARGET 00012345', 'BESTBUYCOM8061234', 'THE HOME DEPOT #6301', 'LOWES #00907', 'ROSS STORES #123', 'WALGREENS #1234', 'DOLLAR GENERAL #123', 'TJMAXX #0123', 'CVS/PHARMACY #01234', 'KOHLS #0456', 'MARSHALLS #0321', 'ACE HARDWARE 1234'],
  Subscriptions: ['NETFLIX.COM', 'Spotify USA', 'APPLE.COM/BILL', 'GOOGLE *YouTubePremium', 'HULU 8774858', 'DISNEY PLUS', 'AUDIBLE*2K3AB4', 'PLANET FIT CLUB FEES', 'ADOBE *CREATIVE CLOUD', 'MICROSOFT*365'],
  'Utilities and phone': ['VERIZON WRLS MYACCT', 'TMOBILE*AUTO PAY', 'ATT*BILL PAYMENT', 'COX SPRINGFIELD COMM', 'FLORIDA POWER LIGHT', 'RIVER COUNTY UTIL'],
  Health: ['LAKESIDE HOSPITAL', 'ASPEN DENTAL 123', 'LABCORP 8001234'], Insurance: ['GEICO *AUTO', 'STATE FARM INSURANCE', 'PROGRESSIVE INS'], Transfers: ['ZELLE TO JANE', 'VENMO PAYMENT', 'TRANSFER TO SAVINGS'], 'Fees and interest': ['INTEREST CHARGE ON PURCHASES', 'FOREIGN TRANSACTION FEE', 'OVERDRAFT FEE'] };
let n = 0; const wrong = []; for (const [want, l] of Object.entries(C)) for (const d of l) { n++; const got = categorize({ description: d, amount: -20 }); if (got !== want) wrong.push(`${d}: ${got} instead of ${want}`); }
say(`${n} merchants as statements write them, each in its category`, !wrong.length, wrong.join('; '));
fs.rmSync(tmp, { recursive: true, force: true });
console.log(failed ? `\n${failed} check(s) failed` : '\nall checks passed');
process.exit(failed ? 1 : 0);
