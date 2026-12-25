// Weather forecasts as exact numbers (Open-Meteo: free, no account or key). An agent asked for
// tomorrow's weather read wttr.in's text-art chart and answered 87°F with a 46% chance of rain when the
// forecast was 69°F and 3%. Only the place name and coordinates are sent.
export const STATES = {
  AL: 'Alabama', AK: 'Alaska', AZ: 'Arizona', AR: 'Arkansas', CA: 'California', CO: 'Colorado', CT: 'Connecticut', DE: 'Delaware',
  FL: 'Florida', GA: 'Georgia', HI: 'Hawaii', ID: 'Idaho', IL: 'Illinois', IN: 'Indiana', IA: 'Iowa', KS: 'Kansas', KY: 'Kentucky',
  LA: 'Louisiana', ME: 'Maine', MD: 'Maryland', MA: 'Massachusetts', MI: 'Michigan', MN: 'Minnesota', MS: 'Mississippi',
  MO: 'Missouri', MT: 'Montana', NE: 'Nebraska', NV: 'Nevada', NH: 'New Hampshire', NJ: 'New Jersey', NM: 'New Mexico',
  NY: 'New York', NC: 'North Carolina', ND: 'North Dakota', OH: 'Ohio', OK: 'Oklahoma', OR: 'Oregon', PA: 'Pennsylvania',
  RI: 'Rhode Island', SC: 'South Carolina', SD: 'South Dakota', TN: 'Tennessee', TX: 'Texas', UT: 'Utah', VT: 'Vermont',
  VA: 'Virginia', WA: 'Washington', WV: 'West Virginia', WI: 'Wisconsin', WY: 'Wyoming', DC: 'District of Columbia',
};
const CODES = {
  0: 'clear', 1: 'mostly clear', 2: 'partly cloudy', 3: 'cloudy', 45: 'fog', 48: 'freezing fog', 51: 'light drizzle', 53: 'drizzle',
  55: 'heavy drizzle', 56: 'freezing drizzle', 57: 'freezing drizzle', 61: 'light rain', 63: 'rain', 65: 'heavy rain',
  66: 'freezing rain', 67: 'freezing rain', 71: 'light snow', 73: 'snow', 75: 'heavy snow', 77: 'snow grains',
  80: 'light showers', 81: 'showers', 82: 'heavy showers', 85: 'snow showers', 86: 'heavy snow showers',
  95: 'thunderstorms', 96: 'thunderstorms with hail', 99: 'thunderstorms with hail',
};

async function getJson(url) {
  const res = await fetch(url, { signal: AbortSignal.timeout(20000) });
  if (!res.ok) throw new Error(`weather service error ${res.status}`);
  return res.json();
}

// "City ST 12345" / "City ST" / "City, ST 12345" -> { name, qualifier, zip }. 2026-11-12: "Springfield TN
// 37172" and "Springfield TN" were looked up as one name and failed ten times in a food-deals run.
export function parseLocation(location) {
  let text = String(location || '').trim();
  const zip = text.match(/\b(\d{5})(?:-\d{4})?\s*$/)?.[1] || null;
  if (zip) text = text.replace(/,?\s*\b\d{5}(?:-\d{4})?\s*$/, '').trim();
  let [name, ...rest] = text.split(',').map((s) => s.trim()).filter(Boolean);
  if (name && !rest.length) {
    const names = Object.values(STATES).join('|');
    const m = name.match(new RegExp(`^(.+?)\\s+(${Object.keys(STATES).join('|')}|${names})$`, 'i'));
    if (m) { name = m[1].trim(); rest = [m[2]]; }
  }
  return { name: name || '', qualifier: rest.join(' ').toLowerCase(), zip };
}

// The ZIP the user gave for the same city, when the agent left it out: asked for deals "near Springfield,
// TN 37172", the agent searched places in "Springfield TN" and listed downtown restaurants (2026-11-12).
export function withZip(location, request = '') {
  const { name, zip } = parseLocation(location);
  if (zip || !name) return location;
  const m = String(request).match(new RegExp(`\\b${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b[\\s,]+(?:[A-Za-z]{2}|[A-Z][a-z]+)?[\\s,]*(\\d{5})\\b`, 'i'));
  return m ? `${String(location).trim()} ${m[1]}` : location;
}

const UA = { 'user-agent': 'AgentStudio/1.0 (local assistant)' };

