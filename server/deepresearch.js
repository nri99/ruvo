// Two-stage & multi-hop deep research with query expansion, parallel official API routing,
// speculative prefetch, native site-search detection, legal open-access paywall fallbacks,
// FTS5 passage retrieval, conflict/freshness checks, sub-question checklists, and an evidence
// scratchpad (.agent/research-notes.md) so even small models produce frontier-grade answers.
import fs from 'node:fs/promises';
import path from 'node:path';
import { discoverPrimaryDocUrl, plainFetch } from './browser.js';
import { bestPassages, findSimilarApi, parseResults, questionKeywords } from './search.js';
import { classifyGate, domainSlot, normalizeDomain } from './sitehealth.js';
import { cacheGet, cachePut, cacheSearchPassages } from './webcache.js';

const GAP_STOP = new Set('who whom whose what which when where why how was were did does is are the and for with from that this into than then its his her their about best most compare comparison vs between latest current overview guide review exist supports support'.split(' '));
const pageKey = (u) => String(u || '').replace(/#.*$/, '').replace(/\/+$/, '').toLowerCase();
const urlCore = (u) => String(u || '').toLowerCase().replace(/^https?:\/\/(www\.)?/, '').replace(/[?#].*$/, '').replace(/\/+$/, '');

function extractGapTerms(question) {
  return [...new Set((String(question || '').toLowerCase().match(/[a-z0-9][a-z0-9-]{2,}/g) || [])
    .filter((w) => (w.length >= 4 || /^\d+$/.test(w)) && !GAP_STOP.has(w)))].slice(0, 10);
}

// Automatically promotes multi-part, comparative, or investigative prompts to deepResearch.
export function shouldUseDeep(question, queries = []) {
  const q = String(question || '').trim();
  if (!q) return false;
  if (Array.isArray(queries) && queries.length >= 4) return true;
  if ((q.match(/\?/g) || []).length >= 2) return true;
  if (/\b(compare|comparison|vs\.?|versus|difference between|pros and cons|trade-?offs?|deep dive|comprehensive|in-?depth|architecture|how does .* work|step-by-step)\b/i.test(q)) return true;
  const words = q.split(/\s+/).filter(Boolean);
  return words.length >= 12 && /\b(and|plus|also|along with)\b/i.test(q);
}

// Deterministically builds up to 5 complementary search queries from the prompt + provided queries.
export function expandQueries(question, providedQueries = [], now = new Date()) {
  const q = String(question || '').trim();
  const asked = (Array.isArray(providedQueries) ? providedQueries : String(providedQueries || '').split(/\n|;/))
    .map((s) => String(s).trim()).filter(Boolean);
  const kw = questionKeywords(q) || q;
  const candidates = [...asked];
  if (candidates.length < 2) candidates.push(kw);
  if (/\b(api|sdk|spec|specification|protocol|library|framework|architecture|benchmark|version|release)\b/i.test(q)) {
    candidates.push(`${kw} official documentation OR specification`);
  }
  if (/\b(latest|current|recent|new|today|now|price|pricing|cost|benchmark)\b/i.test(q)) {
    candidates.push(`${kw} ${now.getFullYear()}`);
  }
  if (/\b(compare|vs\.?|versus|pros|cons|best|limitations?|issues?|drawbacks?|trade-?offs?)\b/i.test(q)) {
    candidates.push(`${kw} limitations tradeoffs`);
  }
  if (candidates.length < 2 && kw !== q) candidates.push(q);
  return [...new Map(candidates.map((s) => [s.toLowerCase().replace(/\s+/g, ' '), s])).values()].slice(0, 5);
}

// Maps technical/research prompts to zero-key official lookup() calls run in parallel with search.
export function planOfficialLookups(question) {
  const q = String(question || '').trim();
  const kw = questionKeywords(q) || q;
  const out = [];
  const add = (kind, query) => {
    if (!query || out.some((x) => x.kind === kind)) return;
    out.push({ kind, query });
  };
  const doi = q.match(/\b(10\.\d{4,9}\/[^\s)>\]"'`]+)/i)?.[1]?.replace(/[.,;?!:]+$/, '');
  if (doi) add('unpaywall', doi);
  const arxivId = q.match(/\b(\d{4}\.\d{4,5}(?:v\d+)?)\b/)?.[1];
  if (arxivId || /\b(arxiv|research paper|preprint|academic paper)\b/i.test(q)) {
    add('arxiv', arxivId || kw);
  }
  const ghRepo = q.match(/\b([a-z0-9][a-z0-9_.-]{0,38}\/[a-z0-9][a-z0-9_.-]{0,80})\b/i)?.[1];
  const validGhRepo = ghRepo && !/^(http|https|and|or|yes|no|tcp|http)\//i.test(ghRepo) && !ghRepo.includes('...');
  if (validGhRepo || /\b(github|repo|repository|open[- ]?source|sdks?)\b/i.test(q)) {
    add('github', validGhRepo ? ghRepo : kw);
  }
  if (/\b(github issues?|pull requests?|bug report|traceback|workaround|regression|issue tracker|discussions?)\b/i.test(q)
    || (validGhRepo && /\b(bug|error|crash|fix|issue|pr|pull request|changelog|release|timeout|broken)\b/i.test(q))) {
    add('github_issues', validGhRepo ? `repo:${ghRepo} ${kw}` : kw);
  }
  const pkgTick = q.match(/`([a-z0-9@/_.-]{2,50})`/)?.[1];
  if (/\b(npm|node(?:\.js)? package)\b/i.test(q)) add('npm', pkgTick || kw);
  if (/\b(pypi|pip install|python package)\b/i.test(q)) add('pypi', pkgTick || kw);
  if (/\b(hacker news|hn discussion|developer opinion)\b/i.test(q)) add('hn', kw);
  if (/\b(breaking news|latest news|news about|headline|today'?s news|recently announced)\b/i.test(q)) add('news', kw);
  if (/\b(openalex|citations?|peer[- ]?reviewed|scientific literature|scholarly|studies on)\b/i.test(q)) add('openalex', kw);
  if (/\b(google scholar|scholarly papers?|seminal papers?|highly cited)\b/i.test(q)) add('scholar', kw);
  if (/\b(patents?|prior art|uspto|patent filing)\b/i.test(q)) add('patents', kw);
  if (/\b(pubmed|clinical trial|biomedical|medical study|randomized trial|medicine research)\b/i.test(q)) add('pubmed', kw);
  if (/\b(court ruling|case law|lawsuit|docket|supreme court|appeals court|courtlistener|\bv\.\s+[A-Z])\b/i.test(q)) add('courtlistener', kw);
  if (/\b(stack ?overflow|stack ?exchange|error message|exception|how to fix|TypeError|ReferenceError|SyntaxError|ECONNRESET|EPERM|ENOENT|Segmentation fault|exit code \d+|HTTP [45]\d\d|stack trace)\b/i.test(q)) add('stackexchange', kw);
  if (/\b(sec filing|10-k|10-q|8-k|edgar|annual report|quarterly filing|earnings report|quarterly revenue|form s-1)\b/i.test(q)) add('sec', kw);
  if (/\b(reddit|r\/\w+|subreddit)\b/i.test(q)) add('reddit', kw);
  if (/\b(bluesky|bsky)\b/i.test(q)) add('bluesky', kw);
  if (/\b(mastodon|fediverse)\b/i.test(q)) add('mastodon', kw);
  const ytUrl = q.match(/https?:\/\/(?:www\.)?(?:youtube\.com\/watch\?[^\s]+|youtu\.be\/[A-Za-z0-9_-]{11})/i)?.[0];
  if (ytUrl || /\b(youtube|video transcript|lecture transcript|talk transcript)\b/i.test(q)) add('youtube', ytUrl || kw);
  if (/\b(openstreetmap|nominatim|latitude and longitude|exact coordinates)\b/i.test(q)) add('osm', kw);
  const archivedUrl = q.match(/https?:\/\/[^\s)]+/i)?.[0];
  if (archivedUrl && /\b(archived|wayback|deleted|removed|old version|historical)\b/i.test(q)) add('archive', archivedUrl);
  if (archivedUrl && /\b(common ?crawl|deleted site)\b/i.test(q)) add('commoncrawl', archivedUrl);
  if (out.length < 3 && /\b(2026|2027|recently|announced|outage|released)\b/i.test(q) && !/\b(TypeError|ReferenceError|SyntaxError|stack trace|pubmed|arxiv)\b/i.test(q)) {
    add('news', kw);
  }
  return out.slice(0, 4);
}

// Auto-detects built-in Discourse, WordPress, MediaWiki, and MkDocs JSON search endpoints on a site.
export async function detectNativeSiteSearch(origin, query, { fetchJson = null, host = '' } = {}) {
  const q = String(query || '').trim();
  if (!q) return [];
  const resolvedHost = host || normalizeDomain(origin);
  const getJson = typeof fetchJson === 'function' ? fetchJson : async (u) => {
    const r = await fetch(u, { headers: { 'user-agent': 'AgentStudio/1.0 (local assistant)', accept: 'application/json' }, redirect: 'follow', signal: AbortSignal.timeout(6000) });
    if (!r.ok) return null;
    const ct = String(r.headers.get('content-type') || '').toLowerCase();
    if (!ct.includes('json')) return null;
    return r.json();
  };
  const enc = encodeURIComponent(q);
  const terms = extractGapTerms(q);
  const out = [];

  const [discourse, wp, mw, mkdocs] = await Promise.all([
    domainSlot(resolvedHost, () => getJson(`${origin}/search.json?q=${enc}`)).catch(() => { /* discourse search optional */ return null; }),
    domainSlot(resolvedHost, () => getJson(`${origin}/wp-json/wp/v2/search?search=${enc}&per_page=6`)).catch(() => { /* wordpress search optional */ return null; }),
    domainSlot(resolvedHost, () => getJson(`${origin}/w/api.php?action=query&list=search&srsearch=${enc}&format=json&srlimit=6`)).catch(() => { /* mediawiki search optional */ return null; }),
    domainSlot(resolvedHost, () => getJson(`${origin}/search/search_index.json`)).catch(() => { /* mkdocs search_index optional */ return null; }),
  ]);

  if (Array.isArray(discourse?.topics)) {
    for (const t of discourse.topics.slice(0, 6)) {
      if (t?.id && t?.slug) out.push({ url: `${origin}/t/${t.slug}/${t.id}`, label: t.title || t.slug, source: 'discourse' });
    }
  }
  if (Array.isArray(wp)) {
    for (const w of wp.slice(0, 6)) {
      if (w?.url) out.push({ url: w.url, label: w.title || '', source: 'wordpress' });
    }
  }
  if (Array.isArray(mw?.query?.search)) {
    for (const m of mw.query.search.slice(0, 6)) {
      if (m?.title) out.push({ url: `${origin}/wiki/${encodeURIComponent(String(m.title).replace(/ /g, '_'))}`, label: m.title, source: 'mediawiki' });
    }
  }
  if (Array.isArray(mkdocs?.docs) && terms.length) {
    const scoredDocs = mkdocs.docs.map((d) => {
      const hay = `${d.title || ''} ${d.location || ''} ${String(d.text || '').slice(0, 600)}`.toLowerCase();
      const score = terms.reduce((n, t) => n + (hay.includes(t.slice(0, Math.min(5, t.length))) ? 1 : 0), 0);
      return { d, score };
    }).filter((x) => x.score > 0).sort((a, b) => b.score - a.score).slice(0, 6);
    for (const { d } of scoredDocs) {
      if (d.location != null) {
        const cleanLoc = String(d.location).split('#')[0];
        out.push({ url: new URL(cleanLoc || '', `${origin}/`).href, label: d.title || d.location, source: 'mkdocs' });
      }
    }
  }
  return out;
}

// Targeted site crawl via native site search + robots.txt -> sitemap.xml + /llms.txt.
export async function siteDive(domainOrUrl, query = '', { fetchRaw = null, fetchJson = null, maxPages = 5 } = {}) {
  const raw = String(domainOrUrl || '').trim();
  if (!raw) throw new Error('siteDive needs a domain or URL.');
  const base = new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`);
  const origin = base.origin;
  const host = normalizeDomain(origin);
  const getRaw = typeof fetchRaw === 'function' ? fetchRaw : async (u) => {
    const r = await fetch(u, { headers: { 'user-agent': 'AgentStudio/1.0 (local assistant)' }, redirect: 'follow', signal: AbortSignal.timeout(15000) });
    if (!r.ok) return null;
    return r.text();
  };

  const [nativeHits, robotsTxt, llmsTxt, rootSitemap] = await Promise.all([
    detectNativeSiteSearch(origin, query, { fetchJson, host }).catch(() => { /* native search optional */ return []; }),
    domainSlot(host, () => getRaw(`${origin}/robots.txt`)).catch(() => { /* robots optional */ return null; }),
    domainSlot(host, () => getRaw(`${origin}/llms.txt`)).catch(() => { /* llms.txt optional */ return null; }),
    domainSlot(host, () => getRaw(`${origin}/sitemap.xml`)).catch(() => { /* sitemap optional */ return null; }),
  ]);

  const candidates = new Map(); // pageKey -> { url, label, bonus }
  const addUrl = (u, label = '', bonus = 0) => {
    try {
      const resolved = new URL(String(u).trim(), origin);
      if (normalizeDomain(resolved.href) !== host) return;
      if (/\.(png|jpe?g|gif|svg|webp|ico|css|js|xml|woff2?)($|[?#])/i.test(resolved.pathname)) return;
      const k = pageKey(resolved.href);
      const prev = candidates.get(k);
      if (prev) {
        if (!prev.label && label) prev.label = label;
        if (bonus > prev.bonus) prev.bonus = bonus;
      } else {
        candidates.set(k, { url: resolved.href, label: String(label || '').trim(), bonus });
      }
    } catch { /* ignore invalid URL */ }
  };

  for (const h of nativeHits) addUrl(h.url, h.label, 8);

  if (llmsTxt) {
    for (const m of String(llmsTxt).matchAll(/\[([^\]]{1,120})\]\(([^)\s]+)\)/g)) addUrl(m[2], m[1], 1);
    for (const m of String(llmsTxt).matchAll(/https?:\/\/[^\s)>\]]+/gi)) addUrl(m[0], '', 1);
  }

  const sitemapXmls = [];
  if (rootSitemap) sitemapXmls.push(rootSitemap);
  const extraSitemaps = [...String(robotsTxt || '').matchAll(/^Sitemap:\s*(\S+)/gim)].map((m) => m[1].trim()).filter((u) => !u.endsWith('/sitemap.xml'));
  for (const smUrl of extraSitemaps.slice(0, 2)) {
    const xml = await domainSlot(host, () => getRaw(smUrl)).catch(() => { /* child sitemap optional */ return null; });
    if (xml) sitemapXmls.push(xml);
  }
  const childIndexes = [];
  for (const xml of sitemapXmls) {
    if (/<sitemapindex\b/i.test(xml)) {
      for (const m of xml.matchAll(/<sitemap>[\s\S]*?<loc>([^<]+)<\/loc>/gi)) childIndexes.push(m[1].trim());
    }
    for (const m of xml.matchAll(/<url>[\s\S]*?<loc>([^<]+)<\/loc>/gi)) addUrl(m[1]);
  }
  const childXmls = await Promise.all(childIndexes.slice(0, 2).map((u) => domainSlot(host, () => getRaw(u)).catch(() => { /* nested sitemap optional */ return null; })));
  for (const xml of childXmls) {
    if (!xml) continue;
    for (const m of xml.matchAll(/<url>[\s\S]*?<loc>([^<]+)<\/loc>/gi)) addUrl(m[1]);
  }

  if (!candidates.size) return `site_dive found no sitemap.xml, llms.txt, or native search URLs on ${origin}. Try web_search with "site:${host} ${query}".`;

  const terms = extractGapTerms(query);
  const scored = [...candidates.values()].map((c) => {
    const hay = `${c.url} ${c.label}`.toLowerCase();
    let score = (c.bonus || 0) + terms.reduce((n, t) => n + (hay.includes(t.slice(0, Math.min(5, t.length))) ? 3 : 0), 0);
    if (/\.md$|\/docs?|\/spec|\/guide|\/reference/i.test(c.url)) score += 1;
    return { ...c, score };
  }).sort((a, b) => b.score - a.score);

  const picked = scored.slice(0, Math.max(1, Math.min(6, Number(maxPages) || 5)));
  const results = await Promise.all(picked.map(async (c) => {
    const cached = await cacheGet(c.url);
    if (cached) return { ...c, title: cached.title || c.label || c.url, text: cached.text, cached: true };
    try {
      const page = await domainSlot(host, () => plainFetch(c.url));
      if (!page || page.status >= 400 || !page.text) return null;
      await cachePut(page.url || c.url, { title: page.title || c.label, text: page.text });
      return { ...c, url: page.url || c.url, title: page.title || c.label || c.url, text: page.text, cached: false };
    } catch { /* unreadable subpage */ return null; }
  }));

  const usable = results.filter(Boolean);
  if (!usable.length) {
    return `Found ${candidates.size} URLs on ${origin} (top candidates: ${picked.map((p) => p.url).join(', ')}), but plain HTTP could not read them. Open a candidate with fetch_url or browser_open.`;
  }
  const blocks = await Promise.all(usable.map(async (r, i) => {
    const body = query ? await compactEvidenceAsync(r.url, r.text, query) : r.text.slice(0, 1400);
    return `${i + 1}. ${r.title}${r.cached ? ' [cached]' : ''}\n   ${r.url}\n${body}`;
  }));
  const methods = nativeHits.length ? ` (including ${[...new Set(nativeHits.map((h) => h.source))].join(', ')} native search)` : '';
  return `site_dive on ${origin} discovered ${candidates.size} URLs${methods} and read ${usable.length} top match(es):\n\n${blocks.join('\n\n')}`;
}

// Source authority tier for sorting evidence and spotting outdated secondary summaries.
export function classifyAuthority(url, question = '') {
  const uStr = String(url || '');
  if (uStr.startsWith('lookup://')) return 'primary';
  let u;
  try { u = new URL(uStr); } catch { return 'secondary'; }
  const host = u.hostname.toLowerCase().replace(/^www\./, '');
  const p = u.pathname.toLowerCase();
  if (/\.(gov|mil|edu)(\.[a-z]{2})?$/i.test(host)
    || /^(arxiv\.org|rfc-editor\.org|datatracker\.ietf\.org|ietf\.org|w3\.org|doi\.org|pubmed\.ncbi\.nlm\.nih\.gov|pmc\.ncbi\.nlm\.nih\.gov|raw\.githubusercontent\.com|courtlistener\.com)$/i.test(host)
    || (host === 'github.com' && /\/releases(?:\/|$)/.test(p))
    || /\/llms(?:-full)?\.txt$/.test(p)) {
    return 'primary';
  }
  if (/^docs\./i.test(host)
    || /^\/(?:docs?|documentation|specification|spec|reference|api)(?:\/|$)/.test(p)
    || /^(wikipedia\.org|en\.wikipedia\.org|npmjs\.com|pypi\.org|github\.com)$/i.test(host)) {
    return 'official';
  }
  const sld = host.split('.').slice(-2, -1)[0] || '';
  const words = String(question || '').toLowerCase().replace(/[^a-z0-9 ]/g, ' ').split(/\s+/).filter(Boolean);
  for (let i = 0; i < words.length - 1; i++) {
    let joined = words[i];
    for (let j = i + 1; j < words.length && joined.length < sld.length; j++) {
      joined += words[j];
      if (joined === sld) return 'official';
    }
  }
  return 'secondary';
}

// Extracts 1-hop primary/official URLs referenced inside read pages.
export function extractPrimaryLinks(text, baseUrl = '') {
  const baseKey = pageKey(baseUrl);
  const found = [];
  const seen = new Set();
  for (const m of String(text || '').matchAll(/https?:\/\/[^\s)\]>"'`*]+/gi)) {
    const clean = m[0].replace(/[.,;:!?]+$/, '');
    const key = pageKey(clean);
    if (!key || key === baseKey || seen.has(key)) continue;
    if (/\.(png|jpe?g|gif|svg|webp|ico|css|js|woff2?)($|[?#])/i.test(clean)) continue;
    if (/^https?:\/\/(?:twitter\.com|x\.com)\/(?:intent|share)/i.test(clean)) continue;
    const isPrimaryLike = /\.pdf($|[?#])/i.test(clean)
      || /^https?:\/\/(?:arxiv\.org\/abs\/|raw\.githubusercontent\.com\/|github\.com\/[^/]+\/[^/]+\/releases|www\.rfc-editor\.org|datatracker\.ietf\.org|www\.w3\.org|pmc\.ncbi\.nlm\.nih\.gov|www\.courtlistener\.com)/i.test(clean)
      || /^https?:\/\/[^/]*\.(gov|mil)\//i.test(clean)
      || /\/(?:specification|spec|docs|llms(?:-full)?\.txt)(?:\/|$)/i.test(clean);
    if (!isPrimaryLike) continue;
    seen.add(key);
    found.push({ url: clean, rank: classifyAuthority(clean) === 'primary' ? 2 : 1 });
  }
  return found.sort((a, b) => b.rank - a.rank).map((x) => x.url).slice(0, 6);
}

// Scores outbound links inside read pages by anchor + surrounding context overlap with unanswered sub-questions.
export function extractRelevantLinks(text, baseUrl = '', targetTerms = [], { seenUrls = new Set(), hostCounts = new Map(), max = 6 } = {}) {
  const s = String(text || '');
  const baseKey = pageKey(baseUrl);
  const terms = [...new Set((targetTerms || []).map((t) => String(t).toLowerCase()).filter((t) => t.length >= 3))];
  const byKey = new Map();

  const addCandidate = (rawUrl, label, idx, spanLen = 0) => {
    const clean = String(rawUrl || '').replace(/[.,;:!?]+$/, '');
    if (!/^https?:\/\//i.test(clean)) return;
    if (/\.(png|jpe?g|gif|svg|webp|ico|css|js|woff2?)($|[?#])/i.test(clean)) return;
    if (/^https?:\/\/(?:twitter\.com|x\.com|facebook\.com|linkedin\.com)\/(?:intent|share|sharer)/i.test(clean)) return;
    const k = pageKey(clean);
    if (!k || k === baseKey || seenUrls.has(k)) return;
    const host = normalizeDomain(clean) || '_unknown';
    if ((hostCounts.get(host) || 0) >= 2) return;
    const localCtx = label
      ? `${label} ${clean}`.toLowerCase()
      : `${s.slice(Math.max(0, idx - 45), Math.min(s.length, idx + clean.length + 45))} ${clean}`.toLowerCase();
    const hits = terms.reduce((n, t) => n + (localCtx.includes(t.slice(0, Math.min(5, t.length))) ? 2 : 0), 0);
    const authBonus = classifyAuthority(clean) === 'primary' ? 2 : classifyAuthority(clean) === 'official' ? 1 : 0;
    const score = hits + authBonus;
    if (terms.length && hits === 0 && authBonus < 2) return;
    const prev = byKey.get(k);
    if (!prev || score > prev.score) {
      byKey.set(k, { url: clean, title: label || `Reference (${host})`, snippet: '', score });
    }
  };

  for (const m of s.matchAll(/\[([^\]]{1,120})\]\((https?:\/\/[^)\s]+)\)/gi)) {
    addCandidate(m[2], m[1].trim(), m.index, m[0].length);
  }
  for (const m of s.matchAll(/https?:\/\/[^\s)\]>"'`*]+/gi)) {
    if (m.index > 0 && s[m.index - 1] === '(') continue; // already scored with explicit Markdown label above
    addCandidate(m[0], '', m.index);
  }

  return [...byKey.values()].sort((a, b) => b.score - a.score).slice(0, max);
}

// Compares dates and single-value unit metrics across entries to surface conflicts for weak models.
export function detectConflicts(entries) {
  const notes = [];
  const dated = entries.map((e) => {
    const years = [...`${e.title} ${e.url} ${e.evidence}`.matchAll(/\b(20(?:1[89]|2\d))\b/g)].map((m) => Number(m[1]));
    return { ...e, maxYear: years.length ? Math.max(...years) : 0 };
  }).filter((e) => e.maxYear > 0);
  const newestPrimary = dated.filter((e) => e.authority !== 'secondary').sort((a, b) => b.maxYear - a.maxYear)[0];
  if (newestPrimary) {
    for (const sec of dated.filter((e) => e.authority === 'secondary')) {
      if (newestPrimary.maxYear - sec.maxYear >= 1) {
        notes.push(`Freshness gap: ${newestPrimary.authority} source "${newestPrimary.title}" references ${newestPrimary.maxYear}, whereas secondary source "${sec.title}" references ${sec.maxYear} — prefer the newer ${newestPrimary.authority} source.`);
        break;
      }
    }
  }
  const unitValues = new Map();
  for (const e of entries) {
    const hits = new Map();
    for (const m of String(e.evidence || '').matchAll(/(?:(\$)\s?(\d+(?:,\d{3})*(?:\.\d+)?)\b|\b(\d+(?:\.\d+)?)\s*(%|w\b|watts?|gb\b|tb\b|ms\b))/gi)) {
      const unit = (m[1] || m[4] || '').toLowerCase().replace(/^watts?$/, 'w');
      const num = Number(String(m[2] || m[3]).replace(/,/g, ''));
      if (!Number.isFinite(num) || num <= 0) continue;
      if (!hits.has(unit)) hits.set(unit, []);
      hits.get(unit).push({ num, raw: m[0].trim() });
    }
    for (const [unit, vals] of hits) {
      const uniq = [...new Map(vals.map((v) => [v.num, v])).values()];
      if (uniq.length === 1) {
        if (!unitValues.has(unit)) unitValues.set(unit, []);
        unitValues.get(unit).push({ entry: e, ...uniq[0] });
      }
    }
  }
  for (const [, list] of unitValues) {
    if (list.length < 2) continue;
    const sorted = [...list].sort((a, b) => b.num - a.num);
    const hi = sorted[0];
    const lo = sorted.at(-1);
    if (lo.num > 0 && (hi.num - lo.num) / hi.num >= 0.15) {
      notes.push(`Value discrepancy: "${hi.entry.title}" (${hi.entry.authority}) states ${hi.raw}, while "${lo.entry.title}" (${lo.entry.authority}) states ${lo.raw}. Verify which context/tier applies.`);
      if (notes.length >= 4) break;
    }
  }
  return notes;
}

// Splits a compound prompt into explicit sub-questions so the answer doesn't skip parts.
export function splitSubQuestions(question) {
  const q = String(question || '').trim();
  if (!q) return [];
  const rawParts = q
    .replace(/\?/g, '?\n')
    .replace(/\s*;\s*/g, '\n')
    .replace(/\s+\b(?:and\s+(?=what|how|which|why|whether|when|where)|plus\b|also\b)/gi, '\n')
    .split(/\n+/)
    .map((s) => s.trim().replace(/^and\s+/i, '').replace(/[.;,]+$/, '').trim())
    .filter((s) => s.length >= 6);
  return (rawParts.length ? rawParts : [q]).slice(0, 5);
}

// Verifies cited URLs and sub-question coverage against what deepResearch + other tool calls actually gathered.
export function checkResearchAnswer(answer, record, extraEvidence = '') {
  const issues = [];
  if (!record) return issues;
  const text = String(answer || '');
  const extraUrls = [...String(extraEvidence || '').matchAll(/https?:\/\/[^\s)\]>"'`*]+/gi)].map((m) => m[0].replace(/[.,;:!?]+$/, ''));
  const combinedUrls = [...(record.urls || []), ...extraUrls];
  const allowedCores = new Set(combinedUrls.map(urlCore).filter(Boolean));
  const allowedHosts = new Set(combinedUrls.map((u) => normalizeDomain(u)).filter(Boolean));
  const reqUrls = new Set([...String(record.question || '').matchAll(/https?:\/\/[^\s)\]>"'`*]+/gi)].map((m) => urlCore(m[0])));

  for (const m of text.matchAll(/https?:\/\/[^\s)\]>"'`*]+/gi)) {
    const clean = m[0].replace(/[.,;:!?]+$/, '');
    const core = urlCore(clean);
    if (reqUrls.has(core) || allowedCores.has(core)) continue;
    const host = normalizeDomain(clean);
    const prefixMatch = allowedHosts.has(host) && [...allowedCores].some((c) => core.startsWith(c) || c.startsWith(core));
    if (!prefixMatch) {
      issues.push({
        kind: 'uncited research url',
        value: clean,
        note: `${clean} did not appear in research sources; cite only URLs recorded in ${record.scratchpadPath || '.agent/research-notes.md'}.`,
      });
    }
  }

  const lower = text.toLowerCase();
  const explicitGap = /\b(not confirmed|not found|could not confirm|unavailable|no open source)\b/i.test(text);
  for (const sub of record.coveredSubQuestions || []) {
    const terms = extractGapTerms(sub);
    if (!terms.length) continue;
    const hit = terms.some((t) => lower.includes(t.slice(0, Math.min(5, t.length))));
    if (!hit && !explicitGap) {
      issues.push({
        kind: 'missed sub-question',
        value: sub,
        note: `Your answer omitted this sub-question even though sources covered it: "${sub}". Check ${record.scratchpadPath || '.agent/research-notes.md'}.`,
      });
    }
  }
  return issues;
}

// Picks up to `max` candidate pages across search result lists, capping each domain at `perDomain`.
export function pickDiversePages(lists, { max = 8, perDomain = 2, isFailed = () => false, seenUrls = new Set(), hostCounts = new Map() } = {}) {
  const pages = [];
  for (let rank = 0; pages.length < max && lists.some((l) => l.length > rank); rank++) {
    for (const r of lists.map((l) => l[rank])) {
      if (!r?.url || pages.length >= max) continue;
      const key = pageKey(r.url);
      if (seenUrls.has(key) || isFailed(r.url)) continue;
      const host = normalizeDomain(r.url) || '_unknown';
      const used = hostCounts.get(host) || 0;
      if (used >= perDomain) continue;
      seenUrls.add(key);
      hostCounts.set(host, used + 1);
      pages.push(r);
    }
  }
  return pages;
}

function cleanPageText(pageText) {
  return String(pageText || '')
    .replace(/^[\s\S]*?\nTitle: .*\n/, '')
    .replace(/^The \d+ parts? of this page \([^)]+\) that best match "[\s\S]*?", in page order:\s*/i, '')
    .replace(/^Best matching passage with neighboring text \[at \d+\]:\s*/im, '')
    .replace(/^Other selected passages in page order:\s*/im, '')
    .replace(/\n\n\(To read around a part[\s\S]*$/, '')
    .trim();
}

const CACHE_RELEVANCE_STOP = new Set('who whom whose what which when where why how was were did does is are the and for with from that this into than then its his her their about best most compare comparison vs between latest current overview guide review exist supports support local official verifiable verifiably released general identify actual exact find check give using available right late early distinguish measured hypothetical options option system speculative speculate source sources information details concrete recommend recommendations fit run fast new open free tool tools developer developers dev software project projects app apps code build make work working way ways good top popular real people use used help need want can will would should could like more much many some any all one two year years time day days list great modern useful worth actually really online web site sites page pages article post blog github repo repos data file files get getting set just also only very well high low small large big simple easy quick full main key major common different other various several based built written made running explain describe summarize analyze evaluate'.split(' '));
const ANCHOR_DATE_WORDS = new Set('january february march april may june july august september october november december monday tuesday wednesday thursday friday saturday sunday'.split(' '));

// Strict topical gate for cache pre-check so unrelated pages stored from earlier tasks never pollute a new research dossier.
export function isCachePassageRelevant(question, passage) {
  const body = cleanPageText(String(passage?.text || passage?.snippet || ''));
  const url = String(passage?.url || '');
  const title = String(passage?.title || '');
  if (!url || !/^https?:\/\//i.test(url) || body.length < 80) return false;
  const qStr = String(question || '');
  const rawTerms = [...new Set((qStr.toLowerCase().match(/[a-z0-9][a-z0-9-]{2,}/g) || []))];
  const topical = rawTerms
    .filter((w) => w.length >= 3 && !/^(?:19|20)\d\d$/.test(w) && !CACHE_RELEVANCE_STOP.has(w))
    .slice(0, 12);
  if (!topical.length) return false;
  const titleUrl = `${title} ${url}`.toLowerCase();
  const hay = `${title} ${body}`.toLowerCase();
  const hasTerm = (target, t) => {
    const stem = t.length >= 4 && t.endsWith('s') && !/(ss|us|is)$/i.test(t) ? t.slice(0, -1) : t;
    const esc = stem.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp(`(?:^|[^a-z0-9])${esc}(?:s|es)?(?=$|[^a-z0-9])`, 'i').test(target);
  };
  const anchors = [];
  for (const m of qStr.matchAll(/\b([A-Za-z][A-Za-z0-9-]{2,})\b/g)) {
    const tok = m[1];
    const low = tok.toLowerCase();
    if (CACHE_RELEVANCE_STOP.has(low) || ANCHOR_DATE_WORDS.has(low)) continue;
    const isAllCapsOrCamel = /^[A-Z0-9-]{3,}$/.test(tok) || /[a-z][A-Z]/.test(tok);
    const isCapitalizedMidSentence = m.index > 0 && /^[A-Z]/.test(tok);
    if ((isAllCapsOrCamel || isCapitalizedMidSentence) && !anchors.includes(low)) anchors.push(low);
  }
  if (anchors.length) {
    const anchorHits = anchors.filter((a) => hasTerm(hay, a)).length;
    const needAnchors = anchors.length <= 2 ? anchors.length : Math.ceil(anchors.length * 0.5);
    if (anchorHits < needAnchors) return false;
  }
  const bodyTitleHits = topical.filter((t) => hasTerm(hay, t)).length;
  const titleUrlHits = topical.filter((t) => hasTerm(titleUrl, t)).length;
  if (titleUrlHits < 1) return false;
  const need = topical.length <= 2 ? topical.length : Math.max(3, Math.ceil(topical.length * 0.5));
  return bodyTitleHits >= need;
}

// Keeps only clean text, dates/numbers, and top matching passages from a read result.
function compactEvidence(pageText, question) {
  const clean = cleanPageText(pageText);
  if (!clean) return '';
  if (clean.length <= 1500 && !/^Nothing on this page/m.test(clean)) return clean;
  const passages = bestPassages(clean, question, { count: 4, size: 550 });
  if (passages.length) return passages.map((p) => p.text.trim()).join('\n...\n').slice(0, 1700);
  return clean.slice(0, 1500);
}

// Uses SQLite FTS5 passage index for long cached pages to eliminate truncation blindness.
export async function compactEvidenceAsync(url, pageText, question) {
  const clean = cleanPageText(pageText);
  if (!clean) return '';
  if (clean.length > 2000 && question) {
    const hits = await cacheSearchPassages(question, { url, limit: 4 }).catch(() => { /* fts passage fallback */ return []; });
    if (hits.length) {
      return hits.map((h) => `[at ${h.offset_char}] ${h.text.trim()}`).join('\n...\n').slice(0, 1900);
    }
  }
  return compactEvidence(pageText, question);
}

async function writeScratchpad(workspace, question, entries, blocked, checklistLines, conflictNotes) {
  if (!workspace) return '';
  const dir = path.join(workspace, '.agent');
  const file = path.join(dir, 'research-notes.md');
  const lines = [
    `# Research Notes: ${question}`,
    `Updated: ${new Date().toISOString()}`,
    '',
    '## Sub-Question Checklist',
    ...checklistLines,
    '',
  ];
  if (conflictNotes.length) {
    lines.push('## Potential Conflicts / Freshness Notes', ...conflictNotes.map((c) => `- ${c}`), '');
  }
  lines.push(
    '## Confirmed Evidence (Sorted by Source Authority)',
    ...(entries.length
      ? entries.map((e, i) => `### ${i + 1}. [${e.authority.toUpperCase()}] ${e.title || e.url}\nSource: ${e.url}\n\n${e.evidence}\n`)
      : ['_(No open sources yielded matching evidence yet.)_', '']),
  );
  if (blocked.length) {
    lines.push('## Blocked / Gated Sources', ...blocked.map((b) => `- ${b.url} [${b.gate || 'blocked'}]: ${b.error}`));
  }
  try {
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(file, lines.join('\n'), 'utf8');
    return file;
  } catch { /* scratchpad is best-effort */ return ''; }
}

const AUTH_RANK = { primary: 3, official: 2, secondary: 1 };

export async function deepResearch({
  question,
  queries = [],
  maxSources = 8,
  search,
  read,
  lookupFn = null,
  findSimilarFn = findSimilarApi,
  reserveSearch = () => ({ stop: false, note: '' }),
  isFailed = () => false,
  workspace = '',
  distill = null,
  onRead = null,
  onComplete = null,
  pageTimeoutMs = 45000,
  maxHops = 3,
  hopBudgetMs = 25000,
  compactMode = false,
  useCachePrecheck = true,
}) {
  const q = String(question || '').trim();
  if (!q) throw new Error('deepResearch needs question.');
  const max = Math.max(1, Math.min(10, Number(maxSources) || 8));

  const initialQueries = expandQueries(q, queries);
  const subQuestions = splitSubQuestions(q);
  const officialPlans = typeof lookupFn === 'function' ? planOfficialLookups(q) : [];

  const b1 = reserveSearch(initialQueries);
  if (b1?.stop) return b1.note;

  const seenUrls = new Set();
  const hostCounts = new Map();
  const allSearchQueries = new Set(initialQueries.map((s) => s.toLowerCase()));
  const entries = [];
  const blocked = [];
  const rawTexts = [];
  const readUrlSet = new Set();

  // Instant 0-3ms local FTS5 passage pre-check: recalls verified evidence stored from earlier runs at zero API cost.
  if (useCachePrecheck) {
    const cachedHits = await cacheSearchPassages(q, { limit: 6 }).catch(() => { /* local cache optional */ return []; });
    let recalled = 0;
    for (const h of cachedHits) {
      if (recalled >= 2) break;
      const body = cleanPageText(String(h?.text || h?.snippet || ''));
      if (!h?.url || isFailed(h.url) || !isCachePassageRelevant(q, { ...h, text: body })) continue;
      const k = pageKey(h.url);
      if (seenUrls.has(k)) continue;
      seenUrls.add(k);
      const host = normalizeDomain(h.url) || '_unknown';
      hostCounts.set(host, (hostCounts.get(host) || 0) + 1);
      entries.push({ url: h.url, title: `${h.title || h.url} (local cache)`, evidence: body.slice(0, 1700), authority: classifyAuthority(h.url, q) });
      rawTexts.push({ url: h.url, text: `URL: ${h.url}\nTitle: ${h.title || h.url}\n${body}` });
      recalled++;
    }
  }

  const tryOpenAccessFallback = async (p) => {
    if (typeof lookupFn !== 'function') return null;
    const doi = `${p.url} ${p.title || ''} ${p.snippet || ''}`.match(/\b(10\.\d{4,9}\/[^\s)>\]"'`]+)/i)?.[1]?.replace(/[.,;?!:]+$/, '') || '';
    if (doi) {
      const text = await lookupFn({ kind: 'unpaywall', query: doi }).catch(() => { /* unpaywall fallback optional */ return ''; });
      const oaUrl = text?.match(/Open URL:\s*(https?:\/\/\S+)/i)?.[1];
      if (oaUrl && !readUrlSet.has(pageKey(oaUrl))) return oaUrl;
    }
    const archText = await lookupFn({ kind: 'archive', query: p.url }).catch(() => { /* archive fallback optional */ return ''; });
    const archUrl = archText?.match(/https:\/\/web\.archive\.org\/web\/\S+/i)?.[0];
    if (archUrl && !readUrlSet.has(pageKey(archUrl))) return archUrl;
    return null;
  };

  const fetchOnePage = async (p) => {
    const host = normalizeDomain(p.url);
    let timer;
    const timeout = new Promise((resolve) => {
      timer = setTimeout(() => resolve({ p, error: `took over ${Math.round(pageTimeoutMs / 1000)} seconds` }), pageTimeoutMs);
    });
    const attempt = async () => {
      const cached = await cacheGet(p.url);
      if (cached) {
        return { p, text: `URL: ${cached.url}\nTitle: ${cached.title || p.title || cached.url}\n${cached.text}`, cached: true };
      }
      const docAlt = discoverPrimaryDocUrl(p.url);
      const preferAlt = docAlt && !seenUrls.has(pageKey(docAlt)) && !/\/llms\.txt$/i.test(docAlt);
      if (preferAlt) {
        const altCached = await cacheGet(docAlt);
        if (altCached) {
          seenUrls.add(pageKey(docAlt));
          return { p: { ...p, url: docAlt }, text: `URL: ${altCached.url}\nTitle: ${altCached.title || docAlt}\n${altCached.text}`, cached: true };
        }
        try {
          const altText = await domainSlot(normalizeDomain(docAlt), () => read(docAlt, q));
          if (altText && !/^Nothing on this page/m.test(altText) && altText.length >= 200) {
            seenUrls.add(pageKey(docAlt));
            return { p: { ...p, url: docAlt }, text: altText, cached: false };
          }
        } catch { /* fall back to original URL */ }
      }
      const text = await domainSlot(host, () => read(p.url, q));
      return { p, text, cached: false };
    };
    const work = attempt().catch((err) => ({ p, error: String(err?.message || err || 'read failed').split(/\. |\n/)[0].slice(0, 140) })).finally(() => clearTimeout(timer));
    let res = await Promise.race([work, timeout]);
    const maybeGate = res.error ? classifyGate(res.error) : (res.text?.length < 1000 ? classifyGate(res.text) : null);
    if (maybeGate === 'paywall') {
      const oaUrl = await tryOpenAccessFallback(p);
      if (oaUrl) {
        seenUrls.add(pageKey(oaUrl));
        readUrlSet.add(pageKey(oaUrl));
        try {
          const oaText = await domainSlot(normalizeDomain(oaUrl), () => read(oaUrl, q));
          if (oaText && oaText.length >= 40) res = { p: { ...p, url: oaUrl, title: `${p.title || p.url} (Open Access copy)` }, text: oaText, cached: false };
        } catch { /* keep original blocked error below */ }
      }
    }
    return res;
  };

  const ingestResults = async (out) => {
    const newRaw = [];
    for (const r of out) {
      if (r.error) {
        const gate = classifyGate(r.error);
        blocked.push({ url: r.p.url, title: r.p.title || r.p.url, error: r.error, gate });
        onRead?.({ url: r.p.url, title: r.p.title, ok: false, error: r.error, gate });
        continue;
      }
      const gate = classifyGate(r.text);
      if (gate && r.text.length < 1000) {
        blocked.push({ url: r.p.url, title: r.p.title || r.p.url, error: `gated (${gate})`, gate });
        onRead?.({ url: r.p.url, title: r.p.title, ok: false, error: `gated (${gate})`, gate });
        continue;
      }
      rawTexts.push({ url: r.p.url, text: r.text });
      newRaw.push({ url: r.p.url, text: r.text });
      const readTitle = r.text.match(/^Title: (.+)$/m)?.[1]?.trim() || r.p.title || r.p.url;
      if (!r.cached && r.text.length >= 120) {
        const rawClean = cleanPageText(r.text);
        await cachePut(r.p.url, { title: readTitle, text: rawClean || r.text });
      }
      let ev = '';
      if (typeof distill === 'function') {
        try { ev = String(await distill({ url: r.p.url, title: r.p.title, text: r.text }, q) || '').trim(); } catch { /* fall back to local extraction */ }
      }
      ev ||= await compactEvidenceAsync(r.p.url, r.text, q);
      if (ev && !/^Nothing on this page/m.test(ev)) {
        entries.push({ url: r.p.url, title: readTitle, evidence: ev, authority: classifyAuthority(r.p.url, q) });
        onRead?.({ url: r.p.url, title: readTitle, ok: true });
      } else {
        blocked.push({ url: r.p.url, title: r.p.title || r.p.url, error: 'nothing on it matched', gate: null });
        onRead?.({ url: r.p.url, title: r.p.title, ok: false, error: 'no match', gate: null });
      }
    }
    return newRaw;
  };

  const runReads = async (batch) => {
    const out = [];
    for (let i = 0; i < batch.length; i += 4) {
      const chunk = batch.slice(i, i + 4);
      out.push(...await Promise.all(chunk.map(fetchOnePage)));
    }
    return ingestResults(out);
  };

  // Stage 2: Parallel search with speculative prefetch (begin reading top novel URLs immediately as each query resolves).
  const specLimit = Math.min(max, 5);
  const specReads = [];
  const searchLists = await Promise.all(initialQueries.map(async (s) => {
    const list = await search(s).then((t) => (Array.isArray(t) ? t : parseResults(t))).catch(() => { /* continue with remaining searches */ return []; });
    for (const r of list.slice(0, 2)) {
      if (readUrlSet.size >= specLimit) break;
      if (!r?.url || isFailed(r.url)) continue;
      const key = pageKey(r.url);
      if (seenUrls.has(key)) continue;
      const host = normalizeDomain(r.url) || '_unknown';
      if ((hostCounts.get(host) || 0) >= 2) continue;
      seenUrls.add(key);
      hostCounts.set(host, (hostCounts.get(host) || 0) + 1);
      readUrlSet.add(key);
      specReads.push(fetchOnePage(r));
    }
    return list;
  }));

  const [officialHits, specResults] = await Promise.all([
    Promise.all(officialPlans.map(async (p) => {
      try {
        const text = await lookupFn(p);
        if (!text || /\bhas no|returned no\b/i.test(text.split('\n')[0])) return null;
        const firstUrl = text.match(/https?:\/\/[^\s)>|]+/)?.[0] || `lookup://${p.kind}/${encodeURIComponent(p.query)}`;
        return { title: `Official ${p.kind.toUpperCase()} API (${p.query})`, url: firstUrl, evidence: String(text).slice(0, 1700), authority: 'primary', rawText: String(text) };
      } catch { /* official lookup optional */ return null; }
    })),
    Promise.all(specReads),
  ]);

  for (const hit of officialHits) {
    if (!hit) continue;
    seenUrls.add(pageKey(hit.url));
    entries.push({ url: hit.url, title: hit.title, evidence: hit.evidence, authority: hit.authority });
    rawTexts.push({ url: hit.url, text: hit.rawText });
  }

  let frontierTexts = [];
  if (specResults.length) frontierTexts.push(...await ingestResults(specResults));

  const remainingRound1Slots = Math.max(0, max - readUrlSet.size);
  if (remainingRound1Slots > 0) {
    const extraRound1 = pickDiversePages(searchLists, { max: remainingRound1Slots, perDomain: 2, isFailed, seenUrls, hostCounts });
    if (extraRound1.length) frontierTexts.push(...await runReads(extraRound1));
  }
  if (!frontierTexts.length) frontierTexts = [...rawTexts];

  // Stage 3 & 4: Bounded Multi-Hop Link Chasing (up to maxHops=3) + gap-check follow-up queries.
  const hopCap = Math.max(1, Math.min(3, Number(maxHops) || 3));
  const hopStart = Date.now();
  let followUpRounds = 0;
  let followUpQueries = [];
  let extraLists = [];
  const allTerms = extractGapTerms(q);

  for (let hop = 1; hop <= hopCap; hop++) {
    if (Date.now() - hopStart > hopBudgetMs) break;
    if (entries.length >= max + 3) break;
    const corpus = entries.map((e) => `${e.title}\n${e.evidence}`).join('\n').toLowerCase();
    const missingTerms = allTerms.filter((t) => !corpus.includes(t.slice(0, Math.min(5, t.length))));
    const targetTerms = [...new Set([...missingTerms, ...allTerms])];

    const hopCandidates = [];
    for (const rt of frontierTexts) {
      for (const u of extractPrimaryLinks(rt.text, rt.url)) {
        const k = pageKey(u);
        const h = normalizeDomain(u) || '_unknown';
        if (seenUrls.has(k) || isFailed(u) || (hostCounts.get(h) || 0) >= 2) continue;
        if (!hopCandidates.some((x) => pageKey(x.url) === k)) {
          hopCandidates.push({ title: `Primary Reference (${h})`, url: u, snippet: '' });
        }
      }
      for (const rel of extractRelevantLinks(rt.text, rt.url, targetTerms, { seenUrls, hostCounts, max: 3 })) {
        const k = pageKey(rel.url);
        if (!hopCandidates.some((x) => pageKey(x.url) === k)) hopCandidates.push(rel);
      }
    }

    const needMore = entries.length < 2 || missingTerms.length >= 1 || hopCandidates.length > 0 || (entries.length < Math.min(3, max) && blocked.length > 0);
    if (!needMore) break;

    const roomLeft = Math.max(1, Math.min(4, max + 3 - entries.length));
    const batch = [];
    for (const cand of hopCandidates.slice(0, Math.min(3, roomLeft))) {
      seenUrls.add(pageKey(cand.url));
      const h = normalizeDomain(cand.url) || '_unknown';
      hostCounts.set(h, (hostCounts.get(h) || 0) + 1);
      batch.push(cand);
    }

    if (hop === 1 && (entries.length < 2 || missingTerms.length >= 2) && batch.length < roomLeft) {
      const baseKw = questionKeywords(q) || q;
      const candidateFollowUps = [
        missingTerms.length ? `${baseKw} ${missingTerms.slice(0, 3).join(' ')}`.trim() : '',
        blocked.length && entries.length < 2 ? `${baseKw} official documentation OR primary source`.trim() : '',
      ].filter((s) => s && !allSearchQueries.has(s.toLowerCase())).slice(0, 2);
      if (candidateFollowUps.length) {
        const b2 = reserveSearch(candidateFollowUps);
        if (!b2?.stop) {
          followUpQueries = candidateFollowUps;
          extraLists = await Promise.all(candidateFollowUps.map((s) => search(s).then((t) => (Array.isArray(t) ? t : parseResults(t))).catch(() => { /* continue without failed follow-up */ return []; })));
          batch.push(...pickDiversePages([...extraLists, ...searchLists], { max: Math.max(0, roomLeft - batch.length), perDomain: 2, isFailed, seenUrls, hostCounts }));
        }
      }
      // Neural similarity discovery from the strongest non-lookup seed URL (returns [] immediately if Exa is exhausted/unconfigured).
      const seedEntry = entries.find((e) => /^https?:\/\//i.test(e.url) && !e.url.startsWith('lookup://'));
      if (seedEntry && batch.length < roomLeft && typeof findSimilarFn === 'function') {
        const sim = await findSimilarFn(seedEntry.url, { numResults: 4 }).catch(() => { /* similarity discovery optional */ return []; });
        if (sim.length) batch.push(...pickDiversePages([sim], { max: Math.max(0, Math.min(2, roomLeft - batch.length)), perDomain: 1, isFailed, seenUrls, hostCounts }));
      }
    }

    if (!batch.length) break;
    followUpRounds++;
    frontierTexts = await runReads(batch.slice(0, roomLeft));
    if (!frontierTexts.length) break;
  }

  entries.sort((a, b) => (AUTH_RANK[b.authority] || 1) - (AUTH_RANK[a.authority] || 1));

  const coveredSubQuestions = [];
  const checklistLines = subQuestions.map((sub) => {
    const subTerms = extractGapTerms(sub);
    const matches = entries.map((e, i) => ({ i: i + 1, text: `${e.title}\n${e.evidence}`.toLowerCase() }))
      .filter((x) => subTerms.some((t) => x.text.includes(t.slice(0, Math.min(5, t.length)))));
    if (matches.length) {
      coveredSubQuestions.push(sub);
      return `- [x] ${sub} (covered in [${matches.map((m) => m.i).join(', ')}])`;
    }
    return `- [ ] ${sub} (not confirmed in open sources — state clearly if unverified)`;
  });

  const conflictNotes = detectConflicts(entries);
  const totalSearches = initialQueries.length + followUpQueries.length;
  const scratchpadPath = await writeScratchpad(workspace, q, entries, blocked, checklistLines, conflictNotes);

  const allUrls = [...new Set([...entries.map((e) => e.url), ...rawTexts.map((r) => r.url)])];
  onComplete?.({ question: q, urls: allUrls, subQuestions, coveredSubQuestions, scratchpadPath });

  const blocks = [];
  let room = compactMode ? 6800 : 13500;
  const perEntryCap = compactMode ? 1200 : 2000;
  for (const e of entries) {
    const gap = blocks.length ? 2 : 0;
    const heading = `[${blocks.length + 1}] [${e.authority.toUpperCase()}] ${e.title}\n   ${e.url}\n`;
    const body = e.evidence.slice(0, Math.max(0, Math.min(perEntryCap, room - gap - heading.length)));
    if (room < 300 || heading.length + gap >= room) break;
    blocks.push(heading + body);
    room -= gap + blocks.at(-1).length;
  }
  const digestLines = compactMode
    ? entries.slice(0, 5).map((e, i) => {
      const leadLine = e.evidence.split('\n').map((l) => l.trim()).find((l) => l.length >= 30 && !l.startsWith('[at ') && !l.startsWith('The ')) || e.evidence.slice(0, 180);
      return `- [${i + 1}] ${e.title}: ${leadLine.replace(/\s+/g, ' ').slice(0, 220)}`;
    })
    : [];

  const allFlat = [...searchLists, ...extraLists].flat();
  const unread = [...new Map(allFlat.filter((r) => r?.url && !seenUrls.has(pageKey(r.url))).map((r) => [pageKey(r.url), r])).values()].slice(0, 4);
  const gatedSummary = blocked.map((b) => {
    const hint = b.gate === 'login' ? 'sign-in required — use request_sign_in or Connected sites in Settings'
      : b.gate === 'paywall' ? 'paywall — checked OA fallback, pivot to open source'
      : b.gate === 'bot_wall' ? 'blocked automated access — skip retries and pivot'
      : b.error;
    return `${b.url} (${hint})`;
  });

  return [
    `Deep Research Dossier: ${totalSearches} searches (${[...initialQueries, ...followUpQueries].join(' | ')}), ${entries.length} usable source(s) (${followUpRounds} hop round(s)).`,
    `COUNTS: SEARCHES=${totalSearches}; PAGES_READ=${entries.length + blocked.length}; USABLE=${entries.length}; BLOCKED=${blocked.filter((b) => b.gate).length}; FOLLOW_UP_ROUNDS=${followUpRounds}`,
    b1?.note || '',
    `\nSub-Question Checklist:\n${checklistLines.join('\n')}`,
    digestLines.length ? `\nKey Findings Digest:\n${digestLines.join('\n')}` : '',
    conflictNotes.length ? `\nPotential Conflicts / Freshness Notes:\n- ${conflictNotes.join('\n- ')}` : '',
    '\n' + (blocks.length ? blocks.join('\n\n') : 'None of the readable pages answered the question.'),
    gatedSummary.length ? `\nSkipped / Blocked:\n- ${gatedSummary.join('\n- ')}` : '',
    unread.length ? `\nUnread candidates:\n${unread.map((r) => `- ${r.title} — ${r.url}`).join('\n')}` : '',
    scratchpadPath ? `\nEvidence scratchpad saved to: ${scratchpadPath}` : '',
    '\nThis dossier is self-contained: answer in one turn from these numbered sources using primary/official evidence first, cite exact URLs from above, and explicitly flag any unchecked sub-question as not confirmed.',
  ].filter(Boolean).join('\n');
}
