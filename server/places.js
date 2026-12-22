// Nearby places from OpenStreetMap (free, no account or key): dentists, pharmacies, mechanics,
// groceries and so on, with address, phone, website and opening hours, nearest first. Agents used to
// scrape Google Maps or Yelp (which blocks them) for this. Only the place type and the city's
// coordinates are sent (Overpass API); the city is found with the weather tool's geocoder.
import { findPlace } from './weather.js';

// Common words -> OpenStreetMap tags.
const KINDS = [
  [/dentist|dental/, 'amenity=dentist'], [/pharmac|drug ?store|chemist/, 'amenity=pharmacy'],
  [/urgent care|clinic|walk-?in/, 'amenity=clinic'], [/hospital|emergency room|\ber\b/, 'amenity=hospital'],
  [/doctor|physician|family medicine|pediatrician/, 'amenity=doctors'], [/vet(erinar)?/, 'amenity=veterinary'],
  [/gas station|gas|fuel/, 'amenity=fuel'], [/ev charg|charging station/, 'amenity=charging_station'],
  [/grocer|supermarket/, 'shop=supermarket'], [/coffee|cafe|café/, 'amenity=cafe'], [/fast food/, 'amenity=fast_food'],
  [/restaurant|food|dinner|lunch/, 'amenity=restaurant'], [/bar\b|pub/, 'amenity=bar'], [/bank\b/, 'amenity=bank'], [/atm/, 'amenity=atm'],
  [/library/, 'amenity=library'], [/post office/, 'amenity=post_office'], [/police/, 'amenity=police'],
  [/gym|fitness/, 'leisure=fitness_centre'], [/park\b/, 'leisure=park'], [/playground/, 'leisure=playground'],
  [/hotel/, 'tourism=hotel'], [/motel/, 'tourism=motel'], [/campground|camping|campsite/, 'tourism=camp_site'],
  [/mechanic|auto repair|car repair/, 'shop=car_repair'], [/tire/, 'shop=tyres'], [/car wash/, 'amenity=car_wash'],
  [/hardware/, 'shop=hardware'], [/laundr/, 'shop=laundry'], [/dry clean/, 'shop=dry_cleaning'],
  [/barber/, 'shop=hairdresser'], [/hair ?(salon|dresser)|salon/, 'shop=hairdresser'], [/pet (store|shop)/, 'shop=pet'],
  [/electronics/, 'shop=electronics'], [/phone (store|repair)|mobile phone/, 'shop=mobile_phone'], [/bakery/, 'shop=bakery'],
  [/convenience/, 'shop=convenience'], [/thrift|second ?hand/, 'shop=second_hand'], [/bike|bicycle/, 'shop=bicycle'],
  [/child ?care|day ?care|kindergarten|preschool/, 'amenity=childcare'], [/school/, 'amenity=school'],
  [/church|place of worship|mosque|synagogue|temple/, 'amenity=place_of_worship'], [/parking/, 'amenity=parking'],
];

const SERVERS = ['https://overpass-api.de/api/interpreter', 'https://overpass.kumi.systems/api/interpreter', 'https://overpass.private.coffee/api/interpreter', 'https://maps.mail.ru/osm/tools/overpass/api/interpreter'];

const miles = (a, b, c, d) => {
  const R = 3958.8, rad = Math.PI / 180;
  const x = Math.sin(((c - a) * rad) / 2) ** 2 + Math.cos(a * rad) * Math.cos(c * rad) * Math.sin(((d - b) * rad) / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(x));
};

