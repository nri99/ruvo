// Unit tests for model-agnostic Coder intelligence upgrades: failure digest + source snippet,
// relative import checks, export-change impact warnings, multi-line fuzzyReplace recovery,
// verify gate pass/fail & non-verify command filtering, loop guard, command hints, and repo key symbols.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  checkLocalImports,
  coderLoopHint,
  commandOutputFailed,
  exportChangeImpact,
  extractExportedSymbols,
  isNonVerifyCommand,
  postEditQualityWarnings,
  repoKeySymbols,
  suggestRelatedTests,
  triageCommandFailure,
} from '../server/coderintel.js';
import { Agent, coderVerifyGate } from '../server/agent.js';
import { repoMap } from '../server/projectnotes.js';
import { syntaxNote } from '../server/syntaxcheck.js';
import { commandHint, createTools, fuzzyReplace } from '../server/tools.js';

let failed = 0;
const check = (name, ok, info = '') => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : ` (${info})`}`);
  if (!ok) failed++;
};

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'coder-intel-'));
try {
  // 1. triageCommandFailure: JS AssertionError + workspace snippet, ignoring node_modules
  const ws = path.join(tmp, 'ws');
  fs.mkdirSync(path.join(ws, 'src'), { recursive: true });
  fs.mkdirSync(path.join(ws, 'node_modules', 'pkg'), { recursive: true });
  const pricingFile = path.join(ws, 'src', 'pricing.js');
  fs.writeFileSync(pricingFile, [
    'export function applyDiscount(price, pct) {',
    '  if (price < 0) throw new RangeError("negative price");',
    '  return price - (price * pct); // bug: pct already decimal or percent?',
    '}',
  ].join('\n'));
  const nmFile = path.join(ws, 'node_modules', 'pkg', 'index.js');
  fs.writeFileSync(nmFile, 'export const noop = () => {};\n');

  const nodeErr = [
    'Running tests...',
    'AssertionError [ERR_ASSERTION]: Expected values to be strictly equal:',
    'Expected: 90',
    'Actual: -900',
    `    at file:///${nmFile.replace(/\\/g, '/')}:1:5`,
    `    at applyDiscount (${pricingFile}:3:10)`,
  ].join('\n');
  const digest = triageCommandFailure(nodeErr, ws, 'node --test');
  check('triageCommandFailure extracts AssertionError + workspace location + inline > line',
    digest.includes('[Failure digest]')
    && digest.includes('AssertionError')
    && digest.includes('src/pricing.js:3')
    && digest.includes('>    3|   return price - (price * pct);')
    && !digest.includes('node_modules'), digest);

  // Python traceback triage
  const pyFile = path.join(ws, 'src', 'calc.py');
  fs.writeFileSync(pyFile, 'def div(a, b):\n    return a / b\n');
  const pyErr = `Traceback (most recent call last):\n  File "${pyFile}", line 2, in div\n    return a / b\nZeroDivisionError: division by zero`;
  const pyDigest = triageCommandFailure(pyErr, ws, 'python test.py');
  check('triageCommandFailure extracts Python traceback frame and inline source',
    pyDigest.includes('src/calc.py:2') && pyDigest.includes('>    2|     return a / b'), pyDigest);

  // Error on very first line (errIdx === 0)
  const line0Digest = triageCommandFailure('TypeError: boom on line zero', ws, 'node app.js');
  check('triageCommandFailure handles error on line 0',
    line0Digest.includes('[Failure digest]') && line0Digest.includes('TypeError: boom on line zero'), line0Digest);

  // 2. checkLocalImports & syntaxNote
  const badImportFile = path.join(ws, 'src', 'caller.js');
  fs.writeFileSync(badImportFile, `import { missing } from './does-not-exist.js';\nimport { applyDiscount } from './pricing.js';\nexport const x = applyDiscount(100, 0.1) + missing();\n`);
  const missing = checkLocalImports(badImportFile);
  check('checkLocalImports catches missing relative import only',
    missing.length === 1 && missing[0] === './does-not-exist.js', JSON.stringify(missing));
  const sxJs = await syntaxNote(badImportFile);
  check('syntaxNote appends Import warning for broken relative JS import',
    sxJs.includes('Import warning:') && sxJs.includes('./does-not-exist.js'), sxJs);

  const tsFile = path.join(ws, 'src', 'mod.ts');
  fs.writeFileSync(tsFile, `import { gone } from './missing-ts';\nexport const n: number = gone;\n`);
  const sxTs = await syntaxNote(tsFile);
  check('syntaxNote flags missing relative import on .ts file',
    sxTs.includes('Import warning:') && sxTs.includes('./missing-ts'), sxTs);

  // 3. exportChangeImpact & coderTools.edit_file warning
  const callerFile = path.join(ws, 'src', 'checkout.js');
  fs.writeFileSync(callerFile, `import { applyDiscount } from './pricing.js';\nexport function bill() {\n  return applyDiscount(100, 10);\n}\n`);
  const beforePricing = fs.readFileSync(pricingFile, 'utf8');
  const renamedPricing = beforePricing.replace('applyDiscount', 'calcDiscount');
  const renameImpact = exportChangeImpact(pricingFile, beforePricing, renamedPricing, ws);
  check('exportChangeImpact warns when an export is renamed/removed with callers',
    renameImpact.includes("removed/renamed export 'applyDiscount'") && renameImpact.includes('src/checkout.js:1'), renameImpact);

  const coderTools = createTools({ workspace: ws, role: 'coder', messages: [], browser: { page: null }, currentRequest: () => '', recordFileChange: () => {} });
  const editArityRes = await coderTools.edit_file.run({
    path: 'src/pricing.js',
    old_text: 'export function applyDiscount(price, pct) {',
    new_text: 'export function applyDiscount(price, pct, coupon) {',
  });
  check('coder edit_file emits Impact warning when required parameter arity changes',
    editArityRes.includes("export 'applyDiscount' changed required params (2 -> 3)") && editArityRes.includes('src/checkout.js:1'), editArityRes);

  const unchangedImpact = exportChangeImpact(pricingFile, beforePricing, beforePricing.replace('negative price', 'neg price'), ws);
  check('exportChangeImpact stays silent when exported signatures do not change', unchangedImpact === '', unchangedImpact);

  // Check TypeScript/Python symbol extraction helper
  const tsSyms = extractExportedSymbols('export const fn = (a: number, b?: string): number => a;\nexport class Service {}', '.ts');
  check('extractExportedSymbols parses TS arrow arity ignoring optional/types', tsSyms.get('fn')?.arity === 1 && tsSyms.has('Service'), JSON.stringify([...tsSyms.entries()]));

  // 4. fuzzyReplace multi-line window recovery
  const haystack = [
    '// header comment',
    'function other() {',
    '  return 1;',
    '}',
    '// unrelated line one',
    'function computeInvoiceTotal(items, taxRate) {',
    '  const sub = items.reduce((a, b) => a + b, 0);',
    '  return sub * (1 + taxRate);',
    '}',
  ].join('\n');
  const badNeedle = [
    '// completely different first line xyzzy',
    'function computeInvoiceTotal(items, rate) {',
    '  const sub = items.reduce((a, b) => a + b, 0);',
  ].join('\n');
  const fuzzy = fuzzyReplace(haystack, badNeedle, 'x');
  check('fuzzyReplace multi-line window locates true function when line 1 has no match',
    !fuzzy.after && /closest lines are/.test(fuzzy.hint) && /6: function computeInvoiceTotal/.test(fuzzy.hint), fuzzy.hint);

  // 5. commandHint new patterns
  check('commandHint explains Node ESM missing extension',
    /exact file extension/i.test(commandHint("Error [ERR_MODULE_NOT_FOUND]: Cannot find module './foo' imported from ...", 'node index.js')));
  check('commandHint explains import outside module',
    /type.*module/i.test(commandHint('SyntaxError: Cannot use import statement outside a module', 'node app.js')));
  check('commandHint explains Python ModuleNotFoundError',
    /PYTHONPATH/i.test(commandHint("ModuleNotFoundError: No module named 'my_pkg'", 'python app.py')));

  // 6. coderVerifyGate: non-verify commands & failed test results
  check('isNonVerifyCommand classifies git status/diff as non-verify and npm test as verify',
    isNonVerifyCommand('git status') && isNonVerifyCommand('git diff --stat') && !isNonVerifyCommand('npm test') && !isNonVerifyCommand('node --test'));
  check('commandOutputFailed distinguishes exit 0 vs exit 1 and TAP fail',
    !commandOutputFailed('[exit code 0]\nall 4 checks passed').failed
    && commandOutputFailed('[exit code 1]\nAssertionError: boom').failed);

  const editOnlyGit = [
    { role: 'assistant', tool_calls: [{ id: '1', function: { name: 'edit_file', arguments: { path: callerFile } } }] },
    { role: 'assistant', tool_calls: [{ id: '2', function: { name: 'run_command', arguments: { command: 'git status' } } }] },
    { role: 'tool', tool_call_id: '2', tool_name: 'run_command', content: '[exit code 0]\n M src/checkout.js' },
  ];
  check('coderVerifyGate rejects edit followed only by git status',
    /without running any test or verification command/.test(await coderVerifyGate(editOnlyGit, ws)));

  const editFailRun = [
    { role: 'assistant', tool_calls: [{ id: '1', function: { name: 'edit_file', arguments: { path: callerFile } } }] },
    { role: 'assistant', tool_calls: [{ id: '2', function: { name: 'run_command', arguments: { command: 'node --test' } } }] },
    { role: 'tool', tool_call_id: '2', tool_name: 'run_command', content: '[exit code 1]\nAssertionError: expected 90 got 100' },
  ];
  check('coderVerifyGate rejects edit when last verification command exited non-zero',
    /last verification command FAILED/.test(await coderVerifyGate(editFailRun, ws)));

  const editPassAfterFail = [
    ...editFailRun,
    { role: 'assistant', tool_calls: [{ id: '3', function: { name: 'run_command', arguments: { command: 'node --test' } } }] },
    { role: 'tool', tool_call_id: '3', tool_name: 'run_command', content: '[exit code 0]\npass 3\nfail 0' },
  ];
  check('coderVerifyGate passes after a later verification command exits 0',
    (await coderVerifyGate(editPassAfterFail, ws)) === '');

  // 7. coderLoopHint loop breaker
  const h1 = [{ name: 'edit_file', target: 'src/a.js', failed: true, sig: 'not found' }];
  check('coderLoopHint warns on 2 consecutive failed edit_file calls on same file',
    /Loop guard: edit_file failed multiple times on a\.js/.test(coderLoopHint(h1, { name: 'edit_file', target: 'src/a.js', failed: true, sig: 'not found' })));
  const hNonConsec = [
    { name: 'edit_file', target: 'src/a.js', failed: true, sig: 'not found' },
    { name: 'read_file', target: 'src/a.js', failed: false },
    { name: 'edit_file', target: 'src/a.js', failed: true, sig: 'not found' },
  ];
  check('coderLoopHint warns on 2 non-consecutive failed edit_file calls in recent history',
    /Loop guard: edit_file failed multiple times on a\.js/.test(coderLoopHint(hNonConsec, { name: 'edit_file', target: 'src/a.js', failed: true, sig: 'not found' })));
  const h2 = [{ name: 'run_command', target: 'npm test', failed: true, sig: 'exit code 1: TypeError' }];
  check('coderLoopHint warns on repeated identical failing run_command',
    /Loop guard: this exact command failed twice/.test(coderLoopHint(h2, { name: 'run_command', target: 'npm test', failed: true, sig: 'exit code 1: TypeError' })));
  check('coderLoopHint stays quiet on first failure',
    coderLoopHint([], { name: 'edit_file', target: 'src/a.js', failed: true, sig: 'not found' }) === '');

  // 8. repoMap + repoKeySymbols + tsconfig/Makefile detection
  fs.writeFileSync(path.join(ws, 'tsconfig.json'), '{"compilerOptions":{"strict":true}}\n');
  fs.writeFileSync(path.join(ws, 'Makefile'), 'test:\n\tnode --test\n');
  const syms = repoKeySymbols(ws);
  check('repoKeySymbols lists exported functions across src files',
    syms.includes('Key symbols:') && syms.includes('src/checkout.js: bill') && syms.includes('src/pricing.js: applyDiscount'), syms);
  const rm = await repoMap(ws);
  check('repoMap includes npx tsc --noEmit, make test, and Key symbols',
    rm.includes('npx tsc --noEmit') && rm.includes('make test') && rm.includes('Key symbols:'), rm);

  // 9. Coder shrink() preserves recent read_file results & symbol signatures on forced compaction
  const makeFakeCoder = (messages) => ({
    role: 'coder',
    charsPerToken: 3,
    messages,
    msgChars: Agent.prototype.msgChars,
    historyChars: Agent.prototype.historyChars,
  });
  const longRead = `${' 1| // intro\n'.repeat(35)}40| export function preservedSignature(a, b) {\n41|   return a + b;\n42| }\n${'43| const filler = 1;\n'.repeat(25)}`;
  const longCmd = `[exit code 0]\n${'log line\n'.repeat(400)}`;
  const msgsKeepRecent = [
    { role: 'user', content: 'Fix pricing bug' },
    { role: 'assistant', tool_calls: [{ function: { name: 'run_command', arguments: { command: 'npm test' } } }] },
    { role: 'tool', tool_name: 'run_command', content: longCmd },
    { role: 'assistant', tool_calls: [{ function: { name: 'read_file', arguments: { path: 'a.js' } } }] },
    { role: 'tool', tool_name: 'read_file', content: longRead },
    { role: 'assistant', tool_calls: [{ function: { name: 'edit_file', arguments: { path: 'a.js' } } }] },
  ];
  const shrunk = Agent.prototype.shrink.call(makeFakeCoder(msgsKeepRecent), 5500, 0, 0.55);
  check('coder shrink() preserves recent read_file when older command trimming reaches target',
    shrunk !== null && msgsKeepRecent[2].compacted === true && !msgsKeepRecent[4].compacted && msgsKeepRecent[4].content === longRead);

  const msgsForceCompactRead = [
    { role: 'user', content: 'Fix pricing bug' },
    { role: 'assistant', tool_calls: [{ function: { name: 'read_file', arguments: { path: 'a.js' } } }] },
    { role: 'tool', tool_name: 'read_file', content: longRead },
    { role: 'assistant', tool_calls: [{ function: { name: 'edit_file', arguments: { path: 'a.js' } } }] },
  ];
  Agent.prototype.shrink.call(makeFakeCoder(msgsForceCompactRead), 3100, 3200);
  check('coder shrink() preserves symbol signatures when read_file must be compacted',
    msgsForceCompactRead[2].compacted === true && msgsForceCompactRead[2].content.includes('preservedSignature'), msgsForceCompactRead[2].content);

  // 10. postEditQualityWarnings
  const qws = path.join(tmp, 'qw');
  fs.mkdirSync(qws, { recursive: true });
  const qsrc = path.join(qws, 'calc.js');
  const qtest = path.join(qws, 'calc.test.js');

  // (a) Merge conflict markers
  fs.writeFileSync(qsrc, 'export function add(a, b) { return a + b; }\n');
  check('postEditQualityWarnings flags merge conflict markers',
    postEditQualityWarnings(qsrc, 'export function add(a, b) { return a + b; }\n', '<<<<<<< HEAD\n').includes('Merge conflict'));

  // (b) New TODO/FIXME stubs
  fs.writeFileSync(qsrc, 'export function add(a, b) { return a + b; }\n');
  check('postEditQualityWarnings flags newly added // TODO: fix',
    postEditQualityWarnings(qsrc, 'export function add(a, b) { return a + b; }\n', 'export function add(a, b) {\n  // TODO: fix\n}\n').includes('Placeholder'));

  // (c) New unimplemented throw
  fs.writeFileSync(qsrc, 'export function add(a, b) { return a + b; }\n');
  check('postEditQualityWarnings flags newly added throw new Error("not implemented")',
    postEditQualityWarnings(qsrc, 'export function add(a, b) { return a + b; }\n', 'export function add(a, b) { throw new Error("not implemented"); }\n').includes('Placeholder'));

  // (d) Pre-existing TODO is ignored
  fs.writeFileSync(qsrc, 'export function add(a, b) {\n  // TODO: fix later\n  return a + b; }\n');
  check('postEditQualityWarnings ignores pre-existing // TODO:',
    postEditQualityWarnings(qsrc, 'export function add(a, b) {\n  // TODO: fix later\n  return a + b; }\n', 'export function add(a, b) {\n  // TODO: fix later\n  return a + b; }\n') === '');

  // (e) TODO in test file is skipped
  fs.writeFileSync(qtest, 'export function add(a, b) {\n  // TODO: fix later\n  return a + b;\n}\n');
  check('postEditQualityWarnings skips TODO in .test.js files',
    postEditQualityWarnings(qtest, '', 'export function add(a, b) {\n  // TODO: fix later\n  return a + b;\n}\n') === '');

  // (f) Large truncation
  const bigBefore = Array.from({ length: 50 }, (_, i) => `line ${i}\n`).join('');
  fs.writeFileSync(qsrc, bigBefore);
  check('postEditQualityWarnings flags large truncation (45 -> 10 lines)',
    postEditQualityWarnings(qsrc, bigBefore, Array.from({ length: 10 }, (_, i) => `line ${i}\n`).join('')).includes('Truncation'));

  // 11. suggestRelatedTests
  const rws = path.join(tmp, 'rst');
  fs.mkdirSync(path.join(rws, 'src'), { recursive: true });
  fs.mkdirSync(path.join(rws, 'tests'), { recursive: true });
  fs.mkdirSync(path.join(rws, '.hidden'), { recursive: true });
  fs.writeFileSync(path.join(rws, '.hidden', 'mymod.test.js'), 'export const hidden = 1;\n');
  const rmod = path.join(rws, 'src', 'mymod.js');
  fs.writeFileSync(rmod, 'export function doThing(x) { return x; }\n');
  const rtestStem = path.join(rws, 'tests', 'mymod.test.js');
  fs.writeFileSync(rtestStem, 'export const a = 1;\n');
  const rtestImport = path.join(rws, 'tests', 'suite.test.js');
  fs.writeFileSync(rtestImport, 'import { doThing } from "../src/mymod.js";\n');

  check('suggestRelatedTests finds stem-matching test file and skips dot-directories',
    suggestRelatedTests(rmod, rws).includes('mymod.test.js') && !suggestRelatedTests(rmod, rws).includes('.hidden'));
  check('suggestRelatedTests finds importing test file even without matching filename stem',
    suggestRelatedTests(rmod, rws).includes('suite.test.js'));
  check('suggestRelatedTests returns empty for test file input',
    suggestRelatedTests(rtestStem, rws) === '');
  fs.writeFileSync(path.join(rws, 'tests', 'mymod_a.test.js'), 'export const b = 1;\n');
  fs.writeFileSync(path.join(rws, 'tests', 'mymod_b.test.js'), 'export const c = 1;\n');
  const capped = suggestRelatedTests(rmod, rws);
  const cappedList = (capped.match(/Related test\(s\):\s*(.+)/)?.[1] || '').split(',').map((x) => x.trim()).filter(Boolean);
  check('suggestRelatedTests caps results at 3 tests', cappedList.length === 3, capped);

  // 12. coderTools.edit_file appends Quality warning and Related test(s)
  const etws = path.join(tmp, 'etws');
  fs.mkdirSync(path.join(etws, 'src'), { recursive: true });
  fs.mkdirSync(path.join(etws, 'tests'), { recursive: true });
  const etSrc = path.join(etws, 'src', 'app.js');
  const etTest = path.join(etws, 'tests', 'app.test.js');
  fs.writeFileSync(etSrc, 'export function greet(name) { return "hi"; }\n');
  fs.writeFileSync(etTest, 'import { greet } from "../src/app.js";\n');
  const etTools = createTools({ workspace: etws, role: 'coder', messages: [], browser: { page: null }, currentRequest: () => '', recordFileChange: () => {} });
  const editResult = await etTools.edit_file.run({
    path: 'src/app.js',
    old_text: 'export function greet(name) { return "hi"; }',
    new_text: 'export function greet(name) {\n  // TODO: fix\n  return "hello";\n}',
  });
  check('coderTools.edit_file appends Quality warning and Related test(s)',
    editResult.includes('Quality warning:') && editResult.includes('Related test(s):') && editResult.includes('tests/app.test.js'), editResult);
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}

console.log(failed ? `\n${failed} check(s) failed` : '\nall checks passed');
process.exitCode = failed ? 1 : 0;
