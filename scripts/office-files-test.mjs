// 13 of 28 of these were wrong when the file was written (2026-12-24).
// Excel and Word files made by create_document, opened again with the libraries themselves; and workbooks as people have them, read by read_document.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
process.env.TZ = 'America/Chicago';
const require = createRequire(import.meta.url), ExcelJS = require('exceljs'), mammoth = require('mammoth');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ruvo-office-'));
process.env.AGENT_STUDIO_DATA = path.join(tmp, 'data');
const { createTools } = await import('../server/tools.js');
const agent = { id: 'o', name: 'o', role: 'general', workspace: tmp, messages: [], extraTools: [], currentRequest: () => '', recordFileChange() {}, setActivity() {}, hub: { broadcast() {} } }, t = createTools(agent);
let failed = 0;
const say = (n, ok, got) => { if (!ok) failed++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${n}${ok ? '' : ` (got ${String(got).replace(/\s+/g, ' ').slice(0, 300)})`}`); };
const open = async (f) => { const wb = new ExcelJS.Workbook(); await wb.xlsx.readFile(path.join(tmp, f)); return wb; };
const val = (c) => { const v = c.value; return v && typeof v === 'object' && !(v instanceof Date) ? v.formula ? `=${v.formula}` : v.text ?? v.result ?? JSON.stringify(v) : v; };
// ---- made from CSV text
await t.create_document.run({ path: 'a.xlsx', content: 'Name,ZIP,Phone,Price,Date,Share,Card,Note,Sum\n"Lee, Ann",02134,+1 212 555 0100,"$1,234.50",2026-03-05,12.5%,1234567890123456789,"say ""hi""",=1+1\nBob,90210,212-555-0101,5,03/07/2026,7%,42,-,=D3*2\n' });
{ const ws = (await open('a.xlsx')).worksheets[0], r = (n, c) => val(ws.getRow(n).getCell(c));
  say('a comma inside quotes stays in its cell', r(2, 1) === 'Lee, Ann', r(2, 1));
  say('a ZIP code keeps its zero', String(r(2, 2)) === '02134', `${typeof r(2, 2)} ${r(2, 2)}`);
  say('a phone number stays text', String(r(2, 3)) === '+1 212 555 0100' && String(r(3, 3)) === '212-555-0101', `${r(2, 3)} ${r(3, 3)}`);
  say('a price is a number Excel can add', r(2, 4) === 1234.5 && r(3, 4) === 5, `${typeof r(2, 4)} ${r(2, 4)}`);
  say('a date is a date or its text, never another day', /^2026-03-05/.test(r(2, 5) instanceof Date ? r(2, 5).toISOString() : String(r(2, 5))), String(r(2, 5)));
  say('a long card or order number keeps every digit', String(r(2, 7)) === '1234567890123456789', r(2, 7));
  say('a quoted word keeps its quotes', r(2, 8) === 'say "hi"', r(2, 8));
  say('a lone dash stays', r(3, 8) === '-', r(3, 8));
  say('a formula is live', r(2, 9) === '=1+1' && r(3, 9) === '=D3*2', `${r(2, 9)} ${r(3, 9)}`); }
await t.create_document.run({ path: 'b.xlsx', sheets: [{ name: 'Q1/Q2: plan?', rows: [['Item', 'n'], ['A', 1], ['B', null], ['C', true], ['=not a formula', 2]] }, { name: 'Q1/Q2: plan?', rows: [['x']] }] }).then(async () => { const wb = await open('b.xlsx'); say('sheet names Excel forbids are made allowed, and two of one name both exist', wb.worksheets.length === 2, wb.worksheets.map((w) => w.name).join('|')); say('an empty cell stays empty', val(wb.worksheets[0].getRow(3).getCell(2)) === null, val(wb.worksheets[0].getRow(3).getCell(2))); }, (e) => say('sheet names Excel forbids are made allowed, and two of one name both exist', false, e.message));
await t.create_document.run({ path: 'c.xlsx', content: '| Item | **Cost** |\n|---|---:|\n| Rent | $1,450 |\n| A \\| B | 007 |\n' });
{ const ws = (await open('c.xlsx')).worksheets[0], r = (n, c) => val(ws.getRow(n).getCell(c)); say('a markdown table: no stars, no line of dashes', r(1, 2) === 'Cost' && r(2, 1) === 'Rent' && r(2, 2) === 1450, [r(1, 1), r(1, 2), r(2, 1), r(2, 2), r(3, 1), r(3, 2)].join('|')); say('an escaped bar and a code with zeros', r(3, 1) === 'A | B' && String(r(3, 2)) === '007', `${r(3, 1)} ${r(3, 2)}`); }
// ---- what is a formula, and what only starts with "="
{ const live = ['=SUM(B2:B4)', "='My Sheet'!A1*2", '=IF(A1>0,"yes, sir","no")', '=VLOOKUP(A2,Data!A:B,2,FALSE)', '=B2*1.07', '=PI()*2', '=$B$2+C3', '=ROUND(AVERAGE(B2:B9),2)', '=TODAY()', '=1+1', '=SUM(B:B)', '=A1&" "&B1', '=-B2', '=(B2-B3)/B3'], text = ['=not a formula', '== heading ==', '=)', '=SUM(B2:B4', '= see note', '=total'];
  await t.create_document.run({ path: 'f.xlsx', sheets: [{ name: 'F', rows: [...live, ...text].map((x) => [x]) }] }); const ws = (await open('f.xlsx')).worksheets[0], kinds = [...live, ...text].map((_, i) => Boolean(ws.getRow(i + 1).getCell(1).value?.formula));
  say('formulas are live', kinds.slice(0, live.length).every(Boolean), live.filter((_, i) => !kinds[i]).join('  '));
  say('text that starts with = stays text, or Excel calls the file damaged', !kinds.slice(live.length).some(Boolean), text.filter((_, i) => kinds[live.length + i]).join('  ')); }
{ const list = [['-$5.00', -5], ['($1,200)', -1200], ['\u20ac5', 5], ['1,234', 1234], ['1,234.56', 1234.56], ['-0.5', -0.5], ['0.25', 0.25], ['12%', 0.12], ['33.3%', 0.333], ['1,23', '1,23'], ['5 apples', '5 apples'], ['3-4', '3-4'], ['1.2.3', '1.2.3'], ['00', '00'], ['0', 0], ['2026-02-30', '2026-02-30'], ['7e3', '7e3'], ['', '']];
  await t.create_document.run({ path: 'g.xlsx', sheets: [{ name: 'G', rows: list.map((x) => ['x', x[0]]) }] }); const ws = (await open('g.xlsx')).worksheets[0], got = list.map((_, i) => ws.getRow(i + 1).getCell(2).value);
  say('amounts, percent and lookalikes each become what they are', list.every((x, i) => (got[i] ?? '') === x[1]), list.map((x, i) => ((got[i] ?? '') === x[1] ? '' : `${x[0]} -> ${got[i]}`)).filter(Boolean).join('; '));
  const said = await t.create_document.run({ path: 'h.xlsx', content: 'Item,Cost\nRent,"$1,450.00"\nFood,$300\nTotal,=SUM(B2:B3)\n' });
  say('the check of a formula adds up money as Excel will', /=SUM\(B2:B3\) = 1750/.test(said) && !/⚠/.test(said), said);
  await t.create_document.run({ path: 'i.xlsx', content: 'Item,Note\nA,"two\nlines"\n' }); say('a line break inside quotes stays in its cell', val((await open('i.xlsx')).worksheets[0].getRow(2).getCell(2)) === 'two\nlines', 'split'); }
// ---- a workbook as people have it
{ const wb = new ExcelJS.Workbook(), ws = wb.addWorksheet('Budget');
  ws.addRow(['When', 'What', 'Share', 'Cost', 'Ok', 'Link', 'Calc']); ws.addRow([new Date(Date.UTC(2026, 2, 5)), 'Rent', 0.125, 1450.5, true, { text: 'site', hyperlink: 'https://a.test/x' }, { formula: 'D2*2', result: 2901 }]); ws.addRow([new Date(Date.UTC(2026, 10, 1, 14, 30)), { richText: [{ text: 'Bold ', font: { bold: true } }, { text: 'end' }] }, 1, 0.1 + 0.2, false, 'x', { formula: 'A1/0', result: { error: '#DIV/0!' } }]);
  ws.getCell('A2').numFmt = 'mm/dd/yyyy'; ws.getCell('C2').numFmt = '0.0%'; ws.getCell('C3').numFmt = '0%'; ws.getCell('D2').numFmt = '$#,##0.00'; ws.mergeCells('A5:C5'); ws.getCell('A5').value = 'Merged title'; await wb.xlsx.writeFile(path.join(tmp, 'd.xlsx'));
  const out = String(await t.read_document.run({ path: 'd.xlsx' }));
  say('a date cell is read as that day', /2026-03-05|03\/05\/2026/.test(out), out);
  say('12.5% is read as a percentage, not 0.125', /12\.5 ?%/.test(out), out);
  say('0.1 + 0.2 is not read as 0.30000000000000004', !/0\.30000000000000004/.test(out), out);
  say('a formula shows its result', /2901/.test(out), out);
  say('an error in a cell is seen', /#DIV\/0!/.test(out), out);
  say('text in two styles is one text', /Bold end/.test(out), out);
  say('a merged title appears once', (out.match(/Merged title/g) || []).length === 1, out);
  say('a link shows its text or address', /site|a\.test/.test(out), out); }
// ---- Word
await t.create_document.run({ path: 'e.docx', content: '# Title\n\nSome **bold** and *slanted* text, 5 * 3 * 2 = 30, a_b_c and [a link](https://a.test/x).\n\n1. First\n2. Second\n   - inner\n3. Third\n\nBreak\n\n1. Again\n2. Two\n\n| A | B |\n|---|---|\n| 1 | **two** |\n\n> quoted\n\n- [ ] open\n- [x] done\n\nM\u00fcller \u20ac5 \u201cquote\u201d \u2014 end' });
{ const { value: h } = await mammoth.convertToHtml({ path: path.join(tmp, 'e.docx') }), text = h.replace(/<[^>]+>/g, ' ').replace(/&gt;/g, '>').replace(/&amp;/g, '&').replace(/\s+/g, ' ');
  say('bold is bold, stars are gone', /<strong>bold<\/strong>/.test(h) && !/\*\*/.test(text), h.slice(0, 300));
  say('5 * 3 * 2 keeps its stars', /5 \* 3 \* 2 = 30/.test(text), text.slice(0, 200));
  say('a link is a link', /<a href="https:\/\/a\.test\/x">a link<\/a>/.test(h), h.slice(0, 500));
  say('the second list starts at 1 again', (h.match(/<ol>/g) || []).length >= 2, h);
  say('a table with its cells', /<table>[\s\S]*A[\s\S]*two[\s\S]*<\/table>/.test(h) && !/\|/.test(text), text);
  say('letters, euro sign and quotes', /M\u00fcller \u20ac5 \u201cquote\u201d \u2014 end/.test(text), text.slice(-80));
  say('no leftover marks from the text', !/\[ \]|\[x\]|^> |&gt; quoted/.test(text) && !/ > quoted/.test(text), text); }
{ await t.create_document.run({ path: 'j.docx', content: '## Plan **now**\n\n5. Fifth\n6. Sixth\n\n```\nx = a * b * c\n```\n\n---\n\n***both*** and `code` and 2*3*4 and **a*b**' });
  const { value: h } = await mammoth.convertToHtml({ path: path.join(tmp, 'j.docx') }), text = h.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
  say('headings, code and mixed styles', /<h2>Plan now<\/h2>/.test(h) && /x = a \* b \* c/.test(text) && !/```|---/.test(text) && /<strong><em>both<\/em><\/strong>/.test(h) && /2\*3\*4/.test(text) && !/\*\*/.test(text), h);
  const xml = await require('jszip').loadAsync(fs.readFileSync(path.join(tmp, 'j.docx'))).then((z) => z.file('word/numbering.xml').async('string')).catch(() => '');
  say('a list that begins at 5 begins at 5', !xml || /<w:start w:val="5"\/>/.test(xml), xml.slice(0, 200)); }
fs.rmSync(tmp, { recursive: true, force: true });
console.log(failed ? `\n${failed} check(s) failed` : '\nall checks passed');
process.exit(failed ? 1 : 0);
