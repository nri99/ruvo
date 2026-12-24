import { absenceNote } from './grounding.js';
import { isProviderAvailable, markProviderFailure, providerQuotaStatus, resetProviderCooldowns } from './sitehealth.js';
export { isProviderAvailable, markProviderFailure, providerQuotaStatus, resetProviderCooldowns };
// Web search, in layers:
// 1. A search API (Tavily or Brave) when a key is configured.
// 2. SearXNG, a local open-source metasearch engine (scripts/searxng-setup.sh, Docker in WSL). It asks
//    Google, Bing, DuckDuckGo and others at once and copes with any one of them blocking.
// 3. DuckDuckGo's HTML endpoint. Measured: it serves a captcha after one or two quick queries, which
//    is why about half of all searches in earlier sessions came back degraded.
// 4. Wikipedia plus Bing through the browser, as a last resort (Bing returns unrelated results to
//    automated browsers for many queries).
// Results from the layers that answered are merged; CVE IDs also get direct links to official records.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SETTINGS_FILE = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'data', 'settings.json');
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/153.0.0.0 Safari/537.36';

const decodeEntities = (s) => s
  .replace(/<[^>]+>/g, '')
  .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"')
  .replace(/&#x27;|&#39;/g, "'").replace(/&nbsp;/g, ' ')
  .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
  // Hex codes too ("&#x2F;" stayed in snippets; only &#x27; was decoded, 2026-10-24).
  .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
  .replace(/\s+/g, ' ')
  .trim();

function unwrapDdgUrl(href) {
  const m = href.match(/[?&]uddg=([^&]+)/);
  if (m) return decodeURIComponent(m[1]);
  return href.startsWith('//') ? `https:${href}` : href;
}

// DuckDuckGo rate-limits bursts with a captcha (seen when helpers searched back to back), so
// requests are spaced out, identical queries are served from a short cache, and the GET form is
// tried before giving up on DuckDuckGo.
// Results are cached for a few hours: agents and benchmark runs repeat the same searches, and every
// avoided request keeps the upstream engines from rate-limiting this connection.
const CACHE_MS = 3 * 60 * 60 * 1000;
// Kept on disk too, so a restart (which happens on every update) doesn't send the same searches again.
const CACHE_FILE = path.join(path.dirname(SETTINGS_FILE), 'search-cache.json');
const cache = new Map(); // normalized query -> { at, text }
try {
  for (const [k, v] of Object.entries(JSON.parse(fs.readFileSync(CACHE_FILE, 'utf8')))) if (Date.now() - v.at < CACHE_MS) cache.set(k, v);
} catch { /* no cache yet */ }
let cacheTimer = null;
function remember(key, text) {
  cache.set(key, { at: Date.now(), text });
  clearTimeout(cacheTimer);
  cacheTimer = setTimeout(() => {
    for (const [k, v] of cache) if (Date.now() - v.at > CACHE_MS) cache.delete(k);
    while (cache.size > 500) cache.delete(cache.keys().next().value);
    try { fs.writeFileSync(CACHE_FILE, JSON.stringify(Object.fromEntries(cache))); } catch { /* best effort */ }
  }, 5000);
}

// One request at a time with a minimum gap between them.
export function spacer(gapMs) {
  let queue = Promise.resolve();
  let last = 0;
  return (fn) => {
    const run = queue.then(async () => {
      const wait = last + gapMs - Date.now();
      if (wait > 0) await new Promise((r) => setTimeout(r, wait));
      last = Date.now();
      return fn();
    });
    queue = run.catch(() => {});
    return run;
  };
}
const spaced = spacer(1500); // DuckDuckGo
// SearXNG fans each query out to every engine at once, so an agent's three parallel searches were
// three simultaneous hits on Google, Brave and DuckDuckGo: all three answered with captchas or
// "too many requests" within an hour of use.
const searxngSpaced = spacer(1000);

export function parseDdg(html) {
  if (/bots use DuckDuckGo|anomaly-modal|challenge-form/i.test(html)) throw new Error('DuckDuckGo served a captcha');
  const results = [];
  // Each result block holds a title link (result__a) followed by a snippet (result__snippet).
  for (const block of html.split(/<div class="result results_links/).slice(1)) {
    const a = block.match(/class="result__a"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/);
    if (!a) continue;
    const url = unwrapDdgUrl(a[1].replace(/&amp;/g, '&'));
    if (/duckduckgo\.com\/y\.js|bing\.com\/aclick/.test(url)) continue; // ads
    const snippet = block.match(/class="result__snippet"[^>]*>([\s\S]*?)<\/a>/)?.[1] || '';
    results.push({ title: decodeEntities(a[2]), url, snippet: decodeEntities(snippet) });
  }
  return results;
}

async function duckduckgo(query) {
  // An error page is no answer: read as one, it said the web has nothing.
  const page = (r) => { if (!r.ok) throw new Error(`DuckDuckGo answered ${r.status}`); return r.text(); };
  // Don't add accept-language: DuckDuckGo answers requests carrying it with a captcha page.
  const post = () => fetch('https://html.duckduckgo.com/html/', {
    method: 'POST',
    headers: { 'user-agent': UA, 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ q: query, kl: 'us-en' }),
    signal: AbortSignal.timeout(15000),
  });
  const get = () => fetch(`https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}&kl=us-en`, {
    headers: { 'user-agent': UA },
    signal: AbortSignal.timeout(15000),
  });
  try {
    return parseDdg(await page(await spaced(post)));
  } catch (e) {
    if (!/captcha/.test(e.message)) throw e;
    await new Promise((r) => setTimeout(r, 2500));
    return parseDdg(await page(await spaced(get)));
  }
}

// ---- optional search APIs (reliable; used first when a key is configured) ----------------
// data/settings.json: "searchApi": { "provider": "tavily" | "brave" | "exa", "key": "..." }
// or an array [{ provider, key }, ...] / { providers: [...] },
// or environment variables EXA_API_KEY / TAVILY_API_KEY / BRAVE_API_KEY.
export function apiConfigs() {
  const out = [];
  const seen = new Set();
  const pushCfg = (c) => {
    const provider = String(c?.provider || '').trim().toLowerCase();
    const key = String(c?.key || '').trim();
    if (!provider || !key || seen.has(provider)) return;
    seen.add(provider);
    out.push({ provider, key });
  };
  let s = {};
  const sf = process.env.AGENT_STUDIO_SETTINGS_FILE || SETTINGS_FILE;
  try { s = JSON.parse(fs.readFileSync(sf, 'utf8')).searchApi || {}; } catch { /* no settings */ }
  const configured = Array.isArray(s) ? s : Array.isArray(s?.providers) ? s.providers : [s];
  for (const c of configured) pushCfg(c);
  if (process.env.EXA_API_KEY) pushCfg({ provider: 'exa', key: process.env.EXA_API_KEY });
  if (process.env.SERPER_API_KEY) pushCfg({ provider: 'serper', key: process.env.SERPER_API_KEY });
  if (process.env.TAVILY_API_KEY) pushCfg({ provider: 'tavily', key: process.env.TAVILY_API_KEY });
  if (process.env.BRAVE_API_KEY) pushCfg({ provider: 'brave', key: process.env.BRAVE_API_KEY });
  return out;
}

function apiConfig() {
  return apiConfigs()[0] || null;
}

async function readErrBody(r) {
  try { return (await r.text()).slice(0, 300); } catch { /* body read best-effort */ return ''; }
}

export async function searchApi({ provider, key }, query) {
  if (provider === 'serper') {
    let r;
    try {
      r = await fetch('https://google.serper.dev/search', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-api-key': key },
        body: JSON.stringify({ q: query, num: 8 }),
        signal: AbortSignal.timeout(20000),
      });
    } catch (e) {
      markProviderFailure('serper', key, 0, e.message);
      throw e;
    }
    if (!r.ok) {
      const body = await readErrBody(r);
      markProviderFailure('serper', key, r.status, body);
      throw new Error(`Serper ${r.status}`);
    }
    return ((await r.json()).organic || []).map((x) => ({
      title: decodeEntities(x.title || ''),
      url: x.link,
      snippet: decodeEntities(x.snippet || ''),
      date: x.date ? String(x.date).slice(0, 16) : '',
    })).filter((x) => x.url);
  }
  if (provider === 'exa') {
    let r;
    try {
      r = await fetch('https://api.exa.ai/search', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-api-key': key },
        body: JSON.stringify({ query, numResults: 8, type: 'auto', contents: { highlights: { numSentences: 3 } } }),
        signal: AbortSignal.timeout(20000),
      });
    } catch (e) {
      markProviderFailure('exa', key, 0, e.message);
      throw e;
    }
    if (!r.ok) {
      const body = await readErrBody(r);
      markProviderFailure('exa', key, r.status, body);
      throw new Error(`Exa ${r.status}`);
    }
    return ((await r.json()).results || []).map((x) => ({
      title: decodeEntities(x.title || x.url || ''),
      url: x.url,
      snippet: decodeEntities((Array.isArray(x.highlights) && x.highlights.length ? x.highlights.join(' … ') : x.text) || ''),
      date: x.publishedDate ? String(x.publishedDate).slice(0, 10) : '',
    })).filter((x) => x.url);
  }
  if (provider === 'tavily') {
    let r;
    try {
      r = await fetch('https://api.tavily.com/search', {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
        body: JSON.stringify({ query, max_results: 8 }),
        signal: AbortSignal.timeout(20000),
      });
    } catch (e) {
      markProviderFailure('tavily', key, 0, e.message);
      throw e;
    }
    if (!r.ok) {
      const body = await readErrBody(r);
      markProviderFailure('tavily', key, r.status, body);
      throw new Error(`Tavily ${r.status}`);
    }
    return (await r.json()).results.map((x) => ({ title: x.title, url: x.url, snippet: x.content }));
  }
  if (provider === 'brave') {
    let r;
    try {
      r = await fetch(`https://api.search.brave.com/res/v1/web/search?count=8&q=${encodeURIComponent(query)}`, {
        headers: { accept: 'application/json', 'x-subscription-token': key },
        signal: AbortSignal.timeout(20000),
      });
    } catch (e) {
      markProviderFailure('brave', key, 0, e.message);
      throw e;
    }
    if (!r.ok) {
      const body = await readErrBody(r);
      markProviderFailure('brave', key, r.status, body);
      throw new Error(`Brave ${r.status}`);
    }
    return ((await r.json()).web?.results || []).map((x) => ({ title: decodeEntities(x.title), url: x.url, snippet: decodeEntities(x.description || '') }));
  }
  throw new Error(`Unknown search provider ${provider}`);
}

