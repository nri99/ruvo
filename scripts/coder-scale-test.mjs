// Tests for the 4 scale/efficiency coder upgrades: scratchpad, parallel delegate, targeted tests, planModelFor.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Agent, isReadOnlyDelegate, isVerifiedCoderTurn } from '../server/agent.js';
import { systemPromptParts } from '../server/agentprompt.js';
import { planModelFor, reviewModelFor, settings } from '../server/llm.js';
import { SCRATCHPAD_REL, readScratchpad, repoMap, writeScratchpad } from '../server/projectnotes.js';
import { ROLES } from '../server/roles.js';

let failed = 0;
const check = (name, ok, info = '') => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : ` (${info})`}`); if (!ok) failed++; };

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'coder-scale-'));
process.env.AGENT_STUDIO_DATA = tmp; // helpers leave a record there, not in the real data folder
try {
  // 1. Persistent milestone scratchpad
  const ws = path.join(tmp, 'scratch');
  fs.mkdirSync(ws);
  check('readScratchpad returns empty when missing', (await readScratchpad(ws)) === '');
  const wrote = await writeScratchpad(ws, '# Notes\n- Keep API backward compatible.');
  check('writeScratchpad creates .agent/notes.md', wrote && fs.existsSync(path.join(ws, SCRATCHPAD_REL)));
  check('readScratchpad reads written notes', (await readScratchpad(ws)) === '# Notes\n- Keep API backward compatible.');
  // Real git repo: .agent/ is added once to .git/info/exclude so git status stays clean
  const gitWs = path.join(tmp, 'git-scratch');
  fs.mkdirSync(gitWs);
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: gitWs, stdio: 'ignore' });
  await writeScratchpad(gitWs, '# Milestone 1');
  await writeScratchpad(gitWs, '# Milestone 2');
  const excludeText = fs.readFileSync(path.join(gitWs, '.git', 'info', 'exclude'), 'utf8');
  const agentLines = excludeText.split(/\r?\n/).filter((l) => l.trim() === '.agent/');
  const gitStatus = execFileSync('git', ['status', '--short'], { cwd: gitWs, encoding: 'utf8' }).trim();
  check('writeScratchpad excludes .agent/ once in .git/info/exclude and keeps git status clean', agentLines.length === 1 && gitStatus === '', `${excludeText} / ${gitStatus}`);
  await writeScratchpad(ws, 'z'.repeat(3000));
  const cut = await readScratchpad(ws, 100);
  check('readScratchpad truncates past maxChars', cut.length < 200 && cut.includes('read .agent/notes.md'));
  const partsNoPad = systemPromptParts({ name: 'c', role: 'coder', workspace: ws }, ['read_file', 'edit_file'], {});
  const partsWithPad = systemPromptParts({ name: 'c', role: 'coder', workspace: ws }, ['read_file', 'edit_file'], { scratchpad: 'done module A' });
  check('systemPromptParts keeps prefix byte-stable when scratchpad changes', partsNoPad.prefix === partsWithPad.prefix);
  check('systemPromptParts puts scratchpad into context', !partsNoPad.context.includes('.agent/notes.md — decisions') && partsWithPad.context.includes('done module A'));

  // 2. Parallel delegation (read-only only) + coder helper role/tier + selfCheck skip
  const dummyTool = { approval: () => null };
  const fakeParent = { tools: { delegate: dummyTool, read_file: dummyTool } };
  const roCall = (task = 'Inspect module A and report findings', role) => ({ function: { name: 'delegate', arguments: { task, ...(role ? { role } : {}) } } });
  const editCall = (task = 'Fix bugs in src/a.js and add tests') => ({ function: { name: 'delegate', arguments: { task, role: 'coder' } } });
  check('isReadOnlyDelegate accepts read-only inspect brief', isReadOnlyDelegate({ task: 'Inspect module A for boundary bugs' }));
  check('isReadOnlyDelegate accepts researcher role', isReadOnlyDelegate({ role: 'researcher', task: 'anything' }));
  check('isReadOnlyDelegate rejects editing brief', !isReadOnlyDelegate({ task: 'Edit src/a.js and fix tests', role: 'coder' }));
  check('allParallelSafe allows 2 read-only delegate calls', await Agent.prototype.allParallelSafe.call(fakeParent, [roCall(), roCall()]));
  check('allParallelSafe allows 4 read-only delegate calls', await Agent.prototype.allParallelSafe.call(fakeParent, Array.from({ length: 4 }, () => roCall())));
  check('allParallelSafe rejects 5 read-only delegate calls', !(await Agent.prototype.allParallelSafe.call(fakeParent, Array.from({ length: 5 }, () => roCall()))));
  check('allParallelSafe rejects parallel delegate when brief edits files', !(await Agent.prototype.allParallelSafe.call(fakeParent, [roCall(), editCall()])));

  const created = [];
  const createdAgents = [];
  const savedTiers = settings.tiers;
  try {
    settings.tiers = { ...(savedTiers || {}), coderFast: 'fast-coder-model' };
    const parent = {
      id: 'p1',
      name: 'Coder',
      model: 'big-coder-model',
      workspace: ws,
      role: 'coder',
      think: 'auto',
      effort: 'low',
      vision: false,
      autoApprove: true,
      hub: {
        createAgent(opts) {
          created.push(opts);
          const ag = {
            name: opts.name,
            selfCheck: true,
            files: [],
            waitForIdle: async () => ({ status: 'idle', answer: 'done' }),
            send() {},
            stop() {},
          };
          createdAgents.push(ag);
          return ag;
        },
      },
    };
    const res = await Agent.prototype.delegate.call(parent, { task: 'Inspect module A for boundary bugs' });
    check('delegate defaults coder parent helper role to coder', created[0]?.role === 'coder', created[0]?.role);
    check('delegate uses settings.tiers.coderFast when configured', created[0]?.model === 'fast-coder-model', created[0]?.model);
    check('delegate disables redundant selfCheck on coder helper', createdAgents[0]?.selfCheck === false);
    check('delegate forwards parent effort and completes', created[0]?.effort === 'low' && res.text.includes('done'));
  } finally {
    settings.tiers = savedTiers;
  }

  // 3. Targeted-first test command detection
  const repos = [
    ['vitest-app', { 'package.json': JSON.stringify({ scripts: { test: 'vitest run' } }) }, 'npx vitest run <file>'],
    ['jest-app', { 'package.json': JSON.stringify({ scripts: { test: 'jest --coverage' } }) }, 'npx jest <file>'],
    ['node-test-app', { 'package.json': JSON.stringify({ scripts: { test: 'node --test test/*.mjs' } }) }, 'node --test <file>'],
    ['py-app', { 'pyproject.toml': '[project]\nname="x"\n' }, 'pytest <file> -k <name>'],
    ['rs-app', { 'Cargo.toml': '[package]\nname="x"\n' }, 'cargo test <name>'],
    ['go-app', { 'go.mod': 'module example.com/x\n' }, 'go test ./<pkg> -run <Name>'],
  ];
  for (const [dir, files, expected] of repos) {
    const r = path.join(tmp, dir);
    fs.mkdirSync(r);
    for (const [f, body] of Object.entries(files)) fs.writeFileSync(path.join(r, f), body);
    const map = await repoMap(r);
    check(`repoMap detects Targeted test for ${dir}`, map.includes(`Targeted test:`) && map.includes(expected), map);
  }

  // 4. Two-tier planModelFor
  const savedPlan = settings.planModel;
  const savedTiers2 = settings.tiers;
  try {
    settings.tiers = { ...(savedTiers2 || {}), coderPlan: 'cloud:anthropic/opus-4' };
    settings.planModel = 'general-planner';
    check('planModelFor prefers coderPlan for coder role (even over cloud model)', planModelFor('cloud:openai/gpt-5', 'coder') === 'cloud:anthropic/opus-4');
    check('planModelFor uses settings.planModel for non-coder', planModelFor('cloud:openai/gpt-5', 'general') === 'general-planner');
    settings.tiers = {};
    settings.planModel = '';
    check('planModelFor falls back to reviewModelFor when unset', planModelFor('local-9b', 'coder') === reviewModelFor('local-9b'));
  } finally {
    settings.planModel = savedPlan;
    settings.tiers = savedTiers2;
  }

  // 5. Lean coder toolset/prompt, turn-1 projectNotes context, and coder factClaims noise filter
  for (const dropped of ['playbook', 'lookup', 'research', 'download_file', 'read_document', 'save_tool', 'wait']) {
    check(`ROLES.coder.tools omits ${dropped}`, !ROLES.coder.tools.includes(dropped));
  }
  const coderParts = systemPromptParts({ name: 'c', role: 'coder', workspace: ws }, ['read_file', 'edit_file', 'run_python', 'web_search'], {});
  const genParts = systemPromptParts({ name: 'g', role: 'general', workspace: ws }, ['read_file', 'edit_file', 'run_python', 'web_search'], {});
  check('coder system prefix omits non-coder tips and climate grounding', !coderParts.prefix.includes('Google Flights') && !coderParts.prefix.includes('climate normals') && !coderParts.prefix.includes('Sorting files by type'));
  check('general system prefix retains general tips and grounding', genParts.prefix.includes('Google Flights') && genParts.prefix.includes('climate normals'));
  const partsNoProj = systemPromptParts({ name: 'c', role: 'coder', workspace: ws }, ['read_file', 'edit_file'], {});
  const partsWithProj = systemPromptParts({ name: 'c', role: 'coder', workspace: ws }, ['read_file', 'edit_file'], { projectNotes: 'PROJECT INSTRUCTIONS: run npm test' });
  check('systemPromptParts puts projectNotes in context and keeps prefix byte-stable', partsNoProj.prefix === partsWithProj.prefix && !partsNoProj.context.includes('PROJECT INSTRUCTIONS: run npm test') && partsWithProj.context.includes('PROJECT INSTRUCTIONS: run npm test'));

  const coderStub = { role: 'coder', evidence: [], messages: [{ role: 'user', content: 'Build the Rust game' }], files: [], currentRequest: () => 'Build the Rust game', factualContext: () => '' };
  const numClaims = Agent.prototype.factClaims.call(coderStub, 'Finished! Score: 1168 across 12 turns.');
  check('coder factClaims ignores bare numbers in summary', numClaims.length === 0, JSON.stringify(numClaims));
  const badPathClaims = Agent.prototype.factClaims.call(coderStub, 'Saved to C:\\nonexistent\\fake\\path.rs (see CVE-2026-99999).');
  check('coder factClaims still flags missing file paths and invented CVEs', badPathClaims.some((c) => c.kind === 'file path') && badPathClaims.some((c) => c.kind === 'CVE'), JSON.stringify(badPathClaims));

  // 6. Workflow overhead & multi-file isVerifiedCoderTurn coverage
  check('coder workflow skips forced update_plan on small tasks and avoids redundant re-read', coderParts.prefix.includes('without update_plan') && coderParts.prefix.includes('Do not re-read files you just wrote'));
  const rustTurn = [
    { role: 'assistant', tool_calls: [
      { function: { name: 'write_file', arguments: { path: 'src/lib.rs' } } },
      { function: { name: 'write_file', arguments: { path: 'src/main.rs' } } },
      { function: { name: 'write_file', arguments: { path: 'src/tests.rs' } } },
      { function: { name: 'write_file', arguments: { path: 'tests/cli.rs' } } },
    ] },
    { role: 'tool', tool_name: 'run_command', content: '[exit code 0]\ntest result: ok. 8 passed; 0 failed; 0 ignored' },
  ];
  check('isVerifiedCoderTurn accepts 4 edited Rust files with cargo test ok', isVerifiedCoderTurn(rustTurn, 'Built and tested.'));
  const pyTurn = [
    { role: 'assistant', tool_calls: [{ function: { name: 'write_file', arguments: { path: 'scheduler.py' } } }] },
    { role: 'tool', tool_name: 'run_command', content: '[exit code 0]\nRan 7 tests in 0.472s\n\nOK' },
  ];
  check('isVerifiedCoderTurn accepts Python unittest OK output', isVerifiedCoderTurn(pyTurn, 'Done.'));
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}

console.log(failed ? `\n${failed} check(s) failed` : '\nall checks passed');
process.exitCode = failed ? 1 : 0;
