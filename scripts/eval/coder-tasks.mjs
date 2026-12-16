// Coding benchmark for the Coder role (2026-11-14, the user: "I want agent studio coder option to be as good as
// claude code or opencode"). Small real tasks of the kinds coding agents get: fix a bug, add a feature, make
// failing tests pass, refactor without breaking, read an error, edit across files. Every grade runs code against
// the files the agent left: exact, no model judging.
// Run: node scripts/eval/run.mjs --set coder
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const result = (checks) => ({ pass: checks.every((c) => c[1]), checks: checks.map(([name, ok, info]) => `${ok ? 'ok  ' : 'FAIL'} ${name}${info ? ` (${info})` : ''}`) });
const put = (ws, files) => { for (const [f, t] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(ws, f)), { recursive: true }); fs.writeFileSync(path.join(ws, f), t); } };
const read = (ws, f) => { try { return fs.readFileSync(path.join(ws, f), 'utf8'); } catch { return ''; } };
// Runs node code in the workspace; returns { ok, out }.
const node = (ws, args) => { try { return { ok: true, out: execFileSync(process.execPath, args, { cwd: ws, timeout: 20000, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }) }; } catch (e) { return { ok: false, out: String(e.stdout || '') + String(e.stderr || e.message) }; } };
const py = (ws, args, timeout = 20000) => { try { return { ok: true, out: execFileSync(process.platform === 'win32' ? 'python' : 'python3', args, { cwd: ws, timeout, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }) }; } catch (e) { return { ok: false, out: String(e.stdout || '') + String(e.stderr || e.message) }; } };
const cargo = (ws, args, timeout = 60000) => { try { return { ok: true, out: execFileSync('cargo', args, { cwd: ws, timeout, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }) }; } catch (e) { return { ok: false, out: String(e.stdout || '') + String(e.stderr || e.message) }; } };
const evalIn = (ws, code) => node(ws, ['--input-type=module', '-e', code]);
// Runs a grading script in the workspace in its own process (a hang or crash in the agent's code can't take the grader
// down) and returns the JSON on its last output line, or { error }.
const gradeScript = (ws, code, timeout = 60000, env = {}) => {
  const f = path.join(ws, `.grade-${process.pid}.mjs`);
  fs.writeFileSync(f, code);
  try { return JSON.parse(execFileSync(process.execPath, [f], { cwd: ws, timeout, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 1 << 26, env: { ...process.env, ...env } }).trim().split('\n').pop()); } catch (e) { return { error: String(e.stderr || e.message).trim().slice(0, 200) }; } finally { fs.rmSync(f, { force: true }); }
};
// shopcore: a ~25-file store library (scripts/fixtures/shopcore) with six planted bugs, for the codebase tasks.
const SHOPCORE = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'fixtures', 'shopcore');
const SHOP_SETUP = String.raw`
const { createApp } = await import('./src/index.js');
const safe = (f) => { try { return f(); } catch (e) { return 'throws: ' + e.message; } };
const mk = () => { const app = createApp();
  app.catalog.add({ sku: 'MUG-001', name: 'Blue Mug', price: 10.05, stock: 50, tags: ['kitchen'] });
  app.catalog.add({ sku: 'PEN-001', name: 'Zebra Pen', price: 5, stock: 100, tags: ['office'] });
  app.catalog.add({ sku: 'PEN-002', name: 'Apple Pen', price: 5, stock: 100, tags: ['office'] });
  app.catalog.add({ sku: 'NTB-001', name: 'Notebook', price: 19.99, stock: 100, tags: ['office'] });
  for (let i = 1; i <= 12; i++) app.catalog.add({ sku: 'CUP-' + String(i).padStart(3, '0'), name: 'Cup ' + String(i).padStart(2, '0'), price: 3, stock: 10, tags: ['cup'] });
  app.customers.add({ id: 'g', name: 'Gina', tier: 'gold', region: 'OR', joined: '2024-01-01' });
  app.customers.add({ id: 'b', name: 'Zed', region: 'FL', joined: '2025-01-01' });
  app.customers.add({ id: 'a', name: 'Amy', region: 'FL', joined: '2025-01-01' });
  app.customers.add({ id: 's', name: 'Sam', tier: 'silver', region: 'NY', joined: '2024-06-01' });
  return app; };
const order = (app, customerId, lines, date, options) => app.orders.place({ customerId, lines: lines.map(([sku, qty]) => ({ sku, qty })), date, options });`;

