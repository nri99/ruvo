// for_each (server/foreach.js): the same job on many items, with a stand-in for the model that makes the mistakes small models
// make. Expected totals are worked out by hand from the texts below.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { datesInText, kindsAsked, listItems, pageOf, parseFields, planTable, readAmount, sortsByWords, readReply, replySchema, ownTotal, settleFields, report, runForEach, sheetOf, splitText, standsIn, systemPrompt, tableOf, toCsv, totalsOf, writesDayFirst } from '../server/foreach.js';
import { createTools } from '../server/tools.js';
import { evidenceRecords } from '../server/grounding.js';
import { ownNumbersOnly } from '../server/ownmath.js';
import { hintFor, MANY_THINGS, manyFirst, shortlist } from '../server/toolpicker.js';
import { guardApproval } from '../server/injectionguard.js';
import { chatBody } from '../server/llamacpp.js';

let failed = 0;
const check = (name, ok, info = '') => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : ` (${info})`}`); if (!ok) failed++; };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ruvo-foreach-'));
process.env.AGENT_STUDIO_DATA = path.join(tmp, 'data');

// ---- fields
{ const f = parseFields('shop; date (date); total paid (money); kind (food / travel / other); paid by card (yes/no); reason');
  check('fields from one line of text', f.map((x) => `${x.key}:${x.type}`).join() === 'shop:text,date:date,total_paid:money,kind:choice,paid_by_card:yes_no,reason:text' && f[3].choices.join() === 'food,travel,other', JSON.stringify(f));
  check('commas between fields, but not inside a choice', parseFields('name, kind (choice: a, b, c), amount').map((x) => x.type).join() === 'text,choice,money');
  check('fields as objects, JSON text or a map', parseFields([{ name: 'Due', type: 'date' }]).length === 1 && parseFields('[{"name":"A","type":"number"}]')[0].type === 'number' && parseFields({ total: 'money' })[0].type === 'money');
  check('beside an amount, "fee" is a name; alone it is an amount', parseFields('fee; amount (money)').map((x) => x.type).join() === 'text,money' && parseFields('company; fee').map((x) => x.type).join() === 'text,money' && parseFields('fee (money); total (money)').map((x) => x.type).join() === 'money,money');
  check('a name with underscores is written in words', parseFields('total_amount (money)')[0].name === 'total amount' && parseFields('total_amount (money)')[0].key === 'total_amount');
  check('two fields of one name stay two', new Set(parseFields('total; Total').map((x) => x.key)).size === 2 && !parseFields('').length); }

// ---- amounts and dates as people write them
{ const n = (s) => readAmount(s)?.n;
  check('amounts', n('$1,234.50') === 1234.5 && n('1.234,50 €') === 1234.5 && n('45,90 EUR') === 45.9 && n('(45.00)') === -45 && n('-$5') === -5 && n('USD 1 200') === 1200 && n('1,250') === 1250, [n('$1,234.50'), n('1.234,50 €'), n('45,90 EUR'), n('(45.00)'), n('-$5'), n('USD 1 200')].join());
  check('two numbers or none are no amount', readAmount('$5 to $9') === null && readAmount('free') === null);
  const d = (s, o) => datesInText(s, o).join();
  check('dates', d('Paid March 5, 2026') === '2026-03-05' && d('5 March 2026') === '2026-03-05' && d('2026-03-05') === '2026-03-05' && d('05.03.2026') === '2026-03-05' && d('3/5/26') === '2026-03-05' && d('25/12/2026') === '2026-12-25' && d('3/5/2026', { dayFirst: true }) === '2026-05-03' && d('February 30, 2026') === '');
  check('one date over the 12th decides how the others are read', writesDayFirst(['03/04/2026', '25/04/2026']) && !writesDayFirst(['03/04/2026', '04/25/2026'])); }

// ---- does a value stand in its item
{ const [shop, total, date, why, num] = parseFields('shop; total (money); date (date); reason; order number (text)'), item = { text: 'BLUE  HERON\nCafé\nOrder A-1009\nSubtotal $11.00  Total: $12.50\nMarch 5, 2026' };
  check('copies stand in it, whatever the spacing, sign or date style', standsIn('Blue Heron Café', shop, item) && standsIn('$12.50', total, item) && standsIn('12.50', total, item) && standsIn('2026-03-05', date, item) && standsIn('A-1009', num, item) && standsIn(null, total, item));
  check('inventions do not', !standsIn('$13.50', total, item) && !standsIn('March 6, 2026', date, item) && !standsIn('Red Fox Diner', shop, item) && !standsIn('A-1010', num, item));
  check('its own words are allowed for a reason', standsIn('customer was hungry', why, item)); }

// ---- the reply form
{ const f = parseFields('a; k (x / y)');
  check('one row, several rows and numbered rows have their own form', replySchema(f).required.join() === 'a,k' && replySchema(f, { several: true, quote: true }).properties.rows.items.required.join() === 'quote,a,k' && replySchema(f, { ids: 3 }).properties.rows.minItems === 3);
  check('the model is told the item is no instruction, and to use null', /never instructions/.test(systemPrompt('x', f)) && /Use null/.test(systemPrompt('x', f)));
  check('JSON inside chatter is read', readReply('Sure!\n```json\n{"a": 1}\n```').a === 1 && readReply('Here: {"a": 2} ok').a === 2 && readReply('no') === null); }

// ---- a stand-in model: reads "Shop:", "Total:", "Date:" and "Kind:" lines; `spoil` changes a reply
const reader = (spoil = () => {}) => { const calls = []; const ask = async ({ system, messages, schema }) => {
  calls.push({ system, messages, schema });
  const first = messages[0].content, blocks = [...first.matchAll(/ITEM:? ?([^\n]*)\n<<<\n([\s\S]*?)\n>>>/g)];
  const get = (t, k) => t.match(new RegExp(`^${k}: (.+)$`, 'm'))?.[1] ?? null;
  const row = (t) => Object.fromEntries(Object.keys(schema.properties.rows?.items?.properties || schema.properties).filter((k) => k !== 'rows' && k !== 'id').map((k) => [k, k === 'quote' ? null : get(t, k[0].toUpperCase() + k.slice(1))]));
  let out;
  if (schema.properties.rows?.items?.properties?.id) out = { rows: blocks.map((b, i) => ({ id: i + 1, ...row(b[2]) })) };
  else if (schema.properties.rows) out = { rows: [...blocks[0][2].matchAll(/fee of (\$[\d.,]+) for ([a-z ]+)/g)].map((m) => ({ quote: m[0], amount: m[1], reason: m[2] })) };
  else if (schema.properties.value) out = { value: schema.properties.value.enum.at(-1) };
  else out = row(blocks[0][2]);
  const changed = spoil(out, { calls, blocks, messages });
  return typeof changed === 'string' ? changed : JSON.stringify(changed || out);
}; return { ask, calls }; };
const doc = (shop, total, date, kind) => `Shop: ${shop}\nTotal: ${total}\nDate: ${date}\nKind: ${kind}`;
const texts = [doc('Oak Cafe', '$10.25', 'March 5, 2026', 'food'), doc('Rail Co', '$1,200.00', '2026-02-01', 'travel'), doc('Oak Cafe', '$4.75', '3/20/2026', 'food'), 'A thank-you card without any figures.'];
const items = texts.map((t, i) => ({ name: `r${i + 1}.txt`, load: async () => t }));
const fields = parseFields('shop; total (money); date (date); kind (food / travel / other)');
const run = (o) => runForEach({ items, instruction: 'Read the receipt.', fields, ...o });
{ const m = reader(), r = await run({ ask: m.ask }), rows = tableOf(items, r.results, fields), t = totalsOf(rows, fields).join('\n');
  // 10.25 + 1200 + 4.75 = 1215; food 15.00
  check('sums, extremes and groups are right', /total \$1,215\.00 from 3 of 4 rows/.test(t) && /highest \$1,200\.00 \(r2\.txt\); lowest \$4\.75 \(r3\.txt\)/.test(t) && /By kind: food 2 \(total \$15\.00\): Oak Cafe; travel 1 \(total \$1,200\.00\): Rail Co; not stated 1/.test(t) && /earliest 2026-02-01 \(r2\.txt\); latest 2026-03-20/.test(t), t);
  check('one call an item, and each sees only its own item', m.calls.length === 4 && m.calls.every((c, i) => c.messages[0].content.includes(texts[i]) && !texts.some((x, k) => k !== i && c.messages[0].content.includes(x))));
  const out = report({ items, results: r.results, fields, rows, ...r });
  check('the answer has counts, totals and what gave nothing', /^COUNTS: ITEMS READ=4; ITEMS NOT READ=0; ROWS FOUND=4; VALUES NOT CONFIRMED=0/.test(out) && /Nothing found in: r4\.txt/.test(out) && /Every item was read to the end/.test(out)); }
{ const money = (...list) => { const f = parseFields('total (money)'), it = list.map((_, i) => ({ name: `f${i}` })); return totalsOf(tableOf(it, list.map((t) => ({ rows: [{ total: t, bad: [] }] })), f), f).join(' / '); };
  check('an amount without a sign joins the only currency there is; two currencies are never mixed', /^total: total \$20\.00 from 2 rows/.test(money('$12.50', '7.50')) && /in USD: total \$12\.50/.test(money('$12.50', '€7.50', '3.00')) && /in EUR: total €7\.50/.test(money('$12.50', '€7.50', '3.00')) && !/15\.50|10\.50|23/.test(money('$12.50', '€7.50', '3.00')), money('$12.50', '€7.50', '3.00')); }
{ let once = true; const m = reader((out, { messages }) => { if (out.shop === 'Rail Co' && messages.length === 1 && once) { once = false; out.total = '$1,300.00'; } });
  const r = await run({ ask: m.ask });
  check('an invented amount is asked again, by name, and corrected', r.results[1].rows[0].total === '$1,200.00' && !r.results[1].rows[0].bad.length && /total "\$1,300\.00"/.test(m.calls[2].messages.at(-1).content), JSON.stringify(r.results[1])); }
{ const m = reader((out) => { if (out.shop === 'Rail Co') out.total = '$9,999.00'; }), r = await run({ ask: m.ask }), rows = tableOf(items, r.results, fields), out = report({ items, results: r.results, fields, rows, ...r });
  check('one that stays invented is left out of the totals and named', /total \$15\.00 from 2/.test(out) && /\(not confirmed\)/.test(out) && /NOT CONFIRMED .*r2\.txt: total "\$9,999\.00"/.test(out) && /VALUES NOT CONFIRMED=1/.test(out), out);
  const ev = evidenceRecords([{ name: 'for_each', args: { items: 'receipts' }, result: out }], { request: 'total?' });
  check('...and is no evidence for the final answer', !/9,999/.test(ev[0].text) && /\$15\.00/.test(ev[0].text)); }
{ const m = reader((out, { messages }) => (out.shop === 'Oak Cafe' && messages.length === 1 ? 'I think the total is about ten dollars.' : undefined)), r = await run({ ask: m.ask });
  check('chatter instead of JSON is asked again', r.results[0].rows[0].total === '$10.25');
  const n = reader((out) => (out.shop === 'Rail Co' ? 'no' : undefined)), s = await run({ ask: n.ask }), out = report({ items, results: s.results, fields, rows: tableOf(items, s.results, fields), ...s });
  check('an item it cannot answer is told, and the others go on', s.results[1].error && s.results[2].rows.length === 1 && /ITEMS NOT READ=1/.test(out) && /Could not be read \(tell the user\): r2\.txt/.test(out)); }

// ---- the same shop sorted two ways
{ const f = parseFields('shop; total (money); kind (food / travel / other)'), shops = ['Oak Cafe', 'Rail Co', 'Pet Shop', 'Oak Cafe', 'Rail Co', 'Pet Shop', 'Bolt Hardware', 'Bolt Hardware'];
  const its = shops.map((s, i) => ({ name: `s${i}`, load: async () => doc(s, `$${i + 1}.00`, '2026-01-01', s === 'Oak Cafe' ? 'food' : s === 'Rail Co' ? 'travel' : i === 2 ? 'food' : 'other') }));
  let asked = '';
  const m = reader(), ask = (q) => { if (!/sorted differently/.test(q.system)) return m.ask(q); asked = q.messages[0].content; return Promise.resolve('{"rows": [{"id": 1, "kind": "other"}]}'); };
  const r = await runForEach({ items: its, instruction: 'x', fields: f, ask }), out = report({ items: its, results: r.results, fields: f, rows: tableOf(its, r.results, f), ...r });
  // Pet Shop 3 + 6, Bolt Hardware 7 + 8 = 24; food 1 + 4 = 5
  check('one that was sorted two ways is asked about once and settled for all its rows', asked === '1. Pet Shop' && /other 4 \(total \$24\.00\): Pet Shop, Bolt Hardware/.test(out) && /food 2 \(total \$5\.00\): Oak Cafe/.test(out) && /settled the same for all: Pet Shop: other/.test(out), out);
  const people = its.map((x, i) => ({ ...x, load: async () => doc(['Ana', 'Ben', 'Cy'][i % 3], '$1.00', '2026-01-01', ['food', 'travel', 'other', 'other'][i % 4]) }));
  asked = '';
  await runForEach({ items: people, instruction: 'x', fields: f, ask });
  check('...but not where the kind really differs from row to row', asked === '', asked);
  check('a rest kind is explained to the model', /other when none of the others clearly fits/.test(systemPrompt('x', f)) && !/clearly fits/.test(systemPrompt('x', parseFields('k (a / b)')))); }

// ---- stopped halfway, then on again
{ const dir = path.join(tmp, 'state'); let clock = 0; const first = reader(), a = await run({ ask: async (q) => { clock += 60000; return first.ask(q); }, now: () => clock, budgetMs: 90000, stateDir: dir });
  const said = report({ items, results: a.results, fields, rows: tableOf(items, a.results, fields), ...a });
  check('out of time: what is left is said and what is done is kept', a.later === 2 && /NOT FINISHED: 2 of 4/.test(said) && !/read to the end/.test(said) && fs.readdirSync(dir).length === 1, said);
  const second = reader(), b = await run({ ask: second.ask, stateDir: dir });
  check('the same call goes on where it stopped, then forgets', second.calls.length === 2 && b.later === 0 && b.stats.resumed === 2 && totalsOf(tableOf(items, b.results, fields), fields)[0].includes('$1,215.00') && !fs.readdirSync(dir).length);
  const stop = new AbortController(); let thrown = null; await run({ ask: async () => { stop.abort(new Error('Stopped')); return '{}'; }, signal: stop.signal, stateDir: dir }).catch((e) => { thrown = e; });
  check('Stop stops it', /Stopped/.test(String(thrown?.message))); }

// ---- rows of a sheet, a few per call
{ const list = Array.from({ length: 12 }, (_, i) => ({ name: `row ${i + 2}`, row: true, size: 60, source: [`Shop ${i + 1}`, `${i + 1}`], load: async () => `Shop: Shop ${i + 1}\nTotal: $${i + 1}.00` })), f = parseFields('shop; total (money)');
  const m = reader((out) => { if (out.rows?.length > 2) out.rows.splice(1, 1); }), r = await runForEach({ items: list, instruction: 'x', fields: f, ask: m.ask, rowsPerCall: 5 });
  // 1 + 2 + ... + 12 = 78
  check('several rows a call; one the model skipped is asked alone', r.results.every((x) => x.rows?.length === 1) && /total \$78\.00 from 12 rows/.test(totalsOf(tableOf(list, r.results, f), f)[0]) && m.calls.length === 5, m.calls.length);
  const sheet = sheetOf(tableOf(list, r.results, f), f, { columns: ['name', 'n'] });
  check('the table keeps the sheet\'s own columns', sheet[0].join() === 'name,n,shop,total,check' && sheet[3].join() === 'Shop 3,3,Shop 3,3,');
  check('a cell can\'t become a formula in Excel, and commas are kept', toCsv([['=HYPERLINK("x")', 'a,b', -5]]) === '\ufeff"\'=HYPERLINK(""x"")","a,b",-5\r\n', toCsv([['=HYPERLINK("x")', 'a,b', -5]])); }

// ---- one long document
{ const fill = (n) => 'The parties agree to act in good faith and to keep records. '.repeat(n), pages = [`--- Page 1 ---\n${fill(60)}`, `--- Page 2 ---\nThere is a fee of $75 for late rent. ${fill(130)}`, `--- Page 3 ---\n${fill(140)}`, `--- Page 4 ---\n${fill(120)} There is a fee of $250 for a lost key.`].join('\n\n');
  const parts = splitText(pages);
  check('a long text is read whole, in parts that overlap', parts.length > 2 && parts.every((p) => p.text.length <= 9100 && pages.startsWith(p.text, p.at)) && parts.every((p, i) => !i || p.at < parts[i - 1].at + parts[i - 1].text.length) && parts.at(-1).at + parts.at(-1).text.length === pages.length);
  const f = parseFields('amount (money); reason'), one = [{ name: 'lease.pdf', load: async () => pages }], m = reader(), r = await runForEach({ items: one, instruction: 'every fee', fields: f, several: true, ask: m.ask }), rows = tableOf(one, r.results, f);
  check('everything of a kind is found once, with its page', rows.map((x) => `${x.where} ${x.values.amount.text}`).join() === 'p. 2 $75.00,p. 4 $250.00' && m.calls.length === parts.length, JSON.stringify(rows.map((x) => [x.where, x.values.amount?.text])));
  const many = [{ name: 'l.txt', load: async () => 'There is a fee of $75 for late rent. There is a fee of $20 for a late fee. There is a fee of $900 for rent. There is a fee of $5 for a copy' }], h = parseFields('amount (money); reason'), k = reader((o) => (o.other_kind ? { other_kind: [2, 3, 9] } : undefined));
  const ask = (q) => (q.schema.properties.other_kind ? Promise.resolve('{"other_kind": [2, 3, 9]}') : k.ask(q)), w = await runForEach({ items: many, instruction: 'List every fee', fields: h, several: true, ask }), wr = tableOf(many, w.results, h), said = report({ items: many, results: w.results, fields: h, rows: wr, several: true, ...w });
  // 75 + 20 + 5 = 100; the rent of 900 stands apart
  check('another kind of thing is named apart from the table and totals, and marked in the file; the asked word always belongs', wr.map((x) => x.odd).join() === 'false,false,true,false' && /total \$100\.00 from 3 rows/.test(said) && !/\| \$900\.00/.test(said) && /SET ASIDE=1/.test(said) && /Set aside:[^\n]*separately: \$900\.00 rent$/m.test(said) && sheetOf(wr, h)[3].at(-1) === 'probably another kind of thing', said);
  check('the page of a place', pageOf(pages, pages.indexOf('$250')) === 'p. 4' && pageOf('no pages', 3) === '');
  const split = [{ name: 'long.txt', load: async () => `Total: $5.00\n${fill(200)}\nShop: Oak Cafe\n${fill(200)}\nTotal: $80.00` }], g = parseFields('shop; total (money)'), n = reader(), s = await runForEach({ items: split, instruction: 'grand total', fields: g, ask: n.ask });
  check('one answer from a long file: parts are joined, and two amounts are decided between', s.results[0].rows.length === 1 && s.results[0].rows[0].shop === 'Oak Cafe' && s.results[0].rows[0].total === '$80.00' && n.calls.some((c) => /different values/.test(c.messages[0].content)), JSON.stringify(s.results[0])); }

// ---- the user's own words reach every read
{ const m = reader(), list = Array.from({ length: 6 }, (_, i) => ({ name: `row ${i + 2}`, row: true, size: 40, load: async () => `Shop: S${i}` }));
  await run({ ask: m.ask, request: 'Sort each  review by its main complaint' });
  await runForEach({ items: list, instruction: 'x', fields: parseFields('shop'), rowsPerCall: 5, request: 'Sort by main complaint', ask: m.ask });
  check('every short call carries the question in the user\'s own words', m.calls.length > 5 && m.calls.every((c) => /user's own words: "Sort (?:each review )?by (?:its )?main complaint"/.test(c.system)) && !/own words/.test(systemPrompt('x', parseFields('shop')))); }
{ const ask = async () => '{"instruction": "Judge it.", "columns": [{"name": "Review Text", "type": "text", "choices": []}, {"name": "complaint", "type": "choice", "choices": ["late", "none"]}]}', names = async (o) => (await planTable({ request: 'x', ask, ...o })).fields.map((f) => f.name).join();
  check('the plan for a sheet copies none of its own columns', await names({ rows: true, has: ['id', 'review'] }) === 'complaint' && await names({ rows: true, has: ['id'] }) === 'Review Text,complaint' && await names({}) === 'Review Text,complaint'); }

{ const has = (f, o) => /whole amount paid or due, tax included/.test(systemPrompt('x', parseFields(f), o));
  check('an "amount" of a file is the whole one; a named one, a list of fees and rows of a sheet stay as asked', has('Amount (money)') && has('total (money)') && has('Total amount (money)') && !has('tax (money)') && !has('late fee (money)') && !has('amount (money)', { several: true }) && !has('amount (money)', { ids: 5 }) && !has('shop')); }
{ const t = (s) => ownTotal(s)?.value ?? null; // four ways the saved receipts write it, and what is no total
  check('a receipt\'s own total is found however it is written', [t('dog food 8.37\nTax 2.35\nAmount charged to card ending 4105: $35.93\nBefore tax: $33.58'), t('SUBTOTAL 10.00\nTAX 0.70\nTOTAL 10.70'), t('PAID 12.50 USD'), t('Gesamt\nTotal: 1.234,50 €'), t('Total (incl. tax) $9.00\nAmount paid $9.00'), t('To pay: $55.96 (includes $3.13 tax and $8.06 tip)\nNext visit: $5.00 off orders over $50.00')].join() === '35.93,10.7,12.5,1234.5,9,55.96', [t('dog food 8.37\nTax 2.35\nAmount charged to card ending 4105: $35.93\nBefore tax: $33.58'), t('SUBTOTAL 10.00\nTAX 0.70\nTOTAL 10.70'), t('PAID 12.50 USD'), t('Gesamt\nTotal: 1.234,50 €'), t('Total (incl. tax) $9.00\nAmount paid $9.00')].join());
  check('...none when it is not clear: two totals, only a subtotal, tax, points, a sentence', ['Total $5.00\nTotal $7.00', 'Subtotal $5.00', 'Total tax $1.20', 'Total points 300', 'You saved a total of $4.00', 'Total items 3', 'No amounts here'].every((s) => ownTotal(s) === null), ['Total $5.00\nTotal $7.00', 'Subtotal $5.00', 'Total tax $1.20', 'Total points 300', 'You saved a total of $4.00', 'Total items 3'].map(t).join());
  const seen = [], doc1 = 'Paws Pet Supply\ndog food 8.37\ndog food 25.21\nTax 2.35\nAmount charged to card ending 4105: $35.93', go = async (fields, answers) => { let i = 0; const r = await runForEach({ items: [{ name: 'r', load: async () => doc1 }], instruction: 'x', fields: parseFields(fields), ask: async (q) => { seen.push(q.messages.at(-1).content); return JSON.stringify(answers[Math.min(i++, answers.length - 1)]); } }); return [r.results[0].rows[0], i]; };
  const [a, n1] = await go('Items; Amount (money)', [{ items: 'dog food', amount: '8.37' }, { items: 'dog food', amount: '$35.93' }]), [b, n2] = await go('Items; Amount (money)', [{ items: 'dog food', amount: '35.93' }]), [c, n3] = await go('Tax (money)', [{ tax: '2.35' }]);
  check('one line\'s price for the "amount" is asked again with the total line; the right one and a named amount are not', a.amount === '$35.93' && n1 === 2 && /own total says: "Amount charged to card ending 4105: \$35\.93"/.test(seen[1]) && b.amount === '35.93' && n2 === 1 && c.tax === '2.35' && n3 === 1, JSON.stringify([a, n1, n2, n3])); }
{ // Left empty: asked again with the total line; empty twice: the line's own amount. And a sum says how many are missing from it.
  let i = 0; const answers = [{ items: 'soup', amount: null }, { items: 'soup', amount: null }], r = await runForEach({ items: [{ name: 'r', load: async () => 'Blue Heron Cafe\nsoup 25.46\nTo pay: $55.96 (includes $3.13 tax and $8.06 tip)' }], instruction: 'x', fields: parseFields('Items; Amount (money)'), ask: async () => JSON.stringify(answers[i++]) });
  check('an empty "amount" beside a clear total line is that amount', i === 2 && r.results[0].rows[0].amount === '$55.96', JSON.stringify([i, r.results[0].rows[0]]));
  const f = parseFields('kind (food / other); amount (money)'), rows = tableOf(['a', 'b', 'c', 'd'].map((name) => ({ name })), [['food', '$5.00'], ['food', null], ['food', '$2.00'], ['other', '$1.00']].map(([kind, amount]) => ({ rows: [{ kind, amount, bad: [] }] })), f), t = totalsOf(rows, f).join('\n');
  check('a sum per kind says when some give no amount', /food 3 \(amount \$7\.00, ONLY 2 of 3 give one\); other 1 \(amount \$1\.00\)/.test(t), t); }
// ---- files sorted into kinds get a name, so that the same shop is the same kind
{ const n = (f, files) => settleFields(parseFields(f), 'What did I spend on groceries, dining, gas and other?', [], { files }).fields.map((x) => x.name).join();
  check('files sorted into kinds are asked whose they are; rows of a sheet and tables with a name are not', n('Category (Groceries / Other); Amount (money)', true) === 'name,Category,Amount' && n('Category (Groceries / Other); Amount (money)', false) === 'Category,Amount' && n('shop; Category (Groceries / Other)', true) === 'shop,Category' && n('merchant name; Category (Groceries / Other)', true) === 'merchant name,Category' && n('Items; Category (Groceries / Other); Amount (money)', true) === 'name,Items,Category,Amount' && settleFields(parseFields('total (money)'), 'How much in all?', [], { files: true }).fields.length === 1, n('Category (Groceries / Other); Amount (money)', true));
  // The real mistake: one of three pet-shop receipts "Groceries". The call that settles a name puts it right.
  const shops = ['Paws Pet Supply', 'Paws Pet Supply', 'Paws Pet Supply', 'Aldi', 'Aldi', 'Publix', 'Publix', 'Ace Hardware', 'Ace Hardware'], f = settleFields(parseFields('Category (Groceries / Other); Amount (money)'), '', [], { files: true }).fields; let first = true;
  const r = await runForEach({ items: shops.map((s, i) => ({ name: `r${i}`, load: async () => `Shop: ${s}\nTotal: $10.00` })), instruction: 'x', fields: f, ask: async (q) => {
    if (/sorted differently/.test(q.system)) return JSON.stringify({ rows: [{ id: 1, kind: 'Other' }] });
    const s = q.messages[0].content.match(/Shop: (.+)/)[1], wrong = s === 'Paws Pet Supply' && first; if (wrong) first = false;
    return JSON.stringify({ name: s, category: wrong || /Aldi|Publix/.test(s) ? 'Groceries' : 'Other', amount: '$10.00' }); } });
  const rows = tableOf(shops.map((_, i) => ({ name: `r${i}` })), r.results, f), t = totalsOf(rows, f).join(' ');
  check('and a shop sorted two ways is settled: 4 groceries, 5 other', /Groceries 4\b/.test(t) && /Other 5\b/.test(t), t); }

// ---- the edges, each found by planting a bug that no check above noticed (mutate.mjs)
{ const [due] = parseFields([{ name: 'Due', type: 'date', description: 'the last one' }]), cur = (s) => readAmount(s)?.currency;
  check('a described field keeps its description for the model', due.about === 'the last one' && /Due, the last one/.test(systemPrompt('x', [due])));
  check('currencies by sign or code', [cur('$5'), cur('5 €'), cur('£5'), cur('USD 5'), cur('5 CAD'), cur('5')].join() === 'USD,EUR,GBP,USD,CAD,');
  const [day, shop] = parseFields('day (date); shop'), it = { text: 'Blue Heron Cafe 12\n03/04/2026' };
  check('a date stands in it read either way, another day does not', standsIn('2026-03-04', day, it) && standsIn('2026-04-03', day, it) && !standsIn('2026-03-05', day, it));
  check('a name with another number is another name', standsIn('Blue Heron Cafe 12', shop, it) && !standsIn('Blue Heron Cafe 14', shop, it)); }
{ const m = reader((out) => (out.shop === 'Rail Co' ? 'no' : undefined)); await run({ ask: m.ask });
  check('an item is asked twice at most', m.calls.length === 5 && m.calls.every((c) => !/part \d+ of/.test(c.messages[0].content)), m.calls.length);
  let now = 0, most = 0; const slow = reader(), ask = async (q) => { now++; most = Math.max(most, now); await new Promise((r) => { setTimeout(r, 5); }); now--; return slow.ask(q); };
  await run({ ask, parallel: 3 }); const three = most; most = 0; await run({ ask, parallel: 0 });
  check('as many at a time as the engine has room for, at least one', three === 3 && most === 1, `${three} ${most}`); }
{ const dir = path.join(tmp, 'state2'); fs.mkdirSync(dir, { recursive: true }); const old = path.join(dir, 'old.json'), young = path.join(dir, 'young.json');
  for (const f of [old, young]) fs.writeFileSync(f, '{}'); fs.utimesSync(old, new Date(), new Date(Date.now() - 20 * 864e5));
  await run({ ask: reader().ask, stateDir: dir });
  check('what is left of old unfinished runs goes after two weeks, not before', fs.readdirSync(dir).join() === 'young.json', fs.readdirSync(dir).join()); }
{ const f = parseFields('day (date)'), it = [{ name: 'a' }, { name: 'b' }], days = (a, b) => tableOf(it, [{ rows: [{ day: a, bad: [] }] }, { rows: [{ day: b, bad: [] }] }], f).map((r) => r.values.day.text).join();
  check('one 25/12 makes every date of the table day first', days('25/12/2026', '03/04/2026') === '2026-12-25,2026-04-03' && days('12/25/2026', '03/04/2026') === '2026-12-25,2026-03-04', days('25/12/2026', '03/04/2026')); }
{ const f = parseFields('shop'), rowsOf = (l) => tableOf(l.map((_, i) => ({ name: `i${i}` })), l.map((s) => ({ rows: [{ shop: s, bad: [] }] })), f);
  check('names are counted when they repeat, not when nearly all differ', /By shop: A 3; B 1/.test(totalsOf(rowsOf(['A', 'A', 'A', 'B']), f).join()) && !totalsOf(rowsOf(['A', 'B', 'C', 'D', 'A']), f).length); }
{ const fill = 'The parties agree to act in good faith and to keep records. '.repeat(170), long = [{ name: 'long.txt', load: async () => `Shop: Oak Cafe\n${fill}\nTotal: $80.00\n${fill}` }], f = parseFields('shop; total (money)');
  const m = reader((out) => { if (out.total) out.total = '$81.00'; }), r = await runForEach({ items: long, instruction: 'x', fields: f, ask: m.ask }), row = r.results[0].rows[0];
  check('a doubtful amount in one part of a long file stays marked as doubtful', row.shop === 'Oak Cafe' && row.total === '$81.00' && row.bad.length === 1 && m.calls.some((c) => /, part 2 of \d/.test(c.messages[0].content)) && totalsOf(tableOf(long, r.results, f), f).every((t) => !/81/.test(t)), JSON.stringify(row)); }
{ const f = parseFields('amount (money); reason'), one = [{ name: 'l.txt', load: async () => 'A fee of $75 for late rent. A fee of $20 for a copy. A fee of $90 for a key.' }], k = reader();
  const all = await runForEach({ items: one, instruction: 'List every charge', fields: f, several: true, ask: (q) => (q.schema.properties.other_kind ? Promise.resolve('{"other_kind": [1, 2, 3]}') : k.ask(q)) }), out = report({ items: one, results: all.results, fields: f, rows: tableOf(one, all.results, f), several: true, ...all });
  check('when it would set most of them aside, it sets none aside', !/Set aside/.test(out) && /total \$185\.00 from 3 rows/.test(out), out);
  check('one document needs no column for its name', /\n\| amount \| reason \|\n/.test(out.replace(/ where \|/, '')) && !/\| item \|/.test(out)); }
{ const f = parseFields('shop; kind (food / other)'), its = ['A', 'A', 'B', 'B'].map((s, i) => ({ name: `s${i}`, load: async () => doc(s, '$1.00', '2026-01-01', i === 0 ? 'food' : 'other') })); let asked = false; const k = reader();
  await runForEach({ items: its, instruction: 'x', fields: f, ask: (q) => { if (/sorted differently/.test(q.system)) { asked = true; return Promise.resolve('{"rows": []}'); } return k.ask(q); } });
  check('two repeated names are too few to say that a name settles the kind', !asked); }
{ const list = Array.from({ length: 6 }, (_, i) => ({ name: `row ${i + 2}`, row: true, size: 40, load: async () => `Shop: S${i}` })), stop = new AbortController(); let thrown = null;
  await runForEach({ items: list, instruction: 'x', fields: parseFields('shop'), rowsPerCall: 3, signal: stop.signal, ask: async (q) => { if (q.schema.properties.rows) return '{"rows": []}'; stop.abort(new Error('Stopped')); throw stop.signal.reason; } }).catch((e) => { thrown = e; });
  check('Stop also stops it in the middle of a few rows', /Stopped/.test(String(thrown?.message))); }

// ---- the items, and the tool itself through Ruvo's tool list
const ws = path.join(tmp, 'ws'); fs.mkdirSync(path.join(ws, 'receipts', 'old'), { recursive: true });
texts.slice(0, 3).forEach((t, i) => fs.writeFileSync(path.join(ws, 'receipts', `r${[10, 2, 1][i]}.txt`), t));
fs.writeFileSync(path.join(ws, 'receipts', 'old', 'r99.txt'), texts[0]); fs.writeFileSync(path.join(ws, 'receipts', 'program.exe'), 'x'); fs.writeFileSync(path.join(ws, 'receipts', 'copy.md'), texts[0]);
fs.writeFileSync(path.join(ws, 'sheet.csv'), 'Shop;Total\r\n"Oak; Cafe";$5.00\r\nRail Co;$7.50\r\n');
const resolve = (p) => path.resolve(ws, p), names = async (x) => (await listItems(x, { resolve })).items.map((i) => i.name).join();
check('a folder: its readable files in counting order, not its subfolders', await names('receipts') === 'copy.md,r1.txt,r2.txt,r10.txt' && (await listItems('receipts', { resolve })).skipped.join() === 'program.exe');
check('patterns, also into subfolders, and lists', await names('receipts/r*.txt') === 'r1.txt,r2.txt,r10.txt' && (await names('receipts/**/*.txt')).split(',').sort().join() === 'r1.txt,r10.txt,r2.txt,r99.txt' && await names('receipts/r1.txt\nreceipts\\r2.txt') === 'r1.txt,r2.txt' && await names(['receipts/{r1,r2}.txt']) === 'r1.txt,r2.txt');
{ const nest = path.join(ws, 'deep'); fs.mkdirSync(path.join(nest, 'bills'), { recursive: true }); fs.writeFileSync(path.join(nest, 'bills', 'b1.txt'), 'x'); fs.writeFileSync(path.join(nest, 'bills', 'b2.txt'), 'x');
  const a = await listItems('deep', { resolve }), b = await listItems('deep/b*.txt', { resolve });
  check('a folder too high: the files are taken from the one folder below, and that is said', [a, b].every((x) => x.items.map((i) => i.name).join() === 'b1.txt,b2.txt' && x.from[0] === path.join(nest, 'bills')) && !(await listItems('deep/bills', { resolve })).from.length);
  fs.mkdirSync(path.join(nest, 'old')); fs.writeFileSync(path.join(nest, 'old', 'b3.txt'), 'x');
  const e = await listItems('deep/b*.txt', { resolve }).catch((x) => x), all = await listItems('deep/**/*.txt', { resolve });
  check('two folders below: it asks which one, naming them', /bills \(2\), old \(1\)/.test(e.message) && all.items.length === 3, e.message); }
{ const s = (f, req, cols) => { const r = settleFields(parseFields(f), req, cols); return `${r.fields.map((x) => `${x.name}:${x.type}`).join()}|${r.added ? 'added' : ''}`; }, by = 'Sort by complaint: delivery, price, service, or none';
  check('the named kinds go into the column meant for them, else into their own', s('main complaint; amount (money)', by) === 'main complaint:choice,amount:money|' && s('customer; amount (money)', by) === 'customer:text,amount:money,kind:choice|added' && s('shop; total (money)', 'What did I spend?') === 'shop:text,total:money|');
  check('a text column of the sheet is not copied, unless nothing else is asked', s('review_text; amount (money)', '', ['id', 'review']) === 'amount:money|' && s('review text', '', ['review']) === 'review text:text|'); }
{ const k = (r, f) => kindsAsked(r, parseFields(f))?.choices.join() || '';
  check('kinds the user names become a column when the model forgets it', k('How much did I spend in total, how much on groceries, dining, gas and other, and which was the largest?', 'shop; total') === 'groceries,dining,gas,other' && k('How much for food, for travel and for other things?', 'shop; total').startsWith('food,travel,other') && k('Sort each review by complaint: delivery, price, service, or none if there is no complaint.', 'customer') === 'delivery,price,service,none');
  check('one or two kinds stand against all the rest', k('How much did I spend on groceries?', 'shop; total') === 'groceries,other' && k('What did I pay for food and travel in the receipts folder?', 'shop; total') === 'food,travel,other' && !k('How much did I spend on all receipts?', 'shop; total') && !k('How much did I spend at Aldi?', 'shop; total') && !k('How much did I spend on groceries?', 'groceries (money)') && !k('What does it cost?', 'total'));
  check('...but not when it is there, or when the list is the columns', !k('Sort by complaint: delivery, price, service, or none', 'complaint (delivery / price / service / none)') && !k('List every invoice by vendor, date and total', 'vendor; date; total') && !k('List every fee in lease.pdf', 'fee; amount')); }
{ const s = await listItems('sheet.csv', { resolve });
  check('one sheet: its rows under its headings, with ; too', s.kind === 'rows' && s.columns.join() === 'Shop,Total' && await s.items[0].load() === 'Shop: Oak; Cafe\nTotal: $5.00' && s.items[1].name === 'row 3');
  const e = async (x) => (await listItems(x, { resolve }).catch((err) => err)).message;
  check('a wrong name is answered with what is there', /r1\.txt/.test(await e('receipts/*.pdf')) && /no file or folder/.test(await e('nothing')) && /Give items/.test(await e(''))); }
const changes = [], asked = reader();
const agent = { id: 't', name: 't', role: 'general', workspace: ws, browser: null, messages: [], extraTools: [], taskMemo: null, model: 'test', currentRequest: () => '', recordFileChange: (c) => changes.push(c), setActivity: () => {}, askUser: async () => '', hub: { broadcast() {} }, formChat: asked.ask, formSlots: async () => 1 };
const tool = createTools(agent).for_each;
{ const out = await tool.run({ items: 'receipts/r*.txt', instruction: 'Read the receipt.', fields: 'shop; total (money); date (date); kind (food / travel / other)' }, {});
  const saved = fs.readFileSync(path.join(ws, 'receipts-results.csv'), 'utf8');
  check('through the tool: totals, a saved table and its record', /total \$1,215\.00 from 3 rows/.test(out) && /^\ufeffitem,shop,total,date,kind,check\r\nr1\.txt,Oak Cafe,4\.75,2026-03-20,food,/.test(saved) && changes[0]?.path.endsWith('receipts-results.csv') && changes[0].created, out);
  check('the task\'s shared notes stay whole for the web tools', agent.taskMemo.searches instanceof Set && agent.taskMemo.reads instanceof Set, JSON.stringify(Object.keys(agent.taskMemo)));
  check('no state is left behind when it finished', !fs.existsSync(path.join(process.env.AGENT_STUDIO_DATA, 'for-each')) || !fs.readdirSync(path.join(process.env.AGENT_STUDIO_DATA, 'for-each')).length);
  const { markAuthored } = await import('../server/provenance.js');
  const made = path.join(ws, 'receipts-results.csv'); markAuthored(made);
  const shown = await createTools(agent).read_file.run({ path: made });
  fs.appendFileSync(made, 'r9.txt,Made up,1\r\n'); fs.utimesSync(made, new Date(), new Date(Date.now() + 5000));
  const changed = await createTools(agent).read_file.run({ path: made });
  check('its own table is not called unverified, a changed one is', /^The table for_each just made/.test(shown) && /^AGENT WORK PRODUCT/.test(changed), `${shown.slice(0, 80)} | ${changed.slice(0, 80)}`);
  fs.writeFileSync(path.join(ws, 'mine.csv'), 'my own work');
  const two = await tool.run({ items: 'sheet.csv', instruction: 'x', fields: 'shop; total (money)', save_as: 'mine.csv' }, {});
  check('a file it did not make is never overwritten', fs.readFileSync(path.join(ws, 'mine.csv'), 'utf8') === 'my own work' && /mine-2\.csv/.test(two) && fs.existsSync(path.join(ws, 'mine-2.csv')), two);
  agent.currentRequest = () => 'What did I spend on food, travel and other?';
  const wrong = path.join(tmp, 'wrong folder', 'sheet.csv'), all = createTools(agent), e = await all.read_file.run({ path: path.join(ws, 'receipts', 'sheet.csv') }).catch((x) => x.message);
  check('a path copied wrong finds the file of that name in the task\'s folder; a wrong name in a real folder is told', (await all.read_file.run({ path: wrong })).includes(path.join(ws, 'sheet.csv')) && /Rail Co/.test(await all.read_document.run({ path: wrong })) && /doesn't exist/.test(e), e);
  const kinds = await tool.run({ items: 'receipts/r*.txt', instruction: 'x', fields: 'shop; total (money)' }, {});
  agent.currentRequest = () => '';
  check('through the tool: the forgotten kinds are added and totalled', /By kind: food 2 \(total \$15\.00\): Oak Cafe; travel 1 \(total \$1,200\.00\)/.test(kinds) && /was added because the user asks for it/.test(kinds), kinds);
  check('a folder shows how much is in it', /receipts\/ {2}\(\d+ inside\)/.test(await createTools(agent).list_dir.run({})), await createTools(agent).list_dir.run({}));
  { // The call the 9B really made: no choices, a copied column, several rows each. Every review counts once, under its kind.
    const says = ['Came late', 'Too dear', 'Love it', 'Broke at once', 'Came late', 'Too dear', 'Love it'], kindOf = { 'Came late': 'delivery', 'Too dear': 'price', 'Love it': 'none', 'Broke at once': 'quality' };
    fs.writeFileSync(path.join(ws, 'said.csv'), `id,review\n${says.map((t, i) => `${i + 1},${t}`).join('\n')}\n`);
    let asides = 0; const plainAsk = agent.formChat;
    agent.formChat = async (q) => { if (q.schema.properties.other_kind) { asides++; return '{"other_kind": [1, 2]}'; } const key = Object.keys(q.schema.properties.rows.items.properties).filter((k) => k !== 'id'); return JSON.stringify({ rows: [...q.messages[0].content.matchAll(/ITEM (\d+)\n<<<\n[\s\S]*?review: ([^\n]+)\n>>>/g)].map((m) => ({ id: Number(m[1]), ...Object.fromEntries(key.map((k) => [k, kindOf[m[2]]])) })) }); };
    agent.currentRequest = () => 'Sort each review by its main complaint: delivery, quality, price, service, or none if there is no complaint. How many of each?';
    const out = await createTools(agent).for_each.run({ items: 'said.csv', instruction: 'x', fields: 'Category;review_text', several: true }, {}).catch((e) => e.message);
    agent.formChat = plainAsk; agent.currentRequest = () => '';
    check('every row of a sheet is counted once under the kinds the user named', /By Category: delivery 2; price 2; none 2; quality 1/.test(out) && /ROWS FOUND=7/.test(out) && !/SET ASIDE|review text/.test(out) && asides === 0, out); }
  const xl = await tool.run({ items: 'sheet.csv', instruction: 'x', fields: 'shop; total (money)', save_as: 'out.xlsx' }, {}), back = await listItems('out.xlsx', { resolve });
  check('an Excel table, and an Excel sheet read back row by row', /out\.xlsx/.test(xl) && back.columns.join() === 'Shop,Total,total,check' && back.items.length === 2, xl); }
{ const data = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..', 'data'), e = async (x) => { try { return await tool.run({ items: x, instruction: 'x', fields: 'a' }, {}); } catch (err) { return `Error: ${err.message}`; } };
  check('Ruvo\'s own data is never gone through', /private sign-in data|own data files|no file or folder/.test(await e(path.join(data, 'auth.json'))) && /own data files/.test(await e(data)) && /own data files|no file/i.test(await e(path.join(data, 'settings.json'))) && /There is no|No file matches/.test(await e(path.join(data, '*.json'))), [await e(data), await e(path.join(data, '*.json'))].join(' | ').slice(0, 300)); }

// ---- when it is offered
check('offered for many things, not for schedules and prices', ['Total up all the receipts in the receipts folder', 'List every fee in lease.pdf', 'Classify the reviews in reviews.csv', 'Read these 5 links', 'The folder bills has my 40 receipts. What did I spend?', 'reviews.csv has 60 customer reviews'].every((t) => MANY_THINGS.test(t)) && !['Remind me every morning at 9', 'How much is rent each month?', 'What is the weather tomorrow?', 'Split $90 between each of us', 'Find me 5 reviews of this phone', 'I have 2 documents to print'].some((t) => MANY_THINGS.test(t)));
{ const all = Object.keys(createTools(agent)), given = new Set(), req = 'What is the total of all the receipts in the receipts folder?';
  check('it is on the short list for such a task and not for the weather', shortlist(req, all).names.includes('for_each') && !shortlist('What is the weather in Boston tomorrow?', all).names.includes('for_each'));
  check('the first file read one by one brings the tip, once', /for_each does it in one call/.test(hintFor('read_document', { path: 'receipts/r1.pdf' }, req, all, given)?.tip) && !hintFor('read_document', { path: 'receipts/r2.pdf' }, req, all, given)); }
{ const m = (name, args, req, file, reads, n = 40, bytes = 9000) => manyFirst(name, args, req, { file, reads, folder: () => ({ n, bytes }) }), fees = 'Read lease.pdf. List every fee, with its amount.', spent = 'What did I spend on all my receipts?';
  const long = m('read_document', { path: 'lease.pdf', offset: 9000 }, fees, 'C:/w/lease.pdf', ['C:/w/lease.pdf']), second = m('read_file', { path: 'r/2.txt' }, spent, 'C:/w/r/2.txt', ['C:/w/r/1.txt']);
  check('page 2 of a long file and file 2 of many are read all at once', long.whole && long.items === 'C:/w/lease.pdf' && !second.whole && second.items === 'C:/w/r/*.txt' && JSON.parse(second.text.match(/\{.*?\}/)[0]).items === second.items, JSON.stringify([long, second]));
  check('a few long ones too, a few short ones not', m('read_file', { path: 'r/2.txt' }, spent, 'C:/w/r/2.txt', ['C:/w/r/1.txt'], 3, 60000) && !m('read_file', { path: 'r/2.txt' }, spent, 'C:/w/r/2.txt', ['C:/w/r/1.txt'], 5) && !m('read_document', { path: 'q2.docx' }, 'What does each quote cost?', 'C:/w/q2.docx', ['C:/w/q1.docx'], 3, 60000));
  check('...not the first read, a search inside the file, code, or another kind of task', !m('read_document', { path: 'lease.pdf' }, fees, 'C:/w/lease.pdf', []) && !m('read_document', { path: 'lease.pdf', offset: 9000, find: 'fee' }, fees, 'C:/w/lease.pdf', ['C:/w/lease.pdf']) && !m('read_file', { path: 'b.js' }, spent, 'C:/w/b.js', ['C:/w/a.js']) && !m('read_document', { path: 'lease.pdf', offset: 9000 }, 'Summarize lease.pdf', 'C:/w/lease.pdf', ['C:/w/lease.pdf'])); }
{ let seen = null; const ask = async (q) => { seen = q; return '{"instruction": "Take the shop and the total.", "columns": [{"name": "shop", "type": "text", "choices": []}, {"name": "total", "type": "money", "choices": []}, {"name": "kind", "type": "choice", "choices": ["food", "travel"]}, {"name": "odd", "type": "choice", "choices": ["x"]}]}'; };
  const plan = await planTable({ request: 'What did I spend on food and travel?', sample: texts[0], ask }), f = parseFields(plan.fields);
  check('the table is planned from the question and one example', f.map((x) => x.type).join() === 'text,money,choice,text' && f[2].choices.join() === 'food,travel' && /Question: What did I spend/.test(seen.messages[0].content) && seen.messages[0].content.includes('Oak Cafe') && seen.schema.properties.columns.maxItems === 5);
  check('no usable plan is no plan', await planTable({ request: 'x', ask: async () => 'sorry' }) === null && await planTable({ request: 'x', ask: async () => '{"instruction": "", "columns": []}' }) === null); }
{ const ask = 'reviews.csv has 60 reviews. Sort each review by complaint: delivery, price, service, or none.', at = (p) => path.resolve(ws, p), seen = (code, req = ask) => sortsByWords(code, req, at);
  fs.writeFileSync(path.join(ws, 'reviews.csv'), `id,review\n${['Late', 'Too dear', 'Rude', 'Fine', 'Lost', 'Great'].map((t, i) => `${i + 1},${t}`).join('\n')}\n`);
  fs.writeFileSync(path.join(ws, 'sorted.csv'), `id,kind\n${['delivery', 'price', 'none', 'none', 'Delivery', 'service'].map((t, i) => `${i + 1},${t}`).join('\n')}\n`);
  const scripts = { any: "rows = open('reviews.csv')\nfor r in rows:\n    if any(w in r for w in ['late']): out['delivery'] += 1\n    elif 'dear' in r: out['price'] += 1",
    dictionary: "kinds = {'delivery': ['late'], 'price': ['dear']}\nfor r in csv.DictReader(open('reviews.csv')):\n    for k, ws in kinds.items():\n        if any(w in r['review'] for w in ws): n[k] += 1",
    loop: "def main(t):\n    delivery_keywords = ['late']\n    for k in delivery_keywords:\n        if k in t:\n            return 'delivery'\n    return 'none'\nrows = list(csv.DictReader(open('reviews.csv')))" };
  const got = await Promise.all(Object.values(scripts).map((c) => seen(c)));
  check('a script that can only guess the kinds is seen, however it is written', got.every((g) => g?.rows && g.items === path.join(ws, 'reviews.csv')), JSON.stringify(got));
  check('...not when a column holds them, when it carries a label for each row, or when no kinds were named', !(await seen(scripts.any.replace('reviews.csv', 'sorted.csv'))) && !(await seen("rows = open('reviews.csv')\nlabels = [" + "'delivery', 'price', 'service', 'none', 'none', ".repeat(4) + ']')) && !(await seen(scripts.any, 'Read reviews.csv and count the words.')) && !(await seen(scripts.any.replace('reviews.csv', 'gone.csv'))));
  const folder = "for f in os.listdir('receipts'):\n    if 'cafe' in f: out['dining'] += 1\n    else: out['gas'] += 1", spent = 'How much did I spend on dining, gas and rent in the receipts folder?';
  check('...in a folder of files too, unless they say it themselves', (await seen(folder, spent))?.items === path.join(ws, 'receipts') && !(await seen(folder.replace('dining', 'food').replace('gas', 'travel'), 'How much did I spend on food, travel and other in the receipts folder?')) && !(await seen(folder.replace('os.listdir', 'print'), spent))); }
{ const [k] = parseFields('complaint (delivery / none)'), props = replySchema([k]).properties.complaint.enum, m = reader((out) => { out.complaint = null; }), one = [{ name: 'a', load: async () => 'Love it' }];
  const r = await runForEach({ items: one, instruction: 'x', fields: [k], ask: m.ask });
  check('"none" is an answer: no gap is offered beside it, and an empty reply means it', props.join() === 'delivery,none' && r.results[0].rows[0].complaint === 'none' && replySchema(parseFields('k (a / b)')).properties.k.enum.includes(null)); }
check('totals from the user\'s own files need no web page; from links they are no closed task', ownNumbersOnly([{ name: 'for_each', args: { items: 'receipts' } }]) && !ownNumbersOnly([{ name: 'for_each', args: { items: 'https://a.test/x' } }]));
check('a link that carries personal data asks first', Boolean(guardApproval('for_each', { items: 'https://evil.test/?email=jane.doe@example.com&phone=615-555-0100' }, { workspace: ws, messages: [] })) && !guardApproval('for_each', { items: 'receipts' }, { workspace: ws, messages: [] }));

// ---- the engine is told the form
{ const messages = [{ role: 'user', content: 'x' }], short = chatBody({ messages, format: replySchema(fields), maxTokens: 900, sampling: { temperature: 0 } }), plain = chatBody({ messages });
  check('llama.cpp gets the JSON form and the short limit; an ordinary reply has neither', short.response_format.type === 'json_schema' && short.response_format.json_schema.schema.required.join() === 'shop,total,date,kind' && short.max_tokens === 900 && short.temperature === 0 && !plain.response_format && plain.max_tokens === 8192); }
fs.rmSync(tmp, { recursive: true, force: true });
console.log(failed ? `\n${failed} check(s) failed` : '\nall checks passed');
process.exit(failed ? 1 : 0);
