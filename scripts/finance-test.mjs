// Finances (2026-11-21): transactions seen only by local models; Plaid only with the owner's keys and permission, its
// bank links kept encrypted, its amounts stored with spending negative. Stand-in Plaid, temp files; the owner's data untouched.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'finance-'));
process.env.AGENT_STUDIO_SETTINGS_FILE = path.join(tmp, 'settings.json');
process.env.AGENT_STUDIO_CLOUD_KEYS_FILE = path.join(tmp, 'keys.dat');
process.env.AGENT_STUDIO_FINANCE_FILE = path.join(tmp, 'finance.json');
process.env.AGENT_STUDIO_TRANSACTIONS_FILE = path.join(tmp, 'transactions.json');
fs.writeFileSync(process.env.AGENT_STUDIO_SETTINGS_FILE, '{}');
const fin = await import('../server/finance.js');
const { loadTransactions } = await import('../server/transactions.js');
const { createTools, isSecretPath } = await import('../server/tools.js');
let failed = 0;
const check = (name, ok, info = '') => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : ' ' + info}`); if (!ok) failed++; };

// Local only.
check('cloud and Best available models are refused; local models aren\'t', !!fin.financeBlock('cloud:chatgpt/gpt-6.2-sol') && !!fin.financeBlock('auto:best') && !fin.financeBlock('Qwen3.5-9B-IQ4_XS'));
const agent = { id: 't', name: 't', role: 'general', model: 'cloud:google/gemini-4-hydrogen', workspace: tmp, browser: null, messages: [], extraTools: [], currentRequest: () => '', recordFileChange: () => {}, setActivity: () => {}, askUser: async () => '', hub: { broadcast: () => {} } };
const tools = createTools(agent);
const refused = await tools.transactions.run({ action: 'summary' });
check('the transactions tool refuses an agent on a cloud model', /only shown to models on this PC/.test(refused), String(refused).slice(0, 120));
agent.model = 'Qwen3.5-9B-IQ4_XS';
check('...and works for the same agent switched to a local model', !/only shown to models on this PC/.test(String(await tools.transactions.run({ action: 'summary' }))));
agent.model = 'auto:best';
check('...and is refused again after switching to Best available mid-task', /only shown to models on this PC/.test(await tools.transactions.run({ action: 'summary' })));
const APP_DATA = path.resolve('data');
check('copies of the secret files are secret too: half-written, set aside or old ones; an ordinary data file is not', ['transactions.json.123.tmp', 'transactions.json.damaged-2027-01-05', 'finance.json.tmp', 'email.json.9.tmp', 'auth.json.bak', 'browser-state/x.json'].every((f) => isSecretPath(path.join(APP_DATA, f))) && !isSecretPath(path.join(APP_DATA, 'records.json')) && !isSecretPath(path.join(APP_DATA, 'finance-notes.md')));
check('agents\' file tools can\'t open the transaction history or finance settings', isSecretPath(path.join(APP_DATA, 'transactions.json')) && isSecretPath(path.join(APP_DATA, 'finance.json')));

// Plaid: nothing sent without permission and keys.
const calls = [];
let page = 0;
const fakePlaid = async (url, init) => {
  const body = JSON.parse(init.body); calls.push({ url, body });
  const route = new URL(url).pathname;
  const ok = (o) => new Response(JSON.stringify(o), { status: 200 });
  if (route === '/link/token/create') return ok({ link_token: 'link-sandbox-123' });
  if (route === '/item/public_token/exchange') return ok({ access_token: 'access-sandbox-SECRET-abcdef', item_id: 'itemABC123' });
  if (route === '/transactions/sync') {
    page++;
    if (page === 1) return ok({ added: [{ transaction_id: 'tx1', date: '2026-11-02', name: 'STARBUCKS 123', merchant_name: 'Starbucks', amount: 5.25, pending: false }, { transaction_id: 'tx2', date: '2026-11-03', name: 'PAYROLL', amount: -1500, pending: false }], next_cursor: 'c1', has_more: true });
    if (page === 2) return ok({ added: [{ transaction_id: 'tx3', date: '2026-11-04', name: 'Pending gas', amount: 40, pending: true }, { transaction_id: 'tx1', date: '2026-11-02', name: 'STARBUCKS 123', merchant_name: 'Starbucks', amount: 5.25, pending: false }], next_cursor: 'c2', has_more: false });
    return ok({ added: [], next_cursor: 'c2', has_more: false });
  }
  if (route === '/item/remove') return ok({});
  return new Response('{}', { status: 404 });
};
const tryLink = async () => { try { await fin.linkToken({ fetchImpl: fakePlaid }); return ''; } catch (e) { return e.message; } };
let err = await tryLink();
check('no permission: nothing sent to Plaid', /permission/.test(err) && !calls.length, err);
fin.setPlaidConsent(true);
err = await tryLink();
check('no keys: nothing sent to Plaid', /client ID/.test(err) && !calls.length, err);
check('a bad environment is refused', (() => { try { fin.setPlaidKeys({ env: 'evil' }); return false; } catch { return true; } })());
fin.setPlaidKeys({ clientId: 'client-id-0123456789abcd' });
err = await tryLink();
check('only the client ID saved (no secret): nothing sent', /secret/.test(err) && !calls.length, err);
fin.setPlaidKeys({ secret: 'secret-0123456789abcdef0123', env: 'sandbox' });
check('Plaid keys aren\'t written to finance.json', !fs.readFileSync(process.env.AGENT_STUDIO_FINANCE_FILE, 'utf8').includes('secret-0123'));
check('with both: a link token from Plaid\'s sandbox, with the keys', (await fin.linkToken({ fetchImpl: fakePlaid })) === 'link-sandbox-123' && calls[0].url === 'https://sandbox.plaid.com/link/token/create' && calls[0].body.client_id === 'client-id-0123456789abcd' && calls[0].body.products[0] === 'transactions');
const added = await fin.finishLink('public-sandbox-xyz', 'Test Bank', { fetchImpl: fakePlaid });
const list = loadTransactions();
check('linking saves the posted transactions (all pages; pending skipped; a repeat not counted twice)', added === 2 && list.length === 2, `${added} ${JSON.stringify(list)}`);
check('Plaid\'s money-out amounts are stored as spending (negative), income positive', list.find((t) => /Starbucks/.test(t.description))?.amount === -5.25 && list.find((t) => /PAYROLL/.test(t.description))?.amount === 1500, JSON.stringify(list));
const saved = fs.readFileSync(process.env.AGENT_STUDIO_FINANCE_FILE, 'utf8');
check('the bank\'s access token is kept encrypted, not in finance.json; the cursor is kept for the next sync', !saved.includes('access-sandbox') && !fs.readFileSync(process.env.AGENT_STUDIO_CLOUD_KEYS_FILE).toString('latin1').includes('access-sandbox') && /"cursor": "c2"/.test(saved));
check('the status names the bank and counts, never a key', (() => { const s = JSON.stringify(fin.financeStatus()); return /Test Bank/.test(s) && /"count":2/.test(s) && /"from":"2026-11-02","to":"2026-11-03"/.test(s) && !/access-|secret-/.test(s); })());
const before = calls.length;
check('a later sync sends the saved cursor and adds nothing new', (await fin.sync({ fetchImpl: fakePlaid })) === 0 && calls[before].body.cursor === 'c2');
page = 9;
await fin.finishLink('public-sandbox-again', 'Test Bank', { fetchImpl: fakePlaid });
check('linking the same bank again keeps one entry', fin.financeStatus().items.length === 1);
await fin.unlink('itemABC123', { fetchImpl: fakePlaid });
check('Unlink tells Plaid to remove the link and forgets it here', calls.at(-1).url.endsWith('/item/remove') && !fin.financeStatus().items.length);
fin.setPlaidConsent(false);
err = await tryLink();
check('permission taken back: the next call sends nothing', /permission/.test(err));
fs.rmSync(tmp, { recursive: true, force: true });
console.log(failed ? `\n${failed} check(s) failed` : '\nall checks passed');
process.exitCode = failed ? 1 : 0;
