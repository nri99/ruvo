// Cross-frontend parity test: drives the exact same scripted Coder session through BOTH
// Frontend A (scripts/coder-cli.mjs thin client) and Frontend B (Web UI WS protocol)
// against ONE shared real server backend (Agent + createTools + createCoderWsHandlers + expandUserPromptText).
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { WebSocket, WebSocketServer } from 'ws';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'coder-parity-test-'));
const envSave = {};
const setIsoEnv = (k, v) => { envSave[k] = process.env[k]; process.env[k] = v; };
for (const [k, f] of [
  ['AGENT_STUDIO_DATA', 'data'],
  ['AGENT_STUDIO_SETTINGS_FILE', 'settings.json'],
  ['AGENT_STUDIO_CLOUD_CONSENT_FILE', 'consent.json'],
  ['AGENT_STUDIO_CLOUD_KEYS_FILE', 'keys.dat'],
  ['AGENT_STUDIO_CHATGPT_AUTH_FILE', 'auth.dat'],
  ['AGENT_STUDIO_TRACE_DIR', 'traces'],
  ['AGENT_STUDIO_BILLING_FILE', 'billing.json'],
  ['AGENT_STUDIO_LOG_FILE', 'events.jsonl'],
  ['AGENT_STUDIO_UNIT', '1'],
  ['AGENT_RUN_TEST_KEY', 'parity-test-key-0123456789'],
  ['AGENT_STUDIO_PASSWORD', 'parity-ok'],
  ['RUVO_CHECKPOINT_DIR', 'checkpoints'],
  ['RUVO_HOOK_TRUST_FILE', 'hook-trust.json'],
]) {
  setIsoEnv(k, f === '1' || f.startsWith('parity-') ? f : path.join(tmp, f));
}
fs.mkdirSync(path.join(tmp, 'data'), { recursive: true });
fs.writeFileSync(process.env.AGENT_STUDIO_SETTINGS_FILE, JSON.stringify({ engine: 'ollama', cloud: { enabled: true } }));

const cloud = await import('../server/cloud.js');
const { Agent, cleanAgentPatch } = await import('../server/agent.js');
const { createCoderWsHandlers, expandUserPromptText, loadHooks, trustHooks } = await import('../server/coderworkspace.js');
const { runCli } = await import('./coder-cli.mjs');

cloud.setProvider('test', { name: 'ParityMock', baseUrl: 'https://fake.invalid/v1', keyEnv: 'AGENT_RUN_TEST_KEY', models: ['fake-coder'] });
cloud.setConsent('test', true);

