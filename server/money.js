// Exact money math for agents, so loan payments, savings growth, bill splits and currency amounts
// aren't worked out in the model's head (lessons 3 and 8: a car loan and a Japan budget were wrong
// until computed). Currency rates come from open.er-api.com (free, no key; only the currency codes
// are sent). Every answer shows the inputs it used, so the agent can check them against the request.
import {comparisonRecords} from './offerchecks.js';
const fmt = (n, cur = 'USD') => {
  try { return new Intl.NumberFormat('en-US', { style: 'currency', currency: cur }).format(n); } catch { return `${n.toFixed(2)} ${cur}`; }
};
const num = (v, name, { min = -Infinity, optional = false } = {}) => {
  if (v === undefined || v === null || v === '') {
    if (optional) return undefined;
    // Missing isn't zero: a split with no amount answered "each pays $0.00" (2026-10-24).
    throw new Error(`Give ${name}.`);
  }
  const n = Number(String(v).replace(/[$,%\s]/g, ''));
  if (!Number.isFinite(n) || n < min) throw new Error(`${name} must be a number${min > -Infinity ? ` of at least ${min}` : ''}, not "${v}".`);
  return n;
};
// Monthly payment for a loan; 0% APR is principal spread evenly.
const payment = (p, r, n) => (r === 0 ? p / n : (p * r) / (1 - (1 + r) ** -n));

function months(a) {
  const m = num(a.months, 'months', { min: 1, optional: true });
  const y = num(a.years, 'years', { min: 0.08, optional: true });
  if (m === undefined && y === undefined) throw new Error('Give months or years.');
  return Math.round(m ?? y * 12);
}

function loan(a) {
  const principal = num(a.amount, 'amount', { min: 1 }) - (num(a.down_payment, 'down_payment', { min: 0, optional: true }) || 0);
  const apr = num(a.rate, 'rate (APR %)', { min: 0 });
  const n = months(a);
  const r = apr / 100 / 12;
  const pay = payment(principal, r, n);
  const out = [`Loan of ${fmt(principal)} at ${apr}% APR for ${n} months (${(n / 12).toFixed(1)} years):`,
    `- Monthly payment: ${fmt(pay)}`, `- Total paid: ${fmt(pay * n)}`, `- Total interest: ${fmt(pay * n - principal)}`];
  const extra = num(a.extra_payment, 'extra_payment', { min: 0, optional: true });
  if (extra) {
    let bal = principal, k = 0, interest = 0;
    while (bal > 0.005 && k < 1200) { const i = bal * r; interest += i; bal = bal + i - (pay + extra); k++; }
    out.push(`- Paying ${fmt(extra)} extra a month: paid off in ${k} months (${n - k} sooner), total interest ${fmt(interest)} (saves ${fmt(pay * n - principal - interest)})`);
  }
  return out.join('\n');
}

function savings(a) {
  const start = num(a.amount ?? 0, 'amount', { min: 0 });
  const apr = num(a.rate, 'rate (yearly %)', { min: 0 });
  // A goal and a monthly deposit without a time span asks how long it takes ("$5,000 at $300 a month": it said "Give
  // months or years", 2026-11-19 tool tour).
  if (a.goal !== undefined && a.monthly !== undefined && a.months === undefined && a.years === undefined) {
    const goal = num(a.goal, 'goal', { min: 1 });
    const monthly = num(a.monthly, 'monthly', { min: 0 });
    const r = apr / 100 / 12;
    let b = start, n = 0;
    while (b < goal && n < 1200) { b = b * (1 + r) + monthly; n++; }
    if (b < goal) return `At ${fmt(monthly)} a month and ${apr}% a year, ${fmt(goal)} isn't reached within 100 years (starting from ${fmt(start)}).`;
    return `Starting with ${fmt(start)} and adding ${fmt(monthly)} a month at ${apr}% a year (compounded monthly), ${fmt(goal)} is reached after ${n} months (${Math.floor(n / 12)} years ${n % 12} months), with ${fmt(b)} then: ${fmt(start + monthly * n)} deposited and ${fmt(b - start - monthly * n)} from interest.`;
  }
  const n = months(a);
  const r = apr / 100 / 12;
  const grow = (monthly) => { let b = start; for (let i = 0; i < n; i++) b = b * (1 + r) + monthly; return b; };
  const goal = num(a.goal, 'goal', { min: 1, optional: true });
  if (goal !== undefined) {
    // Monthly deposit needed to reach the goal (binary search: exact to the cent).
    let lo = 0, hi = goal;
    for (let i = 0; i < 60; i++) { const mid = (lo + hi) / 2; if (grow(mid) >= goal) hi = mid; else lo = mid; }
    return `To reach ${fmt(goal)} in ${n} months starting from ${fmt(start)} at ${apr}% a year (compounded monthly): deposit ${fmt(hi)} a month (${fmt(hi * n)} in deposits, ${fmt(goal - start - hi * n)} from interest).`;
  }
  const monthly = num(a.monthly ?? 0, 'monthly', { min: 0 });
  const end = grow(monthly);
  return `Starting with ${fmt(start)}, adding ${fmt(monthly)} a month at ${apr}% a year (compounded monthly) for ${n} months:\n- Ending balance: ${fmt(end)}\n- Deposits (including the start): ${fmt(start + monthly * n)}\n- Interest earned: ${fmt(end - start - monthly * n)}`;
}

