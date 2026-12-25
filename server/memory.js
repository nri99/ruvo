// Memory: a folder of Markdown notes, one per topic ("About me", "Car", "Alex", "Home network"),
// that works as an Obsidian vault. Before, memory was one file sent whole with every task; as it grows
// that wastes the 9B model's context and dilutes its attention. Now "About me" and notes marked
// `pinned: true` always go into an agent's instructions, other notes only when the task is about them
// (word overlap with the note's title and text), plus the notes those link to with [[links]], within
// a size budget. Agents file facts under a topic note (remember) and can search notes (recall).
// Folder: data/settings.json "memoryDir" (Settings → Memory folder), else data/memory.
import { localDay } from './localday.js';
import fs from 'node:fs';
import {rejectedAnswers,rejectedText} from './provenance.js';
import { updateJsonFile } from './savefile.js';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SETTINGS = path.join(ROOT, 'data', 'settings.json');
const OLD_FILE = path.join(ROOT, 'data', 'memory.md'); // the single-file memory before notes
const PROMPT_BUDGET = 6000; // characters of notes per task
const NOTE_CAP = 2500; // characters of one note in a prompt

export function memoryDir() {
  // Tests point memory at a scratch folder, never the user's notes.
  if (process.env.AGENT_STUDIO_MEMORY_DIR) return path.resolve(process.env.AGENT_STUDIO_MEMORY_DIR);
  try {
    const d = JSON.parse(fs.readFileSync(SETTINGS, 'utf8')).memoryDir;
    if (d) return path.resolve(d);
  } catch { /* default */ }
  return path.join(ROOT, 'data', 'memory');
}

