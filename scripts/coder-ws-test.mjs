// Targeted tests for server/coderworkspace.js WS handlers & shared prompt expansion.

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import {
  createCoderWsHandlers,
  expandUserPromptText,
  recordAgentCreatedFile,
} from '../server/coderworkspace.js';

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ruvo-coder-ws-test-'));
const prevCpDir = process.env.RUVO_CHECKPOINT_DIR;
process.env.RUVO_CHECKPOINT_DIR = path.join(tmpRoot, 'cp-store');

function cleanup() {
  if (prevCpDir === undefined) delete process.env.RUVO_CHECKPOINT_DIR;
  else process.env.RUVO_CHECKPOINT_DIR = prevCpDir;
  try { fs.rmSync(tmpRoot, { recursive: true, force: true }); } catch { /* ignore */ }
}

function makeWsAndHub() {
  const sent = [];
  const broadcasts = [];
  const ws = { send: (raw) => sent.push(JSON.parse(raw)) };
  const hub = { broadcast: (obj) => broadcasts.push(obj) };
  return { ws, sent, hub, broadcasts };
}

try {
  const repoDir = path.join(tmpRoot, 'repo');
  fs.mkdirSync(path.join(repoDir, '.ruvo', 'commands'), { recursive: true });
  fs.mkdirSync(path.join(repoDir, 'src'), { recursive: true });
  fs.writeFileSync(path.join(repoDir, 'package.json'), JSON.stringify({ name: 'ws-demo' }));
  fs.writeFileSync(path.join(repoDir, 'src', 'app.js'), 'export const value = 1;\n');
  fs.writeFileSync(path.join(repoDir, '.ruvo', 'commands', 'fix-bug.md'), 'Fix issue in $ARGUMENTS cleanly.');

  execFileSync('git', ['init'], { cwd: repoDir, stdio: 'ignore' });
  execFileSync('git', ['config', 'core.autocrlf', 'false'], { cwd: repoDir, stdio: 'ignore' });
  execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: repoDir, stdio: 'ignore' });
  execFileSync('git', ['config', 'user.name', 'Test'], { cwd: repoDir, stdio: 'ignore' });
  execFileSync('git', ['add', '.'], { cwd: repoDir, stdio: 'ignore' });
  execFileSync('git', ['commit', '-m', 'init'], { cwd: repoDir, stdio: 'ignore' });

  // 1. expandUserPromptText: only Coder agents with workspace expand /cmd and @file
  assert.equal(
    expandUserPromptText('/fix-bug @src/app.js', { role: 'general', workspace: repoDir }),
    '/fix-bug @src/app.js',
    'non-coder prompt must not expand custom commands or @file',
  );
  const expanded = expandUserPromptText('/fix-bug @src/app.js', { role: 'coder', workspace: repoDir });
  assert.match(expanded, /Fix issue in/);
  assert.match(expanded, /export const value = 1;/);

  // Build mock agent store & factory
  const events = [];
  let refreshed = 0;
  let compactBehavior = async ({ focus }) => ({ ok: true, compacted: true, reason: `focused:${focus}` });
  const fakeAgent = {
    id: 'agent-1',
    name: 'Demo Coder',
    role: 'coder',
    workspace: repoDir,
    model: 'Qwen3.6-35B-A3B-UD-IQ3_S',
    think: 'auto',
    effort: 'medium',
    permissionMode: 'plan',
    pinModel: false,
    autoVerify: true,
    selfCheck: true,
    updatedAt: 5000,
    activeCheckpointId: null,
    addEvent: (ev) => events.push(ev),
    refreshProjectInstructions: () => { refreshed += 1; },
    touch: () => {},
    compactManual: (opts) => compactBehavior(opts),
    summary() {
      return { id: this.id, name: this.name, role: this.role, workspace: this.workspace, updatedAt: this.updatedAt };
    },
  };
  const olderAgent = {
    id: 'agent-older',
    name: 'Older Coder',
    role: 'coder',
    workspace: repoDir,
    updatedAt: 2000,
    summary() { return { id: this.id, name: this.name, role: this.role, workspace: this.workspace, updatedAt: this.updatedAt }; },
  };
  const evalAgent = {
    id: 'agent-eval',
    name: 'eval task 1',
    role: 'coder',
    workspace: repoDir,
    updatedAt: 99999,
    summary() { return { id: this.id, name: this.name, role: this.role, workspace: this.workspace, updatedAt: this.updatedAt }; },
  };

  const agents = new Map([
    [fakeAgent.id, fakeAgent],
    [olderAgent.id, olderAgent],
    [evalAgent.id, evalAgent],
  ]);

  let deletedIds = [];
  const createdChildren = [];
  let bestOfMode = 'ok';
  const { ws, sent, hub, broadcasts } = makeWsAndHub();
  const handlers = createCoderWsHandlers({
    agents,
    hub,
    createAgent: (opts) => {
      const child = {
        id: `child-${createdChildren.length + 1}`,
        ...opts,
        selfCheck: false,
        promptSent: '',
        send(p) { this.promptSent = p; },
        waitForIdle: async () => ({ diagnosticsOk: true, testsPassed: true }),
      };
      createdChildren.push(child);
      return child;
    },
    deleteAgent: async (_ws, { id }) => { deletedIds.push(id); },
    runBestOfAttempts: async (_wsDir, { attempts, runAttempt }) => {
      if (bestOfMode === 'throw') throw new Error('worktree boom');
      const results = [];
      for (const att of attempts) {
        const out = await runAttempt(att, { wtDir: path.join(tmpRoot, att.label) });
        results.push({ label: att.label, score: 100, ...out, changedFiles: ['src/app.js'], diffLines: 2 });
      }
      return {
        candidates: results,
        winner: results[0],
        merged: ['src/app.js'],
        conflicts: [],
      };
    },
  });

  // 2. compact_agent variants
  let focusSeen = '';
  compactBehavior = async ({ focus }) => { focusSeen = focus; return { ok: true, compacted: true }; };
  await handlers.compact_agent(ws, { id: 'agent-1', focus: 'keep failing tests' });
  assert.equal(focusSeen, 'keep failing tests');

  compactBehavior = async () => ({ ok: true, compacted: false, reason: 'Already compact' });
  await handlers.compact_agent(ws, { id: 'agent-1' });
  assert.equal(sent.at(-1).type, 'toast');
  assert.equal(sent.at(-1).level, 'info');

  compactBehavior = async () => ({ ok: false, reason: 'Busy' });
  await handlers.compact_agent(ws, { id: 'agent-1' });
  assert.equal(sent.at(-1).level, 'error');

  // 3. coder_init_ruvo_md
  await handlers.coder_init_ruvo_md(ws, { id: 'agent-1' });
  assert.equal(fs.existsSync(path.join(repoDir, 'RUVO.md')), true);
  assert.equal(refreshed, 1);
  assert.equal(sent.at(-1).type, 'coder_init_result');
  assert.equal(sent.at(-1).ok, true);
  assert.ok(events.some((e) => /Created RUVO\.md/.test(e.content)));

  // Calling again without force reports info toast and ok:false
  await handlers.coder_init_ruvo_md(ws, { id: 'agent-1', force: false });
  assert.equal(sent.at(-1).type, 'toast');
  assert.equal(sent.at(-1).level, 'info');

  // 4. coder_commands & coder_files
  await handlers.coder_commands(ws, { id: 'agent-1' });
  const cmdMsg = sent.at(-1);
  assert.equal(cmdMsg.type, 'coder_commands_list');
  assert.ok(cmdMsg.builtin.some((b) => b.name === '/rewind'));
  assert.ok(cmdMsg.custom.some((c) => c.name === '/fix-bug'));

  await handlers.coder_files(ws, { id: 'agent-1', query: 'app' });
  const filesMsg = sent.at(-1);
  assert.equal(filesMsg.type, 'coder_files_list');
  assert.ok(filesMsg.files.includes('src/app.js'));

  // 5. coder_checkpoint, coder_checkpoints, coder_rewind
  await handlers.coder_checkpoint(ws, { id: 'agent-1', label: 'before-edit' });
  const cpMsg = broadcasts.at(-1);
  assert.equal(cpMsg.type, 'coder_checkpoints_list');
  assert.ok(fakeAgent.activeCheckpointId);
  const cpId = fakeAgent.activeCheckpointId;

  await handlers.coder_checkpoints(ws, { id: 'agent-1' });
  assert.equal(sent.at(-1).type, 'coder_checkpoints_list');
  assert.ok(sent.at(-1).checkpoints.some((c) => c.id === cpId));

  // Mutate tracked file + simulate agent-created file
  fs.writeFileSync(path.join(repoDir, 'src', 'app.js'), 'export const value = 999;\n');
  const agentFile = path.join(repoDir, 'agent-created.txt');
  fs.writeFileSync(agentFile, 'temp\n');
  recordAgentCreatedFile(repoDir, cpId, agentFile);

  await handlers.coder_rewind(ws, { id: 'agent-1', targetId: cpId });
  assert.equal(fs.readFileSync(path.join(repoDir, 'src', 'app.js'), 'utf8'), 'export const value = 1;\n');
  assert.equal(fs.existsSync(agentFile), false);
  const rewindBroadcast = broadcasts.at(-1);
  assert.equal(rewindBroadcast.type, 'coder_checkpoints_list');
  assert.equal(rewindBroadcast.rewound.ok, true);
  assert.ok(events.some((e) => /Rewound workspace/.test(e.content)));

  // 6. coder_latest_session skips eval agents & picks newest workspace session
  await handlers.coder_latest_session(ws, { workspace: repoDir });
  assert.equal(sent.at(-1).type, 'coder_latest_session_result');
  assert.equal(sent.at(-1).agent.id, 'agent-1');

  // 7. coder_bestof expands prompt, switches plan->accept-edits for child, cleans up children
  await handlers.coder_bestof(ws, { id: 'agent-1', prompt: '/fix-bug @src/app.js', count: 2 });
  assert.equal(createdChildren.length, 2);
  assert.equal(createdChildren[0].permissionMode, 'accept-edits');
  assert.match(createdChildren[0].promptSent, /Fix issue in/);
  assert.equal(deletedIds.length, 2);
  const boResult = broadcasts.at(-1);
  assert.equal(boResult.type, 'bestof_result');
  assert.equal(boResult.ok, true);
  assert.equal(boResult.winner.label, 'attempt-1');

  bestOfMode = 'throw';
  await handlers.coder_bestof(ws, { id: 'agent-1', prompt: 'retry', count: 2 });
  assert.equal(sent.at(-1).type, 'toast');
  assert.equal(sent.at(-1).level, 'error');

  // 8. Fuzz robustness: malformed payloads never throw
  const fuzzPayloads = [undefined, null, 12345, [], {}, { id: '__proto__', workspace: '../../etc/passwd', count: 'nan' }];
  for (const [name, fn] of Object.entries(handlers)) {
    for (const payload of fuzzPayloads) {
      await fn(ws, payload);
    }
    assert.ok(name);
  }

  console.log('coder-ws-test: all checks passed');
} finally {
  cleanup();
}
