// Unit & integration tests for Agent.compactManual(), Agent.runWorkspaceHooks() trust/safety approvals,
// and server-side recordWrite() checkpoint tracking + rewindCheckpoint(). Zero GPU/network required.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'coder-ch-test-'));
const prevCp = process.env.RUVO_CHECKPOINT_DIR;
const prevTrust = process.env.RUVO_HOOK_TRUST_FILE;
const prevSettings = process.env.AGENT_STUDIO_SETTINGS_FILE;
const prevData = process.env.AGENT_STUDIO_DATA;
process.env.RUVO_CHECKPOINT_DIR = path.join(tmp, 'cp');
process.env.RUVO_HOOK_TRUST_FILE = path.join(tmp, 'trust.json');
process.env.AGENT_STUDIO_DATA = tmp;
process.env.AGENT_STUDIO_SETTINGS_FILE = path.join(tmp, 'settings.json');
fs.writeFileSync(process.env.AGENT_STUDIO_SETTINGS_FILE, JSON.stringify({ engine: 'ollama' }));
const { Agent } = await import('../server/agent.js');
const { listCheckpoints, rewindCheckpoint } = await import('../server/coderworkspace.js');

let failed = 0;
const check = (name, ok, info = '') => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : ` (${info})`}`);
  if (!ok) failed++;
};

try {
  const ws = path.join(tmp, 'ws');
  fs.mkdirSync(path.join(ws, '.ruvo'), { recursive: true });
  fs.writeFileSync(path.join(ws, 'main.js'), 'export const x = 1;\n');
  fs.writeFileSync(path.join(ws, 'user-scratch.txt'), 'preserve me\n');
  fs.writeFileSync(path.join(ws, '.ruvo', 'hooks.json'), JSON.stringify({
    postEdit: [{ match: '\\.js$', command: 'node -e "console.log(\'post:\' + process.env.RUVO_HOOK_FILE)"' }],
    preFinish: [{ command: 'node -e "console.log(\'done-hook\')"' }],
  }));

  const broadcasts = [];
  let apEv = null;
  let approveNextHook = true;
  let agent = null;
  const hub = {
    broadcast(m) {
      broadcasts.push(m);
      if (approveNextHook && (m.type === 'event_add' || m.type === 'event_update')
        && m.event?.name === 'workspace_hooks' && m.event?.status === 'awaiting_approval') {
        apEv = m.event;
        approveNextHook = false;
        queueMicrotask(() => agent?.resolveApproval(m.event.id, 'approve'));
      }
    },
    save: () => {},
  };
  agent = new Agent(hub, { role: 'coder', model: '', workspace: ws, permissionMode: 'accept-edits' });
  agent.caps = { thinking: true, vision: false, tools: true, slow: true }; // use deterministic heuristicNotes in test

  // 1. Pre-turn checkpoint + recordWrite(before === null) tracks new file, rewind removes only agent file
  agent.addEvent({ type: 'user', content: 'Update main.js' });
  const cpIdBefore = agent.activeCheckpointId;
  // Simulate Agent.send() auto-checkpoint creation by creating pre-turn checkpoint and calling write_file + edit_file
  const { createCheckpoint } = await import('../server/coderworkspace.js');
  const cp = createCheckpoint(ws, 'pre-turn');
  agent.activeCheckpointId = cp.id;
  await agent.runTool({ function: { name: 'read_file', arguments: { path: 'main.js' } } }, new AbortController().signal);

  // Trigger write_file -> recordWrite(before === null) -> postEdit hook (initially untrusted -> event-driven approval!)
  const writeOut = await agent.runTool({ function: { name: 'write_file', arguments: { path: 'created.js', content: 'export const c = 1;\n' } } }, new AbortController().signal);
  const hookEvents1 = broadcasts.filter((m) => m.type === 'event_add' && m.event?.type === 'hook').map((m) => m.event);
  // Second hook run in same workspace uses saved digest trust -> zero approval needed!
  broadcasts.length = 0;
  const hookRes2 = await agent.runWorkspaceHooks('preFinish');
  const askedAgain = broadcasts.some((m) => m.event?.status === 'awaiting_approval');

  const rew = rewindCheckpoint(ws, cp.id);
  check('server hooks require first-time trust approval, reuse trust on same digest, and rewind cleans write_file created files safely',
    Boolean(apEv) && apEv.critical === true && cpIdBefore === ''
    && writeOut.failed === false
    && hookEvents1.some((h) => h.ok === true && h.output.includes('post:created.js'))
    && askedAgain === false && hookRes2.some((h) => h.output.includes('done-hook'))
    && listCheckpoints(ws)[0]?.agentCreatedFiles?.includes('created.js')
    && rew.ok === true
    && !fs.existsSync(path.join(ws, 'created.js'))
    && fs.readFileSync(path.join(ws, 'user-scratch.txt'), 'utf8').trim() === 'preserve me',
    JSON.stringify({ apEv, hookEvents1, hookRes2, rew }));

  // 2. Agent.compactManual refuses when running, succeeds on multi-turn history
  agent.status = 'running';
  const busyCompact = await agent.compactManual({ focus: 'auth' });
  agent.status = 'idle';
  agent.caps = { thinking: true, vision: false, tools: true, slow: true };
  agent.messages = [
    { role: 'user', content: 'Initial coding request about auth flow' },
    ...Array.from({ length: 10 }, (_, idx) => ([
      { role: 'assistant', content: `Step ${idx}`, tool_calls: [{ id: `c${idx}`, function: { name: 'read_file', arguments: { path: `src/f${idx}.js` } } }] },
      { role: 'tool', tool_name: 'read_file', content: `File src/f${idx}.js lines...\n${'line;\n'.repeat(120)}` },
    ])).flat(),
  ];
  const charsBefore = agent.historyChars();
  const manRes = await agent.compactManual({ focus: 'auth' });
  const charsAfter = agent.historyChars();
  check('Agent.compactManual rejects running state and shrinks history + writes .agent/notes.md when idle',
    busyCompact.ok === false
    && manRes.ok === true && manRes.compacted === true
    && charsAfter < charsBefore
    && fs.existsSync(path.join(ws, '.agent', 'notes.md')),
    JSON.stringify({ busyCompact, manRes, charsBefore, charsAfter }));
} finally {
  if (prevCp === undefined) delete process.env.RUVO_CHECKPOINT_DIR;
  else process.env.RUVO_CHECKPOINT_DIR = prevCp;
  if (prevTrust === undefined) delete process.env.RUVO_HOOK_TRUST_FILE;
  else process.env.RUVO_HOOK_TRUST_FILE = prevTrust;
  if (prevSettings === undefined) delete process.env.AGENT_STUDIO_SETTINGS_FILE;
  else process.env.AGENT_STUDIO_SETTINGS_FILE = prevSettings;
  if (prevData === undefined) delete process.env.AGENT_STUDIO_DATA;
  else process.env.AGENT_STUDIO_DATA = prevData;
  fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 6, retryDelay: 50 });
}

console.log(failed ? `\n${failed} check(s) failed` : '\nall checks passed');
process.exitCode = failed ? 1 : 0;
