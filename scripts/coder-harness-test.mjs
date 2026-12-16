// Unit & integration tests for Step 4 Coder harness features ("better than Claude Code"):
// (a) plan-before-edit nudge + update_plan progress summary
// (b) read-before-edit enforcement + stale-file rejection + hash tracking
// (c) buildSelfReviewDiff non-git fallback for self-review
// (d) search_files content mode path-glob + context lines
// (f) coderStopRuleViolation hard stop rule (auto-verify failure & failed test run)
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Agent } from '../server/agent.js';
import {
  buildSelfReviewDiff,
  checkEditPrecondition,
  coderStopRuleViolation,
  contentHash,
  recordFileRead,
  shouldNudgePlanBeforeEdit,
} from '../server/coderintel.js';
import { createTools } from '../server/tools.js';

let failed = 0;
const check = (name, ok, info = '') => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : ` (${info})`}`);
  if (!ok) failed++;
};

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'coder-harness-'));
try {
  // === (a) Visible plan-before-edit nudge & update_plan progress ===
  const longMultiReq = 'Fix the bug across src/a.js and src/b.js, update all callers, and add tests to test.js so everything passes.';
  const nudge = shouldNudgePlanBeforeEdit(longMultiReq, [], 0);
  check('(a) shouldNudgePlanBeforeEdit nudges on multi-step request without plan on first edit',
    nudge.includes('update_plan'), nudge);
  check('(a) shouldNudgePlanBeforeEdit stays quiet when plan exists, editCount > 0, or short single-step request',
    shouldNudgePlanBeforeEdit(longMultiReq, [{ step: 'x', status: 'in_progress' }], 0) === ''
    && shouldNudgePlanBeforeEdit(longMultiReq, [], 1) === ''
    && shouldNudgePlanBeforeEdit('Fix typo in a.js', [], 0) === ''
    && shouldNudgePlanBeforeEdit(`${'a'.repeat(73)} and b.`, [], 0).includes('update_plan')
    && shouldNudgePlanBeforeEdit(`${'a'.repeat(72)} and b.`, [], 0) === '');

  let savedPlan = [];
  const planTools = createTools({
    workspace: tmp, role: 'coder', messages: [], browser: { page: null },
    currentRequest: () => longMultiReq, recordFileChange: () => {},
    setPlan: (p) => { savedPlan = p; },
  });
  const planRes = await planTools.update_plan.run({
    steps: [
      { step: 'Read source files', status: 'done' },
      { step: 'Fix parsing bug', status: 'in_progress' },
      { step: 'Run tests', status: 'pending' },
    ],
  });
  check('(a) update_plan stores steps and reports progress count',
    savedPlan.length === 3 && planRes.includes('1/3 done') && planRes.includes('Fix parsing bug'), planRes);

  // === (b) Read-before-edit & stale-match enforcement ===
  const ws = path.join(tmp, 'ws');
  fs.mkdirSync(path.join(ws, 'src'), { recursive: true });
  const modPath = path.join(ws, 'src', 'mod.js');
  const orig = 'export function val() { return 1; }\n';
  fs.writeFileSync(modPath, orig);

  const tracker = new Map();
  const unread = checkEditPrecondition(tracker, modPath, 100, orig, { enforce: true });
  check('(b) checkEditPrecondition blocks unread file', !unread.ok && unread.reason === 'unread');
  check('(b) checkEditPrecondition allows new file when allowNew=true and currentText=null',
    checkEditPrecondition(tracker, path.join(ws, 'new.js'), 0, null, { enforce: true, allowNew: true }).ok);
  check('(b) checkEditPrecondition bypasses when enforce=false',
    checkEditPrecondition(tracker, modPath, 100, orig, { enforce: false }).ok);

  recordFileRead(tracker, modPath, 100, orig);
  check('(b) checkEditPrecondition passes after recordFileRead with matching content',
    checkEditPrecondition(tracker, modPath, 100, orig, { enforce: true }).ok);
  const stale = checkEditPrecondition(tracker, modPath, 200, 'export function val() { return 999; }\n', { enforce: true });
  check('(b) checkEditPrecondition rejects stale file modified externally', !stale.ok && stale.reason === 'stale');
  check('(b) contentHash differs on changed text', contentHash('a') !== contentHash('b'));

  // End-to-end through createTools with enforceReadBeforeEdit=true
  const fileReadState = new Map();
  const coderTools = createTools({
    workspace: ws, role: 'coder', enforceReadBeforeEdit: true, fileReadState,
    messages: [], browser: { page: null }, currentRequest: () => longMultiReq,
    recordFileChange: () => {}, plan: [],
  });
  let unreadErr = '';
  try {
    await coderTools.edit_file.run({ path: 'src/mod.js', old_text: 'return 1;', new_text: 'return 2;' });
  } catch (e) { unreadErr = e.message; }
  check('(b) edit_file rejects unread file when enforceReadBeforeEdit=true', /Read-before-edit/i.test(unreadErr), unreadErr);

  await coderTools.read_file.run({ path: 'src/mod.js' });
  const edit1 = await coderTools.edit_file.run({ path: 'src/mod.js', old_text: 'return 1;', new_text: 'return 2;' });
  check('(b) edit_file succeeds after read_file and appends Plan reminder once',
    edit1.includes('Edited') && edit1.includes('update_plan'), edit1);

  // Consecutive edit without re-reading works because edit_file updates hash, while external change triggers stale rejection
  const edit2 = await coderTools.edit_file.run({ path: 'src/mod.js', old_text: 'return 2;', new_text: 'return 3;' });
  check('(b) consecutive edit_file succeeds and does not repeat plan reminder',
    edit2.includes('Edited') && !edit2.includes('update_plan'), edit2);

  fs.writeFileSync(modPath, 'export function val() { return 42; }\n');
  let staleErr = '';
  try {
    await coderTools.edit_file.run({ path: 'src/mod.js', old_text: 'return 42;', new_text: 'return 43;' });
  } catch (e) { staleErr = e.message; }
  check('(b) edit_file rejects file modified externally since last read/edit', /Stale edit rejected/i.test(staleErr), staleErr);

  // Also write_file on existing file rejects unread/stale
  let writeUnreadErr = '';
  try {
    await coderTools.write_file.run({ path: 'src/mod.js', content: 'export const x = 1;\n' });
  } catch (e) { writeUnreadErr = e.message; }
  check('(b) write_file rejects overwriting stale existing file without re-reading', /Stale edit rejected/i.test(writeUnreadErr), writeUnreadErr);

  // Agent default enforceReadBeforeEdit
  const agCoder = new Agent({ save() {}, broadcast() {} }, { name: 'C', model: 'Qwen3.5-9B-IQ4_XS', role: 'coder', workspace: ws });
  const agGen = new Agent({ save() {}, broadcast() {} }, { name: 'G', model: 'Qwen3.5-9B-IQ4_XS', role: 'general', workspace: ws });
  check('(b) Agent defaults enforceReadBeforeEdit=true for coder and false for general',
    agCoder.enforceReadBeforeEdit === true && agCoder.fileReadState instanceof Map && agGen.enforceReadBeforeEdit === false);

  // === (c) buildSelfReviewDiff ===
  const diffTxt = buildSelfReviewDiff([
    { display: 'src/mod.js', diff: '--- src/mod.js\n+++ src/mod.js\n-return 1;\n+return 2;' },
    { path: 'sub/plain.js', diff: '+export const y = 2;\n' },
    { display: 'src/other.js', diff: '+export const z = 1;\n'.repeat(200) },
  ], 360);
  check('(c) buildSelfReviewDiff formats diffs (including path fallback) and respects maxChars cap',
    diffTxt.includes('src/mod.js') && diffTxt.includes('--- plain.js') && diffTxt.includes('+return 2;') && diffTxt.length <= 380, diffTxt);
  check('(c) buildSelfReviewDiff returns empty string for empty changes', buildSelfReviewDiff([]) === '');

  // === (d) search_files content mode path-glob + context lines ===
  fs.mkdirSync(path.join(ws, 'other'), { recursive: true });
  fs.writeFileSync(path.join(ws, 'src', 'a.ts'), 'const needle = 1;\nconst after = 2;\n');
  fs.writeFileSync(path.join(ws, 'other', 'b.js'), 'const needle = 99;\n');
  const pathGlobRes = await coderTools.search_files.run({ query: 'needle', path: ws, glob: 'src/*.js', context: 1 });
  check('(d) search_files content mode supports path globs like src/*.js',
    pathGlobRes.includes('src\\mod.js') || pathGlobRes.includes('src/mod.js') ? false : true);
  // Write a match inside src/hit.js to assert positive + negative match cleanly
  fs.writeFileSync(path.join(ws, 'src', 'hit.js'), 'const before = 0;\nconst needle = 7;\nconst after = 8;\n');
  const pathHit = await coderTools.search_files.run({ query: 'needle', path: ws, glob: 'src/*.js', context: 1 });
  check('(d) search_files content mode path glob includes src/*.js with context and excludes other/b.js and src/a.ts',
    pathHit.includes('hit.js:2:') && pathHit.includes('const before = 0;') && !pathHit.includes('b.js') && !pathHit.includes('a.ts'), pathHit);

  // (f) coderStopRuleViolation hard stop rule
  check('(f) coderStopRuleViolation allows turns with no code edits',
    !coderStopRuleViolation([{ role: 'assistant', tool_calls: [{ id: '1', function: { name: 'read_file', arguments: { path: 'src/mod.js' } } }] }]).blocked);

  const failedAutoVerify = [
    { role: 'assistant', tool_calls: [{ id: '1', function: { name: 'edit_file', arguments: { path: 'src/mod.js' } } }] },
    { role: 'tool', tool_call_id: '1', tool_name: 'edit_file', content: 'Edited mod.js\n[Auto-verify FAILED (node --check)]:\nSyntaxError' },
  ];
  check('(f) coderStopRuleViolation blocks when last edit failed auto-verify',
    coderStopRuleViolation(failedAutoVerify).blocked === true);

  const failedTestThenGitStatus = [
    { role: 'assistant', tool_calls: [{ id: '1', function: { name: 'edit_file', arguments: { path: 'src/mod.js' } } }] },
    { role: 'tool', tool_call_id: '1', tool_name: 'edit_file', content: 'Edited mod.js' },
    { role: 'assistant', tool_calls: [{ id: '2', function: { name: 'run_command', arguments: { command: 'node test.js' } } }] },
    { role: 'tool', tool_call_id: '2', tool_name: 'run_command', content: '[exit code 1]\nAssertionError: bad' },
    { role: 'assistant', tool_calls: [{ id: '3', function: { name: 'run_command', arguments: { command: 'git status' } } }] },
    { role: 'tool', tool_call_id: '3', tool_name: 'run_command', content: '[exit code 0]\n M src/mod.js' },
  ];
  check('(f) coderStopRuleViolation blocks after failed test even if git status ran afterwards',
    coderStopRuleViolation(failedTestThenGitStatus).blocked === true);

  const fixedAndPassed = [
    ...failedTestThenGitStatus,
    { role: 'assistant', tool_calls: [{ id: '4', function: { name: 'run_command', arguments: { command: 'node test.js' } } }] },
    { role: 'tool', tool_call_id: '4', tool_name: 'run_command', content: '[exit code 0]\nall tests passed' },
  ];
  check('(f) coderStopRuleViolation clears once verification command exits 0',
    coderStopRuleViolation(fixedAndPassed).blocked === false);

  const noIdFailedThenGitStatus = [
    { role: 'assistant', tool_calls: [{ function: { name: 'edit_file', arguments: { path: 'src/mod.js' } } }] },
    { role: 'tool', tool_name: 'edit_file', content: 'Edited mod.js' },
    { role: 'assistant', tool_calls: [{ function: { name: 'run_command', arguments: { command: 'node test.js' } } }] },
    { role: 'tool', tool_name: 'run_command', content: '[exit code 1]\nAssertionError: bad' },
    { role: 'assistant', tool_calls: [{ function: { name: 'run_command', arguments: { command: 'git status' } } }] },
    { role: 'tool', tool_name: 'run_command', content: '[exit code 0]\n M src/mod.js' },
  ];
  check('(f) coderStopRuleViolation still blocks without tool_call_id when git status runs after failing test',
    coderStopRuleViolation(noIdFailedThenGitStatus).blocked === true);
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}

console.log(failed ? `\n${failed} check(s) failed` : '\nall checks passed');
process.exitCode = failed ? 1 : 0;
