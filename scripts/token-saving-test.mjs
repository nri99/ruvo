// Token savings (2026-11-23): 48 cloud steps re-sent 2.9M tokens. (1) Each agent's steps carry a prompt-cache key where
// the provider documents one; a provider that rejects it is asked again without. (2) Old long tool results shrink to
// their facts, in batches (so the cached prefix changes rarely), the newest kept whole, the fact check's copy untouched.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'token-saving-'));
process.env.AGENT_STUDIO_SETTINGS_FILE = path.join(tmp, 'settings.json');
process.env.AGENT_STUDIO_CLOUD_CONSENT_FILE = path.join(tmp, 'consent.json');
process.env.AGENT_STUDIO_CLOUD_KEYS_FILE = path.join(tmp, 'keys.dat');
process.env.AGENT_STUDIO_CHATGPT_AUTH_FILE = path.join(tmp, 'auth.dat');
process.env.AGENT_STUDIO_TRACE_DIR = path.join(tmp, 'traces');
process.env.AGENT_STUDIO_BILLING_FILE = path.join(tmp, 'billing.json');
fs.writeFileSync(process.env.AGENT_STUDIO_SETTINGS_FILE, JSON.stringify({ cloud: { enabled: true } }));
const c = await import('../server/cloud.js');
const { toResponsesRequest } = await import('../server/chatgpt.js');
const { Agent, shortenToolResult } = await import('../server/agent.js');
let failed = 0;
const check = (name, ok, info = '') => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : ' ' + info}`); if (!ok) failed++; };

// (1) Cache keys.
check('ChatGPT: the agent\'s id goes as prompt_cache_key', toResponsesRequest('gpt-6.2-sol', [{ role: 'user', content: 'x' }], [], { cacheKey: 'agent-1' }).prompt_cache_key === 'agent-1');
const sent = [];
let rejectKey = false;
const fetchImpl = async (url, init) => {
  const body = JSON.parse(init.body);
  sent.push({ url: String(url), body, affinity: init.headers['x-session-affinity'] });
  if (rejectKey && body.prompt_cache_key) return new Response('{"error":{"message":"Unrecognized request argument supplied: prompt_cache_key"}}', { status: 400 });
  return new Response('data: {"choices":[{"delta":{"content":"ok"}}]}\n\ndata: [DONE]\n\n', { status: 200 });
};
const env = { K: 'test-key-0123456789abcdef' };
for (const [id, base, model] of [['openai', 'https://api.openai.com/v1', 'gpt-5.5-mini'], ['cloudflare', 'https://api.cloudflare.com/client/v4/accounts/abcdef0123456789abcdef0123456789/ai/v1', '@cf/openai/gpt-oss-120b'], ['google', 'https://generativelanguage.googleapis.com/v1beta/openai', 'gemini-4-hydrogen']]) {
  c.setProvider(id, { name: id, baseUrl: base, keyEnv: 'K', models: [model] });
  c.setConsent(id, true);
}
const ask = (model) => c.chatCloud({ model, messages: [{ role: 'user', content: 'x' }], cacheKey: 'agent-1' }, { fetchImpl, env, waits: [1] });
await ask('cloud:openai/gpt-5.5-mini');
check('OpenAI: prompt_cache_key in the request', sent.at(-1).body.prompt_cache_key === 'agent-1');
await ask('cloud:cloudflare/@cf/openai/gpt-oss-120b');
check('Cloudflare: an x-session-affinity header, nothing extra in the body', sent.at(-1).affinity === 'ses-agent-1' && !('prompt_cache_key' in sent.at(-1).body));
await ask('cloud:google/gemini-4-hydrogen');
check('Google (caches on its own; rejects unknown fields): nothing extra', !('prompt_cache_key' in sent.at(-1).body) && !sent.at(-1).affinity);
rejectKey = true;
const before = sent.length;
const r = await ask('cloud:openai/gpt-5.5-mini');
check('a provider that rejects the key is asked once more without it, and the step works', sent.length - before === 2 && !('prompt_cache_key' in sent.at(-1).body) && r.content === 'ok');

// (2) Old tool results shrink to their facts.
const page = (i) => `Hotels in Sacramento, CA, result ${i}\nCOUNTS: OFFERS=40\n${Array.from({ length: 120 }, (_, k) => k % 10 === 0 ? `${k}. Hotel ${k}: $${100 + k} total, 8.${k % 10} rating, https://www.booking.com/hotel/${k}` : `filler words about amenities and the neighbourhood ${k} lorem ipsum dolor sit amet`).join('\n')}`;
const short = shortenToolResult(page(1));
check('a long result keeps its start, its fact lines (prices, links) and says it was shortened', short.length < page(1).length / 2 && /COUNTS: OFFERS=40/.test(short) && /Hotel 110: \$210 total.*booking\.com\/hotel\/110/.test(short) && !/filler words about amenities and the neighbourhood 115/.test(short) && /Shortened by Ruvo/.test(short), `${short.length} of ${page(1).length}`);
check('a short result is left as it is', shortenToolResult('Flights: $487') === 'Flights: $487');
const hub = { broadcast() {}, save() {}, push() {}, agents: new Map() };
const ag = new Agent(hub, { name: 'Token test', model: 'x', workspace: fs.mkdtempSync(path.join(tmp, 'ws-')) });
ag.evidence = [];
ag.messages = [{ role: 'user', content: 'find hotels' }];
for (let i = 0; i < 8; i++) { ag.messages.push({ role: 'assistant', content: '', tool_calls: [{ id: `c${i}`, function: { name: 'deal_search', arguments: {} } }] }, { role: 'tool', content: page(i) }); ag.evidence.push(page(i)); }
check('below the batch size nothing changes (the cache is kept)', ag.shrinkOldToolResults() === 0);
for (let i = 8; i < 24; i++) { ag.messages.push({ role: 'assistant', content: '', tool_calls: [{ id: `c${i}`, function: { name: 'deal_search', arguments: {} } }] }, { role: 'tool', content: page(i) }); ag.evidence.push(page(i)); }
const saved = ag.shrinkOldToolResults();
const tools = ag.messages.filter((m) => m.role === 'tool');
check('a full batch shrinks all the old results at once; the 6 newest stay whole', saved > 24000 && tools.slice(0, -6).every((m) => m.shortened) && tools.slice(-6).every((m) => !m.shortened && m.content === page(tools.indexOf(m))), String(saved));
check('the fact check\'s own copy is untouched', ag.evidence.every((e, i) => e === page(i)));
check('shrinking twice changes nothing more', ag.shrinkOldToolResults() === 0);
// A follow-up request in the same chat keeps what was read before as fact-check sources (newest 150).
const { carryEvidence } = await import('../server/agent.js');
const prior = Array.from({ length: 200 }, (_, i) => `deal_search {}\n$${i} round trip, leaves 1:45 PM`);
const carried = carryEvidence(prior);
check('a follow-up keeps the earlier sources (the newest 150); a new chat starts empty', carried.length === 150 && carried[0] === prior[50] && carried.at(-1) === prior[199] && carryEvidence(undefined).length === 0);
const ag2 = new Agent(hub, { name: 'Follow-up test', model: 'x', workspace: fs.mkdtempSync(path.join(tmp, 'ws-')) });
ag2.evidence = ['deal_search {}\n2. $361 round trip — Delta, 1 stop, leaves 1:45 PM Saturday, October 2, arrives 6:10 PM, total for 2 travelers: $722 total'];
const flagged = (txt) => ag2.factClaims(txt).map((c) => c.value).join(' ');
check('a fare and time read earlier in the chat aren\'t called unsourced', !/\$722|1:45/.test(flagged('Nothing beat the **$722** round trip for two (Delta, leaves 1:45 PM on October 2).')), flagged('Nothing beat the **$722** round trip for two (Delta, leaves 1:45 PM on October 2).'));

// Oversized latest-turn parallel tool results (e.g., 4x 10K deal_search results) must still fit the context window.
const ag3 = new Agent(hub, { name: 'Parallel overflow test', model: 'x', workspace: fs.mkdtempSync(path.join(tmp, 'ws-')) });
ag3.charsPerToken = 3.5;
const bigDeal = (idx) => `Searched 8 combinations, cheapest shown $${300 + idx}\n1. PNS -> CITY${idx}, 2027-01-05 to 2027-01-07: cheapest shown $${300 + idx}\n`
  + Array.from({ length: 120 }, (_, k) => `Option ${k}: Airline ${idx} $${400 + k} https://flights.example.test/${idx}/${k} extra itinerary filler text`).join('\n');
