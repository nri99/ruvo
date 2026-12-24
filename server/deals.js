// deal_search: car rentals (Kayak) and flights (Google Flights) as a ready table, instead of an agent
// building the link, scrolling and reading 6,000 characters of page text, then researching fees one
// search at a time (a car-rental run took 12 minutes that way). Results are read from the page's own
// labels ("Car agency: Thrifty", "View deal for Chevrolet Spark by GotRentalCars from $144",
// "From 339 US dollars round trip total. 1 stop flight with Delta. ..."). For drivers under 25, the
// rental company's daily fee comes from the fact store (facts.js) with its source and date.
// Hotels also come from Google Hotels and cars from Turo, as second opinions. Every search records
// whether its site could be read (sitehealth.js), so a site that changes shows up the same day.
import { describeFact, factsAbout } from './facts.js';
import { checked } from './sitehealth.js';
import { googleRests, countGoogle, noteGoogleBlock } from './googlepace.js';
import { recordPrice, priceContext } from './pricehistory.js';
import { groceryDeals } from './groceries.js';
import { STATES } from './weather.js';
import { failed } from './log.js';

const FEE_TOPIC = 'car rental under-25 fee';

// ---- page readers (run inside the browser page; must be self-contained) ----------------------

function readKayakCars() {
  const items = [];
  for (const el of document.querySelectorAll('.js-result')) {
    const alts = [...el.querySelectorAll('img')].map((i) => i.alt || '');
    const vehicle = (alts.find((a) => /^Vehicle type:/i.test(a)) || '').match(/^Vehicle type:\s*(.*?)\s*-\s*(.*?)(?:\s+or similar)?$/i);
    const agency = (alts.find((a) => /^Car agency:/i.test(a)) || '').replace(/^Car agency:\s*/i, '');
    const deal = [...el.querySelectorAll('[aria-label]')].map((x) => x.getAttribute('aria-label')).find((l) => /^View deal for /i.test(l)) || '';
    const dm = deal.match(/^View deal for (.*) by (.*) from \$([\d,]+)/i);
    const lines = el.innerText.split('\n').map((s) => s.trim()).filter(Boolean);
    const others = [];
    for (let i = 0; i < lines.length - 1; i++) {
      if (/^\$[\d,]+$/.test(lines[i + 1]) && !/^\$|total|cheaper|more sites|original price|^\d/i.test(lines[i])) others.push({ site: lines[i], price: Number(lines[i + 1].replace(/[$,]/g, '')) });
    }
    const loc = lines.findIndex((t) => /^[A-Z]{3}: /.test(t));
    if (!dm && !others.length) continue;
    items.push({
      car: (vehicle ? vehicle[2] : dm?.[1] || '').replace(/^Class /, ''),
      cls: vehicle?.[1] || '',
      agency,
      provider: dm?.[2] || others[0]?.site || '',
      price: dm ? Number(dm[3].replace(/,/g, '')) : others[0].price,
      others,
      location: loc >= 0 ? [lines[loc], lines[loc + 1]].filter(Boolean).join(', ') : '',
      cancellation: lines.find((t) => /cancellation/i.test(t)) || '',
      // "This offer is 87% cheaper than the average SUV offer ($190)"
      cheaper: Number(([...el.querySelectorAll('[aria-label]')].map((x) => x.getAttribute('aria-label')).find((l) => /^This offer is \d+% cheaper/i.test(l)) || '').match(/(\d+)%/)?.[1] || 0),
    });
  }
  return { items };
}

function readGoogleFlights() {
  const seen = new Set();
  const items = [];
  for (const el of document.querySelectorAll('[aria-label]')) {
    const l = el.getAttribute('aria-label') || '';
    if (!/^From [\d,]+ US dollars/.test(l) || seen.has(l)) continue;
    seen.add(l);
    items.push(l.replace(/\s*Select flight\s*$/, '').replace(/\s+/g, ' ').trim());
  }
  const insight = (document.body.innerText.match(/Prices are currently (?:low|typical|high)[^\n]*/i) || [''])[0];
  return { items, insight };
}

function readBookingHotels() {
  const field = (el, id) => (el.querySelector(`[data-testid="${id}"]`)?.innerText || '').replace(/\s+/g, ' ').trim();
  const items = [];
  for (const el of document.querySelectorAll('[data-testid="property-card"]')) {
    // The same label is used for the per-night price and the stay total; the rate text says which is
    // which ("Per night$46 $137 Price $137" or "... Original price $182. Current price $146.").
    const rate = field(el, 'availability-rate-information');
    const total = rate.match(/Current price \$([\d,]+)/) || rate.match(/(?:^|\s)Price \$([\d,]+)/);
    const all = [...el.querySelectorAll('[data-testid="price-and-discounted-price"]')].map((x) => x.innerText);
    const price = Number((total || (all.at(-1) || '').match(/\$([\d,]+)(?!.*\$)/) || [])[1]?.replace(/,/g, '') || NaN);
    if (!Number.isFinite(price)) continue;
    const link = el.querySelector('a[data-testid="title-link"]')?.href || '';
    items.push({
      name: field(el, 'title'),
      price,
      stay: field(el, 'price-for-x-nights'),
      taxes: (rate.match(/\+\s*\$[\d,]+ taxes and (?:fees|charges)/i) || [''])[0],
      // "Scored 7.7 7.7 Good 483 reviews" (2026-10) or "7.7 Review score 483 reviews" (earlier).
      score: (() => { const t = field(el, 'review-score'); const sc = t.match(/(\d{1,2}(?:\.\d)?)/); const rv = t.match(/(?<![\d.])([\d,]+)\s+reviews?\b(?!\s*score)/i); return sc && rv ? `${sc[1]} from ${rv[1]}` : ''; })(),
      distance: field(el, 'distance'),
      room: field(el, 'recommended-units').split(/Free cancellation|No prepayment|Breakfast/)[0].trim(),
      breakfast: /breakfast included/i.test(el.innerText),
      cancel: /free cancellation/i.test(el.innerText),
      deal: field(el, 'property-card-deal'),
      link: link.split('?')[0],
    });
  }
  return { items };
}

// Booking.com's US results pages show prices without taxes and say nothing about it; the hotel's own
// page does: "Excluded: 15.63 % TAX" (Travelodge Albuquerque West, 2026-10-18), or "+US$25 taxes and
// fees", or "Included: ... % TAX".
function readBookingTax() {
  const t = document.body?.innerText || '';
  const pct = t.match(/Excluded:\s*([\d.]+)\s*%\s*(?:TAX|VAT|tax)/);
  const amount = t.match(/\+\s*US?\$\s?([\d,]+(?:\.\d\d)?)\s+taxes and (?:fees|charges)/i);
  const extra = [...t.matchAll(/Excluded:\s*US?\$\s?([\d.,]+)\s+([^\n]{0,50})/g)].map((m) => `$${m[1]} ${m[2].trim()}`);
  const included = /Included:\s*[\d.]+\s*%\s*(?:TAX|VAT)|includes taxes and (?:fees|charges)/i.test(t);
  return { items: [1], pct: pct ? Number(pct[1]) : null, amount: amount ? Number(amount[1].replace(/,/g, '')) : null, extra: [...new Set(extra)].slice(0, 2), included };
}

