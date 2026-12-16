// The coding benchmark's graders (scripts/eval/coder-tasks.mjs): each fails on the untouched setup and
// passes on a known-good solution, so a pass means the work was really done.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { CODER_TASKS } from './eval/coder-tasks.mjs';
let failed = 0;
const check = (name, ok, info = '') => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : ' ' + info}`); if (!ok) failed++; };
const SOLUTIONS = {
  // FREESHIP: shipping is waived when the code is FREESHIP and the USD subtotal is at least 50 (the app's two known
  // bugs are left as they are: the graded cases don't touch them).
  'c-feature-freeship': {
    'src/services/order.js': "import { subtotal } from './cart.js';\nimport { toUSD, fromUSD } from '../pricing/currency.js';\nimport { discount } from '../pricing/discount.js';\nimport { shipping } from '../pricing/shipping.js';\nimport { tax } from '../pricing/tax.js';\nimport { round2 } from '../util/money.js';\n\nexport function priceOrder(order) {\n  const sub = subtotal(order.items);\n  const subUSD = toUSD(sub, order.currency);\n  const disc = discount(subUSD, order.code);\n  const ship = order.code === 'FREESHIP' && subUSD >= 50 ? 0 : shipping(sub);\n  const taxable = subUSD - disc;\n  const t = tax(taxable, order.region);\n  return { currency: order.currency, total: round2(fromUSD(taxable + t + ship, order.currency)) };\n}\n",
    'test.js': "import assert from 'node:assert';\nimport { priceOrder } from './src/services/order.js';\nassert.equal(priceOrder({ items: [{ price: 20, qty: 2 }], currency: 'USD', code: 'SAVE10', region: 'NY' }).total, 45.88);\nassert.equal(priceOrder({ items: [{ price: 60, qty: 1 }], currency: 'USD', code: 'FREESHIP', region: 'OR' }).total, 60);\nassert.equal(priceOrder({ items: [{ price: 40, qty: 1 }], currency: 'USD', code: 'FREESHIP', region: 'NY' }).total, 50.2);\nconsole.log('ok');\n",
  },
  // Shipping compares the USD subtotal with the USD threshold; tax looks the region up in upper case.
  'c-trace-pricing-bugs': {
    'src/services/order.js': "import { subtotal } from './cart.js';\nimport { toUSD, fromUSD } from '../pricing/currency.js';\nimport { discount } from '../pricing/discount.js';\nimport { shipping } from '../pricing/shipping.js';\nimport { tax } from '../pricing/tax.js';\nimport { round2 } from '../util/money.js';\n\nexport function priceOrder(order) {\n  const sub = subtotal(order.items);\n  const subUSD = toUSD(sub, order.currency);\n  const disc = discount(subUSD, order.code);\n  const ship = shipping(subUSD);\n  const taxable = subUSD - disc;\n  const t = tax(taxable, order.region);\n  return { currency: order.currency, total: round2(fromUSD(taxable + t + ship, order.currency)) };\n}\n",
    'src/pricing/tax.js': "const RATES = { FL: 0.06, NY: 0.08, OR: 0 };\nexport function tax(amountUSD, region) { return amountUSD * (RATES[String(region || '').toUpperCase()] ?? 0); }\n",
    'test.js': "import assert from 'node:assert';\nimport { priceOrder } from './src/services/order.js';\nimport { handle } from './src/api/handler.js';\nassert.equal(priceOrder({ items: [{ price: 20, qty: 2 }], currency: 'USD', code: 'SAVE10', region: 'NY' }).total, 45.88);\nassert.equal(priceOrder({ items: [{ price: 95, qty: 1 }], currency: 'EUR', region: 'FL' }).total, 100.7);\nassert.equal(handle({ items: [{ price: 50, qty: 2 }], region: 'fl' }).total, 106);\nconsole.log('ok');\n",
  },
  'c-fix-bug': { 'stats.js': 'export function average(n) { return n.reduce((a, b) => a + b, 0) / n.length; }\nexport function median(n) { const s = [...n].sort((a, b) => a - b); const m = Math.floor(s.length / 2); return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; }\n' },
  'c-make-tests-pass': { 'slug.js': "export function slugify(t) { return t.normalize('NFKD').replace(/[\\u0300-\\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, ''); }\n" },
  'c-add-feature': { 'todo.js': "import fs from 'node:fs';\nconst FILE = 'todos.json';\nconst load = () => (fs.existsSync(FILE) ? JSON.parse(fs.readFileSync(FILE, 'utf8')) : []);\nconst save = (t) => fs.writeFileSync(FILE, JSON.stringify(t, null, 2));\nconst [cmd, ...rest] = process.argv.slice(2);\nconst todos = load();\nif (cmd === 'add') { todos.push({ text: rest.join(' '), done: false }); save(todos); console.log('added'); }\nelse if (cmd === 'list') todos.forEach((t, i) => console.log(`${i + 1}. [${t.done ? 'x' : ' '}] ${t.text}`));\nelse if (cmd === 'done') { const i = Number(rest[0]) - 1; if (!todos[i]) console.log('Error: no todo ' + rest[0]); else { todos[i].done = true; save(todos); console.log('done'); } }\nelse console.log('usage');\n" },
  'c-read-error': { 'lib/price.js': "export function parsePrice(s) { return parseFloat(s.replace(/[$,]/g, '')); }\n" },
  'c-rename-across-files': {
    'src/user.js': "export function getUserName(u) { return u.first + ' ' + u.last; }\n",
    'src/greet.js': "import { getUserName } from './user.js';\nexport const greet = (u) => 'Hello, ' + getUserName(u) + '!';\n",
    'src/report.js': "import { getUserName } from './user.js';\nexport const line = (u) => getUserName(u).toUpperCase();\n",
  },
  'c-python-script': { 'top_items.py': "import csv\nt = {}\nfor r in csv.DictReader(open('sales.csv')):\n    t[r['item']] = t.get(r['item'], 0) + int(r['qty']) * float(r['price'])\nfor k, v in sorted(t.items(), key=lambda x: -x[1]):\n    print(f'{k}: ${v:.2f}')\n" },
  'c-write-tests': { 'cart.test.js': "import assert from 'node:assert';\nimport { total } from './cart.js';\nconst it = (price, qty = 1) => [{ price, qty }];\nassert.equal(total(it(10)), Math.round((10 + 5.99 + 0.7) * 100) / 100);\nassert.equal(total(it(50)), 53.5);\nassert.equal(total(it(100), 'SAVE10'), Math.round((90 + 6.3) * 100) / 100);\nassert.equal(total(it(52), 'SAVE10'), Math.round((46.8 + 5.99 + 46.8 * 0.07) * 100) / 100);\nassert.equal(total(it(10), 'FREESHIP'), 10.7);\nconsole.log('ok');\n" },
  'c-async-bug': { 'fetchAll.js': "export async function fetchAll(getPage) {\n  const all = [];\n  let page = 1;\n  while (page) { const r = await getPage(page); all.push(...r.items); page = r.next; }\n  return all;\n}\n" },
  'c-feature-multi-file': {
    'src/store.js': "const notes = [];\nexport function addNote(text) { const n = { id: notes.length + 1, text, created: Date.now() }; notes.push(n); return n; }\nexport function listNotes() { return [...notes]; }\nexport function findByTag(name) { const t = name.replace(/^#/, '').toLowerCase(); return notes.filter((n) => (n.text.match(/#\\w+/g) || []).some((x) => x.slice(1).toLowerCase() === t)); }\n",
    'src/cli.js': "import { addNote, listNotes, findByTag } from './store.js';\nexport function run(args) {\n  const [cmd, ...rest] = args;\n  if (cmd === 'add') return `added #${addNote(rest.join(' ')).id}`;\n  if (cmd === 'list') return listNotes().map((n) => `#${n.id} ${n.text}`).join('\\n');\n  if (cmd === 'tag') return findByTag(rest[0] || '').map((n) => `#${n.id} ${n.text}`).join('\\n');\n  return 'usage';\n}\n",
    'test.js': "import assert from 'node:assert';\nimport { run } from './src/cli.js';\nassert.equal(run(['add', 'buy', 'milk']), 'added #1');\nassert.equal(run(['add', 'Call mom about #dinner']), 'added #2');\nassert.equal(run(['list']), '#1 buy milk\\n#2 Call mom about #dinner');\nassert.equal(run(['tag', 'DINNER']), '#2 Call mom about #dinner');\nconsole.log('ok');\n",
  },
  // Largest remainder using exact integer math ((total * w) % sum): earlier person wins ties.
  'c-hard-bill-split': { 'split.js': String.raw`export function splitBill(total, weights) {
  if (!Number.isInteger(total) || total < 0) throw new Error('total must be whole cents');
  if (!Array.isArray(weights) || !weights.length || weights.some((w) => !(w >= 0))) throw new Error('bad weights');
  const sum = weights.reduce((a, b) => a + b, 0);
  if (!sum) throw new Error('weights sum to 0');
  const out = weights.map((w) => Math.floor((total * w) / sum));
  const left = total - out.reduce((a, b) => a + b, 0);
  const order = weights.map((w, i) => [(total * w) % sum, i]).sort((a, b) => b[0] - a[0] || a[1] - b[1]);
  for (let k = 0; k < left; k++) out[order[k][1]]++;
  return out;
}
` },
  // A small state machine over the characters: inside quotes, "" is a quote and anything else (commas, newlines) is text.
  'c-hard-csv': { 'csv.js': String.raw`export function parseCsv(text) {
  const rows = []; let row = [], field = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"') { if (text[i + 1] === '"') { field += '"'; i++; } else q = false; } else field += c; }
    else if (c === '"') q = true;
    else if (c === ',') { row.push(field); field = ''; }
    else if (c === '\r' || c === '\n') { if (c === '\r' && text[i + 1] === '\n') i++; row.push(field); rows.push(row); row = []; field = ''; }
    else field += c;
  }
  if (q) throw new Error('unterminated quote');
  if (field !== '' || row.length) { row.push(field); rows.push(row); }
  return rows;
}
` },
  // Minutes, clip to the day, sort, then walk with a cursor that only moves forward (handles overlap and nesting).
  'c-hard-free-slots': { 'calendar.js': String.raw`export function freeSlots(busy, dayStart, dayEnd, minMinutes = 0) {
  const toM = (s) => { const [h, m] = s.split(':').map(Number); return h * 60 + m; };
  const toS = (n) => String(Math.floor(n / 60)).padStart(2, '0') + ':' + String(n % 60).padStart(2, '0');
  const s0 = toM(dayStart), e0 = toM(dayEnd);
  if (s0 >= e0) return [];
  const iv = busy.map(([a, b]) => [toM(a), toM(b)]).filter(([a, b]) => a < b).map(([a, b]) => [Math.max(s0, a), Math.min(e0, b)]).filter(([a, b]) => a < b).sort((x, y) => x[0] - y[0]);
  const out = []; let cur = s0;
  for (const [a, b] of iv) { if (a > cur && a - cur >= minMinutes) out.push([toS(cur), toS(a)]); cur = Math.max(cur, b); }
  if (e0 > cur && e0 - cur >= minMinutes) out.push([toS(cur), toS(e0)]);
  return out;
}
` },
  'c-hard-rate-limiter': {
    'limiter.js': String.raw`export function createLimiter({ limit, windowMs, now = () => Date.now() }) {
  if (!Number.isFinite(limit) || limit <= 0 || !Number.isFinite(windowMs) || windowMs <= 0) throw new Error('invalid limiter args');
  const hits = new Map();
  const prune = (key, t) => {
    const arr = hits.get(key) || [];
    while (arr.length && arr[0] <= t - windowMs) arr.shift();
    if (arr.length) hits.set(key, arr); else hits.delete(key);
    return arr;
  };
  return {
    tryAcquire(key) {
      const t = now();
      const arr = prune(key, t);
      if (arr.length >= limit) return false;
      arr.push(t);
      hits.set(key, arr);
      return true;
    },
    nextAvailableIn(key) {
      const t = now();
      const arr = prune(key, t);
      if (arr.length < limit) return 0;
      return Math.max(1, arr[0] + windowMs - t);
    },
  };
}
`,
    'client.js': String.raw`export async function fetchAll(urls, { fetcher, limiter, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), maxRetries = 3 }) {
  return Promise.all(urls.map(async (url) => {
    const host = new URL(url).host;
    for (let attempt = 0; ; attempt++) {
      while (!limiter.tryAcquire(host)) await sleep(Math.max(1, limiter.nextAvailableIn(host)));
      const res = await fetcher(url);
      if (res.status >= 200 && res.status < 300) return res.body;
      if (res.status === 429 && attempt < maxRetries) {
        await sleep(Math.max(1, res.retryAfterMs || limiter.nextAvailableIn(host) || 10));
        continue;
      }
      throw new Error('HTTP ' + res.status + ' for ' + url);
    }
  }));
}
`,
  },
  'c-hard-dep-graph': {
    'graph.js': String.raw`export function validateGraph(tasks) {
  const byId = new Map();
  for (const t of tasks || []) {
    if (!t?.id || byId.has(t.id)) throw new Error('duplicate or missing task id: ' + t?.id);
    byId.set(t.id, t.deps || []);
  }
  const state = new Map();
  const dfs = (id) => {
    const st = state.get(id);
    if (st === 1) throw new Error('cycle involving ' + id);
    if (st === 2) return;
    state.set(id, 1);
    for (const d of byId.get(id)) {
      if (!byId.has(d)) throw new Error('missing dependency ' + d + ' for ' + id);
      if (d === id) throw new Error('cycle involving ' + id);
      dfs(d);
    }
    state.set(id, 2);
  };
  for (const id of byId.keys()) dfs(id);
  return true;
}
`,
    'runner.js': String.raw`import { validateGraph } from './graph.js';
export async function runGraph(tasks, { concurrency = Infinity } = {}) {
  if (concurrency !== Infinity && (!Number.isFinite(concurrency) || concurrency < 1)) throw new Error('invalid concurrency');
  validateGraph(tasks);
  const byId = new Map(tasks.map((t) => [t.id, { ...t, deps: t.deps || [] }]));
  const dependents = new Map(tasks.map((t) => [t.id, []]));
  const remaining = new Map(tasks.map((t) => [t.id, (t.deps || []).length]));
  for (const t of byId.values()) for (const d of t.deps) dependents.get(d).push(t.id);
  const results = {}, errors = {}, skippedSet = new Set();
  const skipDownstream = (id) => {
    for (const dep of dependents.get(id)) if (!skippedSet.has(dep)) { skippedSet.add(dep); skipDownstream(dep); }
  };
  const ready = tasks.filter((t) => !(t.deps || []).length).map((t) => t.id);
  let active = 0, finished = 0;
  await new Promise((resolve) => {
    const pump = () => {
      if (finished + skippedSet.size === tasks.length && active === 0) return resolve();
      while (active < concurrency && ready.length) {
        const id = ready.shift();
        if (skippedSet.has(id)) continue;
        active++;
        const task = byId.get(id);
        const depRes = Object.fromEntries(task.deps.map((d) => [d, results[d]]));
        Promise.resolve().then(() => task.run(depRes)).then(
          (val) => {
            results[id] = val;
            finished++;
            for (const nxt of dependents.get(id)) {
              const left = remaining.get(nxt) - 1;
              remaining.set(nxt, left);
              if (left === 0 && !skippedSet.has(nxt)) ready.push(nxt);
            }
          },
          (err) => {
            errors[id] = err?.message || String(err);
            finished++;
            skipDownstream(id);
          }
        ).finally(() => { active--; pump(); });
      }
      if (finished + skippedSet.size === tasks.length && active === 0) resolve();
    };
    pump();
  });
  return { results, errors, skipped: [...skippedSet] };
}
`,
  },
  'c-bug-ram-estimate': {
    'memfit.js': String.raw`export function residentBytes(model) {
  return Math.max(0, (model?.totalBytes || 0) - (model?.lazyBytes || 0) - (model?.vramBytes || 0));
}
export function fitsInRam(model, ramBytes) {
  return residentBytes(model) <= ramBytes * 0.75;
}
export function loadMode(model, ramBytes) {
  return (model?.lazyBytes || 0) > 0 || !fitsInRam(model, ramBytes) ? 'mmap' : 'copy';
}
export function recommendedBatch(model, ramBytes) {
  return fitsInRam(model, ramBytes) ? 2048 : 512;
}
`,
  },
  'c-bug-size-label-parser': {
    'sizeparse.js': String.raw`export function parseModelSize(name) {
  const s = String(name || '');
  const moe = s.match(/(\d+(?:\.\d+)?)\s*[x×]\s*(\d+(?:\.\d+)?)\s*B\b/i);
  if (moe) {
    const experts = Number(moe[1]);
    const perExpertB = Number(moe[2]);
    return { experts, perExpertB, totalB: experts * perExpertB };
  }
  const dense = s.match(/(?:^|[-_\s])(\d+(?:\.\d+)?)B\b/i);
  if (!dense) return null;
  const n = Number(dense[1]);
  return { experts: 1, perExpertB: n, totalB: n };
}
export function extractGeneration(name) {
  const cleaned = String(name || '')
    .replace(/\d+(?:\.\d+)?\s*[x×]\s*\d+(?:\.\d+)?\s*B\b/gi, '')
    .replace(/\bA\d+(?:\.\d+)?B\b/gi, '')
    .replace(/(?:^|[-_\s])\d+(?:\.\d+)?B\b/gi, '');
  const m = cleaned.match(/(\d+(?:\.\d+)?)/);
  return m ? Number(m[1]) : 0;
}
`,
  },
  'c-bug-flaky-timing-test': {
    'retryQueue.js': String.raw`export function createRetryQueue({ baseDelayMs = 100, maxDelayMs = 1000, maxAttempts = 4, now = () => Date.now(), schedule = setTimeout, cancel = clearTimeout } = {}) {
  const pending = new Set();
  const cancelAll = () => {
    for (const entry of [...pending]) entry.abort();
  };
  return {
    cancelAll,
    run(fn) {
      let timerId = null;
      let cancelled = false;
      let rejectRef = null;
      let entry = null;
      const p = new Promise((resolve, reject) => {
        rejectRef = reject;
        entry = {
          abort() {
            if (cancelled) return;
            cancelled = true;
            if (timerId !== null) { cancel(timerId); timerId = null; }
            pending.delete(entry);
            rejectRef(new Error('cancelled'));
          },
        };
        pending.add(entry);
        let attempt = 0;
        const step = async () => {
          if (cancelled) return;
          attempt++;
          try {
            const val = await fn(attempt, now());
            pending.delete(entry);
            resolve(val);
          } catch (err) {
            if (cancelled) return;
            if (attempt >= maxAttempts) {
              pending.delete(entry);
              reject(err);
              return;
            }
            const delay = Math.min(maxDelayMs, baseDelayMs * (2 ** (attempt - 1)));
            timerId = schedule(() => { timerId = null; step(); }, delay);
          }
        };
        step();
      });
      p.cancel = () => entry.abort();
      return p;
    },
  };
}
`,
    'retryQueue.test.js': String.raw`import assert from 'node:assert/strict';
import { createRetryQueue } from './retryQueue.js';

let vt = 0, nextId = 1;
const timers = [];
const schedule = (fn, delay) => { const id = nextId++; timers.push({ id, at: vt + delay, fn }); return id; };
const cancel = (id) => { const i = timers.findIndex((x) => x.id === id); if (i >= 0) timers.splice(i, 1); };
const pump = async () => {
  for (let i = 0; i < 20; i++) {
    await new Promise((r) => setImmediate(r));
    if (!timers.length) break;
    timers.sort((a, b) => a.at - b.at);
    vt = timers[0].at;
    timers.shift().fn();
  }
};

const q = createRetryQueue({ baseDelayMs: 50, maxDelayMs: 120, maxAttempts: 4, now: () => vt, schedule, cancel });
const p = q.run(async (attempt) => {
  if (attempt < 3) throw new Error('flaky');
  return 'ok';
});
await pump();
assert.equal(await p, 'ok');
assert.equal(vt, 150);

const pCancel = q.run(async () => { throw new Error('stop'); });
const caught = pCancel.catch((e) => e.message);
await new Promise((r) => setImmediate(r));
q.cancelAll();
await pump();
assert.equal(await caught, 'cancelled');
console.log('ok');
`,
  },
  'c-bug-context-compaction': {
    'history.js': String.raw`export function fitHistory(messages, { maxChars, keepRecent = 2 }) {
  const out = messages.map((m) => ({ ...m }));
  const total = () => out.reduce((s, m) => s + String(m.content || '').length, 0);
  if (total() <= maxChars) return out;
  const toolIndices = [];
  for (let i = 0; i < out.length; i++) {
    if (out[i].role === 'tool' && !out[i].compacted) toolIndices.push(i);
  }
  const split = Math.max(0, toolIndices.length - Math.max(0, keepRecent));
  const order = [...toolIndices.slice(0, split), ...toolIndices.slice(split)];
  for (const idx of order) {
    if (total() <= maxChars) break;
    const m = out[idx];
    const len = String(m.content || '').length;
    const name = m.tool_name || 'tool';
    m.content = ('[compacted ' + name + ': ' + len + ' chars]').slice(0, 160);
    m.compacted = true;
  }
  return out;
}
`,
  },
  'c-rust-ringbuf': {
    'src/lib.rs': String.raw`pub struct RingBuffer<T> {
    buf: Vec<Option<T>>,
    head: usize,
    len: usize,
    cap: usize,
}

impl<T> RingBuffer<T> {
    pub fn new(capacity: usize) -> Self {
        let mut buf = Vec::with_capacity(capacity);
        for _ in 0..capacity {
            buf.push(None);
        }
        Self { buf, head: 0, len: 0, cap: capacity }
    }

    pub fn capacity(&self) -> usize { self.cap }
    pub fn len(&self) -> usize { self.len }
    pub fn is_empty(&self) -> bool { self.len == 0 }
    pub fn is_full(&self) -> bool { self.len == self.cap }

    pub fn push(&mut self, val: T) -> Option<T> {
        if self.cap == 0 {
            return Some(val);
        }
        let tail = (self.head + self.len) % self.cap;
        let overwritten = self.buf[tail].take();
        self.buf[tail] = Some(val);
        if self.len < self.cap {
            self.len += 1;
        } else {
            self.head = (self.head + 1) % self.cap;
        }
        overwritten
    }

    pub fn pop_front(&mut self) -> Option<T> {
        if self.len == 0 {
            return None;
        }
        let item = self.buf[self.head].take();
        self.head = (self.head + 1) % self.cap;
        self.len -= 1;
        item
    }

    pub fn to_vec(&self) -> Vec<&T> {
        let mut out = Vec::with_capacity(self.len);
        for i in 0..self.len {
            let idx = (self.head + i) % self.cap;
            if let Some(ref v) = self.buf[idx] {
                out.push(v);
            }
        }
        out
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn overwrite_and_wrap() {
        let mut rb = RingBuffer::new(3);
        assert_eq!(rb.push(1), None);
        assert_eq!(rb.push(2), None);
        assert_eq!(rb.push(3), None);
        assert_eq!(rb.push(4), Some(1));
        assert_eq!(rb.to_vec(), vec![&2, &3, &4]);
        assert_eq!(rb.pop_front(), Some(2));
        assert_eq!(rb.pop_front(), Some(3));
        assert_eq!(rb.push(5), None);
        assert_eq!(rb.push(6), None);
        assert_eq!(rb.to_vec(), vec![&4, &5, &6]);
    }

    #[test]
    fn zero_capacity() {
        let mut rb = RingBuffer::new(0);
        assert_eq!(rb.push(99), Some(99));
        assert!(rb.is_empty());
        assert_eq!(rb.pop_front(), None);
        assert!(rb.to_vec().is_empty());
    }
}
`,
  },
  'c-rust-semver': {
    'src/lib.rs': String.raw`use std::cmp::Ordering;

#[derive(Debug, Clone, Eq)]
pub struct Version {
    pub major: u64,
    pub minor: u64,
    pub patch: u64,
    pub pre: Vec<String>,
    pub build: Option<String>,
}

fn cmp_pre(a: &[String], b: &[String]) -> Ordering {
    match (a.is_empty(), b.is_empty()) {
        (true, true) => Ordering::Equal,
        (true, false) => Ordering::Greater,
        (false, true) => Ordering::Less,
        (false, false) => {
            for (x, y) in a.iter().zip(b.iter()) {
                let ord = match (x.parse::<u64>(), y.parse::<u64>()) {
                    (Ok(nx), Ok(ny)) => nx.cmp(&ny),
                    (Ok(_), Err(_)) => Ordering::Less,
                    (Err(_), Ok(_)) => Ordering::Greater,
                    (Err(_), Err(_)) => x.cmp(y),
                };
                if ord != Ordering::Equal {
                    return ord;
                }
            }
            a.len().cmp(&b.len())
        }
    }
}

impl Version {
    pub fn parse(input: &str) -> Result<Self, String> {
        let s = input.trim().strip_prefix('v').unwrap_or(input.trim());
        let (main_pre, build) = match s.split_once('+') {
            Some((a, b)) if !b.is_empty() => (a, Some(b.to_string())),
            Some(_) => return Err("empty build metadata".into()),
            None => (s, None),
        };
        let (core, pre) = match main_pre.split_once('-') {
            Some((a, b)) if !b.is_empty() => (a, b.split('.').map(|p| p.to_string()).collect()),
            Some(_) => return Err("empty prerelease".into()),
            None => (main_pre, Vec::new()),
        };
        let parts: Vec<&str> = core.split('.').collect();
        if parts.len() != 3 {
            return Err("expected major.minor.patch".into());
        }
        let major = parts[0].parse::<u64>().map_err(|_| "bad major")?;
        let minor = parts[1].parse::<u64>().map_err(|_| "bad minor")?;
        let patch = parts[2].parse::<u64>().map_err(|_| "bad patch")?;
        Ok(Self { major, minor, patch, pre, build })
    }

    fn pre_ok(&self, base: &Self) -> bool {
        self.pre.is_empty() || (self.major, self.minor, self.patch) == (base.major, base.minor, base.patch)
    }

    pub fn satisfies(&self, req: &str) -> Result<bool, String> {
        let req = req.trim();
        if let Some(rest) = req.strip_prefix('^') {
            let base = Self::parse(rest)?;
            let upper = if base.major > 0 {
                Version { major: base.major + 1, minor: 0, patch: 0, pre: vec![], build: None }
            } else if base.minor > 0 {
                Version { major: 0, minor: base.minor + 1, patch: 0, pre: vec![], build: None }
            } else {
                Version { major: 0, minor: 0, patch: base.patch + 1, pre: vec![], build: None }
            };
            return Ok(self >= &base && self < &upper && self.pre_ok(&base));
        }
        if let Some(rest) = req.strip_prefix('~') {
            let base = Self::parse(rest)?;
            let upper = Version { major: base.major, minor: base.minor + 1, patch: 0, pre: vec![], build: None };
            return Ok(self >= &base && self < &upper && self.pre_ok(&base));
        }
        if let Some(rest) = req.strip_prefix(">=") {
            let base = Self::parse(rest)?;
            return Ok(self >= &base);
        }
        let exact = Self::parse(req)?;
        Ok(self == &exact)
    }
}

impl PartialEq for Version {
    fn eq(&self, other: &Self) -> bool {
        self.cmp(other) == Ordering::Equal
    }
}

impl PartialOrd for Version {
    fn partial_cmp(&self, other: &Self) -> Option<Ordering> {
        Some(self.cmp(other))
    }
}

impl Ord for Version {
    fn cmp(&self, other: &Self) -> Ordering {
        (self.major, self.minor, self.patch)
            .cmp(&(other.major, other.minor, other.patch))
            .then_with(|| cmp_pre(&self.pre, &other.pre))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn prerelease_precedence() {
        let pre = Version::parse("1.0.0-alpha.2").unwrap();
        let pre10 = Version::parse("1.0.0-alpha.10").unwrap();
        let rel = Version::parse("1.0.0").unwrap();
        assert!(pre < pre10);
        assert!(pre10 < rel);
    }

    #[test]
    fn caret_zero_major() {
        let v = Version::parse("0.3.0").unwrap();
        assert!(!v.satisfies("^0.2.3").unwrap());
        let p = Version::parse("0.0.4").unwrap();
        assert!(!p.satisfies("^0.0.3").unwrap());
    }
}
`,
  },
  'c-rust-ini-parser': {
    'src/parser.rs': String.raw`use std::collections::BTreeMap;
use crate::error::ParseError;

pub type IniDoc = BTreeMap<String, BTreeMap<String, String>>;

fn strip_comment_outside_quotes(line: &str) -> &str {
    let mut in_quotes = false;
    let mut escaped = false;
    for (i, ch) in line.char_indices() {
        if in_quotes {
            if escaped { escaped = false; }
            else if ch == '\\' { escaped = true; }
            else if ch == '"' { in_quotes = false; }
        } else if ch == '"' {
            in_quotes = true;
        } else if ch == '#' || ch == ';' {
            return &line[..i];
        }
    }
    line
}

fn parse_value(raw: &str, line_no: usize) -> Result<String, ParseError> {
    let v = raw.trim();
    if !v.starts_with('"') {
        return Ok(strip_comment_outside_quotes(v).trim().to_string());
    }
    let mut out = String::new();
    let mut chars = v[1..].char_indices();
    let mut closed = false;
    let mut rest_idx = 0;
    while let Some((i, ch)) = chars.next() {
        if ch == '\\' {
            match chars.next() {
                Some((_, '"')) => out.push('"'),
                Some((_, '\\')) => out.push('\\'),
                Some((_, 'n')) => out.push('\n'),
                Some((_, other)) => { out.push('\\'); out.push(other); }
                None => return Err(ParseError { line: line_no, message: "unclosed escape".into() }),
            }
        } else if ch == '"' {
            closed = true;
            rest_idx = 1 + i + 1;
            break;
        } else {
            out.push(ch);
        }
    }
    if !closed {
        return Err(ParseError { line: line_no, message: "unclosed quote".into() });
    }
    let trailing = strip_comment_outside_quotes(&v[rest_idx..]).trim();
    if !trailing.is_empty() {
        return Err(ParseError { line: line_no, message: "unexpected trailing text after quote".into() });
    }
    Ok(out)
}

pub fn parse_ini(input: &str) -> Result<IniDoc, ParseError> {
    let mut doc: IniDoc = BTreeMap::new();
    let mut section = String::new();
    for (idx, raw) in input.lines().enumerate() {
        let line_no = idx + 1;
        let trimmed = strip_comment_outside_quotes(raw).trim();
        if trimmed.is_empty() {
            continue;
        }
        if trimmed.starts_with('[') {
            if !trimmed.ends_with(']') {
                return Err(ParseError { line: line_no, message: "unclosed section".into() });
            }
            let name = trimmed[1..trimmed.len() - 1].trim();
            if name.is_empty() {
                return Err(ParseError { line: line_no, message: "empty section name".into() });
            }
            section = name.to_string();
            doc.entry(section.clone()).or_default();
            continue;
        }
        let Some((k, v)) = raw.split_once('=') else {
            return Err(ParseError { line: line_no, message: "missing '='".into() });
        };
        let key = k.trim().to_string();
        if key.is_empty() {
            return Err(ParseError { line: line_no, message: "empty key".into() });
        }
        let val = parse_value(v, line_no)?;
        doc.entry(section.clone()).or_default().insert(key, val);
    }
    Ok(doc)
}
`,
  },
  'c-py-log-analyzer': {
    'analyzer.py': String.raw`import math

def summarize_logs(lines):
    total = 0
    errors_5xx = 0
    latencies = []
    paths = {}
    for raw in lines:
        line = raw.strip()
        if not line:
            continue
        parts = line.split()
        _, _, path, status_s, ms_s = parts
        status = int(status_s)
        ms = int(ms_s)
        total += 1
        if 500 <= status <= 599:
            errors_5xx += 1
        latencies.append(ms)
        clean_path = path.split('?', 1)[0]
        paths[clean_path] = paths.get(clean_path, 0) + 1
    latencies.sort()
    p95 = latencies[math.ceil(0.95 * len(latencies)) - 1] if latencies else 0
    top_path = min(paths.items(), key=lambda kv: (-kv[1], kv[0]))[0] if paths else None
    return {'total': total, 'errors_5xx': errors_5xx, 'p95_ms': p95, 'top_path': top_path}
`,
  },
  'c-py-config-merge': {
    'config/loader.py': String.raw`import copy

def deep_merge(base, override):
    out = copy.deepcopy(base)
    for k, v in override.items():
        if isinstance(v, dict) and isinstance(out.get(k), dict):
            out[k] = deep_merge(out[k], v)
        else:
            out[k] = copy.deepcopy(v)
    return out

def load_config(base, override, env):
    from .interpolate import interpolate_env
    return interpolate_env(deep_merge(base, override), env)
`,
    'config/interpolate.py': String.raw`import re

_PATTERN = re.compile(r'\$\$\{([A-Za-z_][A-Za-z0-9_]*)(?::-(.*?))?\}|\$\{([A-Za-z_][A-Za-z0-9_]*)(?::-(.*?))?\}')

def interpolate_env(obj, env):
    if isinstance(obj, str):
        def repl(m):
            if m.group(1) is not None:
                suffix = f':-{m.group(2)}' if m.group(2) is not None else ''
                return '$' + '{' + m.group(1) + suffix + '}'
            var, default = m.group(3), m.group(4)
            if var in env:
                return str(env[var])
            if default is not None:
                return default
            raise KeyError(var)
        return _PATTERN.sub(repl, obj)
    if isinstance(obj, dict):
        return {k: interpolate_env(v, env) for k, v in obj.items()}
    if isinstance(obj, list):
        return [interpolate_env(v, env) for v in obj]
    return obj
`,
  },
  'c-py-read-traceback': {
    'ledger/accounts.py': String.raw`from decimal import Decimal

class AccountStore:
    def __init__(self, initial=None):
        self._bal = {k: Decimal(str(v)) for k, v in (initial or {}).items()}

    def exists(self, name):
        return name in self._bal

    def balance(self, name):
        return self._bal[name]

    def credit(self, name, amt):
        if name not in self._bal:
            raise KeyError(name)
        self._bal[name] += Decimal(str(amt))

    def debit(self, name, amt):
        if name not in self._bal:
            raise KeyError(name)
        d = Decimal(str(amt))
        if self._bal[name] < d:
            raise ValueError('insufficient funds')
        self._bal[name] -= d
`,
    'ledger/transfer.py': String.raw`from decimal import Decimal

def transfer(store, src, dst, amount):
    d = Decimal(str(amount))
    if d <= 0:
        raise ValueError('amount must be positive')
    if not store.exists(src):
        raise KeyError(src)
    if not store.exists(dst):
        raise KeyError(dst)
    if store.balance(src) < d:
        raise ValueError('insufficient funds')
    store.debit(src, d)
    store.credit(dst, d)
`,
  },
  'c-rename-module-multi': {
    'src/db/kvStore.js': null,
    'src/db/keyValueStore.js': String.raw`export class KeyValueStore {
  constructor() { this.map = new Map(); }
  setValue(k, v) { this.map.set(k, v); }
  getValue(k) { return this.map.get(k); }
}
`,
    'src/cache/session.js': String.raw`import { KeyValueStore } from '../db/keyValueStore.js';
export function createSessionStore() {
  const db = new KeyValueStore();
  return {
    save: (id, user) => db.setValue('sess:' + id, user),
    load: (id) => db.getValue('sess:' + id),
  };
}
`,
    'src/cache/tokens.js': String.raw`import { KeyValueStore } from '../db/keyValueStore.js';
export function createTokenCache() {
  const store = new KeyValueStore();
  return {
    put: (k, tok) => store.setValue(k, tok),
    get: (k) => store.getValue(k),
  };
}
`,
    'src/api/profile.js': String.raw`import { KeyValueStore } from '../db/keyValueStore.js';
export function profileRepo() {
  const kv = new KeyValueStore();
  return { setName: (id, n) => kv.setValue(id, n), getName: (id) => kv.getValue(id) };
}
`,
    'test.js': String.raw`import assert from 'node:assert/strict';
import { createAuth } from './src/api/auth.js';
import { profileRepo } from './src/api/profile.js';
import { KeyValueStore } from './src/db/keyValueStore.js';
const raw = new KeyValueStore();
raw.setValue('k', 1);
assert.equal(raw.getValue('k'), 1);
const auth = createAuth(); auth.login('1', 'ada', 'tok-1');
assert.equal(auth.who('1'), 'ada');
assert.equal(auth.token('1'), 'tok-1');
const prof = profileRepo(); prof.setName('1', 'Ada');
assert.equal(prof.getName('1'), 'Ada');
console.log('ok');
`,
  },
  'c-refactor-callback-to-async': {
    'src/storage.js': String.raw`const DATA = {
  'users/u1.json': { id: 'u1', name: 'Ada' },
  'orders/u1.json': [{ id: 'o1', total: 20 }, { id: 'o2', total: 25.5 }],
};
export async function readJson(key) {
  await Promise.resolve();
  if (!(key in DATA)) throw new Error('not found: ' + key);
  return structuredClone(DATA[key]);
}
`,
    'src/users.js': String.raw`import { readJson } from './storage.js';
export async function getUser(id) {
  try { return await readJson('users/' + id + '.json'); }
  catch { throw new Error('user not found'); }
}
`,
    'src/orders.js': String.raw`import { readJson } from './storage.js';
export async function getUserOrders(id) {
  try { return await readJson('orders/' + id + '.json'); }
  catch { return []; }
}
`,
    'src/summary.js': String.raw`import { getUser } from './users.js';
import { getUserOrders } from './orders.js';
export async function buildUserSummary(id) {
  const [user, orders] = await Promise.all([getUser(id), getUserOrders(id)]);
  const total = orders.reduce((s, o) => s + o.total, 0);
  return { name: user.name, orderCount: orders.length, total };
}
`,
    'test.js': String.raw`import assert from 'node:assert/strict';
import { buildUserSummary } from './src/summary.js';
const res = await buildUserSummary('u1');
assert.deepEqual(res, { name: 'Ada', orderCount: 2, total: 45.5 });
await assert.rejects(() => buildUserSummary('missing'), /user not found/);
console.log('ok');
`,
  },
  'c-error-esm-circular': {
    'src/registry.js': String.raw`export const REGISTRY = new Map();
export function register(name, fn) { REGISTRY.set(name, fn); }
`,
    'src/format.js': String.raw`import './plugins/json.js';
import './plugins/csv.js';
import { REGISTRY } from './registry.js';
export function formatRows(kind, rows) {
  const fn = REGISTRY.get(kind);
  if (!fn) throw new Error('unknown format: ' + kind);
  return fn(rows);
}
`,
    'src/plugins/csv.js': String.raw`import { register } from '../registry.js';
const esc = (v) => {
  const s = String(v ?? '');
  return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
};
register('csv', (rows) => rows.map((r) => r.map(esc).join(',')).join('\n'));
`,
  },
  'c-error-sql-builder': {
    'src/filters.js': String.raw`const IDENT = /^[a-zA-Z_][a-zA-Z0-9_]*$/;
export function assertIdent(name) {
  if (!IDENT.test(String(name || ''))) throw new Error('invalid identifier: ' + name);
  return name;
}
export function eqFilter(col, val) {
  assertIdent(col);
  return { build: (idx) => ({ sql: col + ' = $' + idx, params: [val] }) };
}
export function inFilter(col, vals) {
  assertIdent(col);
  return {
    build: (idx) => {
      if (!vals.length) return { sql: '1 = 0', params: [] };
      const ph = vals.map((_, i) => '$' + (idx + i)).join(', ');
      return { sql: col + ' IN (' + ph + ')', params: [...vals] };
    },
  };
}
`,
    'src/query.js': String.raw`import { assertIdent } from './filters.js';
export function buildSelect(table, { filters = [], orderBy = null, limit = null } = {}) {
  assertIdent(table);
  const params = [];
  const parts = [];
  for (const f of filters) {
    const built = f.build(params.length + 1);
    parts.push(built.sql);
    params.push(...built.params);
  }
  let sql = 'SELECT * FROM ' + table;
  if (parts.length) sql += ' WHERE ' + parts.join(' AND ');
  if (orderBy) {
    assertIdent(orderBy.col);
    const dir = String(orderBy.dir || '').toUpperCase();
    if (dir !== 'ASC' && dir !== 'DESC') throw new Error('invalid order direction');
    sql += ' ORDER BY ' + orderBy.col + ' ' + dir;
  }
  if (limit != null) { params.push(limit); sql += ' LIMIT $' + params.length; }
  return { sql, params };
}
`,
  },
  'c-feature-lru-ttl': {
    'src/cache.js': String.raw`export class LruCache {
  constructor({ maxSize, defaultTtlMs = 0, now = () => Date.now() } = {}) {
    if (!Number.isInteger(maxSize) || maxSize < 1) throw new RangeError('maxSize must be >= 1');
    if (!Number.isFinite(defaultTtlMs) || defaultTtlMs < 0) throw new RangeError('defaultTtlMs must be >= 0');
    this.maxSize = maxSize;
    this.defaultTtlMs = defaultTtlMs;
    this.now = now;
    this.map = new Map();
  }
  _expired(entry, t) { return entry.expiresAt !== null && t >= entry.expiresAt; }
  prune() {
    const t = this.now();
    let count = 0;
    for (const [k, e] of this.map) {
      if (this._expired(e, t)) { this.map.delete(k); count++; }
    }
    return count;
  }
  has(key) {
    const e = this.map.get(key);
    if (!e) return false;
    if (this._expired(e, this.now())) { this.map.delete(key); return false; }
    return true;
  }
  size() { this.prune(); return this.map.size; }
  get(key) {
    const e = this.map.get(key);
    if (!e) return undefined;
    if (this._expired(e, this.now())) { this.map.delete(key); return undefined; }
    this.map.delete(key);
    this.map.set(key, e);
    return e.value;
  }
  set(key, value, ttlMs = this.defaultTtlMs) {
    if (!Number.isFinite(ttlMs) || ttlMs < 0) throw new RangeError('ttlMs must be >= 0');
    const t = this.now();
    const expiresAt = ttlMs === 0 ? null : t + ttlMs;
    if (this.map.has(key)) this.map.delete(key);
    else if (this.map.size >= this.maxSize) {
      this.prune();
      if (this.map.size >= this.maxSize) {
        const oldest = this.map.keys().next().value;
        this.map.delete(oldest);
      }
    }
    this.map.set(key, { value, expiresAt });
  }
}
`,
    'test.js': String.raw`import assert from 'node:assert/strict';
import { LruCache } from './src/cache.js';
let t = 0;
const c = new LruCache({ maxSize: 2, defaultTtlMs: 50, now: () => t });
c.set('a', 1); c.set('b', 2);
c.get('a');
c.set('c', 3);
assert.equal(c.get('b'), undefined);
t = 50;
assert.equal(c.has('a'), false);
assert.equal(c.size(), 0);
console.log('ok');
`,
  },
  'c-feature-cron-matcher': {
    'src/cron.js': String.raw`const BOUNDS = [[0, 59], [0, 23], [1, 31], [1, 12], [0, 6]];
function parseField(part, min, max) {
  const set = new Set();
  for (const seg of part.split(',')) {
    const [rangePart, stepPart] = seg.split('/');
    if (seg.split('/').length > 2 || !rangePart) throw new Error('bad cron field: ' + part);
    const step = stepPart === undefined ? 1 : Number(stepPart);
    if (!Number.isInteger(step) || step <= 0) throw new Error('bad step: ' + part);
    let lo = min, hi = max;
    if (rangePart !== '*') {
      if (rangePart.includes('-')) {
        const [a, b] = rangePart.split('-').map(Number);
        if (!Number.isInteger(a) || !Number.isInteger(b) || a > b || a < min || b > max) throw new Error('bad range: ' + part);
        lo = a; hi = b;
      } else {
        const v = Number(rangePart);
        if (!Number.isInteger(v) || v < min || v > max) throw new Error('out of range: ' + part);
        lo = v; hi = stepPart === undefined ? v : max;
      }
    }
    for (let x = lo; x <= hi; x += step) set.add(x);
  }
  return set;
}
function compile(expr) {
  const fields = String(expr || '').trim().split(/\s+/);
  if (fields.length !== 5) throw new Error('cron must have 5 fields');
  return fields.map((f, i) => parseField(f, BOUNDS[i][0], BOUNDS[i][1]));
}
export function matchesCron(expr, date) {
  const [min, hr, dom, mon, dow] = compile(expr);
  return min.has(date.getUTCMinutes()) && hr.has(date.getUTCHours()) && dom.has(date.getUTCDate()) && mon.has(date.getUTCMonth() + 1) && dow.has(date.getUTCDay());
}
export function nextRun(expr, afterDate) {
  const [min, hr, dom, mon, dow] = compile(expr);
  const start = Math.floor(afterDate.getTime() / 60000) * 60000 + 60000;
  const maxMins = 5 * 366 * 24 * 60;
  for (let i = 0; i < maxMins; i++) {
    const d = new Date(start + i * 60000);
    if (min.has(d.getUTCMinutes()) && hr.has(d.getUTCHours()) && dom.has(d.getUTCDate()) && mon.has(d.getUTCMonth() + 1) && dow.has(d.getUTCDay())) return d;
  }
  throw new Error('no matching date within 5 years');
}
`,
    'test.js': String.raw`import assert from 'node:assert/strict';
import { matchesCron, nextRun } from './src/cron.js';
assert.equal(matchesCron('*/15 9-17 * * 1-5', new Date('2026-06-15T14:30:00.000Z')), true);
assert.equal(nextRun('0 0 29 2 *', new Date('2026-03-01T00:00:00.000Z')).toISOString(), '2028-02-29T00:00:00.000Z');
console.log('ok');
`,
  },
  'c-multi-bug-pipeline': {
    'src/parse.js': String.raw`export function parseRecords(csv) {
  const out = [];
  for (const raw of String(csv || '').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    const [region, amountStr, category] = line.split(',');
    if (amountStr === undefined || amountStr.trim() === '') continue;
    const amount = Number(amountStr);
    if (!Number.isFinite(amount)) continue;
    out.push({ region: region.trim(), amount, category: (category || '').trim() });
  }
  return out;
}
`,
    'src/transform.js': String.raw`export function normalizeRecords(records, { minAmount = -Infinity, category = null } = {}) {
  const out = [];
  for (const r of records) {
    const region = String(r.region || '').trim().toUpperCase();
    if (r.amount >= minAmount && (!category || r.category === category)) {
      out.push({ ...r, region });
    }
  }
  return out;
}
`,
    'src/aggregate.js': String.raw`const round2 = (x) => Math.round(x * 100) / 100;
export function summarizeByRegion(records) {
  const groups = {};
  for (const r of records) {
    const reg = String(r.region || '').trim().toUpperCase();
    (groups[reg] ||= { count: 0, sum: 0 }).count++;
    groups[reg].sum += r.amount;
  }
  const out = {};
  for (const [reg, g] of Object.entries(groups)) {
    out[reg] = { count: g.count, total: round2(g.sum), avg: round2(g.sum / g.count) };
  }
  return out;
}
`,
    'src/format.js': String.raw`const cleanZero = (n) => (Math.abs(n) < 0.005 ? 0 : n).toFixed(2);
export function formatReport(summary) {
  return Object.entries(summary)
    .sort((a, b) => b[1].total - a[1].total || a[0].localeCompare(b[0]))
    .map(([reg, g]) => reg + ': ' + g.count + '=$' + cleanZero(g.total) + ' (avg=$' + cleanZero(g.avg) + ')')
    .join('\n');
}
`,
  },
  'c-multi-bug-eventbus': {
    'src/matcher.js': String.raw`export function matchesTopic(pattern, topic) {
  const p = String(pattern || '').split('.').filter((x) => x.length > 0);
  const t = String(topic || '').split('.').filter((x) => x.length > 0);
  const memo = new Map();
  const dp = (i, j) => {
    const k = i + ':' + j;
    if (memo.has(k)) return memo.get(k);
    let ok = false;
    if (i === p.length && j === t.length) ok = true;
    else if (i < p.length && p[i] === '**') ok = dp(i + 1, j) || (j < t.length && dp(i, j + 1));
    else if (i < p.length && j < t.length && (p[i] === '*' || p[i] === t[j])) ok = dp(i + 1, j + 1);
    memo.set(k, ok);
    return ok;
  };
  return dp(0, 0);
}
`,
    'src/bus.js': String.raw`import { matchesTopic } from './matcher.js';
export function createBus() {
  const listeners = [];
  const off = (pattern, fn) => {
    const i = listeners.findIndex((l) => l.pattern === pattern && l.fn === fn);
    if (i >= 0) listeners.splice(i, 1);
  };
  return {
    on(pattern, fn) { listeners.push({ pattern, fn, once: false }); return () => off(pattern, fn); },
    once(pattern, fn) { listeners.push({ pattern, fn, once: true }); return () => off(pattern, fn); },
    off,
    emit(topic, payload) {
      let count = 0;
      for (const l of [...listeners]) {
        if (!matchesTopic(l.pattern, topic)) continue;
        if (l.once) off(l.pattern, l.fn);
        l.fn(payload, topic);
        count++;
      }
      return count;
    },
  };
}
`,
    'src/middleware.js': String.raw`export async function applyMiddleware(middlewares, ctx, handler) {
  let index = -1;
  async function dispatch(i) {
    if (i <= index) throw new Error('next() called multiple times');
    index = i;
    if (i >= middlewares.length) return handler(ctx);
    return middlewares[i](ctx, () => dispatch(i + 1));
  }
  return dispatch(0);
}
`,
    'src/replay.js': String.raw`export function createRecorder(bus) {
  const events = [];
  bus.on('**', (payload, topic) => events.push({ topic, payload: structuredClone(payload) }));
  return {
    events: () => structuredClone(events),
    replayTo(targetBus) { for (const e of events) targetBus.emit(e.topic, structuredClone(e.payload)); },
  };
}
`,
  },
  'c-multi-bug-auth-rbac': {
    'src/roles.js': String.raw`export function expandRoles(roleMap, roleName) {
  if (!roleMap || !(roleName in roleMap)) throw new Error('unknown role: ' + roleName);
  const perms = new Set();
  const seen = new Set();
  const queue = [roleName];
  while (queue.length) {
    const cur = queue.shift();
    if (seen.has(cur)) continue;
    seen.add(cur);
    const def = roleMap[cur];
    if (!def) continue;
    for (const p of def.perms || []) perms.add(p);
    for (const parent of def.inherits || []) {
      if (!seen.has(parent)) queue.push(parent);
    }
  }
  return perms;
}
`,
    'src/policy.js': String.raw`const matches = (pat, act) => pat === '*' || pat === act || (pat.endsWith(':*') && act.startsWith(pat.slice(0, -1)));
export function isAllowed(perms, denies, action) {
  for (const d of denies || []) if (matches(d, action)) return false;
  for (const p of perms || []) if (matches(p, action)) return true;
  return false;
}
`,
    'src/tokens.js': String.raw`import crypto from 'node:crypto';
export function signToken(payload, secret) {
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const sig = crypto.createHmac('sha256', secret).update(body).digest('base64url');
  return body + '.' + sig;
}
export function verifyToken(token, secret, { now = () => Date.now() } = {}) {
  try {
    if (!token || !secret || typeof token !== 'string') return { valid: false, reason: 'invalid' };
    const parts = token.split('.');
    if (parts.length !== 2 || !parts[0] || !parts[1]) return { valid: false, reason: 'malformed' };
    const [body, sig] = parts;
    const expected = crypto.createHmac('sha256', secret).update(body).digest('base64url');
    const a = Buffer.from(sig);
    const b = Buffer.from(expected);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return { valid: false, reason: 'bad sig' };
    const payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
    if (typeof payload.exp === 'number' && now() >= payload.exp) return { valid: false, reason: 'expired' };
    return { valid: true, payload };
  } catch {
    return { valid: false, reason: 'invalid' };
  }
}
`,
    'src/guard.js': String.raw`import { expandRoles } from './roles.js';
import { isAllowed } from './policy.js';
import { verifyToken } from './tokens.js';
export function authorize({ token, secret, roleMap, action, now }) {
  try {
    const v = verifyToken(token, secret, { now });
    if (!v.valid) return { allowed: false, reason: v.reason };
    const perms = expandRoles(roleMap, v.payload?.role);
    const ok = isAllowed(perms, v.payload?.denies || [], action);
    return ok ? { allowed: true } : { allowed: false, reason: 'forbidden' };
  } catch (e) {
    return { allowed: false, reason: e.message };
  }
}
`,
  },
  'c-refactor-signature-callers': {
    'src/http/client.js': String.raw`export async function request({ transport, url, method = 'GET', body = null, timeoutMs = 5000, headers = {}, now = () => Date.now() } = {}) {
  if (typeof transport !== 'function') throw new Error('transport is required');
  if (!url) throw new Error('url is required');
  const t0 = now();
  const res = await transport({ url, method, body, timeoutMs, headers });
  const durationMs = now() - t0;
  if (!res || res.status >= 400) throw new Error('HTTP ' + (res?.status ?? 'error'));
  return { status: res.status, data: res.data, durationMs };
}
`,
    'src/services/users.js': String.raw`import { request } from '../http/client.js';
export const fetchUser = async (transport, id) => (await request({ transport, url: '/users/' + id, method: 'GET' })).data;
export const createUser = async (transport, payload) => (await request({ transport, url: '/users', method: 'POST', body: payload, timeoutMs: 2000 })).data;
`,
    'src/services/billing.js': String.raw`import { request } from '../http/client.js';
export const chargeInvoice = async (transport, id, amount) => (await request({ transport, url: '/invoices/' + id + '/charge', method: 'POST', body: { amount }, timeoutMs: 8000 })).data;
`,
    'src/services/search.js': String.raw`import { request } from '../http/client.js';
export const searchCatalog = async (transport, q) => (await request({ transport, url: '/search?q=' + encodeURIComponent(q) })).data;
`,
    'src/services/reports.js': String.raw`import { request } from '../http/client.js';
export const getDailyReport = async (transport, day) => (await request({ transport, url: '/reports/' + day, method: 'GET', timeoutMs: 10000 })).data;
`,
    'src/services/sync.js': String.raw`import { request } from '../http/client.js';
export async function pushBatch(transport, items) {
  const out = [];
  for (const item of items) out.push((await request({ transport, url: '/sync', method: 'POST', body: item })).data);
  return out;
}
`,
    'test.js': String.raw`import assert from 'node:assert/strict';
import { request } from './src/http/client.js';
import { fetchUser, createUser } from './src/services/users.js';
import { chargeInvoice } from './src/services/billing.js';
import { searchCatalog } from './src/services/search.js';
import { getDailyReport } from './src/services/reports.js';
import { pushBatch } from './src/services/sync.js';
const transport = async (req) => ({ status: 200, data: req });
const r = await request({ transport, url: '/ping' });
assert.equal(r.status, 200);
assert.equal((await fetchUser(transport, '7')).url, '/users/7');
assert.equal((await createUser(transport, { name: 'Ada' })).method, 'POST');
assert.equal((await chargeInvoice(transport, 'i1', 50)).timeoutMs, 8000);
assert.equal((await searchCatalog(transport, 'mug')).url, '/search?q=mug');
assert.equal((await getDailyReport(transport, '2026-01-01')).timeoutMs, 10000);
assert.equal((await pushBatch(transport, [{ id: 1 }])).length, 1);
console.log('ok');
`,
  },
  'c-refactor-extract-money': {
    'src/money.js': String.raw`const halfUp = (x) => (x >= 0 ? Math.floor(x + 0.5 + 1e-12) : -Math.floor(-x + 0.5 + 1e-12));
export class Money {
  constructor(cents, currency = 'USD') {
    if (!Number.isInteger(cents)) throw new Error('cents must be integer');
    if (!currency || typeof currency !== 'string') throw new Error('currency required');
    this.cents = cents;
    this.currency = currency;
  }
  static of(amount, currency = 'USD') {
    if (typeof amount !== 'number' || !Number.isFinite(amount)) throw new Error('invalid amount');
    return new Money(halfUp(amount * 100), currency);
  }
  static cents(cents, currency = 'USD') { return new Money(cents, currency); }
  _same(other) {
    if (!(other instanceof Money) || other.currency !== this.currency) throw new Error('currency mismatch');
  }
  add(other) { this._same(other); return new Money(this.cents + other.cents, this.currency); }
  sub(other) { this._same(other); return new Money(this.cents - other.cents, this.currency); }
  mul(factor) {
    if (typeof factor !== 'number' || !Number.isFinite(factor)) throw new Error('invalid factor');
    return new Money(halfUp(this.cents * factor), this.currency);
  }
  toNumber() { return this.cents / 100; }
  format() {
    const sign = this.cents < 0 ? '-' : '';
    const abs = (Math.abs(this.cents) / 100).toFixed(2);
    return this.currency === 'USD' ? sign + '$' + abs : sign + this.currency + ' ' + abs;
  }
}
`,
    'src/cart.js': String.raw`import { Money } from './money.js';
export function cartTotal(items, currency = 'USD') {
  return items.reduce((s, i) => s.add(Money.of(i.price, currency).mul(i.qty)), Money.cents(0, currency));
}
`,
    'src/invoice.js': String.raw`import { Money } from './money.js';
import { cartTotal } from './cart.js';
export function makeInvoice(items, taxRate, currency = 'USD') {
  const subtotal = cartTotal(items, currency);
  const tax = subtotal.mul(taxRate);
  return { currency, subtotal, tax, total: subtotal.add(tax) };
}
`,
    'src/ledger.js': String.raw`import { Money } from './money.js';
export function netBalance(entries, currency = 'USD') {
  return entries.reduce((s, e) => {
    const m = Money.of(e.amount, e.currency || currency);
    return e.kind === 'credit' ? s.add(m) : s.sub(m);
  }, Money.cents(0, currency));
}
`,
    'src/report.js': String.raw`import { makeInvoice } from './invoice.js';
export function summarizeInvoices(list) {
  let acc = null;
  for (const inv of list) {
    const total = makeInvoice(inv.items, inv.taxRate, inv.currency || 'USD').total;
    acc = acc ? acc.add(total) : total;
  }
  return acc;
}
`,
    'test.js': String.raw`import assert from 'node:assert/strict';
import { Money } from './src/money.js';
import { cartTotal } from './src/cart.js';
assert.equal(cartTotal([{ price: 0.1, qty: 1 }, { price: 0.2, qty: 1 }]).cents, 30);
assert.equal(Money.of(10.05, 'USD').mul(0.1).cents, 101);
console.log('ok');
`,
  },
  'c-ci-failing-suite': {
    'src/semver.js': String.raw`const parse = (v) => {
  const [core, pre] = String(v).split('-', 2);
  const nums = core.split('.').map(Number);
  return { nums, pre: pre ? pre.split('.') : [] };
};
export function compareSemver(a, b) {
  const pa = parse(a), pb = parse(b);
  for (let i = 0; i < 3; i++) {
    if (pa.nums[i] !== pb.nums[i]) return pa.nums[i] < pb.nums[i] ? -1 : 1;
  }
  if (!pa.pre.length && !pb.pre.length) return 0;
  if (!pa.pre.length) return 1;
  if (!pb.pre.length) return -1;
  const len = Math.max(pa.pre.length, pb.pre.length);
  for (let i = 0; i < len; i++) {
    if (i >= pa.pre.length) return -1;
    if (i >= pb.pre.length) return 1;
    const x = pa.pre[i], y = pb.pre[i];
    const nx = /^\d+$/.test(x) ? Number(x) : null;
    const ny = /^\d+$/.test(y) ? Number(y) : null;
    if (nx !== null && ny !== null) { if (nx !== ny) return nx < ny ? -1 : 1; }
    else if (nx !== null) return -1;
    else if (ny !== null) return 1;
    else if (x !== y) return x < y ? -1 : 1;
  }
  return 0;
}
export function sortSemver(list) {
  return [...list].sort(compareSemver);
}
`,
    'src/env.js': String.raw`export function parseDotEnv(text) {
  const out = {};
  for (const raw of String(text || '').split(/\r?\n/)) {
    let line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    if (line.startsWith('export ')) line = line.slice(7).trim();
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    let val = line.slice(eq + 1).trim();
    if (val.startsWith('"') || val.startsWith("'")) {
      const q = val[0];
      let end = -1;
      for (let i = 1; i < val.length; i++) {
        if (val[i] === '\\' && q === '"') { i++; continue; }
        if (val[i] === q) { end = i; break; }
      }
      val = end >= 0 ? val.slice(1, end) : val.slice(1);
    } else {
      const hash = val.indexOf('#');
      if (hash >= 0) val = val.slice(0, hash).trim();
    }
    out[key] = val;
  }
  return out;
}
`,
    'src/paths.js': String.raw`import path from 'node:path';
export function safeJoin(root, rel) {
  const r = path.resolve(root);
  const target = path.resolve(r, rel);
  const relative = path.relative(r, target);
  if (relative.startsWith('..') || path.isAbsolute(relative)) throw new Error('path escapes root');
  return target;
}
`,
    'src/retry.js': String.raw`export async function withBackoff(fn, { retries = 2, baseMs = 10, schedule = (f, d) => setTimeout(f, d) } = {}) {
  let lastErr;
  for (let i = 0; i <= retries; i++) {
    try { return await fn(i); } catch (e) {
      lastErr = e;
      if (i === retries) break;
      await new Promise((r) => schedule(r, baseMs * (2 ** i)));
    }
  }
  throw lastErr;
}
`,
  },
};
// Bigger reference solutions live as files: scripts/fixtures/coder-solutions/<task id>/<file>.
const SOL_DIR = path.join(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), 'fixtures', 'coder-solutions');
for (const id of fs.existsSync(SOL_DIR) ? fs.readdirSync(SOL_DIR) : []) SOLUTIONS[id] = Object.fromEntries(fs.readdirSync(path.join(SOL_DIR, id), { recursive: true }).filter((f) => fs.statSync(path.join(SOL_DIR, id, f)).isFile()).map((f) => [f.replace(/\\/g, '/'), fs.readFileSync(path.join(SOL_DIR, id, f), 'utf8')]));
check(`CODER_TASKS has at least 40 tasks (${CODER_TASKS.length}) with unique ids`, CODER_TASKS.length >= 40 && new Set(CODER_TASKS.map((t) => t.id)).size === CODER_TASKS.length);
for (const task of CODER_TASKS) {
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), `${task.id}-`));
  task.setup(ws);
  const before = await task.grade(ws, { answer: '' });
  check(`${task.id}: fails on the untouched setup`, !before.pass, before.checks.join('; '));
  for (const [f, t] of Object.entries(SOLUTIONS[task.id])) {
    if (t === null) fs.rmSync(path.join(ws, f), { force: true });
    else { fs.mkdirSync(path.dirname(path.join(ws, f)), { recursive: true }); fs.writeFileSync(path.join(ws, f), t); }
  }
  const after = await task.grade(ws, { answer: '' });
  check(`${task.id}: passes with a correct solution`, after.pass, after.checks.join('; '));
  fs.rmSync(ws, { recursive: true, force: true });
}
console.log(failed ? `\n${failed} check(s) failed` : '\nall checks passed');
process.exitCode = failed ? 1 : 0;
