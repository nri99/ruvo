// Hotel searches, from the "Hotel deals ABQ" chat (2026-10-22): every place asked for is searched, the
// total with tax leads each line, and hotels no result had are caught. Run: node scripts/hotel-test.mjs
import { hotelPlaces, hotelPriceText } from '../server/deals.js';
import { inventedHotels } from '../server/agent.js';

let failed = 0;
const check = (name, ok, detail = '') => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? ` (${detail})` : ''}`); if (!ok) failed++; };
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// Every place asked for.
check('"in Rio Rancho and Albuquerque" with where "Albuquerque": both', same(hotelPlaces('Albuquerque', 'Find me the best hotel deals in Rio Rancho and Albuquerque, New Mexico for January 23 to 26'), ['Albuquerque', 'Rio Rancho']));
check('"my rio rancho/abq trip": ABQ is Albuquerque, Rio Rancho added', same(hotelPlaces('Albuquerque', 'search for hotel deals for my rio rancho/abq trip?'), ['Albuquerque', 'Rio Rancho']));
check('where "Rio Rancho and Albuquerque, New Mexico": both, with the state', same(hotelPlaces('Rio Rancho and Albuquerque, New Mexico'), ['Rio Rancho, New Mexico', 'Albuquerque, New Mexico']));
check('one place stays one', same(hotelPlaces('Albuquerque', 'Find hotels in Albuquerque for my trip'), ['Albuquerque']));
check('"Denver and a car" isn\'t two places', same(hotelPlaces('Denver', 'Find me a hotel in Denver and a car'), ['Denver']));
check('"Paris or London": both', same(hotelPlaces('Paris', 'hotels in Paris or London next week'), ['Paris', 'London']));

// The total with tax first.
const checked = hotelPriceText({ price: 137, taxTotal: 158.41 });
check('checked on the hotel page: the total with tax leads', /^\$158(\.\d+)? total with tax \(\$137 before tax/.test(checked), checked);
const est = hotelPriceText({ price: 184 }, 15.63);
check('not checked: an estimate, said to be one', /^about \$21\d.* with tax, estimated at 15\.63% \(\$184 before tax\)/.test(est), est);
check('no tax known: before tax, plainly', hotelPriceText({ price: 99 }) === '$99 before tax');

// Hotels no result had.
const results = '1. $158 total with tax ($137 before tax) — Red Roof Inn Albuquerque - Midtown: rated 6/10\n2. about $193 with tax — Travelodge by Wyndham Albuquerque West: rated 7.5/10\n3. Quality Inn & Suites Albuquerque North near Balloon Fiesta Park';
const answer = '### 1. **Red Roof Inn Albuquerque - Midtown** 6/10\n### 2. **Travelodge by Wyndham Albuquerque West**\n### 3. **Hampton Inn & Suites Albuquerque Airport** (rating unknown)\n**Budget Hotel**\n**Hotel details (cheapest rated 7/10+):**';
const inv = inventedHotels(answer, results);
check('a hotel no result had is caught', same(inv, ['Hampton Inn & Suites Albuquerque Airport']), JSON.stringify(inv));
check('hotels from the results and section headings pass', !inv.some((n) => /Red Roof|Travelodge|Budget|details/.test(n)));

// Web search additions: each pick's own site (the right location of a brand), and area hotels the lists
// didn't have, without listing sites or brands' search pages.
const { directLink, otherHotels } = await import('../server/deals.js');
const esa = [{ title: 'Extended Stay America Suites Albuquerque - Rio Rancho', url: 'https://www.extendedstayamerica.com/hotels/nm/albuquerque/rio-rancho' }, { title: 'Albuquerque - Rio Rancho Blvd. Hotel | Extended Stay America', url: 'https://www.extendedstayamerica.com/hotels/nm/albuquerque/rio-rancho-blvd' }, { title: 'Extended Stay America Suites - Albuquerque - Rio Rancho Blvd - Booking.com', url: 'https://www.booking.com/hotel/us/hotel-rio-rancho-blvd-rio-rancho.html' }];
check('book direct: the Blvd location, not the brand\'s other Rio Rancho hotel', directLink('Extended Stay America Suites - Albuquerque - Rio Rancho Blvd', esa).endsWith('/rio-rancho-blvd'));
check('book direct: only another branch found: no link', directLink('Extended Stay America Suites - Albuquerque - Rio Rancho Blvd', esa.slice(0, 1)) === '');
// A three-letter word is a real part of a name ("Ace"): without it, any Rio Rancho site would do.
check('book direct: a three-letter name word counts', directLink('Ace Inn Rio Rancho', [{ title: 'Rio Rancho Hotel', url: 'https://rioranchohotel.com/' }, { title: 'Ace Inn Rio Rancho', url: 'https://aceriorancho.com/' }]) === 'https://aceriorancho.com/');
// The search needs a place and both dates as YYYY-MM-DD before it opens anything.
{
  const { hotelDeals } = await import('../server/deals.js');
  const refused = async (a) => hotelDeals(null, a).then(() => false, (e) => /Give where/.test(e.message));
  check('hotel search: no place or a loose date is refused', await refused({ checkin: '2027-01-23', checkout: '2027-01-26' }) && await refused({ where: 'Rio Rancho, NM', checkin: '2027-01-23', checkout: 'Jan 26' }) && await refused({ where: 'Rio Rancho, NM', checkin: '1/23/2027', checkout: '2027-01-26' }));
  // Agents pass the place as "city" too: {"kind":"hotel","city":"Atlanta",...} was refused in l3-drive-or-fly (2026-12-18).
  check('hotel search: "city" or "location" is taken as the place', !(await refused({ city: 'Atlanta', checkin: '2027-01-02', checkout: '2027-01-03' })) && !(await refused({ location: 'Atlanta', checkin: '2027-01-02', checkout: '2027-01-03' })));
}
check('a brand\'s city page isn\'t an area hotel', otherHotels([{ title: 'Albuquerque, NM Extended Stay Hotels', url: 'https://www.extendedstayamerica.com/hotels/nm/albuquerque' }], [], 'Albuquerque').length === 0);
check('book direct: never a listing site', !/booking\.com/.test(directLink('Extended Stay America Suites - Albuquerque - Rio Rancho Blvd', esa.slice(2))));
const area = [{ title: '10 Best Rio Rancho Hotels - Booking.com', url: 'https://www.booking.com/city/us/rio-rancho.html' }, { title: 'Hotels in Rio Rancho, NM - Find Hotels - Hilton', url: 'https://www.hilton.com/en/locations/usa/new-mexico/rio-rancho/' }, { title: 'Boutique Hotel by Rio Rancho, NM | Lodging on a Golf Course', url: 'https://elverdeinn.com/king-suite/' }, { title: 'Days Inn by Wyndham Rio Rancho', url: 'https://www.wyndhamhotels.com/days-inn/rio-rancho-new-mexico/days-inn-rio-rancho/overview' }];
const others = otherHotels(area, ['Days Inn by Wyndham Rio Rancho', 'Motel 6-Albuquerque, NM - North'], 'Rio Rancho, New Mexico');
check('also in the area: El Verde Inn, and not the listed Days Inn, Booking.com or Hilton\'s search page', others.length === 1 && /elverdeinn\.com/.test(others[0].url), JSON.stringify(others));

// Each place searched once per task (l16, 2026-10-23): "Rio Rancho, NM" then "Albuquerque, NM", each a
// two-place search, made four Booking.com searches.
const { hotelsForPlaces } = await import('../server/deals.js');
const searched = [];
const fakeSearch = async (where) => { searched.push(where); return `results for ${where}`; };
const placeCache = new Map();
const stay = { checkin: '2026-12-02', checkout: '2026-12-05', adults: 1 };
await hotelsForPlaces(['Rio Rancho, NM', 'Albuquerque, NM'], stay, fakeSearch, placeCache);
const again = await hotelsForPlaces(['Albuquerque, NM', 'Rio Rancho'], stay, fakeSearch, placeCache);
check('two-place search asked again (other order, other spelling): no new searches', searched.length === 2 && again[0].includes('results for Albuquerque, NM'), searched.join('; '));
await hotelsForPlaces(['Albuquerque'], { ...stay, checkout: '2026-12-06' }, fakeSearch, placeCache);
check('different dates are searched again', searched.length === 3);

// Booking.com's "Rio Rancho" results were all in Albuquerque (2026-10-22).
const { farFromPlace } = await import('../server/deals.js');
const far = farFromPlace('Rio Rancho, NM', [{ distance: '9 miles from Rio Rancho' }, { distance: '8.8 miles from Rio Rancho' }], '- $61/night (about $183 for 3 nights before taxes) — Extended Stay America Suites- Albuquerque - Rio Rancho, 2-star');
check('results all miles away: a note, naming the hotel called Rio Rancho in another list', /none of Booking\.com's hotels below are in Rio Rancho itself/.test(far) && /Extended Stay America Suites- Albuquerque - Rio Rancho/.test(far), far);
check('results in town: no note', farFromPlace('Albuquerque', [{ distance: '2.5 miles from downtown' }, { distance: '1 mile from downtown' }], '') === '');

// A made-up hotel link swapped for the real one beside the same name (2026-10-24).
const { realLinks } = await import('../server/answerchecks.js');
const ev = '- $137 — Days Inn & Suites by Wyndham Albuquerque North, 2-star\n  https://www.booking.com/hotel/us/days-inn-albuquerque-north.html\n- $169 — Studio 6 Albuquerque North, 2-star\n  https://www.booking.com/hotel/us/studio-6-albuquerque-north.html';
const fake = 'https://www.wyndhamhotels.com/days-inn/albuquerque-new-mexico/days-inn-albuquerque-north/overview';
const fixed = realLinks(`1. **Days Inn & Suites Albuquerque North** — $137: ${fake}\n2. **Studio 6 Albuquerque North** — $169: https://www.booking.com/hotel/us/studio-6-albuquerque-north.html`, ev, [fake]);
check('made-up link replaced by the same hotel\'s real link', fixed.swapped.length === 1 && fixed.text.includes('Days Inn & Suites Albuquerque North** — $137: https://www.booking.com/hotel/us/days-inn-albuquerque-north.html') && !fixed.text.includes('wyndhamhotels'), fixed.text);
check('a link with no clear match stays', realLinks(`**Hampton Inn Rio Rancho**: https://hilton.com/x`, ev, ['https://hilton.com/x']).swapped.length === 0);
{
  // browse-r6 (real page lines): a link stitched from two real ones, and one rebuilt from a query key.
  const hd = '[25] a "Link" -> https://www.homedepot.com/p/Milwaukee-M18-18V-Lithium-Ion-Brushless-Cordless-1-2-in-Compact-Drill-Driver-with-One-2-0-Ah-Battery-Charger-and-Tool-Bag-3601-21P/325479354 (offscreen)\n[56] a "Link" -> https://www.homedepot.com/p/Milwaukee-M18-FUEL-18V-Lithium-Ion-Brushless-Cordless-1-4-in-Hex-Impact-Driver-Tool-Only-2953-20/320326875';
  const stitched = 'https://www.homedepot.com/p/Milwaukee-M18-18V-Lithium-Ion-Brushless-Cordless-1-2-in-Compact-Drill-Driver-with-One-2-0-Ah-Battery-Charger-and-Tool-Bag-3601-21P/320326875';
  const a = realLinks(`2. **Milwaukee M18 Compact Drill/Driver** — $99.00\n   ${stitched}`, hd, [stitched]);
  check('stitched link: the drill\'s own link, by its name part', a.swapped.length === 1 && a.text.includes('3601-21P/325479354'), a.text);
  const ol = '[45] a "Cover of: Le messie de dune, les enfants de dune" -> https://openlibrary.org/works/OL893516W/Children_of_Dune?edition=key%3A/books/OL26782050M';
  const b = realLinks('- Children of Dune: https://openlibrary.org/books/OL26782050M', ol, ['https://openlibrary.org/books/OL26782050M']);
  check('rebuilt link: the one link that has its key', b.swapped.length === 1 && b.text.includes('works/OL893516W/Children_of_Dune?edition='), b.text);
  check('a key on two links, or another site\'s, is no match', realLinks('x https://openlibrary.org/books/OL1M2', 'https://openlibrary.org/a/OL1M2 https://openlibrary.org/b/OL1M2', ['https://openlibrary.org/books/OL1M2']).swapped.length === 0
    && realLinks('x https://example.com/books/OL26782050M', ol, ['https://example.com/books/OL26782050M']).swapped.length === 0);
}