// A note name is a file name without .md; subfolders are allowed ("People/Alex").
function safeName(name) {
  const n = String(name || '').replace(/\\/g, '/').split('/').map((p) => p.replace(/[<>:"|?*\x00-\x1f]/g, '').replace(/^\.+/, '').trim()).filter(Boolean).join('/');
  if (!n) throw new Error('Give the note a name.');
  return n.slice(0, 120);
}
const fileOf = (name) => path.join(memoryDir(), `${safeName(name)}.md`);

export function listNotes() {
  const root = memoryDir();
  const out = [];
  const walk = (dir, depth) => {
    let entries = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (e.name.startsWith('.')) continue; // .obsidian, .trash
      const full = path.join(dir, e.name);
      if (e.isDirectory() && depth < 4) walk(full, depth + 1);
      else if (e.isFile() && e.name.endsWith('.md')) out.push({ name: path.relative(root, full).replace(/\\/g, '/').replace(/\.md$/, ''), file: full });
    }
  };
  walk(root, 0);
  return out.sort((a, b) => (a.name === 'About me' ? -1 : b.name === 'About me' ? 1 : a.name.localeCompare(b.name)));
}

export function readNote(name) {
  try { return fs.readFileSync(fileOf(name), 'utf8'); } catch { return ''; }
}
export function writeNote(name, text) {
  const f = fileOf(name);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, String(text ?? '').slice(0, 50000));
}
export function deleteNote(name) {
  fs.rmSync(fileOf(name), { force: true });
}

// First use: the old single memory file becomes notes, one per "# Section".
export function migrateOldMemory() {
  if (listNotes().length || process.env.AGENT_STUDIO_MEMORY_DIR) return; // a test folder never takes the user's old file
  let text = '';
  try { text = fs.readFileSync(OLD_FILE, 'utf8'); } catch { /* none */ }
  const sections = {};
  let current = 'About me';
  for (const line of text.split('\n')) {
    const h = line.match(/^#\s+(.+)$/);
    if (h) { current = h[1].trim(); continue; }
    if (/^\s*-\s*\(.*\)\s*$/.test(line)) continue; // template placeholders
    (sections[current] ||= []).push(line);
  }
  if (!sections['About me']) sections['About me'] = [];
  for (const [name, lines] of Object.entries(sections)) {
    const body = lines.join('\n').trim();
    writeNote(name, `# ${name}\n\n${body}${body ? '\n' : ''}`);
  }
  if (text) fs.renameSync(OLD_FILE, `${OLD_FILE}.migrated`);
}

// Moves memory to another folder (Settings): notes are copied, the old folder is left as it was.
export function setMemoryDir(dir) {
  const target = path.resolve(String(dir || '').trim());
  if (!path.isAbsolute(String(dir || '').trim())) throw new Error('Give a full folder path, e.g. C:\\Users\\you\\My Drive\\Ruvo Memory');
  fs.mkdirSync(target, { recursive: true });
  const from = memoryDir();
  const old = listNotes();
  updateJsonFile(SETTINGS, (s) => { s.memoryDir = target; }); // an unreadable settings.json is refused, not replaced
  let copied = 0;
  if (path.resolve(from) !== target) {
    for (const n of old) {
      const dest = path.join(target, `${n.name}.md`);
      if (fs.existsSync(dest)) continue; // never overwrite a note already there
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.copyFileSync(n.file, dest);
      copied++;
    }
  }
  migrateOldMemory();
  return { dir: target, copied, notes: listNotes().length };
}

const STOP = new Set('the and for with from that this what when where which who how are was were will would could should have has had you your our their them they about into onto over under than then there here just also more most some any all can not but its it\'s use using make made need needs want please find check give tell show help get set new old one two out off per via'.split(' '));
const words = (s) => [...new Set(String(s).toLowerCase().match(/[a-z0-9][a-z0-9'-]{2,}/g) || [])].filter((w) => !STOP.has(w));
const body = (text) => text.replace(/^---\n[\s\S]*?\n---\n?/, '').trim();
const pinned = (text) => /^---\n[\s\S]*?\bpinned:\s*true\b[\s\S]*?\n---/m.test(text);
const linksOf = (text) => [...text.matchAll(/\[\[([^\]|#]+)(?:[#|][^\]]*)?\]\]/g)].map((m) => m[1].trim().toLowerCase());

// The notes for one task's instructions: About me and pinned notes, then the best matches and the
// notes they link to, until the budget is used.
export function memoryForPrompt(task = '') {
  migrateOldMemory();
  const rejected = rejectedAnswers();
  const notes = listNotes().map((n) => ({ ...n, text: fs.readFileSync(n.file, 'utf8') })).filter(n => !rejectedText(n.text, rejected));
  if (!notes.length) return '';
  const want = new Set(words(task));
  const base = (n) => n.name.split('/').pop().toLowerCase();
  const score = (n) => {
    const titleHits = words(n.name).filter((w) => want.has(w)).length;
    const bodyHits = words(n.text).filter((w) => want.has(w)).length;
    return titleHits * 4 + Math.min(bodyHits, 6);
  };
  const chosen = [];
  const add = (n) => { if (n && !chosen.includes(n) && body(n.text).replace(/^#.*$/m, '').trim()) chosen.push(n); };
  for (const n of notes) if (ALWAYS_NOTES.includes(base(n)) || pinned(n.text)) add(n);
  const ranked = notes.map((n) => ({ n, s: score(n) })).filter((x) => x.s >= 2).sort((a, b) => b.s - a.s).map((x) => x.n);
  for (const n of ranked.slice(0, 6)) add(n);
  for (const n of [...chosen]) for (const l of linksOf(n.text)) add(notes.find((x) => base(x) === l || x.name.toLowerCase() === l));
  const parts = [];
  let used = 0;
  for (const n of chosen) {
    let t = body(n.text).replace(/^#\s+.*\n+/, '').trim();
    if (t.length > NOTE_CAP) t = fitNote(t, task, NOTE_CAP, n.name);
    if (used + t.length > PROMPT_BUDGET && parts.length) break;
    parts.push(`## ${n.name}\n${t}`);
    used += t.length;
  }
  const others = notes.length - parts.length;
  return parts.join('\n\n') + (others > 0 ? `\n\n(${others} more memory note${others > 1 ? 's' : ''} not shown: search them with recall.)` : '');
}

// A note too long for the prompt keeps what matters (Letta-style paging, 2026-10-29): its headings,
// the facts this task is about, then the newest facts (notes grow at the bottom, so cutting the end
// dropped the newest first), in their original order; the rest stay one recall away.
export function fitNote(text, task, cap, name) {
  const lines = String(text).split('\n');
  const want = new Set(words(task));
  const scored = lines.map((l, i) => ({ l, i, head: /^#/.test(l) || !l.trim(), hits: words(l).filter((w) => want.has(w)).length }));
  const keep = new Set(scored.filter((x) => x.head).map((x) => x.i));
  let used = scored.filter((x) => x.head).reduce((s, x) => s + x.l.length + 1, 0);
  const facts = scored.filter((x) => !x.head);
  const order = [...facts.filter((x) => x.hits).sort((a, b) => b.hits - a.hits || b.i - a.i), ...facts.filter((x) => !x.hits).sort((a, b) => b.i - a.i)];
  for (const x of order) { if (used + x.l.length + 1 > cap) continue; keep.add(x.i); used += x.l.length + 1; }
  const left = facts.length - facts.filter((x) => keep.has(x.i)).length;
  const kept = lines.filter((_, i) => keep.has(i)).join('\n').replace(/\n{3,}/g, '\n\n').trim();
  return left ? `${kept}\n[${left} older or unrelated line${left > 1 ? 's' : ''} not shown: recall "${name}" for them]` : kept;
}

// Searches notes (title and text) for recall: the best few, in full up to a limit.
export function recallNotes(query, max = 4) {
  migrateOldMemory();
  const want = words(query);
  const rejected = rejectedAnswers();
  const notes = listNotes().map((n) => ({ ...n, text: fs.readFileSync(n.file, 'utf8') })).filter(n => !rejectedText(n.text, rejected));
  const hits = notes.map((n) => {
    const t = `${n.name} ${n.text}`.toLowerCase();
    return { n, s: want.filter((w) => t.includes(w)).length + (want.some((w) => n.name.toLowerCase().includes(w)) ? 3 : 0) };
  }).filter((x) => x.s > 0).sort((a, b) => b.s - a.s).slice(0, max);
  if (!hits.length) return `No memory notes match "${query}". Notes: ${notes.map((n) => n.name).join(', ') || 'none'}.`;
  return hits.map(({ n }) => `## ${n.name}\n${body(n.text).slice(0, 4000)}`).join('\n\n');
}

// The kinds of memory (2026-11-20, after n8n Nod's identity / preferences / contacts / routines / past mistakes): each
// has its own note. "About me", "Preferences" and "Routines" go into every task's instructions.
export const KIND_NOTES = { identity: 'About me', preference: 'Preferences', person: 'People', routine: 'Routines', mistake: 'Past mistakes' };
export const ALWAYS_NOTES = ['about me', 'preferences', 'routines'];

// Two memory lines saying the same thing: most of their words shared (the date and quote don't count).
const factWords = (line) => words(String(line).replace(/^-\s*/, '').replace(/\s*\((?:\d{4}-\d\d-\d\d)[^)]*\)\s*$/, ''));
export function sameFact(a, b) {
  const x = factWords(a), y = new Set(factWords(b));
  if (!x.length || !y.size) return false;
  const shared = x.filter((w) => y.has(w)).length;
  return shared / Math.max(x.length, y.size) >= 0.8;
}

// The memory lines a task's instructions carried (2026-11-20: a travel agent searched flights from Albuquerque because of
// a wrong "flies from or near Albuquerque" line nobody could see). Shown under the answer as "Used from memory", each
// with a ✕ (forgetFact). From memoryForPrompt's text: "- fact (date...)" lines, with the note they're in.
export function memoryFacts(promptText, max = 40) {
  const out = [];
  let note = '';
  for (const line of String(promptText || '').split('\n')) {
    const h = line.match(/^##\s+(.+)$/);
    if (h) { note = h[1].trim(); continue; }
    const m = line.match(/^\s*-\s+(.+)$/);
    if (!m) continue;
    const text = m[1].replace(/\s*\((?:\d{4}-\d\d-\d\d)[^)]*\)\s*$/, '').trim();
    if (text && text.length <= 300 && !out.some((x) => x.text === text)) out.push({ text, note });
    if (out.length >= max) break;
  }
  return out;
}

// Removes a memory line the owner marked wrong (the ✕ under an answer): the lines in any note that say it (the same
// fact, ignoring its date and quote). Returns { removed, notes }.
export function forgetFact(fact) {
  const want = String(fact || '').trim();
  if (!want) throw new Error('Which memory?');
  migrateOldMemory();
  const strip = (l) => l.replace(/^\s*-\s+/, '').replace(/\s*\((?:\d{4}-\d\d-\d\d)[^)]*\)\s*$/, '').trim();
  let removed = 0;
  const notes = [];
  for (const n of listNotes()) {
    const text = fs.readFileSync(n.file, 'utf8');
    const lines = text.split('\n');
    const kept = lines.filter((l) => !(/^\s*-\s/.test(l) && (strip(l) === want || sameFact(l, want))));
    if (kept.length !== lines.length) { removed += lines.length - kept.length; notes.push(n.name); writeNote(n.name, kept.join('\n')); }
  }
  return { removed, notes };
}

// Appends "- fact (date; you said: "...")" to a note: the kind's note (identity, preference, person, routine, mistake)
// or the topic (default "Learned"). A fact backed by the user's own words keeps a short quote of them; a fact the
// user approved without having said it is marked "confirmed by you". An older line saying the same thing is replaced
// (the newest wins), so notes stay tidy instead of growing duplicates.
export function rememberFact(fact, topic = 'Learned', { kind = '', quote = '', today = new Date() } = {}) {
  fact = String(fact || '').replace(/\s+/g, ' ').trim();
  if (!fact) throw new Error('fact is required');
  if (fact.length > 300) throw new Error('Keep memories short (under 300 characters): one fact per call.');
  migrateOldMemory();
  const name = safeName((topic && topic !== 'Learned' ? topic : KIND_NOTES[kind]) || topic || 'Learned');
  let text = readNote(name);
  if (text.toLowerCase().includes(fact.toLowerCase())) return `Already in the "${name}" note.`;
  if (!text) text = `# ${name.split('/').pop()}\n\n`;
  const source = quote ? `; you said: "${String(quote).replace(/"/g, "'").slice(0, 160)}"` : '; confirmed by you';
  const lines = text.trimEnd().split('\n');
  const replaced = lines.filter((l) => /^-\s/.test(l) && sameFact(l, fact));
  const kept = lines.filter((l) => !replaced.includes(l));
  writeNote(name, `${kept.join('\n')}\n- ${fact} (${localDay(today)}${source})\n`);
  return `Saved to the "${name}" memory note${replaced.length ? ` (replacing ${replaced.length} older line${replaced.length > 1 ? 's' : ''} saying the same)` : ''}. ${ALWAYS_NOTES.includes(name.toLowerCase()) ? 'Agents get it in every task.' : `Agents get it when a task is about ${name.split('/').pop()}.`}`;
}
