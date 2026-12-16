// Unit & negative tests for server/coderworkspace.js, RUVO.md in server/projectnotes.js,
// and estimateCloudSavings in server/cost.js. Zero GPU/network required.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DEFAULT_CLOUD_REF, estimateCloudSavings } from '../server/cost.js';
import { listInstructionFiles, projectNotes } from '../server/projectnotes.js';
import {
  BUILTIN_COMMAND_DOCS,
  CYCLE_PERMISSION_MODES,
  PERMISSION_MODES,
  commandCatalog,
  createCheckpoint,
  draftRuvoMd,
  expandAtFiles,
  expandCustomCommand,
  findLatestWorkspaceSession,
  hookCommandSafety,
  initRuvoMd,
  isHooksTrusted,
  isToolBlockedInPlanMode,
  listCheckpoints,
  listWorkspaceFiles,
  loadCustomCommands,
  loadHooks,
  nextPermissionMode,
  normalizePermissionMode,
  normalizeWorkspaceKey,
  recordAgentCreatedFile,
  resolveCustomSlashPrompt,
  rewindCheckpoint,
  runHooks,
  trustHooks,
} from '../server/coderworkspace.js';

let failed = 0;
const check = (name, ok, info = '') => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : ` (${info})`}`);
  if (!ok) failed++;
};

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'coder-ws-test-'));
const prevCp = process.env.RUVO_CHECKPOINT_DIR;
const prevTrust = process.env.RUVO_HOOK_TRUST_FILE;
process.env.RUVO_CHECKPOINT_DIR = path.join(tmp, 'cp-store');
process.env.RUVO_HOOK_TRUST_FILE = path.join(tmp, 'hook-trust.json');

try {
  // 1. Permission modes & plan-mode blocking rules
  check('PERMISSION_MODES and CYCLE_PERMISSION_MODES normalize and cycle deterministically',
    PERMISSION_MODES.includes('ask') && PERMISSION_MODES.includes('accept-edits') && PERMISSION_MODES.includes('plan') && PERMISSION_MODES.includes('auto')
    && CYCLE_PERMISSION_MODES.length === 3
    && normalizePermissionMode('acceptedits') === 'accept-edits'
    && normalizePermissionMode('read_only') === 'plan'
    && normalizePermissionMode('yolo') === 'auto'
    && normalizePermissionMode('bogus', 'ask') === 'ask'
    && nextPermissionMode('ask') === 'accept-edits'
    && nextPermissionMode('accept-edits') === 'plan'
    && nextPermissionMode('plan') === 'ask'
    && nextPermissionMode('auto') === 'ask');

  check('isToolBlockedInPlanMode blocks mutations while allowing read-only inspection tools',
    isToolBlockedInPlanMode('edit_file', { path: 'a.js' }).includes('Plan mode is active')
    && isToolBlockedInPlanMode('write_file', { path: 'a.js' }).includes('Plan mode')
    && isToolBlockedInPlanMode('run_python', { code: 'print(1)' }).includes('Plan mode')
    && isToolBlockedInPlanMode('run_command', { command: 'rm -rf dist' }).includes('Plan mode')
    && isToolBlockedInPlanMode('email', { action: 'send' }).includes('Plan mode')
    && isToolBlockedInPlanMode('email', { action: 'search' }) === ''
    && isToolBlockedInPlanMode('run_command', { command: 'git status' }) === ''
    && isToolBlockedInPlanMode('run_command', { job_id: 'bg1' }) === ''
    && isToolBlockedInPlanMode('run_command', { job_id: 'bg1', stop: true }).includes('Plan mode')
    && isToolBlockedInPlanMode('read_file', { path: 'a.js' }) === '');

  // 2. RUVO.md init & server/projectnotes.js integration
  const repo = path.join(tmp, 'repo');
  const sub = path.join(repo, 'src');
  fs.mkdirSync(path.join(repo, '.git'), { recursive: true });
  fs.mkdirSync(sub, { recursive: true });
  fs.writeFileSync(path.join(repo, 'package.json'), JSON.stringify({ name: 'w', type: 'module', scripts: { test: 'node --test' } }));
  fs.writeFileSync(path.join(sub, 'a.js'), 'export const a = 1;\n');
  fs.writeFileSync(path.join(repo, 'AGENTS.md'), 'Keep exports small.');
  const drafted = draftRuvoMd(repo);
  const init1 = initRuvoMd(repo);
  const initDup = initRuvoMd(repo);
  const initForce = initRuvoMd(repo, { force: true });
  const instrFiles = listInstructionFiles(repo);
  const notesOut = await projectNotes(path.join(sub, 'a.js'), new Set());
  check('initRuvoMd drafts/protects RUVO.md and server/projectnotes loads RUVO.md alongside AGENTS.md',
    drafted.includes('Node.js (ESM)') && drafted.includes('npm run test')
    && init1.ok === true && initDup.ok === false && initDup.exists === true && initForce.ok === true
    && instrFiles.includes('RUVO.md') && instrFiles.includes('AGENTS.md')
    && notesOut.includes('RUVO.md') && notesOut.includes('Keep exports small.'),
    JSON.stringify({ instrFiles, notesHead: notesOut.slice(0, 200) }));

  // 3. Custom slash commands & commandCatalog
  const fakeHome = path.join(tmp, 'home');
  fs.mkdirSync(path.join(fakeHome, '.ruvo', 'commands'), { recursive: true });
  fs.mkdirSync(path.join(repo, '.ruvo', 'commands'), { recursive: true });
  fs.writeFileSync(path.join(fakeHome, '.ruvo', 'commands', 'audit.md'), '---\ndescription: User audit\n---\nAudit $ARGUMENTS');
  fs.writeFileSync(path.join(repo, '.ruvo', 'commands', 'audit.md'), '---\ndescription: Repo security audit\n---\nSecurity scan on $ARGUMENTS');
  fs.writeFileSync(path.join(repo, '.ruvo', 'commands', 'note.md'), '# Quick note\nSummarize changes.');
  const cmds = loadCustomCommands(repo, { homedir: fakeHome });
  const resolved = resolveCustomSlashPrompt('/audit auth.js', repo, { homedir: fakeHome });
  const cat = commandCatalog(repo, { homedir: fakeHome });
  check('custom commands override user scope, expand $ARGUMENTS, and populate commandCatalog',
    cmds.length === 2
    && cmds.find((c) => c.cmd === 'audit')?.scope === 'project'
    && expandCustomCommand(cmds.find((c) => c.cmd === 'note'), 'extra').includes('extra')
    && resolved?.text === 'Security scan on auth.js'
    && resolveCustomSlashPrompt('/help', repo, { homedir: fakeHome }) === null
    && BUILTIN_COMMAND_DOCS.some((b) => b.name === '/compact')
    && cat.builtin.length >= 25 && cat.custom.length === 2,
    JSON.stringify({ cmds, resolved }));

  // 4. listWorkspaceFiles & expandAtFiles + secret/traversal refusal
  fs.writeFileSync(path.join(tmp, 'secret.txt'), 'TOP_SECRET');
  const listed = listWorkspaceFiles(repo, { query: 'src' });
  const expanded = expandAtFiles('Check @src/a.js and skip @../secret.txt and @data/auth.json', repo);
  const expandedFooter = expanded.split('[Referenced workspace files]')[1] || '';
  check('listWorkspaceFiles and expandAtFiles return safe workspace files and block traversal/secrets',
    listed.includes('src/a.js')
    && expandedFooter.includes('export const a = 1;')
    && !expandedFooter.includes('TOP_SECRET') && !expandedFooter.includes('auth.json'),
    JSON.stringify({ listed, expandedFooter }));

  // 5. Git & non-git checkpoints + recordAgentCreatedFile + rewindCheckpoint safety
  const gRepo = path.join(tmp, 'git-repo');
  fs.mkdirSync(path.join(gRepo, 'src'), { recursive: true });
  const g = (...a) => execFileSync('git', a, { cwd: gRepo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  g('init', '-q', '-b', 'main');
  g('config', 'user.email', 'test@e.com');
  g('config', 'user.name', 'Tester');
  fs.writeFileSync(path.join(gRepo, 'src', 'app.js'), 'export const x = 1;\n');
  g('add', '.');
  g('commit', '-q', '-m', 'init');

  fs.writeFileSync(path.join(gRepo, 'src', 'app.js'), 'export const x = 2;\n');
  fs.writeFileSync(path.join(gRepo, 'user-pre.txt'), 'pre');
  const cpGit = createCheckpoint(gRepo, 'turn-1');
  fs.writeFileSync(path.join(gRepo, 'src', 'app.js'), 'export const x = 99;\n');
  fs.writeFileSync(path.join(gRepo, 'agent-new.js'), 'export const created = true;\n');
  fs.writeFileSync(path.join(gRepo, 'user-post.txt'), 'post');
  const recEmpty = recordAgentCreatedFile(gRepo, cpGit.id, '');
  const recNew = recordAgentCreatedFile(gRepo, cpGit.id, 'agent-new.js');
  const recPre = recordAgentCreatedFile(gRepo, cpGit.id, 'user-pre.txt');
  const recEsc = recordAgentCreatedFile(gRepo, cpGit.id, '../secret.txt');
  const rewGit = rewindCheckpoint(gRepo, cpGit.id);
  const afterApp = fs.readFileSync(path.join(gRepo, 'src', 'app.js'), 'utf8').trim();
  const afterNewExists = fs.existsSync(path.join(gRepo, 'agent-new.js'));
  const rewLatest = rewindCheckpoint(gRepo, 'latest');
  const rewMissing = rewindCheckpoint(gRepo, 'cp-404');
  const rewSafety = rewindCheckpoint(gRepo, rewGit.safetyCheckpoint?.id);
  // Simulate corrupted git checkpoint hash to verify catch block returns ok:false cleanly
  const badHashRepo = path.join(tmp, 'git-bad-repo');
  fs.mkdirSync(badHashRepo, { recursive: true });
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: badHashRepo, stdio: 'ignore' });
  execFileSync('git', ['config', 'user.email', 'test@e.com'], { cwd: badHashRepo, stdio: 'ignore' });
  execFileSync('git', ['config', 'user.name', 'Tester'], { cwd: badHashRepo, stdio: 'ignore' });
  fs.writeFileSync(path.join(badHashRepo, 'a.js'), 'export const a = 1;\n');
  execFileSync('git', ['add', '.'], { cwd: badHashRepo, stdio: 'ignore' });
  execFileSync('git', ['commit', '-q', '-m', 'init'], { cwd: badHashRepo, stdio: 'ignore' });
  const cpBad = createCheckpoint(badHashRepo, 'bad-test');
  const metaPath = path.join(badHashRepo, '.git', 'ruvo-checkpoints.json');
  const list = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
  list[0].hash = '0000000000000000000000000000000000000000';
  fs.writeFileSync(metaPath, JSON.stringify(list));
  const rewCorrupt = cpBad ? rewindCheckpoint(badHashRepo, cpBad.id, { saveSafety: false }) : { ok: false, reason: 'missing' };
  check('git checkpoint/rewind preserves user untracked files, removes only agent-created files, blocks traversal, and creates safety backup',
    cpGit.kind === 'git' && cpGit.dirty === true
    && recEmpty === false && recNew === true && recPre === false && recEsc === false
    && rewGit.ok === true && afterApp === 'export const x = 2;' && !afterNewExists
    && rewLatest.ok === true && rewLatest.checkpoint?.id === cpGit.id
    && rewCorrupt.ok === false && Boolean(rewCorrupt.reason)
    && fs.readFileSync(path.join(gRepo, 'user-pre.txt'), 'utf8') === 'pre'
    && fs.readFileSync(path.join(gRepo, 'user-post.txt'), 'utf8') === 'post'
    && listCheckpoints(gRepo).some((x) => x.isSafety)
    && rewMissing.ok === false
    && rewSafety.ok === true && fs.readFileSync(path.join(gRepo, 'src', 'app.js'), 'utf8').includes('x = 99'),
    JSON.stringify({ rewGit, rewLatest, rewCorrupt, afterApp, afterNewExists }));

  // Non-git copy checkpoint
  const ngDir = path.join(tmp, 'nongit');
  fs.mkdirSync(ngDir, { recursive: true });
  fs.writeFileSync(path.join(ngDir, 'file.txt'), 'v1');
  const cpCopy = createCheckpoint(ngDir, 'snap');
  fs.writeFileSync(path.join(ngDir, 'file.txt'), 'v2');
  fs.writeFileSync(path.join(ngDir, 'temp-created.txt'), 'tmp');
  recordAgentCreatedFile(ngDir, cpCopy.id, 'temp-created.txt');
  const rewCopy = rewindCheckpoint(ngDir, cpCopy.id);
  check('non-git copy checkpoint restores files cleanly and removes agent-created files',
    cpCopy.kind === 'copy' && rewCopy.ok === true
    && fs.readFileSync(path.join(ngDir, 'file.txt'), 'utf8') === 'v1'
    && !fs.existsSync(path.join(ngDir, 'temp-created.txt')));

  // 6. Hooks-lite trust ledger, safety classification, secret env stripping & timeout kill
  const hWs = path.join(tmp, 'hooks-ws');
  fs.mkdirSync(path.join(hWs, '.ruvo'), { recursive: true });
  fs.writeFileSync(path.join(hWs, '.ruvo', 'hooks.json'), '{bad');
  const badH = loadHooks(hWs);
  fs.writeFileSync(path.join(hWs, '.ruvo', 'hooks.json'), JSON.stringify({
    postEdit: [
      { match: '\\.js$', command: 'node -e "console.log(process.env.RUVO_HOOK_FILE + \':\' + (process.env.OPENAI_API_KEY || \'stripped\'))"' },
      { match: '\\.js$', command: 'rm -rf /' },
    ],
    preFinish: [
      { command: 'node -e "setTimeout(() => {}, 5000)"', timeoutMs: 210 },
    ],
  }));
  const loadedH = loadHooks(hWs);
  const untrustedBefore = isHooksTrusted(hWs, loadedH.digest);
  trustHooks(hWs, loadedH.digest);
  const trustedAfter = isHooksTrusted(hWs, loadedH.digest);
  const changedDigestTrusted = isHooksTrusted(hWs, 'different-digest');
  const oldKey = process.env.OPENAI_API_KEY;
  process.env.OPENAI_API_KEY = 'sk-should-be-stripped';
  let hookRes = [];
  let finishRes = [];
  try {
    hookRes = await runHooks(loadedH, 'postEdit', { workspace: hWs, file: 'src/ok.js' });
    finishRes = await runHooks(loadedH, 'preFinish', { workspace: hWs });
  } finally {
    if (oldKey === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = oldKey;
  }
  const secUnsafe = hookCommandSafety('cat data/cloud-keys.dat');
  check('hooks trust ledger, agentEnv secret stripping, high-impact blocking, and timeout enforcement work cleanly',
    badH.error.includes('Invalid .ruvo/hooks.json')
    && untrustedBefore === false && trustedAfter === true && changedDigestTrusted === false
    && hookRes.length === 2
    && hookRes[0].ok === true && hookRes[0].output.includes('src/ok.js:stripped')
    && hookRes[1].blocked === true && hookRes[1].critical === true
    && finishRes[0].ok === false && finishRes[0].timedOut === true
    && secUnsafe.safe === false && secUnsafe.critical === true,
    JSON.stringify({ hookRes, finishRes, secUnsafe }));

  // 7. Workspace session matching & normalizeWorkspaceKey
  const wsA = path.join(tmp, 'WorkA');
  const picked = findLatestWorkspaceSession([
    { id: 'e1', role: 'coder', name: 'eval x', workspace: wsA, updatedAt: 9999 },
    { id: 'c1', role: 'coder', name: 'CLI', workspace: wsA, updatedAt: 100 },
    { id: 'c2', role: 'coder', name: 'Web', workspace: `${wsA}${path.sep}`, updatedAt: 500 },
  ], wsA);
  check('findLatestWorkspaceSession selects newest matching non-eval coder session',
    picked?.id === 'c2' && normalizeWorkspaceKey(`${wsA}/`) === normalizeWorkspaceKey(wsA));

  // 8. estimateCloudSavings (independent math)
  // 200k prompt @ $3/M ($0.60) + 100k cached @ $0.30/M ($0.03) + 20k output @ $15/M ($0.30) = $0.93
  const locSav = estimateCloudSavings(
    { model: 'Qwen3.6-35B-A3B-UD-IQ3_S', promptTokens: 200000, cachedTokens: 100000, outputTokens: 20000 },
    { prices: { 'claude-sonnet': { in: 3, out: 15 } } },
  );
  const refSav = estimateCloudSavings(
    { model: 'Qwen3.5-9B-IQ4_XS', promptTokens: 1000000, cachedTokens: 0, outputTokens: 0 },
    { prices: {} },
  );
  const cldSav = estimateCloudSavings(
    { model: 'cloud:google/gemini', promptTokens: 1000000, cachedTokens: 0, outputTokens: 100000 },
    { prices: { 'cloud:google/gemini': { in: 1.5, out: 5 } } },
  );
  check('estimateCloudSavings computes exact USD saved for local models and actual USD for cloud models',
    locSav.isLocal === true && locSav.actualUsd === 0 && Math.abs(locSav.savedUsd - 0.93) < 1e-6 && locSav.refLabel === 'claude-sonnet'
    && Math.abs(refSav.savedUsd - DEFAULT_CLOUD_REF.in) < 1e-6
    && cldSav.isLocal === false && Math.abs(cldSav.actualUsd - 2.0) < 1e-6 && cldSav.savedUsd === 0,
    JSON.stringify({ locSav, refSav, cldSav }));
} finally {
  if (prevCp === undefined) delete process.env.RUVO_CHECKPOINT_DIR;
  else process.env.RUVO_CHECKPOINT_DIR = prevCp;
  if (prevTrust === undefined) delete process.env.RUVO_HOOK_TRUST_FILE;
  else process.env.RUVO_HOOK_TRUST_FILE = prevTrust;
  fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 6, retryDelay: 50 });
}

console.log(failed ? `\n${failed} check(s) failed` : '\nall checks passed');
process.exitCode = failed ? 1 : 0;
