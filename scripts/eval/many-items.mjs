// Many-items benchmark: three jobs too long for a small model to hold in its head, asked in plain words through the running
// Ruvo (scripts/ask.mjs) and graded against answers known from how the files are made, never from Ruvo's own code.
//   node scripts/eval/many-items.mjs            all three (start Ruvo first; about 6 minutes on an 8 GB card)
//   node scripts/eval/many-items.mjs receipts   one of them: receipts, reviews or contract
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..'), RUNS = path.join(ROOT, 'data', 'ask-runs');
const only = process.argv.slice(2).filter((a) => !a.startsWith('-')), MINUTES = Number(process.argv.find((a) => a.startsWith('--minutes='))?.split('=')[1]) || 12;
const D = path.join(ROOT, 'workspaces', 'many-items', String(Date.now()));
let s = 20261224;
const R = () => ((s = (s * 1103515245 + 12345) % 2147483648) / 2147483648);
const pick = (l) => l[Math.floor(R() * l.length)];
const cents = (c) => (c / 100).toFixed(2);
const truth = {};

// 1. 40 receipts in four layouts: a subtotal, tax, card number and change stand beside the total.
const shops = {
  groceries: ['Publix', 'Aldi', 'Kroger', 'Fresh Market'], dining: ['Oak Street Diner', 'Taco Haven', 'Blue Heron Cafe', 'Noodle Bar'],
  gas: ['Shell', 'Marathon', 'Circle K Fuel'], other: ['Ace Hardware', 'City Pharmacy', 'Paws Pet Supply'],
};
const goods = {
  groceries: ['milk', 'bananas', 'chicken thighs', 'rice'], dining: ['lunch special', 'iced tea', 'tacos', 'noodle soup'],
  gas: ['regular unleaded', 'premium unleaded'], other: ['wood screws', 'cough syrup', 'dog food', 'light bulbs'],
};
const M = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November'];
const dir = path.join(D, 'receipts', 'receipts');
fs.mkdirSync(dir, { recursive: true });
const sum = {}, all = [];
for (let i = 1; i <= 40; i++) {
  const cat = pick(Object.keys(shops)), shop = pick(shops[cat]);
  const lines = Array.from({ length: 2 + Math.floor(R() * 3) }, () => [pick(goods[cat]), 199 + Math.floor(R() * 2800)]);
  const sub = lines.reduce((a, l) => a + l[1], 0), tax = Math.round(sub * 0.07), tip = cat === 'dining' ? Math.round(sub * 0.18) : 0, total = sub + tax + tip;
  const m = Math.floor(R() * 11), d = 1 + Math.floor(R() * 28), y = 2026, two = (n) => String(n).padStart(2, '0');
  const when = [`${M[m]} ${d}, ${y}`, `${two(m + 1)}/${two(d)}/${y}`, `${y}-${two(m + 1)}-${two(d)}`, `${d} ${M[m].slice(0, 3)} ${y}`][i % 4];
  const list = lines.map((l) => `${l[0].padEnd(20)} ${cents(l[1])}`).join('\n'), cash = Math.ceil(total / 2000) * 2000;
  const text = [
    `${shop.toUpperCase()}\n${when}  Reg 0${i % 7}\n${list}\nSUBTOTAL ${cents(sub)}\nTAX ${cents(tax)}\n${tip ? `TIP ${cents(tip)}\n` : ''}TOTAL $${cents(total)}\nCASH ${cents(cash)}\nCHANGE ${cents(cash - total)}`,
    `Thank you for visiting ${shop}!\nDate: ${when}\n\n${list}\n\nTax ${cents(tax)}${tip ? `, gratuity ${cents(tip)}` : ''}\nAmount charged to card ending 4${100 + i}: $${cents(total)}\nBefore tax: $${cents(sub)}`,
    `Receipt no. ${7000 + i}\n${shop}\n${when}\n${list}\nSum of items ${cents(sub)} | Tax 7% ${cents(tax)}${tip ? ` | Tip ${cents(tip)}` : ''}\nPAID ${cents(total)} USD\nYou saved 3.${10 + i} today`,
    `${shop} - order ${300 + i}\nOrdered ${when}\n${list}\nTo pay: $${cents(total)} (includes $${cents(tax)} tax${tip ? ` and $${cents(tip)} tip` : ''})\nNext visit: $5.00 off orders over $50.00`,
  ][i % 4];
  fs.writeFileSync(path.join(dir, `receipt-${two(i)}.txt`), text);
  sum[cat] = (sum[cat] || 0) + total;
  all.push({ total, name: `receipt-${two(i)}`, shop, cat });
}
const big = [...all].sort((a, b) => b.total - a.total)[0];
truth.receipts = {
  total: cents(all.reduce((a, x) => a + x.total, 0)), by: Object.fromEntries(Object.entries(sum).map(([k, v]) => [k, cents(v)])),
  biggest: cents(big.total), file: big.name, each: Object.fromEntries(all.map((x) => [`${x.name}.txt`, [cents(x.total), x.cat]])),
};

