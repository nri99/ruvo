// Driving distance and time between places (OSRM's public router on OpenStreetMap data; places found
// with Open-Meteo's geocoder, as for weather). Asked whether driving Springfield-Atlanta was cheaper than
// flying, an agent guessed the distance (it priced gas for ~1,400 miles instead of ~640) and answered
// wrong. Only place names and coordinates are sent.
import { findPlace } from './weather.js';

const label = (p) => p.label || [p.name, p.admin1, p.country_code === 'US' ? '' : p.country].filter(Boolean).join(', ');

// The map's name index (Nominatim) for landmarks and addresses; null if it has nothing.
async function mapSearch(q) {
  try {
    const res = await fetch(`https://nominatim.openstreetmap.org/search?q=${encodeURIComponent(q)}&format=jsonv2&limit=1&addressdetails=1`, { headers: { 'user-agent': 'AgentStudio/1.0 (personal assistant)' }, signal: AbortSignal.timeout(20000) });
    const e = res.ok ? (await res.json())[0] : null;
    if (!e) return null;
    const a = e.address || {};
    const name = e.name || [a.house_number, a.road].filter(Boolean).join(' ') || e.display_name.split(',')[0];
    return { latitude: Number(e.lat), longitude: Number(e.lon), label: [...new Set([name, a.city || a.town || a.village || a.hamlet, a.state].filter(Boolean))].join(', '), spot: true };
  } catch { return null; }
}

// A city, a landmark or an address. The city geocoder knows only towns: an itinerary from Red Rocks
// to the Denver Art Museum failed (l2-itinerary, 2026-10-23), and a near-miss name got another town.
export async function findSpot(text) {
  const first = String(text).split(',')[0].trim().toLowerCase();
  const city = await findPlace(text).catch(() => null);
  if (city && city.name.toLowerCase() === first && !/\d/.test(first)) return city;
  return (await mapSearch(text)) || city || findPlace(text);
}

// { a, b, r } for a drive: the two places found and OSRM's fastest route (r: distance m, duration s).
export async function route(from, to) {
  // "Red Rocks" to "Denver, CO": a bare name is looked up in the other end's state (it was found in
  // California, 1,220 miles away).
  const near = (x, y) => (!String(x).includes(',') && String(y).includes(',') ? `${x}, ${String(y).split(',').slice(1).join(',').trim()}` : x);
  const a = await findSpot(near(from, to));
  const b = await findSpot(near(to, from)); // one at a time: the map index allows one request a second
  const url = `https://router.project-osrm.org/route/v1/driving/${a.longitude},${a.latitude};${b.longitude},${b.latitude}?overview=false`;
  const res = await fetch(url, { signal: AbortSignal.timeout(20000), headers: { 'user-agent': 'AgentStudio/1.0 (personal assistant)' } });
  if (!res.ok) throw new Error(`routing service error ${res.status}`);
  return { a, b, r: (await res.json()).routes?.[0] };
}

export async function drive({ from, to, round_trip }) {
  if (!from || !to) throw new Error('Give from and to: cities, landmarks or addresses, e.g. "Columbus, OH" and "Chicago, IL".');
  const { a, b, r } = await route(from, to);
  if (!r) throw new Error(`No driving route found from ${label(a)} to ${label(b)}.`);
  const miles = r.distance / 1609.344;
  const hours = r.duration / 3600;
  const hm = (h) => `${Math.floor(h)} h ${Math.round((h % 1) * 60)} min`;
  const lines = [`Driving ${label(a)} to ${label(b)} (${a.spot || b.spot ? 'from the places named' : 'city centers'}, fastest route, no traffic): ${Math.round(miles)} miles (${Math.round(r.distance / 1000)} km), about ${hm(hours)}.`];
  if (round_trip) lines.push(`Round trip: ${Math.round(miles * 2)} miles, about ${hm(hours * 2)} of driving.`);
  lines.push('Times are without traffic or stops; add about 10-15 minutes per 2 hours for breaks. Source: OpenStreetMap routing (router.project-osrm.org).');
  return lines.join('\n');
}