// A US ZIP code's center (OpenStreetMap; only the ZIP is sent), so distances count from the user's part
// of town, not downtown: a ZIP's center can be 7 miles from the city's. null when it can't be read.
const zipCenters = new Map(); // ZIP -> its center, for this run of Ruvo
async function zipCenter(zip) {
  if (zipCenters.has(zip)) return zipCenters.get(zip);
  try {
    const res = await fetch(`https://nominatim.openstreetmap.org/search?postalcode=${zip}&country=us&format=jsonv2&limit=1&addressdetails=1`, { headers: UA, signal: AbortSignal.timeout(15000) });
    const [p] = res.ok ? await res.json() : [];
    if (!p?.lat) return null;
    const a = p.address || {};
    const center = { name: `${a.town || a.city || a.suburb || a.village || 'ZIP'} (ZIP ${zip})`, latitude: Number(p.lat), longitude: Number(p.lon), admin1: a.state, country_code: 'US', country: 'United States', zip };
    zipCenters.set(zip, center);
    return center;
  } catch { return null; }
}
// The centers of a few ZIP codes, looked up one at a time and kept (see zipAreaIssues in expertcheck.js). One that
// can't be read is left out, so nothing is ever judged on a guess.
export async function loadZipCenters(zips) {
  for (const zip of [...new Set(zips)].slice(0, 6)) await zipCenter(zip);
  return zipCenters;
}
export const knownZipCenters = () => zipCenters;

export function milesBetween(a, b) {
  const rad = Math.PI / 180;
  const x = Math.sin(((b.latitude - a.latitude) * rad) / 2) ** 2 + Math.cos(a.latitude * rad) * Math.cos(b.latitude * rad) * Math.sin(((b.longitude - a.longitude) * rad) / 2) ** 2;
  return 2 * 3958.8 * Math.asin(Math.sqrt(x));
}

// A ZIP that isn't in the city written with it. 2026-12-22 l19-cheap-gym: asked for gyms near ZIP 37172 (Springfield), the
// agent put another city's name with the ZIP, was quietly given Springfield's gyms, and answered with
// the other city's, 90 miles away. cities: every place of that name in the state given. Returns the warning, or ''.
export function zipCityMismatch(name, center, cities) {
  if (!name || !center || !cities?.length) return '';
  const nearest = Math.min(...cities.map((c) => milesBetween(center, c)));
  if (!(nearest > 25)) return '';
  const real = `${center.name.replace(/ \(ZIP \d+\)$/, '')}, ${center.admin1 || ''}`.replace(/, $/, '');
  return `WRONG CITY: ZIP ${center.zip} is ${real}, not ${name} (about ${Math.round(nearest)} miles away). This result is for ZIP ${center.zip}. If the user gave the ZIP, search for ${real} from now on, and leave out places in ${name}.`;
}

// "Springfield, TN" / "Springfield, Tennessee" / "Paris, France" / "Springfield TN 37172" -> the best matching place.
export async function findPlace(location) {
  const { name, qualifier, zip } = parseLocation(location);
  if (!name && !zip) throw new Error('Give location: a city, e.g. "Columbus, OH".');
  if (zip) {
    const z = await zipCenter(zip);
    if (z) {
      // The time zone comes from the city lookup (the forecast needs it); the ZIP gives the spot.
      const city = name ? await getJson(`https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(name)}&count=20&language=en&format=json&countryCode=US`).catch(() => null) : null;
      const st = STATES[qualifier.toUpperCase()]?.toLowerCase() || qualifier;
      const cities = (city?.results || []).filter((c) => !st || String(c.admin1 || '').toLowerCase() === st);
      const mismatch = zipCityMismatch(name, z, cities);
      // The city's time zone only when the ZIP is in that city.
      return { ...z, timezone: mismatch ? undefined : (cities[0] || city?.results?.[0])?.timezone, ...(mismatch ? { mismatch } : {}) };
    }
    if (!name) throw new Error(`ZIP code ${zip} could not be found. Give the city too, e.g. "Springfield, TN".`);
  }
  const state = STATES[qualifier.toUpperCase()]?.toLowerCase() || qualifier;
  const j = await getJson(`https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(name)}&count=10&language=en&format=json`);
  const match = (p) => !state || [p.admin1, p.country, p.country_code].some((x) => x && (x.toLowerCase() === state || x.toLowerCase().startsWith(state)));
  let places = j.results || [];
  // The first ten are the biggest worldwide: "Springfield, TN" wasn't among them, and the user was told Missouri's weather
  // (2026-12-24). With a state or country given and no match, ask for the name with it.
  const usState = Object.values(STATES).find((s) => s.toLowerCase() === state);
  if (state && places.length && !places.some(match)) {
    const more = await getJson(`https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(`${name}, ${usState || qualifier}`)}&count=20&language=en&format=json`); // a failed lookup is said, never told as "no such town"
    // Another town of that state can come back too: only the same name counts.
    const same = (more.results || []).filter((p) => match(p) && String(p.name).toLowerCase() === name.toLowerCase());
    if (same.length) places = same;
    // A town in another state is a wrong answer, not a near one. (Provinces like "ON" can't be compared, so those stay.)
    else if (usState) throw new Error(`No place called "${name}" was found in ${usState} (there is one in ${[...new Set(places.map((p) => p.admin1 || p.country).filter(Boolean))].slice(0, 3).join(', ')}). Check the state, or give the ZIP code or a larger city nearby.`);
  }
  // A misspelled name ("Sprngfield TN" found nothing, 2026-11-19 tool tour): places starting with its first letters
  // (in its state, when given), and the closest spelling within 2 letters.
  if (!places.length && name.length >= 5) {
    // Four letters first ("Spri"): three ("Spr") brings too many places worldwide for Springfield to be among them.
    const lists = await Promise.all([4, 3].map((n) => getJson(`https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(name.slice(0, n))}&count=100&language=en&format=json`).catch(() => null)));
    const want = name.toLowerCase();
    const scored = lists.flatMap((l) => l?.results || []).filter(match).map((p) => ({ p, d: editDistance(want, String(p.name).toLowerCase()) })).filter((x) => x.d <= 2).sort((a, b) => a.d - b.d || (b.p.population || 0) - (a.p.population || 0));
    if (scored.length) places = [scored[0].p];
  }
  if (!places.length) throw new Error(`No place called "${name}" was found. Check the spelling, or try a nearby larger city.`);
  return places.find(match) || places[0];
}
// Letters to change, add or remove to turn a into b (Levenshtein).
export function editDistance(a, b) {
  const row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let prev = row[0]; row[0] = i;
    for (let k = 1; k <= b.length; k++) { const t = row[k]; row[k] = Math.min(row[k] + 1, row[k - 1] + 1, prev + (a[i - 1] === b[k - 1] ? 0 : 1)); prev = t; }
  }
  return row[b.length];
}