export async function findPlaces({ what, location, radius_miles: radiusMiles = 5, limit = 10 }) {
  const q = String(what || '').trim().toLowerCase();
  if (!q) throw new Error('Give what: the kind of place, e.g. "dentist", "pharmacy", "mechanic", or a name like "Walgreens".');
  const place = await findPlace(location);
  const radius = Math.min(25, Math.max(0.5, Number(radiusMiles) || 5)) * 1609;
  const tag = KINDS.find(([re]) => re.test(q))?.[1];
  const where = `${place.name}${place.admin1 ? `, ${place.admin1}` : ''}`;
  // A known kind searches by its map tag (Overpass); a name ("Walgreens", "Trader Joe's") searches
  // the map's name index (Nominatim), which is fast where a name scan on Overpass times out.
  // When every Overpass mirror is busy (all four were, in a test run), the name index still finds
  // most kinds of place by their word ("pharmacy", "dentist").
  // Urgent care is a clinic whose name or tags say so: amenity=clinic alone listed a dialysis center, an ENT practice and
  // an OB-GYN program for "urgent care near 32401" (2026-11-19 tool tour). Few exist, so the search widens to 15 miles.
  const urgent = URGENT.test(q);
  let found, reach = radius;
  if (urgent) {
    // One search out to 15 miles (nearest first): asking again wider doubled the wait when the map servers were busy (94 s).
    reach = Math.max(radius, 15 * 1609);
    found = await urgentCare(place, reach);
  } else found = (tag ? await byTag(tag, place, radius) : null) ?? await byName(q, place, radius, tag);
  if (found === null) throw new Error(`The OpenStreetMap map servers are busy. Use web_search "${q} near ${location}" instead.`);
  const rows = found.filter((r) => r.name && !addressName(r) && r.dist <= reach / 1609 + 0.5).sort((a, b) => a.dist - b.dist).slice(0, Math.min(25, Number(limit) || 10));
  if (urgent && !rows.length) return `${place.mismatch ? `${place.mismatch}\n` : ''}No urgent care is tagged on OpenStreetMap within ${Math.round(reach / 1609)} miles of ${where} (many aren't). Use web_search "urgent care near ${location}".`;
  if (!rows.length) return `${place.mismatch ? `${place.mismatch}\n` : ''}No ${q} found within ${Math.round(radius / 1609)} miles of ${where} on OpenStreetMap. Try a bigger radius_miles, another word, or web_search "${q} near ${location}".`;
  return [place.mismatch || '', `${rows.length} ${q} result(s) within ${Math.round(reach / 1609)} miles of ${where}, nearest first (from OpenStreetMap, distances in a straight line from ${place.zip ? `the center of ZIP ${place.zip}` : 'the city center'}; hours and phone numbers are community-entered, so confirm before going):`,
    ...rows.map((r, i) => `${i + 1}. ${r.name} (${r.dist.toFixed(1)} mi)${r.addr ? ` — ${r.addr}` : ''}${r.phone ? ` — ${r.phone}` : ''}${r.hours ? ` — hours: ${r.hours}` : ''}${r.web ? ` — ${r.web}` : ''}`),
    rows.length < 5 ? `OpenStreetMap often misses businesses: for a fuller list, also web_search "${q} near ${location}".` : '',
    'OpenStreetMap has no ratings or reviews: for those, use web_search with the name.'].filter(Boolean).join('\n');
}

