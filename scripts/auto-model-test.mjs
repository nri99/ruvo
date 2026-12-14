// "Best available" (llm.js auto:best), 2026-11-20: the strongest allowed model at every step, moving on by itself when
// one fails (the travel agent's four dead ends: plan limit, quota, overload, a dropped model). Temp files, stand-in
// provider; nothing reaches the network or the owner's data.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'auto-model-'));
for (const [k, f] of [['SETTINGS_FILE', 'settings.json'], ['CLOUD_CONSENT_FILE', 'consent.json'], ['CLOUD_KEYS_FILE', 'keys.dat'], ['CHATGPT_AUTH_FILE', 'auth.dat'], ['TRACE_DIR', 'traces']]) process.env[`AGENT_STUDIO_${k}`] = path.join(tmp, f);
fs.writeFileSync(process.env.AGENT_STUDIO_SETTINGS_FILE, JSON.stringify({ engine: 'ollama', cloud: { enabled: true } }));
process.env.AUTO_TEST_KEY = 'test-key-1234567890';
// No Ollama here (port 9 refuses), as on a new install or a CI machine: the model list must still work.
process.env.AGENT_STUDIO_OLLAMA_URL = 'http://127.0.0.1:9';
const c = await import('../server/cloud.js');
const llm = await import('../server/llm.js');
const cost = await import('../server/cost.js');
const { startupProblems } = await import('../server/startupcheck.js');
let failed = 0;
const check = (name, ok, info = '') => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : ' ' + info}`); if (!ok) failed++; };
// Order.
const order = llm.autoOrder(['cloud:google/gemma-4-31b-it', 'cloud:google/gemini-flash-lite-latest', 'cloud:google/gemini-3.8-flash', 'cloud:google/gemini-4-hydrogen', 'cloud:chatgpt/gpt-6.2-sol', 'cloud:chatgpt/gpt-5.6-luna'], { cooldown: new Map() });
check('order: the ChatGPT plan first (its catalog order), then the newest generation, small/special models last', JSON.stringify(order) === JSON.stringify(['cloud:chatgpt/gpt-6.2-sol', 'cloud:chatgpt/gpt-5.6-luna', 'cloud:google/gemini-4-hydrogen', 'cloud:google/gemini-3.8-flash', 'cloud:google/gemma-4-31b-it', 'cloud:google/gemini-flash-lite-latest']), JSON.stringify(order));
check('order: a model sitting out is skipped', !llm.autoOrder(['cloud:a/x-4', 'cloud:a/y-3'], { cooldown: new Map([['cloud:a/x-4', Date.now() + 60000]]) }).includes('cloud:a/x-4'));
// Falling back.
c.setProvider('google', { name: 'Google AI Studio', baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai', keyEnv: 'AUTO_TEST_KEY', models: ['gemini-4-carbon', 'gemini-3.8-flash'] });
c.setConsent('google', true);
const asked = [];
globalThis.fetch = async (url, init) => {
  const model = JSON.parse(init.body).model;
  asked.push(model);
  if (model === 'gemini-4-carbon') return new Response('[{"error":{"code":429,"message":"You exceeded your current quota, please check your plan and billing details."}}]', { status: 429 });
  return new Response('data: {"choices":[{"delta":{"content":"Deals found"}}],"usage":{"prompt_tokens":1000,"completion_tokens":50}}\n\ndata: [DONE]\n\n', { status: 200 });
};
check('Best available is offered while a cloud model can run', (await llm.listModels()).some((m) => m.name === 'auto:best'));
const statuses = [];
const res = await llm.chat({ model: 'auto:best', buildMessages: () => [{ role: 'user', content: 'find deals' }], onStatus: (s) => s && statuses.push(s) });
check('the strongest model hit its quota: the task carries on with the next one', res.content === 'Deals found' && res.model === 'cloud:google/gemini-3.8-flash' && JSON.stringify(asked) === '["gemini-4-carbon","gemini-3.8-flash"]', JSON.stringify({ asked, model: res.model }));
check('...saying so', statuses.some((s) => /gemini-4-carbon can't run right now .*switching to gemini-3\.8-flash/.test(s)), JSON.stringify(statuses));
check('...and each step records which model ran it (for cost)', res.stats.model === 'cloud:google/gemini-3.8-flash');
asked.length = 0;
await llm.chat({ model: 'auto:best', buildMessages: () => [{ role: 'user', content: 'next step' }] });
check('the next step doesn\'t retry the model that ran out of quota', JSON.stringify(asked) === '["gemini-3.8-flash"]', JSON.stringify(asked));
check('no local reviewer for Best available (it runs on cloud models)', llm.reviewModelFor('auto:best') === 'auto:best');
// Cost of a mixed task: each step at its own model's price; ChatGPT steps are in the plan.
cost.setPrice('cloud:google/gemini-3.8-flash', { in: 0.3, out: 2.5 });
const tr = { model: 'auto:best', events: [{ type: 'assistant', tokens: { in: 1000000, out: 0, model: 'cloud:chatgpt/gpt-6.2-sol' } }, { type: 'assistant', tokens: { in: 1000000, out: 100000, model: 'cloud:google/gemini-3.8-flash' } }] };
check('cost: $0.30 + $0.25 for the Gemini step, nothing for the ChatGPT step = $0.55', cost.taskCost(tr).usd === 0.55, JSON.stringify(cost.taskCost(tr)));
// An agent on Best available is never flagged as on a missing model (cloud may be off for a while).
check('startup check: Best available is never "a missing model"', !startupProblems({ models: [{ name: 'Qwen3.5-9B' }], agents: [{ id: 'a', name: 'Travel agent', model: 'auto:best' }] }).some((p) => p.area === 'models'));

// ChatGPT plan limit switches straight to the next consented model (skipping other ChatGPT models and unconsented providers).
c.setChatGPTStatusForTests(() => ({ signedIn: true, planEnabled: true, models: [{ slug: 'gpt-6.2-sol', name: 'GPT-6.2-Sol' }, { slug: 'gpt-6.1-terra', name: 'GPT-6.1-Terra' }] }));
c.setConsent('chatgpt', true);
c.setProvider('openai', { name: 'OpenAI', baseUrl: 'https://api.openai.com/v1', keyEnv: 'AUTO_TEST_KEY', models: ['gpt-6-pro'] });
c.setConsent('openai', false);
const { protect, PLAN_SCOPE } = await import('../server/chatgpt.js');
fs.writeFileSync(process.env.AGENT_STUDIO_CHATGPT_AUTH_FILE, protect(JSON.stringify({ access_token: 'fake-gpt-token', refresh_token: 'fake-rt', expires_at: Date.now() + 3600000, scopes: [PLAN_SCOPE] })));
const gptCalls = [];
const gptStatuses = [];
let unconsentedCalled = false;
globalThis.fetch = async (url, init) => {
  const u = String(url);
  const model = JSON.parse(init?.body || '{}').model;
  gptCalls.push(model);
  if (u.includes('api.openai.com/v1/chat/completions')) { unconsentedCalled = true; throw new Error('unconsented provider called'); }
  if (u.includes('/responses')) return new Response('{"error":{"code":"usage_limit_reached","message":"The usage limit has been reached"}}', { status: 429 });
  return new Response('data: {"choices":[{"delta":{"content":"Switched cleanly"}}],"usage":{"prompt_tokens":100,"completion_tokens":10}}\n\ndata: [DONE]\n\n', { status: 200 });
};
const gptRes = await llm.chat({ model: 'auto:best', buildMessages: () => [{ role: 'user', content: 'test' }], onStatus: (s) => s && gptStatuses.push(s) });
check('ChatGPT plan limit switches to the next consented model and skips remaining ChatGPT models + unconsented providers',
  gptRes.content === 'Switched cleanly'
  && gptRes.model === 'cloud:google/gemini-3.8-flash'
  && !unconsentedCalled
  && JSON.stringify(gptCalls) === '["gpt-6.2-sol","gemini-3.8-flash"]'
  && gptStatuses.some((s) => /gpt-6\.2-sol can't run right now .*switching to gemini-3\.8-flash/.test(s)),
  JSON.stringify({ gptCalls, gptStatuses, unconsentedCalled, model: gptRes.model }));

// Hybrid workhorse vs escalate ordering, task-sticky failover, and role-aware local fallback.
{
  llm.clearAutoCooldown();
  llm.clearAutoSticky();
  const wh = llm.autoWorkhorseOrder(['cloud:chatgpt/gpt-6.2-sol', 'cloud:chatgpt/gpt-6.1-terra', 'cloud:google/gemini-4-hydrogen', 'cloud:google/gemini-3.8-flash', 'cloud:google/gemma-4-31b-it']);
  check('workhorse order promotes gpt-6.1-terra over gpt-6.2-sol within ChatGPT tier while keeping WEAK last',
    wh[0] === 'cloud:chatgpt/gpt-6.1-terra' && wh[1] === 'cloud:chatgpt/gpt-6.2-sol' && wh.at(-1) === 'cloud:google/gemma-4-31b-it',
    JSON.stringify(wh));

  // Simulate preferWorkhorse vs escalate when both ChatGPT models succeed.
  c.setProvider('google', { name: 'Google AI Studio', baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai', keyEnv: 'AUTO_TEST_KEY', models: [] });
  c.setConsent('google', false);
  const picked = [];
  globalThis.fetch = async (url, init) => {
    const u = String(url);
    if (u.includes('/api/tags')) return new Response(JSON.stringify({ models: [] }), { status: 200 });
    const model = JSON.parse(init?.body || '{}').model;
    picked.push(model);
    if (u.includes('/responses')) {
      return new Response('data: {"type":"response.output_text.delta","delta":"ok"}\n\ndata: {"type":"response.completed","response":{"usage":{"input_tokens":10,"output_tokens":2}}}\n\n', { status: 200 });
    }
    return new Response('data: {"choices":[{"delta":{"content":"ok"}}]}\n\ndata: [DONE]\n\n', { status: 200 });
  };
  await llm.chat({ model: 'auto:best', role: 'coder', cacheKey: 'task-1', preferWorkhorse: true, buildMessages: () => [{ role: 'user', content: 'hi' }] });
  await llm.chat({ model: 'auto:best', role: 'coder', cacheKey: 'task-1', preferWorkhorse: true, escalate: true, buildMessages: () => [{ role: 'user', content: 'stuck' }] });
  check('preferWorkhorse picks gpt-6.1-terra and escalate promotes gpt-6.2-sol',
    picked[0] === 'gpt-6.1-terra' && picked[1] === 'gpt-6.2-sol',
    JSON.stringify(picked));

  // Role-aware local fallback: coder falls back to tiers.coder before tiers.everyday, and failover stays task-sticky.
  check('autoFallbackLocals orders role tier before everyday tier',
    JSON.stringify(llm.autoFallbackLocals('coder', 'other-local', { everyday: 'local-9b', coder: 'local-35b' })) === '["local-35b","local-9b","other-local"]'
    && JSON.stringify(llm.autoFallbackLocals('general', 'other-local', { everyday: 'local-9b', coder: 'local-35b' })) === '["local-9b","other-local"]');

  llm.clearAutoCooldown();
  llm.clearAutoSticky();
  const prevTiers = llm.settings.tiers;
  llm.settings.tiers = { everyday: 'local-9b', coder: 'local-35b' };
  c.setChatGPTStatusForTests(() => ({ signedIn: false, planEnabled: false, models: [] }));
  c.setProvider('google', { name: 'Google AI Studio', baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai', keyEnv: 'AUTO_TEST_KEY', models: ['gemini-4-x', 'gemini-3.8-x'] });
  c.setConsent('google', true);
  const stepCalls = [];
  const fbStatuses = [];
  let failPrimary = true;
  globalThis.fetch = async (url, init) => {
    const u = String(url);
    const body = JSON.parse(init?.body || '{}');
    if (u.includes('googleapis')) {
      stepCalls.push(body.model);
      if (body.model === 'gemini-4-x' && failPrimary) return new Response('[{"error":{"code":429,"message":"You exceeded your current quota"}}]', { status: 429 });
      return new Response('data: {"choices":[{"delta":{"content":"fallback ok"}}]}\n\ndata: [DONE]\n\n', { status: 200 });
    }
    return new Response(JSON.stringify({ models: [] }), { status: 200 });
  };
  const fb = await llm.chat({ model: 'auto:best', role: 'coder', cacheKey: 'task-fb', onStatus: (s) => s && fbStatuses.push(s), buildMessages: () => [{ role: 'user', content: 'code' }] });
  // Simulate primary's cooldown expiring: sticky task MUST stay on gemini-3.8-x instead of jumping back mid-task!
  llm.clearAutoCooldown();
  failPrimary = false;
  const stickyNext = await llm.chat({ model: 'auto:best', role: 'coder', cacheKey: 'task-fb', buildMessages: () => [{ role: 'user', content: 'next' }] });
  llm.settings.tiers = prevTiers;
  check('task-sticky failover stays on active healthy model even after primary cooldown resets',
    fb.model === 'cloud:google/gemini-3.8-x' && stickyNext.model === 'cloud:google/gemini-3.8-x' && JSON.stringify(stepCalls) === '["gemini-4-x","gemini-3.8-x","gemini-3.8-x"]',
    JSON.stringify({ fb: fb.model, stickyNext: stickyNext.model, stepCalls }));

  // Two consecutive busy failures on a provider cool down its remaining models and jump straight to the next provider.
  llm.clearAutoCooldown();
  llm.clearAutoSticky();
  c.setProvider('google', { name: 'Google AI Studio', baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai', keyEnv: 'AUTO_TEST_KEY', models: ['gemini-4-a', 'gemini-3.8-b', 'gemini-3.5-c'] });
  c.setProvider('cloudflare', { name: 'Cloudflare', baseUrl: 'https://api.cloudflare.com/client/v4/accounts/0123456789abcdef0123456789abcdef/ai/v1', keyEnv: 'AUTO_TEST_KEY', models: ['@cf/openai/gpt-oss-120b'] });
  c.setConsent('cloudflare', true);
  const cascade = [];
  globalThis.fetch = async (url, init) => {
    const body = JSON.parse(init?.body || '{}');
    cascade.push(body.model);
    if (String(url).includes('googleapis')) return new Response('{"error":{"code":503,"message":"overloaded"}}', { status: 503 });
    return new Response('data: {"choices":[{"delta":{"content":"cloudflare ok"}}]}\n\ndata: [DONE]\n\n', { status: 200 });
  };
  const cfRes = await llm.chat({ model: 'auto:best', cacheKey: 'fast-fail', retryWaits: [1], buildMessages: () => [{ role: 'user', content: 'go' }] });
  check('2 consecutive busy failures on google skip 3rd google model and jump straight to cloudflare',
    cfRes.model === 'cloud:cloudflare/@cf/openai/gpt-oss-120b' && !cascade.includes('gemini-3.5-c'),
    JSON.stringify({ model: cfRes.model, cascade }));

  // Hung socket (fetch never responds) aborts via per-request timeout and fails over cleanly instead of stalling.
  llm.clearAutoCooldown();
  llm.clearAutoSticky();
  c.setProvider('google', { name: 'Google AI Studio', baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai', keyEnv: 'AUTO_TEST_KEY', models: ['gemini-4-hang'] });
  globalThis.fetch = (url, init) => {
    if (String(url).includes('googleapis')) {
      return new Promise((_, reject) => init?.signal?.addEventListener('abort', () => reject(Object.assign(new Error('Aborted'), { name: 'AbortError' })), { once: true }));
    }
    return Promise.resolve(new Response('data: {"choices":[{"delta":{"content":"recovered from hang"}}]}\n\ndata: [DONE]\n\n', { status: 200 }));
  };
  const hangRes = await llm.chat({ model: 'auto:best', cacheKey: 'hang-test', retryWaits: [1], timeoutMs: 80, buildMessages: () => [{ role: 'user', content: 'hi' }] });
  check('hung cloud socket aborts on per-request timeout and fails over cleanly',
    hangRes.content === 'recovered from hang' && hangRes.model === 'cloud:cloudflare/@cf/openai/gpt-oss-120b',
    JSON.stringify(hangRes));

  // Tools-only models (e.g., OpenRouter scaledown/toolcall:free) are excluded from auto:best and give a clear error on tool-less calls.
  check('isToolsOnlyModel identifies toolcall-only models and leaves normal chat models alone',
    llm.isToolsOnlyModel?.('cloud:openrouter/scaledown/toolcall:free') === true
    && llm.isToolsOnlyModel?.('cloud:google/gemini-4-hydrogen') === false
    && llm.isToolsOnlyModel?.('Qwen3.5-9B-IQ4_XS') === false);
  check('isToolsOnlyError detects OpenRouter tools-only 400 message',
    llm.isToolsOnlyError?.(new Error('OpenRouter error 400: "The toolcall model requires a non-empty \'tools\' array; it can only respond with a tool choice"')) === true
    && llm.isToolsOnlyError?.(new Error('Rate limit exceeded')) === false);
  const filteredOrder = llm.autoOrder(['cloud:openrouter/scaledown/toolcall:free', 'cloud:google/gemini-3.8-flash'], { cooldown: new Map() });
  check('autoOrder skips tools-only models in Best available',
    !filteredOrder.includes('cloud:openrouter/scaledown/toolcall:free') && filteredOrder.includes('cloud:google/gemini-3.8-flash'),
    JSON.stringify(filteredOrder));

  c.setProvider('openrouter', { name: 'OpenRouter', baseUrl: 'https://openrouter.ai/api/v1', keyEnv: 'AUTO_TEST_KEY', models: ['scaledown/toolcall:free'] });
  c.setConsent('openrouter', true);
  let directToolsOnlyErr = null;
  globalThis.fetch = async () => new Response('{"error":{"message":"The toolcall model requires a non-empty \'tools\' array; it can only respond with a tool choice"}}', { status: 400 });
  try {
    await llm.chat({ model: 'cloud:openrouter/scaledown/toolcall:free', buildMessages: () => [{ role: 'user', content: 'hi' }] });
  } catch (e) { directToolsOnlyErr = e; }
  check('chat throws clear tools_only error when a tools-only model is called without tools',
    directToolsOnlyErr?.kind === 'tools_only' && /tool-call-only model/i.test(directToolsOnlyErr?.message || ''),
    String(directToolsOnlyErr?.message || 'no error'));

  // Dynamic tools-only error on an unflagged model name cools it down and fails over in auto:best
  llm.clearAutoCooldown();
  llm.clearAutoSticky();
  c.setProvider('openrouter', { name: 'OpenRouter', baseUrl: 'https://openrouter.ai/api/v1', keyEnv: 'AUTO_TEST_KEY', models: ['vendor/router-9b'] });
  c.setProvider('google', { name: 'Google AI Studio', baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai', keyEnv: 'AUTO_TEST_KEY', models: ['gemini-3.8-flash'] });
  c.setConsent('google', true);
  c.setConsent('cloudflare', false);
  globalThis.fetch = async (url, init) => {
    const body = JSON.parse(init?.body || '{}');
    if (String(url).includes('openrouter.ai') && !body.tools?.length) {
      return new Response('{"error":{"message":"The toolcall model requires a non-empty \'tools\' array; it can only respond with a tool choice"}}', { status: 400 });
    }
    return new Response('data: {"choices":[{"delta":{"content":"fallback from tools-only"}}]}\n\ndata: [DONE]\n\n', { status: 200 });
  };
  const toolsOnlyFailover = await llm.chat({ model: 'auto:best', cacheKey: 'tools-only-auto', retryWaits: [1], buildMessages: () => [{ role: 'user', content: 'hi' }] });
  check('auto:best fails over cleanly when a cloud model rejects tool-less calls as tools-only',
    toolsOnlyFailover.content === 'fallback from tools-only' && toolsOnlyFailover.model === 'cloud:google/gemini-3.8-flash',
    JSON.stringify(toolsOnlyFailover));
}

fs.rmSync(tmp, { recursive: true, force: true });
console.log(failed ? `\n${failed} check(s) failed` : '\nall checks passed');
process.exitCode = failed ? 1 : 0;
