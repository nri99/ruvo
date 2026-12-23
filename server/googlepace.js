// Google Flights and its Explore page send a home connection an "unusual traffic" page after too many quick searches
// (about 250 in half an hour, 2026-12-22), and then the user's own Google searches ask for checks too. So Ruvo counts its
// searches, stops well before that, and once Google says so leaves it alone for a while. It never works around the page.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const PER_HOUR = 40;
export const REST_HOURS = 3;
const HOUR = 3600000;
const FILE = () => path.join(process.env.AGENT_STUDIO_DATA || path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'data'), 'google-travel.json');
const read = () => { try { const d = JSON.parse(fs.readFileSync(FILE(), 'utf8')); return { until: Number(d.until) || 0, at: Array.isArray(d.at) ? d.at : [] }; } catch { return { until: 0, at: [] }; /* nothing searched yet */ } };
const write = (d) => { fs.mkdirSync(path.dirname(FILE()), { recursive: true }); fs.writeFileSync(`${FILE()}.tmp`, JSON.stringify(d)); fs.renameSync(`${FILE()}.tmp`, FILE()); };
const clock = (t) => new Date(t).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });

// Why no Google travel search may run now, or ''.
export function googleRests(now = Date.now()) {
  const d = read(), lately = d.at.filter((t) => now - t < HOUR && t <= now);
  if (d.until > now) return `Google asked this PC to slow down, so Ruvo is leaving Google Flights alone until ${clock(d.until)}. This is not "no flights": nothing was searched. Don't retry it before then or open Google another way`;
  if (lately.length >= PER_HOUR) return `Ruvo has made ${lately.length} Google Flights searches in the last hour, its limit (more gets this PC blocked). It can search again at ${clock(lately[0] + HOUR)}. This is not "no flights": nothing was searched`;
  return '';
}
export function countGoogle(now = Date.now()) {
  const d = read();
  write({ ...d, at: [...d.at.filter((t) => now - t < HOUR), now] });
}
// True when what went wrong is Google's own check; it then rests.
export function noteGoogleBlock(error, now = Date.now()) {
  if (!/unusual traffic|captcha|blocks automated|automated quer|not a robot|\/sorry\//i.test(String(error || ''))) return false;
  write({ ...read(), until: now + REST_HOURS * HOUR });
  return true;
}
