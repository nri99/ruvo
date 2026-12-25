// A sweep of the whole page (2026-11-20, the owner: "fix any bugs in the UI"): the real page with a stand-in server, at
// phone and desktop size; every dialog opened, every panel tab shown, an agent with each kind of event. Fails on any
// page error, and on anything wider than the screen (sideways scrolling).
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PUB = path.join(ROOT, 'public');
const { chromium, devices } = createRequire(import.meta.url)('playwright');
let failed = 0;
const check = (name, ok, info = '') => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : ' ' + info}`); if (!ok) failed++; };
const browser = await chromium.launch({ headless: true });
for (const [label, opts] of [['phone', devices['iPhone 13']], ['desktop', { viewport: { width: 1366, height: 860 } }]]) {
  const ctx = await browser.newContext(opts);
  await ctx.route('https://agent.example.test/**', (route) => {
    const p = new URL(route.request().url()).pathname;
    if (p === '/vendor/marked.js') return route.fulfill({ status: 200, contentType: 'text/javascript', body: 'export const marked = { parse: (s) => String(s), use() {}, setOptions() {} };' });
    if (p === '/vendor/purify.js') return route.fulfill({ status: 200, contentType: 'text/javascript', body: 'export default { sanitize: (s) => String(s), addHook() {} };' });
    const file = path.join(PUB, p === '/' ? 'index.html' : p);
    if (!fs.existsSync(file)) return route.fulfill({ status: 404, body: '' });
    route.fulfill({ status: 200, body: fs.readFileSync(file), contentType: file.endsWith('.js') ? 'text/javascript' : file.endsWith('.css') ? 'text/css' : 'text/html' });
  });
  await ctx.addInitScript(() => {
    const now = Date.now();
    const models = [{ name: 'auto:best', tools: true, source: 'auto', ready: true }, { name: 'Qwen3.5-9B-IQ4_XS', tools: true, thinking: true, source: 'file' }, { name: 'cloud:chatgpt/gpt-6.2-sol', tools: true, source: 'cloud', provider: 'ChatGPT', label: 'GPT-6.2-Sol', ready: true, efforts: ['low', 'medium', 'high'], billing: { tag: 'plan', why: 'ChatGPT plan' } }];
    const long = 'https://www.example.com/a/very/long/link/that/should/wrap/instead/of/pushing/the/page/sideways/' + 'x'.repeat(120);
    const agent = { id: 'a1', name: 'Travel agent with a fairly long name', model: 'auto:best', role: 'general', status: 'idle', workspace: 'C:\\Users\\you\\dev\\agent-studio\\workspaces\\travel-agent-with-a-long-folder-name', createdAt: now, updatedAt: now, plan: [{ step: 'Search flights', status: 'done' }], files: [], events: [
      { id: 'e1', ts: now - 9000, type: 'user', content: `Find deals ${long}` },
      { id: 'e2', ts: now - 8000, type: 'tool', name: 'deal_search', status: 'done', args: { from: 'BNA', to: 'SFO' }, result: `Flights ${long}` },
      { id: 'e3', ts: now - 7000, type: 'notice', content: 'Fact check: 1 value sent back', details: long },
      { id: 'e4', ts: now - 6000, type: 'assistant', content: `Here: ${long}`, stats: { model: 'cloud:chatgpt/gpt-6.2-sol', outputTokens: 50, tokensPerSec: 40 }, memoryUsed: [{ text: `A memory line ${long}`, note: 'About me' }] },
      { id: 'e5', ts: now - 5000, type: 'question', question: 'Which date?', options: ['Dec 4', 'Dec 11'] },
      ...Array.from({ length: 30 }, (_, i) => ({ id: `f${i}`, ts: now - 4500 + i, type: 'user', content: `Earlier message ${i}` })),
      { id: 'e6', ts: now - 4000, type: 'error', content: `Google AI Studio error: ${long}` },
    ] };
    class FakeWS {
      constructor() { window.__ws = this; this.readyState = 1; setTimeout(() => { this.onopen?.({}); this._recv({ type: 'init', agents: [agent], models, roles: [{ id: 'general', name: 'General', description: 'Every tool.' }], settings: {}, version: '0.29.0' }); this._recv({ type: 'agent_full', agent }); }, 50); }
      _recv(m) { this.onmessage?.({ data: JSON.stringify(m) }); }
      send(raw) {
        const m = JSON.parse(raw); (window.__sent ||= []).push(m);
        if (m.type === 'cloud_status') setTimeout(() => this._recv({ type: 'cloud_status', enabled: true, chatgpt: { signedIn: true, planEnabled: true, models: [{ slug: 'gpt-6.2-sol', name: 'GPT-6.2-Sol' }], consent: { granted: true } }, presets: [{ id: 'cloudflare', name: 'Cloudflare Workers AI (zero data retention)', needs: 'accountId' }, { id: 'groq', name: 'Groq' }, { id: 'openai', name: 'OpenAI (API key)' }], providers: [{ id: 'google', name: 'Google AI Studio', keyEnv: 'GEMINI_API_KEY', keySet: true, keySaved: true, models: ['gemini-4-hydrogen'], consent: { granted: true, at: new Date().toISOString() }, keyUrl: 'https://aistudio.google.com/apikey', termsUrl: 'https://ai.google.dev/terms', privacyNote: 'A note.' }], prices: {}, spend: 1.5, cap: 0, pricedModels: [{ name: 'cloud:google/gemini-4-hydrogen', findable: true }] }), 10);
        if (m.type === 'health_status') setTimeout(() => this._recv({ type: 'health_status', startup: { ok: false, problems: [`1 agent uses ${long}`] }, fixes: [{ kind: 'switch_agents', label: 'Switch it to Best available', ids: ['a1'], names: ['Travel agent'], model: 'x', about: 'startup' }], autopilot: { state: 'paused', text: 'Paused.' }, intelligence: { verdict: 'About the same.' }, feedback: [], errors: [{ ts: new Date().toISOString(), level: 'error', area: 'x', message: long }] }), 10);
      }
      close() {}
    }
    window.WebSocket = FakeWS;
    window.fetch = async () => ({ status: 200, headers: { get: () => 'v1' }, json: async () => ({}) });
  });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const wide = async (where) => {
    const w = await page.evaluate(() => {
      const vw = document.documentElement.clientWidth;
      const out = [];
      if (document.documentElement.scrollWidth > vw + 1) out.push(`page ${document.documentElement.scrollWidth}>${vw}`);
      for (const d of document.querySelectorAll('dialog[open]')) if (d.scrollWidth > d.clientWidth + 1) out.push(`${d.id} ${d.scrollWidth}>${d.clientWidth}`);
      return out;
    });
    check(`${label}: nothing wider than the screen (${where})`, !w.length, w.join('; '));
  };
  await page.goto('https://agent.example.test/', { waitUntil: 'load' });
  await page.waitForTimeout(500);
  await wide('agent list');
  await page.click('.agent-item');
  await page.waitForTimeout(300);
  await wide('chat with every kind of event');
  // Opening a chat shows its newest message.
  const atEnd = await page.evaluate(() => { const tl = document.getElementById('timeline'); return tl.scrollHeight > tl.clientHeight + 50 && tl.scrollHeight - tl.scrollTop - tl.clientHeight < 5; });
  check(`${label}: opening a chat scrolls to the newest message`, atEnd);
  if (label === 'phone') { await page.click('#m-settings'); await page.waitForTimeout(150); await wide('agent settings'); await page.click('#m-settings').catch(() => {}); }
  for (const tab of await page.$$eval('[data-tab]', (t) => t.map((x) => x.dataset.tab))) {
    await page.evaluate((t) => document.querySelector(`[data-tab="${t}"]`)?.click(), tab);
    await page.waitForTimeout(80);
  }
  await wide('panel tabs');
  for (const id of await page.$$eval('dialog', (d) => d.map((x) => x.id))) {
    if (id === 'settings-dialog') await page.evaluate(() => document.getElementById('settings-btn').click());
    else await page.evaluate((i) => document.getElementById(i).showModal(), id);
    await page.waitForTimeout(200);
    await wide(`dialog ${id}`);
    await page.evaluate((i) => document.getElementById(i).close(), id);
  }
  // The model and its level sit under the message box, as in Claude Code.
  const under = await page.evaluate(() => document.getElementById('agent-model-chip').getBoundingClientRect().top >= document.getElementById('composer').getBoundingClientRect().bottom - 1);
  check(`${label}: the model chip sits under the message box`, under);
  // The model menu: models with thinking levels open Low / Medium / High; picking one sends the model and the level.
  await page.click('#agent-model-chip');
  await page.waitForTimeout(150);
  const menuOk = await page.isVisible('#model-menu') && (await page.$$eval('#model-menu .mm-row', (r) => r.length)) >= 3;
  await page.click('#model-menu [data-levels="cloud:chatgpt/gpt-6.2-sol"]');
  await page.waitForTimeout(100);
  await wide('model menu with levels open');
  const levelsShown = await page.isVisible('#model-menu .mm-levels[data-for="cloud:chatgpt/gpt-6.2-sol"]') && /^Auto/.test((await page.textContent('#model-menu .mm-levels[data-for="cloud:chatgpt/gpt-6.2-sol"]')).trim());
  await page.click('#model-menu .mm-level[data-model="cloud:chatgpt/gpt-6.2-sol"][data-effort="high"]');
  const upd = await page.evaluate(() => window.__sent.filter((m) => m.type === 'update_agent').at(-1));
  check(`${label}: the model menu opens Low / Medium / High and sends the model with the level`, menuOk && levelsShown && upd?.patch?.model === 'cloud:chatgpt/gpt-6.2-sol' && upd.patch.effort === 'high' && !(await page.isVisible('#model-menu')), JSON.stringify(upd));
  // Cloudflare asks for the account ID before adding (its address carries it).
  await page.evaluate(() => document.getElementById('settings-btn').click());
  await page.waitForTimeout(200);
  await page.evaluate(() => document.querySelector('[data-preset="cloudflare"]').click());
  const askedFirst = await page.isVisible('#preset-account') && !(await page.evaluate(() => window.__sent.some((m) => m.type === 'cloud_add_preset')));
  await page.fill('#preset-account-id', 'abcdef0123456789abcdef0123456789');
  await page.click('#preset-account-add');
  const addMsg = await page.evaluate(() => window.__sent.find((m) => m.type === 'cloud_add_preset'));
  check(`${label}: Cloudflare asks for the account ID, then adds with it`, askedFirst && addMsg?.id === 'cloudflare' && addMsg.accountId === 'abcdef0123456789abcdef0123456789', JSON.stringify(addMsg));
  await page.evaluate(() => document.getElementById('settings-dialog').close());
  // An agent on a model that's gone gets a banner with a way to pick another.
  await page.evaluate(() => window.__ws._recv({ type: 'agent_summary', agent: { id: 'a1', name: 'Travel agent', model: 'cloud:openrouter/nvidia/gone:free', status: 'idle', role: 'general' } }));
  await page.waitForTimeout(150);
  check(`${label}: a model that's gone shows a banner naming it`, await page.isVisible('#model-gone') && /gone:free/.test(await page.textContent('#model-gone-text')));
  // A click while disconnected says so instead of vanishing (a Stop pressed during a restart never arrived).
  await page.evaluate(() => { window.__ws.readyState = 3; document.getElementById('agent-clear').click(); });
  await page.waitForTimeout(150);
  check(`${label}: a click while disconnected says it didn't go through`, /Not connected to Ruvo/.test(await page.evaluate(() => document.body.innerText)));
  check(`${label}: no page errors`, !errors.length, errors.join(' | '));
  await ctx.close();
}
await browser.close();
console.log(failed ? `\n${failed} check(s) failed` : '\nall checks passed');
process.exitCode = failed ? 1 : 0;
