// Bank and card transactions imported from statement files (CSV, OFX, QFX) the user downloads, or an
// agent downloads while the user is signed in. Banks end sessions within minutes, so spending,
// subscription and budget questions are answered from this local history instead of a new sign-in
// each time. Stored in data/transactions.json on this PC; balances are not imported.
import fs from 'node:fs';
import { writeFileAtomic } from './savefile.js';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

// Tests point it at a scratch file (AGENT_STUDIO_TRANSACTIONS_FILE), never the owner's history.
const FILE = process.env.AGENT_STUDIO_TRANSACTIONS_FILE || path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'data', 'transactions.json');

export function loadTransactions() {
  try { return JSON.parse(fs.readFileSync(FILE, 'utf8')); } catch { return []; }
}
function saveTransactions(list) {
  fs.mkdirSync(path.dirname(FILE), { recursive: true });
  writeFileAtomic(FILE, JSON.stringify(list));
}

// ---- parsing -----------------------------------------------------------------------------

export function parseCsv(text, delimiter = ',') {
  const rows = [];
  let row = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') { cell += '"'; i++; } else if (ch === '"') quoted = false; else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === delimiter) { row.push(cell); cell = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(cell); cell = '';
      if (row.some((c) => c.trim())) rows.push(row);
      row = [];
    } else cell += ch;
  }
  row.push(cell);
  if (row.some((c) => c.trim())) rows.push(row);
  return rows;
}

const toNumber = (s) => {
  let t = String(s ?? '').trim();
  if (!t) return null;
  const neg = /^\(.*\)$/.test(t) || /^-/.test(t.replace(/^[$£€]/, ''));
  t = t.replace(/[()$£€,\s]/g, '').replace(/^-/, '');
  const n = Number(t);
  return Number.isFinite(n) ? (neg ? -n : n) : null;
};

// dayFirst: the file writes dates day/month (UK, Europe, most of the world). Read as month/day, a UK
// statement's 03/04/2026 (3 April) became March 4 and April's spending came out wrong.
function toDate(s, dayFirst = false) {
  const t = String(s || '').trim();
  let m = t.match(/^(\d{4})-?(\d{2})-?(\d{2})/); // 2026-10-09, 20261009 (OFX)
  if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  m = t.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2,4})/);
  if (m) {
    const [month, day] = dayFirst ? [m[2], m[1]] : [m[1], m[2]];
    return `${m[3].length === 2 ? `20${m[3]}` : m[3]}-${month.padStart(2, '0')}-${day.padStart(2, '0')}`;
  }
  // Bank websites write "Oct 21, 2026" or just "Oct 21" (this year, or last year for a later month).
  m = t.match(/^(?:(?:mon|tue|wed|thu|fri|sat|sun)[a-z]*,?\s+)?(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+(\d{1,2})(?:st|nd|rd|th)?(?:,?\s+(\d{4}))?/i);
  if (m) {
    const month = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'].indexOf(m[1].toLowerCase()) + 1;
    const now = new Date();
    const year = m[3] ? Number(m[3]) : month > now.getMonth() + 1 ? now.getFullYear() - 1 : now.getFullYear();
    return `${year}-${String(month).padStart(2, '0')}-${m[2].padStart(2, '0')}`;
  }
  return null;
}