// Google Hotels: one "from" price per hotel across booking sites and the hotel's own site, per night
// ("Prices starting from $78, Holiday Inn Express ... DEAL 16% less than usual").
function readGoogleHotels() {
  const items = [];
  const seen = new Set();
  for (const el of document.querySelectorAll('[aria-label^="Prices starting from"]')) {
    const m = el.getAttribute('aria-label').match(/^Prices starting from \$([\d,]+),\s*(.+?)(?:\s+DEAL\s+(.*))?$/);
    if (!m || seen.has(m[2])) continue;
    seen.add(m[2]);
    let card = el;
    for (let i = 0; i < 8 && card.parentElement && !/\(\d/.test(card.innerText.slice(0, 400)); i++) card = card.parentElement;
    const t = card.innerText;
    const rating = t.match(/\n(\d\.\d)\n\(([\d.,]+K?)\)/);
    items.push({ name: m[2], price: Number(m[1].replace(/,/g, '')), deal: m[3] || '', rating: rating ? `${rating[1]} (${rating[2]} reviews)` : '', star: (t.match(/(\d)-star hotel/) || [])[1] || '' });
  }
  return { items };
}

// Turo: only the first few cards render, so the search is sorted by price. With the driver's age in
// the search, Turo's totals include its young-driver fee (the same car: $103 at 30, $183 at 22).
function readTuro() {
  const items = [];
  for (const a of document.querySelectorAll('a[href*="/car-rental/"]')) {
    const t = a.innerText;
    const tot = t.match(/\$([\d,]+)\s*total/);
    if (!tot) continue;
    const lines = t.split('\n').map((s) => s.trim()).filter(Boolean);
    // The card's text order changes; the link is stable: /car-rental/united-states/kissimmee-fl/volkswagen/passat/3740866
    const [, city = '', make = '', model = ''] = (new URL(a.href).pathname.split('/car-rental/')[1] || '').split('/');
    const title = (s) => s.split('-').map((w) => (w.length <= 3 && /^(bmw|gmc|ram|kia|vw|mini)$/i.test(w) ? w.toUpperCase() : w.charAt(0).toUpperCase() + w.slice(1))).join(' ');
    const place = city.replace(/-([a-z]{2})$/, (_, st) => `, ${st.toUpperCase()}`);
    items.push({
      car: `${title(make)} ${title(model)}`.trim(),
      year: lines.find((x) => /^(19|20)\d\d$/.test(x)) || '',
      rating: lines.find((x) => /^\d\.\d+$/.test(x)) || '',
      where: place ? `${title(place.split(',')[0])}${place.includes(',') ? `,${place.split(',')[1]}` : ''}${(lines.find((x) => /^[\d.]+ mi$/.test(x)) || '') && `, ${lines.find((x) => /^[\d.]+ mi$/.test(x))} away`}` : '',
      price: Number(tot[1].replace(/,/g, '')),
      link: a.href.split('?')[0],
    });
  }
  return { items };
}

// ---- helpers ------------------------------------------------------------------------------------

// "2027-01-23 17:00", "2027-01-23T5:00 PM", "2027-01-23" -> { date: '2027-01-23', hour: 17 }
export function parseWhen(s, defaultHour = 10) {
  const m = String(s || '').trim().match(/^(\d{4}-\d{2}-\d{2})(?:[ T]+(\d{1,2})(?::(\d{2}))?\s*([ap]\.?m\.?)?)?$/i);
  if (!m) return null;
  let hour = m[2] === undefined ? defaultHour : Number(m[2]);
  if (m[4]) hour = (hour % 12) + (/p/i.test(m[4]) ? 12 : 0);
  if (hour > 23) return null;
  return { date: m[1], hour, minute: Number(m[3] || 0) };
}
const pad = (n) => String(n).padStart(2, '0');
const money = (n) => `$${Math.round(n).toLocaleString('en-US')}`;

// { perDay: [low, high] } or { varies: true } or null, from a fee fact's wording.
export function feeFrom(fact) {
  if (!fact) return null;
  const m = fact.fact.match(/\$(\d+(?:\.\d+)?)(?:\s*(?:-|–|to)\s*\$?(\d+(?:\.\d+)?))?\s*(?:\/|per)\s*day/i);
  // 2026-11-09: "The daily young renter fee is waived for USAA members" was filed under "varies", so the
  // tool said "none of these has a checked fee" and an agent spent 12 minutes on the rental company form.
  // 2026-11-10: the stored fact was reworded to "USAA members aged 18-24 receive a waiver for the young
  // renter fee" and the waiver was missed again: every form of "waive" counts, but only next to the
  // young-driver fee itself ("an offer which often waives fees" is not this fee, and not certain).
  const text = fact.fact;
  const denied = /\b(?:not|never|no longer|cannot|can't|won't|doesn't|don't|no|often|may|might|sometimes|can|could|unless|except when|except where)\s+(?:(?:be|a|automatically|necessarily|specifically|always)\s+){0,3}waiv/i.test(text);
  // 2026-11-10: "age" inside baggage/damage is not the driver's age. A daily amount in the same
  // fact is the fallback for nonmembers; it must not hide a specifically stated membership waiver.
  const ageFee='\\b(?:young[ -](?:driver|renter)s?|under[ -]?(?:age[ -]?)?25|underage|age[ -](?:related|based))\\b';
  const aboutFee = new RegExp(ageFee+'[^.;]{0,70}\\bwaiv|\\bwaiv[^.;]{0,70}'+ageFee,'i').test(text);
  if (!denied && aboutFee) {
    const after = text.match(/\bwaived(?: entirely)?(?: (?:for|when|if|with) ([^.;(]{3,80}))/i);
    const before = text.match(/^(.{3,80}?)\s+(?:receive|get|have|qualify for|are eligible for|is eligible for)s?\s+(?:a |the |an? automatic )?(?:full )?waiver/i);
    const forWhom = text.match(/\bwaiv(?:es|er)\b[^.;]{0,60}?\bfor ((?!the\b)[^.;(]{3,80})/i);
    const condition = (after?.[1] || before?.[1] || forWhom?.[1] || '').split(/\bbook(?:ing)?\s+(?:only\s+)?(?:at|via|through|on)\b/i)[0].trim();
    return { waived: true, condition: /^(?:the )?(?:young|under.?25|underage).*fee/i.test(condition) ? '' : condition, source: fact.source || '',...(m?{otherwise:[Number(m[1]),Number(m[2]||m[1])]}:{}) };
  }
  if (m) return { perDay: [Number(m[1]), Number(m[2] || m[1])] };
  if (/includ/i.test(fact.fact) && !/not includ/i.test(fact.fact)) return { included: true };
  return { varies: true };
}

// Of several kept facts about one company's fee, the one that says most: a waiver that names who it is
// for, then an amount, then "included" or an unnamed waiver, then "varies". "otherwise" is the per-day
// amount for a driver the waiver does not cover.
export function bestFee(facts) {
  const rank = (fee) => (fee?.waived && fee.condition ? 4 : fee?.perDay ? 3 : fee?.included || fee?.waived ? 2 : fee ? 1 : 0);
  const read = (facts || []).filter(f=>!f.checked||Number.isFinite(Date.parse(f.checked))&&Date.now()-Date.parse(f.checked)<=30*86400000).map((fact) => ({ fact, fee: feeFrom(fact) })).sort((a, b) => rank(b.fee) - rank(a.fee));
  const top = read[0] || { fact: null, fee: null };
  return { ...top, otherwise: top.fee?.waived ? top.fee.otherwise||read.find((x) => x.fee?.perDay)?.fee.perDay || null : null };
}

// 2026-11-10: a conditional quote needs its entry page, not an unrelated aggregator link.
// Shared by any deal with a sourced member/coupon/booking condition; this performs no action.
export function bookingRequirement(url,condition) {
  let parsed;try{parsed=new URL(url);}catch{return '';}
  if(!/^https?:$/.test(parsed.protocol)||/\s/.test(url)||parsed.username||parsed.password)return '';
  const text=String(condition||'').replace(/[\r\n]+/g,' ').trim();
  return text?`BOOK AT: ${url} (needed for ${text})`:'';
}

// ---- searches ------------------------------------------------------------------------------------

// A young driver's cheapest car with the fee known: a rental whose fee is known (unusually low ones last),
// or Turo's own price for the age (its fee included), whichever is lower. null when there is none.
export function cheapestKnownFee(rows, turoBest, driverAge) {
  let known = rows.filter((r) => r.feeKnown).sort((a, b) => a.odd - b.odd || a.low - b.low)[0] || null;
  if (turoBest && (!known || turoBest.price < known.low)) known = { low: turoBest.price, line: `${money(turoBest.price)} total via Turo — ${turoBest.desc} (Turo's price for age ${driverAge}, young-driver fee included, before taxes)` };
  return known;
}

// The answer goes first: at the end of a long table it was missed, and an agent priced a 21-year-old's car as
// "Ace $87 + an estimated $25-30/day fee" with Turo's $202 fee-included total right there (2026-10-30).
export function youngDriverLead(known, driverAge) {
  return `FOR A DRIVER AGED ${driverAge}: the cheapest total with the young-driver fee known is ${known.line.replace(/^\d+\.\s*/, '')}. ${known.waived ? 'This is the answer when the waiver condition applies to the driver (say the condition); the listing price is already read, so do not fill in the rental company booking form to re-price it. Tell the user to book through the waiver\'s own offer page (not the booking site), that its price can differ from this listing, and that booked on the booking site the under-25 fee applies. ' : ''}Lower prices below leave out a fee only the counter knows: give them as "plus the young-driver fee at the counter", never with an estimated fee.${known.bookAt?'\n'+known.bookAt:''}`;
}

export async function carDeals(browser, { where: whereArg, from: fromArg, location, pickup, dropoff, driver_age: driverAge }) {
  const where = whereArg || fromArg || location; // flight searches use "from", and agents carry it over
  const from = parseWhen(pickup, 10);
  const to = parseWhen(dropoff, 10);
  if (!where || !from || !to) throw new Error('Give where (airport code like ABQ, or a city), pickup and dropoff as "YYYY-MM-DD HH:MM" (24-hour).');
  const url = `https://www.kayak.com/cars/${encodeURIComponent(String(where).trim())}/${from.date}-${pad(from.hour)}h/${to.date}-${pad(to.hour)}h?sort=price_a`;
  // Turo (cars from local owners, not on Kayak) is read at the same time as a second opinion; a
  // failure there only drops its lines.
  const turo = turoCars(browser, { where, from, to, driverAge }).catch(() => null);
  const res = await browser.extract(url, readKayakCars, null, { scroll: true }).catch((e) => ({ items: [], error: e.message }));
  checked('kayak-cars', res.items.length > 0, res.error);
  if (!res.items.length) {
    const t = await turo;
    return `No car results could be read from Kayak (${url})${res.error ? `: ${res.error}` : ''}.${t ? `\n\n${t.text}` : ' Open it with browser_open to see what the page shows.'}`;
  }
  const hours = (new Date(`${to.date}T${pad(to.hour)}:00`) - new Date(`${from.date}T${pad(from.hour)}:00`)) / 3600000;
  const days = Math.max(1, Math.ceil(hours / 24));
  const young = Number(driverAge) > 0 && Number(driverAge) < 25;
  const usedFacts = new Map();
  const median = res.items.map((r) => r.price).sort((a, b) => a - b)[Math.floor(res.items.length / 2)];
  const all = res.items.sort((a, b) => a.price - b.price).slice(0, 40).map((r, i) => {
    let feeText = '';
    let feeKnown = !young;
    let low = r.price;
    let high = r.price;
    let waivedRow = false;
    let bookAt = '';
    if (young && /turo/i.test(`${r.agency} ${r.provider}`)) {
      // Kayak's Turo prices are for drivers 25+: an ABQ Corolla was $148 there and $186 on Turo for
      // a 23-year-old. Turo's own price for the age (below) is the one with the fee.
      feeText = ' (Kayak shows Turo prices for drivers 25+; Turo\'s own price for this age is in the Turo section below)';
    } else if (young) {
      const { fact, fee, otherwise } = bestFee(factsAbout(r.agency, FEE_TOPIC));
      if (fact) usedFacts.set(r.agency, fact);
      if (fee?.perDay) {
        low += fee.perDay[0] * days; high += fee.perDay[1] * days;
        feeKnown = true;
        feeText = ` + under-25 fee ${money(fee.perDay[0])}${fee.perDay[1] !== fee.perDay[0] ? `-${money(fee.perDay[1])}` : ''}/day x ${days} = about ${money(low)}${high !== low ? `-${money(high)}` : ''} total`;
      } else if (fee?.waived) {
        // Conditional: true only for a driver who meets the condition and books the way the source says.
        feeKnown = true; waivedRow = true;
        // A policy citation alone is not a booking destination; require an explicit booking condition.
        const booking=/\bbook(?:ing)?\s+(?:(?:only|directly)\s+)?(?:at|via|through|on)\s+/i.test(fact.fact);
        const entry=booking?(fact.fact.match(/\bbook(?:ing)?\s+(?:(?:only|directly)\s+)?(?:at|via|through|on)\s+(?:[^.\n;]{0,70}?\s+)?(https?:\/\/[^\s<>]+)/i)?.[1]?.replace(/[.,;]+$/,'')||fee.source):'';
        bookAt=bookingRequirement(entry,`${r.agency}: under-25 fee waiver${fee.condition?' for '+fee.condition:''}`);
        // 2026-11-12: "booked the way <page> says" was read as "this Kayak price includes the waiver, book on
        // Kayak". A member waiver comes only with a booking made through the program, never through Kayak.
        feeText = ` (under-25 fee WAIVED ${fee.condition ? `for ${fee.condition}` : 'under the stated condition'}: no fee to add if that applies to the driver and the car is booked the way ${fee.source || 'the rental company page'} says, NOT on Kayak or another booking site, where the under-25 fee still applies; the rate through that offer can differ from this Kayak price, so never say this price includes the waiver${otherwise ? `; otherwise the fee is ${money(otherwise[0])}${otherwise[1] !== otherwise[0] ? `-${money(otherwise[1])}` : ''}/day` : ''})`;
      } else if (fee?.included) {
        feeText = ' (under-25 fee included in this price)';
        feeKnown = true;
      } else {
        feeText = ` + ${r.agency || 'agency'} under-25 fee (${fee?.varies ? 'varies by location' : 'not known yet'}: check before booking)`;
      }
    }
    const others = r.others.filter((o) => o.site !== r.provider).slice(0, 3).map((o) => `${o.site} ${money(o.price)}`).join(', ');
    // A price far below the rest (an MCO search showed $23 for 3 days, "87% cheaper than average")
    // usually means big counter fees, deposits or a far-off lot: say so, and check before trusting it.
    const odd = r.cheaper >= 70 || r.price < 0.4 * median ? ` [UNUSUALLY LOW${r.cheaper ? ` (${r.cheaper}% below average)` : ''}: confirm the final total on the booking page, and the company's reviews and counter fees, before calling it the best deal]` : '';
    return { low, feeKnown, waived: waivedRow, bookAt, odd: !!odd, line: `${i + 1}. ${money(r.price)} total via ${r.provider || '?'} — ${r.car}${r.cls && r.cls !== r.car ? ` (${r.cls})` : ''}, rental company ${r.agency || 'not shown'}${r.location ? `, ${r.location}` : ''}${r.cancellation ? `, ${r.cancellation}` : ''}${others ? `; also ${others}` : ''}${feeText}${odd}` };
  });
  const rows = all.slice(0, 12);
  const normal = all.filter((r) => !r.odd);
  const out = [
    `Car rentals at ${where}, ${from.date} ${pad(from.hour)}:00 to ${to.date} ${pad(to.hour)}:00 (${days} rental day${days > 1 ? 's' : ''}), cheapest first, read from Kayak at ${new Date().toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}.`,
    `COUNTS: CAR OFFERS NOT SHOWN=${Math.max(0,res.items.length-rows.length)}; TIME FIELDS ROUNDED=${Number(!!from.minute)+Number(!!to.minute)}`,
    `SCOPE: ${where}; ${from.date} to ${to.date}`,
    `Book or see all results: ${url}`,
    (from.minute || to.minute) ? 'Note: Kayak searches whole hours, so minutes were dropped.' : '',
    'Prices are Kayak\'s totals for the whole rental, before any under-25 fee. The rental company is who hands over the car (and charges age fees); the booking site is who takes the booking.',
    '',
    ...rows.map((r) => r.line),
    ...(normal.length && !rows.some((r) => !r.odd) ? ['', `Cheapest that isn't unusually low: ${normal[0].line.replace(/^\d+\.\s*/, '')}`] : []),
  ].filter((l) => l !== null);
  const t = await turo;
  if (young) {
    const known = cheapestKnownFee(all, t?.best, driverAge);
    out.push('', `Driver age ${driverAge}: under-25 fees from the rental companies' policies (each with its source):`);
    for (const f of usedFacts.values()) out.push(describeFact(f));
    const missing = [...new Set(res.items.map((r) => r.agency).filter((a) => a && !usedFacts.has(a) && !/turo/i.test(a)))];
    // This used to say "Look these up (web_search ...)", which sent agents on 4-8 minute fee hunts
    // that the travel playbook and l7-car-young say not to make; most companies only state the fee
    // at the counter anyway.
    if (missing.length) out.push(`No checked under-25 fee for: ${missing.join(', ')}. Their fee is added at the counter and varies by location: give their price as "plus the young-driver fee at the counter". Don't research it on other sites.`);
    if (known) out.unshift(youngDriverLead(known, driverAge), '');
    out.push(known ? `Cheapest with a known under-25 fee: ${known.line.replace(/^\d+\.\s*/, '')}` : 'None of these has a checked under-25 fee, so answer with the cheapest price plus "a young-driver fee at the counter" (and Turo, if listed, as the price with the fee included). Don\'t research fees on other sites.');
  }
  if (t) out.push('', t.text);
  const key = `car ${String(where).trim().toUpperCase()} ${from.date}..${to.date}${young ? ` age ${driverAge}` : ''}`;
  const best = Math.min(...(normal.length ? normal : all).map((r) => r.low));
  recordPrice(key, best, 'Kayak');
  out.push('', priceContext(key, best));
  // 2026-11-15 real-car-rental: the answer gave prices and links but never the dates they were for, so the user
  // couldn't see that the search matched the trip before booking.
  out.push(`Say in your answer which pickup and return these prices are for: ${String(pickup).trim()} to ${String(dropoff).trim()}.`);
  return out.filter(Boolean).join('\n');
}

async function turoCars(browser, { where, from, to, driverAge }) {
  const place = /^[A-Z]{3}$/i.test(String(where).trim()) ? `${String(where).trim().toUpperCase()} airport` : String(where).trim();
  const us = (d) => d.replace(/^(\d{4})-(\d\d)-(\d\d)$/, '$2/$3/$1');
  const age = Number(driverAge) > 0 ? Number(driverAge) : 30;
  const url = `https://turo.com/us/en/search?location=${encodeURIComponent(place)}&startDate=${encodeURIComponent(us(from.date))}&endDate=${encodeURIComponent(us(to.date))}&startTime=${pad(from.hour)}%3A00&endTime=${pad(to.hour)}%3A00&age=${age}&sortType=PRICE_LOW`;
  let res = await browser.extract(url, readTuro, null, { waitMs: 15000 }).catch((e) => ({ items: [], error: e.message }));
  // Turo sometimes renders no cars on the first load (it worked, failed, then worked within 20
  // minutes on 2026-10-17); one more try with a longer wait, since for young drivers it's often
  // the only price with a known fee.
  if (!res.items.length) res = await browser.extract(url, readTuro, null, { waitMs: 25000 }).catch((e) => ({ items: [], error: e.message }));
  checked('turo', res.items.length > 0, res.error);
  if (!res.items.length) return null;
  const c0 = res.items[0];
  const best = { price: c0.price, desc: `${c0.year ? `${c0.year} ` : ''}${c0.car}${c0.where ? `, ${c0.where}` : ''} — ${c0.link}` };
  return { best: age < 25 ? best : null, text: [`Turo (cars from local owners, not on Kayak), cheapest first${Number(driverAge) > 0 ? `, for a driver aged ${age}` : ''}: totals before taxes${age < 25 ? ', including Turo\'s young-driver fee (Turo adds it when the age is in the search)' : ''}; pick-up is at the owner's location unless delivery is chosen. See all: ${url}`,
    ...res.items.slice(0, 4).map((c) => `- ${money(c.price)} total — ${c.year ? `${c.year} ` : ''}${c.car}${c.rating ? `, rated ${c.rating}` : ''}${c.where ? `, ${c.where}` : ''} — ${c.link}`)].join('\n') };
}

export async function flightDeals(browser, { from, to, depart, return: ret, travelers }) {
  const n = Math.max(1, Math.round(Number(travelers) || 1));
  if (!from || !to || !/^\d{4}-\d{2}-\d{2}$/.test(String(depart || ''))) throw new Error('Give from and to (airport codes or cities) and depart as YYYY-MM-DD (plus return for a round trip).');
  const q = `flights from ${from} to ${to} on ${depart}${ret ? ` returning ${ret}` : ''}`;
  const url = `https://www.google.com/travel/flights?q=${encodeURIComponent(q)}`;
  const kayak = `https://www.kayak.com/flights/${from}-${to}/${depart}${ret ? `/${ret}` : ''}?sort=price_a`;
  const rest = googleRests();
  if (rest) return `Not searched: ${rest}. For this one trip use Kayak instead with browser_open: ${kayak}`;
  countGoogle();
  const res = await browser.extract(url, readGoogleFlights, null, {}).catch((e) => ({ items: [], error: e.message }));
  checked('google-flights', res.items.length > 0, res.error);
  if (!res.items.length && noteGoogleBlock(res.error)) return `Not searched: ${googleRests()}. For this one trip use Kayak instead with browser_open: ${kayak}`;
  if (!res.items.length) return `No flights could be read from Google Flights (${url})${res.error ? `: ${res.error}` : ''}. Try Kayak instead with browser_open: ${kayak}`;
  const rows = res.items.map((l) => {
    const price = Number(l.match(/^From ([\d,]+) US dollars/)[1].replace(/,/g, ''));
    const kind = /round trip/i.test(l) ? 'round trip' : 'one way';
    const stops = (l.match(/(Nonstop|\d+ stops?) flight/i) || [])[1] || '';
    const airline = (l.match(/flight with ([^.]+)\./i) || [])[1] || '';
    const leaves = l.match(/Leaves (.+?) at ([\d:]+ [AP]M) on (\w+, \w+ \d+)/i);
    const arrives = l.match(/arrives at (.+?) at ([\d:]+ [AP]M) on (\w+, \w+ \d+)/i);
    const duration = (l.match(/Total duration ([^.]+)\./i) || [])[1] || '';
    const layovers = [...l.matchAll(/is a (.+?) layover at (.+?)(?: in ([^.]+))?\./gi)].map((m) => `${m[1]} in ${m[3] || m[2]}`).join('; ');
    const bags = (l.match(/(\d+ carry-on bags? included)/i) || [])[1] || '';
    return { price, text: `${money(price)} ${kind} — ${airline}, ${stops}${leaves ? `, leaves ${leaves[2]} ${leaves[3]}` : ''}${arrives ? `, arrives ${arrives[2]}${arrives[3] !== leaves?.[3] ? ` ${arrives[3]}` : ''}` : ''}${duration ? `, ${duration}` : ''}${layovers ? `, layover ${layovers}` : ''}${bags ? `, ${bags}` : ''}` };
  }).sort((a, b) => a.price - b.price).slice(0, 12);
  const key = `flight ${String(from).trim().toUpperCase()}-${String(to).trim().toUpperCase()} ${depart}${ret ? `..${ret}` : ''}`;
  recordPrice(key, rows[0].price, 'Google Flights');
  return [
    flightHeader({ from, to, depart, ret, n }),
    `Book or see all results: ${url}`,
    res.insight ? `Google's price insight: ${res.insight}` : '',
    '',
    // Prices are per person (the search is for 1 adult); with more travelers each line shows the total.
    ...rows.map((r, i) => `${i + 1}. ${r.text}${n > 1 ? ` — for ${n} travelers: ${money(r.price * n)} total` : ''}`),
    n > 1 ? `Prices are per person; totals for ${n} assume the same fare for every seat (when only one seat is left at a price, the rest cost more, as the booking page will show).` : '',
  ].filter((l, i) => l || i === 3).concat(ret ? ['', RETURN_TIMES] : [], '', priceContext(key, rows[0].price)).join('\n');
}
// The search is read per person; for a group the header says so and names the group (2026-11-20: a 2-traveler search's
// header said "1 adult" while each line gave the total for 2, a contradiction a small model can quote the wrong way).
export function flightHeader({ from, to, depart, ret, n = 1, now = new Date() }) {
  const who = n > 1 ? `${n} travelers (each fare is per person; the total for all ${n} follows it)` : '1 adult';
  return `Flights ${from} to ${to}, ${depart}${ret ? ` returning ${ret}` : ' one way'}, ${who}, cheapest first, read from Google Flights at ${now.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}. Prices include required taxes and fees; bag fees may apply.`;
}
// Google Flights lists a round trip's outbound flights; the return flights show once one is chosen.
// goal-6 asked the user which return they wanted and ended with no times and no link.
export const RETURN_TIMES = 'The times above are the outbound flights; Google Flights shows the return flights after one is picked on the link above. Give the outbound times with the link, and say the return is chosen there (don\'t ask the user to pick first).';
// For a request that goes on to the booking page ("go to the booking page for it", "the last step"): the
// table is where to start, not the answer.
export const BOOKING_STEP = 'The user asked you to go on to the booking page, so this table is not the answer yet. Open the link above with browser_open, click the cheapest outbound flight, then the cheapest return flight, then the booking option (picking flights books nothing), until the page shows where to book. Ruvo asks the user before anything that books or pays. Don\'t offer to open it: do it.';
export const wantsBookingStep = (request) => /\b(go|get|take it|continue|proceed)\b[^.?!\n]{0,30}\b(booking|checkout|check-out|reservation) (page|step|screen)\b|\b(last|final) step\b|\bup to (the )?(booking|purchase|payment)\b/i.test(String(request || ''));

// Web search (Startpage, through the agent's browser) for what Booking.com's list doesn't show: the
// user asked for a more comprehensive hotel search (2026-10-22).
//   - each top pick's own brand page (choicehotels.com, wyndhamhotels.com, extendedstayamerica.com...),
//     where booking direct often has member rates or price matching
//   - hotels in the area that Booking.com doesn't list ("El Verde Inn", a boutique inn in Rio Rancho)
// Job boards too: "Now Hiring" (indeed.com hotel jobs) was listed as a hotel in Rio Rancho (2026-11-19 tool tour).
const LISTING_SITES = /booking\.com|tripadvisor|expedia|hotels\.com|trivago|kayak|priceline|agoda|orbitz|travelocity|hotwire|google\.|youtube|rome2rio|yelp|facebook|instagram|wikipedia|reddit|visit[a-z]*\.(org|com)|\.gov\b|h-rez\.com|hotels-[a-z]+\.com|cvent|groupon|airbnb|vrbo|momondo|snaptravel|reservations\.com|indeed\.|glassdoor|ziprecruiter|linkedin|monster\.com|simplyhired|careerbuilder|snagajob|hcareers|\/jobs?\b|\/careers?\b/i;
const BRAND_SITES = /choicehotels\.com|wyndhamhotels\.com|ihg\.com|marriott\.com|hilton\.com|hyatt\.com|bestwestern\.com|redroof\.com|motel6\.com|extendedstayamerica\.com|sonesta\.com|radissonhotels\.com|omnihotels\.com|druryhotels\.com|lq\.com|laquinta|staybridge|candlewood|woodspring|hawthorn|my6\.com|studio6/i;
const LODGE_WORD = /\b(inn|hotel|suites?|lodge|motel|resort|b&b|bed and breakfast|casita|studios?|stay)\b/i;
const nameWords = (s) => String(s).toLowerCase().replace(/&/g, ' and ').replace(/[^a-z0-9 ]/g, ' ').split(/\s+/).filter((w) => w.length >= 3 && !['the', 'and', 'hotel', 'hotels', 'inn', 'suites', 'suite', 'by', 'near', 'new', 'mexico'].includes(w));
const sameHotel = (a, b) => { const x = nameWords(a); const y = new Set(nameWords(b)); return x.length > 0 && x.filter((w) => y.has(w)).length >= Math.min(2, x.length); };
// The hotel's own site among a search's results: a brand's site, or a site named like the hotel.
// The best match wins, not the first: "Extended Stay America ... Rio Rancho Blvd" got the brand's
// other Rio Rancho hotel. Every distinctive word of the hotel's name counts, in its title or address.
export function directLink(name, results) {
  const words = nameWords(name);
  const score = (r) => { const hay = `${r.title} ${decodeURIComponent(r.url).replace(/[-_/.]/g, ' ')}`.toLowerCase(); return words.filter((w) => hay.includes(w)).length; };
  // A branch word in the name (Blvd, North, Downtown, Airport...) must be in the page too: with only the
  // brand's other Rio Rancho hotel in the results, "Rio Rancho Blvd" still got that page. No link is
  // better than another branch's.
  const BRANCH = /^(north|south|east|west|northeast|northwest|southeast|southwest|downtown|uptown|midtown|airport|blvd|boulevard|avenue|ave|street|road|central|valley|plaza|park|university|i25|i40|i10|historic)$/;
  const branch = words.filter((w) => BRANCH.test(w));
  const hayOf = (r) => `${r.title} ${decodeURIComponent(r.url).replace(/[-_/.]/g, ' ')}`.toLowerCase();
  const brand = (results || []).filter((r) => BRAND_SITES.test(r.url) && sameHotel(name, hayOf(r)) && branch.every((w) => hayOf(r).includes(w))).sort((a, b) => score(b) - score(a))[0];
  const own = brand || (results || []).find((r) => !LISTING_SITES.test(r.url) && words.slice(0, 2).every((w) => decodeURIComponent(r.url).toLowerCase().replace(/[-_]/g, '').includes(w)) && branch.every((w) => hayOf(r).includes(w)));
  return own?.url || '';
}
// Hotels a web search found that aren't in the lists already read: their own pages, not listing sites.
// The place's own words don't make two names the same ("Boutique Hotel by Rio Rancho, NM" is El
// Verde Inn, not every Rio Rancho hotel); a title that is only place words is named by its site.
export function otherHotels(results, known, where = '') {
  const place = new Set(nameWords(where));
  const distinct = (s) => nameWords(s).filter((w) => !place.has(w) && !['boutique', 'lodging', 'golf', 'course', 'welcome', 'official', 'site', 'rooms'].includes(w));
  const alike = (a, b) => { const x = distinct(a); const y = new Set(distinct(b)); return x.length > 0 && x.filter((w) => y.has(w)).length >= Math.min(2, x.length); };
  const out = [];
  for (const r of results || []) {
    // Lists of hotels aren't a hotel: "Albuquerque, NM Extended Stay Hotels" is the brand's city page.
    if (LISTING_SITES.test(r.url) || BRAND_SITES.test(r.url) && /\/locations?\/|find-hotels|\/search/i.test(r.url) || !LODGE_WORD.test(r.title) || /\b(hotels|motels|inns|resorts|lodging options|best|top \d+|browse|deals|cheap|now hiring|hiring|jobs?|careers?|employment)\b/i.test(r.title)) continue;
    let name = r.title.replace(/\s*[|:–—]\s.*$/, '').trim();
    const site = (r.url.match(/^https?:\/\/(?:www\.)?([^/]+)/) || [])[1] || '';
    if (!distinct(name).length) name = `${name} (${site})`;
    const key = `${name} ${site.replace(/\.(com|net|org)$/, '')}`;
    if (known.some((k) => alike(key, k) || alike(k, key)) || out.some((o) => alike(key, o.name) || o.url.includes(site))) continue;
    out.push({ name, url: r.url });
  }
  return out.slice(0, 5);
}
async function webHotels(browser, where, picks, known) {
  if (!browser?.searchStartpage) return '';
  const area = browser.searchStartpage(`hotels in ${where}`).catch(failed('deals:hotel-area-search', []));
  const direct = await Promise.all(picks.map(async (h) => ({ h, url: directLink(h.name, await browser.searchStartpage(`${h.name} official site`).catch(() => [])) })));
  const others = otherHotels(await area, known, where);
  const lines = [];
  const withLink = direct.filter((d) => d.url);
  if (withLink.length) lines.push('Book direct (the hotel\'s own site, found by web search; often member rates or price matching, so compare):', ...withLink.map((d) => `- ${d.h.name}: ${d.url}`));
  if (others.length) lines.push(`${lines.length ? '\n' : ''}Also in ${where}, not in the lists above (found by web search; no price read, check their site):`, ...others.map((o) => `- ${o.name}: ${o.url}`));
  return lines.join('\n');
}

// A hotel line's price: the total with tax first (see hotelDeals).
export function hotelPriceText(h, areaTax = 0) {
  if (h.taxTotal) return `${money(h.taxTotal)} total with tax (${money(h.price)} before tax, hotel page)`;
  if (h.taxes || /taxes included/.test(h.withTax || '')) return `${money(h.price)} total (taxes included)`;
  if (areaTax) return `about ${money(h.price * (1 + areaTax / 100))} with tax, estimated at ${areaTax}% (${money(h.price)} before tax)`;
  return `${money(h.price)} before tax`;
}
// A US place as Booking.com knows it: "Rio Rancho, NM" sent it to its home page with
// errorc_searchstring_not_found and no hotels (act-7, 2026-11-01); "Rio Rancho, New Mexico, United
// States" finds them. Other places are left as written.
export function bookingPlace(where) {
  const w = String(where || '').trim();
  const m = w.match(/^(.+?),\s*([A-Za-z .]+?)(?:,\s*(?:USA?|United States(?: of America)?))?\.?$/i);
  if (!m) return w;
  const st = m[2].trim();
  const name = STATES[st.toUpperCase()] || Object.values(STATES).find((s) => s.toLowerCase() === st.toLowerCase());
  return name && name !== STATES.DC ? `${m[1].trim()}, ${name}, United States` : w;
}
export async function hotelDeals(browser, { where: whereArg, city, location, checkin, checkout, adults = 2, rooms = 1, min_rating: minRating, quick = false }) {
  const where = whereArg || city || location; // agents pass "city" too (l3-drive-or-fly, 2026-12-18)
  const iso = /^\d{4}-\d{2}-\d{2}$/;
  if (!where || !iso.test(String(checkin || '')) || !iso.test(String(checkout || ''))) throw new Error('Give where (a city or area) and checkin and checkout as YYYY-MM-DD.');
  const n = Math.max(1, Number(adults) || 2);
  const r = Math.max(1, Number(rooms) || 1);
  const url = `https://www.booking.com/searchresults.html?ss=${encodeURIComponent(bookingPlace(where))}&checkin=${checkin}&checkout=${checkout}&group_adults=${n}&no_rooms=${r}&group_children=0&order=price${Number(minRating) > 0 ? `&nflt=review_score%3D${Math.min(90, Math.round(Number(minRating) * 10))}` : ''}`;
  const nights = Math.round((new Date(checkout) - new Date(checkin)) / 86400000);
  // quick: Booking.com only, for pricing several places in one call (kind "trip").
  const google = quick ? Promise.resolve('') : googleHotels(browser, { where, checkin, checkout, nights }).catch(failed('deals:google-hotels', ''));
  const res = await browser.extract(url, readBookingHotels, null, { scroll: true }).catch((e) => ({ items: [], error: e.message }));
  checked('booking-hotels', res.items.length > 0, res.error);
  if (!res.items.length) {
    const g = await google;
    return `No hotel results could be read from Booking.com (${url})${res.error ? `: ${res.error}` : ''}.${g ? `\n\n${g}` : ' Open it with browser_open to see what the page shows.'}`;
  }
  // Scores with their scale and Booking's own words: "rated 4.2 from 849 reviews" read as good to an
  // agent asked for good reviews (it is 4.2 out of 10), and the self-check then struck its warning.
  const scoreOf = (h) => Number(String(h.score || '').split(' ')[0]) || 0;
  const rated = (h) => {
    const sc = scoreOf(h);
    if (!sc) return 'no review score yet';
    const label = sc >= 9 ? 'wonderful' : sc >= 8 ? 'very good' : sc >= 7 ? 'good' : sc >= 6 ? 'pleasant' : 'poor';
    return `rated ${sc}/10 (${label}) from ${String(h.score).split(' from ')[1] || '?'} reviews`;
  };
  const line = (h, i) => {
    const bits = [
      rated(h),
      h.distance,
      h.room,
      h.breakfast ? 'breakfast included' : '',
      h.cancel ? 'free cancellation' : '',
      h.deal,
      h.taxes,
      h.withTax,
    ].filter(Boolean).join(', ');
    return `${i + 1}. ${priceText(h)} for ${h.stay || `${nights} nights`} (about ${money(h.price / Math.max(1, nights))}/night before tax) — ${h.name}${bits ? `: ${bits}` : ''}${h.link ? ` — ${h.link}?checkin=${checkin}&checkout=${checkout}&group_adults=${n}&no_rooms=${r}` : ''}`;
  };
  // The total with tax leads each line: "$137 for 3 nights ... about $158 with its 15.63% tax" was
  // quoted as "$137 total with tax" (2026-10-22). Checked on the hotel page: that total; otherwise an
  // estimate at the tax rate the area's checked hotel pages showed, said to be one.
  const priceText = (h) => hotelPriceText(h, areaTax);
  let areaTax = 0;
  const sorted = res.items.sort((a, b) => a.price - b.price);
  const goodIdx = sorted.findIndex((h) => scoreOf(h) >= 7);
  // The real total for the picks the user is likely to book: the cheapest, and the cheapest rated good.
  for (const h of [...new Set([sorted[0], sorted[goodIdx]].filter(Boolean))]) {
    if (!h.link || h.taxes) continue;
    const tax = await browser.extract(`${h.link}?checkin=${checkin}&checkout=${checkout}&group_adults=${n}&no_rooms=${r}&group_children=0`, readBookingTax, null, { waitMs: 8000 }).catch(() => null);
    if (tax?.pct) { h.taxTotal = h.price * (1 + tax.pct / 100); areaTax ||= tax.pct; h.withTax = tax.extra.length ? `plus ${tax.extra.join(', ')}` : ''; }
    else if (tax?.amount) { h.taxTotal = h.price + tax.amount; h.withTax = 'taxes and fees from the hotel page'; }
    else if (tax?.included) h.withTax = 'taxes included (hotel page)';
  }
  const rows = sorted.slice(0, 12).map(line);
  const g = await google;
  // The cheapest stay and the three cheapest rated good: their own sites; and hotels nobody listed.
  const picks = [...new Set([sorted[0], ...sorted.filter((h) => scoreOf(h) >= 7).slice(0, 3)].filter(Boolean))];
  const known = [...sorted.map((h) => h.name), ...String(g || '').split('\n').map((l) => (l.match(/— ([^,]+)/) || [])[1]).filter(Boolean)];
  const web = quick ? '' : await webHotels(browser, String(where).trim(), picks, known).catch(failed('deals:web-hotels', ''));
  const key = `hotel ${String(where).trim().toLowerCase()} ${checkin}..${checkout} ${n}a${r}r`;
  const best = Math.min(...res.items.map((h) => h.price));
  recordPrice(key, best, 'Booking.com');
  return [
    `Hotels in ${where}, ${checkin} to ${checkout} (${nights} night${nights > 1 ? 's' : ''}), ${n} adult${n > 1 ? 's' : ''}, ${r} room${r > 1 ? 's' : ''}, cheapest first, read from Booking.com at ${new Date().toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}.`,
    `COUNTS: HOTEL OFFERS NOT SHOWN=${Math.max(0,sorted.length-rows.length)}`,
    `SCOPE: ${where}; ${checkin} to ${checkout}`,
    `See all results: ${url}`,
    ...[farFromPlace(where, sorted, `${g || ''}\n${web || ''}`)].filter(Boolean),
    `Each line leads with the whole stay's total with tax: from the hotel page for the cheapest and the cheapest well-rated stay, otherwise ${areaTax ? `estimated at the ${areaTax}% those pages showed` : 'not known (Booking.com\'s results leave out US hotel taxes, often 10-17%)'}. Quote that total, and say "estimated" where the line does.`,
    '',
    ...rows,
    '',
    goodIdx >= 0 ? `Cheapest rated 7/10 or better (Booking.com's "good"): ${line(sorted[goodIdx], goodIdx).replace(/^\d+\.\s*/, '')}` : 'None of these is rated 7/10 or better.',
    ...(g ? ['', g] : []),
    ...(web ? ['', web] : []),
    '',
    priceContext(key, best),
  ].join('\n');
}

// Google Hotels compares booking sites and hotels' own sites, so it often finds a hotel cheaper than
// Booking.com or one Booking.com doesn't list. Its prices are per night and may leave out taxes.
export async function googleHotels(browser, { where, checkin, checkout, nights }) {
  const url = `https://www.google.com/travel/search?q=${encodeURIComponent(`hotels in ${String(where).trim()} ${checkin} to ${checkout}`)}`;
  const res = await browser.extract(url, readGoogleHotels, null, { scroll: true, waitMs: 15000 }).catch((e) => ({ items: [], error: e.message }));
  checked('google-hotels', res.items.length > 0, res.error);
  if (!res.items.length) return '';
  const stars = (h) => Number(String(h.rating).split(' ')[0]) || 0;
  const good = res.items.filter((h) => stars(h) >= 4).sort((a, b) => a.price - b.price)[0];
  return [`Google Hotels (compares booking sites and hotels' own sites), cheapest first: "from" prices per night, which may leave out taxes and fees; open the hotel there to see each site's total. See all: ${url}`,
    ...res.items.sort((a, b) => a.price - b.price).slice(0, 6).map((h) => `- ${money(h.price)}/night (about ${money(h.price * Math.max(1, nights))} for ${nights} night${nights > 1 ? 's' : ''} before taxes) — ${h.name}${h.star ? `, ${h.star}-star` : ''}${h.rating ? `, guest rating ${h.rating.replace(' (', '/5 (')}` : ''}${h.deal ? `, ${h.deal}` : ''}`),
    good ? `Cheapest on Google Hotels rated 4/5 or better: ${money(good.price)}/night — ${good.name}, guest rating ${good.rating.replace(' (', '/5 (')}` : ''].filter(Boolean).join('\n');
}

// A note when none of Booking.com's hotels for a place are in it: searched for Rio Rancho, Booking.com
// listed Albuquerque hotels "9 miles from Rio Rancho", and an agent wrote "no hotels actually in Rio
// Rancho" while the Google Hotels list below had "Extended Stay America - Albuquerque - Rio Rancho"
// (2026-10-22). `items` have a distance like "9 miles from Rio Rancho"; `other` is the other lists'
// text, where hotels named for the place are looked for. Returns the note, or ''.
export function farFromPlace(where, items, other = '') {
  const place = String(where).replace(/,.*$/, '').trim();
  const miles = (items || []).map((h) => {
    const m = String(h.distance || '').match(/([\d.]+)\s*(mi|miles?|km)\b/i);
    return m ? Number(m[1]) * (/km/i.test(m[2]) ? 0.621 : 1) : null;
  }).filter((x) => x !== null);
  if (miles.length < 2 || miles.filter((m) => m >= 5).length < miles.length * 0.8) return '';
  const named = [...new Set(String(other).split('\n')
    .map((l) => (l.match(/—\s*([^,—\n]+?)\s*(?:,|—|$)/) || [])[1] || '')
    .filter((n) => n && n.toLowerCase().includes(place.toLowerCase())))].slice(0, 4);
  return `Note: none of Booking.com's hotels below are in ${place} itself (the closest is ${Math.min(...miles).toFixed(1)} miles from it): they are in nearby towns.${named.length ? ` Hotels named for ${place} in the other lists below: ${named.join('; ')}.` : ''} Say that plainly; don't call these ${place} hotels, and don't say ${place} has no hotels unless every list here says so.`;
}

// Hotel results for several places, each place searched once per task: asked for Rio Rancho and
// Albuquerque, an agent called the two-place search for "Rio Rancho, NM" and again for "Albuquerque,
// NM", and each call searched both, four Booking.com searches for two places (l16, 2026-10-23).
// `search(where)` runs one place; `cache` (a Map per task) keys by place and dates. Returns the text.
export async function hotelsForPlaces(places, args, search, cache = new Map()) {
  const keyOf = (where) => [String(where).toLowerCase().replace(/,.*$/, '').replace(/\s+/g, ' ').trim(), args.checkin, args.checkout, args.adults || 2, args.min_rating || ''].join('|');
  const parts = [];
  for (const where of places) {
    const key = keyOf(where);
    if (!cache.has(key)) cache.set(key, await search(where).catch((e) => `Couldn't read hotels in ${where}: ${e.message}`));
    parts.push(`===== ${where} =====\n${cache.get(key)}`);
  }
  return parts;
}

// The places a hotel search is for: every one in `where` ("Rio Rancho and Albuquerque, New Mexico")
// and the others the user's request names next to it ("in Rio Rancho and Albuquerque", "my rio
// rancho/abq trip"). An agent asked for Rio Rancho and Albuquerque searched only Albuquerque and said
// Rio Rancho had no hotels (2026-10-22). At most 3; the state in one place is added to the others.
export function hotelPlaces(where, request = '') {
  const split = (s) => String(s || '').split(/\s*(?:;|&|\band\b|\bor\b|\/)\s*/i).map((p) => p.trim()).filter((p) => p.length >= 3);
  const places = split(where);
  const req = String(request || '');
  const pairs = [...req.matchAll(/\b(?:in|near|around|at|between|for(?: my)?|my)\s+([A-Za-z][A-Za-z.' -]{2,30}?)\s*(?:\band\b|&|\bor\b|\/)\s*([A-Za-z][A-Za-z.' -]{2,30}?)(?=\s*(?:[,.;!?]|\b(?:for|from|on|this|next|during|in|trip|hotels?|area|stay|new mexico)\b|$))/gi)];
  const norm = (s) => s.toLowerCase().replace(/,.*$/, '').replace(/\s+/g, ' ').trim();
  // "abq" is Albuquerque: an airport code matches a city with its letters in order.
  const code = (c, city) => /^[a-z]{3}$/.test(c) && new RegExp(c.split('').join('.*')).test(city.replace(/\s/g, ''));
  const same = (x, p) => { const a = norm(x); const b = norm(p); return a.includes(b) || b.includes(a) || code(a, b) || code(b, a); };
  const notPlace = /^(a|an|the|some|my|your|cheap|good|best)\b|\b(car|cars|flight|flights|rental|rentals|room|rooms|hotel|hotels|deal|deals|trip|restaurant|food)\b/i;
  for (const [, a, b] of pairs) {
    // "for hotel deals for my rio rancho" -> "rio rancho": what follows the last in/for/my.
    const named = [a.split(/\b(?:in|for|near|around|at|between|my)\b/i).pop(), b].map((x) => x.trim());
    if (named.some((x) => x.length < 3 || notPlace.test(x))) continue;
    if (named.some((x) => places.some((p) => same(x, p)))) {
      for (const x of named) if (!places.some((p) => same(x, p))) places.push(x.replace(/\b\w/g, (c) => c.toUpperCase()));
    }
  }
  const state = (places.find((p) => /,\s*[A-Za-z .]{2,}$/.test(p)) || '').match(/,\s*([A-Za-z .]{2,})$/)?.[1];
  return [...new Set(places.map((p) => (state && !/,/.test(p) && !/^[A-Z]{3}$/.test(p) ? `${p}, ${state}` : p)))].slice(0, 3);
}

// One entry point for deal_search, watch_price and the watch scheduler.
export function runDealSearch(browser, kind, args) {
  const k = String(kind || '').toLowerCase();
  if (k === 'car') return carDeals(browser, args);
  if (k === 'flight') return flightDeals(browser, args);
  if (k === 'hotel') return hotelDeals(browser, args);
  if (k === 'anywhere') return import('./tripfinder.js').then((t) => t.anywhereDeals(browser, args)); // here, not at the top: few searches need it
  if (k === 'grocery') return groceryDeals(args);
  throw new Error('kind must be car, flight, anywhere, trip, hotel, rental, stay, grocery, product (store prices now), size, gas, comps (eBay sold prices) or listing (used items for sale).');
}

// The cheapest result in a deal table: { price, line } from its "1. $144 ..." line, or null.
export function cheapestOf(text) {
  const m = String(text).match(/^1\.\s+\$([\d,]+)(.*)$/m);
  return m ? { price: Number(m[1].replace(/,/g, '')), line: `$${m[1]}${m[2]}`.slice(0, 300) } : null;
}
