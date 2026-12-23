// "Where can I go cheaply?" and "what does the whole trip cost?" (2026-12-23). A fare hunt over dozens of places took
// hundreds of single searches and got this PC blocked. Google's Explore page shows about 40 places with their cheapest
// dates in one page load, so deal_search kind "anywhere" reads that, and kind "trip" adds a hotel to the cheapest places
// and ranks them by the total. No place names are built in: any home airport, month and trip length.
import { googleRests, countGoogle, noteGoogleBlock } from './googlepace.js';
import { recordPrice } from './pricehistory.js';

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const money = (n) => `$${Math.round(n).toLocaleString('en-US')}`;
const DAY = 86400000;
const nightsOf = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / DAY);
const nightsText = (x) => { const n = nightsOf(x.depart, x.return); return `${n} night${n === 1 ? '' : 's'}`; };
const ISO = /^\d{4}-\d{2}-\d{2}$/;

// In the page: each place's card. Its exact airports and dates sit in the card's own data ("ICT-FLL:2027-01-09_2027-01-17"):
// "Miami" is really a flight to Fort Lauderdale.
export function readExplore() {
  const items = [];
  for (const li of document.querySelectorAll('li[data-code]')) {
    const place = li.querySelector('h3')?.innerText?.trim();
    const price = [...li.querySelectorAll('[aria-label]')].map((x) => (x.getAttribute('aria-label') || '').match(/^([\d,]+) US dollars/)).find(Boolean);
    let trip = null;
    for (const g of li.querySelectorAll('[data-gs]')) {
      try { trip = atob(g.dataset.gs.replace(/-/g, '+').replace(/_/g, '/')).match(/([A-Z]{3})-([A-Z]{3}):(\d{4}-\d\d-\d\d)_(\d{4}-\d\d-\d\d)/); } catch { trip = null; /* not that kind of data */ }
      if (trip) break;
    }
    if (!place || !price || !trip) continue; // a place with no fare for these dates
    const text = li.innerText;
    items.push({ place, price: Number(price[1].replace(/,/g, '')), from: trip[1], to: trip[2], depart: trip[3], return: trip[4], stops: (text.match(/Nonstop|\d+ stops?/i) || [''])[0], duration: (text.match(/\d+ hr(?: \d+ min)?|\d+ min/) || [''])[0], airline: li.querySelector('[role=img][aria-label]')?.getAttribute('aria-label')?.trim() || '' });
  }
  return { items, oops: /Oops, something went wrong/i.test(document.body.innerText) };
}

// What was asked for -> what the page's own date menu offers: { month, length } or { depart, ret }.
export function datesFor({ month = '', depart = '', return: ret = '', nights = 0 } = {}, now = new Date()) {
  if (ISO.test(depart) && ISO.test(ret)) return { depart, ret };
  const ask = String(month || (ISO.test(depart) ? '' : depart)).trim();
  const num = (ask.match(/^\d{4}-(\d{2})$/) || [])[1], named = ask && !num ? MONTHS.findIndex((m) => m.slice(0, 3).toLowerCase() === ask.slice(0, 3).toLowerCase()) : -1;
  const i = num ? Number(num) - 1 : named;
  if (ask && i < 0) throw new Error(`month must be a month ("March" or "2027-03"), not "${ask}". For exact dates give depart and return as YYYY-MM-DD.`);
  if (i >= 0) {
    // The menu names the next six months only.
    const year = num ? Number(ask.slice(0, 4)) : now.getFullYear() + (i < now.getMonth() ? 1 : 0), ahead = (year - now.getFullYear()) * 12 + i - now.getMonth();
    if (ahead < 0 || ahead > 5) throw new Error(`Google's Explore page covers only the next 6 months, not ${MONTHS[i]} ${year}. For later dates search a few places with kind "flight".`);
  }
  const n = Number(nights) || 0;
  return { month: i >= 0 ? MONTHS[i] : '', length: !n ? '' : n <= 4 ? 'Weekend' : n <= 10 ? '1 week' : '2 weeks' };
}

