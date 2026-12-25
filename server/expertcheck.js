import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { STATES, milesBetween } from './weather.js';

const TIMINGS = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'data', 'expert-timings.jsonl');

// The expert's final check (agent.js expertCorrect) and the booking-channel rule it and the review apply.
// 2026-11-12, real car answer: "The $40 total from Kayak already includes the waiver" and "Book through
// Kayak's Hertz deal", for a USAA member's under-25 fee. USAA's waiver comes only with a Hertz booking made
// through USAA's offer link; booked on Kayak, the young-driver fee applies.

export const BOOKING_CHANNEL_RULE = 'Member discounts and fee waivers (USAA, AAA, AARP, Costco, military, student, corporate or discount codes) apply only when the booking is made the way the program says, usually through the member\'s own link, code or the company\'s site: a price from a booking or comparison site (Kayak, Priceline, Expedia, Booking.com, Hotwire and the like) does not include them unless that result says so. An answer that says such a price includes the discount or waiver, or that sends the user to book on that site to get it, is wrong: mark it as an unsupported claim; the answer must say where to book to get the discount and that the price there can differ.';

const MEMBER = /\b(usaa|aaa|aarp|costco|sam'?s club|military|veteran|student|corporate|cdp|member(?:ship)?|discount code)\b/i;
const PERK = /\b(waiv\w*|discount\w*|no (?:young|under[- ]?25|underage)[\w -]{0,20}fee)\b/i;
const SITE = /\b(kayak|priceline|expedia|booking\.com|hotwire|orbitz|travelocity|cheaptickets|economybookings|carrentals\.com|rentalcars\.com|autoslash|discovercars|airportrentalcars|trip\.com|hotels\.com|agoda)\b/i;
// Words that make a sentence a condition or a warning rather than a claim ("only if you book through USAA",
// "not on Kayak", "the price there can differ").
const HEDGE = /\b(not|n't|never|only|unless|instead|rather than|if you book|must book|need to book|requires?|differ\w*|may|might|check)\b/i;
const INCLUDES = /\b(includ\w*|already|applied|applies|reflect\w*|with (?:the|your) (?:usaa |aaa |member )?(?:waiver|discount))\b/i;

const sentences = (text) => String(text || '').replace(/\*\*|__|`/g, '').split(/\n+|(?<=[.!?])\s+/).map((s) => s.trim()).filter(Boolean);

// A member perk claimed for a booking site's price, or the user sent to that site to get it. Returns
// { claim, actual } or null. A correct answer ("book through USAA's Hertz link; Kayak's $40 is without
// the waiver") passes: conditions and warnings are not claims.
export function bookingChannelIssue(answer) {
  const lines = sentences(answer);
  // Words are read without links: a source link like hertz.com/.../usaa-everyday-savings is not advice to book there.
  const w = (t) => t.replace(/https?:\/\/\S+/g, ' ');
  // "The $40 total from Kayak already includes the waiver".
  const merged = lines.find((s) => SITE.test(s) && (MEMBER.test(w(s)) || /\bwaiv/i.test(w(s))) && PERK.test(w(s)) && INCLUDES.test(w(s)) && !HEDGE.test(w(s)));
  if (merged) return { claim: merged.slice(0, 200), actual: `a member discount or waiver is not included in ${merged.match(SITE)[1]}'s price; it applies only when booked the way the program says (its own link or code)` };
  // The perk is claimed as applying, and the only place to book is a booking site.
  const perk = lines.some((s) => MEMBER.test(w(s)) && PERK.test(w(s)) && !HEDGE.test(w(s)));
  const bookSite = lines.find((s) => /\bbook\w*|\breserve\b|\bview deal\b/i.test(w(s)) && SITE.test(s) && !HEDGE.test(w(s)));
  const bookMember = lines.some((s) => /\b(book\w*|reserve|deals?|offer|site|link|page|code|through|via|directly)\b/i.test(w(s)) && MEMBER.test(w(s)) && !SITE.test(s));
  if (perk && bookSite && !bookMember) return { claim: bookSite.slice(0, 200), actual: `the member discount or waiver does not come with a booking on ${bookSite.match(SITE)[1]}; say to book through the program's own link and that the price there can differ` };
  return null;
}

// A deal limited to another area, offered as one near the user (food run 2026-11-13T19-13: "Free entrée reward ...
// at participating Tampa Bay-area Chick-fil-A restaurants" in an answer for Springfield, TN 37172). Looks for
// "<Place>-area" / "<Place> area" / "only in <Place>" in each line and flags the place when the request names a
// different city. Returns [{ claim, actual }].
// A side item listed as the thing the user asked for (2026-11-14 g-pizza-under-20: "East Hill Pizza | Cheesy
// Bread - Large | $17.99" for "a large pizza for under $20"). For a few foods, a priced row naming a side and
// not the food itself is flagged. Returns [{ claim, actual }].
const SIDES = {
  pizza: { is: /\b(pizzas?|pies?|pepperoni|margherita|supreme|cheese pizza|meat ?lovers?|hawaiian|neapolitan|calzone)\b/i, side: /\b(cheesy ?bread|bread ?sticks?|garlic (?:bread|knots)|knots|wings?|salad|soda|drinks?|dessert|cookies?|brownies?|dip)\b/i },
  burger: { is: /\b(burgers?|whopper|big mac|cheeseburger|quarter pounder|patty)\b/i, side: /\b(fries|onion rings|shakes?|nuggets|drinks?|soda|sundae|cookies?)\b/i },
  taco: { is: /\b(tacos?)\b/i, side: /\b(chips|queso|guac(?:amole)?|nachos|churros?|drinks?|soda)\b/i },
};
export function wrongItemIssues(answer, request = '') {
  const want = Object.keys(SIDES).find((k) => new RegExp(`\\b${k}s?\\b`, 'i').test(request));
  if (!want) return [];
  const { is, side } = SIDES[want];
  return String(answer).split('\n')
    .filter((l) => /\$\s?\d/.test(l) && side.test(l.replace(new RegExp(`\\b${want}\\s+(?:place|shop|restaurant|co|company|joint|hut|express)\\b`, 'gi'), '')) && !is.test(l.replace(/\*\*[^*]*\*\*|^\s*\|?\s*[^|]*?\b(?:pizza|burger|taco)\b[^|]*\|/i, '')))
    .slice(0, 3)
    .map((l) => ({ claim: l.replace(/\*\*/g, '').trim().slice(0, 200), actual: `this item is a side (${l.match(side)[0]}), not a ${want}; list a ${want} instead or leave this place out` }));
}

export function wrongAreaIssues(answer, request = '') {
  // Also covers the other request mismatch, a side item listed as the food asked for (wrongItemIssues): both
  // reach the agent through the same check (agent.js factClaims).
  const items = wrongItemIssues(answer, request);
  const req = String(request);
  const city = req.match(/\bnear\s+([A-Z][a-zA-Z]+(?:\s[A-Z][a-zA-Z]+)?)/)?.[1] || req.match(/\b([A-Z][a-zA-Z]+(?:\s[A-Z][a-zA-Z]+)?),\s*[A-Z]{2}\b/)?.[1];
  if (!city) return items;
  const out = [...items];
  const seen = new Set();
  const re = /\b((?:[A-Z][a-zA-Z.]+\s){0,2}[A-Z][a-zA-Z.]+)[- ]area\b|\bonly (?:in|at|for) ((?:[A-Z][a-zA-Z.]+\s){0,2}[A-Z][a-zA-Z.]+)/g;
  for (const line of String(answer).split('\n')) {
    for (const m of line.matchAll(re)) {
      const place = (m[1] || m[2]).replace(/^(?:Participating|The|In|At|For|Select)\s/, '').trim();
      if (!place || seen.has(place) || /^(?:Metro|Local|Your|This|That|Greater|Bay|Service|Delivery|Coverage)$/i.test(place)) continue;
      if (place.toLowerCase().includes(city.toLowerCase()) || city.toLowerCase().includes(place.toLowerCase())) continue;
      if (req.toLowerCase().includes(place.toLowerCase())) continue; // a place the user named
      seen.add(place);
      out.push({ claim: line.replace(/\*\*/g, '').trim().slice(0, 200), actual: `this is limited to the ${place} area, not near ${city}; leave it out or say plainly that it doesn't apply there` });
    }
  }
  return out;
}

// Addresses far from the ZIP the user asked about. 2026-12-22 l19-cheap-gym: "gyms near ZIP 37172" (Springfield) was
// answered with four gyms in a city 90 miles away, and every check passed it. The distance is measured between the two
// ZIPs' centers, never guessed from their digits: a ZIP whose center isn't known is not judged.
const NEAR_ZIP = /\b(?:near|nearby|around|in|within|close to|closest to|nearest(?: to)?|by|serving)\b[^.?!\n]{0,60}?\b(\d{5})\b(?!\d|-\d{3}-)/gi;
const STATE_ZIP = new RegExp(`\\b(?:${Object.entries(STATES).flat().join('|')})\\.?,?\\s+(\\d{5})(?:-\\d{4})?\\b`, 'g');
export function requestZip(request) {
  const all = new Set([...String(request).matchAll(/\b\d{5}\b/g)].map((m) => m[0]));
  const near = [...String(request).matchAll(NEAR_ZIP)].map((m) => m[1]).filter((z) => new RegExp(`(?:\\bZIP(?:\\s*code)?\\s*:?\\s*|\\b[A-Z]{2}\\s+|\\b(?:near|around|in|by|to)\\s+)${z}\\b`, 'i').test(request));
  return all.size === 1 && near.length ? near[0] : null;
}
// The address ZIPs worth measuring: a ZIP with the same first three digits is the same mail area, so it is close by.
export function farZipCandidates(answer, request) {
  const home = requestZip(request);
  if (!home) return [];
  const city = String(request).match(/\b([A-Z][a-zA-Z]+(?:\s[A-Z][a-zA-Z]+)?),?\s+[A-Z]{2}\s+\d{5}\b/)?.[1]?.toLowerCase();
  const out = new Map();
  for (const line of String(answer).split('\n')) {
    // A distance on the line ("Murfreesboro, 48 miles away") tells the user it is far; a city the user named is their choice.
    if (/\b\d+(?:\.\d+)?\s*(?:mi|miles?|km|min(?:utes?)?|hours?|hrs?)\b/i.test(line) || (city && line.toLowerCase().includes(city))) continue;
    for (const m of line.matchAll(STATE_ZIP)) if (m[1].slice(0, 3) !== home.slice(0, 3) && !out.has(m[1])) out.set(m[1], line);
  }
  return [...out].map(([zip, line]) => ({ zip, line }));
}
export function zipAreaIssues(answer, request, centers) {
  const home = requestZip(request), at = home && centers?.get(home);
  if (!at) return [];
  const asked = Number(String(request).match(/\bwithin\s+(\d+)\s*(?:mi|miles?)\b/i)?.[1] || 0);
  const far = farZipCandidates(answer, request).map((c) => ({ ...c, center: centers.get(c.zip) })).filter((c) => c.center)
    .map((c) => ({ ...c, miles: Math.round(milesBetween(at, c.center)) })).filter((c) => c.miles > Math.max(40, asked * 1.25));
  if (!far.length) return [];
  const town = (c) => c.name.replace(/ \(ZIP \d+\)$/, '');
  const real = `${town(at)}${at.admin1 ? `, ${at.admin1}` : ''}`;
  return [{ claim: far.map((c) => c.zip).join(', '), actual: `ZIP ${home} is ${real}, but the answer lists addresses in ${[...new Set(far.map((c) => town(c.center) === 'ZIP' ? `ZIP ${c.zip} (about ${c.miles} miles away)` : `${town(c.center)} (${c.zip}, about ${c.miles} miles away)`))].join(', ')}; search for ${real} instead and replace them` }];
}

const TRAVELER_WORDS = { two: 2, three: 3, four: 4, five: 5, six: 6 };
const EXCLUDED_HEADING_RE = /^\s*#*\s*(?:options?|flights?|hotels?|deals?|results?|listings?)?\s*(?:excluded|skipped|over budget|above budget|closest options?|couldn'?t find|did not meet|not under)\b[^\n]*:?\s*$/im;

// Flags options presented as matching a multi-traveler budget when their explicit total or implied N * per-person
// total exceeds the user's total budget cap (e.g. "$198/person ($396 total)" claimed for "2 people ... $300 or under").
export function budgetMismatchIssues(answer, request = '') {
  const req = String(request || '');
  const countMatch = req.match(/\b(?:for\s+)?(\d+|two|three|four|five|six)\s+(?:people|persons?|travelers?|passengers?|adults?|guests?|tickets?)\b/i);
  const nRaw = countMatch?.[1]?.toLowerCase();
  const n = nRaw ? (TRAVELER_WORDS[nRaw] || Number(nRaw)) : 0;
  if (!(n >= 2 && n <= 20)) return [];

  const capMatch = req.match(/\b(?:under|below|at most|max(?:imum)?|up to|budget(?: of)?|no more than)\s*\$\s?(\d[\d,]*(?:\.\d{2})?)\b/i)
    || req.match(/\$\s?(\d[\d,]*(?:\.\d{2})?)\s*(?:or\s+(?:under|less|below)|max(?:imum)?|total|budget)\b/i);
  if (!capMatch) return [];
  const cap = Number(String(capMatch[1] || capMatch[2]).replace(/,/g, ''));
  if (!(cap > 0)) return [];
  const near = req.slice(capMatch.index, Math.min(req.length, capMatch.index + capMatch[0].length + 24));
  if (/\b(?:per\s*person|each|a\s*person|pp)\b|\/\s*(?:person|pp|ea(?:ch)?)\b/i.test(near)) return [];

  const body = String(answer || '').replace(/\*\*/g, '');
  const cut = body.search(EXCLUDED_HEADING_RE);
  const head = cut >= 0 ? body.slice(0, cut) : body;
  const out = [];
  for (const line of head.split('\n')) {
    const clean = line.trim();
    if (!clean || !/\$\s?\d/.test(clean)) continue;
    if (/\b(?:over\s+(?:your\s+|the\s+)?(?:\$\s?\d[\d,]*\s+)?(?:budget|cap|limit)|exceeds|above\s+(?:your\s+|the\s+)?\$?\d|not under|none (?:met|under|found)|no (?:flights?|options?|hotels?) (?:found )?under|couldn'?t find)\b/i.test(clean)) continue;

    let badAmount = null;
    let reason = '';
    const explicitTotal = clean.match(/\$\s?(\d[\d,]*(?:\.\d{2})?)\s*total\b|\btotal[:\s]+\$\s?(\d[\d,]*(?:\.\d{2})?)\b|(?:for\s+\d+|[×x]\s*\d+\s*=)\s*\$\s?(\d[\d,]*(?:\.\d{2})?)\b/i);
    if (explicitTotal) {
      const total = Number(String(explicitTotal[1] || explicitTotal[2] || explicitTotal[3]).replace(/,/g, ''));
      if (total > cap * 1.001) {
        badAmount = total;
        reason = `$${total.toLocaleString('en-US')} total for ${n} travelers exceeds your $${cap.toLocaleString('en-US')} total budget`;
      }
    }
    if (!badAmount) {
      const perPerson = clean.match(/\$\s?(\d[\d,]*(?:\.\d{2})?)\s*(?:\/\s*(?:person|pp|traveler|pax|each)|per\s+(?:person|traveler|adult|ticket)|each)\b/i);
      if (perPerson) {
        const pp = Number(String(perPerson[1]).replace(/,/g, ''));
        const total = Math.round(pp * n * 100) / 100;
        if (total > cap * 1.001) {
          badAmount = total;
          reason = `$${pp.toLocaleString('en-US')}/person × ${n} = $${total.toLocaleString('en-US')} total, which exceeds your $${cap.toLocaleString('en-US')} total budget`;
        }
      }
    }
    if (badAmount) {
      out.push({
        claim: clean.slice(0, 200),
        actual: `${reason}; do not present it as under $${cap.toLocaleString('en-US')} total — either list options whose combined total for ${n} is <= $${cap.toLocaleString('en-US')} or state clearly that none met the total budget`,
      });
      if (out.length >= 3) break;
    }
  }
  return out;
}

// The experiment "call the big model only when needed" (2026-11-13) needs to know, per real run, whether the
// expert changed anything on answers the automatic checks found clean. One JSON line per expert step in
// data/review-log.jsonl: the step, the request, the answer it read, what the automatic checks flagged, and the
// expert's result (problems found, or whether it rewrote the answer). Local only.
const REVIEW_LOG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'data', 'review-log.jsonl');
export function logReview(entry) {
  try {
    fs.appendFileSync(REVIEW_LOG, JSON.stringify({ at: new Date().toISOString(), ...entry }) + '\n');
  } catch { /* optional */ }
}

// Where an expert call's time went, for the notice and data/expert-timings.jsonl (2026-11-12, the user:
// "analyze the performance of the big model"). stats is llm.js chat()'s: promptTokens, cachedTokens,
// promptPerSec, outputTokens, tokensPerSec. What reading and writing don't explain is the model swap
// (loading the big model, then the agent's own model again on its next step).
// The same split as numbers, kept on the event so a task's time can be added up (seconds; other = loading the model,
// swapping it onto the GPU and waiting, which no token count shows).
export function timingParts(startedMs, stats, endedMs = Date.now()) {
  const seconds = (endedMs - startedMs) / 1000;
  const readSeconds = stats?.promptTokens && stats.promptPerSec ? stats.promptTokens / stats.promptPerSec : 0;
  const writeSeconds = stats?.outputTokens && stats.tokensPerSec ? stats.outputTokens / stats.tokensPerSec : 0;
  const r = (n) => +n.toFixed(1);
  return { seconds: r(seconds), readSeconds: r(readSeconds), writeSeconds: r(writeSeconds), otherSeconds: r(Math.max(0, seconds - readSeconds - writeSeconds)) };
}
export function expertTiming(kind, model, startedMs, stats, endedMs = Date.now()) {
  const total = (endedMs - startedMs) / 1000;
  const read = stats?.promptTokens && stats.promptPerSec ? stats.promptTokens / stats.promptPerSec : 0;
  const write = stats?.outputTokens && stats.tokensPerSec ? stats.outputTokens / stats.tokensPerSec : 0;
  const other = Math.max(0, total - read - write);
  const t = (s) => (s >= 60 ? `${Math.floor(s / 60)}m${String(Math.round(s % 60)).padStart(2, '0')}s` : `${Math.round(s)}s`);
  const text = `${t(total)}${stats ? `: read ${stats.promptTokens || 0} tokens${stats.promptPerSec ? ` at ${stats.promptPerSec} tok/s` : ''}, wrote ${stats.outputTokens || 0}${stats.tokensPerSec ? ` at ${stats.tokensPerSec} tok/s` : ''}, loading and waiting ${t(other)}` : ''}`;
  try {
    fs.mkdirSync(path.dirname(TIMINGS), { recursive: true });
    fs.appendFileSync(TIMINGS, JSON.stringify({ at: new Date(endedMs).toISOString(), kind, model, seconds: +total.toFixed(1), readSeconds: +read.toFixed(1), writeSeconds: +write.toFixed(1), otherSeconds: +other.toFixed(1), ...(stats || {}) }) + '\n');
  } catch { /* timing is optional */ }
  return text;
}

// What a correction removed (2026-11-15): the final check rewrote 17 of 30 answers, and a phone comparison's fix
// of one wrong Pixel price also dropped the iPhone's 256 GB and 512 GB rows. Prices and links in the original but
// not in the correction count as "explained" when the expert's reasoning (before CORRECTED ANSWER) names them.
// Rows (table rows and list lines with a price or link) of the original that have no close match in the correction
// (60% of their words) are dropped; a dropped row is "explained" when the reasoning names one of its prices or links.
export function lossyCorrection(original, corrected, reply = '') {
  const valsIn = (s) => [...String(s).matchAll(/https?:\/\/[^\s)\]|>*]+|\$\s?\d[\d,]*(?:\.\d\d)?/g)].map((m) => m[0].replace(/[.,;:]+$/, '').replace(/\s/g, ''));
  const words = (s) => new Set(String(s).toLowerCase().replace(/https?:\/\/\S+/g, ' ').match(/[a-z0-9$.,]+/g) || []);
  const rows = (s) => String(s).split('\n').filter((l) => /\$\s?\d|https?:\/\//.test(l) && !/^\s*\|?[\s:|-]+\|?\s*$/.test(l));
  const after = rows(corrected).map(words);
  const close = (w) => after.some((a) => { let same = 0; for (const x of w) if (a.has(x)) same++; return same / Math.max(w.size, 1) >= 0.6; });
  const reasoning = String(reply).split('CORRECTED ANSWER:')[0];
  // 2026-11-15 job search #3: the expert removed "D2B ... Remote (Africa Only)" for a US user, naming the company and
  // the restriction but no price or link, and the removal was blocked. A row also counts as explained when the
  // reasoning names one of its distinctive capitalized words (a company, a place), not a common heading word.
  const COMMON = /^(Remote|Pay|Link|Apply|Why|Not|Stated|Total|Price|Hour|Year|Posted|Requires|Experience|Security|Support|Specialist|Engineer|Analyst|Technician|Senior|Junior|With|From|The|And|For)$/i;
  const capWords = (row) => (String(row).replace(/https?:\/\/\S+/g, ' ').match(/\b[A-Z][A-Za-z0-9&.-]{2,}\b/g) || []).filter((w) => !COMMON.test(w));
  const named = (row) => valsIn(row).some((v) => reasoning.includes(v) || (v.startsWith('$') && new RegExp(`\\$\\s?${v.slice(1).replace(/[.]/g, '\\.')}(?![\\d])`).test(reasoning)))
    || capWords(row).some((w) => new RegExp(`\\b${w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`).test(reasoning));
  const dropped = rows(original).filter((r) => !close(words(r)));
  const firstVal = (r) => valsIn(r).find((v) => v.startsWith('$')) || valsIn(r)[0];
  return { explained: dropped.filter(named).map(firstVal), unexplained: dropped.filter((r) => !named(r)) };
}

// The answer to show after the final check: the correction, unless it drops 2+ prices or links it never called
// wrong; then the original answer stays, with the expert's named problems as a note.
// Values a correction removed although the tools returned them (2026-11-15 g-mexican-dinner: the final check
// replaced Yelp's "7955 N Center Hwy" and "(615) 696-3232" with "Not confirmed (the page snippet was truncated)":
// its review packet was cut, the agent's evidence was not). Phones, street addresses, prices and links.
export function sourcedRemovals(original, corrected, evidence = '') {
  const digits = (s) => String(s).replace(/\D/g, '');
  const ev = String(evidence), evLow = ev.toLowerCase(), evDigits = digits(ev);
  const after = String(corrected), afterLow = after.toLowerCase(), afterDigits = digits(after);
  const out = [];
  for (const m of String(original).matchAll(/\(?\b\d{3}\)?[\s.-]\d{3}[\s.-]\d{4}\b/g)) { const d = digits(m[0]); if (evDigits.includes(d) && !afterDigits.includes(d)) out.push(m[0]); }
  for (const m of String(original).matchAll(/\b\d{2,6}\s+(?:[NSEW]\.?\s+)?[A-Z][\w.]*(?:\s+[A-Z][\w.]*){0,3}\s+(?:St|Street|Ave|Avenue|Blvd|Hwy|Highway|Rd|Road|Dr|Drive|Ln|Lane|Pkwy|Way|Ct|Pl)\b\.?/g)) { const a = m[0].toLowerCase(); if (evLow.includes(a) && !afterLow.includes(a)) out.push(m[0]); }
  for (const m of String(original).matchAll(/https?:\/\/[^\s)\]|>*]+|\$\s?\d[\d,]*(?:\.\d\d)?/g)) { const v = m[0].replace(/[.,;:]+$/, ''); if (ev.includes(v) && !after.includes(v)) out.push(v); }
  return [...new Set(out)];
}