export async function forecast({ location, days = 3, request = '' }) {
  if (/\b(typical|climate|normals|usually|average|historical)\b/i.test(request)) return 'This tool provides only the current short-range forecast, not typical weather or climate normals. Do not use this week\'s daily figures for another month. Research an authoritative climatology source for the requested place and period; if unavailable, say not listed.';
  const p = await findPlace(location);
  const us = p.country_code === 'US';
  const n = Math.min(Math.max(Math.round(Number(days) || 3), 1), 16);
  const params = new URLSearchParams({
    latitude: p.latitude, longitude: p.longitude, timezone: p.timezone || 'auto', forecast_days: String(n),
    current: 'temperature_2m,apparent_temperature,weather_code,wind_speed_10m,relative_humidity_2m',
    daily: 'weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max,precipitation_sum,wind_speed_10m_max,sunrise,sunset',
    ...(us ? { temperature_unit: 'fahrenheit', wind_speed_unit: 'mph', precipitation_unit: 'inch' } : {}),
  });
  const w = await getJson(`https://api.open-meteo.com/v1/forecast?${params}`);
  const t = us ? '°F' : '°C';
  const wind = us ? 'mph' : 'km/h';
  const rain = us ? 'in' : 'mm';
  const place = [p.name, p.admin1, p.country_code === 'US' ? '' : p.country].filter(Boolean).join(', ');
  const c = w.current || {};
  const lines = [`Weather for ${place} (local time zone ${w.timezone}), from Open-Meteo at ${new Date().toLocaleString('en-US', { timeZone: w.timezone, dateStyle: 'medium', timeStyle: 'short' })}:`];
  if (c.temperature_2m !== undefined) lines.push(`Now: ${Math.round(c.temperature_2m)}${t} (feels like ${Math.round(c.apparent_temperature)}${t}), ${CODES[c.weather_code] || 'unknown'}, wind ${Math.round(c.wind_speed_10m)} ${wind}, humidity ${c.relative_humidity_2m}%`);
  const d = w.daily || {};
  const today = d.time?.[0];
  lines.push(`Forecast period: ${d.time?.[0] || 'not listed'} through ${d.time?.at(-1) || 'not listed'}. These daily values are valid only for these dates; they are not monthly climate normals.`);
  for (let i = 0; i < (d.time?.length || 0); i++) {
    const date = new Date(`${d.time[i]}T12:00:00`);
    const label = i === 0 ? 'Today' : i === 1 ? 'Tomorrow' : date.toLocaleDateString('en-US', { weekday: 'long' });
    lines.push(`${label} (${date.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' })}): high ${Math.round(d.temperature_2m_max[i])}${t}, low ${Math.round(d.temperature_2m_min[i])}${t}, ${CODES[d.weather_code[i]] || 'unknown'}, chance of rain ${d.precipitation_probability_max[i] ?? '?'}%, rain ${d.precipitation_sum[i]} ${rain}, wind up to ${Math.round(d.wind_speed_10m_max[i])} ${wind}, sunrise ${d.sunrise[i].slice(11)}, sunset ${d.sunset[i].slice(11)}`);
  }
  if (p.mismatch) lines.unshift(p.mismatch);
  if (!today) lines.push('(No daily forecast returned.)');
  lines.push(`Source: https://open-meteo.com (${p.latitude.toFixed(2)}, ${p.longitude.toFixed(2)})`);
  return lines.join('\n');
}