const fullDeals = [0, 1, 2, 3].map((i) => bigDeal(i).slice(0, 10000));
ag3.messages = [
  { role: 'user', content: 'Find the cheapest travel deals for 2027 from PNS.' },
  {
    role: 'assistant',
    content: '',
    tool_calls: [0, 1, 2, 3].map((i) => ({ id: `d${i}`, function: { name: 'deal_search', arguments: { to: `CITY${i}` } } })),
  },
  ...fullDeals.map((content, i) => ({ role: 'tool', tool_name: 'deal_search', tool_call_id: `d${i}`, content })),
];
ag3.evidence = [...fullDeals];
const testCtx = 16384;
const testOverhead = 20000;
const testBudget = (testCtx - 4096) * ag3.charsPerToken - testOverhead;
ag3.shrink(testCtx, testOverhead, 0.85);
check('shrink trims oversized latest-turn parallel tool results to fit context budget while keeping facts & full evidence',
  ag3.historyChars() <= testBudget * 0.92
  && ag3.messages.filter((m) => m.role === 'tool').every((m) => /cheapest shown \$30\d/.test(m.content))
  && ag3.evidence.every((e, i) => e === fullDeals[i]),
  `historyChars=${ag3.historyChars()} budget=${testBudget}`);

fs.rmSync(tmp, { recursive: true, force: true });
console.log(failed ? `\n${failed} check(s) failed` : '\nall checks passed');
process.exitCode = failed ? 1 : 0;