async function setDates(tab, d) {
  if (!d.month && !d.length && !d.depart) return;
  await tab.getByText(/trip in (the next 6 months|\w+)$/i).first().click({ timeout: 5000 });
  if (d.depart) {
    await tab.getByRole('tab', { name: /specific dates/i }).click({ timeout: 4000 });
    for (const [name, v] of [[/^departure/i, d.depart], [/^return/i, d.ret]]) {
      const box = tab.getByRole('textbox', { name }).last();
      await box.fill(`${Number(v.slice(5, 7))}/${Number(v.slice(8))}/${v.slice(0, 4)}`, { timeout: 4000 });
      await box.press('Enter');
    }
  } else for (const word of [d.month, d.length].filter(Boolean)) await tab.getByText(word, { exact: true }).last().click({ timeout: 4000 });
  await tab.getByRole('button', { name: /^done/i }).last().click({ timeout: 4000 });
}

// The page's cards for one home airport. A result is kept only if its dates are the ones asked for: the page shows its old
// list until the new one arrives.
export async function exploreFrom(browser, from, dates, { pause = 1000 } = {}) {
  const rest = googleRests();
  if (rest) throw new Error(rest);
  countGoogle();
  const url = `https://www.google.com/travel/explore?hl=en&gl=us&curr=USD&q=${encodeURIComponent(`Flights from ${from} to anywhere`)}`;
  const fits = (x) => (dates.depart ? x.depart === dates.depart && x.return === dates.ret
    : (!dates.month || MONTHS[Number(x.depart.slice(5, 7)) - 1] === dates.month) && (!dates.length || (dates.length === 'Weekend' ? nightsOf(x.depart, x.return) <= 4 : dates.length === '1 week' ? nightsOf(x.depart, x.return) >= 5 && nightsOf(x.depart, x.return) <= 10 : nightsOf(x.depart, x.return) > 10)));
  return browser.withTab(async (tab) => {
    await tab.goto(url, { waitUntil: 'domcontentloaded', timeout: 25000 });
    const settle = async (want) => {
      let res = { items: [] }, last = -1, same = 0;
      for (let i = 0; i < 15; i++) {
        await tab.waitForTimeout(pause);
        res = await tab.evaluate(readExplore).catch(() => ({ items: [] })); // still loading
        const items = res.items.filter(want);
        same = items.length && items.length === last ? same + 1 : 0;
        if (same >= 2) return items; // no longer growing
        if (res.oops && i > 3) return [];
        last = items.length;
      }
      return res.items.filter(want);
    };
    const again = () => tab.reload({ waitUntil: 'domcontentloaded', timeout: 25000 }); // "Oops, something went wrong", or a slow first load
    let any = await settle(() => true);
    const blocked = async () => noteGoogleBlock(`${tab.url()} ${await tab.evaluate(() => document.body.innerText.slice(0, 1500)).catch(() => '')}`); // unread: not a block
    if (!any.length && !(await blocked())) { await again(); any = await settle(() => true); }
    if (!any.length) {
      if (await blocked()) throw new Error(googleRests());
      throw new Error('Google\'s Explore page showed no places (it may have changed)');
    }
    if (!dates.month && !dates.length && !dates.depart) return any;
    await setDates(tab, dates);
    let items = await settle(fits);
    if (!items.length) { await again(); items = await settle(fits); }
    return items;
  });
}

const flightLink = (x) => `https://www.google.com/travel/flights?q=${encodeURIComponent(`flights from ${x.from} to ${x.to} on ${x.depart} returning ${x.return}`)}`;
const asked = (d, nights = 0) => (d.depart ? `${d.depart} to ${d.ret}` : `${nights ? `trips of about ${nights} nights` : d.length ? `${{ Weekend: 'weekend', '1 week': 'one-week', '2 weeks': 'two-week' }[d.length]} trips` : 'about a week'}, ${d.month ? `in ${d.month}` : 'any time in the next 6 months'}`);

export const homes = (from) => [...new Set(String(from || '').split(/[,;]/).map((s) => s.trim()).filter(Boolean))].slice(0, 3);