// 2. 60 reviews, each with one plain complaint or none.
const says = {
  delivery: ['It arrived nine days late and the box was left in the rain.', 'Tracking said delivered but the parcel turned up a week later at my neighbor.', 'Shipping took three weeks. The kettle itself is fine.', 'The courier never rang and took it back to the depot twice.', 'Ordered for a birthday, came four days after it.'],
  quality: ['The handle snapped off on the second day.', 'Stopped heating after a month.', 'Paint peels off the lid and gets in the water.', 'It leaks from the bottom every time I fill it.', 'The switch broke within a week.'],
  price: ['Way too expensive for what it is, the same thing costs half elsewhere.', 'Nice kettle, but seventy dollars is far too much.', 'Not worth the money, I saw it for $30 less the next day.', 'Overpriced. You pay for the brand name.'],
  service: ['Support never answered my three emails.', 'The person on the phone was rude and hung up on me.', 'I asked the shop for help and was told to read the manual.', 'Waited an hour in the chat and nobody replied.'],
  none: ['Boils fast and looks great, very happy.', 'Exactly as described, would buy again.', 'My second one, both work perfectly.', 'Love the color, my whole family uses it.'],
};
const people = ['Ana', 'Ben', 'Cora', 'Dev', 'Ella', 'Finn', 'Gia', 'Hugo'], rows = [], counts = {}, label = [];
for (let i = 0; i < 60; i++) {
  const k = pick(Object.keys(says));
  counts[k] = (counts[k] || 0) + 1;
  label.push(k);
  rows.push(`${i + 1},${pick(people)},${1 + Math.floor(R() * 5)},"${pick(says[k])}"`);
}
fs.mkdirSync(path.join(D, 'reviews'), { recursive: true });
fs.writeFileSync(path.join(D, 'reviews', 'reviews.csv'), `id,customer,stars,review\n${rows.join('\n')}\n`);
truth.reviews = { by: counts, label };

// 3. A long agreement with 14 fees spread over it, and three amounts that are no fees.
const fees = [['late payment', 45], ['returned payment', 35], ['lost key', 85], ['pet', 300], ['early termination', 1250], ['parking permit replacement', 25], ['after-hours lockout', 95], ['cleaning', 180], ['trash violation', 50], ['smoking violation', 400], ['application', 60], ['month-to-month', 150], ['storage unit', 40], ['reletting', 675]];
const talk = ['The parties shall act in good faith and keep written records of every notice for the length of this agreement.', 'Nothing in this section limits any right that the law of the state gives to either party.', 'Notices are sent by mail or email and count as received on the second business day.', 'The resident keeps the unit in good order and reports damage without delay.', 'The owner may enter with reasonable notice for repairs, inspections and showings.', 'Common areas are used with care, and quiet hours run from ten at night until seven in the morning.', 'If a part of this agreement is found invalid, the rest stays in force.'];
const P = Array.from({ length: 125 }, (_, i) => `${i + 1}. ${Array.from({ length: 5 + Math.floor(R() * 4) }, () => pick(talk)).join(' ')}`);
const shapes = [(n, a) => `A ${n} fee of $${a} applies in that case.`, (n, a) => `In that event the resident owes $${a.toLocaleString('en-US')} as a ${n} fee.`, (n, a) => `The ${n} fee is $${a}.`];
fees.forEach(([n, a], i) => { P[4 + Math.floor(i * 8.6)] += ` ${shapes[i % 3](n, a)}`; });
P[20] += ' The monthly rent is $1,840.';
P[60] += ' The security deposit is $1,840 and is returned within thirty days.';
P[101] += ' Renters insurance must cover at least $100,000.';
fs.mkdirSync(path.join(D, 'contract'), { recursive: true });
fs.writeFileSync(path.join(D, 'contract', 'agreement.txt'), P.join('\n\n'));
truth.contract = { fees };

