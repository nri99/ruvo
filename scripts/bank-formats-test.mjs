// Statement files as banks really export them (made-up data). Expected: date, amount (spending negative) of every line, worked out by hand.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ruvo-banks-'));
process.env.AGENT_STUDIO_DATA = path.join(tmp, 'data');
process.env.AGENT_STUDIO_TRANSACTIONS_FILE = path.join(tmp, 'transactions.json'); // never the user's own list
const { importFile, loadTransactions, readStatement } = await import('../server/transactions.js');
if (loadTransactions().length) { console.log('FAIL the list is not empty: this is not the test\'s own file'); process.exit(1); }
const f = path.join(tmp, 's.csv');
let failed = 0;
const t = (name, content, expected) => {
  fs.writeFileSync(f, content);
  let got; try { got = readStatement(f).map((x) => `${x.date} ${x.amount}`).sort().join(' | '); } catch (e) { got = `ERROR ${e.message}`; }
  const want = expected.sort().join(' | '), ok = got === want; if (!ok) failed++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : ` (want ${want}; got ${got.slice(0, 300)})`}`);
};
t('Chase: spending negative', 'Transaction Date,Post Date,Description,Category,Type,Amount,Memo\n01/05/2026,01/06/2026,ALDI 123,Groceries,Sale,-12.50,\n01/07/2026,01/08/2026,Payment Thank You,,Payment,100.00,\n', ['2026-01-05 -12.5', '2026-01-07 100']);
t('Amex and Discover: spending positive', 'Date,Description,Amount\n01/05/2026,ALDI,12.50\n01/06/2026,SHELL OIL,30.00\n01/08/2026,TARGET,8.00\n01/09/2026,AUTOPAY PAYMENT - THANK YOU,-42.50\n', ['2026-01-05 -12.5', '2026-01-06 -30', '2026-01-08 -8', '2026-01-09 42.5']);
t('Capital One: debit and credit columns', 'Transaction Date,Posted Date,Card No.,Description,Category,Debit,Credit\n2026-01-05,2026-01-06,1234,ALDI,Grocery,12.50,\n2026-01-07,2026-01-08,1234,PAYMENT,Payment,,100.00\n', ['2026-01-05 -12.5', '2026-01-07 100']);
t('Citi: credits negative in their own column', 'Status,Date,Description,Debit,Credit\nCleared,01/05/2026,ALDI,12.50,\nCleared,01/07/2026,PAYMENT,,-100.00\n', ['2026-01-05 -12.5', '2026-01-07 100']);
t('Bank of America: a summary above the table', 'Description,,Summary Amt.\nBeginning balance as of 01/01/2026,,"1,000.00"\nTotal credits,,"500.00"\nTotal debits,,"-12.50"\nEnding balance as of 01/31/2026,,"1,487.50"\n\nDate,Description,Amount,Running Bal.\n01/01/2026,Beginning balance as of 01/01/2026,,"1,000.00"\n01/05/2026,"ALDI, MAIN ST","-12.50","987.50"\n01/07/2026,"PAYROLL","500.00","1,487.50"\n', ['2026-01-05 -12.5', '2026-01-07 500']);
t('Wells Fargo: no headings', '"01/05/2026","-12.50","*","","ALDI 123"\n"01/07/2026","500.00","*","","PAYROLL"\n', ['2026-01-05 -12.5', '2026-01-07 500']);
t('German bank', 'Buchungstag;Verwendungszweck;Betrag;Waehrung\n05.01.2026;ALDI;-12,50;EUR\n17.01.2026;Gehalt;1.234,56;EUR\n', ['2026-01-05 -12.5', '2026-01-17 1234.56']);
t('UK bank: paid out, paid in', 'Date,Type,Description,Paid out,Paid in,Balance\n05 Jan 2026,VIS,TESCO,12.50,,987.50\n17 Jan 2026,BP,SALARY,,500.00,1487.50\n', ['2026-01-05 -12.5', '2026-01-17 500']);
t('UK dates: 17/01 makes 05/01 the 5th of January', 'Date,Description,Amount\n05/01/2026,TESCO,-12.50\n17/01/2026,SALARY,500.00\n', ['2026-01-05 -12.5', '2026-01-17 500']);
t('brackets, dollar signs, thousands', 'Date,Description,Amount\n01/05/2026,ALDI,"($12.50)"\n01/07/2026,PAYROLL,"$1,234.56"\n', ['2026-01-05 -12.5', '2026-01-07 1234.56']);
t('a minus behind the number', 'Date,Description,Amount\n01/05/2026,ALDI,12.50-\n01/07/2026,PAYROLL,500.00\n', ['2026-01-05 -12.5', '2026-01-07 500']);
t('debit or credit named in a column', 'Date,Description,Amount,Transaction Type\n01/05/2026,ALDI,12.50,Debit\n01/07/2026,PAYROLL,500.00,Credit\n', ['2026-01-05 -12.5', '2026-01-07 500']);
t('DR and CR', 'Date,Description,Amount,DR/CR\n01/05/2026,ALDI,12.50,DR\n01/07/2026,PAYROLL,500.00,CR\n', ['2026-01-05 -12.5', '2026-01-07 500']);
t('UTF-16 with tabs', Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('Date\tDescription\tAmount\n01/05/2026\tCAF\u00c9\t-12.50\n01/07/2026\tPAYROLL\t500.00\n', 'utf16le')]), ['2026-01-05 -12.5', '2026-01-07 500']);
t('PayPal: gross, fee, net', '"Date","Time","TimeZone","Name","Type","Status","Currency","Gross","Fee","Net"\n"01/05/2026","10:00:00","CST","Shop","Payment","Completed","USD","-12.50","0.00","-12.50"\n"01/07/2026","11:00:00","CST","Client","Payment","Completed","USD","100.00","-3.20","96.80"\n', ['2026-01-05 -12.5', '2026-01-07 96.8']);
t('a year of two digits, no leading zeros', 'Date,Description,Amount\n1/5/26,ALDI,-12.50\n1/7/26,PAYROLL,500\n', ['2026-01-05 -12.5', '2026-01-07 500']);
t('pending rows without a date are left out', 'Date,Description,Amount\nPending,ALDI,-9.99\n01/05/2026,ALDI,-12.50\n01/07/2026,PAYROLL,500.00\n', ['2026-01-05 -12.5', '2026-01-07 500']);
t('two equal purchases on one day are both kept', 'Date,Description,Amount\n01/05/2026,COFFEE,-4.00\n01/05/2026,COFFEE,-4.00\n01/07/2026,PAYROLL,500.00\n', ['2026-01-05 -4', '2026-01-05 -4', '2026-01-07 500']);
t('date and time in one cell', 'Date,Description,Amount\n2026-01-05T10:22:00Z,ALDI,-12.50\n2026-01-07 09:00:00,PAYROLL,500.00\n', ['2026-01-05 -12.5', '2026-01-07 500']);
t('a balance column named like an amount', 'Date,Description,Withdrawal Amount,Deposit Amount,Balance Amount\n01/05/2026,ALDI,12.50,,987.50\n01/07/2026,PAYROLL,,500.00,1487.50\n', ['2026-01-05 -12.5', '2026-01-07 500']);
t('eBay payouts stay income', 'Date,Description,Amount\n01/05/2026,EBAY PAYOUT,40.00\n01/06/2026,EBAY PAYOUT,30.00\n01/08/2026,ETSY PAYOUT,20.00\n', ['2026-01-05 40', '2026-01-06 30', '2026-01-08 20']);
t('refunds stay refunds', 'Date,Description,Amount\n01/05/2026,TARGET REFUND,40.00\n01/06/2026,ALDI REFUND,30.00\n01/08/2026,AMAZON REFUND,20.00\n', ['2026-01-05 40', '2026-01-06 30', '2026-01-08 20']);
t('the bank account that pays the card, with one refund', 'Date,Description,Amount\n01/05/2026,TARGET,40.00\n01/06/2026,AMEX EPAYMENT ACH PMT,-300.00\n', ['2026-01-05 40', '2026-01-06 -300']);
t('an ordinary checking account', 'Date,Description,Amount\n01/05/2026,ALDI,-40.00\n01/06/2026,TARGET,-10.00\n01/07/2026,AMAZON,5.00\n01/08/2026,CHASE CREDIT CRD AUTOPAY,-300.00\n', ['2026-01-05 -40', '2026-01-06 -10', '2026-01-07 5', '2026-01-08 -300']);
t('a card with one purchase and its payment', 'Date,Description,Amount\n01/05/2026,ALDI,12.50\n01/09/2026,PAYMENT RECEIVED - THANK YOU,-12.50\n', ['2026-01-05 -12.5', '2026-01-09 12.5']);
t('a card without a payment yet', 'Date,Description,Amount\n01/05/2026,ALDI,12.50\n01/06/2026,SHELL OIL,30.00\n01/08/2026,TARGET,8.00\n01/09/2026,NETFLIX.COM,17.99\n', ['2026-01-05 -12.5', '2026-01-06 -30', '2026-01-08 -8', '2026-01-09 -17.99']);
// ---- imported before with the sign turned around: put right, not added a second time
{ const card = 'Date,Description,Amount\n01/05/2026,ALDI,12.50\n01/06/2026,SHELL OIL,30.00\n01/06/2026,SHELL OIL,30.00\n01/09/2026,PAYMENT RECEIVED - THANK YOU,-72.50\n', bank = 'Date,Description,Amount\n01/05/2026,ALDI,-3.00\n01/07/2026,PAYROLL,500.00\n', saved = () => loadTransactions().map((x) => `${x.date} ${x.amount} ${x.category}`).sort().join(' | ');
  const say = (name, ok, info) => { if (!ok) failed++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : ` (${info})`}`); };
  fs.writeFileSync(f, bank); importFile(f, 'Checking'); fs.writeFileSync(f, card);
  const first = importFile(f, 'Card'), right = saved();
  say('a card file is said to have been read as spending', first.added === 4 && first.turned === true && !first.corrected, JSON.stringify(first));
  // The same four lines as an earlier version saved them: signs as in the file, under the ids that gave.
  const { createHash } = await import('node:crypto'), id = (d, a, x, n) => createHash('sha1').update(`${d}|${a.toFixed(2)}|${x}|${n}`).digest('hex').slice(0, 16);
  fs.writeFileSync(process.env.AGENT_STUDIO_TRANSACTIONS_FILE, JSON.stringify([...loadTransactions().filter((x) => x.account === 'Checking'), ...[['2026-01-05', 12.5, 'ALDI', 1], ['2026-01-06', 30, 'SHELL OIL', 1], ['2026-01-06', 30, 'SHELL OIL', 2], ['2026-01-09', -72.5, 'PAYMENT RECEIVED - THANK YOU', 1]].map(([date, amount, description, n]) => ({ id: id(date, amount, description.toLowerCase(), n), date, amount, description, category: 'Income', account: 'Card' }))]));
  const again = importFile(f, 'Card');
  say('the old wrong ones are put right in place', again.added === 0 && again.corrected === 4 && saved() === right && loadTransactions().length === 6, `${JSON.stringify(again)} ${saved()}`);
  say('and a third time nothing happens', importFile(f, 'Card').added === 0 && loadTransactions().length === 6, saved()); }
fs.rmSync(tmp, { recursive: true, force: true });
console.log(failed ? `\n${failed} check(s) failed` : '\nall checks passed');
process.exit(failed ? 1 : 0);
