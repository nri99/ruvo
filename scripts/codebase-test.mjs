// Keeps Ruvo one unified tool (the user, 2026-10-24: everything in the codebase must be used by it,
// no pile of one-off scripts, and it must not drift into something else). Fails when a file in scripts/ is
// not wired into Ruvo: referenced by server code, another script (lesson runs, maintenance), a
// service file or the README. Tests (*-test.mjs) are exempt. Run: node scripts/codebase-test.mjs
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => { try { return fs.readFileSync(p, 'utf8'); } catch { return ''; } };
const walk = (dir, out = []) => {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) { if (!/node_modules|\.git/.test(e.name)) walk(p, out); } else if (/\.(m?js|ps1|sh|service|md|json|bat)$/.test(e.name)) out.push(p);
  }
  return out;
};
const sources = [...walk(path.join(ROOT, 'server')), ...walk(path.join(ROOT, 'scripts')), ...walk(path.join(ROOT, 'public')), path.join(ROOT, 'README.md'), path.join(ROOT, 'docs', 'guide.md'), path.join(ROOT, 'package.json'), path.join(ROOT, 'start.bat'), path.join(ROOT, 'start.sh'), path.join(ROOT, 'run-forever.ps1')]
  .map((p) => ({ p, text: read(p) }));

let failed = 0;
const scripts = fs.readdirSync(path.join(ROOT, 'scripts'), { withFileTypes: true }).filter((e) => e.isFile() && !e.name.endsWith('-test.mjs')).map((e) => e.name);
for (const name of scripts) {
  const users = sources.filter((s) => path.basename(s.p) !== name && s.text.includes(name)).map((s) => path.relative(ROOT, s.p));
  const ok = users.length > 0;
  console.log(`${ok ? 'ok  ' : 'FAIL'} scripts/${name}${ok ? '' : ': nothing in Ruvo uses it (wire it in as a tool or Settings action, or delete it)'}`);
  if (!ok) failed++;
}
// Throwaway files at the top level don't belong in the repo either.
const allowedRoot = new Set(['AGENTS.md', 'CHANGELOG.md', 'SECURITY.md', 'CLAUDE.md', 'INTELLIGENCE.md', 'README.md', 'package.json', 'package-lock.json', 'run-forever.ps1', 'start.bat', 'start.sh', 'LICENSE', '.gitignore', '.gitattributes',
  '.git']); // in a git worktree .git is a small pointer file, not a folder
for (const f of fs.readdirSync(ROOT, { withFileTypes: true }).filter((e) => e.isFile()).map((e) => e.name)) {
  if (!allowedRoot.has(f)) { console.log(`FAIL ${f}: an unexpected file at the top of the repo`); failed++; }
}
console.log(failed ? `\n${failed} check(s) failed` : '\nall checks passed');
process.exit(failed ? 1 : 0);
