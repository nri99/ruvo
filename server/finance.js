// Finances (owner, 2026-11-21): the owner's bank transactions, imported from statement files or linked through Plaid,
// seen ONLY by models on this PC. Plaid is the official way: the owner signs in to the bank on Plaid's own page (Plaid
// Link), Ruvo never sees the bank password. Plaid keys and each bank's access token are kept DPAPI-encrypted
// (keystore.js) and nothing goes to Plaid until the owner ticks permission in Settings → Finances. Agents can't change
// any of it: data/finance.json and the keys are Settings-only.
import fs from 'node:fs';
import { writeFileAtomic } from './savefile.js';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isCloudModel } from './llm.js';
import { saveKey, deleteKey, hasKey, storedKey } from './keystore.js';
import { addTransactions, loadTransactions } from './transactions.js';

const DATA = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'data');
const FILE = () => process.env.AGENT_STUDIO_FINANCE_FILE || path.join(DATA, 'finance.json');
export const FINANCE_TOOLS = new Set(['transactions']);
export const HOSTS = { sandbox: 'https://sandbox.plaid.com', production: 'https://production.plaid.com' };

// The local-only rule, checked on every call (an agent switched to a cloud model mid-task is refused from then on).
// Best available counts as cloud: any of its steps may go to a cloud model.
export function financeBlock(model) {
  return isCloudModel(model) ? 'Your finances are only shown to models on this PC. Switch this agent to a local model (This PC) to use them; nothing was read.' : '';
}

export function loadFinance() {
  try { return { env: 'sandbox', items: [], ...JSON.parse(fs.readFileSync(FILE(), 'utf8')) }; } catch { return { env: 'sandbox', items: [] }; }
}
function saveFinance(f) {
  fs.mkdirSync(path.dirname(FILE()), { recursive: true });
  writeFileAtomic(FILE(), JSON.stringify(f, null, 2));
}

export function financeStatus() {
  const f = loadFinance();
  const list = loadTransactions();
  return {
    env: f.env, consent: !!f.consent?.granted, keysSaved: hasKey('plaid-client-id') && hasKey('plaid-secret'),
    items: f.items.map(({ id, institution, linkedAt, lastSync, added }) => ({ id, institution, linkedAt, lastSync, added })),
    count: list.length, from: list[0]?.date || '', to: list.at(-1)?.date || '',
  };
}

export function setPlaidKeys({ clientId, secret, env } = {}) {
  if (env && !HOSTS[env]) throw new Error('Pick Sandbox or Production.');
  if (clientId) saveKey('plaid-client-id', clientId);
  if (secret) saveKey('plaid-secret', secret);
  if (env) saveFinance({ ...loadFinance(), env });
}
export function setPlaidConsent(granted) {
  saveFinance({ ...loadFinance(), consent: { granted: !!granted, at: new Date().toISOString() } });
}

// One call to Plaid, only with the owner's permission and keys. fetchImpl: tests' stand-in Plaid.
async function plaid(route, body, { fetchImpl = fetch } = {}) {
  const f = loadFinance();
  if (!f.consent?.granted) throw new Error('Give Plaid permission in Settings → Finances first; nothing was sent.');
  const client_id = storedKey('plaid-client-id'), secret = storedKey('plaid-secret');
  if (!client_id || !secret) throw new Error('Paste your Plaid client ID and secret in Settings → Finances first; nothing was sent.');
  const res = await fetchImpl(`${HOSTS[f.env] || HOSTS.sandbox}${route}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ client_id, secret, ...body }) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`Plaid: ${data.error_message || data.error_code || `error ${res.status}`}`);
  return data;
}

export async function linkToken(opts) {
  const r = await plaid('/link/token/create', { client_name: 'Ruvo', user: { client_user_id: 'owner' }, products: ['transactions'], country_codes: ['US'], language: 'en' }, opts);
  return r.link_token;
}

export async function finishLink(publicToken, institution = '', opts) {
  if (!/^public-/.test(String(publicToken || ''))) throw new Error('Plaid didn\'t send a sign-in result.');
  const r = await plaid('/item/public_token/exchange', { public_token: publicToken }, opts);
  const id = String(r.item_id || '').replace(/[^a-z0-9]/gi, '').slice(0, 40);
  if (!id || !r.access_token) throw new Error('Plaid didn\'t return the bank link.');
  saveKey(`plaid-item-${id}`.slice(0, 41), r.access_token);
  const f = loadFinance();
  saveFinance({ ...f, items: [...f.items.filter((i) => i.id !== id), { id, institution: String(institution || 'Bank').slice(0, 60), linkedAt: new Date().toISOString() }] });
  return sync({ only: id, ...opts });
}

// New transactions since the last sync (Plaid's cursor), into the same local history as imported files.
// Plaid's amounts are positive for money out; the history keeps spending negative. Pending ones wait until posted.
export async function sync({ only, fetchImpl } = {}) {
  const f = loadFinance();
  let total = 0;
  for (const item of f.items.filter((i) => !only || i.id === only)) {
    const access_token = storedKey(`plaid-item-${item.id}`.slice(0, 41));
    if (!access_token) continue;
    let cursor = item.cursor || undefined, more = true, added = 0;
    for (let page = 0; more && page < 50; page++) {
      const r = await plaid('/transactions/sync', { access_token, ...(cursor ? { cursor } : {}), count: 500 }, { fetchImpl });
      const rows = (r.added || []).filter((t) => !t.pending).map((t) => ({ id: t.transaction_id, date: t.date, description: t.merchant_name || t.name || '', amount: -Number(t.amount) }));
      added += addTransactions(rows, item.institution);
      cursor = r.next_cursor;
      more = !!r.has_more;
    }
    Object.assign(item, { cursor, lastSync: new Date().toISOString(), added: (item.added || 0) + added });
    total += added;
  }
  saveFinance(f);
  return total;
}

export async function unlink(id, opts) {
  const f = loadFinance();
  const key = `plaid-item-${id}`.slice(0, 41);
  const access_token = storedKey(key);
  if (access_token) await plaid('/item/remove', { access_token }, opts).catch(() => {}); // removed here even if Plaid can't be reached
  deleteKey(key);
  saveFinance({ ...f, items: f.items.filter((i) => i.id !== id) });
}

export function forgetPlaidKeys() { deleteKey('plaid-client-id'); deleteKey('plaid-secret'); }
