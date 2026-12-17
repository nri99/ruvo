import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import { run, syntaxNote, verifyEditedFiles } from '../server/syntaxcheck.js';
import { coderVerifyGate } from '../server/agent.js';
const d = fs.mkdtempSync(path.join(os.tmpdir(), 'sx-')); const w = (n, t) => { const p = path.join(d, n); fs.writeFileSync(p, t); return p; };
let failed = 0; const check = (n, ok, i = '') => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${n} ${ok ? '' : i}`); if (!ok) failed++; };
let r = await run(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], undefined, 200);
check('timed-out command yields no error', r === '', r);
r = await run(process.execPath, ['-e', 'console.error("intentional syntax error"); process.exit(1)'], undefined, 2000);
check('nonzero command returns its error text', r.includes('intentional syntax error'), r);
r = await syntaxNote(w('a.js', 'const x = 1;\n')); check('good JS: OK', /OK/.test(r), r);
r = await syntaxNote(w('b.js', 'function f( {\n')); check('broken JS: FAILED with the line', /FAILED/.test(r) && /b\.js:\d/.test(r), r);
// Node 24's `node --check` exits 0 on a broken .js file that uses export when no package.json says "type": "module"
// (this temp folder has none): the file must still fail, with its own name, not the temporary .mjs copy's.
r = await syntaxNote(w('esm.js', 'export const add = (a, b => a + b;\n')); check('broken ES-module .js without package.json: FAILED', /FAILED/.test(r) && /esm\.js:\d/.test(r) && !/\.mjs/.test(r), r);
fs.mkdirSync(path.join(d, 'cjs-pkg')); fs.writeFileSync(path.join(d, 'cjs-pkg', 'package.json'), '{"name":"x"}');
r = await syntaxNote(w(path.join('cjs-pkg', 'esm.js'), 'export const add = (a, b => a + b;\n')); check('broken ES-module .js in a package.json without "type": FAILED', /FAILED/.test(r), r);
r = await syntaxNote(w('esm-ok.js', 'import fs from "node:fs";\nexport const n = fs.constants ? 1 : 0;\n')); check('good ES-module .js without package.json: OK', /OK/.test(r), r);
r = await syntaxNote(w('c.json', '{"a":1,}')); check('broken JSON: FAILED', /FAILED/.test(r), r);
r = await syntaxNote(w('d.py', 'def f(:\n  pass\n')); check('broken Python: FAILED (or skipped without Python)', /FAILED/.test(r) || r === '', r);
r = await syntaxNote(w('e.md', '# hi')); check('other files: nothing added', r === '', r);
const broken = await verifyEditedFiles([path.join(d, 'a.js'), path.join(d, 'b.js'), path.join(d, 'missing.js')]);
check('verifyEditedFiles flags only existing files that fail syntax', broken.length === 1 && broken[0].file.endsWith('b.js'), JSON.stringify(broken));
check('coderVerifyGate catches syntax errors after editing',
  /Syntax check FAILED/.test(await coderVerifyGate([{ role: 'assistant', tool_calls: [{ function: { name: 'edit_file', arguments: { path: path.join(d, 'b.js') } } }] }], d)));
check('coderVerifyGate catches edited code with no test run afterwards',
  /without running any test or verification command/.test(await coderVerifyGate([{ role: 'assistant', tool_calls: [{ function: { name: 'edit_file', arguments: { path: path.join(d, 'a.js') } } }] }], d)));
check('coderVerifyGate passes when run_command executes after the last code edit',
  (await coderVerifyGate([
    { role: 'assistant', tool_calls: [{ function: { name: 'edit_file', arguments: { path: path.join(d, 'a.js') } } }] },
    { role: 'assistant', tool_calls: [{ function: { name: 'run_command', arguments: { command: 'node a.js' } } }] },
  ], d)) === '');
check('coderVerifyGate passes when no code files were edited',
  (await coderVerifyGate([{ role: 'assistant', tool_calls: [{ function: { name: 'edit_file', arguments: { path: path.join(d, 'e.md') } } }] }], d)) === '');
console.log(failed ? `${failed} failed` : 'all checks passed'); process.exitCode = failed ? 1 : 0;
