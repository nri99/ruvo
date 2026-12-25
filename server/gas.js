// Gas prices near a ZIP or city: deal_search kind "gas". GasBuddy's own search page lists the nearby
// stations with the price drivers last reported, cheapest first. goal-5's gas task (2026-10-31) had the
// answer from a GasBuddy page on its 4th step and spent 20 more confirming ZIPs, then timed out.
// read(url) returns the page as text (the agent's browser: GasBuddy refuses plain requests);
// search(query) returns web results, used only to find the cheapest stations' own pages.

const FUELS = { regular: 1, midgrade: 2, mid: 2, plus: 2, premium: 3, diesel: 4 };

export const gasSearchUrl = (where, fuel = 'regular') => `https://www.gasbuddy.com/home?search=${encodeURIComponent(String(where).trim())}&fuel=${FUELS[String(fuel || 'regular').toLowerCase()] || 1}`;

// Stations as the page text lists them: name, review count, street, "City, ST", price, reporter, age.
export function parseStations(text) {
  const lines = String(text || '').split('\n').map((l) => l.trim()).filter(Boolean);
  const out = [];
  for (let i = 4; i < lines.length; i++) {
    const price = lines[i].match(/^\$(\d+\.\d{2})$/);
    if (!price || !/^[A-Za-z .'-]+, [A-Z]{2}$/.test(lines[i - 1]) || !/^\d+$/.test(lines[i - 3])) continue;
    const age = lines.slice(i + 1, i + 3).find((l) => /\bago$/i.test(l)) || '';
    out.push({ name: lines[i - 4], street: lines[i - 2], city: lines[i - 1], price: Number(price[1]), age });
  }
  // Same price: the fresher report first, so "cheapest" isn't a day-old price when another station reported it 14
  // minutes ago (2026-11-19 tool tour: Shell "1 day ago" was named over Circle K "14 minutes ago" at $2.95).
  return out.sort((a, b) => a.price - b.price || ageMinutes(a.age) - ageMinutes(b.age));
}
// "14 minutes ago" -> 14, "2 hours ago" -> 120, "1 day ago" -> 1440; unknown ages sort last.
export function ageMinutes(age) {
  const m = String(age || '').match(/(\d+|an?)\s*(second|minute|min|hour|hr|day|week)s?\b/i);
  if (!m) return Infinity;
  const n = /^an?$/i.test(m[1]) ? 1 : Number(m[1]);
  return n * ({ second: 1 / 60, minute: 1, min: 1, hour: 60, hr: 60, day: 1440, week: 10080 })[m[2].toLowerCase()];
}

// The station's own GasBuddy page from search results whose title names its street.
export function stationLink(results, station) {
  const street = station.street.toLowerCase();
  for (const m of String(results || '').matchAll(/^\s*\d+\.\s*(.+)\n\s*(https:\/\/www\.gasbuddy\.com\/station\/\d+)/gm)) {
    if (m[1].toLowerCase().includes(street)) return m[2];
  }
  return '';
}

// render(url): the page's whole text after it has loaded in the browser, for when the quick read came back
// before GasBuddy filled in its list: on 2026-11-08 the read held only the page's frame ("Florida Gas Price
// Stats"), every gas search said "no prices", and agents read the city page, where the review count runs
// into the address ("48" + "1905 E Walnut Rd" became "481905 E Walnut Rd" in goal-p2 and a real task).
export async function gasPrices({ where, fuel = 'regular' }, { read, search, render }) {
  if (!String(where || '').trim()) throw new Error('gas needs zip (5 digits) or where (a city, "Springfield, TN").');
  const url = gasSearchUrl(where, fuel);
  let stations = parseStations(await read(url)).slice(0, 8);
  if (!stations.length && render) stations = parseStations(await render(url).catch(() => '')).slice(0, 8);
  const kind = Object.keys(FUELS).find((k) => k === String(fuel || 'regular').toLowerCase()) || 'regular';
  if (!stations.length) return `GasBuddy showed no ${kind} prices near ${where} (${url}). Try the city name instead of the ZIP, or read that page with fetch_url.`;
  const links = await Promise.all(stations.slice(0, 3).map((s) => search(`site:gasbuddy.com ${s.name} ${s.street} ${s.city.replace(/, [A-Z]{2}$/, '')}`).then((r) => stationLink(r, s), () => '')));
  const rows = stations.map((s, i) => `${i + 1}. ${s.name} — ${s.street}, ${s.city} — $${s.price.toFixed(2)}/gal${s.age ? ` (reported ${s.age.toLowerCase()})` : ''} — ${links[i] || url}`);
  const best = stations[0];
  return `${kind[0].toUpperCase()}${kind.slice(1)} gas near ${where}, cheapest first, from GasBuddy (prices drivers reported; check the time since each report), read just now:\n${rows.join('\n')}\n\nAll of these are on ${url} (the stations near ${where}). Cheapest: ${best.name}, ${best.street}, ${best.city} at $${best.price.toFixed(2)}/gal.`;
}