let failed = 0;
const check = (name, ok, info = '') => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : ` (${info})`}`);
  if (!ok) failed++;
};

function setupFixtureRepo(name) {
  const dir = path.join(tmp, name);
  fs.mkdirSync(path.join(dir, '.ruvo', 'commands'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'src'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'RUVO.md'), 'PARITY_RULE: Always read files before editing and keep exports clean.\n');
  fs.writeFileSync(path.join(dir, 'src', 'app.js'), 'export const x = 1;\n');
  fs.writeFileSync(path.join(dir, 'docs.txt'), Array.from({ length: 120 }, (_, i) => `line ${i}: parity documentation detail`).join('\n'));
  fs.writeFileSync(path.join(dir, '.ruvo', 'commands', 'fix.md'), '---\ndescription: Fix bug cleanly\n---\nApply surgical fix for $ARGUMENTS and export const fixed = true.');
  fs.writeFileSync(path.join(dir, '.ruvo', 'hooks.json'), JSON.stringify({
    postEdit: [{ match: 'src/app\\.js$', command: 'node -e "console.log(\'hook-post:\' + process.env.RUVO_HOOK_FILE)"' }],
  }));

  const git = (...a) => execFileSync('git', a, { cwd: dir, stdio: ['ignore', 'pipe', 'pipe'] });
  git('init', '-q', '-b', 'main');
  git('config', 'core.autocrlf', 'false');
  git('config', 'user.email', 'parity@example.com');
  git('config', 'user.name', 'Parity Test');
  git('add', '.');
  git('commit', '-q', '-m', 'init');

  // Untracked user scratch file that rewind must NEVER delete
  fs.writeFileSync(path.join(dir, 'user-notes.txt'), 'owner personal notes\n');
  const hk = loadHooks(dir);
  trustHooks(dir, hk.digest);
  return dir;
}

const sse = (chunks) => new Response(
  `${chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join('')}data: [DONE]\n\n`,
  { status: 200, headers: { 'content-type': 'text/event-stream' } },
);

const origFetch = globalThis.fetch;
const llmObserved = [];
let llmStep = 0;

globalThis.fetch = async (url, init) => {
  const u = String(url || '');
  if (!u.startsWith('https://fake.invalid')) return origFetch(url, init);
  const body = JSON.parse(init?.body || '{}');
  const msgs = Array.isArray(body.messages) ? body.messages : [];
  const lastUser = [...msgs].reverse().find((m) => m.role === 'user' && !String(m.content || '').startsWith('[Ruvo task context]'))?.content || '';
  const toolMsgs = msgs.filter((m) => m.role === 'tool');
  const lastTool = toolMsgs.at(-1)?.content || '';
  const taskCtxMsg = msgs.find((m) => m.role === 'user' && String(m.content || '').startsWith('[Ruvo task context]'))?.content || '';
  const systemPrefix = msgs.find((m) => m.role === 'system')?.content || '';

  llmStep++;
  llmObserved.push({
    hasRuvoMdInTaskContext: taskCtxMsg.includes('PARITY_RULE') && !systemPrefix.includes('PARITY_RULE'),
    lastUser,
    lastTool,
    toolCount: toolMsgs.length,
  });

  const idxDocs = msgs.findLastIndex((m) => m.role === 'user' && String(m.content || '').includes('READ_DOCS'));
  const docsTools = idxDocs >= 0 ? msgs.slice(idxDocs).filter((m) => m.role === 'tool') : [];
  const idxFix = msgs.findLastIndex((m) => m.role === 'user' && String(m.content || '').includes('Apply surgical fix for'));
  const fixTools = idxFix >= 0 ? msgs.slice(idxFix).filter((m) => m.role === 'tool') : [];

  // Plan stage: attempt edit_file (server hard-blocks), then report refusal cleanly
  if (lastUser.includes('TRY_EDIT_IN_PLAN')) {
    if (!toolMsgs.some((t) => /Plan mode/i.test(t.content || ''))) {
      return sse([
        { choices: [{ delta: { tool_calls: [{ index: 0, id: `p_${llmStep}`, function: { name: 'edit_file', arguments: JSON.stringify({ path: 'src/app.js', old_text: 'x = 1', new_text: 'x = 99' }) } }] } }] },
        { choices: [], usage: { prompt_tokens: 400, completion_tokens: 20 } },
      ]);
    }
    return sse([
      { choices: [{ delta: { content: 'Blocked in plan mode as expected.' } }] },
      { choices: [], usage: { prompt_tokens: 450, completion_tokens: 12 } },
    ]);
  }

  // Stage 1b: read large file so compaction has prior turns + tool output to drop
  if (lastUser.includes('READ_DOCS')) {
    if (docsTools.length === 0) {
      return sse([
        { choices: [{ delta: { tool_calls: [{ index: 0, id: `d_${llmStep}`, function: { name: 'read_file', arguments: JSON.stringify({ path: 'docs.txt' }) } }] } }] },
        { choices: [], usage: { prompt_tokens: 480, completion_tokens: 15 } },
      ]);
    }
    return sse([
      { choices: [{ delta: { content: 'Docs read.' } }] },
      { choices: [], usage: { prompt_tokens: 900, completion_tokens: 8 } },
    ]);
  }

  // Accept-edits stage (/fix @src/app.js): read -> edit -> write new file -> finish
  if (idxFix >= 0) {
    if (fixTools.length === 0) {
      return sse([
        { choices: [{ delta: { tool_calls: [{ index: 0, id: `r_${llmStep}`, function: { name: 'read_file', arguments: JSON.stringify({ path: 'src/app.js' }) } }] } }] },
        { choices: [], usage: { prompt_tokens: 500, completion_tokens: 20 } },
      ]);
    }
    if (fixTools.length === 1) {
      return sse([
        { choices: [{ delta: { tool_calls: [{ index: 0, id: `e_${llmStep}`, function: { name: 'edit_file', arguments: JSON.stringify({ path: 'src/app.js', old_text: 'export const x = 1;', new_text: 'export const x = 42;\nexport const fixed = true;' }) } }] } }] },
        { choices: [], usage: { prompt_tokens: 600, completion_tokens: 30 } },
      ]);
    }
    if (fixTools.length === 2) {
      return sse([
        { choices: [{ delta: { tool_calls: [{ index: 0, id: `w_${llmStep}`, function: { name: 'write_file', arguments: JSON.stringify({ path: 'generated-by-agent.js', content: 'export const generated = true;\n' }) } }] } }] },
        { choices: [], usage: { prompt_tokens: 650, completion_tokens: 25 } },
      ]);
    }
    return sse([
      { choices: [{ delta: { content: 'Applied fix and created generated-by-agent.js.' } }] },
      { choices: [], usage: { prompt_tokens: 700, completion_tokens: 18 } },
    ]);
  }

  return sse([{ choices: [{ delta: { content: 'Done.' } }] }, { choices: [], usage: { prompt_tokens: 200, completion_tokens: 5 } }]);
};

// Shared in-process Ruvo HTTP + WS backend backed by real Agent + createCoderWsHandlers
const agents = new Map();
const clients = new Set();
const hub = {
  agents,
  broadcast(msg) {
    const raw = JSON.stringify(msg);
    for (const c of clients) if (c.readyState === 1) c.send(raw);
  },
  save() {},
  push() {},
};

function createAgent(opts) {
  const role = opts.role || 'general';
  const mode = opts.permissionMode || (role === 'coder' ? (opts.autoApprove ? 'auto' : 'ask') : 'accept-edits');
  const a = new Agent(hub, { ...opts, role, permissionMode: mode, autoApprove: mode === 'auto', selfCheck: false });
  a.caps = { thinking: false, vision: false, tools: true, slow: true };
  agents.set(a.id, a);
  hub.broadcast({ type: 'agent_summary', agent: a.summary() });
  return a;
}

const coderHandlers = createCoderWsHandlers({ agents, hub, createAgent });
const wsHandlers = {
  ...coderHandlers,
  create_agent(ws, msg) {
    const a = createAgent(msg);
    ws.send(JSON.stringify({ type: 'agent_created', id: a.id, name: a.name, model: a.model, permissionMode: a.permissionMode }));
    if (msg.task) a.send(expandUserPromptText(msg.task, a));
  },
  get_agent(ws, { id }) {
    const a = agents.get(id);
    if (a) ws.send(JSON.stringify({ type: 'agent_full', agentId: a.id, agent: a.full() }));
  },
  update_agent(_ws, { id, patch = {} }) {
    const a = agents.get(id);
    if (a) a.update(cleanAgentPatch(patch));
  },
  send(_ws, { id, text }) {
    const a = agents.get(id);
    if (a) a.send(expandUserPromptText(text, a));
  },
  approve(_ws, { id, eventId, decision, note }) {
    agents.get(id)?.resolveApproval(eventId, decision, note);
  },
  clear_agent(_ws, { id }) {
    agents.get(id)?.clear();
  },
  delete_agent(_ws, { id }) {
    agents.delete(id);
  },
};

const srv = http.createServer((req, res) => {
  if (req.url === '/api/login' && req.method === 'POST') {
    res.writeHead(200, { 'set-cookie': 'sid=parity; Path=/' });
    res.end(JSON.stringify({ ok: true }));
    return;
  }
  res.writeHead(404);
  res.end();
});
const wss = new WebSocketServer({ server: srv });
wss.on('connection', (ws) => {
  clients.add(ws);
  ws.on('close', () => clients.delete(ws));
  ws.on('message', async (raw) => {
    let msg;
    try { msg = JSON.parse(raw); } catch { return; }
    if (msg?.type && Object.hasOwn(wsHandlers, msg.type)) await wsHandlers[msg.type](ws, msg);
  });
  ws.send(JSON.stringify({
    type: 'init',
    version: '0.30.0',
    models: [{ name: 'cloud:test/fake-coder', tools: true, ctx: 128000 }],
    agents: [...agents.values()].map((a) => a.summary()),
  }));
});

let currentStep = 'startup';
const watchdog = setTimeout(() => {
  console.error(`[coder-parity-test] TIMEOUT after 110s waiting on step: ${currentStep}`);
  process.exit(1);
}, 110000);
watchdog.unref?.();

let cliIn = null;
let webWs = null;

try {
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const port = srv.address().port;
  const baseUrl = `http://127.0.0.1:${port}`;

  const repoCli = setupFixtureRepo('repo-cli');
  const repoWeb = setupFixtureRepo('repo-web');

  // --- Frontend A: Coder CLI REPL (runCli) ---
  currentStep = 'cli-start';
  llmObserved.length = 0;
  cliIn = new PassThrough();
  const cliOut = new PassThrough();
  const cliChunks = [];
  cliOut.on('data', (d) => cliChunks.push(d.toString('utf8')));
  const waitCli = async (re, label, fromLen = 0, timeoutMs = 25000) => {
    currentStep = `cli:${label}`;
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      if (re.test(cliChunks.join('').slice(fromLen))) return true;
      await new Promise((r) => setTimeout(r, 20));
    }
    throw new Error(`waitCli timeout (${label}):\n${cliChunks.join('').slice(-600)}`);
  };
  const cliPromise = runCli(['--port', String(port), '-w', repoCli, '-m', 'cloud:test/fake-coder', '--permission-mode', 'plan', '--keep', '--no-selfcheck', '--no-color'], {
    stdin: cliIn, stdout: cliOut, stderr: cliOut, isTTY: false, password: 'parity-ok', historyFile: path.join(tmp, 'cli-hist'), baseUrl,
  });

  await waitCli(/Session:\s+\S+/, 'session');
  const cliAgentId = (cliChunks.join('').match(/Session:\s+(\S+)/) || [])[1] || '';

  // Stage 1: plan mode blocks edit_file
  let cliMark = cliChunks.join('').length;
  cliIn.write('TRY_EDIT_IN_PLAN\n');
  await waitCli(/Blocked in plan mode as expected/, 'plan-block', cliMark);
  await waitCli(new RegExp(`id:${cliAgentId}.*plan`), 'plan-idle', cliMark);
  const cliPlanContent = fs.readFileSync(path.join(repoCli, 'src', 'app.js'), 'utf8');

  // Stage 1b: read docs.txt so later compaction drops prior tool output cleanly
  cliMark = cliChunks.join('').length;
  cliIn.write('READ_DOCS\n');
  await waitCli(/Docs read\./, 'cli-docs', cliMark);
  await waitCli(new RegExp(`id:${cliAgentId}.*plan`), 'cli-docs-idle', cliMark);

  // Stage 2: checkpoint -> switch to accept-edits -> /fix @src/app.js -> edit + write + postEdit hook
  cliMark = cliChunks.join('').length;
  cliIn.write('/checkpoint pre-fix\n');
  await waitCli(/Saved cp-/, 'cli-cp', cliMark);
  const cliCpMatch = cliChunks.join('').slice(cliMark).match(/Saved (cp-\d+)/);
  const cliCpId = cliCpMatch ? cliCpMatch[1] : 'cp-1';
  cliIn.write('/mode accept-edits\n');
  await waitCli(/Permission mode: accept-edits/, 'cli-mode', cliMark);
  cliMark = cliChunks.join('').length;
  cliIn.write('/fix src/app.js via @src/app.js\n');
  await waitCli(/hook-post:src\/app\.js/, 'cli-hook', cliMark);
  await waitCli(/Applied fix and created generated-by-agent\.js/, 'cli-fix-done', cliMark);
  await waitCli(new RegExp(`id:${cliAgentId}.*accept-edits`), 'cli-fix-idle', cliMark);
  const cliFixedContent = fs.readFileSync(path.join(repoCli, 'src', 'app.js'), 'utf8');
  const cliGenExistsAfterEdit = fs.existsSync(path.join(repoCli, 'generated-by-agent.js'));

  // Stage 3: compact + rewind + exit
  cliMark = cliChunks.join('').length;
  cliIn.write('/compact keep-fix\n');
  await waitCli(/Compacted history to fit the context window/, 'cli-compact', cliMark);
  cliIn.write(`/rewind ${cliCpId}\n`);
  await waitCli(new RegExp(`Rewound workspace to ${cliCpId}`), 'cli-rewind', cliMark);
  currentStep = 'cli-exit';
  cliIn.write('/exit\n');
  const cliCode = await cliPromise;
  const cliObs = [...llmObserved];

  // --- Frontend B: Web UI WebSocket flow ---
  currentStep = 'web-start';
  llmObserved.length = 0;
  webWs = new WebSocket(`ws://127.0.0.1:${port}`);
  const webFrames = [];
  const webWaiters = [];
  webWs.on('message', (raw) => {
    const m = JSON.parse(raw);
    const idx = webFrames.push(m) - 1;
    for (let i = webWaiters.length - 1; i >= 0; i--) {
      const w = webWaiters[i];
      if (idx >= w.fromIdx && w.pred(m)) {
        webWaiters.splice(i, 1);
        w.resolve({ msg: m, idx });
      }
    }
  });
  const waitWebIdx = (pred, label = 'frame', fromIdx = 0, timeoutMs = 25000) => {
    currentStep = `web:${label}`;
    return new Promise((resolve, reject) => {
      for (let i = fromIdx; i < webFrames.length; i++) {
        if (pred(webFrames[i])) return resolve({ msg: webFrames[i], idx: i });
      }
      const timer = setTimeout(() => {
        const k = webWaiters.indexOf(entry);
        if (k >= 0) webWaiters.splice(k, 1);
        reject(new Error(`waitWeb timeout (${label}); last frames: ${JSON.stringify(webFrames.slice(-5))}`));
      }, timeoutMs);
      const entry = {
        fromIdx,
        pred,
        resolve: (r) => { clearTimeout(timer); resolve(r); },
      };
      webWaiters.push(entry);
    });
  };
  const waitWeb = (pred, label = 'frame', fromIdx = 0, timeoutMs = 25000) => waitWebIdx(pred, label, fromIdx, timeoutMs).then((r) => r.msg);
  const wsend = (obj) => webWs.send(JSON.stringify(obj));

  await waitWeb((m) => m.type === 'init', 'web-init');
  let mark = webFrames.length;
  wsend({ type: 'create_agent', role: 'coder', name: 'Web UI Coder', model: 'cloud:test/fake-coder', workspace: repoWeb, permissionMode: 'plan' });
  const created = await waitWeb((m) => m.type === 'agent_created', 'web-created', mark);
  const webAgentId = created.id;
  const waitWebTurnDone = async (label, fromIdx) => {
    const run = await waitWebIdx((m) => m.type === 'agent_summary' && m.agent?.id === webAgentId && m.agent?.status === 'running', `${label}-run`, fromIdx);
    return await waitWebIdx((m) => m.type === 'agent_summary' && m.agent?.id === webAgentId && m.agent?.status === 'idle', `${label}-idle`, run.idx + 1);
  };

  // Stage 1: plan mode blocks edit_file
  mark = webFrames.length;
  wsend({ type: 'send', id: webAgentId, text: 'TRY_EDIT_IN_PLAN' });
  await waitWebTurnDone('web-plan', mark);
  assert.ok(webFrames.slice(mark).some((m) => m.agentId === webAgentId && m.event?.type === 'assistant' && !m.event.streaming && /Blocked in plan mode as expected/.test(m.event.content || '')));
  const webPlanContent = fs.readFileSync(path.join(repoWeb, 'src', 'app.js'), 'utf8');

  // Stage 1b: read docs.txt so later compaction drops prior tool output cleanly
  mark = webFrames.length;
  wsend({ type: 'send', id: webAgentId, text: 'READ_DOCS' });
  await waitWebTurnDone('web-docs', mark);
  assert.ok(webFrames.slice(mark).some((m) => m.agentId === webAgentId && m.event?.type === 'assistant' && !m.event.streaming && /Docs read\./.test(m.event.content || '')));

  // Stage 2: checkpoint -> update_agent permissionMode accept-edits -> /fix @src/app.js
  mark = webFrames.length;
  wsend({ type: 'coder_checkpoint', id: webAgentId, label: 'pre-fix' });
  const cpCreated = await waitWeb((m) => m.type === 'coder_checkpoints_list' && m.agentId === webAgentId && m.created, 'web-cp', mark);
  mark = webFrames.length;
  wsend({ type: 'update_agent', id: webAgentId, patch: { permissionMode: 'accept-edits' } });
  await waitWeb((m) => m.type === 'agent_summary' && m.agent?.id === webAgentId && m.agent?.permissionMode === 'accept-edits', 'web-mode-sync', mark);
  mark = webFrames.length;
  wsend({ type: 'send', id: webAgentId, text: '/fix src/app.js via @src/app.js' });
  await waitWebTurnDone('web-fix', mark);
  assert.ok(webFrames.slice(mark).some((m) => m.agentId === webAgentId && m.event?.type === 'hook' && m.event.ok === true));
  assert.ok(webFrames.slice(mark).some((m) => m.agentId === webAgentId && m.event?.type === 'assistant' && !m.event.streaming && /Applied fix and created generated-by-agent\.js/.test(m.event.content || '')));
  const webFixedContent = fs.readFileSync(path.join(repoWeb, 'src', 'app.js'), 'utf8');
  const webGenExistsAfterEdit = fs.existsSync(path.join(repoWeb, 'generated-by-agent.js'));

  // Stage 3: compact + rewind + latest_session
  mark = webFrames.length;
  wsend({ type: 'compact_agent', id: webAgentId, focus: 'keep-fix' });
  await waitWeb((m) => m.agentId === webAgentId && m.event?.type === 'notice' && /Compacted history to fit the context window/.test(m.event.content || ''), 'web-compact', mark);
  mark = webFrames.length;
  wsend({ type: 'coder_rewind', id: webAgentId, targetId: cpCreated.created.id });
  const rewWeb = await waitWeb((m) => m.type === 'coder_checkpoints_list' && m.agentId === webAgentId && m.rewound, 'web-rewind', mark);
  mark = webFrames.length;
  wsend({ type: 'coder_latest_session', workspace: repoCli });
  const latestCli = await waitWeb((m) => m.type === 'coder_latest_session_result' && m.agent?.id === cliAgentId, 'web-latest-cli', mark);
  mark = webFrames.length;
  wsend({ type: 'coder_latest_session', workspace: repoWeb });
  const latestWeb = await waitWeb((m) => m.type === 'coder_latest_session_result' && m.agent?.id === webAgentId, 'web-latest-web', mark);
  webWs.terminate();
  const webObs = [...llmObserved];

  // --- Parity assertions ---
  currentStep = 'assertions';
  const cliAgentObj = agents.get(cliAgentId);
  const webAgentObj = agents.get(webAgentId);

  check('1. RUVO.md loaded once into server task context identically for CLI and Web UI (never in static prefix or user prompt)',
    cliObs[0]?.hasRuvoMdInTaskContext === true && webObs[0]?.hasRuvoMdInTaskContext === true
    && !cliObs[0]?.lastUser.includes('PARITY_RULE') && !webObs[0]?.lastUser.includes('PARITY_RULE'),
    JSON.stringify({ cli: cliObs[0], web: webObs[0] }));

  check('2. Plan mode blocks edit_file server-side for both CLI and Web UI leaving src/app.js untouched',
    cliPlanContent === 'export const x = 1;\n' && webPlanContent === 'export const x = 1;\n'
    && /Plan mode/i.test(cliObs[1]?.lastTool || '') && /Plan mode/i.test(webObs[1]?.lastTool || ''));

  check('3. Custom /fix + @src/app.js expands identically server-side and accept-edits mutates without approval on both frontends',
    cliFixedContent === webFixedContent
    && cliFixedContent.includes('export const x = 42;')
    && cliFixedContent.includes('export const fixed = true;')
    && cliGenExistsAfterEdit === true && webGenExistsAfterEdit === true
    && cliObs.some((o) => o.lastUser.includes('Apply surgical fix for') && o.lastUser.includes('--- @src/app.js'))
    && webObs.some((o) => o.lastUser.includes('Apply surgical fix for') && o.lastUser.includes('--- @src/app.js')));

  check('4. Trusted .ruvo/hooks.json postEdit hook runs server-side and emits identical hook event to CLI and Web UI',
    cliChunks.join('').includes('hook-post:src/app.js')
    && webFrames.some((m) => m.agentId === webAgentId && m.event?.type === 'hook' && m.event.ok === true && m.event.output.includes('hook-post:src/app.js')));

  check('5. Rewind restores tracked files, removes agent-created files, preserves untracked user-notes.txt on both frontends',
    cliCode === 0
    && rewWeb.rewound?.ok === true
    && fs.readFileSync(path.join(repoCli, 'src', 'app.js'), 'utf8') === 'export const x = 1;\n'
    && fs.readFileSync(path.join(repoWeb, 'src', 'app.js'), 'utf8') === 'export const x = 1;\n'
    && !fs.existsSync(path.join(repoCli, 'generated-by-agent.js'))
    && !fs.existsSync(path.join(repoWeb, 'generated-by-agent.js'))
    && fs.readFileSync(path.join(repoCli, 'user-notes.txt'), 'utf8') === 'owner personal notes\n'
    && fs.readFileSync(path.join(repoWeb, 'user-notes.txt'), 'utf8') === 'owner personal notes\n');

  check('6. Usage counters, cloud savings estimate, compaction scratchpad, and coder_latest_session match across frontends',
    cliAgentObj?.usage?.turns === webAgentObj?.usage?.turns
    && cliAgentObj?.usage?.toolCalls === webAgentObj?.usage?.toolCalls
    && cliAgentObj?.summary().savings.cloudEstimateUsd > 0
    && Math.abs(cliAgentObj.summary().savings.cloudEstimateUsd - webAgentObj.summary().savings.cloudEstimateUsd) < 1e-9
    && latestCli.agent?.id === cliAgentId && latestWeb.agent?.id === webAgentId
    && fs.existsSync(path.join(repoCli, '.agent', 'notes.md')) && fs.existsSync(path.join(repoWeb, '.agent', 'notes.md')),
    JSON.stringify({
      cliUsage: cliAgentObj?.usage,
      webUsage: webAgentObj?.usage,
      cliSav: cliAgentObj?.summary().savings,
      webSav: webAgentObj?.summary().savings,
      cliNotes: fs.existsSync(path.join(repoCli, '.agent', 'notes.md')),
      webNotes: fs.existsSync(path.join(repoWeb, '.agent', 'notes.md')),
      latestCli: latestCli?.agent?.id,
      latestWeb: latestWeb?.agent?.id,
    }));
} catch (err) {
  const dump = [...agents.values()].map((a) => ({ id: a.id, status: a.status, events: a.events.map((e) => ({ type: e.type, status: e.status, name: e.name, content: String(e.content || '').slice(0, 120) })) }));
  console.error(`[coder-parity-test] ERROR at ${currentStep}:`, err?.stack || err, '\nAGENTS:', JSON.stringify(dump), '\nLLM:', JSON.stringify(llmObserved));
  failed++;
} finally {
  clearTimeout(watchdog);
  globalThis.fetch = origFetch;
  try { cliIn?.end(); } catch { /* ignore */ }
  try { webWs?.terminate(); } catch { /* ignore */ }
  for (const c of clients) { try { c.terminate(); } catch { /* ignore */ } }
  for (const a of agents.values()) { try { a.stop(); } catch { /* ignore */ } }
  try { wss.close(); } catch { /* ignore */ }
  try { srv.closeAllConnections?.(); } catch { /* ignore */ }
  await Promise.race([new Promise((r) => srv.close(r)), new Promise((r) => setTimeout(r, 1000))]);
  for (const [k, v] of Object.entries(envSave)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 8, retryDelay: 60 });
}

assert.equal(failed, 0);
console.log(failed ? `\n${failed} check(s) failed` : '\nall checks passed');
process.exit(failed ? 1 : 0);