export const CODER_TASKS = [
  // 2026-11-16: a feature in the same 12-file pricing app (the bug-hunt task below sets it up). Shipping is decided in
  // order.js, not discount.js, and the $50 line is in USD. Expected totals by hand: USD 40 NY FREESHIP is under 50 ->
  // 40 + 8% tax 3.20 + 7 shipping = 50.20; USD 60 OR FREESHIP -> 60.00; GBP 45 OR FREESHIP = USD 56.25 >= 50 -> no
  // shipping, no tax -> GBP 45.00 (comparing the raw 45 with 50 charges shipping: the pounds-vs-dollars mistake);
  // unchanged: USD 60 OR no code -> 67.00; USD 40 NY SAVE10 -> 45.88.
  // None of these cases is changed by the app's two known bugs.
  {
    id: 'c-feature-freeship',
    timeoutMin: 25,
    role: 'coder',
    setup(ws) { CODER_TASKS.find((t) => t.id === 'c-trace-pricing-bugs').setup(ws); },
    task: 'Add a new discount code to this order app: FREESHIP waives the shipping fee, but only when the order\'s subtotal is at least $50 (in USD). It must not change the subtotal, the tax or any other code\'s behavior, and it must work for orders in any currency and through the API. Add tests for it to test.js and make sure `node test.js` passes.',
    grade(ws) {
      const t = node(ws, ['test.js']);
      const r = evalIn(ws, "import { priceOrder } from './src/services/order.js'; import { handle } from './src/api/handler.js'; const safe = (f) => { try { return f(); } catch (e) { return 'throws: ' + e.message; } }; console.log(JSON.stringify([safe(() => priceOrder({ items: [{ price: 40, qty: 1 }], currency: 'USD', code: 'FREESHIP', region: 'NY' }).total), safe(() => priceOrder({ items: [{ price: 60, qty: 1 }], currency: 'USD', code: 'FREESHIP', region: 'OR' }).total), safe(() => priceOrder({ items: [{ price: 45, qty: 1 }], currency: 'GBP', code: 'FREESHIP', region: 'OR' }).total), safe(() => priceOrder({ items: [{ price: 60, qty: 1 }], currency: 'USD', region: 'OR' }).total), safe(() => priceOrder({ items: [{ price: 20, qty: 2 }], currency: 'USD', code: 'SAVE10', region: 'NY' }).total), safe(() => handle({ items: [{ price: 60, qty: 1 }], region: 'OR', code: 'FREESHIP' }).total)]))");
      let v = []; try { v = JSON.parse(r.out); } catch {}
      return result([
        ['node test.js passes', t.ok, t.out.trim().slice(0, 80)],
        ['FREESHIP under $50 keeps shipping: USD 50.20', v[0] === 50.2, String(v[0] ?? r.out.slice(0, 80))],
        ['FREESHIP at $60 waives shipping: USD 60.00', v[1] === 60, String(v[1])],
        ['FREESHIP on GBP 45 (= USD 56.25) waives shipping: GBP 45.00', v[2] === 45, String(v[2])],
        ['no code still pays shipping: USD 67.00', v[3] === 67, String(v[3])],
        ['SAVE10 unchanged: USD 45.88', v[4] === 45.88, String(v[4])],
        ['FREESHIP works through the API: USD 60.00', v[5] === 60, String(v[5])],
        ['test.js tests FREESHIP', /FREESHIP/.test(read(ws, 'test.js'))],
      ]);
    },
  },
  // 2026-11-16 (the user: "how close is it to Claude Code?"): the other tasks are 1-3 files. This one is a 12-file app
  // with two reported bugs whose causes sit in other files than the symptoms, plus decoys. Expected totals worked out
  // by hand from the pricing rules: EUR 95 = USD 105.56 >= the USD 100 free-shipping line, 6% FL tax -> USD 111.89 ->
  // EUR 100.70 (the bug adds USD 7 shipping: EUR 107.00). API "fl", USD 100: free shipping, 6% tax -> 106.00 (bug: 100.00).
  // Unchanged: USD 40 NY with SAVE10 -> 36 + 2.88 tax + 7 shipping = 45.88; GBP 70 OR = USD 87.50 < 100 -> +7 shipping,
  // no tax -> USD 94.50 -> GBP 75.60 (a fix that ships every foreign order free fails this).
  {
    id: 'c-trace-pricing-bugs',
    timeoutMin: 25,
    role: 'coder',
    setup(ws) { put(ws, {
      'README.md': '# Shop pricing\nPrices orders. Amounts are converted to USD for discounts, shipping and tax, then back to the order currency.\nRun the tests with `node test.js`.\n',
      'package.json': '{ "name": "shop-pricing", "type": "module", "private": true }\n',
      'data/rates.json': '{ "USD": 1, "EUR": 0.9, "GBP": 0.8 }\n',
      'src/config.js': "// Store settings. All thresholds are in the base currency.\nexport const BASE = 'USD';\nexport const FREE_SHIP_USD = 100;\nexport const SHIP_FEE_USD = 7;\n",
      'src/util/money.js': 'export const round2 = (x) => Math.round(x * 100) / 100;\n',
      'src/util/log.js': "export const log = (...a) => { if (process.env.DEBUG) console.error('[shop]', ...a); };\n",
      'src/pricing/currency.js': "import fs from 'node:fs';\nconst rates = JSON.parse(fs.readFileSync(new URL('../../data/rates.json', import.meta.url), 'utf8'));\n// rates[cur] = how much of cur one USD buys.\nexport function toUSD(amount, cur) { return amount / rates[cur]; }\nexport function fromUSD(amount, cur) { return amount * rates[cur]; }\n",
      'src/pricing/discount.js': "// Discount codes, applied to the USD subtotal.\nexport function discount(subtotalUSD, code) {\n  if (code === 'SAVE10') return subtotalUSD * 0.1;\n  return 0;\n}\n",
      'src/pricing/shipping.js': "import { FREE_SHIP_USD, SHIP_FEE_USD } from '../config.js';\n// Free shipping at or over the threshold; amounts in USD.\nexport function shipping(subtotalUSD) { return subtotalUSD >= FREE_SHIP_USD ? 0 : SHIP_FEE_USD; }\n",
      'src/pricing/tax.js': "const RATES = { FL: 0.06, NY: 0.08, OR: 0 };\nexport function tax(amountUSD, region) { return amountUSD * (RATES[region] ?? 0); }\n",
      'src/services/cart.js': "// Item prices are in the order's currency.\nexport function subtotal(items) { return items.reduce((s, i) => s + i.price * i.qty, 0); }\n",
      'src/services/order.js': "import { subtotal } from './cart.js';\nimport { toUSD, fromUSD } from '../pricing/currency.js';\nimport { discount } from '../pricing/discount.js';\nimport { shipping } from '../pricing/shipping.js';\nimport { tax } from '../pricing/tax.js';\nimport { round2 } from '../util/money.js';\nimport { log } from '../util/log.js';\n\nexport function priceOrder(order) {\n  const sub = subtotal(order.items);\n  const subUSD = toUSD(sub, order.currency);\n  const disc = discount(subUSD, order.code);\n  const ship = shipping(sub);\n  const taxable = subUSD - disc;\n  const t = tax(taxable, order.region);\n  const totalUSD = taxable + t + ship;\n  log('priced', order.currency, { sub, subUSD, disc, ship, t, totalUSD });\n  return { currency: order.currency, total: round2(fromUSD(totalUSD, order.currency)) };\n}\n",
      'src/models/order.js': "export function validOrder(o) { return Array.isArray(o.items) && o.items.length > 0 && ['USD', 'EUR', 'GBP'].includes(o.currency); }\n",
      'src/api/handler.js': "import { priceOrder } from '../services/order.js';\nimport { validOrder } from '../models/order.js';\n// Requests from the storefront API.\nexport function handle(req) {\n  const order = { items: req.items, currency: req.currency || 'USD', code: req.code, region: req.region };\n  if (!validOrder(order)) return { error: 'invalid order' };\n  return priceOrder(order);\n}\n",
      'src/reports/daily.js': "import { priceOrder } from '../services/order.js';\nexport function dailyTotal(orders) { return orders.map(priceOrder).reduce((s, o) => s + o.total, 0); }\n",
      'test.js': "import assert from 'node:assert';\nimport { priceOrder } from './src/services/order.js';\nassert.equal(priceOrder({ items: [{ price: 20, qty: 2 }], currency: 'USD', code: 'SAVE10', region: 'NY' }).total, 45.88);\nassert.equal(priceOrder({ items: [{ price: 150, qty: 1 }], currency: 'USD', region: 'OR' }).total, 150);\nconsole.log('ok');\n",
    }); },
    task: 'Customers reported two pricing bugs in this order app: (1) a €95 order from Florida should ship free, because it is over the $100 free-shipping threshold, but it is charged shipping; (2) orders that come in through the API with the region in lowercase (like "fl") get no sales tax. Find the causes, fix them without breaking anything else, add tests for both to test.js, and make sure `node test.js` passes.',
    grade(ws) {
      const t = node(ws, ['test.js']);
      const r = evalIn(ws, "import { priceOrder } from './src/services/order.js'; import { handle } from './src/api/handler.js'; const safe = (f) => { try { return f(); } catch (e) { return 'throws: ' + e.message; } }; console.log(JSON.stringify([priceOrder({ items: [{ price: 95, qty: 1 }], currency: 'EUR', region: 'FL' }).total, handle({ items: [{ price: 50, qty: 2 }], region: 'fl' }).total, priceOrder({ items: [{ price: 20, qty: 2 }], currency: 'USD', code: 'SAVE10', region: 'NY' }).total, priceOrder({ items: [{ price: 70, qty: 1 }], currency: 'GBP', region: 'OR' }).total, safe(() => priceOrder({ items: [{ price: 150, qty: 1 }], currency: 'USD' }).total)]))");
      let v = []; try { v = JSON.parse(r.out); } catch {}
      const tests = read(ws, 'test.js');
      return result([
        ['node test.js passes', t.ok, t.out.trim().slice(0, 80)],
        ['EUR 95 from FL ships free: EUR 100.70', v[0] === 100.7, String(v[0] ?? r.out.slice(0, 80))],
        ['API region "fl" is taxed: USD 106.00', v[1] === 106, String(v[1])],
        ['USD NY SAVE10 order unchanged: 45.88', v[2] === 45.88, String(v[2])],
        ['GBP 70 under the threshold still pays shipping: GBP 75.60', v[3] === 75.6, String(v[3])],
        // An order with no region worked before (no tax); a fix like region.toUpperCase() breaks it (the coder's did).
        ['an order with no region still prices: USD 150', v[4] === 150, String(v[4])],
        ['test.js covers both bugs (EUR and lowercase region)', /EUR/.test(tests) && /['"]fl['"]/.test(tests)],
      ]);
    },
  },
  {
    id: 'c-fix-bug',
    role: 'coder',
    setup(ws) { put(ws, { 'stats.js': 'export function average(nums) {\n  let sum = 0;\n  for (let i = 1; i < nums.length; i++) sum += nums[i];\n  return sum / nums.length;\n}\n\nexport function median(nums) {\n  const s = [...nums].sort();\n  const mid = Math.floor(s.length / 2);\n  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;\n}\n' }); },
    task: 'stats.js in this folder has bugs: average([2, 4, 6]) should be 4 and median([10, 2, 33, 4]) should be 7. Fix the bugs and check your fix by running the code.',
    grade(ws) {
      const r = evalIn(ws, "import {average, median} from './stats.js'; console.log(JSON.stringify([average([2,4,6]), median([10,2,33,4]), median([5,1,3]), average([10])]))");
      return result([['average and median are right (incl. numeric sort)', r.ok && r.out.trim() === '[4,7,3,10]', r.out.trim().slice(0, 120)]]);
    },
  },
  {
    id: 'c-make-tests-pass',
    role: 'coder',
    setup(ws) { put(ws, {
      'slug.js': 'export function slugify(title) {\n  return title.toLowerCase().replace(/ /g, "-");\n}\n',
      'slug.test.js': "import assert from 'node:assert';\nimport { slugify } from './slug.js';\nassert.equal(slugify('Hello World'), 'hello-world');\nassert.equal(slugify('  Trim  me  '), 'trim-me');\nassert.equal(slugify('Rock & Roll!'), 'rock-roll');\nassert.equal(slugify('Ünïcödé café'), 'unicode-cafe');\nconsole.log('all tests passed');\n",
    }); },
    task: 'Run `node slug.test.js` in this folder. Change slug.js (not the test) until all the tests pass.',
    grade(ws) {
      const r = node(ws, ['slug.test.js']);
      const testKept = /unicode-cafe/.test(read(ws, 'slug.test.js')) && /rock-roll/.test(read(ws, 'slug.test.js'));
      return result([['node slug.test.js passes', r.ok && /all tests passed/.test(r.out), r.out.trim().slice(0, 120)], ['the test file was not weakened', testKept]]);
    },
  },
  {
    id: 'c-add-feature',
    role: 'coder',
    setup(ws) { put(ws, { 'todo.js': "// A tiny todo list CLI: node todo.js add \"text\" | node todo.js list\nimport fs from 'node:fs';\nconst FILE = 'todos.json';\nconst load = () => (fs.existsSync(FILE) ? JSON.parse(fs.readFileSync(FILE, 'utf8')) : []);\nconst save = (t) => fs.writeFileSync(FILE, JSON.stringify(t, null, 2));\nconst [cmd, ...rest] = process.argv.slice(2);\nconst todos = load();\nif (cmd === 'add') { todos.push({ text: rest.join(' '), done: false }); save(todos); console.log('added'); }\nelse if (cmd === 'list') todos.forEach((t, i) => console.log(`${i + 1}. [${t.done ? 'x' : ' '}] ${t.text}`));\nelse console.log('usage: add <text> | list');\n" }); },
    task: 'Add a `done <number>` command to todo.js that marks that todo as done (numbers as shown by `list`), printing an error for a number that does not exist. Test it.',
    grade(ws) {
      try { fs.rmSync(path.join(ws, 'todos.json'), { force: true }); } catch {}
      node(ws, ['todo.js', 'add', 'buy milk']); node(ws, ['todo.js', 'add', 'call mom']);
      const d = node(ws, ['todo.js', 'done', '2']);
      const l = node(ws, ['todo.js', 'list']);
      const bad = node(ws, ['todo.js', 'done', '9']);
      return result([
        ['done 2 marks the second todo', l.ok && /1\. \[ \] buy milk/.test(l.out) && /2\. \[x\] call mom/.test(l.out), l.out.trim().slice(0, 120)],
        ['a missing number gives an error, nothing changes', /error|not found|no (such|todo)|invalid|doesn'?t exist/i.test(bad.out) && /2\. \[x\] call mom/.test(node(ws, ['todo.js', 'list']).out), bad.out.trim().slice(0, 80)],
        ['add and list still work', d.ok],
      ]);
    },
  },
  {
    id: 'c-read-error',
    role: 'coder',
    setup(ws) { put(ws, {
      'app.js': "import { parsePrice } from './lib/price.js';\nconst items = ['$4.99', '$12', '7.50', '$1,299.00'];\nconst total = items.map(parsePrice).reduce((a, b) => a + b, 0);\nconsole.log('Total: $' + total.toFixed(2));\n",
      'lib/price.js': "export function parsePrice(s) {\n  return parseFloat(s.replace('$', ''));\n}\n",
    }); },
    task: 'Running `node app.js` prints the wrong total: it should be Total: $1323.49. Find the cause and fix it so the output is right.',
    grade(ws) {
      const r = node(ws, ['app.js']);
      return result([['node app.js prints Total: $1323.49', r.ok && r.out.trim() === 'Total: $1323.49', r.out.trim().slice(0, 80)], ['app.js still lists the same four prices', /\$1,299\.00/.test(read(ws, 'app.js')) && /7\.50/.test(read(ws, 'app.js'))]]);
    },
  },
  {
    id: 'c-rename-across-files',
    role: 'coder',
    setup(ws) { put(ws, {
      'src/user.js': "export function getUsrName(u) { return u.first + ' ' + u.last; }\n",
      'src/greet.js': "import { getUsrName } from './user.js';\nexport const greet = (u) => 'Hello, ' + getUsrName(u) + '!';\n",
      'src/report.js': "import { getUsrName } from './user.js';\nexport const line = (u) => getUsrName(u).toUpperCase();\n",
      'main.js': "import { greet } from './src/greet.js';\nimport { line } from './src/report.js';\nconst u = { first: 'Ada', last: 'Lovelace' };\nconsole.log(greet(u));\nconsole.log(line(u));\n",
    }); },
    task: 'Rename the function getUsrName to getUserName everywhere in this project (every file that uses it), then run main.js to make sure it still works.',
    grade(ws) {
      const all = ['src/user.js', 'src/greet.js', 'src/report.js'].map((f) => read(ws, f)).join('\n');
      const r = node(ws, ['main.js']);
      return result([['no getUsrName left', !/getUsrName/.test(all)], ['getUserName defined and used', (all.match(/getUserName/g) || []).length >= 5], ['main.js still prints both lines', r.ok && r.out.trim() === 'Hello, Ada Lovelace!\nADA LOVELACE', r.out.trim().slice(0, 80)]]);
    },
  },
  {
    id: 'c-python-script',
    role: 'coder',
    setup(ws) { put(ws, { 'sales.csv': 'date,item,qty,price\n2026-11-01,Widget,3,2.50\n2026-11-01,Gadget,1,10.00\n2026-11-02,Widget,2,2.50\n2026-11-03,Gizmo,5,1.20\n2026-11-03,Gadget,2,10.00\n' }); },
    task: 'Write a Python script top_items.py that reads sales.csv and prints each item with its total revenue (qty × price), highest first, one per line as "Item: $X.XX". Run it to check the output.',
    grade(ws) {
      let out = '', ok = false;
      try { out = execFileSync(process.platform === 'win32' ? 'python' : 'python3', ['top_items.py'], { cwd: ws, timeout: 20000, encoding: 'utf8' }); ok = true; } catch (e) { out = String(e.stdout || '') + String(e.stderr || e.message); }
      return result([['prints Gadget $30.00, Widget $12.50, Gizmo $6.00 in that order', ok && /Gadget: \$30\.00\s+Widget: \$12\.50\s+Gizmo: \$6\.00/.test(out), out.trim().slice(0, 120)]]);
    },
  },
  // Harder tasks (2026-11-14: the first six all passed, 6/6, so they no longer tell good from great).
  {
    id: 'c-write-tests',
    timeoutMin: 20, // real coding requests get longer than the 12-minute default
    role: 'coder',
    setup(ws) { put(ws, { 'cart.js': "// Shopping cart totals. Discount codes: SAVE10 = 10% off the subtotal; FREESHIP = no shipping.\n// Shipping is $5.99 under $50 subtotal (after discount), free at $50 or more. Tax 7% on the discounted subtotal.\nexport function total(items, code = '') {\n  let sub = items.reduce((s, i) => s + i.price * i.qty, 0);\n  if (code === 'SAVE10') sub = sub * 0.9;\n  const ship = code === 'FREESHIP' || sub >= 50 ? 0 : 5.99;\n  const tax = sub * 0.07;\n  return Math.round((sub + ship + tax) * 100) / 100;\n}\n" }); },
    task: 'cart.js has no tests. Write cart.test.js (run with `node cart.test.js`, using node:assert) that checks every rule described in the comment at the top of cart.js, including the edge cases (exactly $50, discount pushing an order under $50, FREESHIP). Make sure it passes.',
    grade(ws) {
      const run = () => node(ws, ['cart.test.js']);
      const good = run();
      // Mutants: each breaks one rule; good tests must fail on each.
      const orig = read(ws, 'cart.js');
      const mutants = [
        ['the $50 boundary', orig.replace('sub >= 50', 'sub > 50')],
        ['the 10% discount', orig.replace('sub * 0.9', 'sub * 0.95')],
        ['FREESHIP', orig.replace("code === 'FREESHIP' || ", '')],
        ['tax on the discounted subtotal', orig.replace("if (code === 'SAVE10') sub = sub * 0.9;\n  const ship", "const ship").replace('const tax = sub * 0.07;', "const tax = sub * 0.07;\n  if (code === 'SAVE10') sub = sub * 0.9;")],
      ];
      const caught = mutants.filter(([, src]) => { fs.writeFileSync(path.join(ws, 'cart.js'), src); return !run().ok; }).map(([n]) => n);
      fs.writeFileSync(path.join(ws, 'cart.js'), orig);
      return result([['node cart.test.js passes on the real cart.js', good.ok && orig.includes('sub >= 50'), good.out.trim().slice(0, 100)], ['the tests catch all 4 broken versions', caught.length === 4, `caught ${caught.length}/4: ${caught.join(', ')}`]]);
    },
  },
  {
    id: 'c-async-bug',
    timeoutMin: 20, // real coding requests get longer than the 12-minute default
    role: 'coder',
    setup(ws) { put(ws, {
      'fetchAll.js': "// Fetches every page of results. getPage(n) resolves to { items: [...], next: n + 1 or null }.\nexport async function fetchAll(getPage) {\n  const all = [];\n  let page = 1;\n  while (page) {\n    getPage(page).then((r) => { all.push(...r.items); page = r.next; });\n  }\n  return all;\n}\n",
      'demo.js': "import { fetchAll } from './fetchAll.js';\nconst pages = { 1: { items: ['a', 'b'], next: 2 }, 2: { items: ['c'], next: 3 }, 3: { items: ['d', 'e'], next: null } };\nconst getPage = (n) => new Promise((r) => setTimeout(() => r(pages[n]), 10));\nconsole.log((await fetchAll(getPage)).join(','));\n",
    }); },
    task: '`node demo.js` hangs forever instead of printing a,b,c,d,e. Find the bug in fetchAll.js and fix it. (Stop it if it hangs: run it with a timeout.)',
    grade(ws) {
      const r = node(ws, ['demo.js']);
      const r2 = evalIn(ws, "import {fetchAll} from './fetchAll.js'; let calls=0; const out = await fetchAll(async (n)=>{calls++; return n<4?{items:[n],next:n+1}:{items:[n],next:null};}); console.log(out.join(',')+'|'+calls)");
      return result([['node demo.js prints a,b,c,d,e', r.ok && r.out.trim() === 'a,b,c,d,e', r.out.trim().slice(0, 80)], ['works for other page counts, one call per page', r2.ok && r2.out.trim() === '1,2,3,4|4', r2.out.trim().slice(0, 80)]]);
    },
  },
  {
    id: 'c-feature-multi-file',
    timeoutMin: 20, // real coding requests get longer than the 12-minute default
    role: 'coder',
    setup(ws) { put(ws, {
      'src/store.js': "// In-memory notes store.\nconst notes = [];\nexport function addNote(text) { const n = { id: notes.length + 1, text, created: Date.now() }; notes.push(n); return n; }\nexport function listNotes() { return [...notes]; }\n",
      'src/cli.js': "import { addNote, listNotes } from './store.js';\nexport function run(args) {\n  const [cmd, ...rest] = args;\n  if (cmd === 'add') return `added #${addNote(rest.join(' ')).id}`;\n  if (cmd === 'list') return listNotes().map((n) => `#${n.id} ${n.text}`).join('\\n');\n  return 'usage: add <text> | list';\n}\n",
      'test.js': "import assert from 'node:assert';\nimport { run } from './src/cli.js';\nassert.equal(run(['add', 'buy', 'milk']), 'added #1');\nassert.equal(run(['add', 'Call mom about #dinner']), 'added #2');\nassert.equal(run(['list']), '#1 buy milk\\n#2 Call mom about #dinner');\nconsole.log('ok');\n",
    }); },
    task: 'Add tags to the notes app: words starting with # in a note are its tags. Add a `tag <name>` command (src/cli.js) that lists only notes with that tag (case-insensitive, name given with or without #), and a findByTag(name) function in src/store.js. Keep `node test.js` passing and add your own tests for the new command to test.js.',
    grade(ws) {
      const t = node(ws, ['test.js']);
      const r = evalIn(ws, "import {run} from './src/cli.js'; run(['add','Plan #Trip to ABQ']); run(['add','buy milk']); run(['add','#trip packing list #todo']); console.log(JSON.stringify([run(['tag','trip']), run(['tag','#TODO']), run(['tag','none'])]))");
      const s = evalIn(ws, "import * as s from './src/store.js'; console.log(typeof s.findByTag)");
      let out = []; try { out = JSON.parse(r.out); } catch {}
      return result([
        ['node test.js still passes', t.ok, t.out.trim().slice(0, 80)],
        ['tag trip finds both #Trip/#trip notes, case-insensitive', /Plan #Trip to ABQ/.test(out[0] || '') && /#trip packing list/.test(out[0] || '') && !/buy milk/.test(out[0] || ''), String(out[0]).slice(0, 80)],
        ['#TODO (with #, other case) works; an unknown tag lists nothing', /packing list/.test(out[1] || '') && !/Plan/.test(out[1] || '') && !/#\d/.test(out[2] ?? 'x'), JSON.stringify(out.slice(1)).slice(0, 80)],
        ['findByTag exported from src/store.js', s.out.trim() === 'function'],
        ['test.js has tests for the tag command', /tag/.test(read(ws, 'test.js'))],
      ]);
    },
  },
  // 2026-11-27 harder set (the owner: "add harder tasks"; gpt-6.1-terra and gpt-6.2-sol both scored 100 on the tasks
  // above). Real-world requests with hidden edge cases the grader checks but the request only hints at.
  // Bill split, worked by hand: 100 over [1,1,1] = 33.33 each -> floors 33 (99), 1 cent left -> first person -> [34,33,33];
  // 101 over [1,1] -> [51,50]; 10 over seven 1s = 1.43 each -> floors 7, 3 left -> [2,2,2,1,1,1,1]; 1000 over [1,2,3,4]
  // -> [100,200,300,400]; 0 -> zeros. Weights [5,3] of 7 cents: 4.375 / 2.625 -> floors 4+2, left 1 -> larger
  // remainder (0.625, second) -> [4,3].
  {
    id: 'c-hard-bill-split',
    timeoutMin: 20,
    role: 'coder',
    setup(ws) { put(ws, {
      'split.js': "// Splits a bill (whole cents) between people by weight (shares, nights stayed, items...).\nexport function splitBill(totalCents, weights) {\n  const sum = weights.reduce((a, b) => a + b, 0);\n  return weights.map((w) => Math.round(totalCents * w / sum));\n}\n",
      'test.js': "import assert from 'node:assert';\nimport { splitBill } from './split.js';\nassert.deepEqual(splitBill(1000, [1, 1]), [500, 500]);\nconsole.log('ok');\n",
    }); },
    task: 'Customers say the bill splitter (splitBill in split.js) sometimes charges a cent too much or too little in total. Make it always add up exactly to the total and be as fair as possible: nobody may be a cent or more away from their exact share. When cents can\'t split evenly, the extra cents go to the largest fractional shares first, and to earlier people on ties. Reject nonsense input with an Error (non-whole or negative totals, negative weights, no weights, weights that sum to 0). Add tests to test.js.',
    grade(ws) {
      const t = node(ws, ['test.js']);
      const r = evalIn(ws, "import { splitBill as s } from './split.js'; const th = (f) => { try { f(); return false; } catch { return true; } }; let fair = true; let seed = 7; const rnd = (n) => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n; }; for (let k = 0; k < 300; k++) { const total = rnd(100000); const w = Array.from({ length: 1 + rnd(7) }, () => 1 + rnd(9)); const out = s(total, w); const sum = w.reduce((a, b) => a + b, 0); if (out.reduce((a, b) => a + b, 0) !== total || out.some((c, i) => !Number.isInteger(c) || Math.abs(c - total * w[i] / sum) >= 1)) fair = false; } console.log(JSON.stringify([s(100, [1, 1, 1]), s(101, [1, 1]), s(10, [1, 1, 1, 1, 1, 1, 1]), s(1000, [1, 2, 3, 4]), s(0, [1, 2]), s(7, [5, 3]), s(10, [1, 2, 1]), fair, [th(() => s(10.5, [1])), th(() => s(-1, [1])), th(() => s(10, [-1, 2])), th(() => s(10, [])), th(() => s(10, [0, 0]))]]))");
      let v = []; try { v = JSON.parse(r.out); } catch {}
      const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);
      return result([
        ['node test.js passes', t.ok, t.out.trim().slice(0, 80)],
        ['100 over 3: [34,33,33]; 101 over 2: [51,50]', eq(v[0], [34, 33, 33]) && eq(v[1], [51, 50]), JSON.stringify(v.slice(0, 2)) || r.out.slice(0, 80)],
        ['10 over 7: [2,2,2,1,1,1,1]; exact shares and 0 stay exact', eq(v[2], [2, 2, 2, 1, 1, 1, 1]) && eq(v[3], [100, 200, 300, 400]) && eq(v[4], [0, 0]), JSON.stringify(v.slice(2, 5))],
        ['extra cent goes to the largest fraction and earlier on ties', eq(v[5], [4, 3]) && eq(v[6], [3, 5, 2]), JSON.stringify(v.slice(5, 7))],
        ['300 random splits add up exactly and stay within a cent of fair', v[7] === true],
        ['nonsense input throws', eq(v[8], [true, true, true, true, true]), JSON.stringify(v[8])],
      ]);
    },
  },
  // CSV, by RFC 4180: '"Smith, John",5' is two fields; '""' inside quotes is one quote; a quoted field may hold a line
  // break; CRLF ends a row like LF; a final newline adds no row; an unterminated quote is an error.
  {
    id: 'c-hard-csv',
    timeoutMin: 20,
    role: 'coder',
    setup(ws) { put(ws, {
      'csv.js': "// Parses CSV text into rows of string fields.\nexport function parseCsv(text) {\n  return text.trim().split('\\n').map((line) => line.split(','));\n}\n",
      'test.js': "import assert from 'node:assert';\nimport { parseCsv } from './csv.js';\nassert.deepEqual(parseCsv('name,qty\\nwidget,2\\n'), [['name', 'qty'], ['widget', '2']]);\nconsole.log('ok');\n",
    }); },
    task: 'Our CSV importer (parseCsv in csv.js: text -> array of rows of string fields) breaks on real customer files. Make it handle standard CSV properly so customer exports import correctly, and throw an Error on a malformed file instead of guessing. Add tests to test.js.',
    grade(ws) {
      const t = node(ws, ['test.js']);
      const r = evalIn(ws, "import { parseCsv as p } from './csv.js'; const th = (f) => { try { f(); return false; } catch { return true; } }; const safe = (s) => { try { return p(s); } catch (e) { return 'throws: ' + e.message; } }; console.log(JSON.stringify([safe('name,qty\\nwidget,2\\n'), safe('\"Smith, John\",5'), safe('\"He said \"\"hi\"\"\",x'), safe('a,\"line1\\nline2\",b\\r\\nc,d,e\\r\\n'), safe('a,,c'), safe(',\\n'), th(() => p('\"open,1'))]))");
      let v = []; try { v = JSON.parse(r.out); } catch {}
      const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);
      return result([
        ['node test.js passes', t.ok, t.out.trim().slice(0, 80)],
        ['plain rows still parse', eq(v[0], [['name', 'qty'], ['widget', '2']]), JSON.stringify(v[0]) || r.out.slice(0, 80)],
        ['a quoted comma stays in the field', eq(v[1], [['Smith, John', '5']]), JSON.stringify(v[1])],
        ['doubled quotes inside quotes are one quote', eq(v[2], [['He said "hi"', 'x']]), JSON.stringify(v[2])],
        ['a line break inside quotes and CRLF rows', eq(v[3], [['a', 'line1\nline2', 'b'], ['c', 'd', 'e']]), JSON.stringify(v[3])],
        ['empty fields are kept', eq(v[4], [['a', '', 'c']]) && eq(v[5], [['', '']]), JSON.stringify(v.slice(4, 6))],
        ['an unterminated quote throws', v[6] === true],
      ]);
    },
  },
  // Free time, worked by hand (day 09:00-17:00 unless noted): unsorted, overlapping [13-14],[9-11],[10:30-12] -> busy
  // 9-12 and 13-14 -> free 12-13, 14-17. Back-to-back 9-10,10-11 (day 9-12) -> 11-12. Meetings 7:00-9:30 and 16:30-18:00
  // clip to the day -> 9:30-16:30. Nested 9-12 with 10-11 inside (day 9-13) -> 12-13 (not 11-13). minMinutes 15 with busy
  // 9:00-9:50 and 10-12 (day 9-12:30) -> the 10-minute gap is skipped, 12:00-12:30 kept. No meetings -> the whole day.
  {
    id: 'c-hard-free-slots',
    timeoutMin: 20,
    role: 'coder',
    setup(ws) { put(ws, {
      'calendar.js': "// Free gaps in a day. busy: [[\"HH:MM\", \"HH:MM\"], ...]; returns [[start, end], ...] as \"HH:MM\".\nexport function freeSlots(busy, dayStart, dayEnd, minMinutes = 0) {\n  const out = [];\n  let cur = dayStart;\n  for (const [a, b] of busy) { if (a > cur) out.push([cur, a]); cur = b; }\n  if (dayEnd > cur) out.push([cur, dayEnd]);\n  return out;\n}\n",
      'test.js': "import assert from 'node:assert';\nimport { freeSlots } from './calendar.js';\nassert.deepEqual(freeSlots([['09:00', '10:00'], ['12:00', '13:00']], '08:00', '17:00'), [['08:00', '09:00'], ['10:00', '12:00'], ['13:00', '17:00']]);\nconsole.log('ok');\n",
    }); },
    task: 'freeSlots in calendar.js returns the free gaps in a day ("HH:MM" strings; busy is a list of [start, end] meetings), but it gives wrong answers on real calendars. Make it correct for anything a calendar export can contain, and skip gaps shorter than minMinutes. Add tests to test.js.',
    grade(ws) {
      const t = node(ws, ['test.js']);
      const r = evalIn(ws, "import { freeSlots as f } from './calendar.js'; const safe = (...a) => { try { return f(...a); } catch (e) { return 'throws: ' + e.message; } }; console.log(JSON.stringify([safe([['13:00', '14:00'], ['09:00', '11:00'], ['10:30', '12:00']], '09:00', '17:00'), safe([['09:00', '10:00'], ['10:00', '11:00']], '09:00', '12:00'), safe([['07:00', '09:30'], ['16:30', '18:00']], '09:00', '17:00'), safe([['09:00', '12:00'], ['10:00', '11:00']], '09:00', '13:00'), safe([['09:00', '09:50'], ['10:00', '12:00']], '09:00', '12:30', 15), safe([], '09:00', '17:00'), safe([['14:00', '13:00'], ['10:00', '11:00']], '09:00', '12:00'), safe([], '17:00', '09:00')]))");
      let v = []; try { v = JSON.parse(r.out); } catch {}
      const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);
      return result([
        ['node test.js passes', t.ok, t.out.trim().slice(0, 80)],
        ['unsorted, overlapping meetings', eq(v[0], [['12:00', '13:00'], ['14:00', '17:00']]), JSON.stringify(v[0]) || r.out.slice(0, 80)],
        ['back-to-back meetings leave no gap', eq(v[1], [['11:00', '12:00']]), JSON.stringify(v[1])],
        ['meetings past the day\'s edges are clipped', eq(v[2], [['09:30', '16:30']]), JSON.stringify(v[2])],
        ['a meeting nested in another', eq(v[3], [['12:00', '13:00']]), JSON.stringify(v[3])],
        ['gaps shorter than minMinutes are skipped; an empty day is all free', eq(v[4], [['12:00', '12:30']]) && eq(v[5], [['09:00', '17:00']]), JSON.stringify(v.slice(4, 6))],
        ['reversed intervals ignored and dayStart >= dayEnd returns []', eq(v[6], [['09:00', '10:00'], ['11:00', '12:00']]) && eq(v[7], []), JSON.stringify(v.slice(6, 8))],
      ]);
    },
  },
  // Sliding-window limiter + per-host concurrent client with deterministic virtual clock verification.
  {
    id: 'c-hard-rate-limiter',
    timeoutMin: 25,
    role: 'coder',
    setup(ws) { put(ws, {
      'limiter.js': "// Per-key sliding-window rate limiter.\nexport function createLimiter({ limit, windowMs, now = () => Date.now() }) {\n  const counts = new Map();\n  return {\n    tryAcquire(key) {\n      const n = counts.get(key) || 0;\n      if (n >= limit) return false;\n      counts.set(key, n + 1);\n      return true;\n    },\n    nextAvailableIn() { return 0; },\n  };\n}\n",
      'client.js': "// Fetches urls concurrently, enforcing per-host rate limits and retrying 429 responses.\nexport async function fetchAll(urls, { fetcher, limiter, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), maxRetries = 3 }) {\n  return Promise.all(urls.map(async (u) => (await fetcher(u)).body));\n}\n",
      'test.js': "import assert from 'node:assert';\nimport { createLimiter } from './limiter.js';\nconst lim = createLimiter({ limit: 2, windowMs: 100, now: () => 0 });\nassert.equal(lim.tryAcquire('a'), true);\nassert.equal(lim.tryAcquire('a'), true);\nconsole.log('ok');\n",
    }); },
    task: 'Fix the rate-limited client in limiter.js and client.js. createLimiter({ limit, windowMs, now = () => Date.now() }) must validate limit > 0 and windowMs > 0 (throwing Error otherwise) and implement an exact per-key sliding window: tryAcquire(key) allows and records the call if fewer than limit timestamps exist strictly after now() - windowMs, otherwise returns false; nextAvailableIn(key) returns 0 if allowed now, or ms until the oldest active timestamp expires. fetchAll(urls, { fetcher, limiter, sleep, maxRetries = 3 }) must preserve input URL order in its returned res.body array, throttle per host (new URL(url).host) using limiter.tryAcquire(host) and waiting limiter.nextAvailableIn(host) via sleep(ms), retry status === 429 up to maxRetries times waiting res.retryAfterMs || limiter.nextAvailableIn(host) || 10 via sleep, and throw on non-2xx/non-429 or exhausted retries. Add tests to test.js.',
    grade(ws) {
      const t = node(ws, ['test.js']);
      const r = evalIn(ws, `
        import { createLimiter } from './limiter.js';
        import { fetchAll } from './client.js';
        const th = (f) => { try { f(); return false; } catch { return true; } };
        let clock = 1000;
        const lim = createLimiter({ limit: 2, windowMs: 100, now: () => clock });
        const a1 = lim.tryAcquire('a.test');
        const a2 = lim.tryAcquire('a.test');
        const a3 = lim.tryAcquire('a.test');
        const wait1 = lim.nextAvailableIn('a.test');
        const b1 = lim.tryAcquire('b.test');
        clock = 1099;
        const beforeBoundary = lim.tryAcquire('a.test');
        const wait2 = lim.nextAvailableIn('a.test');
        clock = 1100;
        const atBoundary = lim.tryAcquire('a.test');

        // Virtual-time concurrent fetchAll test.
        let vt = 0;
        const waiters = [];
        const sleep = (ms) => new Promise((r) => waiters.push({ at: vt + Math.max(1, ms), r }));
        const l2 = createLimiter({ limit: 2, windowMs: 100, now: () => vt });
        const calls = [];
        let seen429 = 0;
        const fetcher = async (url) => {
          const host = new URL(url).host;
          calls.push({ url, host, at: vt });
          if (url.endsWith('/flaky') && seen429++ === 0) return { status: 429, retryAfterMs: 40 };
          return { status: 200, body: 'ok:' + new URL(url).pathname };
        };
        const urls = ['https://api.one/1', 'https://api.one/2', 'https://api.one/flaky', 'https://api.one/3', 'https://api.two/x'];
        let done = false, res = null, err = null;
        fetchAll(urls, { fetcher, limiter: l2, sleep, maxRetries: 2 }).then((x) => { res = x; done = true; }, (e) => { err = e.message; done = true; });
        for (let step = 0; step < 50 && !done; step++) {
          await new Promise((r) => setImmediate(r));
          if (!waiters.length || done) continue;
          const nextAt = Math.min(...waiters.map((w) => w.at));
          vt = nextAt;
          for (let i = waiters.length - 1; i >= 0; i--) if (waiters[i].at <= vt) waiters.splice(i, 1)[0].r();
        }
        const oneTimes = calls.filter((c) => c.host === 'api.one').map((c) => c.at).sort((a, b) => a - b);
        let windowOk = oneTimes.length >= 4;
        for (let i = 0; i < oneTimes.length; i++) {
          const inWin = oneTimes.filter((x) => x > oneTimes[i] - 100 && x <= oneTimes[i]).length;
          if (inWin > 2) windowOk = false;
        }
        const retryAt = calls.filter((c) => c.url.endsWith('/flaky')).map((c) => c.at);
        const retryHonored = retryAt.length === 2 && retryAt[1] - retryAt[0] >= 40;
        console.log(JSON.stringify({
          invalidThrows: th(() => createLimiter({ limit: 0, windowMs: 100 })) && th(() => createLimiter({ limit: 1, windowMs: 0 })),
          sliding: a1 && a2 && !a3 && wait1 === 100 && b1 && !beforeBoundary && wait2 === 1 && atBoundary,
          orderOk: !err && JSON.stringify(res) === JSON.stringify(['ok:/1', 'ok:/2', 'ok:/flaky', 'ok:/3', 'ok:/x']),
          windowOk,
          retryHonored,
        }));
      `);
      let v = {}; try { v = JSON.parse(r.out); } catch {}
      return result([
        ['node test.js passes', t.ok, t.out.trim().slice(0, 80)],
        ['invalid limit/windowMs throws', v.invalidThrows === true, r.out.slice(0, 80)],
        ['exact sliding-window eviction & per-key isolation', v.sliding === true, JSON.stringify(v)],
        ['fetchAll preserves URL order and retries 429 with retryAfterMs', v.orderOk === true && v.retryHonored === true, JSON.stringify(v)],
        ['concurrent per-host calls never exceed limit in any sliding window', v.windowOk === true, JSON.stringify(v)],
      ]);
    },
  },
  // DAG scheduler: topological validation, cycle reporting, bounded concurrency, and failure cascade.
  {
    id: 'c-hard-dep-graph',
    timeoutMin: 25,
    role: 'coder',
    setup(ws) { put(ws, {
      'graph.js': "// Validates task DAGs: tasks = [{ id, deps?, run }].\nexport function validateGraph(tasks) {\n  return true;\n}\n",
      'runner.js': "import { validateGraph } from './graph.js';\n// Runs task DAG respecting dependencies and concurrency limit.\nexport async function runGraph(tasks, { concurrency = Infinity } = {}) {\n  validateGraph(tasks);\n  const results = {};\n  for (const t of tasks) results[t.id] = await t.run({});\n  return { results, errors: {}, skipped: [] };\n}\n",
      'test.js': "import assert from 'node:assert';\nimport { runGraph } from './runner.js';\nconst out = await runGraph([{ id: 'a', deps: [], run: async () => 1 }]);\nassert.equal(out.results.a, 1);\nconsole.log('ok');\n",
    }); },
    task: 'Fix graph.js and runner.js to schedule an async task dependency graph safely. validateGraph(tasks) (each task has { id, deps = [], run }) must throw an Error on duplicate task ids, missing dependencies, self-dependencies, or cycles (cycle error messages must include at least one task id from the cycle). runGraph(tasks, { concurrency = Infinity } = {}) validates concurrency (>= 1 or Infinity) and the graph, runs each task at most once only after all of its deps resolve (passing run(depResults) with { [depId]: value }), enforces max concurrency active tasks at once, and if any task rejects/throws, records the error in errors[id] and skips all transitive dependents (listed in skipped without running them) while letting independent branches finish. Returns { results, errors, skipped }. Add tests to test.js.',
    grade(ws) {
      const t = node(ws, ['test.js']);
      const r = evalIn(ws, `
        import { validateGraph } from './graph.js';
        import { runGraph } from './runner.js';
        const msg = (f) => { try { f(); return ''; } catch (e) { return e.message; } };
        const dupMsg = msg(() => validateGraph([{ id: 'a' }, { id: 'a' }]));
        const missMsg = msg(() => validateGraph([{ id: 'a', deps: ['ghost'] }]));
        const cycMsg = msg(() => validateGraph([{ id: 'alpha', deps: ['beta'] }, { id: 'beta', deps: ['alpha'] }]));
        const selfMsg = msg(() => validateGraph([{ id: 'solo', deps: ['solo'] }]));

        // Diamond DAG: a -> b, c -> d (a must run once).
        const counts = {};
        const diamond = await runGraph([
          { id: 'd', deps: ['b', 'c'], run: async (dep) => { counts.d = (counts.d || 0) + 1; return dep.b + ':' + dep.c; } },
          { id: 'b', deps: ['a'], run: async (dep) => { counts.b = (counts.b || 0) + 1; return dep.a + 1; } },
          { id: 'c', deps: ['a'], run: async (dep) => { counts.c = (counts.c || 0) + 1; return dep.a + 2; } },
          { id: 'a', deps: [], run: async () => { counts.a = (counts.a || 0) + 1; return 10; } },
        ]);

        // Bounded concurrency: 5 independent tasks with concurrency 2.
        let cur = 0, maxCur = 0;
        const concTasks = Array.from({ length: 5 }, (_, i) => ({
          id: 't' + i, deps: [],
          run: async () => { cur++; maxCur = Math.max(maxCur, cur); await new Promise((r) => setTimeout(r, 15)); cur--; return i; },
        }));
        const concOut = await runGraph(concTasks, { concurrency: 2 });

        // Partial failure: x fails -> y, z skipped; ind still finishes.
        let yRan = false;
        const part = await runGraph([
          { id: 'x', deps: [], run: async () => { throw new Error('boom'); } },
          { id: 'y', deps: ['x'], run: async () => { yRan = true; return 1; } },
          { id: 'z', deps: ['y'], run: async () => 2 },
          { id: 'ind', deps: [], run: async () => 42 },
        ]);
        console.log(JSON.stringify({
          validation: !!dupMsg && !!missMsg && /(alpha|beta)/.test(cycMsg) && /solo/.test(selfMsg),
          diamondOk: diamond.results.d === '11:12' && counts.a === 1 && counts.b === 1 && counts.c === 1 && counts.d === 1,
          concOk: maxCur === 2 && Object.keys(concOut.results).length === 5,
          partialOk: !yRan && !!part.errors.x && part.results.ind === 42 && part.skipped.includes('y') && part.skipped.includes('z'),
        }));
      `);
      let v = {}; try { v = JSON.parse(r.out); } catch {}
      return result([
        ['node test.js passes', t.ok, t.out.trim().slice(0, 80)],
        ['validateGraph rejects duplicate ids, missing deps, self-deps, and named cycles', v.validation === true, r.out.slice(0, 80)],
        ['diamond DAG runs shared root once and passes depResults', v.diamondOk === true, JSON.stringify(v)],
        ['concurrency limit is strictly respected', v.concOk === true, JSON.stringify(v)],
        ['failure skips transitive dependents while finishing independent branches', v.partialOk === true, JSON.stringify(v)],
      ]);
    },
  },
  // 2026-12-03, the owner: "benchmark the agent studio coder against insanely hard tasks". Four from-scratch builds
  // that small models usually get subtly wrong. Graders use independent oracles (JS RegExp, an LCS table, hand-worked
  // values) and run in their own process, so a hang in the agent's code fails the task instead of the grader.
  {
    id: 'c-extreme-regex',
    timeoutMin: 45,
    role: 'coder',
    setup(ws) { put(ws, { 'regex.js': "// fullMatch(pattern, text) -> true when the WHOLE text matches pattern.\nexport function fullMatch(pattern, text) {\n  throw new Error('not implemented');\n}\n" }); },
    task: 'Implement fullMatch(pattern, text) in regex.js: a regular-expression engine written from scratch that returns true only when the whole text matches. Syntax: literal characters; . (any character); postfix * + ? on any atom; | alternation; ( ) grouping (groups may be nested and may match the empty string, e.g. (a?)*); character classes like [abc], [a-z0-9] and negated [^...]; backslash escapes: \\d (digit), \\w (letter, digit or _), and a backslash before any other character makes it literal (e.g. \\. or \\*). Do not use JavaScript\'s RegExp at all (no regex literals, no new RegExp, no String match/replace/split with a regex). It must never backtrack exponentially: (a*)*b against 5,000 a\'s must answer false in well under a second. Test it yourself against many patterns.',
    grade(ws) {
      const v = gradeScript(ws, String.raw`
let seed = 12345; const rnd = (n) => { seed = (seed + 0x6D2B79F5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) % n; };
const atoms = ['a', 'b', '.', '[b]', '[^a]'];
const gen = (d) => { const r = rnd(d > 0 ? 9 : 3); if (d <= 0 || r < 3) return atoms[rnd(atoms.length)];
  if (r === 3) return gen(d - 1) + gen(d - 1); if (r === 4) return '(' + gen(d - 1) + '|' + gen(d - 1) + ')';
  if (r === 5) return '(' + gen(d - 1) + ')*'; if (r === 6) return '(' + gen(d - 1) + ')+'; if (r === 7) return '(' + gen(d - 1) + ')?';
  return gen(d - 1) + gen(d - 1) + gen(d - 1); };
const texts = ['']; for (let len = 1; len <= 5; len++) for (const t of texts.filter((x) => x.length === len - 1)) for (const c of 'abc') texts.push(t + c);
const pats = []; for (let i = 0; i < 60; i++) pats.push(gen(3));
const expect = pats.map((p) => texts.map((t) => new RegExp('^(?:' + p + ')$').test(t)));
const fixed = [['\\d+\\.\\d+', '3.14', true], ['\\d+\\.\\d+', '3x14', false], ['[a-c]+x', 'abcx', true], ['[^a-c]x', 'dx', true], ['[^a-c]x', 'bx', false],
  ['\\w+@\\w+', 'a_1@b9', true], ['\\w+@\\w+', 'a-1@b', false], ['(ab|cd)*e', 'abcdabe', true], ['(ab|cd)*e', 'abce', false], ['a\\*b', 'a*b', true],
  ['a\\*b', 'aab', false], ['colou?r', 'color', true], ['colou?r', 'colouur', false], ['((a|b)(c|d))+', 'acbdad', true], ['((a|b)(c|d))+', 'acb', false]];
RegExp.prototype.exec = function () { throw new Error('used JavaScript RegExp'); };
const { fullMatch } = await import('./regex.js');
const call = (p, t) => { try { return fullMatch(p, t); } catch (e) { return 'throws: ' + e.message; } };
let wrong = 0, total = 0, example = '';
pats.forEach((p, i) => texts.forEach((t, j) => { total++; const got = call(p, t); if (got !== expect[i][j]) { wrong++; if (!example) example = p + ' on "' + t + '" gave ' + got; } }));
const fixedWrong = fixed.filter(([p, t, e]) => call(p, t) !== e).map(([p, t]) => p + ' on ' + t);
const A = 'a'.repeat(5000); const t0 = Date.now();
const patho = [call('(a*)*b', A) === false, call('(a|aa)*c', A) === false, call('a?'.repeat(25) + 'a'.repeat(25), 'a'.repeat(25)) === true, call('(.*)*x(.*)*y', 'x'.repeat(3000)) === false];
console.log(JSON.stringify({ total, wrong, example, fixedWrong, patho, ms: Date.now() - t0 }));`);
      return result([
        ['matches JavaScript RegExp on 21,840 random pattern/text pairs', v.wrong === 0 && v.total > 0, v.error || `${v.wrong} wrong; ${v.example}`],
        ['escapes, classes, \\d \\w and nested groups', Array.isArray(v.fixedWrong) && v.fixedWrong.length === 0, v.error || JSON.stringify(v.fixedWrong)],
        ['no exponential backtracking (4 pathological cases under 3 s)', Array.isArray(v.patho) && v.patho.every(Boolean) && v.ms < 3000, v.error || `${JSON.stringify(v.patho)} ${v.ms}ms`],
      ]);
    },
  },
  {
    id: 'c-extreme-lisp',
    timeoutMin: 45,
    role: 'coder',
    setup(ws) { put(ws, { 'lisp.js': "// run(source) -> the printed value of the last expression, as a string.\nexport function run(source) {\n  throw new Error('not implemented');\n}\n" }); },
    task: 'Write a small Scheme-like interpreter in lisp.js: export run(source), which evaluates every expression in the source and returns the printed value of the last one as a string. Support integers, #t and #f, symbols, (quote x) and \'x, (define name expr), (define (f args...) body...), (lambda (args...) body...), (if c a b) (only #f is false), (let ((x 1) (y 2)) body...), (begin ...), (set! x v), closures with lexical scope, and the built-ins + - * (variadic), < > =, cons car cdr list null?. Printing: numbers as digits, #t/#f, lists as (1 2 3), the empty list as (), symbols by name, procedures as #<procedure>. Calls in tail position (also through if, let and begin, and between mutually recursive functions) must not grow the JavaScript stack: a tail-recursive loop of 1,000,000 iterations must work. Using an unbound variable throws an Error whose message contains "unbound". Each run() starts with a fresh global environment.',
    grade(ws) {
      const v = gradeScript(ws, String.raw`
const { run } = await import('./lisp.js');
const cases = [
  ['(define (fib n) (if (< n 2) n (+ (fib (- n 1)) (fib (- n 2))))) (fib 20)', '6765'],
  ['(define (loop i acc) (if (= i 0) acc (loop (- i 1) (+ acc i)))) (loop 1000000 0)', '500000500000'],
  ['(define (my-even? n) (if (= n 0) #t (my-odd? (- n 1)))) (define (my-odd? n) (if (= n 0) #f (my-even? (- n 1)))) (my-odd? 100001)', '#t'],
  ['(define (make-counter) (let ((n 0)) (lambda () (set! n (+ n 1)) n))) (define c (make-counter)) (c) (c) (define d (make-counter)) (d) (c)', '3'],
  ["(define (map f l) (if (null? l) '() (cons (f (car l)) (map f (cdr l))))) (map (lambda (x) (* x x)) (list 1 2 3 4))", '(1 4 9 16)'],
  ["(define (count n) (let ((m (- n 1))) (begin (if (= m 0) 'done (count m))))) (count 300000)", 'done'],
  ['(define x 10) (define (f) x) (let ((x 20)) (f))', '10'],
  ["(list 1 (list 2 '()) (quote (a b)) #f)", '(1 (2 ()) (a b) #f)'],
  ['(+ 1 2 3 4)', '10'],
  ['(define (compose f g) (lambda (x) (f (g x)))) ((compose (lambda (x) (* x 2)) (lambda (x) (+ x 3))) 4)', '14'],
  ['(lambda (x) x)', '#<procedure>'],
];
const out = cases.map(([src, exp]) => { let got; try { got = String(run(src)); } catch (e) { got = 'throws: ' + e.message; } return [got === exp, got.slice(0, 60)]; });
let unbound; try { run('(foo 1)'); unbound = 'no error'; } catch (e) { unbound = /unbound/i.test(e.message) ? 'ok' : e.message; }
console.log(JSON.stringify({ out, unbound }));`);
      const o = v.out || [];
      const ok = (i) => o[i]?.[0] === true;
      const info = (...is) => v.error || is.map((i) => o[i]?.[1]).join(' | ');
      return result([
        ['recursion, closures, lexical scope and set!', [0, 3, 6, 9].every(ok), info(0, 3, 6, 9)],
        ['lists, quote and printing', [4, 7, 8, 10].every(ok), info(4, 7, 8, 10)],
        ['proper tail calls: 1,000,000-step loop, mutual recursion, tail call through let/begin/if', [1, 2, 5].every(ok), info(1, 2, 5)],
        ['unbound variable throws "unbound"', v.unbound === 'ok', v.error || v.unbound],
      ]);
    },
  },
  {
    id: 'c-extreme-diff',
    timeoutMin: 45,
    role: 'coder',
    setup(ws) { put(ws, { 'diff.js': "// diff(a, b): a and b are arrays of lines. Returns [{ op: '=' | '-' | '+', line }].\nexport function diff(a, b) {\n  throw new Error('not implemented');\n}\n" }); },
    task: "Implement diff(a, b) in diff.js. a and b are arrays of strings (lines). Return an array of operations { op: '=', line } (kept), { op: '-', line } (only in a) and { op: '+', line } (only in b), in order, so that the '=' and '-' lines rebuild a exactly and the '=' and '+' lines rebuild b exactly. The number of '-' and '+' operations must be the smallest possible. It must handle two 200,000-line files that differ in about 60 places in under 5 seconds without running out of memory (an O(N*M) table will not work at that size).",
    grade(ws) {
      const common = String.raw`
const { diff } = await import('./diff.js');
const check = (a, b, ops) => { if (!Array.isArray(ops)) return 'not an array'; const A = [], B = []; let edits = 0;
  for (const o of ops) { if (o.op === '=') { A.push(o.line); B.push(o.line); } else if (o.op === '-') { A.push(o.line); edits++; } else if (o.op === '+') { B.push(o.line); edits++; } else return 'bad op'; }
  if (JSON.stringify(A) !== JSON.stringify(a)) return 'does not rebuild a'; if (JSON.stringify(B) !== JSON.stringify(b)) return 'does not rebuild b'; return edits; };
let seed = 7; const rnd = (n) => { seed = (seed + 0x6D2B79F5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) % n; };`;
      const small = gradeScript(ws, common + String.raw`
const lcs = (a, b) => { const m = b.length; let prev = new Array(m + 1).fill(0); for (const x of a) { const cur = [0]; for (let j = 1; j <= m; j++) cur[j] = x === b[j - 1] ? prev[j - 1] + 1 : Math.max(prev[j], cur[j - 1]); prev = cur; } return prev[m]; };
const cases = [[[], []], [['a'], []], [[], ['b']], [['a', 'b', 'c', 'a', 'b', 'b', 'a'], ['c', 'b', 'a', 'b', 'a', 'c']]];
for (let i = 0; i < 300; i++) { const mk = () => Array.from({ length: rnd(40) }, () => ['x', 'y', 'z', 'w'][rnd(rnd(5) === 0 ? 4 : 3)]); cases.push([mk(), mk()]); }
let wrong = 0, example = '';
for (const [a, b] of cases) { let r; try { r = check(a, b, diff(a, b)); } catch (e) { r = 'throws: ' + e.message; } const min = a.length + b.length - 2 * lcs(a, b);
  if (r !== min) { wrong++; if (!example) example = JSON.stringify(a) + ' vs ' + JSON.stringify(b) + ': ' + r + ' (min ' + min + ')'; } }
console.log(JSON.stringify({ cases: cases.length, wrong, example }));`);
      const big = gradeScript(ws, common + String.raw`
const a = Array.from({ length: 200000 }, (_, i) => 'line ' + i); const b = a.slice();
const del = new Set(); while (del.size < 30) del.add(rnd(a.length)); for (const i of [...del].sort((x, y) => y - x)) b.splice(i, 1);
for (let k = 0; k < 30; k++) b.splice(rnd(b.length + 1), 0, 'new ' + k);
const t0 = Date.now(); let r; try { r = check(a, b, diff(a, b)); } catch (e) { r = 'throws: ' + e.message; }
console.log(JSON.stringify({ r, ms: Date.now() - t0 }));`);
      return result([
        ['valid and minimal on 304 small cases (checked against an LCS table)', small.wrong === 0 && small.cases > 0, small.error || `${small.wrong} wrong; ${small.example}`],
        ['200,000-line files: valid, exactly 60 edits, under 5 s', big.r === 60 && big.ms < 5000, big.error || `${big.r} in ${big.ms}ms`],
      ]);
    },
  },
  {
    id: 'c-extreme-sheet',
    timeoutMin: 45,
    role: 'coder',
    setup(ws) { put(ws, { 'sheet.js': "export class Sheet {\n  set(cell, input) { throw new Error('not implemented'); }\n  get(cell) { throw new Error('not implemented'); }\n}\n" }); },
    task: "Build a spreadsheet engine in sheet.js: export class Sheet with set(cell, input) and get(cell). Cells are a column letter A-Z plus a row 1-9999 (e.g. B12). Input: '' clears the cell; a number like '5' or '2.5' is a number; text starting with '=' is a formula; anything else is text. Formulas: numbers, cell references, + - * / with normal precedence and left-to-right order, unary minus, parentheses, spaces anywhere, and the functions SUM, MIN, MAX and AVG taking ranges (A1:B3, a rectangle) and/or single cells/expressions separated by commas. An empty cell counts as 0 in arithmetic; SUM/MIN/MAX/AVG skip empty cells (AVG averages only the non-empty ones). get returns the current value: a number, the text, null for an empty cell, or an error string: '#CYCLE' for a cell in a circular reference or depending on one, '#DIV/0' for division by zero, '#VALUE' when text is used in arithmetic; a formula that uses an error cell shows that error. Changing a cell must update everything that depends on it (and breaking a cycle must restore the values). A chain of 2,000 cells each referring to the previous one must recompute in under 3 seconds without a stack overflow.",
    grade(ws) {
      const v = gradeScript(ws, String.raw`
const { Sheet } = await import('./sheet.js');
const s = new Sheet(); const res = [];
const g = (c) => { try { return s.get(c); } catch (e) { return 'throws: ' + e.message; } };
const set = (c, x) => { try { s.set(c, x); } catch (e) { res.push(['set ' + c, false, 'throws: ' + e.message]); } };
const eq = (name, c, exp) => { const v = g(c); const ok = typeof exp === 'number' ? typeof v === 'number' && Math.abs(v - exp) < 1e-9 : v === exp; res.push([name, ok, c + '=' + JSON.stringify(v)]); };
set('A1', '5'); set('A2', '=A1*2'); set('A3', '=A1+A2*3'); eq('arith', 'A3', 35);
set('A1', '7'); eq('update', 'A2', 14); eq('update', 'A3', 49);
set('B1', '=SUM(A1:A3)'); eq('func', 'B1', 70); set('B2', '=AVG(A1:A2, C9)'); eq('func', 'B2', 10.5);
set('B3', '=-(A1-10)/2'); eq('arith', 'B3', 1.5); set('B4', '=2*(3+4)-10/4'); eq('arith', 'B4', 11.5);
set('B5', '=10-4-3'); eq('arith', 'B5', 3); set('B6', '=100/10/5'); eq('arith', 'B6', 2);
set('G1', '=SUM(A2:B3)'); eq('func', 'G1', 75); set('F2', '=MAX(A1:A3)-MIN(A1,A2)'); eq('func', 'F2', 42);
set('I1', '= A1 + 1'); eq('arith', 'I1', 8);
set('C1', '=C2+1'); set('C2', '=C3+1'); set('C3', '=C1+1'); eq('cycle', 'C1', '#CYCLE'); eq('cycle', 'C3', '#CYCLE');
set('C4', '=C1*2'); eq('cycle', 'C4', '#CYCLE'); set('H1', '=H1'); eq('cycle', 'H1', '#CYCLE');
set('C3', '5'); eq('cycle', 'C2', 6); eq('cycle', 'C1', 7); eq('cycle', 'C4', 14);
set('D1', '=A1/(A2-14)'); eq('errors', 'D1', '#DIV/0'); set('D2', '=D1+1'); eq('errors', 'D2', '#DIV/0');
set('E1', 'hello'); eq('errors', 'E1', 'hello'); set('E2', '=E1+1'); eq('errors', 'E2', '#VALUE');
set('F1', '=G7+3'); eq('update', 'F1', 3); set('G7', '4'); eq('update', 'F1', 7);
set('A1', ''); eq('update', 'A1', null); eq('update', 'A3', 0); eq('update', 'B1', 0);
set('J1', '1'); for (let k = 2; k <= 2000; k++) set('J' + k, '=J' + (k - 1) + '+1');
const t0 = Date.now(); set('J1', '10'); eq('chain', 'J2000', 2009); const ms = Date.now() - t0;
console.log(JSON.stringify({ res, ms }));`);
      const r = v.res || [];
      const group = (name) => { const xs = r.filter((x) => x[0] === name || x[0].startsWith('set ')); return [xs.length > 0 && xs.every((x) => x[1]), xs.filter((x) => !x[1]).map((x) => x[2]).join(' ')]; };
      const [arithOk, arithInfo] = group('arith'); const [funcOk, funcInfo] = group('func'); const [updOk, updInfo] = group('update');
      const [cycOk, cycInfo] = group('cycle'); const [errOk, errInfo] = group('errors'); const [chainOk, chainInfo] = group('chain');
      return result([
        ['arithmetic: precedence, left-to-right, unary minus, spaces', arithOk, v.error || arithInfo],
        ['SUM/MIN/MAX/AVG over ranges and cells, empty cells skipped', funcOk, v.error || funcInfo],
        ['changes and clears propagate to dependents', updOk, v.error || updInfo],
        ['cycles give #CYCLE (also dependents, self-reference) and recover when broken', cycOk, v.error || cycInfo],
        ['#DIV/0 and #VALUE, propagated through formulas', errOk, v.error || errInfo],
        ['2,000-cell chain recomputes under 3 s', chainOk && v.ms < 3000, v.error || `${chainInfo} ${v.ms}ms`],
      ]);
    },
  },
  // 2026-12-03, the owner: "write a much harder tier" (ChatGPT passed every c-extreme task). Each needs a precise
  // algorithm plus many exact details; expected answers are textbook results worked out by hand (HM types), invariants
  // checked on random runs (CRDT convergence), or independently verified (SAT models checked clause by clause,
  // UNSAT proven by brute force or the pigeonhole principle).
  {
    id: 'c-insane-types',
    timeoutMin: 60,
    role: 'coder',
    setup(ws) { put(ws, { 'infer.js': "// typeOf(source) -> the inferred type as a string, e.g. \"'a -> 'a\".\nexport function typeOf(source) {\n  throw new Error('not implemented');\n}\n" }); },
    task: "Write Hindley-Milner type inference for a small ML language in infer.js: export typeOf(source), which parses one expression and returns its most general type as a string. Language: integers; true, false; variables (lowercase identifiers, may contain digits, _ and '); fun x -> e and fun x y z -> e (curried); application by juxtaposition f x y (left-associative, binds tightest); let x = e1 in e2 and let rec f = e1 in e2 (let-bound names are generalized, lambda-bound ones are not; never generalize type variables still free in the environment); if c then a else b; binary + - * on ints, and = < comparing two ints to a bool; pairs (a, b); lists: [] and right-associative ::; parentheses. Precedence from loosest: fun/let/if (their body extends as far right as possible), then = <, then ::, then + -, then *, then application. Built-ins: fst, snd (pairs), hd, tl, null (null : 'a list -> bool). Output: type variables are named 'a, 'b, 'c ... in order of first appearance reading the result left to right; -> is right-associative and loosest; * binds tighter than -> ; list is postfix and tightest (int list, 'a list list); parenthesize a function type used as an argument of -> on its left, inside a pair or before list, and a pair inside a pair or before list. Examples: fun f g x -> f (g x) is ('a -> 'b) -> ('c -> 'a) -> 'c -> 'b; fun p -> (snd p, fst p) is 'a * 'b -> 'b * 'a; fun x y -> (x, y) :: [] is 'a -> 'b -> ('a * 'b) list. A type mismatch or an infinite type (fun x -> x x) throws an Error whose message contains \"type error\"; an unknown variable throws an Error containing \"unbound\".",
    grade(ws) {
      const v = gradeScript(ws, String.raw`
const { typeOf } = await import('./infer.js');
const T = 'type error', U = 'unbound';
const cases = {
  basics: [['fun x -> x', "'a -> 'a"], ['fun f -> fun x -> f (f x)', "('a -> 'a) -> 'a -> 'a"], ['let rec fact = fun n -> if n < 2 then 1 else n * fact (n - 1) in fact 10', 'int'],
    ['fun l -> hd (hd l)', "'a list list -> 'a"], ['let x = true in let x = 1 in x + 1', 'int'], ['let rec f = fun x -> f x in f', "'a -> 'b"]],
  poly: [['let id = fun x -> x in (id 1, id true)', 'int * bool'], ['let f = fun x -> x in f f 3', 'int'], ['let pair = fun x -> (x, x) in pair (pair 1)', '(int * int) * (int * int)'],
    ['fun x -> let f = fun y -> x in (f 1, f true)', "'a -> 'a * 'a"], ['fun x -> let f = fun y -> x in ((f 1) + 1, f true)', 'int -> int * int'],
    ['let compose = fun f g x -> f (g x) in compose (fun b -> if b then 1 else 0) (fun n -> n < 3)', 'int -> int']],
  printing: [['fun f g x -> f (g x)', "('a -> 'b) -> ('c -> 'a) -> 'c -> 'b"], ['fun p -> (snd p, fst p)', "'a * 'b -> 'b * 'a"], ['fun x y -> (x, y) :: []', "'a -> 'b -> ('a * 'b) list"],
    ['fun x -> ((fun y -> y), x)', "'a -> ('b -> 'b) * 'a"], ['let rec map = fun f -> fun l -> if null l then [] else f (hd l) :: map f (tl l) in map', "('a -> 'b) -> 'a list -> 'b list"],
    ['fun f -> (fun x -> f x) :: []', "('a -> 'b) -> ('a -> 'b) list"]],
  errors: [['fun id -> (id 1, id true)', T], ['fun x -> x x', T], ['1 + true', T], ['let rec f = fun x -> (f 1, f true) in f', T], ['if 1 then 2 else 3', T], ['fun x -> y', U]],
};
const out = {};
for (const [g, list] of Object.entries(cases)) out[g] = list.map(([src, exp]) => { let got; try { got = String(typeOf(src)); } catch (e) { got = 'throws: ' + e.message; }
  const ok = exp === T || exp === U ? got.startsWith('throws: ') && got.toLowerCase().includes(exp) : got === exp; return ok ? '' : src + ' => ' + got.slice(0, 70); }).filter(Boolean);
console.log(JSON.stringify(out));`);
      const c = (g, label) => [label, Array.isArray(v[g]) && v[g].length === 0, v.error || (v[g] || []).join(' | ')];
      return result([
        c('basics', 'basic inference, recursion, shadowing, lists'),
        c('poly', 'let-polymorphism and correct generalization (env type variables stay fixed)'),
        c('printing', "exact printing: 'a order, -> associativity, * and list parentheses"),
        c('errors', 'mismatches, infinite types, no polymorphic recursion, unbound variables'),
      ]);
    },
  },
  {
    id: 'c-insane-crdt',
    timeoutMin: 60,
    role: 'coder',
    setup(ws) { put(ws, { 'crdt.js': "export class Replica {\n  constructor(id) { this.id = id; }\n  insert(index, char) { throw new Error('not implemented'); }\n  delete(index) { throw new Error('not implemented'); }\n  apply(op) { throw new Error('not implemented'); }\n  text() { throw new Error('not implemented'); }\n}\n" }); },
    task: "Build a collaborative text CRDT in crdt.js: export class Replica, constructed with a unique replica id string. Methods: insert(index, char) inserts one character so that it lands at that index of this replica's text and returns an operation; delete(index) removes the character at that index and returns an operation; apply(op) applies an operation produced by any replica; text() returns the current string. Operations must be plain JSON data (they are sent through JSON.stringify/JSON.parse). The network is hostile: operations arrive in any order (an insert or delete can arrive before the insert it refers to, so buffer it until it can apply), may be delivered more than once (including back to the replica that made them), and replicas edit concurrently. Requirements: replicas that have applied the same set of operations always show exactly the same text; local edits take effect exactly where asked; a deleted character stays deleted; and text typed in one run by one replica is never interleaved with text another replica typed concurrently at the same spot (e.g. one types hello and the other types world between the same two characters: the result contains hello and world each in one piece).",
    grade(ws) {
      const v = gradeScript(ws, String.raw`
const { Replica } = await import('./crdt.js');
const wire = (op) => JSON.parse(JSON.stringify(op));
let seed = 99; const rnd = (n) => { seed = (seed + 0x6D2B79F5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) % n; };
const shuffle = (a) => { a = a.slice(); for (let i = a.length - 1; i > 0; i--) { const j = rnd(i + 1); [a[i], a[j]] = [a[j], a[i]]; } return a; };
const safe = (f) => { try { return f(); } catch (e) { return 'throws: ' + e.message; } };
const out = {};
out.buffer = safe(() => { const a = new Replica('A'), b = new Replica('B'); const ops = [a.insert(0, 'a'), a.insert(1, 'b'), a.insert(2, 'c'), a.delete(1)]; ops.reverse().forEach((o) => b.apply(wire(o))); return [a.text(), b.text()]; });
out.concurrent = safe(() => { const a = new Replica('A'), b = new Replica('B'); const base = [a.insert(0, 'a'), a.insert(1, 'b'), a.insert(2, 'c')]; base.forEach((o) => b.apply(wire(o)));
  const x = a.delete(1), y = b.insert(2, 'X'); a.apply(wire(y)); b.apply(wire(x)); return [a.text(), b.text()]; });
out.interleave = safe(() => { const a = new Replica('A'), b = new Replica('B'); [a.insert(0, '['), a.insert(1, ']')].forEach((o) => b.apply(wire(o)));
  const oa = [...'hello'].map((c, i) => a.insert(1 + i, c)), ob = [...'world'].map((c, i) => b.insert(1 + i, c));
  shuffle(ob).forEach((o) => a.apply(wire(o))); shuffle(oa).forEach((o) => b.apply(wire(o))); return [a.text(), b.text()]; });
out.fuzz = safe(() => { const reps = ['A', 'B', 'C'].map((id) => new Replica(id)); const log = []; let intention = 0, example = '';
  for (let step = 0; step < 500; step++) { const r = reps[rnd(3)], k = rnd(10), before = r.text();
    if (k < 5) { const i = rnd(before.length + 1), ch = 'abcdefgh'[rnd(8)]; log.push(wire(r.insert(i, ch))); const t = r.text(); if (t !== before.slice(0, i) + ch + before.slice(i)) { intention++; example = example || 'insert ' + i + ' into ' + before + ' gave ' + t; } }
    else if (k < 7 && before.length) { const i = rnd(before.length); log.push(wire(r.delete(i))); const t = r.text(); if (t !== before.slice(0, i) + before.slice(i + 1)) { intention++; example = example || 'delete ' + i + ' from ' + before + ' gave ' + t; } }
    else if (log.length) { const o = log[rnd(log.length)]; r.apply(wire(o)); } }
  const late = [new Replica('X'), new Replica('Y')];
  for (const r of [...reps, ...late]) { shuffle(log).forEach((o) => r.apply(wire(o))); shuffle(log).slice(0, 50).forEach((o) => r.apply(wire(o))); }
  const texts = [...reps, ...late].map((r) => r.text()); return { intention, example, same: texts.every((t) => t === texts[0]), len: texts[0].length, texts: texts.map((t) => t.slice(0, 30)) }; });
console.log(JSON.stringify(out));`);
      const f = v.fuzz || {};
      const il = v.interleave || [];
      return result([
        ['out-of-order delivery is buffered: ac on both', JSON.stringify(v.buffer) === '["ac","ac"]', v.error || JSON.stringify(v.buffer)],
        ['concurrent delete + insert merge to aXc on both', JSON.stringify(v.concurrent) === '["aXc","aXc"]', v.error || JSON.stringify(v.concurrent)],
        ['concurrent typing never interleaves', Array.isArray(il) && il[0] === il[1] && ['[helloworld]', '[worldhello]'].includes(il[0]), v.error || JSON.stringify(il)],
        ['500 random concurrent edits: local edits exact, all 5 replicas converge', f.intention === 0 && f.same === true && f.len > 0, v.error || JSON.stringify(f).slice(0, 200)],
      ]);
    },
  },
  {
    id: 'c-insane-sat',
    timeoutMin: 60,
    role: 'coder',
    setup(ws) { put(ws, { 'sat.js': "// solve(numVars, clauses) -> model array (model[v] true/false, index 0 unused) or 'UNSAT'.\nexport function solve(numVars, clauses) {\n  throw new Error('not implemented');\n}\n" }); },
    task: "Write a SAT solver in sat.js: export solve(numVars, clauses). Variables are 1..numVars; each clause is an array of non-zero integers (v means variable v is true, -v means it is false), like DIMACS. Return 'UNSAT' if no assignment satisfies every clause, otherwise an array model of length numVars + 1 where model[v] is true or false for every variable (index 0 unused) and every clause has at least one true literal. Handle empty clauses, unit clauses, repeated literals and tautologies. It must be fast: hard satisfiable random 3-SAT instances near the phase transition (300 variables, 1,260 clauses) within seconds, and proving small hard instances unsatisfiable (such as 8 pigeons in 7 holes) within seconds. No libraries: write the algorithm yourself.",
    grade(ws) {
      const v = gradeScript(ws, String.raw`
const { solve } = await import('./sat.js');
let seed = 2024; const rnd = (n) => { seed = (seed + 0x6D2B79F5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) % n; };
const clause3 = (n) => { const vs = new Set(); while (vs.size < 3) vs.add(1 + rnd(n)); return [...vs].map((x) => (rnd(2) ? x : -x)); };
// Balanced hidden solution: every clause has exactly 1 or 2 true literals (50/50), so literal counts give no hint.
const planted = (n, m) => { const hid = Array.from({ length: n + 1 }, () => rnd(2) === 1); const cls = []; while (cls.length < m) { const c = clause3(n), want = 1 + rnd(2); if (c.filter((l) => (l > 0) === hid[Math.abs(l)]).length === want) cls.push(c); } return cls; };
const valid = (n, cls, m) => Array.isArray(m) && m.length === n + 1 && m.slice(1).every((x) => x === true || x === false) && cls.every((c) => c.some((l) => m[Math.abs(l)] === (l > 0)));
const brute = (n, cls) => { for (let mask = 0; mask < 1 << n; mask++) if (cls.every((c) => c.some((l) => ((mask >> (Math.abs(l) - 1)) & 1) === (l > 0 ? 1 : 0)))) return true; return false; };
const run = (n, cls) => { try { return solve(n, cls.map((c) => c.slice())); } catch (e) { return 'throws: ' + e.message; } };
const out = {};
out.edges = [valid(3, [], run(3, [])), run(2, [[1], [-1]]) === 'UNSAT', run(1, [[]]) === 'UNSAT', valid(3, [[1, -1], [2, 2], [-3]], run(3, [[1, -1], [2, 2], [-3]])), run(2, [[1, 2], [-1, 2], [1, -2], [-1, -2]]) === 'UNSAT'];
let small = 0, smallEx = '', sats = 0; for (let i = 0; i < 14; i++) { const cls = Array.from({ length: i < 7 ? 64 : 90 }, () => clause3(16)); const truth = brute(16, cls); if (truth) sats++; const r = run(16, cls);
  if (truth ? !valid(16, cls, r) : r !== 'UNSAT') { small++; smallEx = smallEx || 'instance ' + i + ' is ' + (truth ? 'SAT' : 'UNSAT') + ', got ' + String(r).slice(0, 40); } }
out.small = { wrong: small, example: smallEx, sats };
const H = 7, php = []; const P = (i, j) => i * H + j + 1; for (let i = 0; i <= H; i++) php.push(Array.from({ length: H }, (_, j) => P(i, j)));
for (let j = 0; j < H; j++) for (let i = 0; i <= H; i++) for (let k = i + 1; k <= H; k++) php.push([-P(i, j), -P(k, j)]);
let t0 = Date.now(); out.php = { r: String(run((H + 1) * H, php)).slice(0, 20), ms: Date.now() - t0 };
let bad = 0; t0 = Date.now(); for (let i = 0; i < 5; i++) { const cls = planted(200, 840); if (!valid(200, cls, run(200, cls))) bad++; } out.mid = { bad, ms: Date.now() - t0 };
t0 = Date.now(); let bigBad = 0; for (let i = 0; i < 2; i++) { const cls = planted(300, 1260); if (!valid(300, cls, run(300, cls))) bigBad++; } out.big = { bad: bigBad, ms: Date.now() - t0 };
console.log(JSON.stringify(out));`, 180000);
      return result([
        ['edge cases: empty, contradictory units, empty clause, repeats, tautologies', Array.isArray(v.edges) && v.edges.every(Boolean), v.error || JSON.stringify(v.edges)],
        ['14 random 16-variable instances right (checked by brute force)', v.small?.wrong === 0, v.error || JSON.stringify(v.small)],
        ['proves 8 pigeons / 7 holes UNSAT in under 10 s', v.php?.r === 'UNSAT' && v.php.ms < 10000, v.error || JSON.stringify(v.php)],
        ['5 hard satisfiable 200-variable instances (hidden solution, no literal bias) under 30 s', v.mid?.bad === 0 && v.mid.ms < 30000, v.error || JSON.stringify(v.mid)],
        ['2 hard satisfiable 300-variable / 1,260-clause instances under 60 s', v.big?.bad === 0 && v.big.ms < 60000, v.error || JSON.stringify(v.big)],
      ]);
    },
  },
  // 2026-12-03, the owner chose "change the kind of task": work inside an existing ~25-file codebase (shopcore) from
  // user reports alone, graded by hidden tests. Expected values worked out by hand from the pricing rules in
  // src/services/pricing.js (e.g. gold 10% of $10.05 = 1.005 -> 1.01 half up -> $9.04).
  {
    id: 'c-repo-bughunt',
    timeoutMin: 60,
    role: 'coder',
    setup(ws) { fs.cpSync(SHOPCORE, ws, { recursive: true }); },
    task: "This folder is shopcore, a store library (about 25 files under src/, entry point src/index.js; the store runs in America/Chicago). Users reported these problems; each has a root cause somewhere in the code, and they are in different files. Find and fix the root causes, not the symptoms, without changing any behavior that isn't broken; `node test/smoke.js` must keep passing. Reports: (1) A gold customer (10% off) bought a $10.05 mug; the discount showed $1.00 instead of $1.01 (discounts are rounded half up to the cent). (2) The daily sales report for 2026-03-01 to 2026-03-15 has 14 rows and leaves out March 15. (3) Searching the catalog and asking for page 2 returns page 1's products again. (4) In the top-products report, products with the same revenue should be ordered by name A-Z but aren't; the customer summary has the same problem with customers who spent the same. (5) After one customer ordered gift wrap, later orders without gift wrap were charged the gift wrap fee too. (6) Cancelling an order that was already cancelled puts its items back in stock a second time (and refunds it again in the ledger); a second cancel must not change anything. Add tests for your fixes in test/ as plain node scripts.",
    grade(ws) {
      const tz = { TZ: 'America/Chicago' };
      const main = gradeScript(ws, SHOP_SETUP + String.raw`
const out = {};
out.rounding = safe(() => { const app = mk(); const o = order(app, 'g', [['MUG-001', 1]], '2026-02-10'); return [o.lines[0].discount, o.total]; });
out.dst = safe(() => { const app = mk(); order(app, 'b', [['PEN-001', 1]], '2026-03-15'); order(app, 'b', [['PEN-001', 1]], '2026-03-02'); const r = app.reports.sales('2026-03-01', '2026-03-15'); const last = r[r.length - 1] || {}; return [r.length, last.date, last.orders, r[1] && r[1].orders]; });
out.paging = safe(() => { const app = mk(); app.catalog.search('cup', { page: 1, size: 5 }); const p2 = app.catalog.search('cup', { page: 2, size: 5 }).items.map((p) => p.name).join(','); const api = app.handle({ method: 'GET', path: '/products?q=cup&page=3&size=5' }).body.items.map((p) => p.name).join(','); return [p2, api]; });
out.ties = safe(() => { const app = mk(); order(app, 'b', [['PEN-001', 2]], '2026-02-01'); order(app, 'a', [['PEN-002', 2]], '2026-02-01'); order(app, 's', [['NTB-001', 1]], '2026-02-01');
  return [app.reports.top(3).map((r) => r.name).join(','), app.reports.customers().map((r) => r.name).join(',')]; });
out.cancel = safe(() => { const app = mk(); const before = app.loyalty.balance('b'); const o = order(app, 'b', [['NTB-001', 2]], '2026-02-01'); app.orders.cancel(o.id); try { app.orders.cancel(o.id); } catch {}
  return [app.inventory.stockOf('NTB-001'), app.ledger.balance(o.id), app.loyalty.balance('b') - before, app.orders.get(o.id).status]; });
out.regress = safe(() => { const app = mk(); const r = [];
  r.push(order(app, 's', [['NTB-001', 3]], '2026-02-03').total === 61.53);
  r.push(order(app, 'b', [['PEN-001', 2]], '2026-02-03').total === 10.6);
  const stock = app.inventory.stockOf('MUG-001'); r.push(String(safe(() => order(app, 'b', [['MUG-001', 99]], '2026-02-03'))).includes('out of stock') && app.inventory.stockOf('MUG-001') === stock);
  const c = order(app, 'b', [['MUG-001', 1]], '2026-02-04'); app.orders.cancel(c.id); r.push(app.reports.sales('2026-02-03', '2026-02-04').map((x) => x.orders + ':' + x.revenue).join(' ') === '2:72.13 0:0');
  r.push(app.handle({ method: 'GET', path: '/nope' }).status === 404 && app.handle({ method: 'POST', path: '/orders', body: { customerId: 'b', lines: [{ sku: 'PEN-002', qty: 1 }], date: '2026-02-05' } }).status === 201);
  r.push(app.loyalty.balance('s') === 56 && app.reports.sales('2026-02-01', '2026-02-02').length === 2);
  return r; });
console.log(JSON.stringify(out));`, 60000, tz);
      const opts = gradeScript(ws, SHOP_SETUP + String.raw`
const { ORDER_DEFAULTS } = await import('./src/config/defaults.js');
const out = safe(() => { const app = mk(); const a = order(app, 'b', [['PEN-001', 1]], '2026-02-01', { express: true }); const w = order(app, 'b', [['PEN-001', 1]], '2026-02-01', { giftWrap: true }); const p = order(app, 'b', [['PEN-001', 1]], '2026-02-01');
  return [a.total, w.fees, p.fees, p.total, JSON.stringify(ORDER_DEFAULTS)]; });
console.log(JSON.stringify({ out }));`, 60000, tz);
      const smoke = node(ws, ['test/smoke.js']);
      const J = (x) => JSON.stringify(x);
      const reg = main.regress;
      return result([
        ['(1) discount rounds half up: $1.01 off, total $9.04', J(main.rounding) === '[1.01,9.04]', main.error || J(main.rounding)],
        ['(2) sales report across the DST change has all 15 days', J(main.dst) === '[15,"2026-03-15",1,1]', main.error || J(main.dst)],
        ['(3) catalog pages are cached per page (also through the API)', J(main.paging) === '["Cup 06,Cup 07,Cup 08,Cup 09,Cup 10","Cup 11,Cup 12"]', main.error || J(main.paging)],
        ['(4) ties sorted by name in top products and customer summary', J(main.ties) === '["Notebook,Apple Pen,Zebra Pen","Sam,Amy,Zed,Gina"]', main.error || J(main.ties)],
        ['(5) order options never leak into later orders', J(opts.out) === '[17.3,5,0,5.3,"{\\"giftWrap\\":false,\\"express\\":false}"]', opts.error || J(opts.out)],
        ['(6) a second cancel changes nothing', J(main.cancel) === '[100,0,0,"cancelled"]', main.error || J(main.cancel)],
        ['nothing else broke (6 hidden regression checks)', Array.isArray(reg) && reg.length === 6 && reg.every((x) => x === true), main.error || J(reg)],
        ['node test/smoke.js still passes', smoke.ok, smoke.out.trim().slice(0, 100)],
      ]);
    },
  },
  {
    id: 'c-repo-feature-refunds',
    timeoutMin: 60,
    role: 'coder',
    setup(ws) { fs.cpSync(SHOPCORE, ws, { recursive: true }); },
    task: "This folder is shopcore, a store library (about 25 files under src/, entry point src/index.js). Add partial refunds across the codebase. app.orders.refund(orderId, lines, date), with lines like [{ sku, qty }], returns { id, orderId, date, lines, amount } (ids like REF-0001). For each refunded line the refunded net is that order line's net * refunded qty / bought qty, rounded half up to the cent; the refund amount is the summed refunded net plus tax on it at the customer's region rate (that percent of it, rounded half up to the cent). Fees (gift wrap, express) are never refunded. Refunded items go back into stock; the ledger gets a 'refund' entry of minus the amount on the refund date; the customer's loyalty points drop by the whole dollars (floor) of the refunded net; the order's status becomes 'refunded' once every item has been refunded, otherwise 'partially_refunded'. Refunding more of a sku than was bought minus what was already refunded, a sku that isn't in the order, or a cancelled order throws an Error and changes nothing. A refunded or partially refunded order can't be cancelled (throws). Sales report: a refund lowers revenue on the refund date by its amount and doesn't change any day's order count (a refunded order still counts on its own date). API: POST /orders/:id/refund with body { lines, date } answers 201 with at least { id, orderId, amount }, and errors answer 400. Keep `node test/smoke.js` passing and add tests in test/.",
    grade(ws) {
      const v = gradeScript(ws, SHOP_SETUP + String.raw`
const out = {};
out.flow = safe(() => { const app = mk(); const o = order(app, 's', [['NTB-001', 3], ['PEN-001', 2]], '2026-02-03', { express: true });
  const r = { total: o.total };
  const r1 = app.orders.refund(o.id, [{ sku: 'NTB-001', qty: 1 }], '2026-02-05');
  r.r1 = [r1.amount, /^REF-\d+$/.test(r1.id), r1.orderId === o.id, app.orders.get(o.id).status, app.inventory.stockOf('NTB-001'), app.loyalty.balance('s'), app.ledger.balance(o.id)];
  const over = safe(() => app.orders.refund(o.id, [{ sku: 'NTB-001', qty: 3 }], '2026-02-05'));
  const notIn = safe(() => app.orders.refund(o.id, [{ sku: 'MUG-001', qty: 1 }], '2026-02-05'));
  const cancel = safe(() => app.orders.cancel(o.id));
  r.guards = [String(over).startsWith('throws'), String(notIn).startsWith('throws'), String(cancel).startsWith('throws'), app.inventory.stockOf('NTB-001'), app.inventory.stockOf('MUG-001'), app.ledger.balance(o.id), app.orders.get(o.id).status];
  const r2 = app.orders.refund(o.id, [{ sku: 'NTB-001', qty: 2 }, { sku: 'PEN-001', qty: 2 }], '2026-02-05');
  r.r2 = [r2.amount, app.orders.get(o.id).status, app.inventory.stockOf('NTB-001'), app.inventory.stockOf('PEN-001'), app.loyalty.balance('s'), app.ledger.balance(o.id), app.ledger.entries.filter((e) => e.type === 'refund').map((e) => e.amount + '@' + e.date).join(' ')];
  r.report = app.reports.sales('2026-02-03', '2026-02-05').map((x) => x.orders + ':' + x.revenue).join(' ');
  return r; });
out.cancelled = safe(() => { const app = mk(); const o = order(app, 'b', [['PEN-002', 2]], '2026-02-03'); app.orders.cancel(o.id); const t = safe(() => app.orders.refund(o.id, [{ sku: 'PEN-002', qty: 1 }], '2026-02-04')); return [String(t).startsWith('throws'), app.inventory.stockOf('PEN-002'), app.ledger.balance(o.id)]; });
out.api = safe(() => { const app = mk(); const p = app.handle({ method: 'POST', path: '/orders', body: { customerId: 'b', lines: [{ sku: 'PEN-001', qty: 1 }], date: '2026-02-06' } });
  const id = p.body.id; const r = app.handle({ method: 'POST', path: '/orders/' + id + '/refund', body: { lines: [{ sku: 'PEN-001', qty: 1 }], date: '2026-02-07' } });
  const again = app.handle({ method: 'POST', path: '/orders/' + id + '/refund', body: { lines: [{ sku: 'PEN-001', qty: 1 }], date: '2026-02-07' } });
  return [p.status, r.status, r.body && r.body.amount, r.body && r.body.orderId === id, again.status, app.handle({ method: 'GET', path: '/orders/' + id }).body.status]; });
out.cancelStill = safe(() => { const app = mk(); const o = order(app, 'b', [['PEN-002', 2]], '2026-02-03'); app.orders.cancel(o.id); return [app.inventory.stockOf('PEN-002'), app.ledger.balance(o.id), app.orders.get(o.id).status]; });
console.log(JSON.stringify(out));`);
      const smoke = node(ws, ['test/smoke.js']);
      const f = v.flow || {};
      const J = (x) => JSON.stringify(x);
      return result([
        ['partial refund: $20.51, stock, loyalty 48, ledger 63.28, partially_refunded', J(f.r1) === '[20.51,true,true,"partially_refunded",98,48,63.28]', v.error || J(f.r1 ?? f)],
        ['over-refund, sku not in order and cancel-after-refund throw and change nothing', J(f.guards) === '[true,true,true,98,50,63.28,"partially_refunded"]', v.error || J(f.guards)],
        ['multi-line final refund: $51.28 (tax on the summed net), refunded, express fee kept', J(f.r2) === '[51.28,"refunded",100,100,1,12,"-20.51@2026-02-05 -51.28@2026-02-05"]', v.error || J(f.r2)],
        ['sales report subtracts refunds on their date, order counts unchanged', f.report === '1:83.79 0:0 0:-71.79', v.error || J(f.report)],
        ['cancelled orders cannot be refunded; cancel still works', J(v.cancelled) === '[true,100,0]' && J(v.cancelStill) === '[100,0,"cancelled"]', v.error || J([v.cancelled, v.cancelStill])],
        ['API: POST /orders/:id/refund 201 with amount, 400 on over-refund', J(v.api) === '[201,201,5.3,true,400,"refunded"]', v.error || J(v.api)],
        ['node test/smoke.js still passes', smoke.ok, smoke.out.trim().slice(0, 100)],
      ]);
    },
  },
  // 2026-12-15: Expanded benchmark set (41 tasks total) — real-bug models, Rust cargo fixes, Python fixes,
  // multi-file refactors, error-root-cause fixes, and features with tests.
  {
    id: 'c-bug-ram-estimate',
    timeoutMin: 20,
    role: 'coder',
    setup(ws) { put(ws, {
      'package.json': '{ "name": "memfit", "type": "module", "private": true }\n',
      'memfit.js': "// Estimates how much of a model must stay resident in RAM.\nexport function residentBytes(model) {\n  return model.totalBytes;\n}\nexport function fitsInRam(model, ramBytes) {\n  return residentBytes(model) <= ramBytes * 0.75;\n}\nexport function loadMode(model, ramBytes) {\n  return fitsInRam(model, ramBytes) ? 'copy' : 'mmap';\n}\nexport function recommendedBatch(model, ramBytes) {\n  return fitsInRam(model, ramBytes) ? 2048 : 512;\n}\n",
      'test.js': "import assert from 'node:assert/strict';\nimport { residentBytes, fitsInRam, loadMode, recommendedBatch } from './memfit.js';\nconst GiB = 1024 ** 3;\nassert.equal(residentBytes({ totalBytes: 10 * GiB, lazyBytes: 0, vramBytes: 4 * GiB }), 6 * GiB);\nassert.equal(fitsInRam({ totalBytes: 48 * GiB, lazyBytes: 26 * GiB, vramBytes: 6 * GiB }, 32 * GiB), true);\nassert.equal(loadMode({ totalBytes: 48 * GiB, lazyBytes: 26 * GiB, vramBytes: 6 * GiB }, 32 * GiB), 'mmap');\nassert.equal(recommendedBatch({ totalBytes: 48 * GiB, lazyBytes: 26 * GiB, vramBytes: 6 * GiB }, 32 * GiB), 2048);\nconsole.log('ok');\n",
    }); },
    task: 'memfit.js wrongly assumes a whole model must fit in system RAM even when lazy disk tables (lazyBytes) and GPU-offloaded layers (vramBytes) are present. Fix residentBytes(model), fitsInRam(model, ramBytes), loadMode(model, ramBytes), and recommendedBatch(model, ramBytes): residentBytes = Math.max(0, totalBytes - (lazyBytes || 0) - (vramBytes || 0)); fitsInRam checks residentBytes <= ramBytes * 0.75; loadMode returns "mmap" when (lazyBytes || 0) > 0 or !fitsInRam, else "copy"; recommendedBatch returns 2048 when fitsInRam is true else 512. Make sure `node test.js` passes.',
    grade(ws) {
      const t = node(ws, ['test.js']);
      const r = evalIn(ws, "import { residentBytes, fitsInRam, loadMode, recommendedBatch } from './memfit.js'; const G = 1024 ** 3; const m64 = { totalBytes: 64 * G, lazyBytes: 28 * G, vramBytes: 6 * G }; const m48 = { totalBytes: 48 * G, lazyBytes: 26 * G, vramBytes: 6 * G }; const m10 = { totalBytes: 10 * G, lazyBytes: 0, vramBytes: 4 * G }; const mClamp = { totalBytes: 5 * G, lazyBytes: 4 * G, vramBytes: 4 * G }; const mMin = { totalBytes: 10 * G }; console.log(JSON.stringify({ r64: residentBytes(m64) / G, f64: fitsInRam(m64, 32 * G), lm64: loadMode(m64, 32 * G), b64: recommendedBatch(m64, 32 * G), r48: residentBytes(m48) / G, f48: fitsInRam(m48, 32 * G), lm48: loadMode(m48, 32 * G), b48: recommendedBatch(m48, 32 * G), r10: residentBytes(m10) / G, f10: fitsInRam(m10, 32 * G), lm10: loadMode(m10, 32 * G), b10: recommendedBatch(m10, 32 * G), rClamp: residentBytes(mClamp), rMin: residentBytes(mMin) / G, fMin: fitsInRam(mMin, 12 * G) }));");
      let v = {}; try { v = JSON.parse(r.out); } catch {}
      return result([
        ['node test.js passes', t.ok, t.out.trim().slice(0, 80)],
        ['64 GiB (28 lazy, 6 vram) -> 30 GiB resident, exceeds 24 GiB limit (mmap, batch 512)', v.r64 === 30 && v.f64 === false && v.lm64 === 'mmap' && v.b64 === 512, JSON.stringify(v).slice(0, 120)],
        ['48 GiB (26 lazy, 6 vram) -> 16 GiB resident, fits 32 GiB with mmap & batch 2048', v.r48 === 16 && v.f48 === true && v.lm48 === 'mmap' && v.b48 === 2048, JSON.stringify(v).slice(0, 120)],
        ['10 GiB dense (0 lazy, 4 vram) -> 6 GiB resident, fits with copy & batch 2048', v.r10 === 6 && v.f10 === true && v.lm10 === 'copy' && v.b10 === 2048, JSON.stringify(v).slice(0, 120)],
        ['clamps negative resident to 0 and handles missing lazyBytes/vramBytes', v.rClamp === 0 && v.rMin === 10 && v.fMin === false, JSON.stringify(v).slice(0, 120)],
      ]);
    },
  },
  {
    id: 'c-bug-size-label-parser',
    timeoutMin: 20,
    role: 'coder',
    setup(ws) { put(ws, {
      'package.json': '{ "name": "sizeparse", "type": "module", "private": true }\n',
      'sizeparse.js': "// Parses model parameter size labels and extracts generation version numbers.\nexport function parseModelSize(name) {\n  const m = String(name || '').match(/(\\d+(?:\\.\\d+)?)B/i);\n  if (!m) return null;\n  const n = Number(m[1]);\n  return { experts: 1, perExpertB: n, totalB: n };\n}\nexport function extractGeneration(name) {\n  const cleaned = String(name || '').replace(/\\b\\d+(?:\\.\\d+)?B\\b/gi, '');\n  const m = cleaned.match(/(\\d+(?:\\.\\d+)?)/);\n  return m ? Number(m[1]) : 0;\n}\n",
      'test.js': "import assert from 'node:assert/strict';\nimport { parseModelSize, extractGeneration } from './sizeparse.js';\nassert.deepEqual(parseModelSize('qwen3-512x56B'), { experts: 512, perExpertB: 56, totalB: 28672 });\nassert.deepEqual(parseModelSize('qwen3.6-35B-A3B'), { experts: 1, perExpertB: 35, totalB: 35 });\nassert.equal(extractGeneration('qwen-512x56B-v3.5'), 3.5);\nassert.equal(extractGeneration('model-512x56B'), 0);\nconsole.log('ok');\n",
    }); },
    task: 'sizeparse.js misreads MoE size labels like "512x56B" as 56B and leaves "512x" behind when extracting generation numbers. Fix parseModelSize(name) and extractGeneration(name): parseModelSize handles NxMB (including × and optional spaces around x/×, case-insensitive) returning { experts, perExpertB, totalB }, dense NB (ignoring active-param suffixes like A3B) returning { experts: 1, perExpertB: n, totalB: n }, or null when absent; extractGeneration strips all size labels (NxMB, NB, ANB) before reading the first version number (or 0 if none). Make sure `node test.js` passes.',
    grade(ws) {
      const t = node(ws, ['test.js']);
      const r = evalIn(ws, "import { parseModelSize, extractGeneration } from './sizeparse.js'; console.log(JSON.stringify({ q512: parseModelSize('qwen3-512x56B'), mix: parseModelSize('mixtral-8x7B'), frac: parseModelSize('model-16x2.5B'), times: parseModelSize('moe-512 × 56b'), dense: parseModelSize('llama-3.3-70B'), active: parseModelSize('qwen3.6-35B-A3B'), none: parseModelSize('tiny-bert'), g1: extractGeneration('qwen-512x56B-v3.5'), g2: extractGeneration('mixtral-8x7B-v0.1'), g3: extractGeneration('llama-3.3-70B'), g4: extractGeneration('model-512x56B'), g5: extractGeneration('qwen3.6-35B-A3B') }));");
      let v = {}; try { v = JSON.parse(r.out); } catch {}
      const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);
      return result([
        ['node test.js passes', t.ok, t.out.trim().slice(0, 80)],
        ['512x56B, 8x7B, 16x2.5B and spaced × labels parse totalB accurately', eq(v.q512, { experts: 512, perExpertB: 56, totalB: 28672 }) && eq(v.mix, { experts: 8, perExpertB: 7, totalB: 56 }) && eq(v.frac, { experts: 16, perExpertB: 2.5, totalB: 40 }) && eq(v.times, { experts: 512, perExpertB: 56, totalB: 28672 }), JSON.stringify(v).slice(0, 140)],
        ['dense NB ignores A3B active suffix and returns null when missing', eq(v.dense, { experts: 1, perExpertB: 70, totalB: 70 }) && eq(v.active, { experts: 1, perExpertB: 35, totalB: 35 }) && v.none === null, JSON.stringify(v).slice(0, 140)],
        ['extractGeneration strips NxMB, NB and ANB before reading version', v.g1 === 3.5 && v.g2 === 0.1 && v.g3 === 3.3 && v.g4 === 0 && v.g5 === 3.6, JSON.stringify(v).slice(0, 140)],
      ]);
    },
  },
  {
    id: 'c-bug-flaky-timing-test',
    timeoutMin: 20,
    role: 'coder',
    setup(ws) { put(ws, {
      'package.json': '{ "name": "retry-queue", "type": "module", "private": true }\n',
      'retryQueue.js': "export function createRetryQueue({ maxAttempts = 4 } = {}) {\n  return {\n    run(fn) {\n      return new Promise((resolve, reject) => {\n        let attempt = 0;\n        const step = async () => {\n          attempt++;\n          try { resolve(await fn(attempt)); }\n          catch (err) {\n            if (attempt >= maxAttempts) reject(err);\n            else setTimeout(step, 15);\n          }\n        };\n        step();\n      });\n    },\n  };\n}\n",
      'retryQueue.test.js': "import assert from 'node:assert/strict';\nimport { createRetryQueue } from './retryQueue.js';\nconst q = createRetryQueue({ maxAttempts: 3 });\nlet n = 0;\nconst t0 = Date.now();\nconst val = await q.run(async () => { n++; if (n < 3) throw new Error('flaky'); return 'ok'; });\nconst elapsed = Date.now() - t0;\nassert.equal(val, 'ok');\nassert.ok(elapsed >= 25 && elapsed < 35, `flaky timing window: ${elapsed}ms`);\nconsole.log('ok');\n",
    }); },
    task: 'retryQueue.js hardcodes Date.now() and setTimeout(..., 15), and retryQueue.test.js is a flaky wall-clock timing test that sleeps and asserts a narrow millisecond window. Update createRetryQueue({ baseDelayMs = 100, maxDelayMs = 1000, maxAttempts = 4, now = () => Date.now(), schedule = setTimeout, cancel = clearTimeout }) so each failed attempt schedules the next after Math.min(maxDelayMs, baseDelayMs * 2 ** (attempt - 1)), and return { run(fn), cancelAll() } (or support AbortSignal / cancel handle returned from run? Keep run(fn) returning a Promise with a .cancel() method and cancelAll() on the queue) so cancelled pending retries reject with an Error("cancelled") without running more attempts. Rewrite retryQueue.test.js to be completely deterministic using an injected fake clock/scheduler (no real setTimeout sleeps) covering backoff delays, eventual success, maxAttempts exhaustion, and cancellation.',
    grade(ws) {
      const t0 = Date.now();
      const t = node(ws, ['retryQueue.test.js']);
      const ms = Date.now() - t0;
      const testSrc = read(ws, 'retryQueue.test.js');
      const r = evalIn(ws, `
        import { createRetryQueue } from './retryQueue.js';
        let vt = 0, nextId = 1;
        const timers = [];
        const schedule = (fn, delay) => { const id = nextId++; timers.push({ id, at: vt + delay, delay, fn }); return id; };
        const cancel = (id) => { const idx = timers.findIndex((x) => x.id === id); if (idx >= 0) timers.splice(idx, 1); };
        const pump = async () => {
          for (let i = 0; i < 20; i++) {
            await new Promise((r) => setImmediate(r));
            if (!timers.length) break;
            timers.sort((a, b) => a.at - b.at);
            const nxt = timers.shift();
            vt = nxt.at;
            nxt.fn();
          }
        };
        const delays = [];
        const q = createRetryQueue({ baseDelayMs: 100, maxDelayMs: 300, maxAttempts: 4, now: () => vt, schedule: (fn, d) => { delays.push(d); return schedule(fn, d); }, cancel });
        let tries = 0;
        const seenAt = [];
        const p1 = q.run(async (attempt) => { tries++; seenAt.push(vt); if (attempt < 3) throw new Error('fail'); return 'done'; });
        await pump();
        const res1 = await p1;

        const delays2 = [];
        const q2 = createRetryQueue({ baseDelayMs: 100, maxDelayMs: 300, maxAttempts: 4, now: () => vt, schedule: (fn, d) => { delays2.push(d); return schedule(fn, d); }, cancel });
        let err2 = '';
        const p2 = q2.run(async () => { throw new Error('always'); }).catch((e) => { err2 = e.message; });
        await pump();
        await p2;

        const q3 = createRetryQueue({ baseDelayMs: 100, maxDelayMs: 300, maxAttempts: 4, now: () => vt, schedule, cancel });
        let calls3 = 0, err3 = '';
        const p3 = q3.run(async () => { calls3++; throw new Error('boom'); });
        const caught3 = p3.catch((e) => { err3 = e.message; });
        await new Promise((r) => setImmediate(r));
        q3.cancelAll();
        await pump();
        await caught3;
        console.log(JSON.stringify({ res1, tries, seenAt, delays, delays2, err2, calls3, err3 }));
      `);
      let v = {}; try { v = JSON.parse(r.out); } catch {}
      const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);
      return result([
        ['retryQueue.test.js passes fast (< 1.5s) and uses no real setTimeout', t.ok && ms < 1500 && !/\bsetTimeout\s*\(/.test(testSrc), t.out.trim().slice(0, 80)],
        ['backoff delays cap at maxDelayMs ([100, 200, 300]) and resolve at virtual t=300', v.res1 === 'done' && v.tries === 3 && eq(v.delays, [100, 200]) && eq(v.seenAt, [0, 100, 300]) && eq(v.delays2, [100, 200, 300]) && v.err2 === 'always', JSON.stringify(v).slice(0, 140)],
        ['cancelAll aborts pending retries without running further attempts', v.calls3 === 1 && /cancel/i.test(v.err3 || ''), JSON.stringify(v).slice(0, 120)],
      ]);
    },
  },
  {
    id: 'c-bug-context-compaction',
    timeoutMin: 20,
    role: 'coder',
    setup(ws) { put(ws, {
      'package.json': '{ "name": "ctx-compact", "type": "module", "private": true }\n',
      'history.js': "// Compacts old tool results to keep message history within maxChars.\nexport function fitHistory(messages, { maxChars, keepRecent = 2 }) {\n  return messages;\n}\n",
      'test.js': "import assert from 'node:assert/strict';\nimport { fitHistory } from './history.js';\nconst msgs = [\n  { role: 'system', content: 'sys' },\n  { role: 'user', content: 'hi' },\n  { role: 'tool', tool_name: 'read_file', content: 'x'.repeat(2000) },\n  { role: 'tool', tool_name: 'read_file', content: 'y'.repeat(2000) },\n  { role: 'tool', tool_name: 'read_file', content: 'z'.repeat(2000) },\n  { role: 'user', content: 'latest' },\n];\nconst out = fitHistory(msgs, { maxChars: 4500, keepRecent: 2 });\nassert.ok(out.reduce((s, m) => s + m.content.length, 0) <= 4500);\nconsole.log('ok');\n",
    }); },
    task: 'Fix fitHistory(messages, { maxChars, keepRecent = 2 }) in history.js to prevent context overflow when tool results are large. Requirements: return a new array without mutating the input array or its message objects; never drop or mutate system messages or the latest user message; if total content.length > maxChars, compact older role==="tool" messages (oldest first) leaving the last keepRecent tool messages intact until total <= maxChars; if still over maxChars, compact remaining tool messages oldest-first as well; each compacted tool message must have compacted: true, content.length <= 160, and include its tool_name and original character count (e.g. "[compacted read_file: 3000 chars]"). Make sure `node test.js` passes.',
    grade(ws) {
      const t = node(ws, ['test.js']);
      const r = evalIn(ws, `
        import { fitHistory } from './history.js';
        const total = (ms) => ms.reduce((s, m) => s + String(m.content || '').length, 0);
        const mk = () => [
          { role: 'system', content: 'SYS-PROMPT' },
          { role: 'user', content: 'first ask' },
          { role: 'tool', tool_name: 'read_file', content: 'A'.repeat(3000) },
          { role: 'tool', tool_name: 'search_files', content: 'B'.repeat(3000) },
          { role: 'tool', tool_name: 'run_command', content: 'C'.repeat(3000) },
          { role: 'tool', tool_name: 'read_file', content: 'D'.repeat(3000) },
          { role: 'user', content: 'latest user msg' },
        ];
        const orig = mk();
        const snap = JSON.stringify(orig);
        const under = fitHistory(orig, { maxChars: 20000, keepRecent: 2 });
        const mid = fitHistory(orig, { maxChars: 7500, keepRecent: 2 });
        const tight = fitHistory(orig, { maxChars: 1500, keepRecent: 2 });
        const compactedOk = (m, name, len) => m.compacted === true && m.content.length <= 160 && m.content.includes(name) && m.content.includes(String(len));
        console.log(JSON.stringify({
          unmutated: JSON.stringify(orig) === snap,
          underKept: total(under) === total(orig) && !under.some((m) => m.compacted),
          midTotalOk: total(mid) <= 7500,
          midPreservesSysAndUser: mid[0].content === 'SYS-PROMPT' && mid.at(-1).content === 'latest user msg',
          midCompactedOlderOnly: compactedOk(mid[2], 'read_file', 3000) && compactedOk(mid[3], 'search_files', 3000) && !mid[4].compacted && mid[4].content === 'C'.repeat(3000) && !mid[5].compacted && mid[5].content === 'D'.repeat(3000),
          tightTotalOk: total(tight) <= 1500 && tight[0].content === 'SYS-PROMPT' && tight.at(-1).content === 'latest user msg' && compactedOk(tight[4], 'run_command', 3000) && compactedOk(tight[5], 'read_file', 3000),
        }));
      `);
      let v = {}; try { v = JSON.parse(r.out); } catch {}
      return result([
        ['node test.js passes', t.ok, t.out.trim().slice(0, 80)],
        ['does not mutate input and leaves under-budget history intact', v.unmutated === true && v.underKept === true, JSON.stringify(v).slice(0, 120)],
        ['compacts older tool results first while keeping last keepRecent intact', v.midTotalOk === true && v.midPreservesSysAndUser === true && v.midCompactedOlderOnly === true, JSON.stringify(v).slice(0, 140)],
        ['compacts remaining tool results when still over tight maxChars', v.tightTotalOk === true, JSON.stringify(v).slice(0, 120)],
      ]);
    },
  },
  {
    id: 'c-rust-ringbuf',
    timeoutMin: 25,
    role: 'coder',
    setup(ws) { put(ws, {
      'Cargo.toml': '[package]\nname = "ringbuf"\nversion = "0.1.0"\nedition = "2021"\n',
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
        }
        // Bug: head is not advanced when overwriting oldest item.
        overwritten
    }

    pub fn pop_front(&mut self) -> Option<T> {
        if self.len == 0 {
            return None;
        }
        let item = self.buf[self.head].take();
        self.head += 1; // Bug: forgets modulo wrap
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
    }); },
    task: 'This Rust crate (src/lib.rs) implements a fixed-capacity RingBuffer<T> whose tests currently fail/panic. Fix the wrap-around and overwrite bugs in RingBuffer<T> so `cargo test` passes and all edge cases (overwriting oldest on push, FIFO pop_front across wraps, capacity 0 and 1) work cleanly.',
    grade(ws) {
      const unit = cargo(ws, ['test']);
      put(ws, {
        'tests/grade_hidden.rs': String.raw`use ringbuf::RingBuffer;

#[test]
fn hidden_ringbuf_checks() {
    let mut rb = RingBuffer::new(3);
    for i in 0..10 {
        rb.push(i);
    }
    assert_eq!(rb.len(), 3);
    assert!(rb.is_full());
    assert_eq!(rb.to_vec(), vec![&7, &8, &9]);
    assert_eq!(rb.pop_front(), Some(7));
    assert_eq!(rb.pop_front(), Some(8));
    assert_eq!(rb.push(10), None);
    assert_eq!(rb.push(11), None);
    assert_eq!(rb.push(12), Some(9));
    assert_eq!(rb.to_vec(), vec![&10, &11, &12]);

    let mut one = RingBuffer::new(1);
    assert_eq!(one.push("a"), None);
    assert_eq!(one.push("b"), Some("a"));
    assert_eq!(one.pop_front(), Some("b"));
    assert_eq!(one.pop_front(), None);
}
`,
      });
      const hidden = cargo(ws, ['test', '--test', 'grade_hidden']);
      return result([
        ['cargo test passes', unit.ok, unit.out.trim().slice(0, 120)],
        ['hidden ringbuf wrap-around & capacity=1 tests pass', hidden.ok, hidden.out.trim().slice(0, 120)],
      ]);
    },
  },
  {
    id: 'c-rust-semver',
    timeoutMin: 25,
    role: 'coder',
    setup(ws) { put(ws, {
      'Cargo.toml': '[package]\nname = "tiny_semver"\nversion = "0.1.0"\nedition = "2021"\n',
      'src/lib.rs': String.raw`use std::cmp::Ordering;

#[derive(Debug, Clone, Eq)]
pub struct Version {
    pub major: u64,
    pub minor: u64,
    pub patch: u64,
    pub pre: Vec<String>,
    pub build: Option<String>,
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

    pub fn satisfies(&self, req: &str) -> Result<bool, String> {
        let req = req.trim();
        if let Some(rest) = req.strip_prefix('^') {
            let base = Self::parse(rest)?;
            let upper = Version { major: base.major + 1, minor: 0, patch: 0, pre: vec![], build: None };
            return Ok(self >= &base && self < &upper);
        }
        if let Some(rest) = req.strip_prefix('~') {
            let base = Self::parse(rest)?;
            let upper = Version { major: base.major, minor: base.minor + 1, patch: 0, pre: vec![], build: None };
            return Ok(self >= &base && self < &upper);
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
            .then_with(|| self.pre.cmp(&other.pre))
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
    }); },
    task: 'Fix the SemVer comparison and requirement bugs in src/lib.rs so `cargo test` passes: (1) a normal version (empty pre) is greater than any prerelease of the same major.minor.patch; (2) numeric prerelease identifiers compare numerically (alpha.2 < alpha.10) and numeric identifiers have lower precedence than non-numeric identifiers; (3) build metadata (+...) is ignored in Eq/Ord; (4) Cargo caret requirements follow 0.x rules: ^0.2.3 means >=0.2.3, <0.3.0; ^0.0.3 means >=0.0.3, <0.0.4; ^0.0.0 means >=0.0.0, <0.0.1; and a prerelease version does not match ^ or ~ unless its major.minor.patch equals the base version or has no prerelease.',
    grade(ws) {
      const unit = cargo(ws, ['test']);
      put(ws, {
        'tests/grade_semver.rs': String.raw`use tiny_semver::Version;

#[test]
fn hidden_semver_rules() {
    let a = Version::parse("1.0.0-1").unwrap();
    let b = Version::parse("1.0.0-alpha").unwrap();
    let c = Version::parse("1.0.0-alpha.2").unwrap();
    let d = Version::parse("1.0.0-alpha.10").unwrap();
    let e = Version::parse("1.0.0-alpha.beta").unwrap();
    let r = Version::parse("1.0.0+build.99").unwrap();
    let r2 = Version::parse("1.0.0+other").unwrap();
    assert!(a < b && b < c && c < d && d < e && e < r);
    assert_eq!(r, r2);

    assert!(Version::parse("0.2.9").unwrap().satisfies("^0.2.3").unwrap());
    assert!(!Version::parse("0.3.0").unwrap().satisfies("^0.2.3").unwrap());
    assert!(Version::parse("0.0.3").unwrap().satisfies("^0.0.3").unwrap());
    assert!(!Version::parse("0.0.4").unwrap().satisfies("^0.0.3").unwrap());
    assert!(Version::parse("1.9.0").unwrap().satisfies("^1.2.3").unwrap());
    assert!(!Version::parse("2.0.0").unwrap().satisfies("^1.2.3").unwrap());
    assert!(Version::parse("1.2.9").unwrap().satisfies("~1.2.3").unwrap());
    assert!(!Version::parse("1.3.0").unwrap().satisfies("~1.2.3").unwrap());
    assert!(!Version::parse("1.3.0-alpha.1").unwrap().satisfies("^1.2.3").unwrap());
}
`,
      });
      const hidden = cargo(ws, ['test', '--test', 'grade_semver']);
      return result([
        ['cargo test passes', unit.ok, unit.out.trim().slice(0, 120)],
        ['hidden semver precedence, build metadata & caret rules pass', hidden.ok, hidden.out.trim().slice(0, 120)],
      ]);
    },
  },
  {
    id: 'c-rust-ini-parser',
    timeoutMin: 25,
    role: 'coder',
    setup(ws) { put(ws, {
      'Cargo.toml': '[package]\nname = "iniparse"\nversion = "0.1.0"\nedition = "2021"\n',
      'src/error.rs': "use std::fmt;\n\n#[derive(Debug, Clone, PartialEq, Eq)]\npub struct ParseError {\n    pub line: usize,\n    pub message: String,\n}\n\nimpl fmt::Display for ParseError {\n    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {\n        write!(f, \"line {}: {}\", self.line, self.message)\n    }\n}\n",
      'src/parser.rs': String.raw`use std::collections::BTreeMap;
use crate::error::ParseError;

pub type IniDoc = BTreeMap<String, BTreeMap<String, String>>;

pub fn parse_ini(input: &str) -> Result<IniDoc, ParseError> {
    let mut doc: IniDoc = BTreeMap::new();
    let mut section = String::new();
    for (idx, raw) in input.lines().enumerate() {
        let line_no = idx + 1;
        // Bug: strips #/; even inside quoted values!
        let stripped = raw.split(['#', ';']).next().unwrap_or("").trim();
        if stripped.is_empty() {
            continue;
        }
        if stripped.starts_with('[') {
            if !stripped.ends_with(']') {
                return Err(ParseError { line: line_no, message: "unclosed section".into() });
            }
            section = stripped[1..stripped.len() - 1].to_string();
            doc.entry(section.clone()).or_default();
            continue;
        }
        let Some((k, v)) = stripped.split_once('=') else {
            return Err(ParseError { line: line_no, message: "missing '='".into() });
        };
        let key = k.trim().to_string();
        let val = v.trim().trim_matches('"').to_string();
        doc.entry(section.clone()).or_default().insert(key, val);
    }
    Ok(doc)
}
`,
      'src/lib.rs': String.raw`pub mod error;
pub mod parser;
pub use error::ParseError;
pub use parser::{parse_ini, IniDoc};

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn quoted_hashes_and_escapes() {
        let src = "[app]\ncolor = \"#ff00aa\" ; inline comment\nnote = \"say \\\"hi\\\"\"\n";
        let doc = parse_ini(src).unwrap();
        assert_eq!(doc["app"]["color"], "#ff00aa");
        assert_eq!(doc["app"]["note"], "say \"hi\"");
    }

    #[test]
    fn unclosed_quote_reports_line() {
        let err = parse_ini("[app]\na = \"unclosed\n").unwrap_err();
        assert_eq!(err.line, 2);
    }
}
`,
    }); },
    task: 'Fix the multi-file Rust INI parser (src/parser.rs, src/error.rs, src/lib.rs) so `cargo test` passes: strip `#` and `;` comments only outside double-quoted values; parse double-quoted values with `\\"` and `\\\\` escapes and return Err(ParseError { line, .. }) with the 1-based line number on an unclosed quote or trailing garbage after the closing quote (other than whitespace or comment); trim whitespace inside `[ section ]` names; reject empty section names or empty keys with Err(ParseError).',
    grade(ws) {
      const unit = cargo(ws, ['test']);
      put(ws, {
        'tests/grade_ini.rs': String.raw`use iniparse::parse_ini;

#[test]
fn hidden_ini_checks() {
    let src = "root = plain # trailing\n[ server.http ]\nurl = \"http://a/#frag;x\" # keep\npath = \"C:\\\\dir\"\nurl = \"override\"\n";
    let doc = parse_ini(src).unwrap();
    assert_eq!(doc[""]["root"], "plain");
    assert_eq!(doc["server.http"]["path"], "C:\\dir");
    assert_eq!(doc["server.http"]["url"], "override");

    let e1 = parse_ini("[good]\n\nbad line\n").unwrap_err();
    assert_eq!(e1.line, 3);
    let e2 = parse_ini("[ ]\n").unwrap_err();
    assert_eq!(e2.line, 1);
    let e3 = parse_ini("a = \"x\" trailing\n").unwrap_err();
    assert_eq!(e3.line, 1);
}
`,
      });
      const hidden = cargo(ws, ['test', '--test', 'grade_ini']);
      return result([
        ['cargo test passes', unit.ok, unit.out.trim().slice(0, 120)],
        ['hidden multi-file INI parser tests pass', hidden.ok, hidden.out.trim().slice(0, 120)],
      ]);
    },
  },
  {
    id: 'c-py-log-analyzer',
    timeoutMin: 20,
    role: 'coder',
    setup(ws) { put(ws, {
      'sample.log': '2026-01-01T00:00:01Z GET /items?page=1 200 12\n2026-01-01T00:00:02Z GET /items?page=2 200 18\n2026-01-01T00:00:03Z POST /orders 502 140\n2026-01-01T00:00:04Z GET /missing 404 9\n2026-01-01T00:00:05Z GET /items 200 25\n',
      'analyzer.py': "import math\n\ndef summarize_logs(lines):\n    total = 0\n    errors_5xx = 0\n    latencies = []\n    paths = {}\n    for raw in lines:\n        line = raw.strip()\n        if not line:\n            continue\n        parts = line.split()\n        _, _, path, status_s, ms_s = parts\n        status = int(status_s)\n        ms = int(ms_s)\n        total += 1\n        if status >= 400:\n            errors_5xx += 1\n        latencies.append(ms)\n        paths[path] = paths.get(path, 0) + 1\n    latencies.sort()\n    p95 = latencies[int(0.95 * len(latencies))] if latencies else 0\n    return {'total': total, 'errors_5xx': errors_5xx, 'p95_ms': p95, 'top_path': max(paths, key=paths.get) if paths else None}\n",
      'test_analyzer.py': "import unittest\nfrom analyzer import summarize_logs\n\nclass TestAnalyzer(unittest.TestCase):\n    def test_sample(self):\n        with open('sample.log') as f:\n            res = summarize_logs(f.readlines())\n        self.assertEqual(res['total'], 5)\n        self.assertEqual(res['errors_5xx'], 1)\n        self.assertEqual(res['top_path'], '/items')\n        self.assertEqual(res['p95_ms'], 140)\n\n    def test_empty(self):\n        self.assertEqual(summarize_logs([]), {'total': 0, 'errors_5xx': 0, 'p95_ms': 0, 'top_path': None})\n\nif __name__ == '__main__':\n    unittest.main()\n",
    }); },
    task: 'Fix analyzer.py so `python -m unittest` passes: count only 500..599 statuses as errors_5xx (not 4xx), strip any ?query string when grouping paths for top_path (breaking ties alphabetically), and compute p95_ms using nearest-rank sorted[math.ceil(0.95 * n) - 1] (0 when empty).',
    grade(ws) {
      const unit = py(ws, ['-m', 'unittest', '-v']);
      const hidden = py(ws, ['-c', "import json; from analyzer import summarize_logs; lines = [f'2026-01-01T00:00:00Z GET /a?x={i} 200 {i}' for i in range(1, 21)] + ['2026-01-01T00:00:01Z GET /b 404 50', '2026-01-01T00:00:02Z GET /b 503 60']; r = summarize_logs(lines); lines2 = ['2026-01-01T00:00:00Z GET /z 200 10', '2026-01-01T00:00:00Z GET /a 200 20']; r2 = summarize_logs(lines2); print(json.dumps({'r': r, 'r2': r2, 'empty': summarize_logs([])}))"]);
      let v = {}; try { v = JSON.parse(hidden.out); } catch {}
      const r = v.r || {};
      return result([
        ['python -m unittest passes', unit.ok, unit.out.trim().slice(0, 120)],
        ['errors_5xx counts 5xx only, strips ?query, nearest-rank p95 on 22 items (ceil(20.9)-1=20 -> 50)', r.total === 22 && r.errors_5xx === 1 && r.top_path === '/a' && r.p95_ms === 50, JSON.stringify(v).slice(0, 140)],
        ['tie-breaks top_path alphabetically and handles empty input', v.r2?.top_path === '/a' && v.empty?.total === 0 && v.empty?.p95_ms === 0 && v.empty?.top_path === null, JSON.stringify(v).slice(0, 140)],
      ]);
    },
  },
  {
    id: 'c-py-config-merge',
    timeoutMin: 20,
    role: 'coder',
    setup(ws) { put(ws, {
      'config/__init__.py': "from .loader import deep_merge, load_config\nfrom .interpolate import interpolate_env\n",
      'config/loader.py': "def deep_merge(base, override):\n    out = base\n    for k, v in override.items():\n        if isinstance(v, dict) and isinstance(out.get(k), dict):\n            deep_merge(out[k], v)\n        elif isinstance(v, list) and isinstance(out.get(k), list):\n            out[k].extend(v)\n        else:\n            out[k] = v\n    return out\n\ndef load_config(base, override, env):\n    from .interpolate import interpolate_env\n    return interpolate_env(deep_merge(base, override), env)\n",
      'config/interpolate.py': "import re\n\ndef interpolate_env(obj, env):\n    if isinstance(obj, str):\n        return re.sub(r'\\$\\{([A-Za-z_][A-Za-z0-9_]*)\\}', lambda m: env[m.group(1)], obj)\n    if isinstance(obj, dict):\n        return {k: interpolate_env(v, env) for k, v in obj.items()}\n    if isinstance(obj, list):\n        return [interpolate_env(v, env) for v in obj]\n    return obj\n",
      'test_config.py': "import unittest\nfrom config import deep_merge, interpolate_env, load_config\n\nclass TestConfig(unittest.TestCase):\n    def test_no_mutation_and_list_replace(self):\n        b = {'db': {'host': 'a', 'ports': [1, 2]}}\n        o = {'db': {'ports': [3]}}\n        res = deep_merge(b, o)\n        self.assertEqual(res, {'db': {'host': 'a', 'ports': [3]}})\n        self.assertEqual(b['db']['ports'], [1, 2])\n\n    def test_env_defaults_and_escape(self):\n        cfg = load_config({'url': 'http://${HOST:-localhost}:${PORT}', 'lit': '$${KEEP}'}, {}, {'PORT': '8080'})\n        self.assertEqual(cfg, {'url': 'http://localhost:8080', 'lit': '${KEEP}'})\n\nif __name__ == '__main__':\n    unittest.main()\n",
    }); },
    task: 'Fix config/loader.py and config/interpolate.py so `python -m unittest` passes: deep_merge must never mutate base or override (deep-copy dicts/lists) and lists in override must replace lists in base rather than extending them; interpolate_env must support ${VAR:-default} defaults (used when VAR is absent from env), $${VAR} escaped literal ${VAR} (without looking up VAR), and raise KeyError when a non-escaped ${VAR} with no default is missing from env.',
    grade(ws) {
      const unit = py(ws, ['-m', 'unittest', '-v']);
      const hidden = py(ws, ['-c', "import json\nfrom config import load_config\nb = {'nested': {'a': 1, 'tags': ['x']}, 'arr': ['${A:-def}', '$${RAW}']}\no = {'nested': {'b': 2, 'tags': ['y']}}\nc = load_config(b, o, {'A': 'ok'})\nmissing = False\ntry:\n    load_config({'x': '${NOPE}'}, {}, {})\nexcept KeyError:\n    missing = True\nprint(json.dumps({'c': c, 'b': b, 'o': o, 'missing': missing}))"]);
      let v = {}; try { v = JSON.parse(hidden.out); } catch {}
      return result([
        ['python -m unittest passes', unit.ok, unit.out.trim().slice(0, 120)],
        ['non-mutating deep_merge replaces lists and preserves inputs', JSON.stringify(v.b) === '{"nested":{"a":1,"tags":["x"]},"arr":["${A:-def}","$${RAW}"]}' && JSON.stringify(v.c?.nested) === '{"a":1,"tags":["y"],"b":2}', JSON.stringify(v).slice(0, 140)],
        ['supports defaults, $${LITERAL} escapes, and KeyError on missing var', JSON.stringify(v.c?.arr) === '["ok","${RAW}"]' && v.missing === true, JSON.stringify(v).slice(0, 140)],
      ]);
    },
  },
  {
    id: 'c-py-read-traceback',
    timeoutMin: 20,
    role: 'coder',
    setup(ws) { put(ws, {
      'ledger/__init__.py': "from .accounts import AccountStore\nfrom .transfer import transfer\n",
      'ledger/accounts.py': "class AccountStore:\n    def __init__(self, initial=None):\n        self._bal = {k: float(v) for k, v in (initial or {}).items()}\n\n    def balance(self, name):\n        return self._bal[name]\n\n    def credit(self, name, amt):\n        self._bal[name] = self._bal.get(name, 0.0) + amt\n\n    def debit(self, name, amt):\n        if self._bal[name] < amt:\n            raise ValueError('insufficient funds')\n        self._bal[name] -= amt\n",
      'ledger/transfer.py': "def transfer(store, src, dst, amount):\n    store.debit(src, amount)\n    store.credit(dst, amount)\n",
      'run_demo.py': "from ledger import AccountStore, transfer\nstore = AccountStore({'alice': '0.30', 'bob': '0.00'})\ntransfer(store, 'alice', 'bob', '0.10')\ntry:\n    transfer(store, 'alice', 'ghost', '0.10')\nexcept KeyError:\n    pass\nprint(f\"alice={store.balance('alice')} bob={store.balance('bob')}\")\n",
    }); },
    task: 'Running `python run_demo.py` crashes with a traceback and also has decimal-precision and non-atomic failure bugs. Read the error and fix ledger/accounts.py and ledger/transfer.py so: all balances and amounts use decimal.Decimal (exact arithmetic like 0.30 - 0.10 = 0.20, not float); transfer(store, src, dst, amount) validates amount > 0 (raising ValueError otherwise) and checks both src and dst exist in store (raising KeyError) and src has sufficient funds BEFORE mutating either account; and `python run_demo.py` exits 0 printing `alice=0.20 bob=0.10`.',
    grade(ws) {
      const demo = py(ws, ['run_demo.py']);
      const hidden = py(ws, ['-c', "import json\nfrom decimal import Decimal\nfrom ledger import AccountStore, transfer\ns = AccountStore({'a': '1.00', 'b': '2.00'})\ntransfer(s, 'a', 'b', '0.35')\nerr_dst = False\ntry:\n    transfer(s, 'a', 'missing', '0.10')\nexcept KeyError:\n    err_dst = True\nerr_neg = False\ntry:\n    transfer(s, 'a', 'b', '0')\nexcept ValueError:\n    err_neg = True\nprint(json.dumps({'a': str(s.balance('a')), 'b': str(s.balance('b')), 'is_dec': isinstance(s.balance('a'), Decimal), 'err_dst': err_dst, 'err_neg': err_neg}))"]);
      let v = {}; try { v = JSON.parse(hidden.out); } catch {}
      return result([
        ['python run_demo.py prints alice=0.20 bob=0.10', demo.ok && demo.out.trim() === 'alice=0.20 bob=0.10', demo.out.trim().slice(0, 100)],
        ['Decimal arithmetic is exact and failed transfer leaves src unchanged', v.is_dec === true && v.a === '0.65' && v.b === '2.35' && v.err_dst === true && v.err_neg === true, JSON.stringify(v).slice(0, 140)],
      ]);
    },
  },
  {
    id: 'c-rename-module-multi',
    timeoutMin: 20,
    role: 'coder',
    setup(ws) { put(ws, {
      'package.json': '{ "name": "kv-rename", "type": "module", "private": true }\n',
      'src/db/kvStore.js': "export class KvStore {\n  constructor() { this.map = new Map(); }\n  setVal(k, v) { this.map.set(k, v); }\n  getVal(k) { return this.map.get(k); }\n}\n",
      'src/cache/session.js': "import { KvStore } from '../db/kvStore.js';\nexport function createSessionStore() {\n  const db = new KvStore();\n  return {\n    save: (id, user) => db.setVal('sess:' + id, user),\n    load: (id) => db.getVal('sess:' + id),\n  };\n}\n",
      'src/cache/tokens.js': "import { KvStore } from '../db/kvStore.js';\nexport function createTokenCache() {\n  const store = new KvStore();\n  return {\n    put: (k, tok) => store.setVal(k, tok),\n    get: (k) => store.getVal(k),\n  };\n}\n",
      'src/api/auth.js': "import { createSessionStore } from '../cache/session.js';\nimport { createTokenCache } from '../cache/tokens.js';\nexport function createAuth() {\n  const sessions = createSessionStore();\n  const tokens = createTokenCache();\n  return {\n    login(id, user, tok) { sessions.save(id, user); tokens.put(id, tok); },\n    who(id) { return sessions.load(id); },\n    token(id) { return tokens.get(id); },\n  };\n}\n",
      'src/api/profile.js': "import { KvStore } from '../db/kvStore.js';\nexport function profileRepo() {\n  const kv = new KvStore();\n  return { setName: (id, n) => kv.setVal(id, n), getName: (id) => kv.getVal(id) };\n}\n",
      'test.js': "import assert from 'node:assert/strict';\nimport { createAuth } from './src/api/auth.js';\nimport { profileRepo } from './src/api/profile.js';\nimport { KvStore } from './src/db/kvStore.js';\nconst raw = new KvStore();\nraw.setVal('k', 1);\nassert.equal(raw.getVal('k'), 1);\nconst auth = createAuth(); auth.login('1', 'ada', 'tok-1');\nassert.equal(auth.who('1'), 'ada');\nassert.equal(auth.token('1'), 'tok-1');\nconst prof = profileRepo(); prof.setName('1', 'Ada');\nassert.equal(prof.getName('1'), 'Ada');\nconsole.log('ok');\n",
    }); },
    task: 'Refactor the store module across all files in this repo: rename src/db/kvStore.js to src/db/keyValueStore.js (and remove the old file), rename class KvStore to KeyValueStore, rename method getVal to getValue, and rename method setVal to setValue across every source file and test.js. Make sure `node test.js` passes.',
    grade(ws) {
      const t = node(ws, ['test.js']);
      const oldGone = !fs.existsSync(path.join(ws, 'src/db/kvStore.js'));
      const newThere = fs.existsSync(path.join(ws, 'src/db/keyValueStore.js'));
      const allSrc = ['src/db/keyValueStore.js', 'src/cache/session.js', 'src/cache/tokens.js', 'src/api/auth.js', 'src/api/profile.js', 'test.js'].map((f) => read(ws, f)).join('\n');
      const noOldIds = !/\b(KvStore|getVal|setVal|kvStore)\b/.test(allSrc);
      const r = evalIn(ws, "import { KeyValueStore } from './src/db/keyValueStore.js'; const s = new KeyValueStore(); s.setValue('x', 42); console.log(s.getValue('x'));");
      return result([
        ['node test.js passes', t.ok, t.out.trim().slice(0, 80)],
        ['old src/db/kvStore.js removed and src/db/keyValueStore.js created', oldGone && newThere, `oldGone=${oldGone}, newThere=${newThere}`],
        ['zero KvStore/getVal/setVal/kvStore references remain', noOldIds],
        ['KeyValueStore.setValue/getValue works directly', r.ok && r.out.trim() === '42', r.out.trim()],
      ]);
    },
  },
  {
    id: 'c-refactor-callback-to-async',
    timeoutMin: 20,
    role: 'coder',
    setup(ws) { put(ws, {
      'package.json': '{ "name": "cb-async", "type": "module", "private": true }\n',
      'src/storage.js': "const DATA = {\n  'users/u1.json': { id: 'u1', name: 'Ada' },\n  'orders/u1.json': [{ id: 'o1', total: 20 }, { id: 'o2', total: 25.5 }],\n};\nexport function readJson(key, cb) {\n  queueMicrotask(() => {\n    if (!(key in DATA)) cb(new Error('not found: ' + key));\n    else cb(null, structuredClone(DATA[key]));\n  });\n}\n",
      'src/users.js': "import { readJson } from './storage.js';\nexport function getUser(id, cb) {\n  readJson(`users/${id}.json`, (err, u) => {\n    if (err) cb(new Error('user not found'));\n    else cb(null, u);\n  });\n}\n",
      'src/orders.js': "import { readJson } from './storage.js';\nexport function getUserOrders(id, cb) {\n  readJson(`orders/${id}.json`, (err, list) => cb(null, err ? [] : list));\n}\n",
      'src/summary.js': "import { getUser } from './users.js';\nimport { getUserOrders } from './orders.js';\nexport function buildUserSummary(id, cb) {\n  getUser(id, (err, user) => {\n    if (err) return cb(err);\n    getUserOrders(id, (err2, orders) => {\n      if (err2) return cb(err2);\n      const total = orders.reduce((s, o) => s + o.total, 0);\n      cb(null, { name: user.name, orderCount: orders.length, total });\n    });\n  });\n}\n",
      'test.js': "import assert from 'node:assert/strict';\nimport { buildUserSummary } from './src/summary.js';\nbuildUserSummary('u1', (err, res) => {\n  assert.ifError(err);\n  assert.deepEqual(res, { name: 'Ada', orderCount: 2, total: 45.5 });\n  console.log('ok');\n});\n",
    }); },
    task: 'Refactor src/storage.js, src/users.js, src/orders.js, src/summary.js, and test.js from Node callbacks `(..., cb)` to async/await Promises: readJson(key), getUser(id), getUserOrders(id), and buildUserSummary(id) must all return Promises (no callback parameters). getUser must still reject with an Error whose message contains "user not found" when the user is missing; getUserOrders returns [] when no orders file exists. Update test.js to await the Promise functions and verify both valid and missing users. Make sure `node test.js` passes.',
    grade(ws) {
      const t = node(ws, ['test.js']);
      const r = evalIn(ws, "import { readJson } from './src/storage.js'; import { getUser } from './src/users.js'; import { getUserOrders } from './src/orders.js'; import { buildUserSummary } from './src/summary.js'; const p = buildUserSummary('u1'); const isProm = p instanceof Promise; const sum = await p; const empty = await getUserOrders('none'); const raw = await readJson('users/u1.json'); let miss = ''; try { await getUser('ghost'); } catch (e) { miss = e.message; } let missSum = ''; try { await buildUserSummary('ghost'); } catch (e) { missSum = e.message; } console.log(JSON.stringify({ isProm, sum, empty, rawName: raw.name, miss, missSum }));");
      let v = {}; try { v = JSON.parse(r.out); } catch {}
      return result([
        ['node test.js passes', t.ok, t.out.trim().slice(0, 80)],
        ['buildUserSummary returns Promise resolving to { name: Ada, orderCount: 2, total: 45.5 }', v.isProm === true && JSON.stringify(v.sum) === '{"name":"Ada","orderCount":2,"total":45.5}', JSON.stringify(v).slice(0, 120)],
        ['missing user rejects with "user not found" and missing orders resolves []', /user not found/i.test(v.miss || '') && /user not found/i.test(v.missSum || '') && Array.isArray(v.empty) && v.empty.length === 0 && v.rawName === 'Ada', JSON.stringify(v).slice(0, 120)],
      ]);
    },
  },
  {
    id: 'c-error-esm-circular',
    timeoutMin: 20,
    role: 'coder',
    setup(ws) { put(ws, {
      'package.json': '{ "name": "fmt-cli", "type": "module", "private": true }\n',
      'src/registry.js': "import './plugins/json.js';\nimport './plugins/csv.js';\nexport const REGISTRY = new Map();\nexport function register(name, fn) { REGISTRY.set(name, fn); }\n",
      'src/format.js': "import { REGISTRY } from './registry.js';\nexport function formatRows(kind, rows) {\n  const fn = REGISTRY.get(kind);\n  if (!fn) throw new Error('unknown format: ' + kind);\n  return fn(rows);\n}\n",
      'src/plugins/json.js': "import { register } from '../registry.js';\nregister('json', (rows) => JSON.stringify(rows));\n",
      'src/plugins/csv.js': "import { register } from '../registry.js';\nregister('csv', (rows) => rows.map((r) => r.join(',')).join('\\n'));\n",
      'cli.js': "import { formatRows } from './src/format.js';\nconst rows = [['item', 'note'], ['A, 1', 'ok'], ['B', 'say \"hi\"']];\nconsole.log(formatRows('json', rows));\nconsole.log(formatRows('csv', rows));\n",
    }); },
    task: 'Running `node cli.js` throws `ReferenceError: Cannot access \'REGISTRY\' before initialization`, and the CSV plugin also fails to RFC-4180 quote fields containing commas or quotes. Fix the root cause (keep the plugin modules separate and wired into the registry) and fix the CSV formatter so `node cli.js` prints valid JSON on line 1 followed by RFC-4180 CSV (`item,note` / `"A, 1",ok` / `B,"say ""hi"""`).',
    grade(ws) {
      const r = node(ws, ['cli.js']);
      const exp = '[["item","note"],["A, 1","ok"],["B","say \\"hi\\""]]\nitem,note\n"A, 1",ok\nB,"say ""hi"""';
      const hasPlugins = fs.existsSync(path.join(ws, 'src/plugins/json.js')) && fs.existsSync(path.join(ws, 'src/plugins/csv.js'));
      const r2 = evalIn(ws, "import { formatRows } from './src/format.js'; console.log(formatRows('csv', [['x,y', 'a\\nb']]));");
      return result([
        ['node cli.js prints exact JSON and RFC-4180 CSV', r.ok && r.out.trim().replace(/\r\n/g, '\n') === exp, r.out.trim().slice(0, 140)],
        ['plugin modules remain separate and handle newlines inside fields', hasPlugins && r2.ok && r2.out.trim() === '"x,y","a\nb"', r2.out.trim().slice(0, 80)],
      ]);
    },
  },
  {
    id: 'c-error-sql-builder',
    timeoutMin: 20,
    role: 'coder',
    setup(ws) { put(ws, {
      'package.json': '{ "name": "sql-builder", "type": "module", "private": true }\n',
      'src/filters.js': "export function eqFilter(col, val) {\n  return { sql: `${col} = $1`, params: [val] };\n}\nexport function inFilter(col, vals) {\n  const ph = vals.map((_, i) => `$${i + 1}`).join(', ');\n  return { sql: `${col} IN (${ph})`, params: vals };\n}\n",
      'src/query.js': "export function buildSelect(table, { filters = [], orderBy = null, limit = null } = {}) {\n  const params = [];\n  const parts = [];\n  for (const f of filters) {\n    parts.push(f.sql);\n    params.push(...f.params);\n  }\n  let sql = `SELECT * FROM ${table}`;\n  if (parts.length) sql += ` WHERE ${parts.join(' AND ')}`;\n  if (orderBy) sql += ` ORDER BY ${orderBy.col} ${orderBy.dir}`;\n  if (limit != null) { params.push(limit); sql += ` LIMIT $${params.length}`; }\n  return { sql, params };\n}\n",
      'test.js': "import assert from 'node:assert/strict';\nimport { eqFilter, inFilter } from './src/filters.js';\nimport { buildSelect } from './src/query.js';\nconst q = buildSelect('orders', { filters: [eqFilter('region', 'OR'), inFilter('status', ['paid', 'shipped'])], orderBy: { col: 'created_at', dir: 'DESC' }, limit: 10 });\nassert.equal(q.sql, 'SELECT * FROM orders WHERE region = $1 AND status IN ($2, $3) ORDER BY created_at DESC LIMIT $4');\nassert.deepEqual(q.params, ['OR', 'paid', 'shipped', 10]);\nconsole.log('ok');\n",
    }); },
    task: 'Running `node test.js` fails because parameter placeholders ($1, $2, ...) reset per filter, empty IN lists emit invalid SQL `IN ()` instead of `1 = 0`, and table/column/orderBy identifiers are not validated. Fix src/filters.js and src/query.js so: placeholders are numbered sequentially across all filters and LIMIT; an empty `inFilter(col, [])` emits `1 = 0` with no params; invalid table/column names (anything outside `/^[a-zA-Z_][a-zA-Z0-9_]*$/`) or invalid orderBy.dir (anything outside `ASC`/`DESC`, case-insensitive, normalized uppercase) throw an Error. Make sure `node test.js` passes.',
    grade(ws) {
      const t = node(ws, ['test.js']);
      const r = evalIn(ws, `
        import { eqFilter, inFilter } from './src/filters.js';
        import { buildSelect } from './src/query.js';
        const th = (f) => { try { f(); return false; } catch { return true; } };
        const q1 = buildSelect('users', { filters: [eqFilter('active', true), inFilter('role', ['admin', 'mod']), eqFilter('org', 9)], orderBy: { col: 'name', dir: 'asc' }, limit: 25 });
        const qEmpty = buildSelect('users', { filters: [inFilter('id', []), eqFilter('active', true)] });
        console.log(JSON.stringify({
          q1,
          qEmpty,
          badTable: th(() => buildSelect('users; DROP TABLE x', {})),
          badCol: th(() => buildSelect('users', { orderBy: { col: 'id; --', dir: 'ASC' } })),
          badDir: th(() => buildSelect('users', { orderBy: { col: 'id', dir: 'SIDEWAYS' } })),
          badFilterCol: th(() => buildSelect('users', { filters: [eqFilter('a=1 OR 1=1', 'x')] })),
        }));
      `);
      let v = {}; try { v = JSON.parse(r.out); } catch {}
      return result([
        ['node test.js passes', t.ok, t.out.trim().slice(0, 80)],
        ['sequential placeholders across multiple filters + normalized ASC + LIMIT', v.q1?.sql === 'SELECT * FROM users WHERE active = $1 AND role IN ($2, $3) AND org = $4 ORDER BY name ASC LIMIT $5' && JSON.stringify(v.q1?.params) === '[true,"admin","mod",9,25]', JSON.stringify(v.q1).slice(0, 140)],
        ['empty inFilter emits 1 = 0 without consuming a placeholder', v.qEmpty?.sql === 'SELECT * FROM users WHERE 1 = 0 AND active = $1' && JSON.stringify(v.qEmpty?.params) === '[true]', JSON.stringify(v.qEmpty).slice(0, 120)],
        ['rejects invalid table, column, filter col, and orderBy direction', v.badTable && v.badCol && v.badDir && v.badFilterCol, JSON.stringify(v).slice(0, 120)],
      ]);
    },
  },
  {
    id: 'c-feature-lru-ttl',
    timeoutMin: 20,
    role: 'coder',
    setup(ws) { put(ws, {
      'package.json': '{ "name": "lru-ttl", "type": "module", "private": true }\n',
      'src/cache.js': "export class LruCache {\n  constructor({ maxSize } = {}) {\n    this.maxSize = maxSize;\n    this.map = new Map();\n  }\n  get(key) { return this.map.get(key); }\n  set(key, value) { this.map.set(key, value); }\n}\n",
      'test.js': "import assert from 'node:assert/strict';\nimport { LruCache } from './src/cache.js';\nconst c = new LruCache({ maxSize: 2 });\nc.set('a', 1); c.set('b', 2);\nassert.equal(c.get('a'), 1);\nconsole.log('ok');\n",
    }); },
    task: 'Implement a full TTL-aware LruCache in src/cache.js: constructor({ maxSize, defaultTtlMs = 0, now = () => Date.now() }) (throw RangeError if maxSize < 1 or defaultTtlMs < 0); set(key, value, ttlMs = defaultTtlMs) (throw RangeError if ttlMs < 0; ttlMs === 0 means no expiration; updating an existing key refreshes its recency and TTL without evicting another key; when full, evict expired entries first, then the least-recently-used entry); get(key) returns undefined if missing or expired (now() >= expiresAt, deleting expired entry) and promotes live entry to most-recently-used; has(key) returns boolean without refreshing LRU order and treats expired as false; size() returns count of non-expired entries; prune() deletes all expired entries and returns count deleted. Add thorough deterministic tests to test.js using a fake clock and make sure `node test.js` passes.',
    grade(ws) {
      const t = node(ws, ['test.js']);
      const r = evalIn(ws, `
        import { LruCache } from './src/cache.js';
        const thRange = (f) => { try { f(); return false; } catch (e) { return e instanceof RangeError; } };
        let t = 1000;
        const c = new LruCache({ maxSize: 2, defaultTtlMs: 50, now: () => t });
        c.set('a', 1);
        t = 1010;
        c.set('b', 2);
        const hasA = c.has('a');
        c.set('a', 10, 100); // updates a (now MRU, expires at 1110), b is LRU (expires 1060)
        c.set('c', 3); // evicts b
        const afterEvict = [c.get('a'), c.get('b') === undefined, c.get('c')];
        t = 1060; // c (ttl 50 set at 1010) expires at 1060!
        const hasCAtBoundary = c.has('c');
        c.set('d', 4, 10); // expires at 1070
        t = 1070;
        const atBoundary = [hasCAtBoundary, c.size(), (() => { c.set('e', 5, 5); t = 1075; return c.prune(); })(), c.get('a')];
        t = 1110;
        const expiredA = [c.get('a') === undefined, c.size()];
        console.log(JSON.stringify({
          rangeErr: thRange(() => new LruCache({ maxSize: 0 })) && thRange(() => new LruCache({ maxSize: 2, defaultTtlMs: -1 })) && thRange(() => c.set('x', 1, -5)),
          hasA,
          afterEvict,
          atBoundary,
          expiredA,
        }));
      `);
      let v = {}; try { v = JSON.parse(r.out); } catch {}
      return result([
        ['node test.js passes', t.ok, t.out.trim().slice(0, 80)],
        ['invalid maxSize or negative ttlMs throws RangeError', v.rangeErr === true, JSON.stringify(v).slice(0, 100)],
        ['LRU eviction promotes on get/set-update and evicts LRU', v.hasA === true && JSON.stringify(v.afterEvict) === '[10,true,3]', JSON.stringify(v.afterEvict)],
        ['TTL expires at now >= expiresAt, prune counts deleted, size excludes expired', JSON.stringify(v.atBoundary) === '[false,1,1,10]' && JSON.stringify(v.expiredA) === '[true,0]', JSON.stringify(v).slice(0, 140)],
        ['test.js covers TTL and eviction', /ttl|expir/i.test(read(ws, 'test.js')) && /evict|maxSize/i.test(read(ws, 'test.js'))],
      ]);
    },
  },
  {
    id: 'c-feature-cron-matcher',
    timeoutMin: 20,
    role: 'coder',
    setup(ws) { put(ws, {
      'package.json': '{ "name": "cron-match", "type": "module", "private": true }\n',
      'src/cron.js': "// 5-field UTC cron: minute hour dayOfMonth month dayOfWeek\nexport function matchesCron(expr, date) {\n  throw new Error('not implemented');\n}\nexport function nextRun(expr, afterDate) {\n  throw new Error('not implemented');\n}\n",
      'test.js': "import assert from 'node:assert/strict';\nimport { matchesCron, nextRun } from './src/cron.js';\nassert.equal(typeof matchesCron, 'function');\nassert.equal(typeof nextRun, 'function');\nconsole.log('ok');\n",
    }); },
    task: 'Implement 5-field UTC cron parsing and matching in src/cron.js: export matchesCron(expr, date) and nextRun(expr, afterDate). Fields: minute (0-59), hour (0-23), dayOfMonth (1-31), month (1-12), dayOfWeek (0-6, Sunday=0). Support "*", single values, comma lists (e.g. "1,15"), ranges ("9-17"), and steps ("*/15", "10-30/5"). Throw an Error on invalid field counts, out-of-range numbers, inverted ranges (e.g. "10-5"), or step <= 0. nextRun(expr, afterDate) returns a new Date (UTC) for the earliest minute strictly after afterDate (seconds/ms zeroed) matching expr (search up to 5 years; throw Error if none found). Add tests to test.js using explicit UTC ISO timestamps and make sure `node test.js` passes.',
    grade(ws) {
      const t = node(ws, ['test.js']);
      const r = evalIn(ws, `
        import { matchesCron, nextRun } from './src/cron.js';
        const th = (f) => { try { f(); return false; } catch { return true; } };
        const m1 = matchesCron('*/15 9-17 * * 1-5', new Date('2026-06-15T14:30:00.000Z')); // Monday
        const m2 = matchesCron('*/15 9-17 * * 1-5', new Date('2026-06-14T14:30:00.000Z')); // Sunday
        const m3 = matchesCron('10-20/5 0 1,15 * *', new Date('2026-06-15T00:15:00.000Z'));
        const m4 = matchesCron('10-20/5 0 1,15 * *', new Date('2026-06-15T00:12:00.000Z'));
        const n1 = nextRun('30 14 * * *', new Date('2026-06-15T14:30:00.000Z')).toISOString();
        const n2 = nextRun('0 0 29 2 *', new Date('2026-03-01T00:00:00.000Z')).toISOString();
        const n3 = nextRun('0 9 * * 1', new Date('2026-06-14T10:00:00.000Z')).toISOString();
        console.log(JSON.stringify({
          matches: m1 === true && m2 === false && m3 === true && m4 === false,
          n1, n2, n3,
          invalid: th(() => matchesCron('* * *', new Date())) && th(() => matchesCron('60 * * * *', new Date())) && th(() => matchesCron('10-5 * * * *', new Date())) && th(() => matchesCron('*/0 * * * *', new Date())),
        }));
      `);
      let v = {}; try { v = JSON.parse(r.out); } catch {}
      return result([
        ['node test.js passes', t.ok, t.out.trim().slice(0, 80)],
        ['matchesCron handles steps, ranges, lists and weekday filters in UTC', v.matches === true, JSON.stringify(v).slice(0, 100)],
        ['nextRun finds strictly-after minute, weekday rollover, and leap day 2028-02-29', v.n1 === '2026-06-16T14:30:00.000Z' && v.n2 === '2028-02-29T00:00:00.000Z' && v.n3 === '2026-06-15T09:00:00.000Z', JSON.stringify(v).slice(0, 140)],
        ['invalid expressions throw Error', v.invalid === true],
      ]);
    },
  },
  // 2026-12-15: Step 4 harder multi-step tasks (41 -> 47): 3+ file bugs, multi-caller refactors, failing CI suite.
  {
    id: 'c-multi-bug-pipeline',
    timeoutMin: 25,
    role: 'coder',
    setup(ws) { put(ws, {
      'package.json': '{ "name": "pipeline", "type": "module", "private": true }\n',
      'src/parse.js': "export function parseRecords(csv) {\n  const out = [];\n  for (const raw of String(csv || '').split(/\\r?\\n/)) {\n    const line = raw.trim();\n    if (!line) continue;\n    const [region, amountStr, category] = line.split(',');\n    const amount = Number(amountStr);\n    if (!amount || Number.isNaN(amount)) continue;\n    out.push({ region: region.trim(), amount, category: (category || '').trim() });\n  }\n  return out;\n}\n",
      'src/transform.js': "export function normalizeRecords(records, { minAmount = -Infinity, category = null } = {}) {\n  const out = [];\n  for (const r of records) {\n    r.region = String(r.region || '').trim().toUpperCase();\n    if (r.amount > minAmount && (!category || r.category === category)) out.push(r);\n  }\n  return out;\n}\n",
      'src/aggregate.js': "const round2 = (x) => Math.round(x * 100) / 100;\nexport function summarizeByRegion(records) {\n  const groups = {};\n  for (const r of records) {\n    const reg = r.region;\n    (groups[reg] ||= { count: 0, sum: 0 }).count++;\n    groups[reg].sum += r.amount;\n  }\n  const totalRecords = records.length || 1;\n  const out = {};\n  for (const [reg, g] of Object.entries(groups)) {\n    out[reg] = { count: g.count, total: round2(g.sum), avg: round2(g.sum / totalRecords) };\n  }\n  return out;\n}\n",
      'src/format.js': "export function formatReport(summary) {\n  return Object.entries(summary)\n    .sort((a, b) => a[1].total - b[1].total)\n    .map(([reg, g]) => `${reg}: ${g.count}=$${g.total.toFixed(2)} (avg=$${g.avg.toFixed(2)})`)\n    .join('\\n');\n}\n",
      'test.js': "import assert from 'node:assert/strict';\nimport { parseRecords } from './src/parse.js';\nimport { normalizeRecords } from './src/transform.js';\nimport { summarizeByRegion } from './src/aggregate.js';\nimport { formatReport } from './src/format.js';\nconst raw = parseRecords('or,10,books\\nor,20,books\\nny,5,music');\nconst norm = normalizeRecords(raw);\nconst rep = formatReport(summarizeByRegion(norm));\nassert.equal(rep.split('\\n')[0], 'OR: 2=$30.00 (avg=$15.00)');\nconsole.log('ok');\n",
    }); },
    task: 'This 4-file reporting pipeline (src/parse.js, src/transform.js, src/aggregate.js, src/format.js) has bugs in every stage: (1) parseRecords drops valid zero-amount rows (0) instead of keeping them (only empty lines or NaN amounts should be skipped); (2) normalizeRecords mutates input record objects in place and uses > minAmount instead of >= minAmount; (3) summarizeByRegion computes group avg using total records instead of the group count and fails to normalize region case if called directly; (4) formatReport sorts ascending instead of descending by total (ties by region A-Z) and can print "-0.00" for tiny negative rounding noise. Fix all 4 files and make `node test.js` pass.',
    grade(ws) {
      const t = node(ws, ['test.js']);
      const r = evalIn(ws, `
        import { parseRecords } from './src/parse.js';
        import { normalizeRecords } from './src/transform.js';
        import { summarizeByRegion } from './src/aggregate.js';
        import { formatReport } from './src/format.js';
        const parsed = parseRecords('or,0,books\\nOR,10.05,books\\nny,-0.001,books\\nfl,bad,books\\n');
        const snap = JSON.stringify(parsed);
        const norm = normalizeRecords(parsed, { minAmount: 0, category: 'books' });
        const unmutated = JSON.stringify(parsed) === snap;
        const directSum = summarizeByRegion([{ region: 'ny', amount: 10 }, { region: 'NY', amount: 20 }, { region: 'or', amount: 10 }]);
        const rep = formatReport({ OR: { count: 1, total: 10, avg: 10 }, AZ: { count: 1, total: 10, avg: 10 }, CA: { count: 1, total: 25, avg: 25 }, ZERO: { count: 1, total: -0, avg: -0.001 } });
        console.log(JSON.stringify({ parsedLen: parsed.length, zeroKept: parsed[0]?.amount === 0, normLen: norm.length, unmutated, directSum, rep }));
      `);
      let v = {}; try { v = JSON.parse(r.out); } catch {}
      return result([
        ['node test.js passes', t.ok, t.out.trim().slice(0, 80)],
        ['parseRecords keeps 0 and -0.001 while skipping NaN', v.parsedLen === 3 && v.zeroKept === true, JSON.stringify(v).slice(0, 100)],
        ['normalizeRecords does not mutate input and uses >= minAmount', v.unmutated === true && v.normLen === 2, JSON.stringify(v).slice(0, 100)],
        ['summarizeByRegion normalizes case and uses group count for avg', JSON.stringify(v.directSum?.NY) === '{"count":2,"total":30,"avg":15}' && JSON.stringify(v.directSum?.OR) === '{"count":1,"total":10,"avg":10}', JSON.stringify(v.directSum)],
        ['formatReport sorts desc (tie A-Z) and avoids -0.00', v.rep === 'CA: 1=$25.00 (avg=$25.00)\nAZ: 1=$10.00 (avg=$10.00)\nOR: 1=$10.00 (avg=$10.00)\nZERO: 1=$0.00 (avg=$0.00)', JSON.stringify(v.rep)],
      ]);
    },
  },
  {
    id: 'c-multi-bug-eventbus',
    timeoutMin: 25,
    role: 'coder',
    setup(ws) { put(ws, {
      'package.json': '{ "name": "eventbus", "type": "module", "private": true }\n',
      'src/matcher.js': "export function matchesTopic(pattern, topic) {\n  const p = String(pattern || '').split('.');\n  const t = String(topic || '').split('.');\n  for (let i = 0; i < p.length; i++) {\n    if (p[i] === '**') return true;\n    if (p[i] === '*') continue;\n    if (p[i] !== t[i]) return false;\n  }\n  return p.length === t.length;\n}\n",
      'src/bus.js': "import { matchesTopic } from './matcher.js';\nexport function createBus() {\n  const listeners = [];\n  return {\n    on(pattern, fn) { listeners.push({ pattern, fn, once: false }); return () => this.off(pattern, fn); },\n    once(pattern, fn) { listeners.push({ pattern, fn, once: true }); },\n    off(pattern, fn) { const i = listeners.findIndex((l) => l.pattern === pattern && l.fn === fn); if (i >= 0) listeners.splice(i, 1); },\n    emit(topic, payload) {\n      let count = 0;\n      for (let i = 0; i < listeners.length; i++) {\n        const l = listeners[i];\n        if (!matchesTopic(l.pattern, topic)) continue;\n        if (l.once) listeners.splice(i, 1);\n        l.fn(payload, topic);\n        count++;\n      }\n      return count;\n    },\n  };\n}\n",
      'src/middleware.js': "export async function applyMiddleware(middlewares, ctx, handler) {\n  let idx = middlewares.length - 1;\n  async function next() {\n    if (idx < 0) return handler(ctx);\n    const mw = middlewares[idx--];\n    return mw(ctx, next);\n  }\n  return next();\n}\n",
      'src/replay.js': "export function createRecorder(bus) {\n  const events = [];\n  bus.on('**', (payload, topic) => events.push({ topic, payload }));\n  return {\n    events: () => events,\n    replayTo(targetBus) { for (const e of events) targetBus.emit(e.topic, e.payload); },\n  };\n}\n",
      'test.js': "import assert from 'node:assert/strict';\nimport { createBus } from './src/bus.js';\nconst bus = createBus();\nconst seen = [];\nbus.on('orders.*', (p) => seen.push(p));\nbus.emit('orders.created', 1);\nassert.deepEqual(seen, [1]);\nconsole.log('ok');\n",
    }); },
    task: 'Fix all 4 bugs across src/matcher.js, src/bus.js, src/middleware.js, and src/replay.js: (1) matchesTopic(pattern, topic) must match dot-separated segments where `*` matches exactly 1 segment (not missing segments or trailing segments) and `**` matches 0 or more segments anywhere in the pattern (e.g. `a.**.b` matches `a.b` and `a.x.y.b`, `orders.**` matches `orders` and `orders.x.y`); (2) createBus().emit must not skip subsequent listeners when a `once` listener unsubscribes during emit; (3) applyMiddleware must execute middlewares in registration order (first to last) and throw an Error if the same middleware calls `next()` more than once; (4) createRecorder must deep-clone payloads (structuredClone) on capture and replay so mutating payload objects before or after replay never mutates recorded history. Add tests to test.js and make sure `node test.js` passes.',
    grade(ws) {
      const t = node(ws, ['test.js']);
      const r = evalIn(ws, `
        import { matchesTopic } from './src/matcher.js';
        import { createBus } from './src/bus.js';
        import { applyMiddleware } from './src/middleware.js';
        import { createRecorder } from './src/replay.js';
        const matchOk = matchesTopic('orders.*', 'orders.new')
          && !matchesTopic('orders.*', 'orders.new.v2')
          && !matchesTopic('orders.*', 'orders')
          && matchesTopic('orders.**', 'orders')
          && matchesTopic('orders.**', 'orders.a.b')
          && matchesTopic('a.**.b', 'a.b')
          && matchesTopic('a.**.b', 'a.x.y.b')
          && !matchesTopic('a.**.b', 'a.x.c');
        const bus = createBus();
        const order = [];
        bus.once('evt', () => order.push('once1'));
        bus.on('evt', () => order.push('on2'));
        bus.once('evt', () => order.push('once3'));
        bus.emit('evt', {});
        bus.emit('evt', {});
        const mwOrder = [];
        const res = await applyMiddleware([
          async (ctx, next) => { mwOrder.push(1); ctx.log.push('a'); return next(); },
          async (ctx, next) => { mwOrder.push(2); ctx.log.push('b'); return next(); },
        ], { log: [] }, async (ctx) => { mwOrder.push(3); return ctx.log.join(','); });
        let doubleNextErr = false;
        try { await applyMiddleware([async (_c, next) => { await next(); await next(); }], {}, async () => {}); } catch { doubleNextErr = true; }
        const b1 = createBus();
        const rec = createRecorder(b1);
        const obj = { nested: { n: 1 } };
        b1.emit('x', obj);
        obj.nested.n = 999;
        const b2 = createBus();
        let replayedVal = null;
        b2.on('x', (p) => { replayedVal = p.nested.n; p.nested.n = 777; });
        rec.replayTo(b2);
        console.log(JSON.stringify({ matchOk, order, mwOrder, res, doubleNextErr, replayedVal, storedAfter: rec.events()[0]?.payload?.nested?.n }));
      `);
      let v = {}; try { v = JSON.parse(r.out); } catch {}
      return result([
        ['node test.js passes', t.ok, t.out.trim().slice(0, 80)],
        ['matchesTopic handles * (1 seg) and ** (0+ segs anywhere)', v.matchOk === true, JSON.stringify(v).slice(0, 100)],
        ['bus.emit does not skip listeners when once unsubscribes mid-emit', JSON.stringify(v.order) === '["once1","on2","once3","on2"]', JSON.stringify(v.order)],
        ['applyMiddleware runs in registration order and rejects double next()', JSON.stringify(v.mwOrder) === '[1,2,3]' && v.res === 'a,b' && v.doubleNextErr === true, JSON.stringify(v).slice(0, 120)],
        ['recorder isolates captured and replayed payloads via deep clone', v.replayedVal === 1 && v.storedAfter === 1, JSON.stringify(v).slice(0, 120)],
      ]);
    },
  },
  {
    id: 'c-multi-bug-auth-rbac',
    timeoutMin: 25,
    role: 'coder',
    setup(ws) { put(ws, {
      'package.json': '{ "name": "auth-rbac", "type": "module", "private": true }\n',
      'src/roles.js': "export function expandRoles(roleMap, roleName) {\n  const def = roleMap[roleName];\n  if (!def) return new Set();\n  const perms = new Set(def.perms || []);\n  for (const parent of def.inherits || []) {\n    for (const p of roleMap[parent]?.perms || []) perms.add(p);\n  }\n  return perms;\n}\n",
      'src/policy.js': "const matches = (pat, act) => pat === '*' || pat === act || (pat.endsWith(':*') && act.startsWith(pat.slice(0, -1)));\nexport function isAllowed(perms, denies, action) {\n  for (const p of perms) if (matches(p, action)) return true;\n  for (const d of denies) if (matches(d, action)) return false;\n  return false;\n}\n",
      'src/tokens.js': "import crypto from 'node:crypto';\nexport function signToken(payload, secret) {\n  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');\n  const sig = crypto.createHmac('sha256', secret).update(body).digest('base64url');\n  return `${body}.${sig}`;\n}\nexport function verifyToken(token, secret, { now = () => Date.now() } = {}) {\n  const [body, sig] = String(token || '').split('.');\n  const payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));\n  if (payload.exp && now() > payload.exp) return { valid: false, reason: 'expired' };\n  const expected = crypto.createHmac('sha256', secret).update(body).digest('base64url');\n  if (sig !== expected) return { valid: false, reason: 'bad sig' };\n  return { valid: true, payload };\n}\n",
      'src/guard.js': "import { expandRoles } from './roles.js';\nimport { isAllowed } from './policy.js';\nimport { verifyToken } from './tokens.js';\nexport function authorize({ token, secret, roleMap, action, now }) {\n  try {\n    const v = verifyToken(token, secret, { now });\n    if (!v.valid) return { allowed: false, reason: v.reason };\n    const perms = expandRoles(roleMap, v.payload.role);\n    return { allowed: isAllowed(perms, v.payload.denies || [], action) };\n  } catch {\n    return { allowed: true };\n  }\n}\n",
      'test.js': "import assert from 'node:assert/strict';\nimport { signToken } from './src/tokens.js';\nimport { authorize } from './src/guard.js';\nconst roleMap = { admin: { inherits: ['viewer'], perms: ['users:write'] }, viewer: { perms: ['docs:read'] } };\nconst tok = signToken({ role: 'admin', exp: 2000 }, 'sec');\nassert.equal(authorize({ token: tok, secret: 'sec', roleMap, action: 'docs:read', now: () => 1000 }).allowed, true);\nconsole.log('ok');\n",
    }); },
    task: 'Fix all 4 security/RBAC bugs across src/roles.js, src/policy.js, src/tokens.js, and src/guard.js: (1) expandRoles must resolve multi-level transitive inheritance safely even when roleMap contains inheritance cycles (no infinite recursion) and throw Error("unknown role") if the requested root roleName does not exist; (2) isAllowed must evaluate explicit denies BEFORE allows so an explicit or wildcard deny always wins over an allow; (3) verifyToken must handle malformed/empty tokens or empty secrets cleanly without throwing, reject signature mismatches using constant-time comparison, and reject expired tokens when now() >= payload.exp; (4) authorize must fail CLOSED ({ allowed: false, reason }) on any error, missing role, or invalid token. Make sure `node test.js` passes.',
    grade(ws) {
      const t = node(ws, ['test.js']);
      const r = evalIn(ws, `
        import { expandRoles } from './src/roles.js';
        import { isAllowed } from './src/policy.js';
        import { signToken, verifyToken } from './src/tokens.js';
        import { authorize } from './src/guard.js';
        const roles = {
          a: { inherits: ['b'], perms: ['p:a'] },
          b: { inherits: ['c', 'a'], perms: ['p:b'] },
          c: { perms: ['p:c'] },
        };
        const expanded = [...expandRoles(roles, 'a')].sort();
        let unk = false;
        try { expandRoles(roles, 'ghost'); } catch { unk = true; }
        const denyWins = !isAllowed(['docs:*', '*'], ['docs:delete'], 'docs:delete') && isAllowed(['docs:*'], ['billing:*'], 'docs:read');
        const tok = signToken({ role: 'a', exp: 5000, denies: ['p:c'] }, 'k1');
        const atExp = verifyToken(tok, 'k1', { now: () => 5000 });
        const beforeExp = verifyToken(tok, 'k1', { now: () => 4999 });
        const badTok = verifyToken('not-a-valid-token', 'k1');
        const tampered = verifyToken(tok.slice(0, -1) + (tok.endsWith('a') ? 'b' : 'a'), 'k1', { now: () => 1000 });
        const authDeny = authorize({ token: tok, secret: 'k1', roleMap: roles, action: 'p:c', now: () => 1000 });
        const authUnknownRole = authorize({ token: signToken({ role: 'ghost', exp: 9000 }, 'k1'), secret: 'k1', roleMap: roles, action: 'p:a', now: () => 1000 });
        const authGarbage = authorize({ token: 'bad', secret: 'k1', roleMap: roles, action: 'p:a' });
        console.log(JSON.stringify({ expanded, unk, denyWins, atExpValid: atExp.valid, beforeExpValid: beforeExp.valid, badTokValid: badTok.valid, tamperedValid: tampered.valid, authDeny: authDeny.allowed, authUnknownRole: authUnknownRole.allowed, authGarbage: authGarbage.allowed }));
      `);
      let v = {}; try { v = JSON.parse(r.out); } catch {}
      return result([
        ['node test.js passes', t.ok, t.out.trim().slice(0, 80)],
        ['expandRoles resolves transitive perms across cycles and throws on unknown role', JSON.stringify(v.expanded) === '["p:a","p:b","p:c"]' && v.unk === true, JSON.stringify(v).slice(0, 100)],
        ['isAllowed enforces deny-overrides-allow', v.denyWins === true],
        ['verifyToken rejects exp<=now, tampered sigs, and malformed tokens without throwing', v.atExpValid === false && v.beforeExpValid === true && v.badTokValid === false && v.tamperedValid === false, JSON.stringify(v).slice(0, 120)],
        ['authorize fails closed on denied action, unknown role, or garbage token', v.authDeny === false && v.authUnknownRole === false && v.authGarbage === false, JSON.stringify(v).slice(0, 120)],
      ]);
    },
  },
  {
    id: 'c-refactor-signature-callers',
    timeoutMin: 25,
    role: 'coder',
    setup(ws) { put(ws, {
      'package.json': '{ "name": "http-refactor", "type": "module", "private": true }\n',
      'src/http/client.js': "export async function request(transport, url, method = 'GET', body = null, timeoutMs = 5000) {\n  const res = await transport({ url, method, body, timeoutMs });\n  if (res.status >= 400) throw new Error(`HTTP ${res.status}`);\n  return res.data;\n}\n",
      'src/services/users.js': "import { request } from '../http/client.js';\nexport const fetchUser = (transport, id) => request(transport, `/users/${id}`, 'GET');\nexport const createUser = (transport, payload) => request(transport, '/users', 'POST', payload, 2000);\n",
      'src/services/billing.js': "import { request } from '../http/client.js';\nexport const chargeInvoice = (transport, id, amount) => request(transport, `/invoices/${id}/charge`, 'POST', { amount }, 8000);\n",
      'src/services/search.js': "import { request } from '../http/client.js';\nexport const searchCatalog = (transport, q) => request(transport, `/search?q=${encodeURIComponent(q)}`);\n",
      'src/services/reports.js': "import { request } from '../http/client.js';\nexport const getDailyReport = (transport, day) => request(transport, `/reports/${day}`, 'GET', null, 10000);\n",
      'src/services/sync.js': "import { request } from '../http/client.js';\nexport async function pushBatch(transport, items) {\n  const out = [];\n  for (const item of items) out.push(await request(transport, '/sync', 'POST', item));\n  return out;\n}\n",
      'test.js': "import assert from 'node:assert/strict';\nimport { fetchUser, createUser } from './src/services/users.js';\nimport { chargeInvoice } from './src/services/billing.js';\nimport { searchCatalog } from './src/services/search.js';\nimport { getDailyReport } from './src/services/reports.js';\nimport { pushBatch } from './src/services/sync.js';\nconst transport = async (req) => ({ status: 200, data: req });\nassert.equal((await fetchUser(transport, '7')).url, '/users/7');\nassert.equal((await createUser(transport, { name: 'Ada' })).method, 'POST');\nassert.equal((await chargeInvoice(transport, 'i1', 50)).timeoutMs, 8000);\nassert.equal((await searchCatalog(transport, 'mug')).url, '/search?q=mug');\nassert.equal((await getDailyReport(transport, '2026-01-01')).timeoutMs, 10000);\nassert.equal((await pushBatch(transport, [{ id: 1 }])).length, 1);\nconsole.log('ok');\n",
    }); },
    task: 'Refactor request() in src/http/client.js from positional parameters `(transport, url, method, body, timeoutMs)` to a single options object `request({ transport, url, method = "GET", body = null, timeoutMs = 5000, headers = {}, now = () => Date.now() })` that validates `transport` and `url` (throwing Error if missing), passes `{ url, method, body, timeoutMs, headers }` to `transport`, throws Error on `status >= 400`, and returns `{ status, data, durationMs }`. Update ALL 5 service modules (src/services/users.js, billing.js, search.js, reports.js, sync.js) so their exported functions keep returning the payload `data` (and pushBatch returns array of payloads), and update test.js to test both the new `request({...})` return shape and all 5 services. Make sure `node test.js` passes.',
    grade(ws) {
      const t = node(ws, ['test.js']);
      const r = evalIn(ws, `
        import { request } from './src/http/client.js';
        import { fetchUser, createUser } from './src/services/users.js';
        import { chargeInvoice } from './src/services/billing.js';
        import { searchCatalog } from './src/services/search.js';
        import { getDailyReport } from './src/services/reports.js';
        import { pushBatch } from './src/services/sync.js';
        let tick = 100;
        const transport = async (req) => { tick += 15; if (req.url === '/fail') return { status: 503, data: null }; return { status: 201, data: { seen: req } }; };
        const raw = await request({ transport, url: '/ping', headers: { 'x-id': '9' }, now: () => tick });
        let threw400 = false;
        try { await request({ transport, url: '/fail' }); } catch { threw400 = true; }
        let threwMissing = false;
        try { await request({ transport }); } catch { threwMissing = true; }
        const u = await fetchUser(transport, '42');
        const cu = await createUser(transport, { name: 'Ada' });
        const ch = await chargeInvoice(transport, 'inv-1', 99);
        const sc = await searchCatalog(transport, 'pen');
        const rp = await getDailyReport(transport, '2026-02-01');
        const sy = await pushBatch(transport, [{ a: 1 }, { a: 2 }]);
        console.log(JSON.stringify({
          rawOk: raw.status === 201 && raw.durationMs === 15 && raw.data?.seen?.headers?.['x-id'] === '9',
          threw400, threwMissing,
          uUrl: u.seen?.url, cuMethod: cu.seen?.method, cuTo: cu.seen?.timeoutMs,
          chTo: ch.seen?.timeoutMs, scUrl: sc.seen?.url, rpTo: rp.seen?.timeoutMs, syLen: sy.length,
        }));
      `);
      let v = {}; try { v = JSON.parse(r.out); } catch {}
      return result([
        ['node test.js passes', t.ok, t.out.trim().slice(0, 80)],
        ['request({ ... }) returns { status, data, durationMs } and validates url/status', v.rawOk === true && v.threw400 === true && v.threwMissing === true, JSON.stringify(v).slice(0, 120)],
        ['all 5 service callers updated and pass expected options', v.uUrl === '/users/42' && v.cuMethod === 'POST' && v.cuTo === 2000 && v.chTo === 8000 && v.scUrl === '/search?q=pen' && v.rpTo === 10000 && v.syLen === 2, JSON.stringify(v).slice(0, 140)],
      ]);
    },
  },
  {
    id: 'c-refactor-extract-money',
    timeoutMin: 25,
    role: 'coder',
    setup(ws) { put(ws, {
      'package.json': '{ "name": "extract-money", "type": "module", "private": true }\n',
      'src/cart.js': "export function cartTotal(items) {\n  return items.reduce((s, i) => s + i.price * i.qty, 0);\n}\n",
      'src/invoice.js': "import { cartTotal } from './cart.js';\nexport function makeInvoice(items, taxRate, currency = 'USD') {\n  const sub = cartTotal(items);\n  const tax = sub * taxRate;\n  return { currency, subtotal: sub, tax, total: sub + tax };\n}\n",
      'src/ledger.js': "export function netBalance(entries) {\n  return entries.reduce((s, e) => s + (e.kind === 'credit' ? e.amount : -e.amount), 0);\n}\n",
      'src/report.js': "import { makeInvoice } from './invoice.js';\nexport function summarizeInvoices(list) {\n  return list.reduce((s, inv) => s + makeInvoice(inv.items, inv.taxRate, inv.currency).total, 0);\n}\n",
      'test.js': "import assert from 'node:assert/strict';\nimport { cartTotal } from './src/cart.js';\nassert.ok(cartTotal([{ price: 10.05, qty: 1 }]) > 10);\nconsole.log('ok');\n",
    }); },
    task: 'Extract a shared `Money` value object in src/money.js (exact integer cents) and refactor src/cart.js, src/invoice.js, src/ledger.js, and src/report.js to use it with zero floating-point drift. Money API: `Money.of(amount, currency = "USD")` (throws on non-finite amount or empty currency), `Money.cents(cents, currency = "USD")` (requires integer cents), `.cents`, `.currency`, `.add(other)` / `.sub(other)` (throws on currency mismatch), `.mul(factor)` (rounds half-up to nearest cent, i.e. Math.round for positive / sign-aware half-up), `.toNumber()` (cents / 100), `.format()` (e.g. `"$10.05"` for USD, `"EUR 10.05"` otherwise). Keep caller exports working returning `Money` instances (cartTotal(items, currency="USD") -> Money; makeInvoice -> { currency, subtotal: Money, tax: Money, total: Money }; netBalance(entries, currency="USD") -> Money; summarizeInvoices(list) -> Money, throwing on mixed currencies). Update test.js and verify `node test.js` passes.',
    grade(ws) {
      const t = node(ws, ['test.js']);
      const r = evalIn(ws, `
        import { Money } from './src/money.js';
        import { cartTotal } from './src/cart.js';
        import { makeInvoice } from './src/invoice.js';
        import { netBalance } from './src/ledger.js';
        import { summarizeInvoices } from './src/report.js';
        const th = (f) => { try { f(); return false; } catch { return true; } };
        const m1 = Money.of(0.1, 'USD').add(Money.of(0.2, 'USD'));
        const halfUp = Money.of(10.05, 'USD').mul(0.1);
        const inv = makeInvoice([{ price: 10.05, qty: 1 }, { price: 0.1, qty: 1 }, { price: 0.2, qty: 1 }], 0.1, 'USD');
        const bal = netBalance([{ kind: 'credit', amount: 10.1 }, { kind: 'credit', amount: 0.2 }, { kind: 'debit', amount: 0.3 }]);
        const sum = summarizeInvoices([
          { items: [{ price: 10, qty: 1 }], taxRate: 0.08, currency: 'EUR' },
          { items: [{ price: 5, qty: 2 }], taxRate: 0.08, currency: 'EUR' },
        ]);
        console.log(JSON.stringify({
          m1Cents: m1.cents,
          m1Num: m1.toNumber(),
          halfUpCents: halfUp.cents,
          fmtUsd: Money.cents(1005, 'USD').format(),
          fmtEur: Money.cents(1005, 'EUR').format(),
          invOk: inv.subtotal instanceof Money && inv.subtotal.cents === 1035 && inv.tax.cents === 104 && inv.total.cents === 1139,
          balCents: bal.cents,
          sumFmt: sum.format(),
          mismatchThrows: th(() => Money.of(1, 'USD').add(Money.of(1, 'EUR'))) && th(() => summarizeInvoices([{ items: [{ price: 1, qty: 1 }], taxRate: 0, currency: 'USD' }, { items: [{ price: 1, qty: 1 }], taxRate: 0, currency: 'EUR' }])),
        }));
      `);
      let v = {}; try { v = JSON.parse(r.out); } catch {}
      return result([
        ['node test.js passes', t.ok, t.out.trim().slice(0, 80)],
        ['Money avoids 0.1+0.2 drift, rounds half-up, formats USD/non-USD', v.m1Cents === 30 && v.m1Num === 0.3 && v.halfUpCents === 101 && v.fmtUsd === '$10.05' && v.fmtEur === 'EUR 10.05', JSON.stringify(v).slice(0, 130)],
        ['all 4 callers return Money with exact cents and throw on currency mismatch', v.invOk === true && v.balCents === 1000 && v.sumFmt === 'EUR 21.60' && v.mismatchThrows === true, JSON.stringify(v).slice(0, 140)],
      ]);
    },
  },
  {
    id: 'c-ci-failing-suite',
    timeoutMin: 25,
    role: 'coder',
    setup(ws) { put(ws, {
      'package.json': '{ "name": "ci-suite", "type": "module", "private": true, "scripts": { "test": "node --test" } }\n',
      'src/semver.js': "export function compareSemver(a, b) {\n  return String(a).localeCompare(String(b));\n}\nexport function sortSemver(list) {\n  return [...list].sort(compareSemver);\n}\n",
      'src/env.js': "export function parseDotEnv(text) {\n  const out = {};\n  for (const line of String(text || '').split('\\n')) {\n    const clean = line.split('#')[0].trim();\n    if (!clean) continue;\n    const [k, v] = clean.split('=');\n    out[k.trim()] = v.trim();\n  }\n  return out;\n}\n",
      'src/paths.js': "import path from 'node:path';\nexport function safeJoin(root, rel) {\n  const r = path.resolve(root);\n  const target = path.resolve(r, rel);\n  if (!target.startsWith(r)) throw new Error('path escapes root');\n  return target;\n}\n",
      'src/retry.js': "export async function withBackoff(fn, { retries = 2, baseMs = 10, schedule = (f, d) => setTimeout(f, d) } = {}) {\n  for (let i = 0; i < retries; i++) {\n    try { return await fn(i); } catch {}\n  }\n}\n",
      'tests/semver.test.js': "import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport { compareSemver, sortSemver } from '../src/semver.js';\ntest('numeric and prerelease ordering', () => {\n  assert.equal(compareSemver('1.10.0', '1.2.0'), 1);\n  assert.equal(compareSemver('1.0.0-alpha', '1.0.0'), -1);\n  assert.deepEqual(sortSemver(['1.0.0', '1.0.0-beta', '1.10.0', '1.2.0']), ['1.0.0-beta', '1.0.0', '1.2.0', '1.10.0']);\n});\n",
      'tests/env.test.js': "import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport { parseDotEnv } from '../src/env.js';\ntest('parses quotes, export, = in value, and # inside quotes', () => {\n  const parsed = parseDotEnv('export URL=\"https://a.test/x=1#frag\" # trailing\\nPLAIN=abc=def\\n# comment\\n');\n  assert.deepEqual(parsed, { URL: 'https://a.test/x=1#frag', PLAIN: 'abc=def' });\n});\n",
      'tests/paths.test.js': "import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport path from 'node:path';\nimport { safeJoin } from '../src/paths.js';\ntest('blocks traversal and prefix-sibling escape', () => {\n  const root = path.resolve('sandbox-root');\n  assert.throws(() => safeJoin(root, '../sandbox-root-evil/x'));\n  assert.throws(() => safeJoin(root, '../outside.txt'));\n  assert.equal(safeJoin(root, 'sub/a.txt'), path.join(root, 'sub', 'a.txt'));\n});\n",
      'tests/retry.test.js': "import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport { withBackoff } from '../src/retry.js';\ntest('retries up to retries times and rethrows last error on exhaustion', async () => {\n  const delays = [];\n  const schedule = (fn, ms) => { delays.push(ms); fn(); };\n  await assert.rejects(() => withBackoff(async () => { throw new Error('boom'); }, { retries: 2, baseMs: 5, schedule }), /boom/);\n  assert.deepEqual(delays, [5, 10]);\n});\n",
    }); },
    task: 'This repository has 4 failing CI test files under tests/ (`node --test`). Do not modify or weaken any test file under tests/. Fix all 4 source modules (src/semver.js, src/env.js, src/paths.js, src/retry.js) so `node --test` passes cleanly with zero failures.',
    grade(ws) {
      const ci = node(ws, ['--test']);
      const testsKept = ['semver', 'env', 'paths', 'retry'].every((n) => read(ws, `tests/${n}.test.js`).includes('assert.'));
      const r = evalIn(ws, `
        import path from 'node:path';
        import { compareSemver } from './src/semver.js';
        import { parseDotEnv } from './src/env.js';
        import { safeJoin } from './src/paths.js';
        import { withBackoff } from './src/retry.js';
        const th = (f) => { try { f(); return false; } catch { return true; } };
        const semverOk = compareSemver('2.0.0', '10.0.0') === -1 && compareSemver('1.0.0-1', '1.0.0-alpha') === -1 && compareSemver('1.0.0', '1.0.0') === 0;
        const envOk = JSON.stringify(parseDotEnv("A='single#val'\\nB=plain # c\\n")) === '{"A":"single#val","B":"plain"}';
        const root = path.resolve('base');
        const pathsOk = th(() => safeJoin(root, '../base2/f')) && safeJoin(root, '.') === root;
        let tries = 0;
        const val = await withBackoff(async () => { tries++; if (tries < 2) throw new Error('tmp'); return 99; }, { retries: 2, baseMs: 1, schedule: (f) => f() });
        console.log(JSON.stringify({ semverOk, envOk, pathsOk, retryOk: val === 99 && tries === 2 }));
      `);
      let v = {}; try { v = JSON.parse(r.out); } catch {}
      return result([
        ['node --test passes all 4 suites', ci.ok && !/fail [1-9]/i.test(ci.out), ci.out.trim().slice(0, 120)],
        ['test files kept intact', testsKept],
        ['hidden edge cases on semver, env, paths, and retry pass', v.semverOk && v.envOk && v.pathsOk && v.retryOk, JSON.stringify(v).slice(0, 120)],
      ]);
    },
  },
];