const healthyApi = (provider) => apiConfigs().find((c) => c.provider === provider && isProviderAvailable(c.provider, c.key));

// Fast API page extraction fallback for JS SPAs / bot-walled public pages before launching Playwright Chrome.
// Tries Exa /contents first, then Tavily /extract; returns null cleanly if both are unconfigured or exhausted.
export async function extractPageViaApi(url) {
  const exa = healthyApi('exa');
  if (exa) {
    try {
      const r = await fetch('https://api.exa.ai/contents', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-api-key': exa.key },
        body: JSON.stringify({ urls: [url], text: { maxCharacters: 25000 } }),
        signal: AbortSignal.timeout(15000),
      });
      if (!r.ok) {
        markProviderFailure('exa', exa.key, r.status, await readErrBody(r));
      } else {
        const item = (await r.json())?.results?.[0];
        const text = String(item?.text || '').trim();
        if (text.length >= 200) {
          return { url: item.url || url, title: decodeEntities(item.title || url), text, via: 'exa_contents' };
        }
      }
    } catch (e) {
      markProviderFailure('exa', exa.key, 0, e?.message || 'timeout');
    }
  }
  const tavily = healthyApi('tavily');
  if (tavily) {
    try {
      const r = await fetch('https://api.tavily.com/extract', {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${tavily.key}` },
        body: JSON.stringify({ urls: [url] }),
        signal: AbortSignal.timeout(15000),
      });
      if (!r.ok) {
        markProviderFailure('tavily', tavily.key, r.status, await readErrBody(r));
      } else {
        const item = (await r.json())?.results?.[0];
        const text = String(item?.raw_content || item?.content || '').trim();
        if (text.length >= 200) {
          return { url: item.url || url, title: new URL(item.url || url).hostname, text, via: 'tavily_extract' };
        }
      }
    } catch (e) {
      markProviderFailure('tavily', tavily.key, 0, e?.message || 'timeout');
    }
  }
  return null;
}

// Neural similarity discovery from a strong seed URL via Exa /findSimilar; returns [] if exhausted or absent.
export async function findSimilarApi(url, { numResults = 6 } = {}) {
  const exa = healthyApi('exa');
  if (!exa) return [];
  try {
    const r = await fetch('https://api.exa.ai/findSimilar', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-api-key': exa.key },
      body: JSON.stringify({ url, numResults, contents: { highlights: { numSentences: 2 } } }),
      signal: AbortSignal.timeout(15000),
    });
    if (!r.ok) {
      markProviderFailure('exa', exa.key, r.status, await readErrBody(r));
      return [];
    }
    return ((await r.json())?.results || []).map((x) => ({
      title: decodeEntities(x.title || x.url || ''),
      url: x.url,
      snippet: decodeEntities((Array.isArray(x.highlights) && x.highlights.length ? x.highlights.join(' … ') : x.text) || ''),
      date: x.publishedDate ? String(x.publishedDate).slice(0, 10) : '',
    })).filter((x) => x.url);
  } catch (e) {
    markProviderFailure('exa', exa.key, 0, e?.message || 'timeout');
    return [];
  }
}

// Serper Google verticals (/scholar, /patents, /news, /videos); returns null cleanly if unconfigured or exhausted.
export async function searchSerperVertical(vertical, query) {
  const endpoint = ['scholar', 'patents', 'news', 'videos'].includes(String(vertical || '').toLowerCase()) ? vertical.toLowerCase() : '';
  const serper = endpoint ? healthyApi('serper') : null;
  if (!serper) return null;
  try {
    const r = await fetch(`https://google.serper.dev/${endpoint}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-api-key': serper.key },
      body: JSON.stringify({ q: String(query || '').trim(), num: 8 }),
      signal: AbortSignal.timeout(15000),
    });
    if (!r.ok) {
      markProviderFailure('serper', serper.key, r.status, await readErrBody(r));
      return null;
    }
    const j = await r.json();
    const raw = j.organic || j.news || j.videos || [];
    return raw.map((x) => ({
      title: decodeEntities(x.title || ''),
      url: x.link || x.url || '',
      snippet: decodeEntities(x.snippet || x.publicationInfo || ''),
      date: x.date ? String(x.date).slice(0, 16) : (x.year ? String(x.year) : ''),
      citedBy: x.citedBy ?? null,
      pdfUrl: x.pdfUrl || '',
      publicationInfo: decodeEntities(x.publicationInfo || ''),
    })).filter((x) => x.url || x.title);
  } catch (e) {
    markProviderFailure('serper', serper.key, 0, e?.message || 'timeout');
    return null;
  }
}