// The transaction tables on a bank's web page (cell texts per row, from the agent's browser) as CSV
// text this importer reads, or '' when no table has a date and an amount column. For a signed-in
// account page that offers no download: "go into my account and look at my transactions" on Navy
// Federal had no statement file to import (2026-10-12). Read-only: nothing is clicked or changed.
export function tablesToCsv(tables) {
  const quote = (c) => `"${String(c ?? '').replace(/\s+/g, ' ').trim().replace(/"/g, '""')}"`;
  const out = [];
  for (const rows of tables || []) {
    const at = rows.findIndex((r) => r.some((c) => /date/i.test(c)) && r.some((c) => /amount|debit|credit|withdrawal|deposit/i.test(c)));
    if (at < 0) continue;
    const body = rows.slice(at + 1).filter((r) => r.some((c) => toDate(c)) && r.some((c) => /\d\.\d\d/.test(c)));
    if (!body.length) continue;
    out.push({ n: body.length, csv: [rows[at], ...body].map((r) => r.map(quote).join(',')).join('\n') });
  }
  // The biggest one (a page may also show a small "pending" or "recent" box).
  return out.sort((a, b) => b.n - a.n)[0]?.csv || '';
}
// Decides a file's date order once: day-first when any date's first number is over 12, or when the
// statement is in pounds or euros (UK and European banks write day/month).
function dayFirstDates(dates, text) {
  const pairs = dates.map((d) => String(d || '').trim().match(/^(\d{1,2})[/.-](\d{1,2})[/.-]\d{2,4}/)).filter(Boolean);
  if (pairs.some((p) => Number(p[1]) > 12)) return true;
  if (pairs.some((p) => Number(p[2]) > 12)) return false;
  return /£|€|\bGBP\b|\bEUR\b/.test(text.slice(0, 3000));
}
function currencyOf(text) {
  const head = text.slice(0, 3000);
  return /£|\bGBP\b/.test(head) ? '£' : /€|\bEUR\b/.test(head) ? '€' : '$';
}

// Finds the date, description, amount (or debit/credit) and category columns by their headers.
function fromCsv(text) {
  const rows = parseCsv(text);
  const headerAt = rows.findIndex((r) => r.some((c) => /date/i.test(c)) && r.some((c) => /amount|debit|credit|withdrawal|deposit/i.test(c)));
  if (headerAt < 0) throw new Error('No header row with a date and an amount column was found.');
  const head = rows[headerAt].map((c) => c.trim().toLowerCase());
  const col = (...res) => { for (const re of res) { const i = head.findIndex((h) => re.test(h)); if (i >= 0) return i; } return -1; };
  const iDate = col(/^(transaction |trans\.? )?date$/, /posted|post date/, /date/);
  const iDesc = col(/^description$/, /payee|merchant|name/, /description|memo|details/);
  const iAmt = col(/^amount$/, /amount/);
  const iDebit = col(/debit|withdrawal/);
  const iCredit = col(/credit|deposit/);
  const iCat = col(/categor/);
  const iStatus = col(/^status$/);
  const out = [];
  const dayFirst = dayFirstDates(rows.slice(headerAt + 1).map((r) => r[iDate]), text);
  const currency = currencyOf(text);
  for (const r of rows.slice(headerAt + 1)) {
    const date = toDate(r[iDate], dayFirst);
    if (!date) continue;
    if (iStatus >= 0 && /pending/i.test(r[iStatus] || '')) continue; // pending charges change; take them when posted
    let amount = iAmt >= 0 ? toNumber(r[iAmt]) : null;
    if (amount === null && (iDebit >= 0 || iCredit >= 0)) {
      const debit = toNumber(r[iDebit]);
      const credit = toNumber(r[iCredit]);
      amount = credit ? Math.abs(credit) : debit ? -Math.abs(debit) : null;
    }
    if (amount === null) continue;
    out.push({ date, description: String(r[iDesc] ?? '').replace(/\s+/g, ' ').trim(), amount, category: iCat >= 0 ? String(r[iCat] || '').trim() : '', ...(currency !== '$' ? { currency } : {}) });
  }
  return out;
}

function fromOfx(text) {
  const tag = (block, name) => block.match(new RegExp(`<${name}>([^<\\r\\n]*)`, 'i'))?.[1]?.trim() || '';
  return [...text.matchAll(/<STMTTRN>([\s\S]*?)(?:<\/STMTTRN>|(?=<STMTTRN>)|<\/BANKTRANLIST>)/gi)].map((m) => {
    const b = m[1];
    const name = tag(b, 'NAME');
    const memo = tag(b, 'MEMO');
    return { date: toDate(tag(b, 'DTPOSTED')), description: [name, memo && !name.includes(memo) ? memo : ''].filter(Boolean).join(' '), amount: toNumber(tag(b, 'TRNAMT')), category: '', fitid: tag(b, 'FITID') };
  }).filter((t) => t.date && t.amount !== null);
}