function split(a) {
  const bill = num(a.amount, 'amount', { min: 0 });
  const people = Math.round(num(a.people ?? 1, 'people', { min: 1 }));
  const taxPct = num(a.tax_percent ?? 0, 'tax_percent', { min: 0 });
  const tipPct = num(a.tip_percent ?? 0, 'tip_percent', { min: 0 });
  const tax = bill * taxPct / 100;
  // Tips are usually on the pre-tax amount; tip_on_total=true tips on the bill with tax.
  const tip = (a.tip_on_total ? bill + tax : bill) * tipPct / 100;
  const total = bill + tax + tip;
  return `Bill ${fmt(bill)}${taxPct ? ` + tax ${taxPct}% ${fmt(tax)}` : ''}${tipPct ? ` + tip ${tipPct}% ${fmt(tip)} (on the ${a.tip_on_total ? 'total with tax' : 'pre-tax amount'})` : ''} = ${fmt(total)}${people > 1 ? `\n- Each of ${people} people pays ${fmt(total / people)}${tipPct ? ` (tip ${fmt(tip / people)} each)` : ''}` : ''}`;
}

function percent(a) {
  // "15% of 80" (amount + percent): it asked for from/to, which are for a percent change (2026-11-19 tool tour).
  if (a.from === undefined && a.amount !== undefined && (a.percent ?? a.rate) !== undefined) {
    const amount = num(a.amount, 'amount');
    const pct = num(a.percent ?? a.rate, 'percent');
    const part = amount * pct / 100;
    return `${pct}% of ${amount} = ${+part.toFixed(4)} (${amount} + ${pct}% = ${+(amount + part).toFixed(4)}; ${amount} - ${pct}% = ${+(amount - part).toFixed(4)}).`;
  }
  const from = num(a.from, 'from');
  const to = num(a.to, 'to');
  if (from === 0) throw new Error('from can\'t be 0 for a percent change.');
  const ch = ((to - from) / Math.abs(from)) * 100;
  return `From ${from} to ${to}: ${ch >= 0 ? 'up' : 'down'} ${Math.abs(ch).toFixed(2)}% (a difference of ${(to - from).toFixed(2)}).`;
}

const CURRENCY_NAMES = { dollar: 'USD', dollars: 'USD', 'us dollar': 'USD', 'us dollars': 'USD', usd: 'USD', $: 'USD', euro: 'EUR', euros: 'EUR', '€': 'EUR', yen: 'JPY', 'japanese yen': 'JPY', pound: 'GBP', pounds: 'GBP', 'british pound': 'GBP', sterling: 'GBP', '£': 'GBP', peso: 'MXN', pesos: 'MXN', 'mexican peso': 'MXN', 'mexican pesos': 'MXN', 'canadian dollar': 'CAD', 'canadian dollars': 'CAD', 'australian dollar': 'AUD', 'australian dollars': 'AUD', yuan: 'CNY', renminbi: 'CNY', rmb: 'CNY', rupee: 'INR', rupees: 'INR', won: 'KRW', franc: 'CHF', francs: 'CHF', 'swiss franc': 'CHF', real: 'BRL', reais: 'BRL', ruble: 'RUB', rubles: 'RUB', bitcoin: 'BTC' };
export const currencyCode = (v) => { const s = String(v || '').trim(); return CURRENCY_NAMES[s.toLowerCase()] || s.toUpperCase(); };
async function convert(a) {
  const amount = num(a.amount, 'amount');
  // Currency names as people say them ("dollars to yen" was refused, 2026-11-19 tool tour).
  const from = currencyCode(a.from);
  const to = currencyCode(a.to);
  if (!/^[A-Z]{3}$/.test(from) || !/^[A-Z]{3}$/.test(to)) throw new Error('from and to must be 3-letter currency codes, e.g. USD, EUR, JPY, GBP, MXN.');
  const res = await fetch(`https://open.er-api.com/v6/latest/${from}`, { signal: AbortSignal.timeout(20000) });
  const j = await res.json().catch(() => ({}));
  if (j.result !== 'success') throw new Error(`No exchange rate for ${from} (${j['error-type'] || res.status}).`);
  const rate = j.rates?.[to];
  if (!rate) throw new Error(`No exchange rate from ${from} to ${to}.`);
  const updated = j.time_last_update_utc ? new Date(j.time_last_update_utc).toISOString().slice(0, 10) : 'today';
  return `${fmt(amount, from)} = ${fmt(amount * rate, to)} at 1 ${from} = ${rate} ${to} (market rate from open.er-api.com, updated ${updated}). Card and exchange-counter rates are usually 1-5% worse.`;
}