// The cheapest places to fly from home: { rows, notes, dates }. Several home airports: each place's cheapest one is kept.
export async function cheapPlaces(browser, args, { now = new Date(), pause } = {}) {
  const from = homes(args.from);
  if (!from.length) throw new Error('Give from: the home airport (code or city; up to 3, comma-separated).');
  const dates = datesFor(args, now), best = new Map(), notes = [];
  let done = 0;
  for (const f of from) {
    try {
      for (const x of await exploreFrom(browser, f, dates, { pause })) if (!best.has(x.to) || x.price < best.get(x.to).price) best.set(x.to, x);
      done++;
    } catch (e) { notes.push(`${f}: ${String(e.message).split('\n')[0]}.`); }
  }
  if (!done) throw new Error(notes.join(' '));
  const max = Number(args.max_price) || Infinity;
  let rows = [...best.values()].filter((x) => x.price <= max).sort((a, b) => a.price - b.price);
  // The page's "weekend" is 1 to 4 nights: a 1-night trip must not win over the 4 nights asked for.
  const want = dates.depart ? 0 : Number(args.nights) || 0;
  if (want) {
    const slack = want <= 4 ? 1 : want <= 10 ? 2 : 4, near = rows.filter((x) => Math.abs(nightsOf(x.depart, x.return) - want) <= slack), exact = near.filter((x) => nightsOf(x.depart, x.return) === want);
    if (exact.length >= 5) rows = exact; else if (near.length) rows = near; else if (rows.length) notes.push(`No fare was for about ${want} nights; these are the nearest lengths Google shows.`);
  }
  return { rows, notes, dates };
}