// ---- SearXNG ---------------------------------------------------------------------------
// data/settings.json "searxngUrl" (default http://127.0.0.1:8888); "searxngUrl": "" turns it off.
function searxngUrl() {
  let s = {};
  try { s = JSON.parse(fs.readFileSync(SETTINGS_FILE, 'utf8')); } catch { /* defaults */ }
  return s.searxngUrl ?? process.env.SEARXNG_URL ?? 'http://127.0.0.1:8888';
}
let searxngDownUntil = 0; // skip it for a while when it isn't running instead of waiting on every search

async function searxng(base, query) {
  const r = await fetch(`${base.replace(/\/$/, '')}/search?format=json&safesearch=2&q=${encodeURIComponent(query)}`, {
    headers: { accept: 'application/json' },
    signal: AbortSignal.timeout(12000),
  });
  if (!r.ok) throw new Error(`SearXNG ${r.status}`);
  return ((await r.json()).results || []).map((x) => ({
    title: decodeEntities(x.title || ''),
    url: x.url,
    snippet: decodeEntities(x.content || ''),
    date: x.publishedDate ? String(x.publishedDate).slice(0, 10) : '',
    engines: x.engines?.length || 1,
  }));
}

// Official records for CVE IDs in the query: exact, current and never blocked.
function cveLinks(query) {
  const ids = [...new Set((String(query).match(/CVE-\d{4}-\d{4,7}/gi) || []).map((x) => x.toUpperCase()))].slice(0, 3);
  return ids.flatMap((id) => [
    { title: `${id} (NVD: severity, affected versions, references)`, url: `https://nvd.nist.gov/vuln/detail/${id}`, snippet: 'Official NIST National Vulnerability Database entry.' },
    { title: `${id} (CVE.org record)`, url: `https://www.cve.org/CVERecord?id=${id}`, snippet: 'Official CVE record.' },
  ]);
}

// Crossword-clue pages are made from whatever people typed, so they "confirm" anything: w-324 answered
// "$1.25 million" from wordplays.com/crossword-solver/Howard-Schultz-donated-$1.25-million-... instead of
// the $2,300 the news reported (webqa-p2, 2026-11-07). They are no source for a fact, unless the question
// is about a crossword.
const CLUE_PAGE = /crossword|danword\.com|wordplays\.com|\/clues?\//i;
export const echoPage = (url, query = '') => CLUE_PAGE.test(String(url)) && !/crossword|clue/i.test(String(query));