// A late fee from the agreement's own rules: rent due on the 1st, late "after the 5th", $75 plus $10
// for each additional day, capped at $150. Paid on the 7th, an agent counted the 6th and 7th as two
// additional days ($95) instead of one ($85) (l2-lease, 2026-10-22). Days of the month.
export function lateFee(a) {
  const due = Number(a.due_day ?? 1), graceEnd = Number(a.late_after_day ?? due), paid = Number(a.paid_day);
  const first = Number(a.fee ?? a.late_fee ?? 0), perDay = Number(a.per_day ?? 0), cap = a.cap == null ? Infinity : Number(a.cap);
  const rent = Number(a.amount ?? 0);
  if (!Number.isFinite(paid)) throw new Error('late_fee needs paid_day (the day of the month it is paid).');
  if (paid <= graceEnd) return `Paid on day ${paid}: not late (late fees start after day ${graceEnd}). Total ${fmt(rent)}.`;
  const firstLate = graceEnd + 1;
  const daysLate = paid - firstLate + 1;
  const extraDays = daysLate - 1;
  const raw = first + perDay * extraDays;
  const fee = Math.min(raw, cap);
  return [`Due on day ${due}; late after day ${graceEnd}, so day ${firstLate} is the first late day.`,
    `Paid on day ${paid}: ${daysLate} day${daysLate > 1 ? 's' : ''} late (day ${firstLate}${daysLate > 1 ? ` to day ${paid}` : ''}), which is the first late day plus ${extraDays} additional day${extraDays === 1 ? '' : 's'}.`,
    `Late fee: ${fmt(first)}${perDay ? ` + ${extraDays} x ${fmt(perDay)}` : ''} = ${fmt(raw)}${fee < raw ? `, capped at ${fmt(cap)}` : ''}.`,
    rent ? `Total owed: ${fmt(rent)} + ${fmt(fee)} = ${fmt(rent + fee)}.` : `Late fee: ${fmt(fee)}.`].join('\n');
}

export async function moneyMath(a) {
  const action = String(a.action || '').toLowerCase();
  if (action === 'late_fee') return lateFee(a);
  if (action === 'loan') return loan(a);
  if (action === 'amortize') return formatAmortization(a);
  if (action === 'savings') return savings(a);
  if (action === 'split') return split(a);
  if (action === 'percent') return percent(a);
  if (action === 'convert') return convert(a);
  if (action === 'compare') return compareOffers(a);
  if (action === 'share') return shareItems(a);
  if (action === 'flip') return flipProfit(a);
  throw new Error('action must be loan, amortize, savings, split, percent, convert, late_fee, compare, share or flip.');
}

// 2026-11-09: amortization is a ledger, including the smaller last payment, not mental arithmetic.
// Monthly interest/payment rounded to cents; lender daily-interest/escrow rules may differ.
export function amortization(a) {
  const principal=num(a.amount,'amount',{min:0.01})-(num(a.down_payment,'down_payment',{min:0,optional:true})||0);
  if(principal<=0)throw new Error('Loan balance after down_payment must be positive.');
  const rate=num(a.rate,'rate',{min:0});if(rate>1000)throw new Error('APR must not exceed 1000%.');
  const term=a.monthly_payment==null?months(a):null;
  const monthly=term===null?num(a.monthly_payment,'monthly_payment',{min:0.01}):payment(principal,rate/1200,term);
  const extra=num(a.extra_payment??0,'extra_payment',{min:0});
  const cents=n=>Math.round((n+Number.EPSILON)*100),scheduled=cents(monthly)+cents(extra);
  if(!Number.isSafeInteger(cents(principal))||!Number.isSafeInteger(scheduled)||scheduled<=0)throw new Error('Amount/payment is outside the supported cent range.');
  const [coefficient,exponent='0']=String(rate).split('e'),[whole,fraction='']=coefficient.split('.');
  let rateNumerator=BigInt(whole+fraction),scale=fraction.length-Number(exponent);
  if(scale<0){rateNumerator*=10n**BigInt(-scale);scale=0;}
  const divisor=1200n*10n**BigInt(scale);
  let balance=cents(principal),interestTotal=0,paidTotal=0;const rows=[];
  if(balance<=0)throw new Error('Loan balance rounds to zero cents.');
  while(balance>0&&rows.length<1200) {
    const interest=Number((BigInt(balance)*rateNumerator+divisor/2n)/divisor);
    // A computed contractual term needs a cent-adjusted final payment, not a phantom extra month.
    const paid=term!==null&&rows.length+1===term?balance+interest:Math.min(balance+interest,scheduled);
    if(paid<=interest)throw new Error('Payment does not cover monthly interest: balance would not fall. Increase monthly_payment.');
    if(![balance+interest,interestTotal+interest,paidTotal+paid].every(Number.isSafeInteger))throw new Error('Schedule totals exceed the supported cent range.');
    const principalPaid=paid-interest;balance-=principalPaid;interestTotal+=interest;paidTotal+=paid;
    rows.push({month:rows.length+1,payment:paid/100,interest:interest/100,principal:principalPaid/100,balance:balance/100});
  }
  if(balance>0)throw new Error('Not paid off within 1200 months; check the inputs.');
  return {principal:cents(principal)/100,monthly:scheduled/100,interest:interestTotal/100,total:paidTotal/100,months:rows.length,rows};
}
export function formatAmortization(a) {
  const result=amortization(a),offset=Math.max(0,Math.floor(Number(a.offset)||0)),limit=Math.min(60,Math.max(1,Math.floor(Number(a.limit)||24)));
  const shown=result.rows.slice(offset,offset+limit);
  return [`Monthly amortization: balance ${fmt(result.principal)}, APR ${a.rate}%; scheduled monthly payment including extra ${fmt(result.monthly)}.`,
    `Payoff: ${result.months} months; total paid ${fmt(result.total)}; total interest ${fmt(result.interest)}.`,
    'Assumes end-of-month payments and monthly interest rounded to cents; a term-derived final payment adjusts for cent rounding. Excludes lender fees, escrow and daily-interest differences.',
    'Month | Payment | Interest | Principal | Balance',
    ...shown.map(r=>`${r.month} | ${fmt(r.payment)} | ${fmt(r.interest)} | ${fmt(r.principal)} | ${fmt(r.balance)}`),
    offset+shown.length<result.rows.length?`More rows: money action amortize with the same inputs and offset=${offset+shown.length}.`:'End of schedule.'].join('\n');
}

