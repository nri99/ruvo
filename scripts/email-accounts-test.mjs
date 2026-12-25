// Several email accounts: the old one-account file still works, accounts are picked by number,
// address, part of it or "school"/"personal", message ids name their account, removing one keeps the
// others, and a school domain hosted by Google gets Google's servers. Run: node scripts/email-accounts-test.mjs
// (uses a temporary file, never data/email.json; no mailbox is contacted).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'email-'));
const file = path.join(dir, 'email.json');
process.env.AGENT_STUDIO_EMAIL_FILE = file;
const { loadAccounts, emailStatus, pickAccount, parseId, disconnectEmail, providerFor, emailConfigured } = await import('../server/email.js');

let failed = 0;
const check = (name, ok, detail = '') => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? ` (${detail})` : ''}`); if (!ok) failed++; };
const throws = (fn) => { try { fn(); return false; } catch { return true; } };

check('nothing connected', !emailConfigured() && emailStatus() === null && throws(() => pickAccount('')));

// The file as it was with one account.
fs.writeFileSync(file, JSON.stringify({ address: 'me@gmail.com', password: 'x', imap: 'imap.gmail.com', smtp: 'smtp.gmail.com', verified: '2026-10-01' }));
check('old one-account file still works', loadAccounts().length === 1 && emailStatus()[0].address === 'me@gmail.com');

fs.writeFileSync(file, JSON.stringify({ accounts: [
  { address: 'me@gmail.com', password: 'x', imap: 'imap.gmail.com', smtp: 'smtp.gmail.com', verified: '2026-10-01' },
  { address: 'me2@students.school.edu', password: 'y', imap: 'imap.gmail.com', smtp: 'smtp.gmail.com', verified: '2026-10-20' },
] }));
const st = emailStatus();
check('status lists both, numbered, no passwords', st.length === 2 && st[1].n === 2 && !JSON.stringify(st).includes('"password"'), JSON.stringify(st));
check('blank picks the first account', pickAccount('').address === 'me@gmail.com');
check('"school" picks the .edu account', pickAccount('school').address === 'me2@students.school.edu');
check('"my school email" too', pickAccount('my school email').address === 'me2@students.school.edu');
check('"school" (part of the address) too', pickAccount('school').address === 'me2@students.school.edu');
check('"personal" picks Gmail', pickAccount('personal').address === 'me@gmail.com');
check('"2" picks the second', pickAccount('2').address === 'me2@students.school.edu');
check('an unknown account is refused, naming the connected ones', throws(() => pickAccount('work')));
check('id "2:4815" is account 2', JSON.stringify(parseId('2:4815')) === '{"account":2,"uid":4815}');
check('a bare id is account 1', JSON.stringify(parseId(4815)) === '{"account":1,"uid":4815}');
check('a malformed id is refused', throws(() => parseId('abc')));

disconnectEmail('me@gmail.com');
check('removing one keeps the other', loadAccounts().length === 1 && loadAccounts()[0].address === 'me2@students.school.edu');
disconnectEmail();
check('removing all', !emailConfigured() && !fs.existsSync(file));

// Mail hosting: Google Workspace and Microsoft 365 domains get those servers (fake MX lookups), and the
// real students.school.edu lookup finds Google.
const google = await providerFor('students.example.edu', async () => [{ exchange: 'aspmx.l.google.com', priority: 1 }]);
check('Google-hosted domain -> imap.gmail.com', google.imap === 'imap.gmail.com' && google.smtp === 'smtp.gmail.com');
const ms = await providerFor('contoso.edu', async () => [{ exchange: 'contoso-edu.mail.protection.outlook.com', priority: 0 }]);
check('Microsoft 365 domain -> outlook.office365.com', ms.imap === 'outlook.office365.com');
const other = await providerFor('example.org', async () => { throw new Error('no MX'); });
check('unknown domain -> imap.<domain>', other.imap === 'imap.example.org');
if (process.argv.includes('--live')) {
  const school = await providerFor('students.school.edu');
  check('live: students.school.edu is Google', school.imap === 'imap.gmail.com', school.imap);
}

// Searching and watching mail across two accounts, with a stand-in mail server (useMailClient) and
// made-up messages; no mailbox is contacted. These paths had no test (mutate.mjs, 2026-10-31).
{
  const { useMailClient, searchEmail, newInboxMessages } = await import('../server/email.js');
  fs.writeFileSync(file, JSON.stringify({ accounts: [{ address: 'one@example.com', password: 'x', imap: 'imap.example.com' }, { address: 'two@example.edu', password: 'y', imap: 'imap.example.edu' }] }));
  const mail = {
    'one@example.com': [{ uid: 10, date: '2026-10-29T15:00:00Z', from: [{ name: 'City Power', address: 'bills@example.com' }], subject: 'Your bill is ready', seen: true, attach: 1 }],
    'two@example.edu': [{ uid: 7, date: '2026-10-30T09:00:00Z', from: [{ address: 'advisor@example.edu' }], subject: 'Spring schedule', seen: false, attach: 0 }],
  };
  const raw = (uid) => `From: Sam <sam@example.com>\r\nTo: one@example.com\r\nSubject: Saturday ${uid}\r\nDate: Fri, 30 Oct 2026 10:00:00 +0000\r\n\r\nAre you free at 10?\r\n`;
  let box = { uidValidity: 5, uidNext: 13 };
  useMailClient((c) => ({
    capabilities: new Map(),
    get mailbox() { return box; },
    async connect() {}, async logout() {},
    async list() { return [{ path: 'INBOX', specialUse: '\\Inbox' }]; },
    async getMailboxLock() { return { release() {} }; },
    async search(q) { return q.uid ? [11, 12] : mail[c.address].map((m) => m.uid); },
    async* fetch(uids) { for (const m of mail[c.address].filter((x) => uids.includes(x.uid))) yield { uid: m.uid, envelope: { date: m.date, from: m.from, subject: m.subject }, flags: new Set(m.seen ? ['\\Seen'] : []), bodyStructure: m.attach ? { childNodes: [{ disposition: 'attachment' }] } : {} }; },
    async fetchOne(uid) { return { source: Buffer.from(raw(uid)) }; },
  }));
  const found = await searchEmail('');
  check('mail: both accounts are searched, newest first, ids naming their account', /\[2:7\][^\n]*Spring schedule[^\n]*UNREAD[^\n]*to two@example\.edu\n- \[1:10\][^\n]*City Power <bills@example\.com>[^\n]*1 attachment/.test(found), found);
  const one = await searchEmail('', 20, 'one@example.com');
  check('mail: one account named: only it', /1 message in one@example\.com/.test(one) && !/Spring/.test(one));
  const first = await newInboxMessages({ account: '1' });
  check('watching: the first check only notes where the inbox is', first.messages.length === 0 && first.latestUid === 12 && first.uidValidity === '5');
  const fresh = await newInboxMessages({ account: '1', sinceUid: 10, uidValidity: '5' });
  check('watching: new mail since the last check, read from the message itself', fresh.messages.length === 2 && fresh.messages[0].from === 'Sam <sam@example.com>' && /Are you free at 10\?/.test(fresh.messages[0].text) && fresh.latestUid === 12);
  check('watching: nothing new, nothing returned', (await newInboxMessages({ account: '1', sinceUid: 12, uidValidity: '5' })).messages.length === 0);
  box = { uidValidity: 6, uidNext: 13 };
  check('watching: a rebuilt mailbox starts over instead of reprocessing', (await newInboxMessages({ account: '1', sinceUid: 10, uidValidity: '5' })).messages.length === 0);
  fs.writeFileSync(file, JSON.stringify({ accounts: [{ address: 'one@example.com', password: 'x', imap: 'imap.example.com' }, { address: 'nopass@example.com', imap: 'imap.example.com' }] }));
  check('accounts: one saved without a password isn\'t loaded', loadAccounts().length === 1);
  check('mail: with one account, ids are plain numbers', /- \[10\] /.test(await searchEmail('')));
}

// Connecting, triage by headers, attachments by name, and watching without a search (planted bugs here
// went unnoticed, mutate.mjs 2026-11-01). Stand-in mail server again; no mailbox is contacted.
{
  const { useMailClient, connectEmail, triageEmail, saveAttachment, newInboxMessages } = await import('../server/email.js');
  fs.writeFileSync(file, JSON.stringify({ accounts: [] }));
  let signedIn = null;
  const searches = [];
  const now = new Date().toISOString();
  const inbox = [
    { uid: 1, from: { name: 'Shop', address: 'deals@shop.example' }, subject: 'Your weekly picks', headers: 'List-Unsubscribe: <mailto:u@shop.example>\r\n' },
    { uid: 2, from: { name: 'Robot', address: 'robot@service.example' }, subject: 'Report ready', headers: 'Auto-Submitted: auto-generated\r\n' },
    { uid: 3, from: { name: 'Sam Ortiz', address: 'sam@example.org' }, subject: 'Are you free Saturday?', headers: '' },
  ];
  const att = (name, body) => `--b\r\nContent-Type: application/pdf; name="${name}"\r\nContent-Disposition: attachment; filename="${name}"\r\nContent-Transfer-Encoding: base64\r\n\r\n${Buffer.from(body).toString('base64')}\r\n`;
  const withFiles = `From: Bank <b@bank.example>\r\nTo: me@example.com\r\nSubject: Statements\r\nMIME-Version: 1.0\r\nContent-Type: multipart/mixed; boundary="b"\r\n\r\n--b\r\nContent-Type: text/plain\r\n\r\nAttached.\r\n${att('old statement.pdf', 'OLD')}${att('statement.pdf', 'NEW')}--b--\r\n`;
  useMailClient((c) => ({
    capabilities: new Map(),
    mailbox: { uidValidity: 5, uidNext: 13 },
    async connect() { signedIn = { address: c.address, password: c.password }; }, async logout() {},
    async list() { return [{ path: 'INBOX', specialUse: '\\Inbox' }]; },
    async getMailboxLock() { return { release() {} }; },
    async search(q) { searches.push(q); return inbox.map((m) => m.uid); },
    async* fetch(uids) { for (const m of inbox.filter((x) => uids.includes(x.uid))) yield { uid: m.uid, envelope: { date: now, from: [m.from], subject: m.subject }, flags: new Set(), headers: Buffer.from(m.headers) }; },
    async fetchOne() { return { source: Buffer.from(withFiles) }; },
  }));
  await connectEmail('  Me@Example.COM ', 'abcd efgh ijkl mnop');
  check('connect: the address is trimmed and lowercased, the app password\'s spaces dropped', signedIn?.address === 'me@example.com' && signedIn?.password === 'abcdefghijklmnop' && loadAccounts()[0]?.address === 'me@example.com', JSON.stringify(signedIn));
  const tri = await triageEmail({ days: 7 });
  check('triage: a List-Unsubscribe or Auto-Submitted header makes mail bulk; a person isn\'t', /Not listed: 2 newsletters/.test(tri) && /Sam Ortiz/.test(tri) && !/Your weekly picks|Report ready/.test(tri), tri);
  const out = path.join(dir, 'files');
  await saveAttachment('7', 'statement.pdf', out);
  check('attachment: the exact name wins over one that only contains it', fs.readFileSync(path.join(out, 'statement.pdf'), 'utf8') === 'NEW' && !fs.existsSync(path.join(out, 'old statement.pdf')), fs.readdirSync(out).join());
  searches.length = 0;
  const none = await newInboxMessages({ account: '1', sinceUid: 12, uidValidity: '5' });
  check('watching: nothing new: no message search at all', none.messages.length === 0 && searches.length === 0, JSON.stringify(searches));
}

fs.rmSync(dir, { recursive: true, force: true });
console.log(failed ? `\n${failed} check(s) failed` : '\nall checks passed');
process.exit(failed ? 1 : 0);
