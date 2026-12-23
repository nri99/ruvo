// Phone and desktop notifications that arrive when Ruvo isn't open (Web Push). Before this,
// alerts only reached an open tab, so reminders, questions and finished scheduled tasks went unseen.
// Each browser that turns notifications on gives a subscription (an address at its vendor's push
// service: Google for Chrome, Apple for Safari, Mozilla for Firefox). Messages are encrypted for
// that browser (RFC 8291), so the push service carries them without being able to read them.
// Keys and subscriptions live in data/push.json.
import fs from 'node:fs';
import { writeFileAtomic } from './savefile.js';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import webpush from 'web-push';

const FILE = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'data', 'push.json');

function load() {
  let d;
  try { d = JSON.parse(fs.readFileSync(FILE, 'utf8')); } catch { d = null; }
  if (!d?.vapid?.publicKey) {
    d = { vapid: webpush.generateVAPIDKeys(), subs: [] };
    save(d);
  }
  d.subs ||= [];
  return d;
}
function save(d) {
  fs.mkdirSync(path.dirname(FILE), { recursive: true });
  writeFileAtomic(FILE, JSON.stringify(d, null, 1), { secret: true });
}

export function pushPublicKey() {
  return load().vapid.publicKey;
}

export function addSubscription(sub, device = '') {
  if (!sub?.endpoint || !/^https:\/\//.test(sub.endpoint) || !sub.keys?.p256dh || !sub.keys?.auth) throw new Error('Not a push subscription.');
  const d = load();
  d.subs = d.subs.filter((s) => s.endpoint !== sub.endpoint);
  d.subs.push({ endpoint: sub.endpoint, keys: { p256dh: sub.keys.p256dh, auth: sub.keys.auth }, device: String(device).slice(0, 120), added: new Date().toISOString() });
  save(d);
  return d.subs.length;
}

export function removeSubscription(endpoint) {
  const d = load();
  const before = d.subs.length;
  d.subs = d.subs.filter((s) => s.endpoint !== endpoint);
  if (d.subs.length !== before) save(d);
}

export function pushDevices() {
  return load().subs.map((s) => ({ device: s.device, added: s.added, endpoint: s.endpoint }));
}

// { title, body, tag, agentId } to every subscribed browser. A tag replaces an earlier notification
// with the same tag (the open page uses the same tags, so one event never shows twice). Expired
// subscriptions are dropped.
export async function sendPush(msg, { endpointFilter } = {}) {
  const d = load();
  if (!d.subs.length) return 0;
  const payload = JSON.stringify({ title: String(msg.title || 'Ruvo').slice(0, 120), body: String(msg.body || '').slice(0, 400), tag: msg.tag || undefined, agentId: msg.agentId || undefined });
  const subject = 'mailto:agent-studio@localhost';
  let sent = 0;
  const gone = [];
  await Promise.all(d.subs.filter((s) => !endpointFilter || endpointFilter(s.endpoint)).map(async (s) => {
    try {
      await webpush.sendNotification(s, payload, { vapidDetails: { subject, publicKey: d.vapid.publicKey, privateKey: d.vapid.privateKey }, TTL: 24 * 3600, urgency: 'high', timeout: 15000 });
      sent++;
    } catch (e) {
      if (e.statusCode === 404 || e.statusCode === 410) gone.push(s.endpoint); // unsubscribed or expired
      else console.error(`Push to ${new URL(s.endpoint).host} failed: ${e.statusCode || ''} ${e.body || e.message}`);
    }
  }));
  for (const e of gone) removeSubscription(e);
  return sent;
}