// compare: options priced different ways (a gym's monthly price plus a sign-up and a yearly fee, a
// phone plan with a device payment, a hotel per night plus a resort fee), each one's true total over
// the same stretch of time, cheapest first, with the cheapest, the best rated and the best value
// named. The model did this in its head and got it wrong (cheapest gym, ranked providers, store
// prices, 2026-10-18 to 10-24); here it's code.
// options: [{ name, price, per: once|day|night|week|month|year, fees: [{ name, amount, per }], rating,
// reviews, url }]; months (default 12), nights or days for per-night/per-day prices.
const PER = { once: null, day: 'days', night: 'nights', week: 'weeks', month: 'months', year: 'years' };
export function compareOffers(a) {
  const options = Array.isArray(a.options) ? a.options : [];
  if(a.records||options.some(o=>o.identity!==undefined||o.sources!==undefined||o.quantity!==undefined))return compareRecords({...a,records:a.records||options});
  if (options.length < 2) throw new Error('compare needs options: 2 or more, each { name, price, per (once, day, night, week, month or year), fees: [{ name, amount, per }], rating }.');
  const months = num(a.months ?? 12, 'months', { min: 0 });
  const nights = num(a.nights ?? a.days ?? 1, 'nights', { min: 0 });
  // How many times a price is paid over the stretch compared.
  const times = (per) => {
    // Insurance by the half year, a loan every two weeks, water by the quarter.
    const said = String(per || 'once').toLowerCase().trim().replace(/^(?:\/ ?|per |every |each )/, '');
    if (/^(?:quarter(?:ly)?|3 ?months?|three months)$/.test(said)) return Math.ceil(months / 3);
    if (/^(?:6 ?-?months?|six months|half[- ]?year(?:ly)?|semi-?annual(?:ly)?)$/.test(said)) return Math.ceil(months / 6);
    if (/^(?:bi-?weekly|2 ?-?weeks|two weeks|other week|fortnight(?:ly)?)$/.test(said)) return months * 26 / 12;
    const p = said.replace(/^(per |a |an )/, '').replace(/ly$/, '').replace(/s$/, '');
    const unit = { once: 'once', one: 'once', day: 'day', dai: 'day', night: 'night', week: 'week', month: 'month', mo: 'month', year: 'year', annual: 'year', annually: 'year', yr: 'year' }[p];
    if (!unit) throw new Error(`per must be once, day, night, week, month or year (got "${per}").`);
    return { once: 1, day: nights, night: nights, week: months * 52 / 12, month: months, year: Math.ceil(months / 12) }[unit];
  };
  // $45 over 24 months without "per month" counted as one payment of $45, without a word (found 2026-12-24).
  const open = options.filter((o) => o.per == null || o.per === '');
  if (open.length && (a.months != null || a.nights != null || a.days != null || open.length < options.length)) throw new Error(`Say how often the price of ${open.map((o, i) => o.name || `option ${i + 1}`).join(' and ')} is paid: per "month", "year", "night", or "once" for a one-time price.`);
  const rows = options.map((o, i) => {
    const name = String(o.name || `Option ${i + 1}`).trim();
    const base = num(o.price, `price of ${name}`, { min: 0 }) * times(o.per);
    const own = Object.keys(o).filter((k) => !/^(name|price|per|fees|rating|rating_scale|reviews|url|identity|quantity|sources|note|notes|currency|store|seller|condition|location|link|title|id|billing)$/i.test(k) && o[k] != null && o[k] !== '' && o[k] !== false);
    const extra = own.filter((k) => /shipping|delivery|postage|handling|tax|fee|deposit|surcharge|installation|activation|set_?up|sign_?up|insurance|tip/i.test(k) && /^\$?[\d,]+(\.\d+)?$/.test(String(o[k]).trim()) && !/percent|pct|rate/i.test(k));
    const unknown = own.filter((k) => !extra.includes(k) && /^\W*[\d,]+(\.\d+)?\W*$/.test(String(o[k]).trim()) && /shipping|deliver|tax|fee|deposit|surcharge|cost|discount|coupon|rebate|off|credit|charge|percent|total/i.test(k));
    if (unknown.length) throw new Error(`compare can't tell how to count ${unknown.map((k) => `"${k}"`).join(', ')} of ${name}: put it in fees as { name, amount, per } in dollars, or take a discount off price.`);
    const perOf = (k) => (/month/i.test(k) ? 'month' : /annual|year/i.test(k) ? 'year' : /night|resort/i.test(k) ? 'night' : /dai|per_day/i.test(k) ? 'day' : /week/i.test(k) ? 'week' : 'once');
    const fees = [...(Array.isArray(o.fees) ? o.fees : []), ...extra.filter((k) => Number(String(o[k]).replace(/[$,]/g, ''))).map((k) => ({ name: k.replace(/_/g, ' '), amount: String(o[k]).replace(/[$,]/g, ''), per: perOf(k) }))].map((f) => ({ name: String(f.name || 'fee'), total: num(f.amount, `${f.name || 'fee'} of ${name}`, { min: 0 }) * times(f.per) }));
    const rating = o.rating == null || o.rating === '' ? null : num(o.rating, `rating of ${name}`, { min: 0 });
    return { name, total: base + fees.reduce((s, f) => s + f.total, 0), base, fees, rating, reviews: Number(o.reviews) || 0, url: o.url || '' };
  }).sort((x, y) => x.total - y.total);
  const span = a.nights != null || a.days != null ? `${nights} ${a.nights != null ? 'night' : 'day'}${nights === 1 ? '' : 's'}` : `${months} month${months === 1 ? '' : 's'}`;
  const rated = rows.filter((r) => r.rating != null);
  // Ratings on a 5 or 10 point scale; "good" is 4/5 or 8/10.
  const scale = rated.some((r) => r.rating > 5) ? 10 : 5;
  const good = rated.filter((r) => r.rating >= (scale === 10 ? 8 : 4));
  const best = [...rated].sort((x, y) => y.rating - x.rating || y.reviews - x.reviews)[0];
  const lines = rows.map((r, i) => `${i + 1}. ${r.name}: ${fmt(r.total)} over ${span}${r.fees.length ? ` (${fmt(r.base)} + ${r.fees.map((f) => `${f.name} ${fmt(f.total)}`).join(' + ')})` : ''}${r.rating != null ? `, rated ${r.rating}/${scale}${r.reviews ? ` from ${r.reviews} reviews` : ''}` : ''}${r.url ? ` — ${r.url}` : ''}`);
  const gap = rows[1].total - rows[0].total;
  return ['PARTIAL comparison metadata: legacy inputs lack field sources/identity/quantity. Arithmetic below is complete for the supplied inputs; only real-world compatibility/source completeness is unverified.',
    `COUNTS: RECORDS WITH MISSING FIELDS=${options.length}`,
    'Input scopes: '+options.map(o=>`${o.name||'option'}: identity ${o.identity||'not listed'}, quantity ${o.quantity??'not listed'}, billing ${o.per||'once'}`).join('; '),`Compared over ${span}, true totals (every fee counted), cheapest first:`, ...lines, '',
    `Cheapest: ${rows[0].name} at ${fmt(rows[0].total)}, ${fmt(gap)} less than ${rows[1].name}.`,
    best ? `Best rated: ${best.name} (${best.rating}/${scale}) at ${fmt(best.total)}.` : '',
    good.length ? `Best value (cheapest rated ${scale === 10 ? '8/10' : '4/5'} or better): ${good[0].name} at ${fmt(good[0].total)}.` : rated.length ? `None is rated ${scale === 10 ? '8/10' : '4/5'} or better.` : '',
    'Use these totals as they are; they already include every fee listed.'].filter(Boolean).join('\n');
}