const URGENT = /urgent care|walk-?in|immediate care/;
const URGENT_NAMES = 'urgent|walk.?in|immediate care|express care|convenient care|minute ?clinic|quick ?care|after.?hours|prompt care|carespot|patient first|fast ?track';
// A map entry whose "name" is only its house number or its street ("8105", "Creighton Road" with no number) is an
// unnamed building, not a business someone can look up.
export const addressName = (r) => /^\d+[a-z]?$/i.test(String(r.name).trim()) || (!!r.street && String(r.name).trim().toLowerCase() === r.street.trim().toLowerCase());
async function urgentCare(place, radius) {
  const around = `(around:${Math.round(radius)},${place.latitude},${place.longitude})`;
  const els = await overpass(`[out:json][timeout:25];(nwr["amenity"~"^(clinic|doctors|hospital)$"]["name"~"${URGENT_NAMES}",i]${around};nwr["healthcare"]["name"~"${URGENT_NAMES}",i]${around};nwr["healthcare:speciality"~"urgent",i]${around};nwr["urgent_care"="yes"]${around};);out center tags 80;`);
  if (els) return els.map((e) => row(e.tags || {}, e.lat ?? e.center?.lat, e.lon ?? e.center?.lon, place));
  // Every Overpass mirror busy: the name index, keeping only names that say urgent care / walk-in.
  const named = await byName('urgent care', place, radius);
  return named && named.filter((r) => new RegExp(URGENT_NAMES, 'i').test(r.name));
}
const UA = { 'user-agent': 'AgentStudio/1.0 (local assistant)' };
const row = (t, lat, lon, place, addr) => ({
  name: t.name || t.brand || '', dist: lat ? miles(place.latitude, place.longitude, Number(lat), Number(lon)) : 99,
  addr: addr || [[t['addr:housenumber'], t['addr:street']].filter(Boolean).join(' '), t['addr:city'], t['addr:state'], t['addr:postcode']].filter(Boolean).join(', '),
  phone: t.phone || t['contact:phone'] || '', web: t.website || t['contact:website'] || '', hours: t.opening_hours || '',
  street: t['addr:street'] || '',
});

// An Overpass query's elements, or null when no server answered. The public Overpass servers are often
// busy (502/504/429) and slow (20+ s for a small query, 2026-10-24): all are asked at once and the first
// answer wins; one after another, they timed out in turn and a Portland coffee search came back with nothing.
export async function overpass(query) {
  const ask = async (server) => {
    const res = await fetch(server, { method: 'POST', body: `data=${encodeURIComponent(query)}`, headers: { ...UA, 'content-type': 'application/x-www-form-urlencoded' }, signal: AbortSignal.timeout(45000) });
    if (!res.ok) throw new Error(`${res.status}`);
    return (await res.json()).elements || [];
  };
  return Promise.any(SERVERS.map(ask)).catch(() => null);
}

async function byTag(tag, place, radius) {
  const [k, v] = tag.split('=');
  const els = await overpass(`[out:json][timeout:25];nwr["${k}"="${v}"](around:${Math.round(radius)},${place.latitude},${place.longitude});out center tags 80;`);
  return els && els.map((e) => row(e.tags || {}, e.lat ?? e.center?.lat, e.lon ?? e.center?.lon, place));
}

// A known kind asks by its map type first (amenity=cafe): the word itself often names nothing on the
// map. With every Overpass mirror timing out, "coffee" found 0 places in Portland by name, and the type
// "cafe" found 25 (tool-bench, 2026-11-03).
async function byName(q, place, radius, tag = '') {
  const d = radius / 111000; // degrees, roughly
  const box = [place.longitude - d * 1.3, place.latitude + d, place.longitude + d * 1.3, place.latitude - d].join(',');
  const asks = [...(tag ? [`amenity=${encodeURIComponent(tag.split('=')[1].replace(/_/g, ' '))}`] : []), `q=${encodeURIComponent(q)}`];
  try {
    let found = null;
    for (const ask of asks) {
      const res = await fetch(`https://nominatim.openstreetmap.org/search?${ask}&viewbox=${box}&bounded=1&format=jsonv2&limit=25&extratags=1&addressdetails=1`, { headers: UA, signal: AbortSignal.timeout(25000) });
      if (!res.ok) continue;
      found = await res.json();
      if (found.length) break;
    }
    if (!found) return null;
    return found.map((e) => {
      const a = e.address || {};
      const addr = [[a.house_number, a.road].filter(Boolean).join(' '), a.city || a.town || a.village, a.state, a.postcode].filter(Boolean).join(', ');
      return row({ ...(e.extratags || {}), name: e.name || e.display_name.split(',')[0] }, e.lat, e.lon, place, addr);
    });
  } catch { return null; }
}
