// The app's improvement features on a phone (2026-11-20): the real page with a stand-in server. 1 a thumbs-down with
// what kind of problem; 2 "Used from memory" with a ✕ per line; 3 "Where the time went"; 4 an error card's Try again and
// Switch model; 5 Settings → Health; 6 the model always visible in the header (tapping it opens the picker).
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
  window.__sent = [];
  const models = [{ name: 'Qwen3.5-9B-IQ4_XS', tools: true, source: 'file' }, { name: 'cloud:chatgpt/gpt-6.2-sol', tools: true, source: 'cloud', provider: 'ChatGPT', label: 'GPT-6.2-Sol', ready: true }, { name: 'cloud:google/gemini-4-hydrogen', tools: true, source: 'cloud', provider: 'Google AI Studio', ready: true }];
  const now = Date.now();
  const agent = { id: 'a1', name: 'Travel agent', model: 'cloud:chatgpt/gpt-6.2-sol', role: 'general', status: 'idle', workspace: 'C:\\ws', createdAt: now, updatedAt: now, plan: [], files: [], events: [
    { id: 'e1', ts: now - 9000, type: 'user', content: 'Find me travel deals in northern california' },
    { id: 'e2', ts: now - 5000, type: 'assistant', content: 'From ABQ to SFO: $354 round trip.', memoryUsed: [{ text: 'The user lives in Springfield, Tennessee', note: 'About me' }, { text: 'The user flies from or near Albuquerque', note: 'About me' }] },
    { id: 'e3', ts: now - 1000, type: 'error', content: 'Gemini 4 Argon (Google AI Studio) couldn\'t run: your Google AI Studio plan or key has hit its usage limit or quota.' },
  ] };
  class FakeWS {
    constructor() { window.__ws = this; this.readyState = 1; setTimeout(() => { this.onopen?.({}); this._recv({ type: 'init', agents: [agent], models, roles: [{ id: 'general', name: 'General' }], settings: {} }); this._recv({ type: 'agent_full', agent }); }, 50); }
    _recv(m) { this.onmessage?.({ data: JSON.stringify(m) }); }
    send(raw) {
      const m = JSON.parse(raw); window.__sent.push(m);
      if (m.type === 'task_timeline') setTimeout(() => this._recv({ type: 'task_timeline', agentId: 'a1', eventId: m.eventId, breakdown: { total: 1349, steps: 7, model: 'cloud:chatgpt/gpt-6.2-sol', parts: [{ label: 'The model thinking and writing', secs: 560 }, { label: 'Tool: travel_agent', secs: 477.7 }, { label: 'Expert checks (another model)', secs: 402 }] } }), 20);
      if (m.type === 'health_status') setTimeout(() => this._recv({ type: 'health_status', fixes: [{ kind: 'delete_agents', label: 'Delete these 2 agents', ids: ['x1', 'x2'], names: ['Claude: games', 'Claude: flight'], model: 'Qwen3.8-gone', about: 'startup' }, { kind: 'autopilot_on', label: 'Turn the autopilot on', about: 'autopilot' }, { kind: 'find_prices', label: 'Find prices for 2 cloud models', models: ['cloud:google/gemini-4-hydrogen', 'cloud:google/gemini-4-neon'], about: 'cost' }], startup: { ok: false, problems: ['2 agents use Qwen3.8-gone, which isn\'t available: Claude: games, Claude: flight.'] }, autopilot: { state: 'paused', text: 'Paused: paused 2026-10-30 by the user. Lessons are not re-run and nothing is released until it\'s turned back on.', lastGood: 'v0.28.0', failed: [] }, intelligence: { verdict: 'About the same.', heading: '2026-11-15' }, feedback: [{ kind: 'place', label: 'Wrong place or dates', n: 2 }], errors: [{ ts: new Date().toISOString(), level: 'error', area: 'toast', message: 'Google AI Studio error 429' }] }), 20);
    }
    close() {}
  }
  window.WebSocket = FakeWS;
  window.fetch = async () => ({ status: 200, headers: { get: () => 'v1' }, json: async () => ({}) });
});
const page = await ctx.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
page.on('dialog', (d) => d.accept());
const sent = (type) => page.evaluate((t) => window.__sent.filter((m) => m.type === t), type);
await page.goto('https://agent.example.test/', { waitUntil: 'load' });
await page.waitForTimeout(500);
await page.click('.agent-item');
await page.waitForTimeout(300);
// 6. The model in the header.
check('6: the model is shown next to the agent\'s name on a phone', await page.isVisible('#agent-model-chip') && /GPT-6\.2-Sol \(cloud: ChatGPT\)/.test(await page.textContent('#agent-model-chip')), await page.textContent('#agent-model-chip').catch(() => ''));
await page.click('#agent-model-chip');
await page.waitForTimeout(200);
check('6: tapping it opens the model menu (2026-11-23: replaced the plain picker)', await page.isVisible('#model-menu') && /GPT-6\.2-Sol/.test(await page.textContent('#model-menu')));
await page.keyboard.press('Escape');
await page.click('#m-settings').catch(() => {});
// 1. A thumbs-down with what kind of problem.
await page.click('#ev-e2 [data-rate="down"]');
check('1: thumbs-down shows the kinds of problem', (await page.$$eval('#ev-e2 .rate-kinds [data-kind]', (b) => b.length)) === 5);
await page.click('#ev-e2 [data-kind="place"]');
await page.fill('#ev-e2 .rate-input', 'searched from Albuquerque, I fly from Springfield');
await page.click('#ev-e2 [data-rate-send]');
const rate = (await sent('rate'))[0];
check('1: it sends the kind and the note with the rating', rate?.rating === 'down' && rate.kind === 'place' && /Albuquerque/.test(rate.note), JSON.stringify(rate));
// 2. Used from memory, ✕ a wrong line.
await page.click('#ev-e2 .mem-used summary');
check('2: "Used from memory (2)" lists the task\'s memory lines', /Used from memory \(2\)/.test(await page.textContent('#ev-e2 .mem-used summary')) && (await page.$$eval('#ev-e2 .mem-used li', (l) => l.length)) === 2);
await page.click('#ev-e2 [data-forget="The user flies from or near Albuquerque"]');
const forget = (await sent('memory_forget'))[0];
check('2: ✕ asks, then sends exactly that line to forget', forget?.fact === 'The user flies from or near Albuquerque' && forget.eventId === 'e2', JSON.stringify(forget));
// 3. Where the time went.
await page.click('#ev-e2 [data-timeline]');
await page.waitForTimeout(150);
const box = await page.textContent('#ev-e2 .time-box');
check('3: "Where the time went" shows the total and each part, biggest first', /22 min 29 s/.test(box) && /Tool: travel_agent/.test(box) && box.indexOf('The model thinking') < box.indexOf('Tool: travel_agent') && (await page.$$eval('#ev-e2 .time-row', (r) => r.length)) === 3, box);
// 4. The error card.
check('4: an error shows as a card with Try again and Switch model', await page.isVisible('#ev-e3 .error-card [data-retry]') && await page.isVisible('#ev-e3 [data-switch]'));
check('4: the switch list offers the other ready models, not the current one', JSON.stringify(await page.$$eval('#ev-e3 .err-model option', (o) => o.map((x) => x.value))) === JSON.stringify(['Qwen3.5-9B-IQ4_XS', 'cloud:google/gemini-4-hydrogen']));
await page.selectOption('#ev-e3 .err-model', 'cloud:google/gemini-4-hydrogen');
await page.click('#ev-e3 [data-switch]');
await page.click('#ev-e3 [data-retry]');
check('4: Switch sends the chosen model, Try again sends a retry', (await sent('switch_model_retry'))[0]?.model === 'cloud:google/gemini-4-hydrogen' && (await sent('retry')).length === 1);
// 5. Settings → Health.
await page.evaluate(() => document.getElementById('settings-btn').click());
await page.waitForTimeout(200);
const health = await page.textContent('#health-box');
check('5: Settings opens with Health filled in: paused autopilot, verdict, flagged counts, errors', /Paused/.test(health) && /About the same/.test(health) && /Wrong place or dates 2/.test(health) && /429/.test(health), health.slice(0, 300));
// 5: one-tap fixes, each next to what it fixes.
check('5: each problem has its fix button next to it', await page.isVisible('#health-box [data-fix="0"]') && /Delete these 2 agents/.test(await page.textContent('#health-box')) && /Turn the autopilot on/.test(health) && /Find prices for 2 cloud models/.test(health));
await page.click('#health-box [data-fix="0"]');
await page.click('#health-box [data-fix="2"]');
const fixes = await sent('health_fix');
check('5: a fix asks first where it matters, then sends exactly what to do', JSON.stringify(fixes.map((f) => [f.kind, f.ids || f.models])) === JSON.stringify([['delete_agents', ['x1', 'x2']], ['find_prices', ['cloud:google/gemini-4-hydrogen', 'cloud:google/gemini-4-neon']]]), JSON.stringify(fixes));
await page.click('#health-seen');
check('5: "Mark as seen" hides the errors already looked at', /none new \(1 already seen\)/.test(await page.textContent('#health-box')));
check('no page errors', !errors.length, errors.join('; '));
await browser.close();
console.log(failed ? `\n${failed} check(s) failed` : '\nall checks passed');
process.exitCode = failed ? 1 : 0;