export function compareRecords(a) {
  const records=comparisonRecords(a.records),months=num(a.months??12,'comparison months',{min:1});
  if(!Number.isInteger(months))throw Error('Use whole comparison months; partial billing periods are not inferred.');
  const refs=new Map(),source=ref=>{const key=JSON.stringify(ref);if(!refs.has(key))refs.set(key,'S'+(refs.size+1));return refs.get(key);};
  const groups=new Map(),out=[`${records.every(r=>!r.missing.length)?'COMPLETE':'PARTIAL'} supplied-record metadata. `+'Structured offer comparison. Supplied quotes/references are not fetched or independently verified here. Unknown taxes/fees are excluded; totals below cover quoted prices only.'];
  for(const r of records) {
    out.push(`${r.id} ${r.name||r.identity||'offer'} — ${r.missing.length?'PARTIAL':'COMPLETE supplied fields'}`);
    for(const f of ['identity','quantity','period','price_basis','price','currency','intro_months','regular_price','location','rating','rating_scale','reviews'])if(r[f]!==undefined&&r[f]!==null)out.push(`  ${f}: ${r[f]}${r.refs[f]?' ['+source(r.refs[f])+']':' [source missing]'}`);
    if(r.missing.length)out.push('  Missing: '+r.missing.join(', '));
    if(!r.priceReady){out.push('  Not ranked: incomplete price/scope fields.');continue;}
    let count;if(r.period==='once')count=1;else if(r.period==='month')count=months;else if(r.period==='year')count=Math.ceil(months/12);else if(r.period==='week')count=months*52/12;else count=Number(r.period==='night'?a.nights??a.days:a.days);
    if(!Number.isFinite(count)||count<1){out.push('  Not ranked: give days/nights for the requested comparison.');continue;}
    const factor=r.price_basis==='per_unit'?r.quantity:1;
    const total=(r.period==='month'&&r.intro_months>0?r.price*Math.min(months,r.intro_months)+r.regular_price*Math.max(0,months-r.intro_months):r.price*count)*factor;
    if(!Number.isFinite(total)){out.push('  Not ranked: computed amount is outside numeric limits.');continue;}
    r.total=total;out.push(`  Quoted-price total: ${fmt(total,r.currency)}; ${r.period==='day'||r.period==='night'?count+' '+r.period+'s':months+' comparison months'}; basis ${r.price_basis}, quantity ${r.quantity}.`);
    if(!groups.has(r.key))groups.set(r.key,[]);groups.get(r.key).push(r);
  }
  if(groups.size>1)out.push('INCOMPATIBLE GROUPS: identity, quantity, period, location or currency differ. No global cheapest/best verdict; no records were merged.');
  let group=0;
  for(const rows of groups.values()) {
    group++;out.push(`Compatibility group ${group}: ${rows.map(r=>r.id).join(', ')}.`);
    if(rows.length<2){out.push('  No compatible peer; not ranked.');continue;}
    const sorted=[...rows].sort((a,b)=>a.total-b.total);out.push('  Quoted-price ranking: '+sorted.map(r=>`${r.id} ${fmt(r.total,r.currency)}`).join(' < '));
    const ratings=rows.filter(r=>['rating','rating_scale','reviews'].every(f=>r[f]!=null&&r.refs[f])&&r.rating<=r.rating_scale);
    const platforms=new Set(ratings.map(r=>r.refs.rating.url==='user'?'user':new URL(r.refs.rating.url).hostname));
    if(ratings.length===rows.length&&new Set(ratings.map(r=>r.rating_scale)).size===1&&platforms.size===1)out.push('  Rating ranking (same scale/source host; ties by review count): '+[...ratings].sort((a,b)=>b.rating-a.rating||b.reviews-a.reviews).map(r=>`${r.id} ${r.rating}/${r.rating_scale} (${r.reviews} reviews)`).join(' > '));
    else out.push('  Rating ranking unavailable: missing/incompatible rating scale, count or source platform.');
  }
  for(const [key,id] of refs) {const ref=JSON.parse(key);out.push(`${id}: ${ref.url} — "${ref.quote.slice(0,180)}${ref.quote.length>180?'…[cut]':''}"`);}
  out.splice(1,0,`COUNTS: RECORDS WITH MISSING FIELDS=${records.filter(r=>r.missing.length).length}; RECORDS NOT RANKED=${records.filter(r=>!Number.isFinite(r.total)||(groups.get(r.key)||[]).length<2).length}`);
  return out.join('\n');
}

