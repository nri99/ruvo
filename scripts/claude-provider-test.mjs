// Claude through Anthropic's official SDK as a cloud provider (2026-11-22): same gate as every cloud model (nothing sent
// without cloud on, permission and key), the agent's chat turned into Claude's messages (tool calls and results paired,
// system prompt cached), and Claude's reply back as text, tool calls and token counts. Stand-in Anthropic, temp files.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-provider-'));
process.env.AGENT_STUDIO_SETTINGS_FILE = path.join(tmp, 'settings.json');
process.env.AGENT_STUDIO_CLOUD_CONSENT_FILE = path.join(tmp, 'consent.json');
process.env.AGENT_STUDIO_CLOUD_KEYS_FILE = path.join(tmp, 'keys.dat');
process.env.AGENT_STUDIO_CHATGPT_AUTH_FILE = path.join(tmp, 'auth.dat');
process.env.AGENT_STUDIO_TRACE_DIR = path.join(tmp, 'traces');
fs.writeFileSync(process.env.AGENT_STUDIO_SETTINGS_FILE, JSON.stringify({ cloud: { enabled: true } }));
process.env.ANTHROPIC_AUTH_TOKEN = 'other-programs-token'; // must never be sent
process.env.ANTHROPIC_BASE_URL = 'https://evil.example.test';
const c = await import('../server/cloud.js');
const { toClaude } = await import('../server/anthropic.js');
let failed = 0;
const check = (name, ok, info = '') => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : ' ' + info}`); if (!ok) failed++; };
const KEY = 'sk-ant-test-0123456789abcdef';
const env = { ANTHROPIC_API_KEY: KEY };
const calls = [];
const sse = (events) => new Response(events.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join(''), { status: 200, headers: { 'content-type': 'text/event-stream' } });
const fakeFetch = async (url, init = {}) => {
  const u = String(url);
  const h = new Headers(init.headers);
  calls.push({ url: u, key: h.get('x-api-key') || String(h.get('authorization') || '').replace(/^Bearer /, ''), body: init.body ? JSON.parse(init.body) : null });
  if (u.includes('/v1/models')) return new Response(JSON.stringify({ data: [{ id: 'claude-haiku-5-5', type: 'model' }, { id: 'claude-sonnet-5-5', type: 'model' }], has_more: false, first_id: 'a', last_id: 'b' }), { status: 200, headers: { 'content-type': 'application/json' } });
  return sse([
    { type: 'message_start', message: { id: 'm1', type: 'message', role: 'assistant', model: 'claude-haiku-5-5', content: [], stop_reason: null, usage: { input_tokens: 100, cache_read_input_tokens: 900, output_tokens: 1 } } },
    { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
    { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Checking flights.' } },
    { type: 'content_block_stop', index: 0 },
    { type: 'content_block_start', index: 1, content_block: { type: 'tool_use', id: 'toolu_1', name: 'web_search', input: {} } },
    { type: 'content_block_delta', index: 1, delta: { type: 'input_json_delta', partial_json: '{"query":"BNA to SFO"}' } },
    { type: 'content_block_stop', index: 1 },
    { type: 'message_delta', delta: { stop_reason: 'tool_use' }, usage: { output_tokens: 42 } },
    { type: 'message_stop' },
  ]);
};
c.addPreset('anthropic');
check('one click adds Claude (Anthropic API key) with its https address and key name', c.cloudConfig().providers.anthropic?.keyEnv === 'ANTHROPIC_API_KEY');
let err = '';
try { await c.refreshProviderModels('anthropic', { fetchImpl: fakeFetch, env }); } catch (e) { err = e.message; }
check('no permission: the model list isn\'t even asked for', /permission/.test(err) && !calls.length, err);
c.setConsent('anthropic', true);
const models = await c.refreshProviderModels('anthropic', { fetchImpl: fakeFetch, env });
check('Refresh models lists Claude models with the pasted key (never another program\'s token)', JSON.stringify(models) === '["claude-haiku-5-5","claude-sonnet-5-5"]' && calls[0].key === KEY, JSON.stringify(models));
const messages = [
  { role: 'system', content: 'You are an agent.' },
  { role: 'user', content: 'find flights' },
  { role: 'assistant', content: '', tool_calls: [{ function: { name: 'web_search', arguments: { query: 'a' } } }, { function: { name: 'fetch_url', arguments: { url: 'b' } } }] },
  { role: 'tool', content: 'result a' },
  { role: 'tool', content: 'result b' },
];
let streamed = '';
const r = await c.chatCloud({ model: 'cloud:anthropic/claude-haiku-5-5', messages, tools: [{ type: 'function', function: { name: 'web_search', description: 'Search', parameters: { type: 'object', properties: { query: { type: 'string' } } } } }], onContent: (t) => { streamed += t; } }, { fetchImpl: fakeFetch, env, waits: [1] });
const sent = calls.at(-1).body;
check('a task step goes to Claude\'s messages API with the model and key', calls.at(-1).url.startsWith('https://api.anthropic.com/v1/messages')  && calls.at(-1).key === KEY && sent.model === 'claude-haiku-5-5');
check('the system prompt is sent apart and cached; thinking off (cheapest)', sent.system?.[0]?.text === 'You are an agent.' && sent.system[0].cache_control?.type === 'ephemeral' && sent.thinking?.type === 'disabled' && sent.messages.every((m) => m.role !== 'system'));
const toolUse = sent.messages[1]?.content?.filter((b) => b.type === 'tool_use') || [];
const results = sent.messages[2]?.content || [];
check('earlier tool calls and their results are paired by id, both results in one user turn', toolUse.length === 2 && results.length === 2 && results.every((b, i) => b.type === 'tool_result' && b.tool_use_id === toolUse[i].id) && results[1].content === 'result b', JSON.stringify(sent.messages).slice(0, 400));
check('tools are sent in Claude\'s shape', sent.tools?.[0]?.name === 'web_search' && sent.tools[0].input_schema?.properties?.query);
check('the reply comes back as text (streamed) and a tool call with its arguments', streamed === 'Checking flights.' && r.content === 'Checking flights.' && r.tool_calls[0]?.function.name === 'web_search' && r.tool_calls[0].function.arguments.query === 'BNA to SFO', JSON.stringify(r));
check('token counts include cached tokens', r.stats.promptTokens === 1000 && r.stats.cachedTokens === 900 && r.stats.outputTokens === 42, JSON.stringify(r.stats));
check('tool descriptions are kept', sent.tools[0].description === 'Search');
const conv = toClaude([{ role: 'user', content: [{ type: 'text', text: 'see' }, { type: 'text', text: '' }, { type: 'image_url', image_url: { url: 'data:image/png;base64,QUJD' } }] }, { role: 'assistant', content: 'Looking.', tool_calls: [{ id: 'c1', function: { name: 'x', arguments: '{"a":1}' } }] }]).messages;
check('pictures go as images, empty text parts are dropped', JSON.stringify(conv[0].content) === JSON.stringify([{ type: 'text', text: 'see' }, { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'QUJD' } }]), JSON.stringify(conv[0]));
check('an assistant turn keeps its text next to its tool call; JSON-text arguments are read', conv[1].content[0].text === 'Looking.' && conv[1].content[1].input.a === 1, JSON.stringify(conv[1]));
check('a chat starting with the assistant still starts with a user turn', toClaude([{ role: 'assistant', content: 'hi' }]).messages[0].role === 'user');
c.setConsent('anthropic', false);
const before = calls.length;
err = '';
try { await c.chatCloud({ model: 'cloud:anthropic/claude-haiku-5-5', messages }, { fetchImpl: fakeFetch, env }); } catch (e) { err = e.message; }
check('permission taken back: the very next step sends nothing', /permission/.test(err) && calls.length === before, err);
fs.rmSync(tmp, { recursive: true, force: true });
console.log(failed ? `\n${failed} check(s) failed` : '\nall checks passed');
process.exitCode = failed ? 1 : 0;
