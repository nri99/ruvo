// for_each, read_file and edit_file on files as people really have them: exports without headings or with lines above them,
// old Windows text, a table open in Excel, its own table from last time. The stand-in model copies perfectly, so every
// wrong result would be Ruvo's own. Ten of these were wrong when the file was written (2026-12-24).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ruvo-messy-')), ws = path.join(tmp, 'ws');
fs.mkdirSync(ws, { recursive: true });
process.env.AGENT_STUDIO_DATA = path.join(tmp, 'data');
const { createTools } = await import('../server/tools.js'), { createDocument } = await import('../server/doctools.js');
let request = '';
const pull = (t) => ({ total: t.match(/(?:total|amount)[^\d($€£-]*([-(]?[$€£]?\s?-?[\d.,]*\d\)?(?:\s?€)?)/i)?.[1] ?? null, shop: t.match(/(?:shop|store|name)[^:\n]*:\s*(.+)/i)?.[1]?.trim() ?? null });
const formChat = async ({ messages, schema }) => {
  if (schema.properties.other_kind) return '{"other_kind": []}';
  const text = messages[0].content, row = (t, keys) => Object.fromEntries(keys.map((k) => [k, /shop|store/.test(k) ? pull(t).shop : pull(t).total]));
  if (schema.properties.rows?.items?.properties?.id) { const keys = Object.keys(schema.properties.rows.items.properties).filter((k) => k !== 'id'); return JSON.stringify({ rows: [...text.matchAll(/ITEM (\d+)\n<<<\n([\s\S]*?)\n>>>/g)].map((m) => ({ id: +m[1], ...row(m[2], keys) })) }); }
  if (schema.properties.rows) { const keys = Object.keys(schema.properties.rows.items.properties).filter((k) => k !== 'quote'), r = row(text.match(/<<<\n([\s\S]*?)\n>>>/)[1], keys); return JSON.stringify({ rows: Object.values(r).some(Boolean) ? [{ quote: null, ...r }] : [] }); }
  return JSON.stringify(row(text.match(/<<<\n([\s\S]*?)\n>>>/)[1], Object.keys(schema.properties)));
};
const agent = { id: 'm', name: 'm', role: 'general', workspace: ws, browser: null, messages: [], extraTools: [], taskMemo: null, model: 'test', currentRequest: () => request, recordFileChange() {}, setActivity() {}, askUser: async () => '', hub: { broadcast() {}, save() {} }, formChat, formSlots: async () => 1 };
const tool = createTools(agent).for_each, w = (f, t) => { fs.mkdirSync(path.dirname(path.join(ws, f)), { recursive: true }); fs.writeFileSync(path.join(ws, f), t); };
const run = async (a) => { agent.taskMemo = null; try { return await tool.run({ instruction: 'Read it.', fields: 'total (money)', ...a }, {}); } catch (e) { return `ERROR: ${e.message}`; } };
let failed = 0;
const want = (name, out, re, not) => { const ok = re.test(out) && !(not && not.test(out)); if (!ok) failed++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : ` (${out.replace(/\n+/g, ' / ').slice(0, 420)})`}`); };

w('noheader.csv', 'Aldi,2026-01-05,12.00\nShell,2026-01-06,30.00\nPublix,2026-01-07,8.00\n');
want('a CSV without headings keeps its first row', await run({ items: 'noheader.csv' }), /ITEMS READ=3/);
w('bank.csv', 'Account export\nCreated 2026-12-01\n\nDate,Shop,Amount\n2026-01-05,Aldi,12.00\n2026-01-06,Shell,30.00\n');
want('lines above the headings are no rows', await run({ items: 'bank.csv' }), /ITEMS READ=2;/);
w('gaps.csv', 'Shop,Amount\nAldi,12.00\n,\n\nShell,30.00\n , \n');
want('empty rows are not counted', await run({ items: 'gaps.csv' }), /ITEMS READ=2;[\s\S]*total \$?42\.00/);
w('quoted.csv', 'Shop,Note,Amount\n"Aldi, Main St","two\nlines",12.00\n"The ""Best""",x,30.00\n');
want('commas, quotes and line breaks inside cells', await run({ items: 'quoted.csv' }), /ITEMS READ=2;[\s\S]*total \$?42\.00/);
fs.writeFileSync(path.join(ws, 'utf16.csv'), Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('Shop\tAmount\nMüller\t12.00\nShell\t30.00\n', 'utf16le')]));
want('a "Unicode text" export from Excel', await run({ items: 'utf16.csv' }), /ITEMS READ=2;[\s\S]*total \$?42\.00/);
fs.writeFileSync(path.join(ws, 'latin1.csv'), Buffer.from('Shop;Amount\nM\u00fcller;12,00\nShell;30,00\n', 'latin1'));
want('an older Windows export keeps its umlauts', await run({ items: 'latin1.csv', fields: 'shop; total (money)' }) + fs.readdirSync(ws).filter((f) => /latin1.*results/.test(f)).map((f) => fs.readFileSync(path.join(ws, f), 'utf8')).join(''), /Müller/, /\ufffd/);
w('bills/a.txt', 'Total: $10.00'); w('bills/b.txt', 'Total: $20.00'); w('bills/c.txt', 'Total: $30.00');
want('files named with commas between them', await run({ items: 'bills/a.txt, bills/b.txt, bills/c.txt' }), /ITEMS READ=3;[\s\S]*total \$60\.00/);
w('bills/smith, john.txt', 'Total: $5.00');
want('a file with a comma in its name', await run({ items: 'bills/smith, john.txt' }), /ITEMS READ=1;/, /ERROR/);
fs.unlinkSync(path.join(ws, 'bills', 'smith, john.txt'));
want('the folder once', await run({ items: 'bills', save_as: 'bills/sum.csv' }), /ITEMS READ=3;[\s\S]*total \$60\.00/);
want('...and again: its own table from last time is no bill', await run({ items: 'bills', save_as: 'bills/sum.csv' }), /ITEMS READ=3;[\s\S]*total \$60\.00/);
{ const locked = path.join(ws, 'locked.csv'); w('locked.csv', ''); fs.unlinkSync(locked); const fsp = await import('node:fs/promises'), real = fsp.default.writeFile; fsp.default.writeFile = async (f, ...r) => { if (String(f) === locked) throw Object.assign(new Error('EBUSY: resource busy or locked'), { code: 'EBUSY' }); return real(f, ...r); };
  want('the table is open in Excel: the result is not lost', await run({ items: 'bills/*.txt', save_as: 'locked.csv' }), /total \$60\.00/); fsp.default.writeFile = real; }
w('refund/1.txt', 'Total: $50.00'); w('refund/2.txt', 'Total: -$20.00'); w('refund/3.txt', 'Total: ($5.00)');
want('refunds are taken off', await run({ items: 'refund' }), /total \$25\.00 from 3 rows/);
w('euro/1.txt', 'Total: 1.234,50 €'); w('euro/2.txt', 'Total: 12,00 €');
want('European amounts', await run({ items: 'euro' }), /total €1,246\.50/);
w('html/1.html', '<html><head><style>.a{total:9}</style><script>var total=99</script></head><body><p>Shop: A</p><p>Total: <b>$7.00</b></p></body></html>'); w('html/2.html', '<p>Total: $3.00</p>');
want('web pages saved as files: the text, not the code', await run({ items: 'html' }), /total \$10\.00/);
await createDocument(path.join(ws, 'two.xlsx'), { sheets: [{ name: 'Jan', rows: [['Shop', 'Amount'], ['Aldi', 12], ['Shell', 30]] }, { name: 'Feb', rows: [['Shop', 'Amount'], ['Aldi', 100]] }] });
want('sheets with the same headings are one table', await run({ items: 'two.xlsx' }), /ITEMS READ=3;[\s\S]*total \$?142\.00[\s\S]*Read together: the sheets Jan, Feb/);
await createDocument(path.join(ws, 'mixed.xlsx'), { sheets: [{ name: 'Bills', rows: [['Shop', 'Amount'], ['Aldi', 12]] }, { name: 'Ideas', rows: [['Wish', 'Who'], ['Bike', 'Ana']] }] });
want('a sheet with other headings is said to be left out', await run({ items: 'mixed.xlsx' }), /ITEMS READ=1;[\s\S]*not read: Ideas/);
await createDocument(path.join(ws, 'nums.xlsx'), { sheets: [{ name: 'A', rows: [['Shop', 'Amount'], ['Aldi', 1234.5], ['Shell', 0.1], ['X', 0.2]] }] });
want('numbers of an Excel sheet add up exactly', await run({ items: 'nums.xlsx' }), /total \$?1,234\.80/);
w('empty/one.txt', ''); w('empty/two.txt', 'Total: $4.00');
want('an empty file is named, the other counts', await run({ items: 'empty' }), /ITEMS READ=1; ITEMS NOT READ=1[\s\S]*one\.txt/);
w('same/x/r.txt', 'Total: $1.00'); w('same/y/r.txt', 'Total: $2.00');
want('files of one name in two folders', await run({ items: 'same/**/*.txt' }), /x[\\/]r\.txt[\s\S]*y[\\/]r\.txt/);
w('sp ace/fi le [1].txt', 'Total: $6.00');
want('spaces and brackets in names', await run({ items: 'sp ace/fi le [1].txt' }), /ITEMS READ=1;/, /ERROR/);
want('a pattern in a folder with brackets', await run({ items: 'sp ace/*.txt' }), /ITEMS READ=1;/, /ERROR/);
w('dup.csv', 'Shop,Amount,Amount\nAldi,1.00,2.00\n');
want('two columns of one name are both kept', await run({ items: 'dup.csv' }) + fs.readFileSync(path.join(ws, fs.readdirSync(ws).find((f) => /^dup-results/.test(f)) || 'dup.csv'), 'utf8'), /Aldi,1\.00,2\.00|Aldi,1,2/);
w('big.txt', `${'Nothing here to see at all. '.repeat(1200)}\nTotal: $77.00\n${'More of the same text again. '.repeat(1200)}`);
want('an amount in the middle of a long file', await run({ items: 'big.txt', several: false }), /77\.00/);
// ---- text in the encoding it really has
{ const { decodeText, encodeText } = await import('../server/savefile.js'), all = createTools(agent), old = path.join(ws, 'alt.txt'), euro = '\u20ac', text = `M\u00fcller schuldet 5 ${euro}\r\nStra\u00dfe 3\r\n`;
  const bytes = Buffer.from([0x4d, 0xfc, 0x6c, 0x6c, 0x65, 0x72, 0x20, 0x73, 0x63, 0x68, 0x75, 0x6c, 0x64, 0x65, 0x74, 0x20, 0x35, 0x20, 0x80, 0x0d, 0x0a, 0x53, 0x74, 0x72, 0x61, 0xdf, 0x65, 0x20, 0x33, 0x0d, 0x0a]); // the same text in Windows-1252, byte by byte
  want('Windows-1252 is read as it was written, the euro sign too', decodeText(bytes).text, new RegExp(`^M\u00fcller schuldet 5 ${euro}\r\n`));
  for (const e of ['utf8', 'utf8-bom', 'utf16le', 'utf16be', 'windows-1252']) want(`${e} there and back`, `${JSON.stringify(decodeText(encodeText(text, e)).text === text)} ${decodeText(encodeText(text, e)).encoding}`, new RegExp(`^true ${e}$`));
  want('the bytes are the old ones', String(encodeText(text, 'windows-1252').equals(bytes)), /^true$/);
  want('a letter Windows-1252 lacks is not lost', decodeText(encodeText('\u0141\u00f3d\u017a', 'windows-1252')).text, /^\u0141\u00f3d\u017a$/);
  fs.writeFileSync(old, bytes);
  want('read_file shows the letters', await all.read_file.run({ path: 'alt.txt' }), /M\u00fcller/, /\ufffd/);
  await all.edit_file.run({ path: 'alt.txt', old_text: 'schuldet 5', new_text: 'schuldet 7' });
  const expected = Buffer.from(bytes); expected[16] = 0x37;
  want('edit_file changes only what it should: every other byte stays', String(fs.readFileSync(old).equals(expected)), /^true$/);
  fs.writeFileSync(old, Buffer.concat([Buffer.from('gr\u00fc\u00df gr\u00fc\u00df gr\u00fc\u00df ', 'utf8'), Buffer.from([0xfc])]));
  want('a file of mixed encodings is not made worse', await all.edit_file.run({ path: 'alt.txt', old_text: 'gr', new_text: 'Gr' }).then((r) => `EDITED ${r}`, (e) => e.message), /mixes two text encodings/); }
{ const all = createTools(agent); w('2026', 'a file with a number for a name');
  want('a path given as a number or an object is still a path', `${await all.read_file.run({ path: 2026 })} ${await all.read_file.run({ path: { path: '2026' } })}`, /number for a name[\s\S]*number for a name/); }
fs.rmSync(tmp, { recursive: true, force: true });
console.log(failed ? `\n${failed} check(s) failed` : '\nall checks passed');
process.exit(failed ? 1 : 0);
