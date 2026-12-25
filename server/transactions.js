// Bank and card transactions imported from statement files (CSV, OFX, QFX) the user downloads, or an
// agent downloads while the user is signed in. Banks end sessions within minutes, so spending,
// subscription and budget questions are answered from this local history instead of a new sign-in
// each time. Stored in data/transactions.json on this PC; balances are not imported.
import { decodeText } from './savefile.js';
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

/** The separator of a CSV: the one that splits most of its first lines alike. */
export function delimiterOf(text) {
  const lines = String(text).split(/\r?\n/).filter((l) => l.trim()).slice(0, 20).map((l) => l.replace(/"(?:[^"]|"")*"/g, 'x'));
  const score = (d) => { const n = lines.map((l) => l.split(d).length), most = n.toSorted((x, y) => n.filter((v) => v === y).length - n.filter((v) => v === x).length || y - x)[0] || 1; return most > 1 ? n.filter((v) => v === most).length * 100 + most : 0; };
  return [',', ';', '\t', '|'].map((d) => [score(d), d]).sort((x, y) => y[0] - x[0])[0][1];
}
// "-12.50", "($12.50)", "12.50-", "12.50 DR", and with comma: "-1.234,56" (Germany and most of Europe).
const toNumber = (s, comma = false) => {
  let t = String(s ?? '').trim();
  if (!t) return null;
  const neg = /^\(.*\)$/.test(t) || /^[-−]/.test(t.replace(/^[$£€]\s*/, '')) || /[-−]$|\bDR$/i.test(t);
  t = t.replace(/\s*\b(?:[CD]R|USD|EUR|GBP)\b\s*/gi, '').replace(/[()$£€\s\u00a0'+−-]/g, '');
  t = comma ? t.replace(/\./g, '').replace(',', '.') : t.replace(/,/g, '');
  const n = t ? Number(t) : NaN;
  return Number.isFinite(n) ? (neg ? -n : n) : null;
};
// Whether a column writes cents behind a comma: some value does, and none has them behind a point.
const commaCents = (values) => values.some((v) => /\d,\d{1,2}\s*\D{0,4}$/.test(String(v ?? ''))) && !values.some((v) => /\.\d{2}\s*\D{0,4}$/.test(String(v ?? '')));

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
  m = t.match(/^(\d{1,2})[ .-]+(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*[ .-]+(\d{4}|\d{2})\b/i); // 05 Jan 2026 (UK)
  if (m) return `${m[3].length === 2 ? `20${m[3]}` : m[3]}-${String(['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'].indexOf(m[2].toLowerCase()) + 1).padStart(2, '0')}-${m[1].padStart(2, '0')}`;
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
  if (pairs.length && dates.every((d) => !/^\s*\d{1,2}[/-]/.test(String(d || '')))) return true; // 05.01.2026: only written day first
  return /£|€|\bGBP\b|\bEUR\b/.test(text.slice(0, 3000));
}
function currencyOf(text) {
  const head = text.slice(0, 3000);
  return /£|\bGBP\b/.test(head) ? '£' : /€|\bEUR\b/.test(head) ? '€' : '$';
}

// The words banks use. Ten of twenty common export formats were refused or read with the wrong sign (found 2026-12-24): German and
// UK headings, PayPal, files without headings, "debit" said in a column of its own, purchases written as positive amounts.
const DATE_HEAD = /date|datum|buchungstag|valuta/i, OUT_HEAD = /debit|withdraw|paid out|money out|\bsoll\b/i, IN_HEAD = /credit|deposit|paid in|money in|\bhaben\b/i, AMOUNT_HEAD = /amount|betrag|umsatz|^net$|^gross$/i;
const SAYS_SIDE = /^(?:debit|credit|dr|cr|d|c|withdrawal|deposit|purchase|payment|soll|haben|s|h)$/i, SIDE_OUT = /^(?:debit|dr|d|withdrawal|purchase|soll|s)$/i;
const THANKS = /payment.{0,12}thank|thank you|autopay|auto ?pay|payment received|online payment|directpay/i, MONEY_IN = /payroll|salary|direct dep|dir dep|paycheck|deposit|interest (?:paid|earned)|\bach credit|pay ?out|proceeds|earnings|refund|cash ?back|\breturn\b/i;

// Finds the date, description, amount (or debit/credit) and category columns by their headers.
function fromCsv(text) {
  let rows = parseCsv(text, delimiterOf(text));
  let headerAt = rows.findIndex((r) => r.some((c) => DATE_HEAD.test(c)) && r.some((c) => AMOUNT_HEAD.test(c.trim()) || OUT_HEAD.test(c) || IN_HEAD.test(c)));
  if (headerAt < 0) {
    const made = withoutHeadings(rows);
    if (!made) throw new Error('No header row with a date and an amount column was found.');
    rows = made; headerAt = 0;
  }
  const head = rows[headerAt].map((c) => c.trim().toLowerCase()), body = rows.slice(headerAt + 1);
  const col = (...res) => { for (const re of res) { const i = head.findIndex((h) => re.test(h)); if (i >= 0) return i; } return -1; };
  const one = (re, not) => head.findIndex((h) => re.test(h) && !not.test(h)); // "Debit" is one side, "Debit/Credit" names both
  const iDate = col(/^(transaction |trans\.? )?date$/, /^buchungstag$/, /posted|post date/, DATE_HEAD);
  const iDesc = col(/^description$/, /payee|merchant|name|beg.{1,2}nstigter|auftraggeber|empf.{1,2}nger/, /description|memo|details|verwendungszweck|buchungstext|narrative|reference/);
  const iDebit = one(OUT_HEAD, IN_HEAD), iCredit = one(IN_HEAD, OUT_HEAD);
  const plainAmount = (h) => AMOUNT_HEAD.test(h) && !OUT_HEAD.test(h) && !IN_HEAD.test(h) && !/balance|saldo|fee/.test(h);
  const iAmt = [/^amount$/, /^betrag$/, /^net$/, /amount/, AMOUNT_HEAD].map((re) => head.findIndex((h) => re.test(h) && plainAmount(h))).find((i) => i >= 0) ?? -1;
  const iCat = col(/categor/);
  const iStatus = col(/^status$/);
  // "Debit" or "CR" beside an amount without a sign.
  const iSide = head.findIndex((h, i) => i !== iAmt && i !== iDebit && i !== iCredit && /type|dr ?\/ ?cr|cr ?\/ ?dr|debit.*credit|credit.*debit|indicator|soll/.test(h) && body.filter((r) => String(r[i] || '').trim()).every((r) => SAYS_SIDE.test(String(r[i]).trim())) && body.some((r) => String(r[i] || '').trim()));
  const comma = commaCents(body.flatMap((r) => [r[iAmt], r[iDebit], r[iCredit]])), number = (v) => toNumber(v, comma);
  const unsigned = iAmt >= 0 && !body.some((r) => (number(r[iAmt]) ?? 0) < 0);
  const out = [];
  const dayFirst = dayFirstDates(body.map((r) => r[iDate]), text);
  const currency = currencyOf(text);
  for (const r of body) {
    const date = toDate(r[iDate], dayFirst);
    if (!date) continue;
    if (iStatus >= 0 && /pending/i.test(r[iStatus] || '')) continue; // pending charges change; take them when posted
    let amount = iAmt >= 0 ? number(r[iAmt]) : null;
    if (amount !== null && iSide >= 0 && unsigned && SIDE_OUT.test(String(r[iSide] || '').trim())) amount = -amount;
    if (amount === null && (iDebit >= 0 || iCredit >= 0)) {
      const debit = number(r[iDebit]);
      const credit = number(r[iCredit]);
      amount = credit ? Math.abs(credit) : debit ? -Math.abs(debit) : null;
    }
    if (amount === null) continue;
    out.push({ date, description: String(r[iDesc] ?? '').replace(/\s+/g, ' ').trim(), amount, category: iCat >= 0 ? String(r[iCat] || '').trim() : '', ...(currency !== '$' ? { currency } : {}) });
  }
  if (iAmt < 0 || iSide >= 0 || !spendingIsPositive(out)) return out;
  return Object.assign(out.map((t) => ({ ...t, amount: t.amount === 0 ? 0 : -t.amount })), { turned: true });
}

// American Express, Discover and other cards write a purchase as 12.50 and the payment as -42.50: every purchase counted as income.
// Told by what stands beside the amounts: shops with positive ones, the card's payment with a negative one, no pay coming in.
function spendingIsPositive(list) {
  const shop = (t) => SPENT_ON.has(categorize({ ...t, amount: -1 })) && !THANKS.test(t.description), bought = list.filter(shop), plus = bought.filter((t) => t.amount > 0).length, minus = bought.filter((t) => t.amount < 0).length;
  const paid = list.filter((t) => THANKS.test(t.description) || isCardPayment(t)), paidMinus = paid.filter((t) => t.amount < 0).length, paidPlus = paid.length - paidMinus;
  if (list.some((t) => t.amount > 0 && MONEY_IN.test(t.description))) return false;
  // "Payment thank you" stands only on the card's own statement; "Amex autopay" also on the bank account that pays it.
  const own = list.some((t) => t.amount < 0 && /thank you|payment.{0,12}thank|payment received/i.test(t.description));
  return (paidMinus > 0 && !paidPlus && plus > minus && (own || plus >= 3)) || (!paid.length && plus >= 3 && plus > minus * 3 && !list.some((t) => t.amount < 0 && !shop(t)));
}

// Wells Fargo exports have no headings at all. The columns are told by what is in them, in every row; the first amount counts (a
// second one is the running balance). null when it isn't clear.
function withoutHeadings(rows) {
  const full = rows.filter((r) => r.length > 2), width = Math.max(0, ...full.map((r) => r.length)), all = (i, test) => full.length > 1 && full.every((r) => test(String(r[i] ?? '').trim()));
  const cols = Array.from({ length: width }, (_, i) => i), date = cols.find((i) => all(i, (c) => /^\d/.test(c) && toDate(c))), amount = cols.find((i) => i !== date && all(i, (c) => /^[-($£€]*\s*\d[\d.,]*[.,]\d\d\)?-?$/.test(c)));
  if (date === undefined || amount === undefined) return null;
  const words = (i) => full.reduce((n, r) => n + (String(r[i] ?? '').match(/[a-z]{2,}/gi) || []).length, 0), text = cols.filter((i) => i !== date && i !== amount).sort((a, b) => words(b) - words(a))[0];
  return [cols.map((i) => (i === date ? 'Date' : i === amount ? 'Amount' : i === text ? 'Description' : `Column ${i + 1}`)), ...full];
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
  // The pump at a supermarket is gas, not food ("COSTCO GAS #0123", "KROGER FUEL CTR").
  ['Gas and auto', /(?<![a-z])(?:costco|sam'?s ?club|kroger|wal-?mart|wm|publix|h-?e-?b|bj'?s|safeway|meijer|giant)\b.{0,14}\b(?:gas|fuel)\b/i],
  ['Groceries', /(?<![a-z])(?:grocery|wal-?mart|wm supercenter|kroger|publix|aldi\b|whole foods|trader joe|safeway|albertsons|winn.?dixie|commissary|h-?e-?b\b|food lion|sam'?s club|costco)|(?<![a-z])(?:wholefds|instacart|lidl\b|sprouts|piggly|harris teeter|meijer|giant (?:food|eagle)|stop & shop|shoprite|wegmans|save.a.lot|fresh market|hy-?vee|ingles\b|food city|market basket)/i],
  ['Dining', /restaurant|mcdonald|chick.?fil|starbucks|dunkin|taco|pizza|burger|wendy|subway|chipotle|doordash|uber ?eats|grubhub|cafe|coffee|grill|sonic|whataburger|panera|kitchen|bbq|olive garden|applebee|chili'?s|outback|red lobster|longhorn|texas roadhouse|cracker barrel|ihop|denny|waffle house|popeyes|\bkfc\b|arby|domino|papa john|little caesar|five guys|buffalo wild|wingstop|zaxby|raising cane|culver|jersey mike|jimmy john|firehouse sub|dairy queen|krispy kreme|steak|diner|sushi|bistro|tavern|\bpub\b|brewery|cantina|wings|dunkin|tropical smoothie|smoothie king|jack in the box|carl'?s jr|hardee|bojangles|cook ?out|panda express|qdoba|moe'?s|el chico|chuy|olive ?tree|pollo|(?<![a-z])(?:tst\*|toast ?tab|sq \*.{0,20}(?:coffee|cafe|bakery|donut|bbq|grill)|ihop|denny|waffle|wingstop|zaxby|popeyes|kfc\b|arby|five guys|jersey mike|jimmy john|domino|papa john|little caesar|bakery|bistro|diner\b|steakhouse|sushi|oyster)/i],
  ['Gas and auto', /(?<![a-z])(?:shell|exxon|chevron|\bbp\b|marathon|speedway|wawa|circle k|racetrac|murphy|valero|sunoco|gas\b|fuel|autozone|o'?reilly|jiffy|car wash|tires?\b)|(?<![a-z])(?:7-?eleven|buc-?ee|valvoline|quiktrip|sheetz|love'?s travel|pilot #|flying j|phillips 66|conoco|citgo|texaco|mobil\b|casey'?s|kwik trip|pep boys|advance auto|napa auto|firestone|discount tire|good ?year)/i],
  ['Subscriptions', /netflix|spotify|hulu|disney|youtube|apple\.com\/bill|itunes|amazon prime|prime video|hbo|max\.com|paramount|peacock|audible|patreon|chatgpt|openai|anthropic|claude|microsoft|xbox|playstation|nintendo|adobe|dropbox|google (one|storage)|icloud|onlyfans|siriusxm|planet fitness|la fitness|anytime fitness|crunch fitness|gold'?s gym|\bymca\b|peloton|\bgym\b|(?<![a-z])(?:planet fit|crunch fit|la fitness|anytime fit|club fees|gym (?:fee|member))/i],
  ['Utilities and phone', /(?<![a-z])(?:electric|power|energy|water|sewer|utility|gulf power|fpl\b|verizon|at&t|t-?mobile|sprint|cox\b|comcast|xfinity|spectrum|internet|mint mobile|visible|frontier comm)|(?<![a-z])(?:att\*|util\b|utilities|electric)/i],
  ['Insurance', /(?<![a-z])(?:insurance|state farm|geico|progressive|allstate|usaa (p&c|ins)|life ins)/i],
  ['Housing', /(?<![a-z])(?:rent\b|mortgage|apartment|property mgmt|hoa\b|leasing)/i],
  ['Shopping', /(?<![a-z])(?:amazon|amzn|target|best buy|ebay|etsy|home depot|lowe'?s|ikea|temu|shein|walgreens|cvs|dollar (general|tree)|tj ?maxx|ross\b)|(?<![a-z])(?:best ?buy|kohl'?s|marshalls|ace (?:hardware|hdwe)|macy|nordstrom|old navy|sephora|ulta\b|michaels|hobby lobby|petsmart|petco|five below|big lots|staples|office depot|wayfair)/i],
  ['Travel', /(?<![a-z])(?:airline|southwes|(?:delta|united) (?:air|\d)|american air|(?:spirit|frontier) (?:air|\d)|hotel|marriott|hilton|airbnb|expedia|booking\.com|hertz|avis\b|enterprise|alamo|budget rent|turo|uber|lyft)|(?<![a-z])(?:(?:hampton|holiday|comfort|days|fairfield|quality|red roof) inn|motel|hyatt|sheraton|westin|la quinta|best western|courtyard by|vrbo|priceline|jetblue|allegiant|amtrak|greyhound)/i],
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
  // "SPOTIFY P2A3B4C5D6" has another code every month; it goes, unless it is all there is ("BESTBUYCOM8061234").
  const low = String(desc).toLowerCase(), plainer = low.replace(/(?<![a-z\d])(?=[a-z\d]*\d)(?=[a-z\d]*[a-z])[a-z\d]{6,}(?![a-z\d])/g, ' ');
  return (/[a-z]{3}/.test(plainer) ? plainer : low)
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
  const { text } = decodeText(fs.readFileSync(file)); // bank exports come in Windows-1252 and UTF-16 too
  const parsed = /<OFX>|OFXHEADER/i.test(text.slice(0, 2000)) ? fromOfx(text) : fromCsv(text);
  if (!parsed.length) throw new Error(`${path.basename(file)}: no transactions found.`);
  const label = String(account || '').replace(/\d{4,}/g, '').replace(/\s+/g, ' ').trim().slice(0, 60) || path.basename(file).replace(/\.\w+$/, '');
  const all = loadTransactions();
  const seen = new Set(all.map((t) => t.id));
  // Same date, amount and description twice in one file (two coffees) are both kept: the count is
  // part of the id.
  const counts = new Map();
  let added = 0, corrected = 0;
  const idOf = (base, n) => crypto.createHash('sha1').update(`${base}|${n}`).digest('hex').slice(0, 16);
  for (const t of parsed) {
    // The id leaves out the account label: the same statement imported again under another name
    // (an agent once imported a folder twice, as "checking" and as "card") isn't counted twice.
    const base = t.fitid ? `fitid|${t.fitid}|${t.date}` : `${t.date}|${t.amount.toFixed(2)}|${t.description.toLowerCase()}`;
    const n = (counts.get(base) || 0) + 1;
    counts.set(base, n);
    const id = idOf(base, n);
    if (seen.has(id)) continue;
    seen.add(id);
    // Saved before with the sign turned around (a card's purchases counted as income): the same line of the same file, put right.
    const turned = t.fitid ? null : all.find((x) => x.id === idOf(`${t.date}|${(-t.amount).toFixed(2)}|${t.description.toLowerCase()}`, n) && !parsed.some((p) => p.date === t.date && p.amount === -t.amount && p.description === t.description));
    if (turned && t.amount) { Object.assign(turned, { id, amount: Math.round(t.amount * 100) / 100, category: categorize(t) }); corrected++; continue; }
    all.push({ id, date: t.date, description: t.description.slice(0, 120), amount: Math.round(t.amount * 100) / 100, category: categorize(t), account: label, ...(t.currency ? { currency: t.currency } : {}) });
    added++;
  }
  all.sort((a, b) => a.date.localeCompare(b.date));
  saveTransactions(all);
  const dates = parsed.map((t) => t.date).sort();
  return { file: path.basename(file), account: label, found: parsed.length, added, ...(corrected ? { corrected } : {}), ...(parsed.turned ? { turned: true } : {}), from: dates[0], to: dates.at(-1) };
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
  const { text } = decodeText(fs.readFileSync(file)); // bank exports come in Windows-1252 and UTF-16 too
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

// Charges that repeat (every week to every year) for a similar amount: subscriptions and bills. Checked against a year of made-up
// statements on 2026-12-24: a canceled subscription was listed as running, an electric bill (another amount every month), a loan
// every two weeks and insurance every six months were missing, and two subscriptions at Apple hid each other.
// withEnded: also those that stopped, marked { ended: true }.
const RHYTHMS = [['weekly', 6, 8], ['biweekly', 13, 15], ['monthly', 26, 35], ['quarterly', 85, 95], ['every 6 months', 175, 190], ['yearly', 355, 375]];
export function recurring(source = loadTransactions(), { withEnded = false } = {}) {
  const list = withCategory(source);
  const groups = new Map(), until = new Map(); // until: the last day each account's statements reach
  for (const t of list) {
    if (t.date > (until.get(t.account) || '')) until.set(t.account, t.date);
    if (t.amount >= 0 || t.category === 'Transfers' || isCardPayment(t)) continue;
    const k = merchantKey(t.description);
    if (!k) continue;
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(t);
  }
  const found = [];
  const look = (key, ts) => {
    ts.sort((a, b) => a.date.localeCompare(b.date));
    const dates = [...new Set(ts.map((t) => t.date))]; // two charges on one day are one billing date
    if (dates.length < 2) return false;
    const gaps = dates.slice(1).map((d, i) => (new Date(d) - new Date(dates[i])) / 86400000);
    const median = [...gaps].sort((a, b) => a - b)[Math.floor(gaps.length / 2)];
    const [every, , most] = RHYTHMS.find(([, lo, hi]) => median >= lo && median <= hi) || [];
    if (!every) return false;
    const last = ts.at(-1), billed = /Utilities|Insurance|Housing/.test(last.category);
    // Two charges a month apart can be chance, unless the merchant is a known subscription (a
    // two-month statement once showed no subscriptions at all).
    if (dates.length < 3 && !['yearly', 'quarterly'].includes(every) && last.category !== 'Subscriptions' && !(every === 'every 6 months' && billed)) return false;
    const amounts = ts.slice(-3).map((t) => -t.amount), all = ts.slice(-12).map((t) => -t.amount);
    const steady = Math.max(...amounts) - Math.min(...amounts) <= Math.max(2, 0.15 * Math.max(...amounts));
    // Power and water differ every month and are bills all the same.
    if (!steady && !(billed && dates.length >= 3)) return false;
    // Subscriptions and bills are what the user signed up for; a coffee shop visited monthly isn't.
    const kind = last.category === 'Subscriptions' ? 'subscription' : billed || /\b(?:loan|credit union|motor credit|financ|auto pay)/i.test(last.description) ? 'bill' : 'repeat purchase';
    const ended = (Date.parse(until.get(last.account)) - Date.parse(last.date)) / 86400000 > most * 1.5 + 3;
    if (!ended || withEnded) found.push({ key, kind, title: last.description, amount: -last.amount, every, last: last.date, count: dates.length, category: last.category, account: last.account, ...(steady ? {} : { from: Math.min(...all), to: Math.max(...all) }), ...(ended ? { ended } : {}) });
    return true;
  };
  for (const [key, ts] of groups) {
    if (look(key, ts)) continue;
    // Two subscriptions at one company (Apple, Google) make no rhythm together: each amount on its own.
    const parts = [];
    for (const t of ts) { const p = parts.find((x) => Math.abs(x[0].amount - t.amount) <= Math.max(0.5, 0.03 * Math.abs(t.amount))); if (p) p.push(t); else parts.push([t]); }
    if (parts.length > 1 && parts.length <= 6) for (const p of parts) if (p.length >= 3) look(key, p);
  }
  return found.sort((a, b) => b.amount - a.amount);
}