// The itinerary tool: a day-by-day frame for a trip, built in code, so the times can't run backwards.
// The 9B model wrote l2-itinerary (Denver, land 1:15 PM, fly home 9:30 AM) with Day 1 copied into
// every day, a hotel check-in and check-out each day, and the departure morning after 11:00 PM; sent
// back twice, it rewrote the same mistakes (2026-10-23). Here the fixed parts come from the flights
// (car pick-up, one hotel check-in and check-out, car return and airport two hours before the flight),
// each sight gets its own time on a day, and drive times are real (OSRM) when they can be read. The
// agent fills in meals, hours and details around it.

const pad = (n) => String(n).padStart(2, '0');
// "2027-03-12 1:15 PM", "2027-03-12 13:15", "2027-03-12T13:15" -> Date (local), or null.
export function parseTime(s) {
  const m = String(s || '').trim().match(/^(\d{4})-(\d\d)-(\d\d)[ T]+(\d{1,2})(?::(\d\d))?\s*(am|pm)?$/i);
  if (!m) return null;
  let h = Number(m[4]);
  if (m[6]) h = (h % 12) + (/pm/i.test(m[6]) ? 12 : 0);
  return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), h, Number(m[5] || 0));
}
export const clock = (d) => `${((d.getHours() + 11) % 12) + 1}:${pad(d.getMinutes())} ${d.getHours() < 12 ? 'AM' : 'PM'}`;
const add = (d, min) => new Date(d.getTime() + min * 60000);
const at = (day, h, m = 0) => new Date(day.getFullYear(), day.getMonth(), day.getDate(), h, m);
const dayName = (d) => d.toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' });

// sights: [{ name, hours }] (hours at the place, default 2.5). drives: { airport, [sight name]: minutes
// from where the user stays }. Returns { days: [{ date, items: [{ time, text }] }], notes }.
export function planFrame({ arrive, depart, sights = [], car = true, drives = {} }) {
  const land = parseTime(arrive);
  const leave = parseTime(depart);
  if (!land || !leave || leave <= land) throw new Error('Give arrive and depart as "YYYY-MM-DD h:mm AM/PM" (the flight landing and the flight home), depart after arrive.');
  const toAirport = Number(drives.airport) || 30;
  const days = [];
  for (let d = at(land, 0); d <= leave; d = add(d, 24 * 60)) days.push({ date: d, items: [] });
  const first = days[0];
  const last = days[days.length - 1];
  const put = (day, time, text) => day.items.push({ time, text });

  // Arrival: car, then the first free time.
  put(first, land, 'Flight lands');
  let free = add(land, car ? 45 : 30);
  if (car) put(first, free, 'Pick up the rental car');
  free = add(free, toAirport);
  // Departure: at the airport 2 hours before the flight, the car returned on the way.
  const atAirport = add(leave, -120);
  const leaveHotel = add(atAirport, -(toAirport + 15));

  // Free windows: day 1 after arrival until 7 PM; full days 10 AM-7 PM (most sights open at 10); the last day until leaving.
  const windows = days.map((day) => {
    if (day === first && day === last) return null;
    if (day === first) return { day, start: free, end: at(day.date, 19) };
    if (day === last) return { day, start: at(day.date, 10), end: add(leaveHotel, -30) };
    return { day, start: at(day.date, 10), end: at(day.date, 19) };
  }).filter((w) => w && w.end - w.start >= 90 * 60000);

  // Each sight in the first window it fits, full days first so arrival day isn't crowded.
  const order = [...windows.filter((w) => w.day !== first && w.day !== last), ...windows.filter((w) => w.day === first), ...windows.filter((w) => w.day === last)];
  const place = (list) => {
    for (const w of windows) Object.assign(w, { at: w.start, n: 0 });
    const placed = [], left = [];
    for (const s of list) {
      const hours = Number(s.hours) || 2.5, drive = Number(drives[s.name]) || 25;
      // The least-planned day it fits (one sight a day before doubling up), full days first.
      const w = order.filter((x) => x.end - add(x.at, drive) >= hours * 3600000).sort((a, b) => a.n - b.n)[0];
      if (!w) { left.push(s.name); continue; }
      const arriveAt = add(w.at, drive);
      placed.push({ w, s, hours, drive, start: w.at, arriveAt });
      w.n++;
      w.at = add(arriveAt, hours * 60 + 30);
    }
    return { placed, left, ends: windows.map((w) => w.at) };
  };
  // In the order given; when that leaves something out, the longest first: short sights had taken every full day and
  // a 6-hour park "didn't fit" a trip with two of them (2026-12-24).
  let best = place(sights);
  if (best.left.length) {
    const need = (s) => (Number(s.hours) || 2.5) * 60 + (Number(drives[s.name]) || 25);
    const again = place([...sights].sort((a, b) => need(b) - need(a)));
    if (again.left.length < best.left.length) best = again;
  }
  const unplaced = best.left;
  windows.forEach((w, i) => { w.start = best.ends[i]; });
  for (const { w, s, hours, drive, start, arriveAt } of best.placed) {
    put(w.day, start, `Drive to ${s.name} (about ${drive} min)`);
    put(w.day, arriveAt, `${s.name} (about ${hours} h; check its hours and tickets)`);
  }
  // One check-in: after arrival day's last plans, and not before the usual 3 PM.
  const dayOne = windows.find((w) => w.day === first);
  const after = dayOne ? dayOne.start : free;
  put(first, new Date(Math.max(after, at(first.date, 15))), 'Check in at the hotel (one hotel for the whole stay)');
  if (last !== first) {
    put(last, leaveHotel, 'Check out of the hotel and drive to the airport');
    if (car) put(last, add(atAirport, -15), 'Return the rental car');
    put(last, atAirport, 'At the airport (2 hours before the flight)');
    put(last, leave, 'Flight home departs');
  }
  for (const day of days) day.items.sort((a, b) => a.time - b.time);
  const notes = [unplaced.length ? `Didn't fit: ${unplaced.join(', ')} (no free window long enough).` : '', 'Drive times are from where you stay; meals and rest go in the gaps.'].filter(Boolean);
  return { days, notes,unplaced };
}