// share: whole items (chores in minutes, shared costs, gear weight) divided between people so each
// total is as even as possible, every item going to exactly one person. The model split chores into
// pieces ("vacuuming_1", "vacuuming_2") to balance them by hand (l8-chores, 2026-10-29); here it's code.
// items: [{ name, amount }]; names (or people, a count). Biggest first to the lightest share, then
// single moves and swaps while they make the shares more even.
export function shareItems(a) {
  const items = (Array.isArray(a.items) ? a.items : []).map((it, i) => ({ name: String(it?.name || `item ${i + 1}`), amount: num(it?.amount, `the amount for ${it?.name || `item ${i + 1}`}`, { min: 0 }) }));
  if (items.length < 2) throw new Error('Give items: at least 2, each { name, amount }.');
  const names = Array.isArray(a.names) && a.names.length ? a.names.map(String) : Array.from({ length: Math.round(num(a.people, 'people (or names)', { min: 2 })) }, (_, i) => `Person ${i + 1}`);
  if (names.length < 2) throw new Error('Give at least 2 people.');
  const k = names.length;
  const who = new Array(items.length);
  const tot = new Array(k).fill(0);
  [...items.keys()].sort((x, y) => items[y].amount - items[x].amount).forEach((i) => {
    const p = tot.indexOf(Math.min(...tot));
    who[i] = p; tot[p] += items[i].amount;
  });
  const spread = (t) => t.reduce((s, x) => s + x * x, 0);
  for (let improved = true, rounds = 0; improved && rounds < 1000; rounds++) {
    improved = false;
    for (let i = 0; i < items.length && !improved; i++) {
      for (let p = 0; p < k && !improved; p++) {
        if (p === who[i]) continue;
        const t = [...tot]; t[who[i]] -= items[i].amount; t[p] += items[i].amount;
        if (spread(t) < spread(tot) - 1e-9) { tot.splice(0, k, ...t); who[i] = p; improved = true; }
      }
      for (let j = i + 1; j < items.length && !improved; j++) {
        if (who[i] === who[j]) continue;
        const d = items[i].amount - items[j].amount;
        const t = [...tot]; t[who[i]] -= d; t[who[j]] += d;
        if (spread(t) < spread(tot) - 1e-9) { tot.splice(0, k, ...t); [who[i], who[j]] = [who[j], who[i]]; improved = true; }
      }
    }
  }
  // Small cases (most chore charts and group trips): try every assignment for the most even one.
  if (k ** items.length <= 2e6) {
    const order = [...items.keys()].sort((x, y) => items[y].amount - items[x].amount);
    const t = new Array(k).fill(0), cur = new Array(items.length);
    let best = spread(tot);
    const go = (d) => {
      if (d === order.length) { const s = spread(t); if (s < best - 1e-9) { best = s; order.forEach((i) => { who[i] = cur[i]; }); tot.splice(0, k, ...t); } return; }
      const i = order[d];
      for (let p = 0; p < k; p++) {
        if (t.slice(0, p).includes(t[p])) continue; // same total as an earlier share: same outcome
        t[p] += items[i].amount; cur[i] = p;
        go(d + 1);
        t[p] -= items[i].amount;
      }
    };
    go(0);
  }
  const sum = tot.reduce((s, x) => s + x, 0);
  const show = (n) => (a.money ? fmt(n) : String(Math.round(n * 100) / 100));
  const lines = names.map((n, p) => `- ${n}: ${show(tot[p])} (${items.filter((_, i) => who[i] === p).map((it) => `${it.name} ${show(it.amount)}`).join(', ') || 'nothing'})`);
  return [`${items.length} items, total ${show(sum)}, split between ${k} people (fair share ${show(sum / k)} each); each item goes to one person:`, ...lines,
    `Most minus least: ${show(Math.max(...tot) - Math.min(...tot))}.`,
    'As rows (person, item, amount):', ...items.map((it, i) => `${names[who[i]]}, ${it.name}, ${show(it.amount)}`)].join('\n');
}

