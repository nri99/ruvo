// Live progress, cost, compare and What's new on a phone (2026-11-20): the real page with a stand-in server.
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
const ctx = await browser.newContext({ ...devices['iPhone 13'] });
await ctx.route('https://agent.example.test/**', (route) => {
  const p = new URL(route.request().url()).pathname;
  if (p === '/vendor/marked.js') return route.fulfill({ status: 200, contentType: 'text/javascript', body: 'export const marked = { parse: (s) => String(s), use() {}, setOptions() {} };' });
  if (p === '/vendor/purify.js') return route.fulfill({ status: 200, contentType: 'text/javascript', body: 'export default { sanitize: (s) => String(s), addHook() {} };' });
  const file = path.join(PUB, p === '/' ? 'index.html' : p);
  if (!fs.existsSync(file)) return route.fulfill({ status: 404, body: '' });
  route.fulfill({ status: 200, body: fs.readFileSync(file), contentType: file.endsWith('.js') ? 'text/javascript' : file.endsWith('.css') ? 'text/css' : 'text/html' });
});
await ctx.addInitScript(() => {
  localStorage.setItem('seenHead', JSON.stringify('aaaaaaa'));
  window.__sent = [];
  const models = [{ name: 'Qwen3.5-9B-IQ4_XS', tools: true, source: 'file' }, { name: 'cloud:chatgpt/gpt-6.2-sol', tools: true, source: 'cloud', provider: 'ChatGPT', label: 'GPT-6.2-Sol', ready: true }, { name: 'cloud:google/gemini-4-hydrogen', tools: true, source: 'cloud', provider: 'Google AI Studio', ready: true }];
  const now = Date.now();
  const agent = { id: 'a1', name: 'Travel agent', model: 'cloud:chatgpt/gpt-6.2-sol', role: 'general', status: 'running', workspace: 'C:\\ws', createdAt: now, updatedAt: now, plan: [], files: [], events: [
    { id: 'e1', ts: now - 300000, type: 'user', content: 'Find me travel deals in northern california' },
    { id: 'e2', ts: now - 200000, type: 'assistant', content: 'From BNA to SFO: $354 round trip.' },
    { id: 'e3', ts: now - 151000, type: 'user', content: 'now look at october' },
    { id: 'e4', ts: now - 30000, type: 'tool', name: 'travel_agent', status: 'running', args: {} },
  ] };
  window.__agent = agent;
  class FakeWS {
    constructor() { window.__ws = this; this.readyState = 1; setTimeout(() => { this.onopen?.({}); this._recv({ type: 'init', agents: [agent], models, roles: [{ id: 'general', name: 'General' }], settings: {} }); this._recv({ type: 'agent_full', agent }); }, 50); }
    _recv(m) { this.onmessage?.({ data: JSON.stringify(m) }); }
    send(raw) {
      const m = JSON.parse(raw); window.__sent.push(m);
      if (m.type === 'tool_typical') setTimeout(() => this._recv({ type: 'tool_typical', typical: { travel_agent: 249 } }), 10);
      if (m.type === 'whats_new' && m.since === 'aaaaaaa') setTimeout(() => this._recv({ type: 'whats_new', head: 'bbbbbbb', commits: [{ hash: 'bbbbbbb', date: '2026-11-20', subject: 'Model pickers say where each model runs' }, { hash: 'ccccccc', date: '2026-11-20', subject: 'Cloud errors: busy providers are retried' }] }), 10);
      if (m.type === 'task_timeline') setTimeout(() => this._recv({ type: 'task_timeline', agentId: 'a1', eventId: m.eventId, breakdown: { total: 300, steps: 4, model: 'cloud:google/gemini-4-hydrogen', parts: [{ label: 'Tool: travel_agent', secs: 200 }], cost: { usd: 0.675, inTokens: 400000, outTokens: 10000, estimated: false, text: '$0.68' }, thinking: { steps: 2, reported: 2, reasoning: 3200, levels: { high: { steps: 2, reasoning: 3200 } } } } }), 10);
      if (m.type === 'compare_run') setTimeout(() => this._recv({ type: 'compare_ready', pairId: 'b1', request: 'Find me travel deals in northern california', a: { model: 'cloud:chatgpt/gpt-6.2-sol', answer: 'From BNA to SFO: $354 round trip.', seconds: 1068, cost: 'included in your ChatGPT plan' }, b: { model: 'cloud:google/gemini-4-hydrogen', answer: 'From BNA to OAK: $298 round trip.', seconds: 412, cost: '$0.31' } }), 10);
      if (m.type === 'cloud_status') setTimeout(() => this._recv({ type: 'cloud_status', enabled: true, providers: [], presets: [], chatgpt: { signedIn: true, planEnabled: true, models: [], consent: { granted: true } }, prices: { 'cloud:google/gemini-4-hydrogen': { in: 1.5, out: 7.5 } }, spend: 5.25, cap: 20, pricedModels: [{ name: 'cloud:google/gemini-4-hydrogen', findable: true }, { name: 'cloud:openrouter/x/y', findable: false }] }), 10);
    }
    close() {}
  }
  window.WebSocket = FakeWS;
  window.fetch = async () => ({ status: 200, headers: { get: () => 'v1' }, json: async () => ({}) });
});
const page = await ctx.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
const sent = (type) => page.evaluate((t) => window.__sent.filter((m) => m.type === t), type);
await page.goto('https://agent.example.test/', { waitUntil: 'load' });
await page.waitForTimeout(600);
// 6. What's new appears after an update (this browser last saw aaaaaaa).
check('6: What\'s new opens with the changes since this browser last looked', await page.isVisible('#whatsnew-dialog') && (await page.$$eval('#whatsnew-list li', (l) => l.length)) === 2);
await page.click('#whatsnew-list li[data-hash="ccccccc"] [data-broke]');
await page.fill('#whatsnew-list li[data-hash="ccccccc"] .broke-note', 'Gemini now waits too long');
await page.click('#whatsnew-list li[data-hash="ccccccc"] [data-broke-send]');
const reg = (await sent('report_regression'))[0];
check('6: "This broke something" records the change it came from and the note', reg?.hash === 'ccccccc' && /Cloud errors/.test(reg.subject) && /waits too long/.test(reg.note), JSON.stringify(reg));
await page.click('#whatsnew-ok');
check('6: Got it remembers the version, so it isn\'t shown again', (await page.evaluate(() => JSON.parse(localStorage.getItem('seenHead')))) === 'bbbbbbb' && !(await page.isVisible('#whatsnew-dialog')));
await page.click('.agent-item');
await page.waitForTimeout(1300);
// 2. Live progress.
const strip = await page.textContent('#run-text');
check('2: the progress strip shows the step, the tool, its time, its usual time and the total', /^Step 1 · travel_agent · 0:3\d on this step · usually about 4 min 9 s · 2:3\d so far$/.test(strip), strip);
await page.click('#run-finish');
await page.click('#run-stop');
check('2: Wrap up now and Stop send finish and stop for this agent', (await sent('finish'))[0]?.id === 'a1' && (await sent('stop'))[0]?.id === 'a1');
await page.evaluate(() => { window.__agent.status = 'idle'; window.__ws._recv({ type: 'agent_summary', agent: { ...window.__agent } }); });
await page.waitForTimeout(1200);
check('2: the strip goes away when the agent is done', !(await page.isVisible('#run-strip')));
// 3. Cost under an answer.
await page.click('#ev-e2 [data-timeline]');
await page.waitForTimeout(150);
const tbox = await page.textContent('#ev-e2 .time-box');
check('3: Time and cost shows the task\'s cost and tokens', /Cost: \$0\.68/.test(tbox) && /400k tokens in, 10k out/.test(tbox), tbox);
check('Time and cost shows the thinking level sent and the reasoning tokens reported', /Thinking: High on 2 steps, 3,200 reasoning tokens/.test(tbox), tbox);
// 4. Compare on another model.
await page.click('#ev-e2 [data-compare]');
check('4: compare offers the other ready models', JSON.stringify(await page.$$eval('#ev-e2 .cmp-model option', (o) => o.map((x) => x.value))) === JSON.stringify(['Qwen3.5-9B-IQ4_XS', 'cloud:google/gemini-4-hydrogen']));
await page.selectOption('#ev-e2 .cmp-model', 'cloud:google/gemini-4-hydrogen');
await page.click('#ev-e2 [data-compare-run]');
const run = (await sent('compare_run'))[0];
check('4: Run sends the answer and the model to compare with', run?.eventId === 'e2' && run.model === 'cloud:google/gemini-4-hydrogen', JSON.stringify(run));
await page.waitForTimeout(150);
const cmpText = await page.textContent('#compare-dialog');
check('4: both answers side by side, each with its model, time and cost', await page.isVisible('#compare-dialog') && /\$354/.test(cmpText) && /\$298/.test(cmpText) && /included in your ChatGPT plan/.test(cmpText) && /\$0\.31/.test(cmpText), cmpText.slice(0, 300));
await page.click('#compare-dialog [data-pick="b"]');
check('4: the owner\'s pick is sent', JSON.stringify(await sent('compare_pick')) === JSON.stringify([{ type: 'compare_pick', pairId: 'b1', winner: 'b' }]) && !(await page.isVisible('#compare-dialog')));
// 3. Cost in Settings: spending, cap, prices.
await page.evaluate(() => { document.getElementById('settings-dialog').showModal(); window.__ws.send(JSON.stringify({ type: 'cloud_status' })); });
await page.waitForTimeout(200);
const costBox = await page.textContent('#cloud-cost');
check('3: Settings shows this month\'s spending against the cap, folded into one line', /Cost: \$5\.25 this month of your \$20\.00 cap/.test(costBox) && !(await page.isVisible('.cost-row')), costBox.slice(0, 200));
await page.click('#cloud-cost summary');
check('3: each cloud model has its price; Find prices only where a pricing page is known', (await page.inputValue('.cost-row[data-model="cloud:google/gemini-4-hydrogen"] .price-in')) === '1.5' && await page.isVisible('.cost-row[data-model="cloud:google/gemini-4-hydrogen"] .price-find') && !(await page.$('.cost-row[data-model="cloud:openrouter/x/y"] .price-find')));
await page.click('.cost-row[data-model="cloud:google/gemini-4-hydrogen"] .price-find');
await page.fill('.cost-row[data-model="cloud:openrouter/x/y"] .price-in', '0.2');
await page.fill('.cost-row[data-model="cloud:openrouter/x/y"] .price-out', '0.8');
await page.click('.cost-row[data-model="cloud:openrouter/x/y"] .price-save');
await page.fill('#cost-cap', '30');
await page.click('#cost-cap-save');
check('3: Find prices, a typed price and the cap are sent', (await sent('cloud_find_price'))[0]?.model === 'cloud:google/gemini-4-hydrogen' && JSON.stringify((await sent('cloud_set_price'))[0]) === JSON.stringify({ type: 'cloud_set_price', model: 'cloud:openrouter/x/y', in: 0.2, out: 0.8 }) && (await sent('cloud_set_cap'))[0]?.usd === 30);
check('no page errors', !errors.length, errors.join('; '));
await browser.close();
console.log(failed ? `\n${failed} check(s) failed` : '\nall checks passed');
process.exitCode = failed ? 1 : 0;
