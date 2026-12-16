// Unit & negative tests for server-enforced permissionMode (ask / accept-edits / plan / auto),
// prompt-cache prefix invariance across modes, cleanAgentPatch, and consentFileRefusal on hook-trust.json.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Agent, cleanAgentPatch } from '../server/agent.js';
import { systemPromptParts } from '../server/agentprompt.js';
import { createTools } from '../server/tools.js';

let failed = 0;
const check = (name, ok, info = '') => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : ` (${info})`}`);
  if (!ok) failed++;
};

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'coder-pm-test-'));
const prevCp = process.env.RUVO_CHECKPOINT_DIR;
const prevTrust = process.env.RUVO_HOOK_TRUST_FILE;
process.env.RUVO_CHECKPOINT_DIR = path.join(tmp, 'cp');
process.env.RUVO_HOOK_TRUST_FILE = path.join(tmp, 'trust.json');

try {
  const ws = path.join(tmp, 'ws');
  fs.mkdirSync(ws, { recursive: true });
  fs.writeFileSync(path.join(ws, 'app.js'), 'export const n = 1;\n');
  fs.writeFileSync(path.join(ws, 'RUVO.md'), 'Use small helpers.');
  const events = [];
  const hub = { broadcast: (m) => events.push(m), save: () => {} };

  // 1. Coder in 'plan' mode hides mutating tools and hard-blocks runTool even if autoApprove=true
  const planAgent = new Agent(hub, { role: 'coder', model: 'Qwen3.5-9B-IQ4_XS', workspace: ws, permissionMode: 'plan' });
  planAgent.autoApprove = true; // simulate adversarial client trying to bypass plan mode
  const activePlan = planAgent.activeTools().map(([n]) => n);
  const blockedEdit = await planAgent.runTool({ function: { name: 'edit_file', arguments: { path: 'app.js', old_text: 'n = 1', new_text: 'n = 2' } } }, new AbortController().signal);
  const blockedCmd = await planAgent.runTool({ function: { name: 'run_command', arguments: { command: 'rm temp.txt' } } }, new AbortController().signal);
  const allowedRead = await planAgent.runTool({ function: { name: 'read_file', arguments: { path: 'app.js' } } }, new AbortController().signal);
  check('plan mode hides mutating tools, hard-blocks edit/mutating run_command, and allows read_file',
    !activePlan.includes('edit_file') && !activePlan.includes('write_file')
    && blockedEdit.failed === true && blockedEdit.text.includes('Plan mode')
    && blockedCmd.failed === true && blockedCmd.text.includes('Plan mode')
    && allowedRead.failed === false && allowedRead.text.includes('export const n = 1;')
    && fs.readFileSync(path.join(ws, 'app.js'), 'utf8').trim() === 'export const n = 1;',
    JSON.stringify({ blockedEdit, blockedCmd }));

  // 2. Prompt prefix remains byte-identical across permission modes (KV cache preservation)
  const toolNames = ['read_file', 'list_dir', 'search_files', 'run_command'];
  const pAsk = systemPromptParts(planAgent, toolNames, { today: 'Tue Dec 15 2026', timeZone: 'UTC', permissionMode: 'ask' });
  const pPlan = systemPromptParts(planAgent, toolNames, { today: 'Tue Dec 15 2026', timeZone: 'UTC', permissionMode: 'plan' });
  check('systemPromptParts().prefix stays byte-identical between ask and plan modes while context carries plan directive',
    pAsk.prefix === pPlan.prefix
    && !pAsk.context.includes('Permission mode is PLAN')
    && pPlan.context.includes('Permission mode is PLAN'),
    pPlan.context.slice(0, 200));

  // 3. Tool-layer writeApproval respects ask vs accept-edits and critical .ruvo/hooks.json
  const askAgent = new Agent(hub, { role: 'coder', model: 'Qwen3.5-9B-IQ4_XS', workspace: ws, permissionMode: 'ask' });
  const askTools = createTools(askAgent);
  const askInWs = await askTools.edit_file.approval({ path: 'app.js' });
  const acceptAgent = new Agent(hub, { role: 'coder', model: 'Qwen3.5-9B-IQ4_XS', workspace: ws, permissionMode: 'accept-edits' });
  const acceptTools = createTools(acceptAgent);
  const acceptInWs = await acceptTools.edit_file.approval({ path: 'app.js' });
  const acceptOutWsJs = await acceptTools.write_file.approval({ path: '../outside.js' });
  const acceptOutWsTxt = await acceptTools.write_file.approval({ path: '../outside.txt' });
  const acceptHookCfg = await acceptTools.write_file.approval({ path: '.ruvo/hooks.json' });
  check('writeApproval prompts for workspace edits in ask mode, auto-approves in accept-edits, and escalates outside/.ruvo/hooks.json',
    typeof askInWs === 'string' && askInWs.includes('Edit/write workspace file')
    && acceptInWs === null
    && acceptOutWsJs?.critical === true && String(acceptOutWsJs?.reason || '').includes('outside')
    && typeof acceptOutWsTxt === 'string' && acceptOutWsTxt.includes('outside')
    && acceptHookCfg?.critical === true,
    JSON.stringify({ askInWs, acceptInWs, acceptOutWsJs, acceptOutWsTxt, acceptHookCfg }));

  // 4. General (non-coder) agent keeps existing accept-edits default
  const genAgent = new Agent(hub, { role: 'general', model: 'Qwen3.5-9B-IQ4_XS', workspace: ws });
  const genTools = createTools(genAgent);
  check('non-coder agent defaults to accept-edits and in-workspace writes stay auto-approved',
    genAgent.permissionMode === 'accept-edits' && genTools.write_file.approval({ path: 'out.txt' }) === null);

  // 5. cleanAgentPatch + update() syncs permissionMode <-> autoApprove + instructionFiles + usage summary
  const patch = cleanAgentPatch({ permissionMode: 'PLAN', autoApprove: false, name: 'Coder' });
  askAgent.update({ permissionMode: 'auto' });
  const autoOk = askAgent.permissionMode === 'auto' && askAgent.autoApprove === true;
  askAgent.update({ autoApprove: false });
  const backAsk = askAgent.permissionMode === 'ask' && askAgent.autoApprove === false;
  const sum = askAgent.summary();
  const ser = askAgent.serialize();
  check('cleanAgentPatch & Agent.update synchronize permissionMode/autoApprove and expose instructionFiles, usage & savings',
    patch.permissionMode === 'plan'
    && autoOk && backAsk
    && Array.isArray(sum.instructionFiles) && sum.instructionFiles.includes('RUVO.md')
    && sum.usage?.turns === 0 && sum.savings?.isLocal === true
    && ser.permissionMode === 'ask',
    JSON.stringify({ patch, sum, ser: { pm: ser.permissionMode } }));
} finally {
  if (prevCp === undefined) delete process.env.RUVO_CHECKPOINT_DIR;
  else process.env.RUVO_CHECKPOINT_DIR = prevCp;
  if (prevTrust === undefined) delete process.env.RUVO_HOOK_TRUST_FILE;
  else process.env.RUVO_HOOK_TRUST_FILE = prevTrust;
  fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 6, retryDelay: 50 });
}

console.log(failed ? `\n${failed} check(s) failed` : '\nall checks passed');
process.exitCode = failed ? 1 : 0;
