// transactions import_page: a bank page's transactions table into the spending history (read-only).
// Run: node scripts/bank-page-test.mjs  (a local test page; data/transactions.json is never written)
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright';
import { AgentBrowser } from '../server/browser.js';
import { readStatement, tablesToCsv } from '../server/transactions.js';

let failed = 0;
const check = (name, ok, info = '') => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${info && !ok ? ` (${info})` : ''}`); if (!ok) failed++; };
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bank-'));
const year = new Date().getFullYear();

const browser = await chromium.launch();
const page = await browser.newPage();
const reader = Object.create(AgentBrowser.prototype);
reader.getPage = async () => page;

// A plain <table>, a small "pending" box, and an account summary that isn't a transactions table.
await page.setContent(`<!doctype html><body>
<table><tr><th>Account</th><th>Balance</th></tr><tr><td>Checking</td><td>$1,204.55</td></tr></table>
<h2>Pending</h2><table><tr><th>Date</th><th>Description</th><th>Amount</th></tr><tr><td>10/22/${year}</td><td>SHELL OIL</td><td>-$41.20</td></tr></table>
<h2>Posted</h2><table><tr><th>Date</th><th>Description</th><th>Amount</th></tr>
<tr><td>10/20/${year}</td><td>PUBLIX #1234</td><td>-$86.40</td></tr>
<tr><td>10/18/${year}</td><td>ACME CORP PAYROLL</td><td>$1,950.00</td></tr>
<tr><td>10/15/${year}</td><td>NETFLIX.COM</td><td>-$15.49</td></tr></table></body>`);
let csv = tablesToCsv(await reader.pageTables());
fs.writeFileSync(path.join(dir, 'a.csv'), csv);
let list = readStatement(path.join(dir, 'a.csv')).list || readStatement(path.join(dir, 'a.csv'));
const tx = Array.isArray(list) ? list : list.transactions || [];
check('the biggest transactions table is read, not the balance or pending box', tx.length === 3, csv);
check('amounts and signs kept (spending negative, pay positive)', tx.some((t) => t.amount === -86.4) && tx.some((t) => t.amount === 1950));
check('categorized like a downloaded statement', tx.some((t) => /dining|groceries|food/i.test(t.category || '')) || tx.every((t) => t.category), JSON.stringify(tx.map((t) => t.category)));

// A bank grid built from divs, with "Oct 21" style dates.
await page.setContent(`<!doctype html><body><div role="table">
<div role="row"><span role="columnheader">Date</span><span role="columnheader">Merchant</span><span role="columnheader">Debit</span><span role="columnheader">Credit</span></div>
<div role="row"><span role="cell">Oct 21</span><span role="cell">TACO BELL 0412</span><span role="cell">$9.87</span><span role="cell"></span></div>
<div role="row"><span role="cell">Oct 19, ${year}</span><span role="cell">Zelle from Sam</span><span role="cell"></span><span role="cell">$40.00</span></div>
</div></body>`);
csv = tablesToCsv(await reader.pageTables());
fs.writeFileSync(path.join(dir, 'b.csv'), csv);
list = readStatement(path.join(dir, 'b.csv'));
const tx2 = Array.isArray(list) ? list : list.list || list.transactions || [];
check('a div grid (role="table") is read', tx2.length === 2, csv);
check('"Oct 21" gets this year; debit and credit columns become signed amounts', tx2.some((t) => t.date === `${year}-10-21` && t.amount === -9.87) && tx2.some((t) => t.amount === 40));

await page.setContent('<!doctype html><body><p>Welcome back! Your accounts are below.</p><table><tr><th>Account</th><th>Balance</th></tr><tr><td>Savings</td><td>$5.00</td></tr></table></body>');
check('a page with no transactions table: nothing', tablesToCsv(await reader.pageTables()) === '');
await browser.close();

// Spending: merchants, categories, recurring charges and monthly totals, on made-up statements in
// banks' own description style; the totals are added up by hand.
{
  const { merchantKey, categorize, recurring, summary, search } = await import('../server/transactions.js');
  { // Bank wording (2026-12-24): no card payment was known as one, "gas" was found in LAS VEGAS and "rent" in RENT-A-CAR.
    const T = 'Transfers', want = [['CHASE CREDIT CRD AUTOPAY', T], ['CAPITAL ONE CRCARDPMT 3XK', T], ['AMEX EPAYMENT ACH PMT', T], ['DISCOVER E-PAYMENT 8123', T], ['CITI CARD ONLINE PAYMENT', T], ['BK OF AMER VISA ONLINE PMT', T], ['WF CREDIT CARD AUTO PAY', T], ['APPLECARD GSBANK PAYMENT', T], ['BARCLAYCARD US CREDITCARD', T], ['Payment Thank You-Mobile', T, 310], ['AUTOMATIC PAYMENT - THANK YOU', T, 310],
['COMCAST CABLE AUTOPAY', 'Utilities and phone'], ['VERIZON WIRELESS PAYMENTS', 'Utilities and phone'], ['NELNET STUDENT LOAN PAYMENT', 'Other'], ['STATE FARM AUTOPAY', 'Insurance'], ['CREDIT CARD ANNUAL FEE', 'Fees and interest'],
['BELLAGIO LAS VEGAS NV', 'Other'], ['MCCARRAN AIRPORT PARKING LAS VEGAS', 'Other'], ['IRON CROSSFIT LLC', 'Other'], ['CURRENT RIVER OUTFITTERS', 'Other'], ['BRENTWOOD HARDWARE', 'Other'], ['CROSSROADS BOOKS', 'Other'], ['WILCOX TREE SERVICE', 'Other'], ['PENTIRE FLORIST', 'Other'], ['ENTIRETY YOGA', 'Other'], ['SHELL OIL 5744', 'Gas and auto'], ['ROSS STORES #12', 'Shopping'], ['COX COMMUNICATIONS', 'Utilities and phone'], ['LOVES TIRE CARE', 'Gas and auto'], ['UNITED WAY DONATION', 'Other'], ['CHEVRON 0091', 'Gas and auto'], ['WAL-MART #1234', 'Groceries'], ['WM SUPERCENTER #588', 'Groceries'], ['TARGET 00012', 'Shopping'], ['SUBWAY 8841', 'Dining'], ['RENT PAYMENT ZELLE', 'Housing'], ['H-E-B #221', 'Groceries'], ['APPLE.COM/BILL', 'Subscriptions'], ['DELTA AIR LINES', 'Travel'], ['ENTERPRISE RENT-A-CAR', 'Travel'], ['HERTZ RENT A CAR', 'Travel'], ['BUDGET RENT A CAR', 'Travel']];
    const wrong = want.filter(([d, w, amt]) => categorize({ description: d, amount: amt || -20, category: '' }) !== w).map(([d]) => d);
    check('card payments in the banks\' own words, and names found only as whole words', want.length > 35 && wrong.length === 0, wrong.join(', '));
    check('a bank\'s own label: care is no car', categorize({ description: 'X', amount: -9, category: 'Personal Care' }) === 'Personal Care' && categorize({ description: 'X', amount: -9, category: 'Healthcare' }) === 'Health' && categorize({ description: 'X', amount: -9, category: 'Auto & Transport' }) === 'Gas and auto');
    // By hand: 100.00 + 40.00 spent, 25.50 given back = 114.50; the 300.00 card payment is no spending, an old "Other" label or not.
    const sum = summary({ list: [['PUBLIX #1', -40], ['AMAZON MKTPL', -100], ['AMAZON MKTPL REFUND', 25.5], ['CHASE CREDIT CRD AUTOPAY', -300, 'Other'], ['ACME PAYROLL', 900], ['UBER PAYOUT', 80]].map(([description, amount, category = '']) => ({ date: '2026-12-10', description, amount, category })) });
    check('a card payment is not spent twice, a refund lowers spending, pay and payouts are income', /2026-12: spent \$114\.50, income \$980\.00/.test(sum) && /Shopping: \$74\.50/.test(sum) && !/Other/.test(sum), sum);
  }
  check('merchants: a store number and city don\'t make another merchant', merchantKey('PUBLIX #1234 SPRINGFIELD FL') === merchantKey('PUBLIX #1234') && merchantKey('PUBLIX #0817 COLUMBUS OH') === 'publix');
  check('merchants: phone numbers, .com and card prefixes go', merchantKey('NETFLIX.COM 866-579-7172 CA') === 'netflix' && merchantKey('SQ *BLUE BOTTLE COFFEE') === 'blue bottle coffee');
  check('merchants: a one-word merchant keeps its name', merchantKey('TARGET TX') === 'target');
  const T = (date, desc, amount) => ({ date, desc, description: desc, amount, account: 'test' });
  check('categories: groceries, gas, income, subscriptions', categorize(T('2026-09-05', 'PUBLIX #1234', -82.1)) === 'Groceries' && categorize(T('2026-09-20', 'SHELL OIL 57444', -41)) === 'Gas and auto' && categorize(T('2026-09-15', 'PAYROLL DEPOSIT ACME CO', 2400)) === 'Income' && categorize(T('2026-09-03', 'NETFLIX.COM', -15.49)) === 'Subscriptions');
  const list = [T('2026-07-03', 'NETFLIX.COM 866-579-7172 CA', -15.49), T('2026-08-03', 'NETFLIX.COM 866-579-7172 CA', -15.49), T('2026-09-03', 'NETFLIX.COM 866-579-7172 CA', -15.49),
    T('2026-09-05', 'PUBLIX #1234 SPRINGFIELD FL', -82.1), T('2026-09-12', 'PUBLIX #1234', -64.2), T('2026-09-15', 'PAYROLL DEPOSIT ACME CO', 2400), T('2026-09-20', 'SHELL OIL 57444', -41),
    T('2026-07-21', 'PLANET FITNESS', -24.99), T('2026-08-21', 'PLANET FITNESS', -24.99), T('2026-09-21', 'PLANET FITNESS', -24.99),
    T('2026-09-01', 'STARBUCKS 123', -5.25), T('2026-09-08', 'STARBUCKS 123', -5.25), T('2026-09-15', 'STARBUCKS 123', -5.25), T('2026-09-22', 'STARBUCKS 123', -5.25),
    T('2026-07-11', 'BEST BUY 00123', -199.99), T('2026-09-29', 'BEST BUY 00123', -24.99)];
  const rec = recurring(list);
  const by = Object.fromEntries(rec.map((r) => [r.key, r]));
  check('recurring: Netflix and the gym monthly subscriptions, at their amounts', by.netflix?.every === 'monthly' && by.netflix.kind === 'subscription' && by.netflix.amount === 15.49 && by['planet fitness']?.every === 'monthly' && by['planet fitness'].count === 3);
  check('recurring: a weekly coffee is weekly', by.starbucks?.every === 'weekly');
  check('recurring: two unrelated Best Buy buys 80 days apart aren\'t a subscription', !by['best buy']);
  const sep = summary({ list, from: '2026-09-01', to: '2026-09-30' });
  const text = String(sep.text || sep);
  // September spent: 15.49 + 82.10 + 64.20 + 41.00 + 24.99 + 4 x 5.25 + 24.99 = 273.77; income 2400.
  check('summary: September spent $273.77, income $2400.00', /spent \$273\.77/.test(text) && /income \$2400\.00/.test(text));
  check('summary: every category named (no "undefined"), groceries $146.30', !/undefined/.test(text) && /Groceries: \$146\.30/.test(text));
  const found = search({ query: 'publix', list });
  check('search: both Publix purchases found', /82\.1/.test(String(found.text || found)) && /64\.2/.test(String(found.text || found)));
}

// Statement rules planted bugs slipped past (mutate.mjs, 2026-10-31); made-up rows, one rule each.
{
  const { recurring } = await import('../server/transactions.js');
  fs.writeFileSync(path.join(dir, 'status.csv'), 'Status,Date,Description,Amount\nPending,10/20/2026,KROGER,-40.00\nPosted,10/18/2026,SHELL OIL,-35.10\nPosted,10/17/2026,BAD ROW,n/a\n');
  const rows = readStatement(path.join(dir, 'status.csv'));
  check('statement: a pending charge is skipped even when Status is the first column', !rows.some((t) => /KROGER/.test(t.description)) && rows.some((t) => /SHELL/.test(t.description)));
  check('statement: a row with no amount is dropped', !rows.some((t) => /BAD ROW/.test(t.description)));
  const charge = (date) => ({ date, description: 'PLANET FITNESS', amount: -24.99, category: 'Health', account: 'x' });
  const gym26 = recurring([charge('2026-07-01'), charge('2026-07-27'), charge('2026-08-22')]);
  check('recurring: charges 26 days apart are monthly (the shortest month gap)', gym26[0]?.every === 'monthly', JSON.stringify(gym26));
  check('recurring: 25 days apart isn\'t', recurring([charge('2026-07-01'), charge('2026-07-26'), charge('2026-08-20')]).length === 0);
}

// OFX downloads: a transaction without an amount is left out, not counted as $0 (a planted bug went
// unnoticed, mutate.mjs 2026-11-01; made-up statement in a temporary folder).
{
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const { readStatement } = await import('../server/transactions.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ofx-'));
  const file = path.join(dir, 'checking.ofx');
  fs.writeFileSync(file, 'OFXHEADER:100\n<OFX><BANKTRANLIST>\n<STMTTRN><DTPOSTED>20261015<TRNAMT>-42.17<NAME>PUBLIX #1234</STMTTRN>\n<STMTTRN><DTPOSTED>20261016<NAME>NOTE ONLY</STMTTRN>\n<STMTTRN><DTPOSTED>20261017<TRNAMT>1500.00<NAME>PAYROLL</STMTTRN>\n</BANKTRANLIST></OFX>');
  const list = readStatement(file);
  check('OFX: transactions with amounts are read; one without is left out', list.length === 2 && list[0].amount === -42.17 && !list.some((t) => /NOTE ONLY/.test(t.description)), JSON.stringify(list));
  fs.rmSync(dir, { recursive: true, force: true });
}

console.log(failed ? `\n${failed} check(s) failed` : '\nall checks passed');
process.exit(failed ? 1 : 0);