// Resale / arbitrage profit math: exact net profit, ROI, platform fees, and max buy price for a target profit.
// Preset fee rates are standard US seller schedules (override with fee_percent / fixed_fee when a category differs).
export const FLIP_PLATFORMS = {
  ebay: { name: 'eBay', pct: 13.25, fixed: 0.30, label: '13.25% + $0.30' },
  mercari: { name: 'Mercari', pct: 10, fixed: 0, label: '10%' },
  poshmark: { name: 'Poshmark', pct: 20, fixed: 0, flatUnder: 15, flatFee: 2.95, label: '20% ($2.95 flat under $15)' },
  facebook_shipped: { name: 'Facebook Marketplace (shipped)', pct: 10, fixed: 0, minFee: 0.80, label: '10% ($0.80 min)' },
  stockx: { name: 'StockX', pct: 12, fixed: 0, label: '12% (9% seller + 3% processing)' },
  local: { name: 'Local / Cash', pct: 0, fixed: 0, label: '0%' },
  cash: { name: 'Local / Cash', pct: 0, fixed: 0, label: '0%' },
};

export function flipMetrics(a = {}) {
  const buyPrice = num(a.buy_price ?? a.amount, 'buy_price', { min: 0 });
  const sellPrice = num(a.sell_price, 'sell_price', { min: 0.01 });
  const buyTaxPct = num(a.buy_tax_percent ?? 0, 'buy_tax_percent', { min: 0 });
  const buyShipping = num(a.buy_shipping ?? 0, 'buy_shipping', { min: 0 });
  const sellShipping = num(a.sell_shipping ?? 0, 'sell_shipping', { min: 0 });
  const rawPlat = String(a.platform || '').trim().toLowerCase().replace(/[\s-]+/g, '_');
  const preset = rawPlat ? FLIP_PLATFORMS[rawPlat] : null;
  if (rawPlat && !preset && a.fee_percent === undefined && a.fixed_fee === undefined) {
    throw new Error(`Unknown platform "${a.platform}". Use ${Object.keys(FLIP_PLATFORMS).filter((k) => k !== 'cash').join(', ')}, or pass fee_percent and fixed_fee.`);
  }
  // Models fill unused fields with 0 or "": those are not a custom fee, and with a platform a 0 never erases its fee.
  const given = (v) => v !== undefined && v !== null && v !== '' && !(preset && Number(v) === 0);
  const hasCustom = given(a.fee_percent) || given(a.fixed_fee);
  const feePct = hasCustom ? num(given(a.fee_percent) ? a.fee_percent : 0, 'fee_percent', { min: 0 }) : (preset ? preset.pct : 0);
  const fixedFee = hasCustom ? num(given(a.fixed_fee) ? a.fixed_fee : 0, 'fixed_fee', { min: 0 }) : (preset ? preset.fixed : 0);
  const cents = (n) => Math.round((n + Math.sign(n) * 1e-9) * 100) / 100;
  let platformFee = sellPrice * feePct / 100 + fixedFee;
  if (!hasCustom && preset?.flatUnder && sellPrice < preset.flatUnder) platformFee = preset.flatFee;
  if (!hasCustom && preset?.minFee && platformFee < preset.minFee) platformFee = preset.minFee;
  platformFee = cents(platformFee);
  const buyTax = cents(buyPrice * buyTaxPct / 100);
  const totalBuy = cents(buyPrice + buyTax + buyShipping);
  const totalSellCost = cents(platformFee + sellShipping);
  const netPayout = cents(sellPrice - totalSellCost);
  const netProfit = cents(netPayout - totalBuy);
  const roiPct = totalBuy > 0 ? (netProfit / totalBuy) * 100 : null;
  const marginPct = (netProfit / sellPrice) * 100;
  const minProfit = num(a.min_profit, 'min_profit', { min: 0, optional: true });
  const targetProfit = minProfit ?? 0;
  const maxBuyPreTax = cents(Math.max(0, (netPayout - targetProfit - buyShipping) / (1 + buyTaxPct / 100)));
  const feeLabel = hasCustom
    ? `${feePct}%${fixedFee ? ` + ${fmt(fixedFee)}` : ''}`
    : (preset ? `${preset.name} (${preset.label})` : '0% (no platform fee specified)');
  return {
    buyPrice, buyTaxPct, buyTax, buyShipping, totalBuy,
    sellPrice, sellShipping, platformFee, feeLabel, totalSellCost,
    netPayout, netProfit, roiPct, marginPct, minProfit, maxBuyPreTax,
    meetsTarget: minProfit !== undefined ? netProfit >= minProfit - 0.005 : netProfit > 0,
  };
}