// Cars for a young driver (l9-young-turo, DEN, age 21, 2026-10-30): Kayak's cheapest, Ace at $87, has no
// known under-25 fee; Turo's $202 has it included. The answer leads with Turo's total, and says not to guess.
const { cheapestKnownFee, youngDriverLead } = await import('../server/deals.js');
const den = [{ low: 87, feeKnown: false, odd: false, line: '1. $87 total via Booking.com — Volkswagen Passat, rental company Ace' },
  { low: 93, feeKnown: false, odd: false, line: '2. $93 total via Priceline — Toyota Corolla, rental company Ace' }];
const turo = { price: 202, desc: '2011 Ford Focus, Aurora, CO — https://turo.com/us/en/car-rental/united-states/aurora-co/ford/focus/2463993' };
const known = cheapestKnownFee(den, turo, 21);
const lead = known && youngDriverLead(known, 21);
check('young driver: Turo\'s fee-included price beats cheaper cars with an unknown fee', known?.low === 202 && /^\$202 total via Turo/.test(known.line));
check('young driver: the answer leads, and says never to estimate the fee', /^FOR A DRIVER AGED 21: .*\$202 total via Turo/.test(lead) && /never with an estimated fee/.test(lead), lead);
const withFee = [...den, { low: 160, feeKnown: true, odd: false, line: '3. $100 total via Kayak — Kia Rio, rental company Hertz + under-25 fee' }, { low: 120, feeKnown: true, odd: true, line: '4. $60 total via X [UNUSUALLY LOW]' }];
check('young driver: a known-fee rental under Turo wins; an unusually low one only if nothing else', cheapestKnownFee(withFee, turo, 21)?.low === 160 && cheapestKnownFee([withFee[3]], null, 21)?.low === 120);
check('young driver: nothing known and no Turo gives no lead', cheapestKnownFee(den, null, 21) === null);

