// Local SQLite FTS5 cache for fetched web pages, specs, transcripts, and API summaries
// (data/web-cache.db). Uses Porter stemming (`tokenize='porter unicode61'`) plus a zero-dependency
// hybrid synonym + character-trigram reranker so both exact terms and semantic paraphrases retrieve
// the highest-value buried passages from long documents and PDFs.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const DATA = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'data');
const dbPath = () => path.join(process.env.AGENT_STUDIO_DATA || DATA, 'web-cache.db');
const TRACKING_PARAM_RE = /^(?:utm_|fbclid$|gclid$|dclid$|msclkid$|mc_cid$|mc_eid$|yclid$|igshid$|_hsenc$|_hsmi$)/i;

// Normalizes URLs so tracking query params (utm_*, fbclid, gclid) and param order don't split cache entries.
export function normalizeCacheUrl(u) {
  const raw = String(u || '').trim();
  if (!raw) return '';
  try {
    const parsed = new URL(raw);
    parsed.hash = '';
    const kept = [];
    for (const [k, v] of parsed.searchParams.entries()) {
      if (!TRACKING_PARAM_RE.test(k)) kept.push([k.toLowerCase(), v.toLowerCase()]);
    }
    kept.sort((a, b) => a[0].localeCompare(b[0]) || a[1].localeCompare(b[1]));
    const qs = kept.length ? `?${new URLSearchParams(kept).toString()}` : '';
    const pathname = (parsed.pathname === '/' ? '' : parsed.pathname.replace(/\/+$/, '')).toLowerCase();
    return `${parsed.protocol.toLowerCase()}//${parsed.host.toLowerCase()}${pathname}${qs}`;
  } catch {
    return raw.replace(/#.*$/, '').replace(/\/+$/, '').toLowerCase();
  }
}
const urlKey = (u) => normalizeCacheUrl(u);

export const WEB_CACHE_TTLS = {
  news: 3600 * 1000,       // 1 hour
  price: 6 * 3600 * 1000,  // 6 hours
  page: 24 * 3600 * 1000,  // 24 hours
  spec: 14 * 86400 * 1000, // 14 days
  paper: 30 * 86400 * 1000,// 30 days
};

const SYNONYM_GROUPS = [
  ['throttle', 'throttling', 'ratelimit', 'limit', 'ceiling', 'quota', 'cap'],
  ['latency', 'delay', 'speed', 'throughput', 'response', 'timing'],
  ['price', 'pricing', 'cost', 'fee', 'billing', 'charge', 'tier', 'plan'],
  ['memory', 'ram', 'vram', 'footprint', 'allocation'],
  ['auth', 'authentication', 'login', 'oauth', 'token', 'credential', 'apikey'],
  ['error', 'exception', 'crash', 'bug', 'failure', 'fault'],
  ['storage', 'disk', 'size', 'capacity', 'space'],
  ['concurrent', 'concurrency', 'parallel', 'async', 'multithread'],
  ['search', 'query', 'lookup', 'index', 'retrieval', 'ranking'],
  ['deprecated', 'legacy', 'removed', 'replaced', 'obsolete'],
];

const SYNONYM_MAP = new Map();
for (const group of SYNONYM_GROUPS) {
  for (const w of group) SYNONYM_MAP.set(w, group);
}

let db = null;
let openFile = null;

function createFtsSchema(conn, rebuild = false) {
  conn.exec(`
    CREATE VIRTUAL TABLE IF NOT EXISTS pages_fts USING fts5(title, text, url, content='pages', content_rowid='id', tokenize='porter unicode61');
    CREATE TRIGGER IF NOT EXISTS pages_ai AFTER INSERT ON pages BEGIN
      INSERT INTO pages_fts(rowid, title, text, url) VALUES (new.id, new.title, new.text, new.url);
    END;
    CREATE TRIGGER IF NOT EXISTS pages_ad AFTER DELETE ON pages BEGIN
      INSERT INTO pages_fts(pages_fts, rowid, title, text, url) VALUES('delete', old.id, old.title, old.text, old.url);
    END;
    CREATE TRIGGER IF NOT EXISTS pages_au AFTER UPDATE ON pages BEGIN
      INSERT INTO pages_fts(pages_fts, rowid, title, text, url) VALUES('delete', old.id, old.title, old.text, old.url);
      INSERT INTO pages_fts(rowid, title, text, url) VALUES (new.id, new.title, new.text, new.url);
    END;
    CREATE VIRTUAL TABLE IF NOT EXISTS passages_fts USING fts5(title, text, url, content='passages', content_rowid='id', tokenize='porter unicode61');
    CREATE TRIGGER IF NOT EXISTS passages_ai AFTER INSERT ON passages BEGIN
      INSERT INTO passages_fts(rowid, title, text, url) VALUES (new.id, new.title, new.text, new.url);
    END;
    CREATE TRIGGER IF NOT EXISTS passages_ad AFTER DELETE ON passages BEGIN
      INSERT INTO passages_fts(passages_fts, rowid, title, text, url) VALUES('delete', old.id, old.title, old.text, old.url);
    END;
    CREATE TRIGGER IF NOT EXISTS passages_au AFTER UPDATE ON passages BEGIN
      INSERT INTO passages_fts(passages_fts, rowid, title, text, url) VALUES('delete', old.id, old.title, old.text, old.url);
      INSERT INTO passages_fts(rowid, title, text, url) VALUES (new.id, new.title, new.text, new.url);
    END;
  `);
  if (rebuild) {
    conn.exec(`INSERT INTO pages_fts(pages_fts) VALUES('rebuild'); INSERT INTO passages_fts(passages_fts) VALUES('rebuild');`);
  }
}

async function open() {
  const f = dbPath();
  if (db && openFile === f) return db;
  closeWebCache();
  try {
    const { DatabaseSync } = await import('node:sqlite');
    fs.mkdirSync(path.dirname(f), { recursive: true });
    const conn = new DatabaseSync(f);
    conn.exec(`
      CREATE TABLE IF NOT EXISTS pages (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        url_key TEXT UNIQUE NOT NULL,
        url TEXT NOT NULL,
        title TEXT,
        text TEXT NOT NULL,
        kind TEXT DEFAULT 'page',
        fetched_at INTEGER NOT NULL,
        ttl_ms INTEGER NOT NULL,
        etag TEXT DEFAULT '',
        last_modified TEXT DEFAULT ''
      );
      CREATE INDEX IF NOT EXISTS idx_pages_fetched ON pages(fetched_at);
      CREATE TABLE IF NOT EXISTS passages (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        page_url_key TEXT NOT NULL,
        url TEXT NOT NULL,
        title TEXT,
        idx INTEGER NOT NULL,
        offset_char INTEGER NOT NULL,
        text TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_passages_url ON passages(page_url_key);
    `);
    try {
      const cols = new Set(conn.prepare('PRAGMA table_info(pages)').all().map((r) => r.name));
      if (!cols.has('etag')) conn.exec(`ALTER TABLE pages ADD COLUMN etag TEXT DEFAULT ''`);
      if (!cols.has('last_modified')) conn.exec(`ALTER TABLE pages ADD COLUMN last_modified TEXT DEFAULT ''`);
    } catch { /* column migration optional */ }
    try {
      const existing = conn.prepare(`SELECT sql FROM sqlite_master WHERE type='table' AND name='passages_fts'`).get();
      if (existing && !/porter/i.test(existing.sql || '')) {
        conn.exec(`
          DROP TRIGGER IF EXISTS pages_ai; DROP TRIGGER IF EXISTS pages_ad; DROP TRIGGER IF EXISTS pages_au;
          DROP TRIGGER IF EXISTS passages_ai; DROP TRIGGER IF EXISTS passages_ad; DROP TRIGGER IF EXISTS passages_au;
          DROP TABLE IF EXISTS pages_fts; DROP TABLE IF EXISTS passages_fts;
        `);
        createFtsSchema(conn, true);
      } else {
        createFtsSchema(conn, false);
      }
    } catch { /* FTS5 optional; LIKE fallback works if disabled */ }
    db = conn;
    openFile = f;
    return db;
  } catch { /* node:sqlite unavailable */ return null; }
}

export function closeWebCache() {
  if (db) {
    try { db.close(); } catch { /* already closed */ }
  }
  db = null;
  openFile = null;
}

export function inferCacheKind(url) {
  const u = String(url || '').toLowerCase();
  if (/arxiv\.org|semanticscholar\.org|openalex\.org|doi\.org|pubmed\.ncbi|ebi\.ac\.uk\/europepmc/.test(u)) return 'paper';
  if (/docs\.|\/docs?\/|\/specification|\/spec\/|rfc-editor\.org|github\.com|raw\.githubusercontent\.com|npmjs\.com|pypi\.org/.test(u)) return 'spec';
  if (/news\.google\.com|\/news\//i.test(u)) return 'news';
  return 'page';
}

// Splits long text on paragraph/line boundaries into overlapping chunks with exact character offsets.
export function chunkPassages(text, { chunkSize = 1800, overlap = 250, maxChunks = 250 } = {}) {
  const s = String(text || '');
  const size = Math.max(300, Number(chunkSize) || 1800);
  const ov = Math.max(0, Math.min(Math.floor(size / 2), Number(overlap) || 0));
  const cap = Math.max(1, Number(maxChunks) || 250);
  if (!s.trim()) return [];
  const out = [];
  let start = 0;
  let idx = 0;
  while (start < s.length && idx < cap) {
    let end = Math.min(s.length, start + size);
    if (end < s.length) {
      const slice = s.slice(start, end);
      const minBreak = Math.floor(size * 0.55);
      const para = slice.lastIndexOf('\n\n');
      const nl = slice.lastIndexOf('\n');
      const sp = slice.lastIndexOf(' ');
      if (para >= minBreak) end = start + para + 2;
      else if (nl >= minBreak) end = start + nl + 1;
      else if (sp >= minBreak) end = start + sp + 1;
    }
    const piece = s.slice(start, end).trim();
    if (piece) out.push({ idx: idx++, offset: start, text: piece });
    if (end >= s.length) break;
    start = Math.max(start + 1, end - ov);
  }
  return out;
}

export async function cacheGet(url, now = Date.now()) {
  const key = urlKey(url);
  if (!key) return null;
  const conn = await open();
  if (!conn) return null;
  try {
    const row = conn.prepare('SELECT url, title, text, kind, fetched_at, ttl_ms, etag, last_modified FROM pages WHERE url_key = ?').get(key);
    if (!row) return null;
    if (now - row.fetched_at > row.ttl_ms) return null;
    return row;
  } catch { /* cache read failure */ return null; }
}

// Returns cached entry (even if TTL expired) when conditional HTTP validators (ETag / Last-Modified) exist.
export async function cacheGetMeta(url) {
  const key = urlKey(url);
  if (!key) return null;
  const conn = await open();
  if (!conn) return null;
  try {
    const row = conn.prepare('SELECT url, title, text, kind, fetched_at, ttl_ms, etag, last_modified FROM pages WHERE url_key = ?').get(key);
    if (!row || (!row.etag && !row.last_modified)) return null;
    return row;
  } catch { /* cache read failure */ return null; }
}

// Refreshes fetched_at (and optional validators) on HTTP 304 Not Modified without re-indexing passages.
export async function cacheTouch(url, { etag = '', lastModified = '' } = {}, now = Date.now()) {
  const key = urlKey(url);
  if (!key) return false;
  const conn = await open();
  if (!conn) return false;
  try {
    const cleanEtag = String(etag || '').slice(0, 300);
    const cleanMod = String(lastModified || '').slice(0, 120);
    const res = conn.prepare(`
      UPDATE pages
      SET fetched_at = ?,
          etag = CASE WHEN ? != '' THEN ? ELSE etag END,
          last_modified = CASE WHEN ? != '' THEN ? ELSE last_modified END
      WHERE url_key = ?
    `).run(now, cleanEtag, cleanEtag, cleanMod, cleanMod, key);
    return (res?.changes || 0) > 0;
  } catch { /* cache touch best-effort */ return false; }
}

export async function cachePut(url, { title = '', text = '', kind = '', ttlMs = 0, etag = '', lastModified = '' } = {}, now = Date.now()) {
  const key = urlKey(url);
  const body = String(text || '').trim();
  if (!key || body.length < 80) return false;
  const conn = await open();
  if (!conn) return false;
  const resolvedKind = kind || inferCacheKind(url);
  const ttl = Number(ttlMs) > 0 ? Number(ttlMs) : (WEB_CACHE_TTLS[resolvedKind] || WEB_CACHE_TTLS.page);
  const clipped = body.slice(0, 500000);
  const cleanTitle = String(title || '').slice(0, 300);
  const cleanEtag = String(etag || '').slice(0, 300);
  const cleanMod = String(lastModified || '').slice(0, 120);
  try {
    conn.prepare(`
      INSERT INTO pages(url_key, url, title, text, kind, fetched_at, ttl_ms, etag, last_modified)
      VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(url_key) DO UPDATE SET
        url = excluded.url,
        title = excluded.title,
        text = excluded.text,
        kind = excluded.kind,
        fetched_at = excluded.fetched_at,
        ttl_ms = excluded.ttl_ms,
        etag = CASE WHEN excluded.etag != '' THEN excluded.etag ELSE pages.etag END,
        last_modified = CASE WHEN excluded.last_modified != '' THEN excluded.last_modified ELSE pages.last_modified END
    `).run(key, String(url), cleanTitle, clipped, resolvedKind, now, ttl, cleanEtag, cleanMod);
    try {
      const chunks = chunkPassages(clipped);
      conn.exec('BEGIN');
      conn.prepare('DELETE FROM passages WHERE page_url_key = ?').run(key);
      const ins = conn.prepare('INSERT INTO passages(page_url_key, url, title, idx, offset_char, text) VALUES(?, ?, ?, ?, ?, ?)');
      for (const c of chunks) ins.run(key, String(url), cleanTitle, c.idx, c.offset, c.text);
      conn.exec('COMMIT');
    } catch {
      try { conn.exec('ROLLBACK'); } catch { /* rollback best-effort */ }
    }
    return true;
  } catch { /* cache write best-effort */ return false; }
}

const CACHE_STOP = new Set('the and for with from that this into than then its his her their about best most what which when where why how who whom whose was were did does are can will would should could have has had been being some any all one two new top good more much many very just also only like get use used using find make give show tell help need want way ways between latest current overview guide review compare comparison versus really actually list today now year years'.split(' '));
const cacheWords = (query) => {
  const all = [...new Set(String(query || '').toLowerCase().match(/[a-z0-9]{3,}/g) || [])];
  const filtered = all.filter((w) => !CACHE_STOP.has(w) && !/^(?:19|20)\d\d$/.test(w));
  return (filtered.length ? filtered : all).slice(0, 8);
};

// Expands query terms with technical synonym clusters so paraphrased passages still retrieve from FTS5.
export function expandQuerySynonyms(query) {
  const base = cacheWords(query);
  const out = [...base];
  for (const w of base) {
    const direct = SYNONYM_MAP.get(w);
    if (direct) {
      for (const alt of direct) if (!out.includes(alt)) out.push(alt);
      continue;
    }
    if (w.length >= 5) {
      const pref = w.slice(0, 5);
      for (const [k, group] of SYNONYM_MAP) {
        if (k.startsWith(pref) || pref.startsWith(k.slice(0, 5))) {
          for (const alt of group) if (!out.includes(alt)) out.push(alt);
          break;
        }
      }
    }
  }
  return out.slice(0, 18);
}

function trigrams(s) {
  const clean = ` ${String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()} `;
  const set = new Set();
  for (let i = 0; i + 3 <= clean.length; i++) set.add(clean.slice(i, i + 3));
  return set;
}

// Hybrid lexical + synonym + character-trigram cosine scorer for passage reranking.
export function hybridPassageScore(query, passageText) {
  const baseWords = cacheWords(query);
  const expanded = expandQuerySynonyms(query);
  const hay = String(passageText || '').toLowerCase();
  if (!baseWords.length || !hay) return 0;

  let exactHits = 0;
  for (const w of baseWords) {
    if (hay.includes(w.length >= 5 ? w.slice(0, 5) : w)) exactHits++;
  }
  let synHits = 0;
  for (const w of expanded) {
    if (!baseWords.includes(w) && hay.includes(w.length >= 5 ? w.slice(0, 5) : w)) synHits++;
  }
  const qTri = trigrams(baseWords.join(' '));
  const pTri = trigrams(hay.slice(0, 1200));
  let inter = 0;
  for (const g of qTri) if (pTri.has(g)) inter++;
  const cos = qTri.size && pTri.size ? inter / Math.sqrt(qTri.size * pTri.size) : 0;

  return (exactHits / baseWords.length) * 3.0 + Math.min(2.0, synHits * 0.6) + cos * 1.5;
}

export async function cacheSearch(query, { limit = 5, now = Date.now() } = {}) {
  const words = expandQuerySynonyms(query);
  if (!words.length) return [];
  const conn = await open();
  if (!conn) return [];
  const lim = Math.max(1, Math.min(20, Number(limit) || 5));
  try {
    const ftsQuery = words.map((w) => `"${w}"`).join(' OR ');
    return conn.prepare(`
      SELECT p.url, p.title, p.text, p.kind, p.fetched_at, p.ttl_ms
      FROM pages_fts f
      JOIN pages p ON p.id = f.rowid
      WHERE pages_fts MATCH ? AND (? - p.fetched_at) <= p.ttl_ms
      ORDER BY bm25(pages_fts)
      LIMIT ?
    `).all(ftsQuery, now, lim);
  } catch {
    try {
      const clauses = words.map(() => '(LOWER(title) LIKE ? OR LOWER(text) LIKE ?)').join(' OR ');
      const args = [];
      for (const w of words) args.push(`%${w}%`, `%${w}%`);
      args.push(now, lim);
      return conn.prepare(`
        SELECT url, title, text, kind, fetched_at, ttl_ms
        FROM pages
        WHERE (${clauses}) AND (? - fetched_at) <= ttl_ms
        ORDER BY fetched_at DESC
        LIMIT ?
      `).all(...args);
    } catch { /* search fallback failed */ return []; }
  }
}

export async function cacheSearchPassages(query, { url = '', limit = 6, now = Date.now() } = {}) {
  const words = expandQuerySynonyms(query);
  if (!words.length) return [];
  const conn = await open();
  if (!conn) return [];
  const lim = Math.max(1, Math.min(20, Number(limit) || 6));
  const poolLim = Math.min(40, lim * 4);
  const key = url ? urlKey(url) : '';
  let candidates = [];
  try {
    const ftsQuery = words.map((w) => `"${w}"`).join(' OR ');
    const sql = `
      SELECT ps.url, ps.title, ps.text, ps.offset_char, ps.idx, p.kind, p.fetched_at, bm25(passages_fts) AS rank_bm25
      FROM passages_fts f
      JOIN passages ps ON ps.id = f.rowid
      JOIN pages p ON p.url_key = ps.page_url_key
      WHERE passages_fts MATCH ? AND (? - p.fetched_at) <= p.ttl_ms
      ${key ? 'AND ps.page_url_key = ?' : ''}
      ORDER BY bm25(passages_fts)
      LIMIT ?
    `;
    const args = key ? [ftsQuery, now, key, poolLim] : [ftsQuery, now, poolLim];
    candidates = conn.prepare(sql).all(...args);
  } catch {
    try {
      const clauses = words.map(() => '(LOWER(ps.title) LIKE ? OR LOWER(ps.text) LIKE ?)').join(' OR ');
      const args = [];
      for (const w of words) args.push(`%${w}%`, `%${w}%`);
      args.push(now);
      if (key) args.push(key);
      args.push(poolLim);
      candidates = conn.prepare(`
        SELECT ps.url, ps.title, ps.text, ps.offset_char, ps.idx, p.kind, p.fetched_at, 0 AS rank_bm25
        FROM passages ps
        JOIN pages p ON p.url_key = ps.page_url_key
        WHERE (${clauses}) AND (? - p.fetched_at) <= p.ttl_ms
        ${key ? 'AND ps.page_url_key = ?' : ''}
        ORDER BY p.fetched_at DESC, ps.idx ASC
        LIMIT ?
      `).all(...args);
    } catch { /* passage search fallback failed */ return []; }
  }
  if (!candidates.length) return [];
  return candidates
    .map((c) => {
      const bm25Bonus = Math.min(2.0, Math.abs(Number(c.rank_bm25) || 0) * 0.25);
      return { ...c, score: hybridPassageScore(query, `${c.title || ''}\n${c.text}`) + bm25Bonus };
    })
    .sort((a, b) => b.score - a.score)
    .slice(0, lim);
}