export function correctedOrNoted(original, corrected, reply = '', evidence = '') {
  if (!corrected) return null;
  const { explained, unexplained } = lossyCorrection(original, corrected, reply);
  const sourced = evidence ? sourcedRemovals(original, corrected, evidence).filter((v) => !String(reply).split('CORRECTED ANSWER:')[0].includes(v)) : [];
  if (unexplained.length < 2 && !sourced.length) return corrected;
  const note = explained.length
    ? `${explained.slice(0, 4).join(', ')} may be wrong or not backed by a source; check ${explained.length > 1 ? 'them' : 'it'} before relying on ${explained.length > 1 ? 'them' : 'it'}.`
    : 'a correction was suggested, but it would have removed details from the answer, so the answer is shown as written; check prices and links before relying on them.';
  return `${String(original).trimEnd()}\n\n**Expert check:** ${note}`;
}

// The corrected answer from the expert's reply, or null for "ANSWER OK", an empty or unreadable reply.
export function expertCorrection(out) {
  const text = String(out || '').replace(/<think>[\s\S]*?<\/think>/g, '').trim();
  const at = text.lastIndexOf('CORRECTED ANSWER:');
  if (at < 0) return null;
  const body = text.slice(at + 'CORRECTED ANSWER:'.length).replace(/\n\s*END\s*$/, '').replace(/^\s*END\s*$/m, '').trim();
  return body.length >= 20 ? body : null;
}

