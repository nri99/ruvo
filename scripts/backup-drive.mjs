// Backs up Ruvo's own data that isn't on GitHub (agents and their chats, the job application
// tracker, memory, price watches, settings, eval results, workspaces...) to a Google Drive folder,
// which Google Drive for desktop then syncs. The user asked for this on 2026-10-19.
//
// Never backed up, the same rule as .gitignore: sign-ins and sessions (auth, sessions,
// initial-password, browser-state, agent-profile), the email connection, push keys, and financial
// data (records, transactions). Caches Ruvo rebuilds by itself are skipped too.
//
// Usage: node scripts/backup-drive.mjs [destination folder]
// Default destination: "<your Google Drive>/My Drive/Ruvo backup" (found automatically).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { backupCounts } from '../server/maintenance.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const NEVER = /^(auth\.json|sessions\.json|initial-password\.txt|browser-state|agent-profile|email\.json|email-watch\.json|push\.json|records\.json|transactions.*|finance\.json|chatgpt-auth\.dat.*|cloud-keys\.dat.*)(\..*)?$/i; // encrypted credentials (2026-11-20) stay on this PC
const CACHES = /^(file-index\.json|search-cache\.json|fit-cache\.json|.*\.tmp)$/i;

// Google Drive for desktop's folders: "My Drive (account)" in the home folder, or a G: drive.
function driveFolders() {
  const home = os.homedir();
  const mine = fs.readdirSync(home).filter((d) => /^My Drive/i.test(d)).map((d) => path.join(home, d));
  const letters = ['G', 'H', 'I'].map((l) => `${l}:\\My Drive`);
  return [...mine, ...letters].filter((d) => { try { return fs.statSync(d).isDirectory(); } catch { return false; } });
}

// With two accounts signed in (a school Drive and a personal one), the first one found was the school
// Drive: with more than one, the destination must be given.
const drives = driveFolders();
if (!process.argv[2] && drives.length !== 1) {
  console.error(drives.length ? `More than one Google Drive is signed in; say which: node scripts/backup-drive.mjs "<folder>"\n${drives.map((d) => `  ${path.join(d, 'Ruvo backup')}`).join('\n')}` : 'No Google Drive folder found. Give the destination: node scripts/backup-drive.mjs "<folder>"');
  process.exit(1);
}
const dest = process.argv[2] || path.join(drives[0], 'Ruvo backup');

const copied = [];
const skipped = [];
let bytes = 0,failed=0;
const size = (p) => { const s = fs.statSync(p); return s.isDirectory() ? fs.readdirSync(p).reduce((n, f) => n + size(path.join(p, f)), 0) : s.size; };
function copy(from, to, name) {
  fs.rmSync(to, { recursive: true, force: true }); // a mirror: files deleted here go there too
  fs.cpSync(from, to, { recursive: true, force: true, errorOnExist: false });
  bytes += size(to);
  copied.push(name);
}

fs.mkdirSync(path.join(dest, 'data'), { recursive: true });
for (const name of fs.readdirSync(path.join(ROOT, 'data'))) {
  if (NEVER.test(name)) { skipped.push(`${name} (sign-in, email, push or financial data: never backed up)`); continue; }
  if (CACHES.test(name)) { skipped.push(`${name} (cache Ruvo rebuilds)`); continue; }
  try { copy(path.join(ROOT, 'data', name), path.join(dest, 'data', name), `data/${name}`); } catch (e) { failed++;skipped.push(`${name} (could not copy: ${e.message})`); }
}
// Backed-up files that are no longer in data/ (or are now excluded) are removed from the backup.
for (const name of fs.readdirSync(path.join(dest, 'data'))) {
  if (!fs.existsSync(path.join(ROOT, 'data', name)) || NEVER.test(name) || CACHES.test(name)) fs.rmSync(path.join(dest, 'data', name), { recursive: true, force: true });
}
if (fs.existsSync(path.join(ROOT, 'workspaces'))) copy(path.join(ROOT, 'workspaces'), path.join(dest, 'workspaces'), 'workspaces/');

const when = new Date().toISOString();
fs.writeFileSync(path.join(dest, 'README.txt'), `Ruvo backup (${when})
From ${ROOT}. Made by scripts/backup-drive.mjs; run it again to update this copy.

To restore: copy data/ and workspaces/ from here into the Ruvo folder (with Ruvo
stopped), then start it. Not in this backup, on purpose: sign-ins and sessions, the email
connection, push keys and financial records (sign in again after a restore), and the models and
engine (Ruvo downloads those again).

Backed up: ${copied.join(', ')}
Left out: ${skipped.join('; ')}
`);
console.log(`Backed up ${copied.length} items (${(bytes / 1048576).toFixed(1)} MB) to ${dest}`);
console.log(backupCounts({copied:copied.length,skipped:skipped.length,failed}));
console.log(`Left out: ${skipped.join('; ')}`);
