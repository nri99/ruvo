// Coder file tools end to end (2026-11-16, coder vs Claude Code): edit_file replace_all for renames, and
// search_files content mode with a glob filter and context lines.
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import { createTools } from '../server/tools.js';
let failed = 0;
const check = (name, ok, info = '') => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : ' ' + info}`); if (!ok) failed++; };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'coder-edit-'));
try {
  const tools = createTools({ workspace: tmp, messages: [], browser: { page: null }, currentRequest: () => '', recordFileChange: () => {} });
  const file = path.join(tmp, 'calc.js');
  const src = 'function addUp(a, b) {\n  return a + b;\n}\nconsole.log(addUp(1, 2));\nconsole.log(addUp(3, 4));\n';
  fs.writeFileSync(file, src);
  let refused = '';
  try { await tools.edit_file.run({ path: 'calc.js', old_text: 'addUp', new_text: 'sum' }); } catch (e) { refused = e.message; }
  check('a repeated snippet is refused without replace_all, and the error names replace_all', /3 times/.test(refused) && /replace_all/.test(refused), refused);
  check('the refused edit changed nothing', fs.readFileSync(file, 'utf8') === src);
  const out = await tools.edit_file.run({ path: 'calc.js', old_text: 'addUp', new_text: 'sum', replace_all: true });
  const after = fs.readFileSync(file, 'utf8');
  check('replace_all renames every occurrence', !after.includes('addUp') && after.split('sum(').length - 1 === 3, after);
  check('the result says how many were replaced', /replaced all 3 occurrences/.test(out), out);
  await tools.edit_file.run({ path: 'calc.js', old_text: 'return a + b;', new_text: 'return a + b + 0;' });
  check('a single edit still works', fs.readFileSync(file, 'utf8').includes('return a + b + 0;'));

  // edits[]: several changes in one call, all or none.
  const multi = path.join(tmp, 'multi.js');
  const m0 = 'const a = 1;\nconst b = 2;\nconst c = 3;\n';
  fs.writeFileSync(multi, m0);
  const mOut = await tools.edit_file.run({ path: 'multi.js', edits: [{ old_text: 'const a = 1;', new_text: 'const a = 10;' }, { old_text: 'const c = 3;', new_text: 'const c = 30;' }] });
  check('a list of edits applies every change in one call', fs.readFileSync(multi, 'utf8') === 'const a = 10;\nconst b = 2;\nconst c = 30;\n' && /2 edits/.test(mOut), mOut);
  const m1 = fs.readFileSync(multi, 'utf8');
  let mErr = '';
  try { await tools.edit_file.run({ path: 'multi.js', edits: [{ old_text: 'const b = 2;', new_text: 'const b = 20;' }, { old_text: 'const zzz = 9;', new_text: 'x' }] }); } catch (e) { mErr = e.message; }
  check('when one edit in the list fails, nothing is written and the error names which', fs.readFileSync(multi, 'utf8') === m1 && /Edit 2 of 2/.test(mErr), mErr);
  await tools.edit_file.run({ path: 'multi.js', edits: JSON.stringify([{ old_text: 'const b = 2;', new_text: 'const b = 20;' }]) });
  check('edits passed as JSON text work too', fs.readFileSync(multi, 'utf8').includes('const b = 20;'));

  fs.writeFileSync(path.join(tmp, 'notes.txt'), 'sum of the week\n');
  const hits = await tools.search_files.run({ query: 'return a', path: '.', glob: '*.js', context: 1 }, {});
  check('context shows the line before and after the match', /calc\.js-1- function sum\(a, b\) \{/.test(hits) && /calc\.js:2:/.test(hits) && /calc\.js-3- \}/.test(hits), hits);
  const filtered = await tools.search_files.run({ query: 'sum', path: '.', glob: '*.js' }, {});
  check('the glob filter leaves out other file types', /calc\.js/.test(filtered) && !/notes\.txt/.test(filtered), filtered);
  // A single file as the path is searched itself (it used to say "No matches" for text the file has).
  const one = await tools.search_files.run({ query: 'sum', path: 'notes.txt' }, {});
  check('a file as the path is searched', /notes\.txt:1: sum of the week/.test(one) && !/No matches/.test(one), one);
  const oneName = await tools.search_files.run({ query: '*.txt', path: 'notes.txt', mode: 'names' }, {});
  check('a file as the path matches by name', /^notes\.txt$/m.test(oneName), oneName);
  const miss = await tools.search_files.run({ query: 'nothing-like-this', path: 'notes.txt' }, {});
  check('a file without the text still says no matches', /No matches/.test(miss), miss);

  const coderTools = createTools({ workspace: tmp, role: 'coder', messages: [], browser: { page: null }, currentRequest: () => '', recordFileChange: () => {} });
  const cOut = await coderTools.edit_file.run({ path: 'calc.js', old_text: 'return a + b + 0;', new_text: 'return a + b + 1;' });
  check('coder edit_file includes a compact diff preview', /Diff preview \(L2\):/.test(cOut) && /- 2\|\s+return a \+ b \+ 0;/.test(cOut) && /\+ 2\|\s+return a \+ b \+ 1;/.test(cOut), cOut);
  const cSearch = await coderTools.search_files.run({ query: 'return a', path: '.', glob: '*.js' }, {});
  check('coder search_files defaults to 1 context line', /calc\.js-1-/.test(cSearch) && /calc\.js:2:/.test(cSearch) && /calc\.js-3-/.test(cSearch), cSearch);

  const big = path.join(tmp, 'big.js');
  fs.writeFileSync(big, `${Array.from({ length: 12 }, (_, i) => `const c${i} = ${i};`).join('\n')}\nexport function alphaTarget(x) {\n  return x;\n}\nexport class BetaService {\n  run() {}\n}\n`);
  const rOut = await coderTools.read_file.run({ path: 'big.js', start_line: 1, max_lines: 10 }, {});
  check('coder truncated read_file appends symbol outline of remaining lines',
    /Outline of remaining lines:/.test(rOut) && /L13: export function alphaTarget/.test(rOut) && /L16: export class BetaService/.test(rOut), rOut);
} finally { fs.rmSync(tmp, { recursive: true, force: true }); }
console.log(failed ? `\n${failed} check(s) failed` : '\nall checks passed');
process.exitCode = failed ? 1 : 0;