// A cost the caller names in its own words is counted or refused, never dropped: "shipping": 18 was ignored and the profit shown
// $18 too high, and a comparison named the dearer offer cheapest (2026-12-24).
export function flipProfit(input) {
  const { shipping, ...a } = input || {}, had = shipping != null && shipping !== '';
  if (had && a.sell_shipping != null) throw new Error('flip: give buy_shipping and sell_shipping, not "shipping" as well.');
  if (had) a.sell_shipping = num(shipping, 'shipping', { min: 0 });
  const lost = Object.keys(a).filter((k) => /tax|fee|shipping|cost|repair|parts|postage|tip|discount/i.test(k) && !/^(fee_percent|fixed_fee|buy_tax_percent|buy_shipping|sell_shipping)$/.test(k) && a[k] != null && a[k] !== '' && Number(a[k]) !== 0);
  if (lost.length) throw new Error(`flip can't count ${lost.map((k) => `"${k}"`).join(', ')}: use buy_tax_percent, buy_shipping, sell_shipping, fee_percent or fixed_fee (add repairs or parts to buy_price).`);
  const m = flipMetrics(a);
  const lines = [
    `Flip analysis (buy ${fmt(m.buyPrice)} -> sell ${fmt(m.sellPrice)}):`,
    `- Total buy cost: ${fmt(m.totalBuy)} (${fmt(m.buyPrice)}${m.buyTaxPct ? ` + ${m.buyTaxPct}% tax ${fmt(m.buyTax)}` : ''}${m.buyShipping ? ` + ${fmt(m.buyShipping)} shipping` : ''})`,
    `- Selling costs: ${fmt(m.totalSellCost)} (platform fee ${fmt(m.platformFee)} [${m.feeLabel}]${m.sellShipping ? ` + ${fmt(m.sellShipping)} outbound shipping` : ''})`,
    `- Net payout: ${fmt(m.netPayout)}`,
    `- Net profit: ${fmt(m.netProfit)} (${m.roiPct !== null ? `${m.roiPct.toFixed(1)}% ROI on buy cost, ` : ''}${m.marginPct.toFixed(1)}% net margin on sale)`,
  ];
  if (m.minProfit !== undefined) {
    lines.push(`- Target check (>= ${fmt(m.minProfit)} net profit): ${m.meetsTarget ? 'PASS' : 'SKIP'} (max pre-tax buy price to clear ${fmt(m.minProfit)}: ${fmt(m.maxBuyPreTax)})`);
  } else {
    lines.push(`- Break-even pre-tax buy price: ${fmt(m.maxBuyPreTax)}`);
  }
  if (had) lines.push('- The shipping given was counted as sending it to the buyer; use buy_shipping for getting it to you.');
  if (!a.platform && a.fee_percent == null && a.fixed_fee == null) {
    const e = flipMetrics({ ...a, platform: 'ebay' });
    lines.push(`- NO SELLING FEE IS COUNTED: no platform was given. Sold on eBay the net profit would be ${fmt(e.netProfit)} (${e.feeLabel}). Say where it would be sold.`);
  }
  if (!m.sellShipping && !/^(local|facebook_local)$/i.test(String(a.platform || ''))) lines.push('- No shipping to the buyer is counted: right for a local pickup or when the buyer pays it, otherwise give sell_shipping.');
  return lines.join('\n');
}
