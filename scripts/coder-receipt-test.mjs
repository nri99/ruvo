// "Checked by Ruvo" at the end of a coder turn (server/coderintel.js coderTurnReceipt): built from the tool
// results and a fresh syntax check of the edited files, never from the model's own summary.
// Run: node scripts/coder-receipt-test.mjs
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { coderTurnReceipt } from '../server/coderintel.js';
import { syntaxNote } from '../server/syntaxcheck.js';

let failures = 0;
const check = (label, ok, detail = '') => { if (!ok) { failures++; console.log(`FAIL ${label}${detail ? `: ${detail}` : ''}`); } else console.log(`ok   ${label}`); };

const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'ruvo-receipt-'));
fs.writeFileSync(path.join(ws, 'good.js'), 'export const add = (a, b) => a + b;\n');
fs.writeFileSync(path.join(ws, 'broken.js'), 'export const add = (a, b => a + b;\n');
fs.writeFileSync(path.join(ws, 'README.md'), '# notes\n');

// A turn as the agent loop stores it: each assistant message's tool calls, then their results in order.
let n = 0;
const call = (name, args) => ({ id: `c${++n}`, function: { name, arguments: JSON.stringify(args) } });
const turn = (...steps) => {
  const out = [{ role: 'user', content: 'fix it' }];
  for (const [name, args, result] of steps) {
    out.push({ role: 'assistant', content: '', tool_calls: [call(name, args)] });
    out.push({ role: 'tool', tool_name: name, content: result });
  }
  out.push({ role: 'assistant', content: 'Done. All tests pass.' });
  return out;
};
const edit = (file) => ['edit_file', { path: file, old_string: 'a', new_string: 'b' }, `Edited ${file}.`];
const run = (command, code, text = '') => ['run_command', { command }, `[exit code ${code}]\n${text}`];
const receipt = (msgs) => coderTurnReceipt(msgs, ws, { syntaxFn: syntaxNote });

let r = await receipt(turn(edit('good.js'), run('npm test', 0, 'all 12 tests passed')));
check('edit, then a passing test: all good', r?.ok === true && /1 file changed, parse OK, last check passed/.test(r.content), JSON.stringify(r));
check('names the file and the command with its exit code', /Changed: good\.js/.test(r?.details) && /Parses now: good\.js/.test(r?.details) && /`npm test` passed \(exit 0\)/.test(r?.details), r?.details);

r = await receipt(turn(edit('good.js')));
check('edit with nothing run afterwards: untested, whatever the model says', r?.ok === false && /untested/.test(r.content) && /Nothing was run after the last change/.test(r.details), JSON.stringify(r));

r = await receipt(turn(run('npm test', 0), edit('good.js')));
check('a test that ran before the last edit does not count for it', r?.ok === false && /untested/.test(r.content), JSON.stringify(r));

r = await receipt(turn(edit('broken.js'), run('npm test', 0)));
check('a file that no longer parses is reported even when a test passed', r?.ok === false && /Does NOT parse now: broken\.js/.test(r.details) && /don't parse/.test(r.content), JSON.stringify(r));

r = await receipt(turn(edit('good.js'), run('npm test', 1, 'FAIL test/add.test.js')));
check('the last run failing is reported', r?.ok === false && /the last run failed/.test(r.content) && /failed \(exit 1\)/.test(r.details), JSON.stringify(r));

r = await receipt(turn(edit('good.js'), run('npm test', 1), run('npm test', 0)));
check('a failure fixed by a later passing run ends good', r?.ok === true, JSON.stringify(r));

r = await receipt(turn(edit('good.js'), ['run_command', { command: 'npm test' }, 'The user denied this action.']));
check('a denied run is "not run", not a pass', r?.ok === false && /was not run \(denied\)/.test(r.details) && /denied/.test(r.content), JSON.stringify(r));

r = await receipt(turn(run('git status', 0), run('ls', 0)));
check('a turn that only looked around gets no receipt', r === null, JSON.stringify(r));

r = await receipt(turn(edit('README.md'), run('npm test', 0)));
check('a docs-only change says there is no syntax checker for it', r?.ok === true && /No syntax checker for 1 changed file/.test(r.details), JSON.stringify(r));

r = await receipt(turn(['edit_file', { path: 'good.js' }, 'Error: old_string not found'], run('npm test', 0)));
check('a failed edit changed nothing', r && !/Changed:/.test(r.details) && /1 command run/.test(r.content), JSON.stringify(r));

r = await receipt(turn(edit('good.js'), run('git diff', 0)));
check('read-only commands after an edit do not count as checking it', r?.ok === false && /untested/.test(r.content), JSON.stringify(r));

fs.rmSync(ws, { recursive: true, force: true });
if (failures) { console.log(`${failures} check(s) failed`); process.exit(1); }
console.log('all checks passed');
