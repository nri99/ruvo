// Unit & integration tests for Upgrades #1-#6:
// #1 staticBugCheck (ESLint no-undef, TDZ, no-dupe-keys) integrated into syntaxNote
// #2 specTestCoverageGaps + coderVerifyGate request clause verification
// #3 read_file symbol jump + sliver-read coderLoopHint + git ls-files CLI completion
// #4 Best-of-N parallel worktree solver (runBestOfAttempts, scoreWorktreeAttempt, --best-of)
// #5 Per-repo learned invariants (extractRepoLessonsFromTurn, recordRepoMemory, readRepoMemory, prefix stability)
// #6 Pre-finish whole-diff audit (preFinishDiffAudit: debug statements, static bugs, untested exports)
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { coderVerifyGate } from '../server/agent.js';
import { systemPromptParts } from '../server/agentprompt.js';
import { runBestOfAttempts, scoreWorktreeAttempt } from '../server/bestof.js';
import { coderLoopHint, preFinishDiffAudit, specTestCoverageGaps } from '../server/coderintel.js';
import { extractRepoLessonsFromTurn, readRepoMemory, recordRepoMemory, REPO_MEMORY_REL } from '../server/projectnotes.js';
import { staticBugCheck, syntaxNote } from '../server/syntaxcheck.js';
import { createTools } from '../server/tools.js';
import { completeCliInput, parseCliArgs } from './coder-cli.mjs';