// A reply that is the model reasoning out loud instead of an answer (2026-11-17 c-feature-freeship run 7: "Wait, that
// can't be right. ... Let me re-read the feedback one more time... Hmm, unless..." was the whole final answer). Two or
// more such markers in a reply count; one "Actually," in a real answer does not.
const ALOUD = [/(^|\n)\s*(?:Wait|Hmm+|Hm+|Huh|Okay so|OK so)\b[,.!:]/i, /\bLet me (?:re-?read|re-?think|think|reconsider|look at (?:this|that) again|check again)\b/i, /\b(?:that|this) can'?t be right\b/i, /\bunless the (?:feedback|reviewer|request) (?:is|means|says)\b/i, /\bI think (?:the feedback|the reviewer|it'?s) (?:actually|saying)\b/i, /\bone more time\.\.\./i, /\.\.\.\s*$/];
export function thinkingAloud(text) {
  const t = String(text || '');
  if (t.trim().length < 40) return false;
  return ALOUD.filter((re) => re.test(t)).length >= 2;
}

// Review findings that call a computed number wrong when a test the agent wrote asserts that number and the last run
// after the last edit passed (2026-11-17 c-feature-freeship: the review said "total = 54 EUR is incorrect"; 50 EUR =
// USD 55.56, +8% tax = USD 60.00, x0.9 = EUR 54.00, and test.js asserted 54 and passed). An executed test outranks the
// reviewer's mental arithmetic. Only findings that call a value wrong, and only values a passing assertion contains.
const WRONG_VALUE = /\b(incorrect|wrong|miscalculat\w*|should be|is not|isn't|does not equal|doesn't equal|off by)\b/i;
export function testedValueFindings(found = [], msgs = []) {
  if (!cleanRunFindings(['syntax error'], msgs).length) return []; // no clean run after the last edit
  const asserted = new Set();
  for (const m of msgs) for (const c of m.tool_calls || []) {
    if (!['write_file', 'edit_file'].includes(c.function?.name)) continue;
    let a = c.function?.arguments || {}; if (typeof a === 'string') { try { a = JSON.parse(a); } catch { a = {}; } }
    if (!/test|spec/i.test(String(a.path || ''))) continue;
    const texts = [a.content, a.new_text, ...(Array.isArray(a.edits) ? a.edits.map((e) => e?.new_text) : [])].filter(Boolean).map(String);
    for (const t of texts) for (const line of t.split('\n')) if (/assert|expect\(|toBe|toEqual|===/.test(line)) for (const n of line.match(/-?\d+(?:\.\d+)?/g) || []) asserted.add(Number(n));
  }
  if (!asserted.size) return [];
  // Tightened the same night (c-feature-freeship rerun): real findings read "the `>= 50` comparison is wrong" and "the EUR
  // test asserts total = 50, which is incorrect" and would have matched a loose number search. Only a number inside a
  // quote of the answer counts, and a finding that says a test or assertion is wrong is never dropped: a test written
  // to agree with buggy code passes too.
  return found.filter((f) => WRONG_VALUE.test(f) && !/\b(asserts?|assertions?|the tests?\b[^.]{0,40}\b(?:incorrect|wrong)|test (?:case|expects?))\b/i.test(f)
    && [...String(f).matchAll(/["“]([^"”]{0,80})["”]/g)].some((q) => (q[1].match(/-?\d+(?:\.\d+)?/g) || []).some((n) => asserted.has(Number(n)))));
}

// A percentage in a coding answer backed by the same rate written as a decimal in code the agent read: 6% <-> 0.06,
// 10% <-> 0.1, 0% <-> a value of 0 (2026-11-16 c-trace-pricing-bugs: "defaulted to 0%" was sent back as unsourced
// although tax.js reads `OR: 0` and `?? 0`, and the extra loop ran the task past its time limit).
export function codeRateBacked(value, evidence = []) {
  const m = String(value).match(/^\s*(\d+(?:\.\d+)?)\s*%\s*$/);
  if (!m) return false;
  const n = Number(m[1]);
  const code = evidence.filter((e) => /^(read_file|search_files|edit_file|write_file) /.test(e)).join('\n');
  if (!code) return false;
  if (n === 0) return /(?:[:=]|\?\?|\|\|)\s*0(?:\.0+)?(?![\d.])/.test(code);
  const dec = (n / 100).toString(); // 6 -> "0.06", 10 -> "0.1"
  const forms = [dec, dec.replace(/^0/, '')].map((f) => f.replace('.', '\\.'));
  return new RegExp(`(?<![\\d.])(?:${forms.join('|')})(?![\\d])`).test(code);
}

// Review findings that say the code is broken when the agent's last run, made after its last code edit, exited 0
// (2026-11-16 top_items.py: the big reviewer called `from collections import defaultdict; defaultdict(float)` a
// syntax error; the script had just run and printed the right totals). A clean run outranks a reading.
const BROKEN_CLAIM = /\b(syntax errors?|won'?t run|would not run|wouldn'?t run|will not run|does not run|doesn'?t run|fails? to (run|execute|import)|prevent(s|ing)? (it from running|execution)|NameError|ImportError|ModuleNotFoundError|not defined|cannot be executed)\b/i;
export function cleanRunFindings(found = [], msgs = []) {
  let lastRun = null, lastEdit = -1, i = 0;
  const results = new Map(msgs.filter((m) => m.role === 'tool').map((m) => [m.tool_call_id, String(m.content || '')]));
  for (const m of msgs) {
    for (const c of m.tool_calls || []) {
      i++;
      const name = c.function?.name;
      if (['run_command', 'run_python'].includes(name)) lastRun = { i, out: results.get(c.id) || '' };
      if (['write_file', 'edit_file'].includes(name)) lastEdit = i;
    }
  }
  if (!lastRun || lastRun.i < lastEdit || !/\bexit code 0\b/.test(lastRun.out) || /Traceback|SyntaxError|\bError:/.test(lastRun.out)) return [];
  return found.filter((f) => BROKEN_CLAIM.test(f));
}