// ---- categories --------------------------------------------------------------------------

// Paying a card's bill: the purchases on it are the spending, so counting the payment too counts them twice. Banks shorten
// it in many ways ("CHASE CREDIT CRD AUTOPAY", "CAPITAL ONE CRCARDPMT"), and the card's own statement thanks for it.
const CARD_PAYMENT = /credit ?(card|crd)\b.{0,20}\b(auto ?pay|pay|payments?|pymt|pmt)\b|cr ?card ?pmt|creditcard\b|\bcard (online )?(pmt|payment)|\bapplecard\b|\b(amex|american express|discover|barclaycard)\b.{0,20}(e-?payment|ach pmt|payment|pymt|pmt)|\b(visa|mastercard)\b.{0,12}\b(pmt|payment|pymt)\b|payment.{0,6}thank you|autopay payment/i;
const isCardPayment = (t) => CARD_PAYMENT.test(t.description) && !/\bfee\b|interest/i.test(t.description);
const CAR_RENTAL = /rent[- ]?a[- ]?car|car rental/i;

// (?<![a-z]) keeps a name from being found inside another word: "gas" in LAS VEGAS, "ross" in CROSSFIT, "rent" in CURRENT.
const CATEGORY_RULES = [
  ['Income', /payroll|direct dep|salary|paycheck|\bdfas\b|irs treas|tax refund/i],
  ['Transfers', /transfer|xfer|zelle|venmo|cash app|paypal transfer|to savings|from savings|credit card payment|card pmt|autopay payment/i],
  ['Groceries', /(?<![a-z])(?:grocery|wal-?mart|wm supercenter|kroger|publix|aldi\b|whole foods|trader joe|safeway|albertsons|winn.?dixie|commissary|h-?e-?b\b|food lion|sam'?s club|costco)/i],
  ['Dining', /restaurant|mcdonald|chick.?fil|starbucks|dunkin|taco|pizza|burger|wendy|subway|chipotle|doordash|uber ?eats|grubhub|cafe|coffee|grill|sonic|whataburger|panera|kitchen|bbq|olive garden|applebee|chili'?s|outback|red lobster|longhorn|texas roadhouse|cracker barrel|ihop|denny|waffle house|popeyes|\bkfc\b|arby|domino|papa john|little caesar|five guys|buffalo wild|wingstop|zaxby|raising cane|culver|jersey mike|jimmy john|firehouse sub|dairy queen|krispy kreme|steak|diner|sushi|bistro|tavern|\bpub\b|brewery|cantina|wings|dunkin|tropical smoothie|smoothie king|jack in the box|carl'?s jr|hardee|bojangles|cook ?out|panda express|qdoba|moe'?s|el chico|chuy|olive ?tree|pollo/i],
  ['Gas and auto', /(?<![a-z])(?:shell|exxon|chevron|\bbp\b|marathon|speedway|wawa|circle k|racetrac|murphy|valero|sunoco|gas\b|fuel|autozone|o'?reilly|jiffy|car wash|tires?\b)/i],
  ['Subscriptions', /netflix|spotify|hulu|disney|youtube|apple\.com\/bill|itunes|amazon prime|prime video|hbo|max\.com|paramount|peacock|audible|patreon|chatgpt|openai|anthropic|claude|microsoft|xbox|playstation|nintendo|adobe|dropbox|google (one|storage)|icloud|onlyfans|siriusxm|planet fitness|la fitness|anytime fitness|crunch fitness|gold'?s gym|\bymca\b|peloton|\bgym\b/i],
  ['Utilities and phone', /(?<![a-z])(?:electric|power|energy|water|sewer|utility|gulf power|fpl\b|verizon|at&t|t-?mobile|sprint|cox\b|comcast|xfinity|spectrum|internet|mint mobile|visible|frontier comm)/i],
  ['Insurance', /(?<![a-z])(?:insurance|state farm|geico|progressive|allstate|usaa (p&c|ins)|life ins)/i],
  ['Housing', /(?<![a-z])(?:rent\b|mortgage|apartment|property mgmt|hoa\b|leasing)/i],
  ['Shopping', /(?<![a-z])(?:amazon|amzn|target|best buy|ebay|etsy|home depot|lowe'?s|ikea|temu|shein|walgreens|cvs|dollar (general|tree)|tj ?maxx|ross\b)/i],
  ['Travel', /(?<![a-z])(?:airline|southwes|(?:delta|united) (?:air|\d)|american air|(?:spirit|frontier) (?:air|\d)|hotel|marriott|hilton|airbnb|expedia|booking\.com|hertz|avis\b|enterprise|alamo|budget rent|turo|uber|lyft)/i],
  ['Health', /pharmacy|doctor|dental|clinic|hospital|medical|optometr|urgent care|labcorp|quest diag/i],
  ['Fees and interest', /(?<![a-z])(?:\bfee\b|interest charge|overdraft|late charge)/i],
];

// Bank category names ("Transfer", "Restaurants", "Paycheck") -> the categories above.
const BANK_CATEGORIES = [
  ['Transfers', /transfer|credit card payment/i],
  ['Income', /paycheck|payroll|income|salary|deposit|interest (earned|paid)|refund/i],
  ['Dining', /restaurant|dining|fast food|coffee|food (and|&) drink/i],
  ['Groceries', /grocer|supermarket/i],
  ['Gas and auto', /\bgas\b|fuel|\bauto\b|automotive|\bcars?\b|vehicle/i],
  ['Utilities and phone', /utilit|phone|internet|cable|mobile/i],
  ['Insurance', /insurance/i],
  ['Housing', /\brent\b|mortgage|housing/i],
  ['Travel', /travel|airline|hotel|lodging/i],
  ['Health', /health|medical|pharmac|doctor/i],
  ['Fees and interest', /\bfees?\b|interest charge/i],
  ['Shopping', /shopping|merchandise|retail/i],
];

export function categorize(t) {
  // Known subscriptions win over the bank's label (Netflix is "Entertainment" at USAA).
  const sub = CATEGORY_RULES.find(([name]) => name === 'Subscriptions')[1];
  if (t.amount < 0 && sub.test(t.description)) return 'Subscriptions';
  // Rent paid by Zelle or transfer is still rent (it was left out of spending as a transfer).
  if (isCardPayment(t)) return 'Transfers';
  if (CAR_RENTAL.test(t.description)) return 'Travel';
  if (t.amount < 0 && /\brent\b|mortgage|property m(gmt|anagement)/i.test(t.description)) return 'Housing';
  if (t.category) return BANK_CATEGORIES.find(([, re]) => re.test(t.category))?.[0] || t.category;
  for (const [name, re] of CATEGORY_RULES) if (re.test(t.description)) return name;
  return t.amount > 0 ? 'Other income' : 'Other';
}

// "NETFLIX.COM 866-579-7172 CA" / "SQ *JOE'S COFFEE #123" -> "netflix" / "joe's coffee"
export function merchantKey(desc) {
  return String(desc).toLowerCase()
    .replace(/^(sq \*|tst\* |pos (debit|purchase) |debit card purchase |purchase authorized on \S+ |recurring payment |ach (debit|credit) )/, '')
    .replace(/\.com\b|\bwww\./g, '')
    .replace(/[#*]\s*\w*\d\w*/g, ' ')
    .replace(/\b\d[\d\-/.]*\b/g, ' ')
    .replace(/\b(inc|llc|us|usa|co)\b/g, ' ') // "co" means company here more often than Colorado
    .replace(/[^a-z&' ]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .split(' ')
    // A descriptor ends "CITY ST": the state goes (any state, not the six from the owner's statements),
    // and the city with it when the merchant has words of its own ("PUBLIX #1234 SPRINGFIELD FL" and
    // "PUBLIX #1234" were two merchants, 2026-10-25).
    .filter(Boolean)
    .reduce((w, x, i, all) => (i === all.length - 1 && STATE_CODES.has(x) ? (w.length >= 2 ? w.slice(0, -1) : w) : [...w, x]), [])
    .slice(0, 3)
    .join(' ');
}
const STATE_CODES = new Set('al ak az ar ca co ct de dc fl ga hi id il in ia ks ky la me md ma mi mn ms mo mt ne nv nh nj nm ny nc nd oh ok or pa ri sc sd tn tx ut vt va wa wv wi wy'.split(' '));

// ---- import ------------------------------------------------------------------------------

// Imports one statement file. `account` is a label like "USAA joint checking" (no numbers).
export function importFile(file, account = '') {
  const text = fs.readFileSync(file, 'utf8');
  const parsed = /<OFX>|OFXHEADER/i.test(text.slice(0, 2000)) ? fromOfx(text) : fromCsv(text);
  if (!parsed.length) throw new Error(`${path.basename(file)}: no transactions found.`);
  const label = String(account || '').replace(/\d{4,}/g, '').replace(/\s+/g, ' ').trim().slice(0, 60) || path.basename(file).replace(/\.\w+$/, '');
  const all = loadTransactions();
  const seen = new Set(all.map((t) => t.id));
  // Same date, amount and description twice in one file (two coffees) are both kept: the count is
  // part of the id.
  const counts = new Map();
  let added = 0;
  for (const t of parsed) {
    // The id leaves out the account label: the same statement imported again under another name
    // (an agent once imported a folder twice, as "checking" and as "card") isn't counted twice.
    const base = t.fitid ? `fitid|${t.fitid}|${t.date}` : `${t.date}|${t.amount.toFixed(2)}|${t.description.toLowerCase()}`;
    const n = (counts.get(base) || 0) + 1;
    counts.set(base, n);
    const id = crypto.createHash('sha1').update(`${base}|${n}`).digest('hex').slice(0, 16);
    if (seen.has(id)) continue;
    seen.add(id);
    all.push({ id, date: t.date, description: t.description.slice(0, 120), amount: Math.round(t.amount * 100) / 100, category: categorize(t), account: label, ...(t.currency ? { currency: t.currency } : {}) });
    added++;
  }
  all.sort((a, b) => a.date.localeCompare(b.date));
  saveTransactions(all);
  const dates = parsed.map((t) => t.date).sort();
  return { file: path.basename(file), account: label, found: parsed.length, added, from: dates[0], to: dates.at(-1) };
}

// Transactions from a linked bank (finance.js, Plaid): { id (the bank's), date, description, amount (spending negative) }.
// Same store and shape as imported files; a transaction already saved (same bank id) isn't added again.
export function addTransactions(list, account = '') {
  const all = loadTransactions();
  const seen = new Set(all.map((t) => t.id));
  const label = String(account || 'Linked account').replace(/\d{4,}/g, '').replace(/\s+/g, ' ').trim().slice(0, 60);
  let added = 0;
  for (const t of list || []) {
    if (!t?.id || !/^\d{4}-\d{2}-\d{2}$/.test(String(t.date)) || !Number.isFinite(Number(t.amount))) continue;
    const id = crypto.createHash('sha1').update(`bank|${t.id}`).digest('hex').slice(0, 16);
    if (seen.has(id)) continue;
    seen.add(id);
    const row = { date: t.date, description: String(t.description || '').slice(0, 120), amount: Math.round(Number(t.amount) * 100) / 100 };
    all.push({ id, ...row, category: categorize(row), account: label });
    added++;
  }
  all.sort((a, b) => a.date.localeCompare(b.date));
  saveTransactions(all);
  return added;
}

// A statement file read and categorized without saving it, for "analyze this file" questions (and
// test runs, which must not touch the user's history).
export function readStatement(file) {
  const text = fs.readFileSync(file, 'utf8');
  const parsed = /<OFX>|OFXHEADER/i.test(text.slice(0, 2000)) ? fromOfx(text) : fromCsv(text);
  if (!parsed.length) throw new Error(`${path.basename(file)}: no transactions found.`);
  const account = path.basename(file).replace(/\.\w+$/, '');
  return parsed.map((t) => ({ date: t.date, description: t.description.slice(0, 120), amount: Math.round(t.amount * 100) / 100, category: categorize(t), account, ...(t.currency ? { currency: t.currency } : {}) }))
    .sort((a, b) => a.date.localeCompare(b.date));
}

// ---- questions ---------------------------------------------------------------------------
// Each takes `list` (from readStatement) to answer about one file instead of the saved history.

// Amounts in the statement's own currency (a UK statement in pounds was shown in dollars).
let sym = '$';
const money = (n) => `${n < 0 ? '-' : ''}${sym}${Math.abs(n).toFixed(2)}`;
const useCurrency = (list) => { sym = list.find((t) => t.currency)?.currency || '$'; };

// Every transaction with a category (one without crashed search and made Netflix a "repeat purchase"
// instead of a subscription, 2026-10-25).
const withCategory = (list) => list.map((t) => (t.category ? t : { ...t, category: categorize(t) }));
function inRange(list, { from, to, account }) {
  return withCategory(list).filter((t) => (!from || t.date >= from) && (!to || t.date <= to) && (!account || String(t.account || '').toLowerCase().includes(String(account).toLowerCase())));
}

const SPENT_ON = new Set(CATEGORY_RULES.map(([name]) => name).filter((n) => n !== 'Income' && n !== 'Transfers'));
// Spending by category and month (transfers and income left out of spending).
export function summary(opts = {}) {
  const list = inRange(opts.list || loadTransactions(), opts);
  useCurrency(list);
  if (!list.length) return 'No transactions in that range. Import a statement first (action "import").';
  const months = new Map();
  for (const t of list) {
    const m = t.date.slice(0, 7);
    if (!months.has(m)) months.set(m, { spent: new Map(), income: 0, transfers: 0 });
    const e = months.get(m);
    // A transaction without a category gets one here (the summary printed "undefined: $227.78").
    // A card payment stored under another name by an earlier version is still one.
    const cat = isCardPayment(t) ? 'Transfers' : t.category || categorize(t);
    if (cat === 'Transfers') e.transfers += t.amount;
    // Money back from a shop lowers what was spent there; a payout or pay from one is income.
    else if (t.amount > 0 && (!SPENT_ON.has(cat) || /pay ?out|payroll|direct dep|dir dep|deposit|earnings|proceeds|edi p/i.test(t.description))) e.income += t.amount;
    else e.spent.set(cat, (e.spent.get(cat) || 0) - t.amount);
  }
  const lines = [`${list.length} transactions, ${list[0].date} to ${list.at(-1).date}${opts.account ? `, account "${opts.account}"` : ''}. Spending by category (transfers between accounts and card payments left out, refunds taken off):`];
  for (const [m, e] of [...months].sort()) {
    const total = [...e.spent.values()].reduce((a, b) => a + b, 0);
    lines.push(`\n${m}: spent ${money(total)}, income ${money(e.income)}`);
    for (const [c, v] of [...e.spent].sort((a, b) => b[1] - a[1])) lines.push(`  ${c}: ${money(v)}`);
  }
  return lines.join('\n');
}

export function search({ query = '', category = '', from, to, account, limit = 40, list: source } = {}) {
  // Any query word matches the description or the category ("grocery" finds Groceries; "dining
  // restaurant cafe" finds any of them).
  const words = String(query).toLowerCase().split(/[\s,]+/).filter((w) => w.length >= 3).map((w) => w.replace(/(ies|y|s)$/, ''));
  // Words for a kind of spending find its category: "restaurant", "cafe" or "lunch" find Dining (an
  // agent once tried six words before using the category).
  const SPENDING_WORDS = [
    ['Dining', /^(restaurant|dining|dine|eat|eating|food|cafe|coffee|lunch|dinner|breakfast|takeout|fast|meal|bar)/],
    ['Groceries', /^(grocer|supermarket|food shop)/],
    ['Gas and auto', /^(gas|fuel|car|auto|vehicle)/],
    ['Utilities and phone', /^(utilit|electric|power|water|internet|phone|cable)/],
    ['Subscriptions', /^(subscri|streaming|membership)/],
    ['Travel', /^(travel|flight|airline|hotel|trip|rental)/],
    ['Shopping', /^(shop|store|retail|online)/],
    ['Health', /^(health|medical|doctor|pharmac)/],
    ['Housing', /^(rent|mortgage|housing)/],
  ];
  const cats = new Set(words.flatMap((w) => SPENDING_WORDS.filter(([, re]) => re.test(w)).map(([c]) => c.toLowerCase())));
  const hit = (t) => {
    const text = `${t.description} ${merchantKey(t.description)} ${t.category}`.toLowerCase();
    // No category stored: work it out (it crashed on one, 2026-10-25).
    return cats.has((t.category || categorize(t)).toLowerCase()) || words.some((w) => text.includes(w));
  };
  const list = inRange(source || loadTransactions(), { from, to, account })
    .filter((t) => (!words.length || hit(t)) && (!category || t.category.toLowerCase() === String(category).toLowerCase()));
  useCurrency(list);
  if (!list.length) return 'No matching transactions.';
  const total = list.reduce((a, t) => a + t.amount, 0);
  const shown = list.slice(-limit);
  return `${list.length} matching, total ${money(total)}${list.length > shown.length ? ` (latest ${shown.length} shown)` : ''}:\nCOUNTS: MATCHES NOT SHOWN=${list.length-shown.length}\n${shown.map((t) => `${t.date}  ${money(t.amount).padStart(10)}  ${t.category.padEnd(18)} ${t.description} [${t.account}]`).join('\n')}`;
}

// Charges that repeat about monthly (or yearly) for a similar amount: subscriptions and bills.
export function recurring(source = loadTransactions()) {
  const list = withCategory(source);
  const groups = new Map();
  for (const t of list) {
    if (t.amount >= 0 || t.category === 'Transfers' || isCardPayment(t)) continue;
    const k = merchantKey(t.description);
    if (!k) continue;
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(t);
  }
  const found = [];
  for (const [key, ts] of groups) {
    ts.sort((a, b) => a.date.localeCompare(b.date));
    const dates = [...new Set(ts.map((t) => t.date))]; // two charges on one day are one billing date
    if (dates.length < 2) continue;
    const gaps = dates.slice(1).map((d, i) => (new Date(d) - new Date(dates[i])) / 86400000);
    const median = [...gaps].sort((a, b) => a - b)[Math.floor(gaps.length / 2)];
    const every = median >= 26 && median <= 35 ? 'monthly' : median >= 6 && median <= 8 ? 'weekly' : median >= 85 && median <= 95 ? 'quarterly' : median >= 355 && median <= 375 ? 'yearly' : null;
    if (!every) continue;
    const last = ts.at(-1);
    // Two charges a month apart can be chance, unless the merchant is a known subscription (a
    // two-month statement once showed no subscriptions at all).
    if (every !== 'yearly' && dates.length < 3 && every !== 'quarterly' && last.category !== 'Subscriptions') continue;
    const amounts = ts.slice(-3).map((t) => -t.amount);
    const steady = Math.max(...amounts) - Math.min(...amounts) <= Math.max(2, 0.15 * Math.max(...amounts));
    if (!steady) continue;
    // Subscriptions and bills are what the user signed up for; a coffee shop visited monthly isn't.
    const kind = last.category === 'Subscriptions' ? 'subscription' : /Utilities|Insurance|Housing/.test(last.category) ? 'bill' : 'repeat purchase';
    found.push({ key, kind, title: last.description, amount: -last.amount, every, last: last.date, count: dates.length, category: last.category, account: last.account });
  }
  return found.sort((a, b) => b.amount - a.amount);
}