// Google Hotels' list and fee wording (planted bugs went unnoticed, mutate.mjs 2026-11-01). A stand-in
// browser returns made-up hotels; site health goes to a temporary folder, never data/.
{
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  process.env.AGENT_STUDIO_DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'hotels-'));
  const { googleHotels, feeFrom } = await import('../server/deals.js');
  const items = [{ name: 'Cheap Motel', price: 59, rating: '3.9 (812)' }, { name: 'Four Inn', price: 88, rating: '4.0 (120)' }, { name: 'Nice Suites', price: 95, rating: '4.6 (2,001)' }];
  const out = await googleHotels({ extract: async () => ({ items: items.map((h) => ({ ...h })) }) }, { where: 'Albuquerque', checkin: '2027-01-23', checkout: '2027-01-26', nights: 3 });
  check('Google Hotels: cheapest first, with the nights\' total', /^- \$59\/night \(about \$177 for 3 nights/m.test(out) && out.indexOf('Cheap Motel') < out.indexOf('Four Inn'), out);
  check('Google Hotels: the cheapest rated 4/5 or better is exactly 4.0, not the 3.9 one', /rated 4\/5 or better: \$88\/night — Four Inn/.test(out), out);
  check('Google Hotels: nothing read, nothing said', (await googleHotels({ extract: async () => ({ items: [] }) }, { where: 'X', checkin: '2027-01-01', checkout: '2027-01-02', nights: 1 })) === '');
  check('fees: "$25/day" and "$20 to $30 per day" are per-day ranges', JSON.stringify(feeFrom({ fact: 'Young renter fee $25/day' })) === '{"perDay":[25,25]}' && JSON.stringify(feeFrom({ fact: '$20 to $30 per day' })) === '{"perDay":[20,30]}');
  check('fees: "included" is included, "not included" isn\'t', feeFrom({ fact: 'Underage fee included in rate' })?.included === true && feeFrom({ fact: 'Fee not included' })?.varies === true && feeFrom(null) === null);
  // 2026-11-09, a real ABQ search for a 23-year-old member: the waiver was filed as "varies".
  const w = feeFrom({ fact: 'The daily young renter fee is waived for USAA members', source: 'https://example.com/members' });
  check('fees: "waived for <group>" is a waiver with its condition and source', w?.waived === true && w.condition === 'USAA members' && w.source === 'https://example.com/members');
  check('fees: "not waived", "does not waive", "cannot be waived" are not waivers', ['The fee is not waived for members', 'Hertz does not waive the fee', 'The fee cannot be waived', 'No waiver; fee varies'].every((fact) => !feeFrom({ fact })?.waived));
  // 2026-11-10: the same fact, re-saved in other words, was missed; an unrelated offer must not count.
  const w2 = feeFrom({ fact: 'USAA members aged 18-24 receive a waiver for the young renter fee', source: 'https://example.com/members' });
  check('fees: "<group> receive a waiver for the young renter fee" is a waiver with its condition', w2?.waived === true && w2.condition === 'USAA members aged 18-24');
  check('fees: "waives the under-25 fee for <group>" is a waiver with its condition', feeFrom({ fact: 'Hertz waives the under-25 fee for AAA members' })?.condition === 'AAA members');
  check('fees: a hedged or unrelated waiver is not a known fee', ['The free single upgrade offer (which often waives fees) ends on December 31, 2026', 'The young renter fee may be waived for members', 'Late return charges are waived for members', 'The standard young renter fee applies to renters under 25 unless specifically waived by a partnership'].every((fact) => feeFrom({ fact })?.varies === true));
  const rows = [{ low: 38, feeKnown: false, odd: false, line: '1. $38 total — Trax, rental company Thrifty' }, { low: 40, feeKnown: true, waived: true, odd: false, line: '2. $40 total — Kia Niro, rental company Hertz (under-25 fee WAIVED for USAA members: …)' }];
  const k = cheapestKnownFee(rows, null, 23);
  check('young driver: a waived-fee car is the known-fee answer, with the condition and no form filling', k?.low === 40 && /\$40 total — Kia Niro.*when the waiver condition applies.*do not fill in/.test(youngDriverLead(k, 23)));
  check('young driver: a lead without a waiver says nothing about one', !/waiver/.test(lead));
}

// Booking.com knows US places by their full state name: "Rio Rancho, NM" found no hotels (act-7, 2026-11-01).
{
  const { bookingPlace: b } = await import('../server/deals.js');
  check('Booking.com place: "Rio Rancho, NM" and "Albuquerque, NM, USA" are spelled out', b('Rio Rancho, NM') === 'Rio Rancho, New Mexico, United States' && b('Albuquerque, NM, USA') === 'Albuquerque, New Mexico, United States' && b('Rio Rancho, new mexico') === 'Rio Rancho, New Mexico, United States');
  check('Booking.com place: other places stay as written', b('Paris, France') === 'Paris, France' && b('Denver') === 'Denver' && b('Washington, DC') === 'Washington, DC');
}

console.log(failed ? `\n${failed} check(s) failed` : '\nall checks passed');
process.exit(failed ? 1 : 0);