export function formatFrame({ days, notes,unplaced=[],unverifiedDrives=0 }) {
  const body = days.map((d, i) => [`Day ${i + 1} (${dayName(d.date)})${i === 0 ? ' — arrival' : i === days.length - 1 ? ' — departure' : ''}`, ...d.items.map((x) => `- ${clock(x.time)} — ${x.text}`), ...(d.items.length ? [] : ['- Free day'])].join('\n'));
  const lines=[...body, [...notes, 'Keep this order and these fixed times (flights, car, the one check-in and check-out); add details and meals, check each sight\'s hours, and say if something doesn\'t fit.'].join('\n')].join('\n\n').split('\n');
  lines.splice(1,0,`COUNTS: SIGHTS NOT SCHEDULED=${unplaced.length}; DRIVE TIMES NOT LOOKED UP=${unverifiedDrives}`);
  if(unverifiedDrives)lines.splice(2,0,'LIMIT: Missing drive times use planning assumptions, not measured routes. Verify them before travelling.');
  return lines.join('\n');
}

// The tool: drive times looked up (from the city to each sight and the airport) when possible.
export async function itinerary({ arrive, depart, sights, city, airport, car = true }, route) {
  const list = (Array.isArray(sights) ? sights : String(sights || '').split(/;|,(?![^(]*\))/)).map((s) => (typeof s === 'string' ? { name: s.trim() } : s)).filter((s) => s.name);
  const drives = {};
  if (city && route) {
    const mins = async (to) => { try { const { r } = await route(city, to); return r ? Math.round(r.duration / 60) : null; } catch { return null; } };
    if (airport) drives.airport = await mins(airport);
    for (const s of list.slice(0, 6)) drives[s.name] = await mins(s.name);
  }
  return formatFrame({...planFrame({ arrive, depart, sights: list, car, drives }),unverifiedDrives:list.filter(s=>!Number.isFinite(drives[s.name])).length+Number(!Number.isFinite(drives.airport))});
}