// Grokipedia rewrites Wikipedia's articles with a language model and gets numbers wrong: w-3456 gave
// Darrud's 2006 population as 5,171 from grokipedia.com/page/darrud, where Wikipedia's "Darrud" says 4,979
// (webqa-p2, 2026-11-07). Its pages keep Wikipedia's titles, so the Wikipedia article is read instead.
export function realSource(r) {
  const m = String(r?.url || '').match(/^https?:\/\/(?:www\.)?grokipedia\.com\/page\/([^?#]+)/i);
  if (!m) return r;
  const linked = { ...r, url: `https://en.wikipedia.org/wiki/${m[1]}`, title: String(r.title || '').replace(/\s*[—–-]\s*Grokipedia\s*$/i, '') + ' - Wikipedia' };
  // 2026-11-08: this is an unread replacement link, not evidence that Wikipedia made the old claim.
  delete linked.snippet;
  delete linked.date;
  return linked;
}

// Reciprocal Rank Fusion (RRF): merges search lists across multiple APIs/engines cleanly.
// Same page appearing across multiple providers gets summed 1/(k + rank + 1) scores.
export function fuseResultsRRF(lists, query = '', { k = 60 } = {}) {
  const byUrl = new Map();
  for (const list of lists) {
    if (!Array.isArray(list)) continue;
    list.forEach((found, rank) => {
      if (!found?.url || echoPage(found.url, query)) return;
      const r = realSource(found);
      const key = String(r.url).replace(/^https?:\/\/(www\.)?/, '').replace(/[#?].*$/, '').replace(/\/$/, '').toLowerCase();
      const score = 1 / (k + rank + 1) + (Number(r.engines) > 1 ? Number(r.engines) * 0.002 : 0);
      const prev = byUrl.get(key);
      if (prev) {
        prev.score += score;
        if ((!prev.snippet || r.snippet?.length > prev.snippet.length) && r.snippet) prev.snippet = r.snippet;
        if (!prev.date && r.date) prev.date = r.date;
      } else {
        byUrl.set(key, { ...r, score });
      }
    });
  }
  return [...byUrl.values()].sort((a, b) => b.score - a.score);
}

// Same page from several layers counts once; pages several engines agree on rank higher.
function merge(lists, query = '') {
  return fuseResultsRRF(lists, query);
}

// Drops results that share no meaningful word with the query. With Google, Brave and DuckDuckGo
// rate-limited, the remaining engines returned "Nature", "OnlyFans" and "Crispy Fish Cakes" for
// car-rental fee queries, and agents spent steps on them. Generic words (best, cheap, 2027) don't
// count as a match; a word matches by its first five letters (rental/rentals, charges/charged).
const GENERIC = new Set('the and for with from that this what how does are can you your about best cheap cheapest price prices cost costs deal deals near new top vs per day days free online official'.split(' '));
// The query's meaningful words, each with how it matches: a long word by its first five letters
// anywhere (rental/rentals, "dental" in mysoutherndental.com); a short one as a whole word only
// ("SOC" matched "Social Security", 2026-10-20).
function queryTerms(query) {
  return [...new Set((String(query).toLowerCase().match(/[a-z0-9][a-z0-9'-]*/g) || [])
    .filter((w) => w.length >= 3 && !GENERIC.has(w) && !/^(19|20)\d\d$/.test(w)))]
    .map((w) => (w.length >= 5 ? { test: (hay) => hay.includes(w.slice(0, 5)) } : { test: (hay) => new RegExp(`(^|[^a-z0-9])${w.replace(/[^a-z0-9]/g, '\\$&')}($|[^a-z0-9])`).test(hay) }));
}
const hitCount = (terms, r) => { const hay = `${r.title} ${r.snippet} ${r.url}`.toLowerCase(); return terms.filter((t) => t.test(hay)).length; };
const flat = (s) => ` ${String(s).toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()} `;
export function relevant(query, results) {
  // A quoted name must be in the result: engines ignore the quotes, and "Tuktu Ranch" brought ranches
  // in general. Only when some results have every phrase (otherwise the filter would leave nothing).
  const phrases = [...String(query).matchAll(/"([^"]{3,80})"/g)].map((m) => flat(m[1])).filter((p) => p.trim());
  if (phrases.length) {
    const exact = results.filter((r) => { const hay = flat(`${r.title} ${r.snippet} ${r.url}`); return phrases.every((p) => hay.includes(p)); });
    if (exact.length) results = exact;
  }
  const terms = queryTerms(query);
  if (terms.length < 2) return results;
  const scored = results.map((r) => ({ r, n: hitCount(terms, r) }));
  // With most engines rate-limited after hours of use, the ones left matched only the first word:
  // "Southern Dental Associates Springfield" gave Georgia Southern University, and agents searched in
  // circles until they ran out of time (2026-10-20). When some results match two or more of the
  // query's words, the one-word matches go, and the best matches come first.
  const need = terms.length >= 3 && scored.some((x) => x.n >= 2) ? 2 : 1;
  const kept = scored.filter((x) => x.n >= need).sort((a, b) => b.n - a.n).map((x) => x.r);
  // Not one result with any of the query's words is filler from a rate-limited engine, not an answer: a search for a small
  // IT company gave adult videos, one for a car-care firm farmland in India (2026-12-23). "Nothing found" is the truth then.
  return kept;
}
// How many results match at least two of the query's words (one for a short query).
export function strongMatches(query, results) {
  const terms = queryTerms(query);
  const need = terms.length >= 3 ? 2 : 1;
  return results.filter((r) => hitCount(terms, r) >= need).length;
}

// Reading by question (fetch_url's "find", the research tool): the parts of a page that answer it, instead
// of the page from the top 5,000 characters at a time. A small model paging through a long article loses
// the thread or stops early; GPT Researcher and similar tools keep only the passages that fit the question.
// The page is cut into passages (about `size` characters, on paragraph breaks) and ranked by BM25 on the
// question's words: a word of 5+ letters matches by its first five ("telegraphic" finds "telegraph"),
// shorter ones and numbers whole; a quoted phrase found as written counts extra. Question words
// ("which", "year") don't count. Returns the best [{ at, text, score }], in page order; [] if none match.
const ASKING = new Set('who whom whose what which when where why how was were did does is are the and for with from that this into than then its his her their name named year years month day date first last many much'.split(' '));
const SHORT_STOP = new Set('in on of to at by or an as if be no so up us we he me my it do is am'.split(' '));
const SHORT_KEEP = new Set('gb mb tb kb hz ms ai go py js ts ml os db ip rx tx kv q4 q5 q6 q8 fp'.split(' '));
const fold = (s) => String(s).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
const passageTokens = (text) => {
  const out = [];
  for (const t of fold(text).match(/[a-z0-9]+/g) || []) {
    out.push(t);
    const m = t.match(/^(\d+)([a-z]{1,4})$/);
    if (m) out.push(m[1], m[2]);
  }
  return out;
};
export function bestPassages(text, question, { count = 5, size = 700 } = {}) {
  const page = String(text || '');
  const rawWords = [...new Set((fold(question).match(/[a-z0-9][a-z0-9'-]*/g) || []).map((w) => w.replace(/'s$|'/g, '')).filter((w) => !ASKING.has(w)))];
  let words = rawWords.filter((w) => w.length >= 3 || /^\d+$/.test(w) || SHORT_KEEP.has(w));
  if (!words.length) words = rawWords.filter((w) => w.length >= 2 && !SHORT_STOP.has(w));
  if (!words.length || !page.trim()) return [];
  const phrases = [...String(question).matchAll(/"([^"]{3,120})"/g)].map((m) => flat(fold(m[1])));
  // Passages: paragraphs, short ones joined and long ones split, each with where it starts.
  const passages = [];
  let cur = null;
  for (const m of page.matchAll(/[^\n]+(?:\n(?!\s*\n)[^\n]+)*/g)) {
    for (let i = 0; i < m[0].length; i += size) {
      const part = m[0].slice(i, i + size);
      if (cur && cur.text.length + part.length <= size) cur.text += `\n${part}`;
      else passages.push(cur = { at: m.index + i, text: part });
    }
  }
  const match = (w) => (w.length >= 5 && !/^\d+$/.test(w) ? (t) => t.startsWith(w.slice(0, 5)) : (t) => t === w);
  const tests = words.map(match);
  const PRICE_WORD = /^(fees?|prices?|costs?|rates?|charges?|fares?|tuition|admission|much)$/;
  const pricey = /\b(fees?|prices?|costs?|how much|rates?|charges?|fares?|tuition|admission)\b/i.test(question);
  const priceWord = words.map((w) => pricey && PRICE_WORD.test(w));
  // df counts a passage with amounts as mentioning the price word too, so its rarity is judged fairly.
  const toks = passages.map((p) => passageTokens(p.text));
  const avg = toks.reduce((n, t) => n + t.length, 0) / (toks.length || 1) || 1;
  const df = tests.map((test, k) => passages.filter((p, i) => toks[i].some(test) || (priceWord[k] && /[$€£]\s?\d/.test(p.text))).length);
  const scored = passages.map((p, i) => {
    let score = 0;
    // For a price question each amount in the passage ($25) counts as a mention of the price word ("fee", "cost"):
    // a fee table says "Private Vehicle Pass $25", not "fee".
    const amounts = pricey ? (p.text.match(/[$€£]\s?\d/g) || []).length : 0;
    tests.forEach((test, k) => {
      const tf = Math.max(toks[i].filter(test).length, priceWord[k] ? amounts : 0);
      if (!tf) return;
      const idf = Math.log(1 + (passages.length - df[k] + 0.5) / (df[k] + 0.5));
      score += idf * ((tf * 2.2) / (tf + 1.2 * (0.25 + (0.75 * toks[i].length) / avg)));
    });
    const hay = flat(fold(p.text));
    for (const ph of phrases) if (hay.includes(ph)) score += 3;
    // A question about a price wants the passage with the dollar amounts: "entrance fee" on the park's fee page ranked
    // its fee-FREE days first and "Private Vehicle Pass $25" second (2026-11-19 tool tour).
    if (pricey && score > 0 && amounts) score *= 1.3;
    return { ...p, score };
  }).filter((p) => p.score > 0);
  return scored.sort((a, b) => b.score - a.score).slice(0, count).sort((a, b) => a.at - b.at).map((p) => withHeading(page, p));
}
// A changelog line keeps the version it's listed under: w-1080 read 7-Zip's history.txt passage "- 7-Zip
// now can unpack DMG archives that use LZFSE compression method." without its "18.01 2018-01-28" heading
// and answered 18.06 from another site (webqa-p3, 2026-11-08). The nearest version or dated heading above
// the passage (within 4,000 characters) is put in front of it when the passage doesn't start with one.
const VERSION_HEAD = /^\s*(?:#{1,6}\s*)?(?:v(?:ersion)?\.?\s*)?\d+(?:\.\d+){1,3}[a-z]?(?:\s+(?:\(|\[|-|–|—)?\s*\d{4}-\d{2}-\d{2}.*|\s*)$|^\s*#{1,6}\s*\[?v?\d+(?:\.\d+){1,3}\]?.{0,40}$/i;
function withHeading(page, p) {
  const before = page.slice(Math.max(0, p.at - 4000), p.at).split('\n');
  const first = String(p.text).split('\n').find((l) => l.trim()) || '';
  if (VERSION_HEAD.test(first)) return p;
  for (let i = before.length - 1; i >= 0; i--) {
    if (VERSION_HEAD.test(before[i]) && before[i].trim().length <= 60) return { ...p, text: `[under the heading "${before[i].trim()}"]\n${p.text}` };
  }
  return p;
}

// A question as search keywords: "What time does the Springfield Costco gas station open on Sunday?" -> "time Springfield
// Costco gas station open Sunday". research searched only the question when the agent gave no queries, so one engine
// wording decided everything (2026-11-19 tool tour: no Costco page was read for the Costco hours question).
const FILLER = new Set('what which who whom whose when where why how does do did is are was were am be been being the a an of on in at for to and or can could would should will shall may might must i me my you your we our there this that these those it its please tell show find give about any some much many'.split(' '));
export function questionKeywords(q) {
  const words = String(q || '').replace(/[?!.,;:"()]/g, ' ').split(/\s+/).filter(Boolean);
  const kept = words.filter((w) => !FILLER.has(w.toLowerCase()));
  return kept.length >= 2 && kept.length < words.length ? kept.join(' ') : '';
}
// A page read by question, for the agent: the best passages with where each starts (to read on from there
// with fetch_url's offset), or the page's start with a note when nothing matches. The page's first lines
// come too (its heading: a name with its version, a product with its price): a PyPI page searched for
// "version" returned a "--version" command, and the agent read the page three more times for the
// "ontobdc 0.26.2" heading at its top (browse-hard-6).
// lead: { text, from, to }: the best passage with its neighbors, shown first; passages inside [from, to] are left out
// of the list instead of shown twice (2026-11-19 tool tour: research repeated a Facebook post and fetch_url a census
// paragraph, using up the reading budget).
// The page's fact box (a Wikipedia infobox) at its top: a short heading that names a word of the question ("Population
// (2020)[7]") with the "• City | 54,319" rows under it. Its rows are short and say the word once, so passage ranking put
// 2000 and 2010 census paragraphs first and "population" never reached the current figure (2026-11-19 tool tour).
export function factBox(text, find) {
  const words = (fold(find).match(/[a-z]{4,}/g) || []).filter((w) => !ASKING.has(w) && !/^(number|total|amount|current|latest|official|page)$/.test(w));
  if (!words.length) return '';
  const lines = String(text).slice(0, 8000).split('\n');
  const out = [];
  const named = (s) => words.some((w) => fold(s).includes(w.slice(0, 6)));
  for (let i = 0; i < lines.length && out.length < 3; i++) {
    const head = lines[i].trim();
    // A one-line row: "Elevation | 8,849 m (29,032 ft)", "Number of employees | 166,000 (2025)".
    const row = head.match(/^([^|•]{2,40}?)\s*\|\s*(.{1,160})$/);
    if (row && named(row[1]) && row[2].length <= 120) { out.push(head); continue; }
    if (head.length > 60 || head.includes('|') || /[.!?]$/.test(head) || !named(head)) continue;
    const rows = [];
    for (let k = i + 1; k < lines.length && rows.length < 8 && /^\s*•/.test(lines[k]); k++) rows.push(lines[k].trim());
    if (rows.length) out.push([head, ...rows].join('\n'));
  }
  return out.join('\n');
}
// A heading's whole section (2026-11-20): asked for "Gemini 4 Hydrogen" on a pricing page, the best passage was the model's
// heading and blurb, and its price table began just past the 1,000-character window; the agent had to read the page
// again at exact offsets. When the best match is a short heading line naming most of what was asked (a model, product,
// plan or section name), the section under it is read: from the heading to the next sibling heading (a heading-like
// line that starts like it but names something else: "Gemini 4 Carbon", "MacBook Pro 16-inch"), at most `cap`
// characters. Returns { from, to } or null (a question, a sentence, or no heading: the usual window).
const HEADING_LINE = (l) => { const t = l.trim(); return t.length >= 3 && t.length <= 80 && t.split(/\s+/).length <= 10 && !/[.!?:;,]$/.test(t) && !/^[•\-*|]/.test(t) && !t.includes('|'); };
export function sectionUnderHeading(text, passage, find, { cap = 3000 } = {}) {
  const words = [...new Set((fold(find).match(/[a-z0-9]+/g) || []).filter((w) => (w.length >= 3 || /^\d+$/.test(w)) && !ASKING.has(w)))];
  if (!words.length || words.length > 8) return null;
  const page = String(text);
  const wordsOf = (s) => fold(s).match(/[a-z0-9]+/g) || [];
  const names = (line) => { const ws = wordsOf(line); return words.filter((w) => ws.some(wordHit(w))).length / words.length; };
  // The heading: the first heading-like line naming most of the asked words, from just before the passage to its end.
  const from = Math.max(0, passage.at - 200), until = passage.at + String(passage.text).length;
  let head = null;
  for (const m of page.slice(from, until).matchAll(/[^\n]+/g)) {
    if (HEADING_LINE(m[0]) && names(m[0]) >= 0.6 && wordsOf(m[0]).length <= words.length + 3) { head = { at: from + m.index, line: m[0].trim() }; break; }
  }
  if (!head) return null;
  return sectionFrom(page, head, cap);
}
const wordsOfText = (s) => fold(s).match(/[a-z0-9]+/g) || [];
// A heading word matches an asked word as passage ranking does: 5+ letters by the first five ("Climateedit", Wikipedia's
// heading with its [edit] link glued on, matches "climate"), shorter words and numbers whole.
const wordHit = (w) => (w.length >= 5 && !/^\d+$/.test(w) ? (t) => t.startsWith(w.slice(0, 5)) : (t) => t === w);
// From a heading to the next sibling heading: heading-like, starts with the heading's first word, and names something
// else (not the heading again or its slug, e.g. "gemini-4-hydrogen" under "Gemini 4 Hydrogen"); at most `cap` characters.
function sectionFrom(page, head, cap = 3000) {
  const headWords = wordsOfText(head.line);
  const same = new Set(headWords);
  const sibling = (line) => {
    if (!HEADING_LINE(line)) return false;
    const ws = wordsOfText(line);
    return ws[0] === headWords[0] && ws.length <= headWords.length + 3 && ws.some((w) => !same.has(w));
  };
  let to = Math.min(page.length, head.at + cap);
  const after = page.slice(head.at + head.line.length, to);
  for (const m of after.matchAll(/[^\n]+/g)) {
    if (sibling(m[0])) { to = head.at + head.line.length + m.index; break; }
  }
  return to - head.at > 120 ? { from: head.at, to } : null;
}
// A short request that names a heading on the page exactly ("Climate", "Specification", "Gemini 4 Hydrogen"): that
// heading's section, wherever the best-scoring passage is (2026-11-20 tool tour: on Wikipedia "Climate" scored the
// reference list, which says "Climate" over and over; on a product page "Specification" sat at the window's edge).
// A heading also appears in contents lists and menus, followed by more short lines: the copy whose section has the most
// content (long lines, figures) wins. Returns { from, to } or null.
export function namedHeadingSection(text, find, { cap = 3000 } = {}) {
  const words = [...new Set(wordsOfText(find).filter((w) => (w.length >= 3 || /^\d+$/.test(w)) && !ASKING.has(w)))];
  if (!words.length || words.length > 5 || String(find).split(/\s+/).length > 6) return null;
  const page = String(text);
  let best = null;
  for (const m of page.matchAll(/[^\n]+/g)) {
    if (!HEADING_LINE(m[0])) continue;
    const ws = wordsOfText(m[0]);
    if (ws.length > words.length + 2 || !words.every((w) => ws.some(wordHit(w)))) continue;
    const sec = sectionFrom(page, { at: m.index, line: m[0].trim() }, cap);
    if (!sec) continue;
    // Content: lines of prose or figures, counted by characters (a section may be one long paragraph). A real section
    // starts with content; a contents list or menu starts with more short names, often another heading right away.
    const isRich = (l) => l.length >= 50 || (/\d/.test(l) && l.length >= 8);
    const all = page.slice(sec.from, sec.to).split('\n').slice(1).map((l) => l.trim()).filter(Boolean);
    const lines = page.slice(sec.from, Math.min(sec.to, sec.from + 1200)).split('\n').slice(1).map((l) => l.trim()).filter(Boolean);
    const richChars = lines.filter(isRich).reduce((n, l) => n + Math.min(400, l.length), 0);
    const first = all.slice(0, 3);
    const menu = all[0] && !isRich(all[0]) && HEADING_LINE(all[0]) && all[0].length < 30 ? 3 : 0;
    const score = richChars / 200 + 2 * first.filter(isRich).length - first.filter((l) => !isRich(l)).length - menu - 0.25 * lines.filter((l) => l.length < 25 && !/\d/.test(l)).length;
    if (richChars >= 80 && (!best || score > best.score)) best = { ...sec, score };
  }
  return best ? { from: best.from, to: best.to } : null;
}
export function formatPassages(url, title, text, find, note = '', lead = null) {
  const box = factBox(text, find);
  const best = bestPassages(text, find);
  const top = best.some((p) => p.at < 200) ? '' : String(text).split('\n').map((l) => l.trim()).filter(Boolean).slice(0, 3).join(' | ').slice(0, 200);
  const head = `${note}URL: ${url}\nTitle: ${title}\n${best.length && top ? `Page starts: ${top}\n` : ''}`;
  if (!best.length) return `${head}${absenceNote(url, text)}Nothing on this page (${text.length} characters) matches "${find}". Its start:\n\n${text.slice(0, 2500)}${text.length > 2500 ? `\n\n[${text.length - 2500} more characters: fetch_url with offset 2500 reads on.]` : ''}`;
  // Left out only when mostly inside the window: a passage that merely touches its edge has its own text outside it.
  const inside = (p) => Math.max(0, Math.min(lead.to, p.at + p.text.length) - Math.max(lead.from, p.at)) >= 0.6 * p.text.length;
  // The same words twice on a page ("Pay the renewal fee: $48 + $15 late fee" at 0 and at 674) are shown once.
  // A passage repeats when every line of it that names a word of the question was already shown.
  const qw = (fold(find).match(/[a-z0-9]{3,}/g) || []).filter((w) => !ASKING.has(w));
  let said = lead ? flat(fold(lead.text)) : '';
  const repeat = (p) => {
    const hits = String(p.text).split('\n').map((l) => flat(fold(l))).filter((l) => l.trim() && qw.some((w) => l.includes(` ${w.slice(0, 5)}`)));
    const dup = hits.length > 0 && hits.every((l) => said.includes(l));
    said += flat(fold(p.text));
    return dup;
  };
  const rest = (lead ? best.filter((p) => !inside(p)) : best).filter((p) => !repeat(p));
  const list = rest.map((p) => `[at ${p.at}] ${p.text.trim()}`).join('\n\n');
  const body = lead ? `${lead.text}${rest.length ? `\n\nOther selected passages in page order:\n\n${list}` : ''}` : list;
  return `${head}${box ? `Key facts at the top of the page (its fact box):\n${box}\n\n` : ''}The ${best.length} parts of this page (${text.length} characters) that best match "${find}", in page order:\n\n${body}\n\n(To read around a part, call fetch_url with offset set to its number. If the answer isn't here, it may not be on this page.)`;
}

// Wikipedia's official API never shows captchas; a solid supplement for factual questions.
async function wikipedia(query) {
  const r = await fetch(`https://en.wikipedia.org/w/api.php?action=query&list=search&format=json&srlimit=3&srsearch=${encodeURIComponent(query)}`, {
    headers: { 'user-agent': 'AgentStudio/1.0 (local agent)' },
    signal: AbortSignal.timeout(10000),
  });
  const j = await r.json();
  return (j.query?.search || []).map((x) => ({
    title: `${x.title} (Wikipedia)`,
    url: `https://en.wikipedia.org/wiki/${encodeURIComponent(x.title.replace(/ /g, '_'))}`,
    snippet: decodeEntities(x.snippet || ''),
  }));
}

// Startpage through the agent's browser (see browser.js searchStartpage). When it returns nothing
// (a check page or a block), it's left out for 15 minutes instead of being asked on every search.
let startpageDownUntil = 0;
let startpageEmpty = 0; // empty answers in a row: one can be a rare query, two mean a block
async function startpage(query, browser) {
  if (!browser?.searchStartpage || Date.now() < startpageDownUntil) return [];
  const res = await browser.searchStartpage(query).catch(() => []);
  if (!Array.isArray(res) || !res.length) {
    if (++startpageEmpty >= 2) { startpageDownUntil = Date.now() + 15 * 60 * 1000; startpageEmpty = 0; }
    return [];
  }
  startpageEmpty = 0;
  return res;
}
// A recent past year the user never mentioned is the model's training cutoff talking: a meal plan's
// searches asked for "2024" grocery prices in 2026 (2026-10-22). Such a year becomes this year.
// Returns { query, from } (from: the year replaced, or '').
export function freshYear(query, userText = '', now = new Date()) {
  const year = now.getFullYear();
  let from = '';
  // Taxes are filed for last year; "2025-26 season" is a range.
  if (/\b(tax|taxes|irs|w-?2|1099|fafsa|fiscal|fy)\b|\b20\d\d\s*[-–/]\s*(20)?\d\d\b/i.test(query)) return { query: String(query), from };
  const q = String(query).replace(/\b(20\d\d)\b/g, (y) => {
    const n = Number(y);
    if (n >= year || n < year - 4 || new RegExp(`\\b${y}\\b`).test(userText)) return y;
    from = y;
    return String(year);
  });
  return { query: q, from };
}

// How many web searches a task gets. Passing lessons use a median of 0 and at most 21; every run with
// 26 or more ran out of time and failed (dentists at 42, a salary question at 30), and a gym-price
// task made 50 rewordings of one question in 24 minutes (2026-10-22). From SEARCH_NUDGE on, each
// result says to answer with what's known; at SEARCH_LIMIT searching stops.
export const SEARCH_NUDGE = 20;
export const SEARCH_LIMIT = 30;
export function searchBudget(n) {
  if (n > SEARCH_LIMIT) return { stop: true, note: `Not searched: this task has already run ${SEARCH_LIMIT} web searches, more than any task that finished well. More searching won't find it. Answer now with what you found: give what's confirmed with its sources, say plainly what you couldn't confirm, and suggest how the user can find out (call, a site to check).` };
  if (n > SEARCH_NUDGE) return { stop: false, note: `(Search ${n} of at most ${SEARCH_LIMIT} for this task. Tasks that finish well rarely need more than 10. Read the best result you have with fetch_url, or answer now with what's confirmed and say what isn't.)\n` };
  return { stop: false, note: '' };
}

// A result dated months ago says so: a PS5 price check gave Amazon's "current price" as $649 from a
// snippet dated "Mar 30, 2026" in October, when Amazon's own page showed no price (2026-10-22).
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
export function staleNote(r, now = new Date()) {
  const m = `${r.date || ''} ${String(r.snippet || '').slice(0, 20)}`.match(/\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.? (\d{1,2}), (20\d\d)\b/i);
  if (!m) return '';
  const days = Math.floor((now - new Date(Number(m[3]), MONTHS.indexOf(m[1].toLowerCase()), Number(m[2]))) / 864e5);
  if (days < 60) return '';
  const age = days < 365 ? `${Math.round(days / 30.4)} months old` : `${Math.floor(days / 365)} year${days >= 730 ? 's' : ''} old`;
  return ` [${age}: prices and dates in it may not be current]`;
}

// The organization's own site is marked: an Albuquerque answer gave a $1 bus fare from rome2rio while
// cabq.gov's own result said "All ABQ RIDE transit services are Zero Fares" (2026-10-23). Government
// domains count, and so does a domain spelled from 2+ query words in a row ("Springfield Lighthouse"
// -> springfieldlighthouse.org). One word alone isn't enough: springfield.com is a tourism site.
export function officialNote(r, query) {
  let host = '';
  try { host = new URL(r.url).hostname.toLowerCase().replace(/^www\./, ''); } catch { return ''; }
  if (/\.(gov|mil)(\.[a-z]{2})?$|\.(state|k12)\.[a-z]{2}\.us$/.test(host)) return ' [official site]';
  const name = host.split('.').slice(-2, -1)[0] || '';
  const words = String(query).toLowerCase().replace(/[^a-z0-9 ]/g, ' ').split(/\s+/).filter(Boolean);
  for (let i = 0; i < words.length - 1; i++) {
    let joined = words[i];
    for (let j = i + 1; j < words.length && joined.length < name.length; j++) {
      joined += words[j];
      if (joined === name) return ' [official site]';
    }
  }
  return '';
}

let ddgBlockedUntil = 0; // after a captcha, skip DuckDuckGo for a while instead of prolonging the block
const inFlight = new Map();

export function webSearch(query, browser) {
  const key = String(query).trim().toLowerCase().replace(/\s+/g, ' ');
  const hit = cache.get(key);
  // A saved answer from rate-limited engines (one-word matches) is searched again, not reused.
  if (hit && Date.now() - hit.at < CACHE_MS && !weakText(query, hit.text)) return Promise.resolve(hit.text);
  if (inFlight.has(key)) return inFlight.get(key); // identical search already running
  const run = doSearch(query, key, browser).finally(() => inFlight.delete(key));
  inFlight.set(key, run);
  return run;
}

// Said when no engine answered: "No results found" was reported as if the web had been searched (2026-12-24).
export const NOT_SEARCHED = 'NOT SEARCHED: no search engine answered just now';
async function doSearch(query, key, browser) {
  const lists = [];
  let replied = false; // an engine answered, with results or honestly without
  const sources = [];
  // Enough results that fit the query (at least 3 matching two or more of its words)?
  const enough = () => strongMatches(query, lists.flat()) >= 3;
  const ddg = async () => {
    if (sources.includes('duckduckgo') || Date.now() < ddgBlockedUntil) return;
    try {
      const res = await duckduckgo(query);
      replied = true;
      if (res.length) { lists.push(res); sources.push('duckduckgo'); }
    } catch (e) {
      if (/captcha|timeout|timed out|abort|fetch failed|ECONN|ETIMEDOUT/i.test(`${e.message} ${e.cause?.code || ''}`)) ddgBlockedUntil = Date.now() + 10 * 60 * 1000; // blocked, or not answering at all
    }
  };
  // Credit-conserving parallel Search APIs: filter out exhausted/cooled-down providers first.
  // Fire the top 2 healthy providers in parallel (e.g. monthly-renewing Exa + Tavily) and fuse via RRF;
  // only tap the 3rd+ healthy provider (e.g. one-time Serper starter credits) if the first 2 didn't yield enough.
  const apis = apiConfigs().filter((api) => isProviderAvailable(api.provider, api.key));
  if (apis.length >= 2) {
    const primary = apis.slice(0, 2);
    const settled = await Promise.allSettled(primary.map(async (api) => ({ provider: api.provider, res: await searchApi(api, query) })));
    for (const s of settled) {
      if (s.status === 'fulfilled' && Array.isArray(s.value.res)) replied = true;
      if (s.status === 'fulfilled' && Array.isArray(s.value.res) && s.value.res.length) {
        lists.push(s.value.res);
        sources.push(s.value.provider);
      }
    }
    if (!enough()) {
      for (const api of apis.slice(2)) {
        if (enough()) break;
        try {
          const res = await searchApi(api, query);
          replied ||= Array.isArray(res);
          if (Array.isArray(res) && res.length) { lists.push(res); sources.push(api.provider); }
        } catch { /* fall through to next provider or free sources */ }
      }
    }
  } else if (apis.length === 1) {
    try {
      const res = await searchApi(apis[0], query);
      replied ||= Array.isArray(res);
      if (Array.isArray(res) && res.length) { lists.push(res); sources.push(apis[0].provider); }
    } catch { /* fall through to free sources */ }
  }
  // Then Startpage (Google's results) through the agent's browser, the default since 2026-10-20: the
  // user asked for it after it answered 60 of 60 test searches (median 0.85 s) while the engines
  // behind SearXNG were rate-limited.
  if (!enough()) {
    const sp = await startpage(query, browser);
    if (sp.length) { lists.push(sp); sources.push('startpage'); }
  }
  // The others only when Startpage is unavailable (no browser, or blocked) or its results are thin.
  const sx = searxngUrl();
  if (!enough() && sx && Date.now() > searxngDownUntil) {
    try {
      const res = await searxngSpaced(() => searxng(sx, query));
      if (res.length) { lists.push(res); sources.push('searxng'); }
    } catch {
      searxngDownUntil = Date.now() + 2 * 60 * 1000;
    }
  }
  if (!enough()) await ddg();
  let note = '';
  // Still little on topic (rate-limited engines matching one word): real Bing and Wikipedia.
  if (lists.flat().length && !enough() && browser?.searchBing) {
    const [bing, wiki] = await Promise.all([browser.searchBing(query).catch(() => []), wikipedia(query).catch(() => [])]);
    if (Array.isArray(bing) && bing.length) { lists.push(bing); sources.push('bing'); }
    if (wiki.length) lists.push(wiki);
  }
  if (!lists.flat().length) {
    // Last resort: Bing through the browser, topped up with Wikipedia.
    const [bing, wiki] = await Promise.all([
      browser?.searchBing ? browser.searchBing(query).catch(() => []) : [],
      wikipedia(query).catch(() => []),
    ]);
    lists.push(wiki, Array.isArray(bing) ? bing : []);
    sources.push('fallback');
    if (/there are no results for/i.test(String(bing))) replied = true;
    note = '(Primary search is temporarily unavailable; these results come from Wikipedia and Bing and may be less relevant. Prefer official sites you already know, read with fetch_url.)\n';
  }
  const cves = cveLinks(query);
  const results = [...cves, ...relevant(query, merge(lists, query)).filter((r) => !cves.some((c) => c.url === r.url))];
  if (!results.length && !replied && !lists.flat().length) return `${NOT_SEARCHED}. This does not mean there is nothing: try again in a minute, open a known site directly with fetch_url, or tell the user it could not be checked.`;
  if (!results.length) return `No results found${lists.flat().length ? ' (the search engines are limiting us and sent pages with none of these words)' : ''}. Try different keywords, or open a known site directly with fetch_url.`;
  const text = note + results
    .slice(0, 8)
    .map((r, i) => `${i + 1}. ${r.title}${r.date ? ` (${r.date})` : ''}${staleNote(r)}${officialNote(r, query)}\n   ${r.url}\n   ${(r.snippet || '').slice(0, 250)}`)
    .join('\n');
  if (!sources.includes('fallback') && !weakText(query, text)) remember(key, text);
  return text;
}
// Formatted results with fewer than 3 that match the query well: not worth keeping.
function weakText(query, text) {
  return strongMatches(query, parseResults(text)) < 3;
}
// webSearch's text back as [{ title, url, snippet }] (the research tool reads the results it lists).
export function parseResults(text, query = '') {
  return [...String(text).matchAll(/^\d+\.\s+(.+)\n\s+(\S+)\n\s*(.*)$/gm)].map((m) => realSource({ title: m[1], url: m[2], snippet: m[3] })).filter((r) => !echoPage(r.url, query));
}