// "Where can I go cheaply, with the total for flights and hotel" was searched as fares only, then as 9 hotel and 9 flight
// searches, one place at a time, until the time ran out with no answer (2026-12-23). The words of the request decide.
export function wantsHotelToo(request) {
  const s = String(request || '');
  if (/\b(no|without( a| any)?|not( need)?( a| any)?|don'?t need( a| any)?|already (have|booked)( a| the| my| our)?) (hotels?|motels?|lodging|accommodations?|place to stay)\b|\b(just|only)( the)? (flights?|airfare|fares?)\b|\b(flights?|airfare|fares?) only\b|\bstay(ing)? with (my |our )?(friends?|family|parents|relatives)\b/i.test(s)) return false;
  return /\b(hotels?|motels?|lodging|accommodations?|(some)?(where|places?) to stay)\b/i.test(s);
}
// How many people the request says are going ("for 2 people", "two adults"), or 0.
export function peopleIn(request) {
  const N = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6 }, m = String(request || '').match(/\b(\d{1,2}|one|two|three|four|five|six) (people|persons?|adults?|travell?ers?|of us)\b/i);
  const n = m ? Number(m[1]) || N[m[1].toLowerCase()] || 0 : 0;
  return n <= 9 ? n : 0;
}
export async function anywhereDeals(browser, args, opts) {
  const n = Math.max(1, Math.round(Number(args.travelers) || 1)), { rows, notes, dates } = await cheapPlaces(browser, args, opts);
  if (!rows.length) return `No fares from ${homes(args.from).join(', ')} for ${asked(dates, Number(args.nights) || 0)}${args.max_price ? ` at ${money(args.max_price)} or less` : ''} on Google's Explore page.${notes.length ? ` ${notes.join(' ')}` : ''} Try another month or trip length.`;
  for (const x of rows.slice(0, 25)) recordPrice(`flight ${x.from}-${x.to} ${x.depart}..${x.return}`, x.price, 'Google Explore');
  return [
    `Cheapest places to fly from ${homes(args.from).join(', ')}, ${asked(dates, Number(args.nights) || 0)}: round trip per person${n > 1 ? `, with the total for ${n}` : ''}, cheapest first, from Google's Explore page. ${rows.length} places.`,
    'Each price is the cheapest Google saw lately for the dates shown; it can have changed. Check the ones you recommend with one deal_search kind "flight" on those dates before giving the price as final. Bags may cost extra. If the user also needs a hotel, don\'t search each place: one deal_search kind "trip" with the same from, month and nights ranks the flight + hotel totals.',
    '',
    ...rows.slice(0, 25).map((x, i) => `${i + 1}. ${money(x.price)} — ${x.place} (${x.from} to ${x.to}), ${x.depart} to ${x.return} (${nightsText(x)}), ${[x.stops, x.duration, x.airline].filter(Boolean).join(', ')}${n > 1 ? ` — for ${n}: ${money(x.price * n)}` : ''} — ${flightLink(x)}`),
    ...(rows.length > 25 ? [`(${rows.length - 25} more places cost more than these.)`] : []),
    ...notes,
  ].join('\n');
}

// ---- The cheapest dates for one trip ----
// Google Flights' calendar shows the price of a trip of N nights for every departure day, about four months from one page,
// where a sweep looked at 8 of those days (2026-12-23: one route to Denver, $224 to $405 depending on the day).
export function readCalendar() {
  const items = [];
  for (const c of document.querySelectorAll('[data-iso]')) {
    const p = [...c.querySelectorAll('[aria-label]')].map((x) => (x.getAttribute('aria-label') || '').match(/([\d,]+) US dollars/)).find(Boolean);
    if (p) items.push({ depart: c.dataset.iso, price: Number(p[1].replace(/,/g, '')) });
  }
  return { items };
}
const WEEK = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const plus = (d, n) => new Date(Date.parse(`${d}T00:00:00Z`) + n * DAY).toISOString().slice(0, 10);
const weekday = (d) => WEEK[new Date(`${d}T00:00:00Z`).getUTCDay()];
// "Thu, Friday" -> ['Thu', 'Fri']; [] means any day.
export function leaveDays(s) {
  const words = String(s || '').split(/[\s,;/]+|\bor\b|\band\b/i).map((w) => w.trim()).filter(Boolean), out = words.map((w) => WEEK.find((d) => d.toLowerCase() === w.slice(0, 3).toLowerCase()));
  if (out.includes(undefined)) throw new Error(`leave_on must be weekdays ("Thu, Fri"), not "${s}".`);
  return [...new Set(out)];
}
export async function calendarFares(browser, { from, to, start, end, nights }, { pause = 1000 } = {}) {
  const rest = googleRests();
  if (rest) throw new Error(rest);
  countGoogle();
  const url = `https://www.google.com/travel/flights?hl=en&gl=us&curr=USD&q=${encodeURIComponent(`flights from ${from} to ${to} on ${start} returning ${plus(start, nights)}`)}`;
  return browser.withTab(async (tab) => {
    const inside = (l) => l.filter((x) => x.depart >= start && x.depart <= end);
    let all = [];
    // Opened before the flights are in, the calendar can stay without prices (it did several times on 2026-12-23): wait for them, and try once more.
    for (let go = 0; go < 2 && !all.length; go++) {
      if (go) countGoogle();
      await (go ? tab.reload({ waitUntil: 'domcontentloaded', timeout: 25000 }) : tab.goto(url, { waitUntil: 'domcontentloaded', timeout: 25000 }));
      await tab.waitForSelector('[aria-label*="US dollars"]', { state: 'attached', timeout: 12 * pause }).catch(() => {}); // a day without flights has none; its calendar still may
      await tab.waitForTimeout(2 * pause);
      try { await tab.getByRole('textbox', { name: /^departure/i }).first().click({ timeout: 15000 }); } catch (e) {
        if (noteGoogleBlock(`${tab.url()} ${await tab.evaluate(() => document.body.innerText.slice(0, 1500)).catch(() => '')}`)) throw new Error(googleRests()); // unread: not a block
        throw e;
      }
      let still = 0;
      for (let i = 0; i < 30; i++) {
        await tab.waitForTimeout(pause);
        const { items } = await tab.evaluate(readCalendar).catch(() => ({ items: [] })); // still loading
        still = items.length && items.length === all.length ? still + 1 : 0;
        all = items;
        if (!all.length && i >= 10) break; // it opened without prices
        if (still < 2) continue;
        if (all.at(-1).depart >= end) break;
        const next = tab.getByRole('button', { name: /^next$/i }).last(); // two more months
        if (still > 4 || !(await next.click({ timeout: 2500 }).then(() => true, () => false))) break; // the calendar ends here
      }
    }
    return inside(all).map((x) => ({ ...x, return: plus(x.depart, nights) }));
  });
}
// deal_search kind "flight" with a date range and nights: every day's price for each pair of places (up to 4), then the
// flights of the cheapest day. null when the calendar can't answer it, and the caller searches day by day instead.
export async function cheapestDates(browser, { from, to, start, end, nights, leave = [], travelers = 1 }, { flight, pause } = {}) {
  const n = Math.max(1, Math.round(Number(travelers) || 1)), pairs = from.flatMap((f) => to.map((t) => [f, t]));
  if (!nights || !pairs.length || pairs.length > 4) return null;
  const rows = [], notes = [];
  for (const [f, t] of pairs) {
    try { rows.push(...(await calendarFares(browser, { from: f, to: t, start, end, nights }, { pause })).map((x) => ({ ...x, from: f, to: t }))); } catch (e) {
      if (googleRests()) { if (!rows.length) throw new Error(googleRests()); notes.push(`${f} to ${t}: ${googleRests()}.`); break; }
      notes.push(`${f} to ${t}: its calendar could not be read (${String(e.message).split('\n')[0].slice(0, 100)}).`);
    }
  }
  if (!rows.length) return null;
  const ok = rows.filter((x) => !leave.length || leave.includes(weekday(x.depart))).sort((a, b) => a.price - b.price || a.depart.localeCompare(b.depart));
  if (!ok.length) return `No fares leaving on ${leave.join(' or ')} between ${start} and ${end}.`;
  const mid = ok[Math.floor(ok.length / 2)].price, top = ok[0], months = new Map();
  for (const x of ok) { const m = `${MONTHS[Number(x.depart.slice(5, 7)) - 1]} ${x.depart.slice(0, 4)}`; if (!months.has(m)) months.set(m, x); }
  const pair = (x) => (pairs.length > 1 ? `${x.from} to ${x.to}, ` : ''), line = (x) => `${money(x.price)} — ${pair(x)}${weekday(x.depart)} ${x.depart} to ${weekday(x.return)} ${x.return}${n > 1 ? ` — for ${n}: ${money(x.price * n)}` : ''}`;
  let now = '';
  if (flight) { try { now = String(await flight({ from: top.from, to: top.to, depart: top.depart, return: top.return, travelers: n })); } catch (e) { now = `(Not checked now: ${String(e.message).split('\n')[0].slice(0, 140)})`; } }
  return [
    `Cheapest dates ${from.join(', ')} to ${to.join(', ')}, ${nights} nights${leave.length ? `, leaving ${leave.join(' or ')}` : ''}, ${start} to ${end}: ${ok.length} departure days compared on Google Flights' calendar, round trip per person${n > 1 ? `, with the total for ${n}` : ''}.`,
    `The middle price is ${money(mid)}; the cheapest is ${mid > top.price ? `${Math.round((1 - top.price / mid) * 100)}% below it` : 'no better than usual'}. Calendar prices can lag; the cheapest day's flights as they are now are below.`,
    '',
    ...ok.slice(0, 10).map((x, i) => `${i + 1}. ${line(x)}`),
    ...(months.size > 1 ? ['', `Cheapest by month: ${[...months].map(([m, x]) => `${m} ${money(x.price)} (${pair(x)}${x.depart})`).join('; ')}.`] : []),
    ...notes,
    ...(now ? ['', `--- ${top.from} to ${top.to}, ${top.depart} to ${top.return}, checked now ---`, now] : []),
  ].join('\n');
}

// The fare a flight search shows now: { price, bag } (bag: the cheapest one with a carry-on), or null.
export function fareNow(text) {
  const rows = [...String(text).matchAll(/^\d+\. \$([\d,]+) round trip — (.*)$/gm)].map((m) => ({ price: Number(m[1].replace(/,/g, '')), text: m[2] })).sort((a, b) => a.price - b.price);
  return rows.length ? { price: rows[0].price, bag: rows.find((r) => /[1-9]\d* carry-on bags? included/i.test(r.text))?.price || null } : null;
}
export const CHECKED_TRIPS = 2;

// The rental car to count from a deal_search car result: the cheapest that isn't suspiciously low; for a driver under 25,
// the cheapest whose young-driver fee is known. { total, what }, or null.
// Prices under $20 a day (Tampa: $14 for two days, 2026-12-23) are bait for counter fees and are passed over.
export const CAR_FLOOR = 20;
export function carFor(text, { young = false, days = 1 } = {}) {
  const price = (l) => Number(l.match(/\$([\d,]+)/)[1].replace(/,/g, ''));
  if (young) {
    const known = (String(text).match(/^Cheapest with a known under-25 fee: (.+)$/m) || [])[1];
    if (!known) return null;
    const t = (known.match(/= about \$([\d,]+)/) || known.match(/\$([\d,]+)/) || [])[1];
    return t ? { total: Number(t.replace(/,/g, '')), what: known.split(' — ').slice(0, 2).join(' — ').slice(0, 140) } : null;
  }
  const line = String(text).split('\n').map((l) => l.replace(/^Cheapest that isn't unusually low: /, '0. ')).find((l) => /^\d+\. \$[\d,]+ total via /.test(l) && !/UNUSUALLY LOW/.test(l) && price(l) >= CAR_FLOOR * days);
  return line ? { total: price(line), what: line.replace(/^\d+\. \$[\d,]+ total /, '').split(', ').slice(0, 2).join(', ').slice(0, 140) } : null;
}
// Flying from a farther airport: the first one given is home, and the drive to each other one costs gas. { OKC: { miles, hours, gas } }
export const GAS = { price: 3.25, mpg: 27 };
export async function drivesTo(codes, route, { gas_price: price, mpg } = {}) {
  const out = {}, per = (Number(price) || GAS.price) / (Number(mpg) || GAS.mpg);
  for (const code of codes.slice(1)) {
    try {
      const name = (s) => (/^[A-Z]{3}$/i.test(s) ? `${s.toUpperCase()} airport` : s), { r } = await route(name(codes[0]), name(code));
      if (r) { const miles = r.distance / 1609.344; out[code.toUpperCase()] = { miles: Math.round(miles), hours: r.duration / 3600, gas: Math.round(miles * 2 * per) }; }
    } catch { /* no drive known: the trip says so */ }
  }
  return out;
}
const driveText = (d) => `${d.miles} miles each way (about ${d.hours.toFixed(1)} hours), about ${money(d.gas)} in gas round trip`;

// The hotel to count from a deal_search hotel result: the cheapest one rated 7/10 or better by enough people, with a room of
// its own ("Your great stay", 10/10 from almost nobody, was the first pick, 2026-12-23).
export const MIN_REVIEWS = 50, NEAR_MILES = 10;
const SHARED = /\b(hostel|dorm\w*|bunk|shared|capsule|bed in|rv|camper(van)?|tent|campsite)\b/i;
export function hotelFor(text) {
  let far = null;
  for (const line of String(text).split('\n')) {
    const m = line.match(/^\d+\. (.+?) — (.+?): .*?rated ([\d.]+)\/10 \([^)]*\) from ([\d,]+) reviews/);
    if (!m || Number(m[3]) < 7 || Number(m[4].replace(/,/g, '')) < MIN_REVIEWS || SHARED.test(line)) continue;
    const total = Number((m[1].match(/\$([\d,]+)/) || [])[1]?.replace(/,/g, ''));
    if (!total) continue;
    const miles = Number((line.match(/([\d.]+) miles? from/) || [])[1]) || 0;
    const h = { total, miles, taxed: !/^\$[\d,]+ before tax/.test(m[1]), lead: m[1], name: m[2], rating: `${m[3]}/10 from ${m[4]} reviews`, link: (line.match(/https:\S+/) || [])[0] || '' };
    if (miles <= NEAR_MILES) return h;
    if (!far || miles < far.miles) far = h; // only used when nothing nearer was read
  }
  return far;
}

// deal_search kind "trip": the places asked for, or the cheapest ones from home when none are named.
const wantsAnywhere = (to) => !String(to || '').trim() || /^\W*(any|anywhere|everywhere|surprise me|somewhere( \w+)?)\W*$/i.test(String(to));
export const isAnywhere = (args) => wantsAnywhere(args?.to);
export async function tripDeals(browser, args, { hotel, flight = null, car = null, route = null, places = (s) => String(s).split(','), ...opts }) {
  const { rows, notes, dates } = await cheapPlaces(browser, args, opts), n = Math.max(1, Math.round(Number(args.travelers || args.adults) || 2));
  let fares = rows, missing = [];
  if (!wantsAnywhere(args.to)) {
    const flat = (s) => String(s).split(',')[0].toLowerCase().replace(/[^a-z]/g, ''), want = places(args.to).map((p) => p.trim()).filter(Boolean);
    const of = (p) => rows.filter((x) => (/^[A-Z]{3}$/.test(p) ? x.to === p : flat(x.place) === flat(p))).map((x, _, all) => ({ ...x, where: all.length === 1 && p.includes(',') ? p : '' })); // "Portland" is Maine and Oregon: both are shown, each with its own airport's hotels
    missing = want.filter((p) => !of(p).length);
    fares = want.flatMap(of).sort((a, b) => a.price - b.price);
  }
  if (missing.length) notes.push(`Not on Google's Explore page for these dates: ${missing.join(', ')}. Search each with kind "flight" and kind "hotel".`);
  if (!fares.length) return `No trips from ${homes(args.from).join(', ')} for ${asked(dates, Number(args.nights) || 0)}. ${notes.join(' ')}`.trim();
  const drives = route && homes(args.from).length > 1 ? await drivesTo(homes(args.from), route, args) : {}, carryOn = args.carry_on === true;
  for (const h of homes(args.from).slice(1)) if (route && !drives[h.toUpperCase()]) notes.push(`The drive to ${h} could not be looked up, so its trips leave that cost out.`);
  return tripText(await tripTotals(fares, { travelers: n, hotel, flight, car, carryOn, drives }), { travelers: n, carryOn, car: !!car, gas: Object.keys(drives).length ? { price: Number(args.gas_price) || GAS.price, mpg: Number(args.mpg) || GAS.mpg } : null, header: `From ${homes(args.from).join(', ')}, ${asked(dates, Number(args.nights) || 0)}.`, notes, left: fares.length - TRIP_PLACES });
}

export const TRIP_PLACES = 5;
// Flight + hotel for the cheapest places, ranked by the total for everyone. fares: [{ place, from, to, depart, return, price }].
export async function tripTotals(fares, { travelers = 2, hotel, flight = null, car = null, carryOn = false, drives = {} }) {
  const n = Math.max(1, Math.round(Number(travelers) || 2)), rows = [];
  for (const x of fares.slice(0, TRIP_PLACES)) {
    let h = null, why = '';
    try { h = hotelFor(await hotel({ where: x.where || `${x.place} ${x.to}`, checkin: x.depart, checkout: x.return, adults: n, min_rating: 7, quick: true })); if (!h) why = `no private room rated 7/10 or better by ${MIN_REVIEWS}+ people was read`; } catch (e) { why = String(e.message).split('\n')[0].slice(0, 140); }
    rows.push({ ...x, flights: x.price * n, hotel: h, why, total: h ? x.price * n + h.total : null });
  }
  const sum = (r) => { r.total = r.hotel && (!car || r.car) ? (carryOn && r.bag ? r.bag : r.price) * n + r.hotel.total + (r.car?.total || 0) + (r.drive?.gas || 0) : null; };
  for (const r of rows) {
    r.drive = drives[r.from] || null;
    if (car && r.hotel) { try { r.car = await car(r); } catch { r.car = null; /* said below */ } if (!r.car) r.why = `no rental car at a believable price ($${CAR_FLOOR} a day or more) was read`; }
    sum(r);
  }
  const rank = () => rows.sort((a, b) => (a.total ?? Infinity) - (b.total ?? Infinity));
  rank();
  // The Explore page's fares can be days old: the leading trips' are looked up again, and the order follows them.
  for (let k = 0; flight && k < (carryOn ? TRIP_PLACES : CHECKED_TRIPS); k++) {
    const r = rows.find((x) => x.total != null && !x.tried);
    if (!r) break;
    r.tried = true;
    let f = null;
    try { f = fareNow(await flight({ from: r.from, to: r.to, depart: r.depart, return: r.return, travelers: 1 })); } catch { f = null; /* said as not checked */ }
    if (!f) continue;
    Object.assign(r, { was: r.price, price: f.price, bag: f.bag, flights: f.price * n, checked: true });
    sum(r);
    rank();
  }
  return rows;
}
export function tripText(rows, { travelers = 2, header = '', notes = [], left = 0, carryOn = false, car = false, gas = null } = {}) {
  const n = Math.max(1, Math.round(Number(travelers) || 2));
  return [
    `Whole trips ranked by total: round-trip flights for ${n}${carryOn ? ' with a carry-on each' : ''} plus one room at the cheapest hotel rated 7/10 or better, within ${NEAR_MILES} miles of the center when there is one${car ? `, plus a rental car (noon to noon; offers under $${CAR_FLOOR} a day are passed over, they add fees at the counter)` : ''}${gas ? `, plus gas to drive to a farther airport (at $${gas.price.toFixed(2)} a gallon and ${gas.mpg} mpg)` : ''}.${header ? ` ${header}` : ''}`,
    `Fares already include taxes and required fees. Not included: ${carryOn ? 'checked bags' : 'bags'}, seats, ${car ? 'gas and parking there' : 'a car or rides, parking'}, food.${gas ? ' Hours of driving are not a cost here, so weigh them.' : ''} Check the pick\'s flight and hotel links before calling its total final.`,
    '',
    ...rows.map((r, i) => (r.total == null ? `${i + 1}. ${r.place} (${r.to}): flights ${money(r.flights)} (${r.from} to ${r.to}, ${r.depart} to ${r.return}); ${r.hotel ? `hotel ${money(r.hotel.total)}` : 'hotel not known'}: ${r.why}, so no total.`
      : `${i + 1}. ${money(r.total)} total${r.hotel.taxed ? '' : ' before hotel tax'} — ${r.place} (${r.to}), ${r.depart} to ${r.return} (${nightsText(r)})\n   Flights: ${money((carryOn && r.bag ? r.bag : r.price) * n)} for ${n} (${money(carryOn && r.bag ? r.bag : r.price)} each${carryOn ? (r.bag ? ` with a carry-on; ${money(r.price)} without` : '; carry-on fare not known, so NOT included') : ''}, ${r.from} to ${r.to}${(r.checked && r.was !== r.price ? [] : [r.stops, r.airline]).filter(Boolean).map((s) => `, ${s}`).join('')}${r.checked ? `; checked now${r.was !== r.price ? `, was listed at ${money(r.was)}` : ''}${r.bag && !carryOn ? (r.bag > r.price ? `; the fare with a carry-on is ${money(r.bag)} each, ${money(r.bag - r.price)} more` : '; a carry-on is included') : ''}` : '; not checked now'}) — ${flightLink(r)}\n   Hotel: ${r.hotel.lead} — ${r.hotel.name}${r.hotel.rating ? `, rated ${r.hotel.rating}` : ''}${r.hotel.miles ? `, ${r.hotel.miles} miles from the center${r.hotel.miles > NEAR_MILES ? ' (far out: none nearer was read)' : ''}` : ''}${r.hotel.link ? ` — ${r.hotel.link}` : ''}${r.car ? `\n   Car: ${money(r.car.total)} ${r.car.what}` : ''}${r.drive ? `\n   Drive to ${r.from}: ${driveText(r.drive)}` : ''}`)),
    ...(left > 0 ? [`(${left} more places had fares; only the ${TRIP_PLACES} with the cheapest flights were priced with a hotel.)`] : []),
    ...notes,
  ].join('\n');
}