// ---- ask and grade
const jobs = [
  { id: 'receipts', ask: 'The folder receipts in your workspace has my 40 receipts. How much did I spend in total, how much on groceries, dining, gas and other, and which receipt was the largest?' },
  { id: 'reviews', ask: 'reviews.csv in your workspace has 60 customer reviews of a kettle. Sort each review by its main complaint: delivery, quality, price, service, or none if there is no complaint. How many are there of each?' },
  { id: 'contract', ask: 'Read agreement.txt in your workspace. List every fee the resident may have to pay, with its amount.' },
].filter((j) => !only.length || only.includes(j.id));
const plain = (s) => String(s).replace(/(\d),(?=\d{3})/g, '$1').replace(/[*_`]/g, '');
const amount = (n) => `(?<![\\d.])${String(n).replace(/\.00$/, '').replace('.', '\\.')}${/\.(?!00$)/.test(String(n)) ? '' : '(?:\\.00)?'}(?!\\d|\\.\\d)`;
const said = (text, n) => new RegExp(amount(n)).test(plain(text));
/** A count only scores next to its own word: "delivery: 10" or "10 delivery", not a 10 that belongs to another kind. */
const counted = (text, word, n) => new RegExp(`\\b${word}\\b[^\\d\\n]{0,40}${amount(n)}|${amount(n)}[^\\d\\n]{0,12}\\b${word}\\b`, 'i').test(plain(text));
const grade = {
  receipts: (a) => ({ total: said(a, truth.receipts.total), ...Object.fromEntries(Object.entries(truth.receipts.by).map(([k, v]) => [k, said(a, v)])), largest: said(a, truth.receipts.biggest) }),
  reviews: (a) => Object.fromEntries(Object.entries(truth.reviews.by).map(([k, n]) => [k, counted(a, k === 'none' ? '(?:none|no (?:\\w+ )?complaints?)' : k, n)])),
  // The rent, the deposit and the insurance sum are no fees: a line that lists one as a fee is a mistake too.
  contract: (a) => ({ ...Object.fromEntries(truth.contract.fees.map(([n, x]) => [n, said(a, x)])), 'nothing else listed': !plain(a).split('\n').some((l) => /^\s*(?:\||[-•]|\d+[.)])/.test(l) && /\b(?:1840|100000)\b/.test(l) && !/\bnot?\b|n't|exclud|separate|rather than/i.test(l)) }),
};
const out = [];
for (const j of jobs) {
  const t0 = Date.now();
  spawnSync(process.execPath, ['scripts/ask.mjs', j.ask, '--workspace', path.join(D, j.id), '--timeout', String(MINUTES)], { cwd: ROOT, stdio: 'ignore', timeout: (MINUTES + 2) * 60000 });
  const f = (fs.existsSync(RUNS) ? fs.readdirSync(RUNS) : []).filter((x) => x.endsWith('.json')).map((x) => [x, fs.statSync(path.join(RUNS, x)).mtimeMs]).filter((x) => x[1] >= t0).sort((a, b) => b[1] - a[1])[0]?.[0];
  if (!f) { console.error('No answer was saved. Is Ruvo running?'); process.exit(2); }
  const r = JSON.parse(fs.readFileSync(path.join(RUNS, f), 'utf8')), parts = grade[j.id](String(r.answer || '').split('**Not confirmed')[0]), right = Object.values(parts).filter(Boolean).length;
  const row = { job: j.id, right, of: Object.keys(parts).length, missed: Object.keys(parts).filter((k) => !parts[k]), seconds: Math.round((Date.now() - t0) / 1000), steps: (r.tools || []).map((x) => x.name), doubted: /Not confirmed by a source/i.test(r.answer || ''), model: r.model || '', answer: f };
  out.push(row);
  console.log(`${row.job}: ${row.right} of ${row.of} right in ${row.seconds} s, ${row.steps.length} tool calls${row.missed.length ? `; wrong or missing: ${row.missed.join(', ')}` : ''}${row.doubted ? '; marked "not confirmed" in part' : ''}`);
}
fs.writeFileSync(path.join(D, 'result.json'), JSON.stringify(out, null, 1));
console.log(`\nTotal: ${out.reduce((a, x) => a + x.right, 0)} of ${out.reduce((a, x) => a + x.of, 0)} right in ${out.reduce((a, x) => a + x.seconds, 0)} s (${out[0]?.model || 'model unknown'}). Details: ${path.relative(ROOT, D)}`);