let failed = 0;
const check = (name, ok, info = '') => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : ` (${info})`}`);
  if (!ok) failed++;
};

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'coder-up-'));
try {
  const ws = path.join(tmp, 'ws');
  fs.mkdirSync(path.join(ws, 'src'), { recursive: true });
  fs.mkdirSync(path.join(ws, 'tests'), { recursive: true });

  // === #1: Instant staticBugCheck + syntaxNote ===
  const undefFile = path.join(ws, 'src', 'undef.js');
  fs.writeFileSync(undefFile, 'export function run(x) { return x + missingVar; }\n');
  const undefBugs = await staticBugCheck(undefFile);
  check('#1 staticBugCheck catches no-undef on JS file',
    undefBugs.some((b) => b.ruleId === 'no-undef' && b.line === 1), JSON.stringify(undefBugs));
  const undefNote = await syntaxNote(undefFile);
  check('#1 syntaxNote keeps OK and appends Static check WARNING for undefined variable',
    undefNote.includes('OK') && undefNote.includes('Static check WARNING') && undefNote.includes('no-undef'), undefNote);

  const tdzFile = path.join(ws, 'src', 'tdz.mjs');
  fs.writeFileSync(tdzFile, 'export function bad() {\n  const x = y + 1;\n  const y = 2;\n  return x;\n}\n');
  const tdzNote = await syntaxNote(tdzFile);
  check('#1 syntaxNote catches TDZ (no-use-before-define) immediately',
    tdzNote.includes('Static check WARNING') && tdzNote.includes('no-use-before-define'), tdzNote);

  const cleanFile = path.join(ws, 'src', 'clean.js');
  fs.writeFileSync(cleanFile, 'export function okFn(a, b) { return a + b; }\n');
  const cleanNote = await syntaxNote(cleanFile);
  check('#1 syntaxNote emits no static warning on clean JS',
    cleanNote.includes('OK') && !cleanNote.includes('Static check WARNING'), cleanNote);

  // === #2: specTestCoverageGaps + coderVerifyGate ===
  const srcMod = path.join(ws, 'src', 'client.js');
  const testMod = path.join(ws, 'tests', 'client.test.js');
  fs.writeFileSync(srcMod, 'export async function fetchAll(urls) { return urls; }\n');
  fs.writeFileSync(testMod, 'import assert from "node:assert";\nimport { fetchAll } from "../src/client.js";\nassert.ok(fetchAll);\n');
  const hardReq = 'Implement fetchAll(urls) to preserve input URL order, throw RangeError on invalid limit, and retry status === 429 responses. Add tests to client.test.js.';
  const gaps = specTestCoverageGaps(hardReq, [srcMod, testMod], ws);
  check('#2 specTestCoverageGaps catches missing order, throw, and 429 retry coverage',
    gaps.length === 3 && gaps.some((g) => /order/i.test(g)) && gaps.some((g) => /throw/i.test(g)) && gaps.some((g) => /429/.test(g)),
    JSON.stringify(gaps));

  const gateFailMsg = [
    { role: 'assistant', tool_calls: [{ id: 'e1', function: { name: 'edit_file', arguments: { path: testMod } } }] },
    { role: 'assistant', tool_calls: [{ id: 'r1', function: { name: 'run_command', arguments: { command: 'node tests/client.test.js' } } }] },
    { role: 'tool', tool_call_id: 'r1', tool_name: 'run_command', content: '[exit code 0]\nok' },
  ];
  const gateRes = await coderVerifyGate(gateFailMsg, ws, async () => [], hardReq);
  check('#2 coderVerifyGate nudges when request clauses are missing from passing tests',
    /miss coverage for explicit requirement/i.test(gateRes) && /429/.test(gateRes), gateRes);

  fs.writeFileSync(testMod, [
    'import assert from "node:assert";',
    'import { fetchAll } from "../src/client.js";',
    'assert.throws(() => fetchAll(null), RangeError);',
    'assert.deepStrictEqual(["a", "b"], ["a", "b"]);',
    '// test status 429 retry handling',
  ].join('\n'));
  check('#2 specTestCoverageGaps clears once tests cover order, throws, and 429',
    specTestCoverageGaps(hardReq, [srcMod, testMod], ws).length === 0);

  // === #3: read_file symbol target, sliver-read guard, git ls-files CLI completion ===
  const longMod = path.join(ws, 'src', 'long.js');
  const bodyLines = Array.from({ length: 120 }, (_, i) => `const c${i} = ${i};`);
  bodyLines.push('export function targetJumpFn(val) {', '  return val * 2;', '}');
  bodyLines.push(...Array.from({ length: 40 }, (_, i) => `const d${i} = ${i};`));
  fs.writeFileSync(longMod, bodyLines.join('\n'));
  const coderTools = createTools({ workspace: ws, role: 'coder', model: 'Qwen3.5-9B-IQ4_XS', messages: [], browser: { page: null }, currentRequest: () => '', recordFileChange: () => {} });
  const symRead = await coderTools.read_file.run({ path: 'src/long.js', symbol: 'targetJumpFn', max_lines: 15 });
  check('#3 read_file symbol jumps straight to function definition without scanning from L1',
    symRead.includes('export function targetJumpFn') && /\(lines 1[12]\d-/.test(symRead), symRead.slice(0, 200));

  const sliverHist = [
    { name: 'read_file', target: 'src/long.js', failed: false, sliver: true },
    { name: 'read_file', target: 'src/long.js', failed: false, sliver: true },
  ];
  const sliverNudge = coderLoopHint(sliverHist, { name: 'read_file', target: 'src/long.js', failed: false, sliver: true });
  check('#3 coderLoopHint catches 3 consecutive sliver reads on same file',
    /small slivers of long\.js 3 times/.test(sliverNudge), sliverNudge);

  const [repoHits] = completeCliInput('fix @server/coder', process.cwd());
  check('#3 git ls-files completeCliInput finds @server/coderintel.js on full agent-studio repo',
    repoHits.includes('@server/coderintel.js'), JSON.stringify(repoHits));

  // === #4: Best-of-N parallel worktree solver ===
  const boRepo = path.join(tmp, 'bestof-repo');
  fs.mkdirSync(boRepo, { recursive: true });
  const g = (...a) => execFileSync('git', a, { cwd: boRepo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  g('init', '-q', '-b', 'main');
  g('config', 'user.email', 't@e.com');
  g('config', 'user.name', 'T');
  fs.writeFileSync(path.join(boRepo, 'calc.js'), 'export function mult(a, b) { return a + b; } // bug\n');
  fs.writeFileSync(path.join(boRepo, 'test.js'), 'import assert from "node:assert";\nimport { mult } from "./calc.js";\nassert.equal(mult(3, 4), 12);\nconsole.log("ok");\n');
  g('add', '.');
  g('commit', '-q', '-m', 'init buggy');

  const boRes = await runBestOfAttempts(boRepo, {
    attempts: [{ label: 'bad-try' }, { label: 'good-try' }],
    runAttempt: async (attempt, wt) => {
      if (attempt.label === 'bad-try') {
        fs.writeFileSync(path.join(wt.wtRoot, 'calc.js'), 'export function mult(a, b) { return a - b; }\n');
      } else {
        fs.writeFileSync(path.join(wt.wtRoot, 'calc.js'), 'export function mult(a, b) { return a * b; }\n');
      }
    },
  });
  check('#4 runBestOfAttempts picks passing candidate, merges winner, and cleans worktrees',
    boRes.winner?.label === 'good-try'
    && boRes.winner?.testsPassed === true
    && boRes.merged.includes('calc.js')
    && fs.readFileSync(path.join(boRepo, 'calc.js'), 'utf8').includes('a * b')
    && (await scoreWorktreeAttempt(boRepo)).testsPassed === true,
    JSON.stringify(boRes));

  const parsedBo = parseCliArgs(['--best-of', '2', '-p', 'Fix']);
  check('#4 parseCliArgs supports --best-of flag', parsedBo.bestOf === 2 && parsedBo.prompt === 'Fix');

  // === #5: Per-repo learned invariants ===
  const turnWithRecovery = [
    { role: 'tool', tool_name: 'run_command', content: '[exit code 1]\nFAIL scripts/silent-catch-test.mjs (missing reason comment)' },
    { role: 'tool', tool_name: 'run_command', content: '[exit code 0]\nall checks passed' },
  ];
  const distilled = extractRepoLessonsFromTurn(turnWithRecovery);
  check('#5 extractRepoLessonsFromTurn distills invariant after fail->pass recovery',
    distilled.length === 1 && /silent-catch-test/.test(distilled[0]), JSON.stringify(distilled));
  check('#5 extractRepoLessonsFromTurn stays silent when nothing failed',
    extractRepoLessonsFromTurn([{ role: 'tool', tool_name: 'run_command', content: '[exit code 0]\nok' }]).length === 0);

  await recordRepoMemory(boRepo, distilled[0]);
  await recordRepoMemory(boRepo, distilled[0]); // duplicate check
  const memText = await readRepoMemory(boRepo);
  check('#5 recordRepoMemory persists deduplicated rules and keeps git status clean',
    fs.existsSync(path.join(boRepo, REPO_MEMORY_REL))
    && memText.split('\n').filter(Boolean).length === 1
    && !g('status', '--short').includes('.agent'),
    memText);

  const pNoMem = systemPromptParts({ name: 'c', role: 'coder', workspace: boRepo }, ['read_file', 'edit_file'], {});
  const pWithMem = systemPromptParts({ name: 'c', role: 'coder', workspace: boRepo }, ['read_file', 'edit_file'], { repoMemory: memText });
  check('#5 systemPromptParts injects repoMemory into context while keeping prefix byte-identical',
    pNoMem.prefix === pWithMem.prefix && !pNoMem.context.includes('.agent/repo-memory.md') && pWithMem.context.includes(distilled[0]));

  // === #6: Pre-finish whole-diff audit ===
  fs.mkdirSync(path.join(boRepo, 'src'), { recursive: true });
  fs.writeFileSync(path.join(boRepo, 'src', 'mod.js'), 'export const v = 1;\n');
  g('add', 'src/mod.js');
  g('commit', '-q', '-m', 'add src/mod.js');
  fs.writeFileSync(path.join(boRepo, 'src', 'mod.js'), 'export function brandNewUntested() {\n  debugger;\n  return ghostVar;\n}\n');
  const auditOut = await preFinishDiffAudit(boRepo, [path.join(boRepo, 'src', 'mod.js')]);
  check('#6 preFinishDiffAudit flags static bugs, debug statements, and untested new exports',
    auditOut.includes('no-undef') && auditOut.includes('Debug statement') && auditOut.includes('brandNewUntested'), auditOut);
  fs.mkdirSync(path.join(boRepo, 'tests'), { recursive: true });
  const testWithDbg = path.join(boRepo, 'tests', 'mod.test.js');
  fs.writeFileSync(testWithDbg, 'export const t = 1;\n');
  g('add', 'tests/mod.test.js');
  g('commit', '-q', '-m', 'add test file');
  fs.writeFileSync(path.join(boRepo, 'src', 'mod.js'), 'export const v = 1;\n');
  fs.writeFileSync(testWithDbg, 'debugger;\nexport const t = 2;\n');
  const testAuditOut = await preFinishDiffAudit(boRepo, [testWithDbg]);
  check('#6 preFinishDiffAudit skips debug statement warnings in test files',
    !testAuditOut.includes('Debug statement'), testAuditOut);
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}

console.log(failed ? `\n${failed} check(s) failed` : '\nall checks passed');
process.exitCode = failed ? 1 : 0;
