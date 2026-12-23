// Claims for steps that can't be undone (2026-11-17, learned from n8n's Nod): a critical action (one whose approval
// asks even with auto-approve on: a click that books, buys, submits or sends; an email; a high-impact command) is
// recorded before it runs, as "running", and ends "submitted" when it returns or "uncertain" when it fails or is
// interrupted, because it may have reached the website anyway. The same action again within a day is never a silent
// retry: its approval says it was already done or may have gone through, so running it again is the user's explicit
// new decision. Kept in data/claims.json (last 300).
import fs from 'node:fs';
import { writeFileAtomic } from './savefile.js';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const DEFAULT_FILE = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'data', 'claims.json');
const DAY = 24 * 3600 * 1000;
// Argument keys that change between page views or calls without changing the action itself.
const VOLATILE = new Set(['ref', 'element', 'timeout', 'timeout_seconds', 'wait', 'offset', 'find', 'reason']);

const read = (file) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return []; } };
const write = (file, list) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  writeFileAtomic(file, JSON.stringify(list.slice(-300), null, 1));
};

// One key per real-world action: the tool, what its approval said (for a click, the button it commits), the page
// (browser tools) and the stable arguments.
export function claimKey(name, args = {}, { reason = '', url = '' } = {}) {
  const stable = Object.keys(args || {}).filter((k) => !VOLATILE.has(k)).sort().map((k) => [k, args[k]]);
  let page = '';
  if (String(name).startsWith('browser_') || name === 'fill_form') { try { const u = new URL(String(url)); page = u.origin + u.pathname; } catch { page = ''; } }
  return createHash('sha256').update(JSON.stringify([name, String(reason || ''), page, stable])).digest('hex').slice(0, 24);
}

// The latest claim for this key within a day that is not known to have failed before reaching anyone, or null.
export function priorClaim(key, { file = DEFAULT_FILE, now = Date.now() } = {}) {
  return read(file).filter((c) => c.key === key && now - c.at < DAY && ['running', 'submitted', 'uncertain'].includes(c.state)).pop() || null;
}

export function startClaim(key, { name = '', what = '', file = DEFAULT_FILE, now = Date.now() } = {}) {
  const list = read(file);
  const claim = { id: `${now.toString(36)}-${Math.random().toString(36).slice(2, 7)}`, key, name, what: String(what).slice(0, 200), state: 'running', at: now };
  list.push(claim);
  write(file, list);
  return claim.id;
}

export function finishClaim(id, state, { file = DEFAULT_FILE, now = Date.now() } = {}) {
  if (!id || !['submitted', 'uncertain'].includes(state)) return;
  const list = read(file);
  const c = list.find((x) => x.id === id);
  if (!c || c.state !== 'running') return; // a claim ends once
  c.state = state; c.ended = now;
  write(file, list);
}

// What the approval says when the same action was claimed before.
export function priorClaimNote(prior, now = Date.now()) {
  if (!prior) return '';
  const mins = Math.max(1, Math.round((now - prior.at) / 60000));
  const when = mins < 90 ? `${mins} minute${mins === 1 ? '' : 's'} ago` : `${Math.round(mins / 60)} hours ago`;
  return prior.state === 'submitted'
    ? `\n\nAlready done ${when}: this same action ran and returned. Running it again would do it twice (a second submission, booking, order or message). Check the page, inbox or account first; approve only if you want it done again.`
    : `\n\nThis same action was tried ${when} and may have gone through (${prior.state === 'running' ? 'it was interrupted' : 'it failed or timed out after starting'}). Check the page, inbox or account before approving: it was never repeated automatically.`;
}
