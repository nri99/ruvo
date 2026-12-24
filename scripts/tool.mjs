// Run any Ruvo tool directly, without an agent or the AI model: the same code agents use.
//   node scripts/tool.mjs <tool> '<json args>'          e.g.
//   node scripts/tool.mjs deal_search '{"kind":"hotel","where":"Rio Rancho, New Mexico, United States","checkin":"2027-01-23","checkout":"2027-01-26"}'
//   node scripts/tool.mjs deal_search '{"kind":"rental","where":"Rio Rancho, NM","checkin":"2027-01-23","checkout":"2027-01-26"}'
//   node scripts/tool.mjs deal_search '{"kind":"size","query":"altra","gender":"women","sizes":"7,7.5","width":"wide"}'
//   node scripts/tool.mjs pc_health
//   node scripts/tool.mjs --list                          the tools and their descriptions
//   node scripts/tool.mjs --mcp                           MCP server on stdin/stdout for other AI apps (server/mcp.js;
//                                                         off until the owner turns it on in Settings -> MCP)
//   node scripts/tool.mjs --hook [codex]                  Ruvo's command safety gate as a PreToolUse hook for
//                                                         Claude Code or Codex (server/safety.js hookDecision)
// Tools that need the user's approval (sending, booking, paying, writing outside the workspace) are
// refused here: use the app for those. Uses its own browser profile (isolated), never the Agent profile.
// Made so searches reuse Ruvo's tools instead of one-off scripts (2026-10-24).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const [name, json = '{}'] = process.argv.slice(2);
// Hook mode runs before every shell command another agent makes, so it loads only server/safety.js (no
// browser, no packages: a plain clone works) and always exits 0; an empty answer lets the command run.
if (name === '--hook') {
  const { hookDecision } = await import('../server/safety.js');
  const chunks = [];
  for await (const c of process.stdin) chunks.push(c);
  const out = hookDecision(Buffer.concat(chunks).toString('utf8'), { codex: json === 'codex' });
  if (out) process.stdout.write(JSON.stringify(out) + '\n');
  process.exit(0);
}
const { createTools } = await import('../server/tools.js');
const { AgentBrowser } = await import('../server/browser.js');
// MCP mode: stdout carries only protocol messages, so anything a tool prints goes to stderr.
if (name === '--mcp') console.log = console.info = console.warn = console.debug = (...a) => process.stderr.write(a.map(String).join(' ') + '\n');
const workspace = path.join(ROOT, 'workspaces', 'claude');
fs.mkdirSync(workspace, { recursive: true });
const browser = new AgentBrowser({ isolated: true, id: 'tool-cli' });
const agent = {
  id: 'tool-cli', name: 'tool-cli', role: 'general', workspace, browser, messages: [], taskMemo: null,
  currentRequest: () => '', recordFileChange: () => {}, setActivity: () => {}, askUser: async () => '', hub: { broadcast: () => {} },
};
const tools = createTools(agent);
if (name === '--mcp') {
  const { serveStdio } = await import('../server/mcp.js');
  serveStdio(tools);
  process.stdin.on('end', async () => { await Promise.race([browser.close().catch(() => {}), new Promise((r) => setTimeout(r, 5000))]); process.exit(); });
  await new Promise(() => {}); // serves until the app closes stdin
}
// The tool's 15-minute signal only works if the tool checks it: a hard stop in case one never returns.
setTimeout(() => { console.error('Error: the tool ran past 15 minutes and was stopped.'); process.exit(1); }, 15.5 * 60000).unref();
try {
  if (!name || name === '--list') {
    for (const [n, t] of Object.entries(tools)) console.log(`${n}: ${(t.schema?.function?.description || t.schema?.description || '').slice(0, 140)}`);
  } else {
    const tool = tools[name];
    if (!tool) throw new Error(`No tool "${name}". Try --list.`);
    const args = JSON.parse(json);
    // Agents can only use a tool's real input names; by hand a wrong one was skipped without a word ("tip" for "tip_percent": $25
    // each instead of $30, 2026-12-24).
    const known = Object.keys((tool.schema?.function || tool.schema)?.parameters?.properties || {}), wrong = Object.keys(args || {}).filter((k) => known.length && !known.includes(k));
    if (wrong.length) throw new Error(`"${name}" has no input ${wrong.map((k) => `"${k}"`).join(', ')}. It takes: ${known.join(', ')}.`);
    const reason = tool.approval ? await tool.approval(args) : null;
    if (reason) throw new Error(`"${name}" needs the user's approval (${reason}); use the app.`);
    const out = await tool.run(args, { signal: AbortSignal.timeout(15 * 60000) });
    console.log(typeof out === 'string' ? out : out?.text ?? JSON.stringify(out, null, 2));
  }
} catch (e) { console.error(`Error: ${e.message}`); process.exitCode = 1; } finally {
  // The answer is out: close the browser, but don't wait on it. Hotel searches printed their results
  // and then never exited (open browser handles), so callers waited 10+ minutes (2026-10-24).
  await Promise.race([browser.close().catch(() => {}), new Promise((r) => setTimeout(r, 10000))]);
  // A forced process.exit() right after a web request crashed Node on Windows once the answer was printed
  // ("Assertion failed: !(handle->flags & UV_HANDLE_CLOSING)", exit code 3221226505), so a correct weather or lookup
  // result looked like a failure to anything checking the exit code (2026-11-19). Let the process end on its own;
  // A module timer and a pipe keep it open, so after closing fetch's sockets and giving them a moment to finish
  // closing, exit (the crash came from exiting while they were still closing).
  await Promise.race([globalThis[Symbol.for('undici.globalDispatcher.1')]?.destroy?.().catch(() => {}), new Promise((r) => setTimeout(r, 2000))]);
  setTimeout(() => process.exit(), 250);
}