// Cloud agents keep history under a budget (2026-11-23: ~48K tokens a step drained the ChatGPT plan).
{ const { CLOUD_CTX, isDeterministicCleanTurn, isVerifiedCoderTurn } = await import('../server/agent.js'); const { compactCommandOutput } = await import('../server/modeltext.js'); const src = fs.readFileSync(new URL('../server/agent.js', import.meta.url), 'utf8'); const ok = CLOUD_CTX > 0 && CLOUD_CTX <= 64000 && /workingCtx\(\), historyBudget\)/.test(src) && /effort: this\.effort \|\| 'medium'/.test(src); console.log(ok ? 'ok   cloud history budget is used and Auto stays on one level per task' : 'FAIL cloud history budget or steady Auto level missing'); if (!ok) process.exitCode = 1;
  const detOk = isDeterministicCleanTurn([{ role: 'tool', tool_name: 'money', content: 'Net profit: $85.02' }], 'Net profit is $85.02.', 'What is the net profit?') === true
    && isDeterministicCleanTurn([{ role: 'tool', tool_name: 'money', content: 'Error: missing amount' }], 'Error', 'What is the net profit?') === false
    && isDeterministicCleanTurn([{ role: 'tool', tool_name: 'weather', content: 'Sunny 72F' }], 'Sunny', 'Weather today?') === false
    && isDeterministicCleanTurn([{ role: 'tool', tool_name: 'web_search', content: '1. Result' }], 'Answer', 'Find X') === false
    && isDeterministicCleanTurn([{ role: 'tool', tool_name: 'money', content: '12' }], '12', 'What is 15% of 80? And also what day is May 1?') === false
    && isDeterministicCleanTurn([{ role: 'tool', tool_name: 'dates', content: 'Friday' }], 'Friday', 'Check:\n1. Day of week\n2. Holiday') === false;
  console.log(detOk ? 'ok   deterministic clean turns skip redundant review while errors/web turns still review' : 'FAIL isDeterministicCleanTurn'); if (!detOk) process.exitCode = 1;
  const stale = 'Page title\n' + 'a'.repeat(1300) + '\n' + Array.from({ length: 60 }, (_, i) => `[${i + 1}] a "Nav link ${i}" -> https://example.com/${i}`).join('\n') + '\nTotal price: $199.00 https://example.com/deal\nTotal price: $199.00 https://example.com/deal\n';
  const trimmed = shortenToolResult(stale);
  const trimOk = !trimmed.includes('[1] a "Nav link 0"') && (trimmed.match(/Total price: \$199\.00/g) || []).length === 1;
  console.log(trimOk ? 'ok   shortenToolResult strips stale browser refs and deduplicates repeated fact lines' : `FAIL shortenToolResult stale refs (${trimmed})`); if (!trimOk) process.exitCode = 1;

  const logLines = Array.from({ length: 120 }, (_, i) => i === 55 ? `FAIL test #55 assertion mismatch ${'x'.repeat(80)}` : `ok   passing test case number ${i} ${'y'.repeat(60)}`).join('\n') + '\nSummary: 119 passed, 1 failed';
  const folded = compactCommandOutput(logLines, 4000);
  const foldOk = folded.length <= 4000 && folded.includes('lines folded') && folded.includes('FAIL test #55') && folded.includes('Summary: 119 passed, 1 failed');
  console.log(foldOk ? 'ok   compactCommandOutput folds passing noise while keeping FAIL lines and tail summary' : `FAIL compactCommandOutput (${folded.length})`); if (!foldOk) process.exitCode = 1;

  const coderOk = isVerifiedCoderTurn([
    { role: 'assistant', content: '', tool_calls: [{ function: { name: 'edit_file', arguments: { path: 'math.js' } } }] },
    { role: 'tool', tool_name: 'run_command', content: '[exit code 0]\nall passed' },
  ], 'Fixed math.js.') === true
    && isVerifiedCoderTurn([
      { role: 'assistant', content: '', tool_calls: [{ function: { name: 'edit_file', arguments: { path: 'math.js' } } }] },
      { role: 'tool', tool_name: 'run_command', content: '[exit code 1]\nFAIL broken' },
    ], 'Attempted fix.') === false
    && isVerifiedCoderTurn([
      { role: 'assistant', content: '', tool_calls: [{ function: { name: 'edit_file', arguments: { path: 'a.js' } } }, { function: { name: 'edit_file', arguments: { path: 'b.js' } } }, { function: { name: 'edit_file', arguments: { path: 'c.js' } } }] },
      { role: 'tool', tool_name: 'run_command', content: '[exit code 0]\nall passed' },
    ], 'Updated 3 files.') === false;
  console.log(coderOk ? 'ok   isVerifiedCoderTurn skips self-check only for small (1-2 files) exit-0 passing runs' : 'FAIL isVerifiedCoderTurn'); if (!coderOk) process.exitCode = 1;
}
