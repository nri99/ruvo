// Reference lookups from official or well-kept free sources (no account or key), so agents don't
// piece facts together from search snippets:
// - wiki, define, recalls, vin, drug, arxiv, github, github_issues, npm, pypi, hn, news, openalex,
//   scholar, patents, similar, stackexchange, sec, reddit, youtube, bluesky, mastodon, commoncrawl,
//   courtlistener, pubmed, unpaywall, osm, archive, site_dive, cache.
// Only the search words are sent.
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { parseFeedXml } from './browser.js';
import { captionFile } from './doctools.js';
import { findSimilarApi, searchSerperVertical, webSearch } from './search.js';
import { cacheSearch, cacheSearchPassages } from './webcache.js';

const execFileAsync = promisify(execFile);

const UA = { 'user-agent': 'AgentStudio/1.0 (local assistant)' };
const decodeHtml = (s) => String(s || '')
  .replace(/<[^>]+>/g, ' ')
  .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;|&#x27;|&apos;/g, "'")
  .replace(/&#(\d+);/g, (_, d) => { try { return String.fromCodePoint(Number(d)); } catch { /* invalid codepoint */ return _; } })
  .replace(/&#x([0-9a-f]+);/gi, (_, h) => { try { return String.fromCodePoint(parseInt(h, 16)); } catch { /* invalid hex codepoint */ return _; } })
  .replace(/\s+/g, ' ').trim();
async function getJson(url, what, headers = UA) {
  const res = await fetch(url, { headers, signal: AbortSignal.timeout(20000) });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`${what} answered ${res.status}.`);
  return res.json();
}
async function getText(url, what, headers = UA) {
  const res = await fetch(url, { headers, signal: AbortSignal.timeout(20000) });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`${what} answered ${res.status}.`);
  return res.text();
}
const cut = (s, n) => { s = String(s || '').replace(/\s+/g, ' ').trim(); return s.length > n ? `${s.slice(0, n)}…` : s; };

async function wiki(q) {
  const title = async (t) => getJson(`https://en.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(t.replace(/ /g, '_'))}`, 'Wikipedia');
  let page = await title(q);
  if (!page || page.type === 'disambiguation') {
    const s = await getJson(`https://en.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(q)}&srlimit=3&format=json`, 'Wikipedia search');
    const hits = s?.query?.search || [];
    if (!hits.length) return `Wikipedia has no article for "${q}". Try other words or web_search.`;
    page = await title(hits[0].title);
    if (!page) return `Wikipedia has no article for "${q}".`;
    if (hits.length > 1) page.others = hits.slice(1).map((h) => h.title);
  }
  return `${page.title}${page.description ? ` (${page.description})` : ''}: ${page.extract}\nSource: ${page.content_urls?.desktop?.page || ''} (Wikipedia, last edited ${String(page.timestamp || '').slice(0, 10)}). For recent events or numbers that change, check a current source too.${page.others ? `\nOther articles that matched: ${page.others.join('; ')}.` : ''}`;
}

async function define(q) {
  // dictionaryapi.dev first; Wiktionary when it's down (it answered 522 one evening).
  const j = await getJson(`https://api.dictionaryapi.dev/api/v2/entries/en/${encodeURIComponent(q.trim().toLowerCase())}`, 'The dictionary').catch(() => 'down');
  if (j === 'down') return wiktionary(q);
  if (!j?.length) return `No dictionary entry for "${q}". For a phrase, slang or a name, try wiki or web_search.`;
  const out = [`${j[0].word}${j[0].phonetic ? ` ${j[0].phonetic}` : ''}:`];
  for (const m of j.flatMap((e) => e.meanings).slice(0, 4)) {
    for (const d of m.definitions.slice(0, 2)) out.push(`- (${m.partOfSpeech}) ${d.definition}${d.example ? ` Example: "${d.example}"` : ''}`);
    if (m.synonyms?.length) out.push(`  Synonyms: ${m.synonyms.slice(0, 6).join(', ')}`);
  }
  return out.join('\n');
}

async function wiktionary(q) {
  const j = await getJson(`https://en.wiktionary.org/api/rest_v1/page/definition/${encodeURIComponent(q.trim().toLowerCase())}`, 'Wiktionary');
  const en = j?.en || [];
  if (!en.length) return `No dictionary entry for "${q}". For a phrase, slang or a name, try wiki or web_search.`;
  const strip = (h) => String(h).replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
  return [`${q} (Wiktionary):`, ...en.slice(0, 4).flatMap((m) => m.definitions.filter((d) => strip(d.definition)).slice(0, 2).map((d) => `- (${m.partOfSpeech.toLowerCase()}) ${strip(d.definition)}`))].join('\n');
}

// Anything that isn't a car: the Consumer Product Safety Commission's own list. A recalled product may not be sold, used ones
// included, so it is worth a look before a flip. No match never means "safe".
const FILLER = /^(the|a|an|and|for|with|of|in|new|used|size|set|model|inch|in\.?)$/;
export async function productRecalls(query, get = getJson) {
  const words = [...new Set(String(query || '').toLowerCase().match(/[a-z0-9]+(?:-[a-z0-9]+)*/g) || [])].filter((w) => w.length > 1 && !FILLER.test(w));
  if (!words.length) throw new Error('recalls needs query (the product, e.g. "Peloton treadmill") or a car\'s year, make and model.');
  const ask = [...new Set([words[0], [...words].sort((a, b) => b.length - a.length)[0]])], API = 'https://www.saferproducts.gov/RestWebServices/Recall?format=json&';
  const got = (await Promise.all(ask.flatMap((w) => [`${API}RecallTitle=${encodeURIComponent(w)}`, `${API}ProductName=${encodeURIComponent(w)}`]).map((u) => get(u, 'CPSC')))).flat().filter((r) => r?.RecallID);
  const stem = (w) => w.replace(/(ies|es|s)$/, '');
  const rows = [...new Map(got.map((r) => [r.RecallID, r])).values()].map((r) => {
    const text = `${r.Title} ${(r.Products || []).map((p) => `${p.Name} ${p.Model} ${p.Type}`).join(' ')} ${r.Description}`.toLowerCase();
    return { r, missing: words.filter((w) => !new RegExp(`(^|[^a-z0-9])${stem(w).replace(/[^a-z0-9-]/g, '')}`).test(text)) };
  }).sort((a, b) => String(b.r.RecallDate).localeCompare(String(a.r.RecallDate)));
  const all = rows.filter((x) => !x.missing.length), near = rows.filter((x) => x.missing.length && x.missing.length <= words.length / 2 && !x.missing.includes(words[0])).slice(0, 3);
  const line = ({ r, missing }) => `- ${String(r.RecallDate).slice(0, 10)} ${cut(r.Title, 170)}${missing.length ? ` [doesn't name: ${missing.join(', ')}]` : ''}. ${cut(r.Description, 260)}${r.RemedyOptions?.length ? ` Remedy: ${r.RemedyOptions.map((o) => o.Option).filter(Boolean).join(', ')}.` : ''} ${r.URL || ''}`;
  const care = 'Only the models, serial numbers and dates in a recall are covered: compare them with the item. Selling a recalled product is illegal, second-hand too.';
  if (all.length) return [`${all.length} CPSC recall(s) matching "${query}", newest first:`, `COUNTS: RECALLS NOT SHOWN=${Math.max(0, all.length - 8)}`, ...all.slice(0, 8).map(line), care].join('\n');
  return [`No CPSC recall names all of "${query}". That is not proof it is safe: try the brand and the kind of product alone, or https://www.cpsc.gov/Recalls. (Food, drugs, cars and car seats are recalled elsewhere.)`, ...(near.length ? ['Closest, not the same:', ...near.map(line)] : [])].join('\n');
}

async function recalls({ year, make, model, query }) {
  if (!year && !make && query) return productRecalls(query);
  if (!year || !make || !model) throw new Error('recalls needs a car\'s year, make and model (e.g. 2018, Honda, Civic; from a VIN with kind "vin" if needed), or query for any other product (e.g. "Peloton treadmill").');
  const j = await getJson(`https://api.nhtsa.gov/recalls/recallsByVehicle?make=${encodeURIComponent(make)}&model=${encodeURIComponent(model)}&modelYear=${encodeURIComponent(year)}`, 'NHTSA');
  const list = j?.results || [];
  if (!list.length) return `NHTSA lists no safety recalls for a ${year} ${make} ${model}. (Check the spelling of the model as NHTSA writes it; a VIN check at https://www.nhtsa.gov/recalls shows whether a specific car's recalls were fixed.)`;
  return [`${list.length} NHTSA safety recall(s) for the ${year} ${make} ${model} (all cars of that model; whether a specific car was already repaired needs its VIN at https://www.nhtsa.gov/recalls):`,
    `COUNTS: RECALLS NOT SHOWN=${Math.max(0,list.length-12)}`,
    ...list.slice(0, 12).map((r) => `- ${r.ReportReceivedDate ? `${String(r.ReportReceivedDate).slice(0, 10).replace(/^(\d\d)\/(\d\d)\/(\d{4})$/, '$3-$2-$1')} ` : ''}#${r.NHTSACampaignNumber} ${r.Component}: ${cut(r.Summary, 260)} Remedy: ${cut(r.Remedy, 160)}`),
    list.length > 12 ? `…and ${list.length - 12} more.` : '', 'Recall repairs are free at a dealer of that brand.', 'This is NHTSA\'s complete official record (from its API): answer from it. Don\'t open nhtsa.gov recall pages; they show a CAPTCHA to automated readers.'].filter(Boolean).join('\n');
}

async function vin(v) {
  const code = String(v || '').trim().toUpperCase();
  if (!/^[A-HJ-NPR-Z0-9]{17}$/.test(code)) throw new Error('A VIN has 17 letters and digits (no I, O or Q).');
  const j = await getJson(`https://vpic.nhtsa.dot.gov/api/vehicles/DecodeVinValues/${code}?format=json`, 'NHTSA vPIC');
  const r = j?.Results?.[0] || {};
  const f = (k) => (r[k] && r[k] !== 'Not Applicable' ? r[k] : '');
  const parts = [['Year', 'ModelYear'], ['Make', 'Make'], ['Model', 'Model'], ['Trim', 'Trim'], ['Body', 'BodyClass'], ['Engine', 'DisplacementL'], ['Cylinders', 'EngineCylinders'], ['Fuel', 'FuelTypePrimary'], ['Drive', 'DriveType'], ['Built in', 'PlantCountry']]
    .map(([label, k]) => (f(k) ? `${label}: ${k === 'DisplacementL' ? `${Number(f(k)).toFixed(1)} L` : f(k)}` : '')).filter(Boolean);
  if (!parts.length) return `NHTSA couldn't decode VIN ${code}${f('ErrorText') ? ` (${f('ErrorText')})` : ''}.`;
  return `VIN ${code}: ${parts.join(', ')}.${f('ErrorCode') && f('ErrorCode') !== '0' ? ` Note: ${f('ErrorText')}` : ''} For its recalls, use kind "recalls" with this year, make and model.`;
}

async function drug(q) {
  const term = q.trim().replace(/"/g, '');
  const j = await getJson(`https://api.fda.gov/drug/label.json?search=${encodeURIComponent(`openfda.brand_name:"${term}" openfda.generic_name:"${term}"`)}&limit=1`, 'openFDA');
  const d = j?.results?.[0];
  if (!d) return `openFDA has no label for "${q}". Try the generic name (ibuprofen, not Advil) or web_search.`;
  const field = (k, n) => (d[k]?.[0] ? `${k.replace(/_/g, ' ')}: ${cut(d[k][0], n)}` : '');
  return [`${d.openfda?.brand_name?.[0] || term} (${d.openfda?.generic_name?.[0] || ''}), from its FDA label${d.effective_time ? ` dated ${d.effective_time.slice(0, 4)}-${d.effective_time.slice(4, 6)}` : ''}:`,
    field('purpose', 200), field('indications_and_usage', 500), field('warnings', 700), field('do_not_use', 300), field('stop_use', 300), field('dosage_and_administration', 500),
    'This is the label, not medical advice: say so, and tell the user to follow the package directions and ask a pharmacist or doctor about their own situation.'].filter(Boolean).join('\n');
}

const xmlTag = (block, tag) => cut(String(block.match(new RegExp(`<${tag}[^>]*>([\\s\\S]*?)<\\/${tag}>`, 'i'))?.[1] || '').replace(/<[^>]+>/g, ''), 400);

async function arxiv(q) {
  const clean = q.trim();
  const byId = /^\d{4}\.\d{4,5}(v\d+)?$/i.test(clean);
  const url = byId
    ? `https://export.arxiv.org/api/query?id_list=${encodeURIComponent(clean)}`
    : `https://export.arxiv.org/api/query?search_query=all:${encodeURIComponent(clean)}&start=0&max_results=5`;
  const xml = await getText(url, 'arXiv');
  const entries = [...String(xml || '').matchAll(/<entry>([\s\S]*?)<\/entry>/gi)].map((m) => m[1]);
  if (!entries.length) return `arXiv has no papers for "${q}".`;
  return entries.map((e, i) => {
    const title = xmlTag(e, 'title');
    const published = String(e.match(/<published>([^<]+)<\/published>/i)?.[1] || '').slice(0, 10);
    const idUrl = String(e.match(/<id>([^<]+)<\/id>/i)?.[1] || '').trim().replace(/^http:\/\//i, 'https://');
    const authors = [...e.matchAll(/<author>\s*<name>([^<]+)<\/name>/gi)].slice(0, 4).map((m) => m[1].trim()).join(', ');
    const summary = cut(String(e.match(/<summary[^>]*>([\s\S]*?)<\/summary>/i)?.[1] || '').replace(/<[^>]+>/g, ''), 320);
    return `${i + 1}. ${title}${published ? ` (${published})` : ''}\n   ${idUrl}\n   Authors: ${authors || 'n/a'} — ${summary}`;
  }).join('\n');
}

async function github(q) {
  const clean = q.trim();
  const hdrs = { ...UA, accept: 'application/vnd.github+json' };
  if (/^[a-z0-9_.-]+\/[a-z0-9_.-]+$/i.test(clean)) {
    const repo = await getJson(`https://api.github.com/repos/${clean}`, 'GitHub', hdrs);
    if (!repo) return `GitHub has no repository "${clean}".`;
    const rel = await getJson(`https://api.github.com/repos/${clean}/releases/latest`, 'GitHub release', hdrs).catch(() => { /* releases optional */ return null; });
    return [
      `${repo.full_name} — ${repo.html_url}`,
      `Stars: ${repo.stargazers_count ?? 0}, Forks: ${repo.forks_count ?? 0}, Language: ${repo.language || 'n/a'}, License: ${repo.license?.spdx_id || 'n/a'}, Updated: ${String(repo.pushed_at || '').slice(0, 10)}`,
      repo.description ? `Description: ${cut(repo.description, 260)}` : '',
      rel?.tag_name ? `Latest release: ${rel.tag_name} (${String(rel.published_at || '').slice(0, 10)})` : '',
      `For issues or PRs in this repo, use lookup kind="github_issues" with "repo:${repo.full_name} <terms>".`,
    ].filter(Boolean).join('\n');
  }
  const j = await getJson(`https://api.github.com/search/repositories?q=${encodeURIComponent(clean)}&per_page=5`, 'GitHub', hdrs);
  const items = j?.items || [];
  if (!items.length) return `GitHub has no repositories matching "${q}".`;
  return items.map((r, i) => `${i + 1}. ${r.full_name} (${r.stargazers_count ?? 0} stars, updated ${String(r.pushed_at || '').slice(0, 10)})\n   ${r.html_url}\n   ${cut(r.description || '', 200)}`).join('\n');
}

const npmPackageUrl = (name) => `https://www.npmjs.com/package/${String(name || '').split('/').map((s) => (s.startsWith('@') ? `@${encodeURIComponent(s.slice(1))}` : encodeURIComponent(s))).join('/')}`;

async function npm(q) {
  const clean = q.trim();
  if (!/\s/.test(clean)) {
    const pkg = await getJson(`https://registry.npmjs.org/${encodeURIComponent(clean)}/latest`, 'npm');
    if (pkg) {
      const repoUrl = typeof pkg.repository === 'string' ? pkg.repository : pkg.repository?.url || '';
      return `${pkg.name}@${pkg.version} — ${npmPackageUrl(pkg.name)}\nLicense: ${pkg.license || 'n/a'}${pkg.homepage ? `, Homepage: ${pkg.homepage}` : ''}${repoUrl ? `, Repo: ${repoUrl.replace(/^git\+/, '')}` : ''}\n${cut(pkg.description || '', 260)}`;
    }
  }
  const s = await getJson(`https://registry.npmjs.org/-/v1/search?text=${encodeURIComponent(clean)}&size=5`, 'npm search');
  const objs = s?.objects || [];
  if (!objs.length) return `npm has no packages matching "${q}".`;
  return objs.map((o, i) => {
    const p = o.package || {};
    return `${i + 1}. ${p.name}@${p.version} (${String(p.date || '').slice(0, 10)})\n   ${p.links?.npm || npmPackageUrl(p.name)}\n   ${cut(p.description || '', 200)}`;
  }).join('\n');
}

async function pypi(q) {
  const clean = q.trim().replace(/\s+/g, '-');
  const j = await getJson(`https://pypi.org/pypi/${encodeURIComponent(clean)}/json`, 'PyPI');
  if (!j?.info) return `PyPI has no package "${clean}".`;
  const info = j.info;
  const relFiles = j.releases?.[info.version] || [];
  const uploaded = relFiles[0]?.upload_time_iso_8601 ? String(relFiles[0].upload_time_iso_8601).slice(0, 10) : '';
  return `${info.name} ${info.version}${uploaded ? ` (${uploaded})` : ''} — ${info.package_url || `https://pypi.org/project/${encodeURIComponent(info.name)}/`}\nRequires Python: ${info.requires_python || 'n/a'}, License: ${info.license || 'n/a'}${info.home_page ? `, Homepage: ${info.home_page}` : ''}\n${cut(info.summary || '', 260)}`;
}

async function hn(q) {
  const j = await getJson(`https://hn.algolia.com/api/v1/search?query=${encodeURIComponent(q.trim())}&tags=story&hitsPerPage=5`, 'Hacker News');
  const hits = j?.hits || [];
  if (!hits.length) return `Hacker News has no stories matching "${q}".`;
  return hits.map((h, i) => {
    const hnUrl = `https://news.ycombinator.com/item?id=${h.objectID}`;
    const date = String(h.created_at || '').slice(0, 10);
    return `${i + 1}. ${h.title || '(untitled)'} (${h.points ?? 0} pts, ${h.num_comments ?? 0} comments, ${date})\n   ${h.url || hnUrl} | HN: ${hnUrl}`;
  }).join('\n');
}

async function news(q) {
  const xml = await getText(`https://news.google.com/rss/search?q=${encodeURIComponent(q.trim())}&hl=en-US&gl=US&ceid=US:en`, 'Google News');
  const feed = parseFeedXml(xml || '');
  if (!feed?.text) return `Google News RSS returned no stories for "${q}".`;
  return `${feed.title}:\n${feed.text.split(/\n(?=\d+\. )/).slice(0, 8).join('\n')}`;
}

async function openalex(q) {
  const j = await getJson(`https://api.openalex.org/works?search=${encodeURIComponent(q.trim())}&per-page=5`, 'OpenAlex'); // best match first: by citations, "retrieval augmented generation" gave SciPy and GPT-3 (2026-12-24)
  const works = j?.results || [];
  if (!works.length) return `OpenAlex has no works matching "${q}".`;
  return works.map((w, i) => {
    const authors = (w.authorships || []).slice(0, 3).map((a) => a.author?.display_name).filter(Boolean).join(', ');
    const link = w.doi || w.primary_location?.landing_page_url || w.id;
    const venue = w.primary_location?.source?.display_name || '';
    return `${i + 1}. ${w.title || '(untitled)'} (${w.publication_year || '?'}, ${w.cited_by_count ?? 0} citations${venue ? `, ${venue}` : ''})\n   ${link}\n   Authors: ${authors || 'n/a'}`;
  }).join('\n');
}

async function stackexchange(q) {
  let j = await getJson(`https://api.stackexchange.com/2.3/search/advanced?order=desc&sort=relevance&q=${encodeURIComponent(q.trim())}&site=stackoverflow&pagesize=5`, 'Stack Exchange');
  let items = j?.items || [];
  if (!items.length) {
    j = await getJson(`https://api.stackexchange.com/2.3/search?order=desc&sort=relevance&intitle=${encodeURIComponent(q.trim())}&site=stackoverflow&pagesize=5`, 'Stack Exchange');
    items = j?.items || [];
  }
  if (!items.length) return `Stack Overflow has no questions matching "${q}".`;
  return items.map((x, i) => {
    const date = x.creation_date ? new Date(x.creation_date * 1000).toISOString().slice(0, 10) : '';
    return `${i + 1}. ${decodeHtml(x.title)} (score ${x.score ?? 0}, ${x.answer_count ?? 0} answers${x.is_answered ? ', answered' : ''}${date ? `, ${date}` : ''})\n   ${x.link}`;
  }).join('\n');
}

async function sec(q) {
  const hdrs = { 'user-agent': 'AgentStudio/1.0 (local-research@localhost)', accept: 'application/json' };
  // The search answers 500 now and then and is fine a moment later: asked up to twice more.
  const find = (words, tries = 2) => getJson(`https://efts.sec.gov/LATEST/search-index?q=${encodeURIComponent(words)}&forms=10-K,10-Q,8-K`, 'SEC EDGAR', hdrs)
    .catch(async (e) => { if (!tries || !/answered 5\d\d/.test(e.message)) throw e; await new Promise((r) => setTimeout(r, 1500)); return find(words, tries - 1); });
  let all = (await find(`"${q.trim()}"`))?.hits?.hits || [];
  if (!all.length && /\s/.test(q.trim())) all = (await find(q.trim().replace(/"/g, '')))?.hits?.hits || []; // no filing has the exact phrase: all the words
  if (!all.length) return `SEC EDGAR has no 10-K/10-Q/8-K filings matching "${q}".`;
  // A company's name or ticker: its own latest filings from its filing list. The text search gave attachments of
  // 2017-2022 reports for "Palo Alto Networks" (2026-12-24).
  const bare = (x) => x.toLowerCase().replace(/\(.*$/, '').replace(/[^a-z0-9& ]/g, ' ').replace(/\b(the|inc|corp|corporation|co|company|ltd|llc|plc|holdings?|group|de)\b/g, ' ').replace(/\s+/g, ' ').trim();
  const cikOf = (x) => x.match(/CIK (\d{10})/)?.[1], asked = bare(q), ticker = q.trim().toUpperCase();
  const names = [...new Set(all.flatMap((h) => h._source?.display_names || []))].filter(cikOf);
  const own = names.find((n) => (n.match(/\(([A-Z][A-Z0-9.,\- ]*)\)/)?.[1] || '').split(/,\s*/).includes(ticker)) || names.find((n) => asked && bare(n) === asked);
  if (own) {
    const co = await getJson(`https://data.sec.gov/submissions/CIK${cikOf(own)}.json`, 'SEC EDGAR', hdrs).catch(() => null); // the search results below still answer
    const f = co?.filings?.recent, rows = (f?.form || []).map((form, i) => ({ form, date: f.filingDate[i], period: f.reportDate[i], id: f.accessionNumber[i], doc: f.primaryDocument[i] }));
    const latest = [['10-K', 1], ['10-Q', 2], ['8-K', 3], ['20-F', 1], ['6-K', 2]].flatMap(([form, n]) => rows.filter((r) => r.form === form).slice(0, n));
    if (latest.length) return `${own.replace(/\s+/g, ' ')}, its latest filings:\n${latest.map((r, i) => `${i + 1}. Form ${r.form}, filed ${r.date}${r.period ? ` (period to ${r.period})` : ''}\n   https://www.sec.gov/Archives/edgar/data/${Number(cikOf(own))}/${r.id.replace(/-/g, '')}/${r.doc}`).join('\n')}`;
  }
  // Otherwise the filings that mention the words: each filing once, a report itself before an attachment to it.
  const byFiling = new Map(), isReport = (h) => h._source?.file_type === h._source?.form;
  for (const h of all) { const id = h._source?.adsh || h._id, had = byFiling.get(id); if (!had || (isReport(h) && !isReport(had))) byFiling.set(id, h); }
  return [...byFiling.values()].slice(0, 5).map((h, i) => {
    const s = h._source || {};
    const cik = String(s.ciks?.[0] || '').replace(/^0+/, '');
    const adsh = String(s.adsh || '').replace(/-/g, '');
    const doc = String(h._id || '').split(':')[1] || '';
    const link = cik && adsh ? `https://www.sec.gov/Archives/edgar/data/${cik}/${adsh}/${doc}` : 'https://www.sec.gov/edgar/searchedgar/companysearch';
    return `${i + 1}. ${(s.display_names || [])[0] || 'SEC Registrant'} — Form ${s.form || '?'}${s.file_type && !isReport(h) ? `, attachment ${s.file_type}` : ''} (${s.file_date || '?'})\n   ${link}`;
  }).join('\n');
}

// A source that could not be reached is not one that has nothing: Reddit refusing us was told as "no results" (2026-12-24).
const unreached = (name, q, why) => `${name} could NOT be searched (${why}). This does not mean there is nothing about "${q}": try web_search with "${name} ${q}", or tell the user it was not checked.`;
const whyOf = (e) => String(e?.message || e).replace(/\.$/, '');

async function reddit(q) {
  let why = '', replied = false;
  const hdrs = { 'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36' };
  try {
    const j = await getJson(`https://www.reddit.com/search.json?q=${encodeURIComponent(q.trim())}&sort=relevance&limit=5&raw_json=1`, 'Reddit', hdrs);
    replied = Array.isArray(j?.data?.children);
    const posts = (j?.data?.children || []).map((c) => c.data).filter(Boolean);
    if (posts.length) {
      return posts.map((p, i) => `${i + 1}. [r/${p.subreddit}] ${p.title} (${p.score ?? 0} pts, ${p.num_comments ?? 0} comments)\n   https://www.reddit.com${p.permalink}\n   ${cut(p.selftext || '', 200)}`).join('\n');
    }
  } catch (e) { why = whyOf(e); /* fall back to PullPush archive API */ }
  try {
    const pp = await getJson(`https://api.pullpush.io/reddit/search/submission/?q=${encodeURIComponent(q.trim())}&size=5`, 'PullPush Reddit', hdrs);
    const data = pp?.data || [];
    if (data.length) {
      return data.map((p, i) => {
        const date = p.created_utc ? new Date(p.created_utc * 1000).toISOString().slice(0, 10) : '';
        const url = p.permalink ? `https://www.reddit.com${p.permalink}` : (p.full_link || p.url || '');
        return `${i + 1}. [r/${p.subreddit || '?'}] ${p.title || '(untitled)'} (${p.score ?? 0} pts, ${p.num_comments ?? 0} comments${date ? `, ${date}` : ''})\n   ${url}\n   ${cut(p.selftext || '', 200)}`;
      }).join('\n');
    }
  } catch { /* fall back to Reddit RSS */ }
  const xml = await getText(`https://www.reddit.com/search.rss?q=${encodeURIComponent(q.trim())}`, 'Reddit RSS', hdrs).catch(() => { /* rss also unavailable */ return null; });
  const feed = parseFeedXml(xml || '');
  if (feed?.text) return `Reddit (${q}):\n${feed.text.split('\n').slice(0, 12).join('\n')}`;
  return replied ? `Reddit returned no results for "${q}".` : unreached('Reddit', q, why || 'no answer');
}

export function parseYouTubeTranscriptXml(xml) {
  return decodeHtml(
    [...String(xml || '').matchAll(/<text\b[^>]*>([\s\S]*?)<\/text>/gi)]
      .map((m) => decodeHtml(m[1]))
      .filter(Boolean)
      .join(' '),
  );
}

async function youtube(q) {
  const clean = q.trim();
  if (/^https?:\/\/[^\s]+\.(mp3|m4a|wav|ogg|opus)($|\?)/i.test(clean)) {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'as-aud-'));
    try {
      const r = await fetch(clean, { headers: UA, signal: AbortSignal.timeout(30000) });
      if (!r.ok) return `Could not fetch audio URL (${r.status}).`;
      const buf = Buffer.from(await r.arrayBuffer());
      if (buf.length > 25 * 1024 * 1024) return 'Audio file exceeds the 25 MB inline transcription limit.';
      const ext = (clean.match(/\.(mp3|m4a|wav|ogg|opus)/i)?.[1] || 'mp3').toLowerCase();
      const audFile = path.join(tmpDir, `audio.${ext}`);
      await fs.writeFile(audFile, buf);
      const txt = await transcribeAudioLocal(audFile);
      return txt
        ? `Audio Transcript (${clean}):\n\n${txt.slice(0, 8000)}${txt.length > 8000 ? `\n\n[... truncated at 8000 of ${txt.length} chars]` : ''}`
        : `Downloaded audio from ${clean}, but local transcription (faster-whisper / whisper) is unavailable.`;
    } catch (e) {
      return `Could not transcribe audio URL: ${e.message}`;
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => { /* temp cleanup best-effort */ });
    }
  }
  const browserHdrs = { 'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36' };
  const idMatch = clean.match(/(?:youtube\.com\/watch\?[^#\s]*v=|youtu\.be\/|youtube\.com\/shorts\/)([A-Za-z0-9_-]{11})/i)
    || (/^[A-Za-z0-9_-]{11}$/.test(clean) ? [clean, clean] : null);
  let videoId = idMatch?.[1] || '';
  let searchList = [];
  if (!videoId) {
    const searchHtml = await getText(`https://www.youtube.com/results?search_query=${encodeURIComponent(clean)}`, 'YouTube search', browserHdrs);
    const seenIds = new Set();
    for (const m of String(searchHtml || '').matchAll(/"videoId":"([A-Za-z0-9_-]{11})"/g)) {
      if (!seenIds.has(m[1])) { seenIds.add(m[1]); searchList.push(m[1]); }
      if (searchList.length >= 5) break;
    }
    videoId = searchList[0] || '';
  }
  if (!videoId) return `YouTube returned no videos for "${q}".`;
  const watchUrl = `https://www.youtube.com/watch?v=${videoId}`;
  const html = await getText(watchUrl, 'YouTube', browserHdrs);
  const title = decodeHtml(String(html || '').match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] || videoId).replace(/\s*-\s*YouTube$/i, '');
  const descRaw = String(html || '').match(/"shortDescription":"((?:[^"\\]|\\.)*)"/)?.[1] || '';
  const desc = descRaw ? (() => { try { return JSON.parse(`"${descRaw}"`); } catch { /* unescape fallback */ return descRaw.replace(/\\n/g, '\n'); } })() : '';

  const pickTrackUrl = (tracks) => {
    const list = Array.isArray(tracks) ? tracks : [];
    const pref = list.find((t) => /^en/i.test(t.languageCode || '') && t.kind !== 'asr') || list.find((t) => /^en/i.test(t.languageCode || '')) || list[0];
    let u = pref?.baseUrl || '';
    if (u.startsWith('/')) u = `https://www.youtube.com${u}`;
    return u;
  };

  let tracks = [];
  const tracksMatch = String(html || '').match(/"captionTracks":\[(\{[\s\S]*?\})\]/);
  if (tracksMatch) {
    try { tracks = JSON.parse(`[${tracksMatch[1]}]`); } catch {
      const u = (tracksMatch[1].match(/"baseUrl":"([^"]+)"/)?.[1] || '').replace(/\\u0026/g, '&');
      if (u) tracks = [{ baseUrl: u }];
    }
  }
  // Try Android Innertube API when key is present (often avoids web timedtext PO-token restrictions).
  const apiKey = String(html || '').match(/"INNERTUBE_API_KEY":"([^"]+)"/)?.[1] || '';
  if (apiKey) {
    try {
      const pr = await fetch(`https://www.youtube.com/youtubei/v1/player?key=${encodeURIComponent(apiKey)}&prettyPrint=false`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'user-agent': 'com.google.android.youtube/19.09.37 (Linux; U; Android 11) gzip' },
        body: JSON.stringify({ context: { client: { clientName: 'ANDROID', clientVersion: '19.09.37', androidSdkVersion: 30, hl: 'en', gl: 'US' } }, videoId }),
        signal: AbortSignal.timeout(15000),
      });
      if (pr.ok) {
        const pj = await pr.json();
        const androidTracks = pj?.captions?.playerCaptionsTracklistRenderer?.captionTracks;
        if (Array.isArray(androidTracks) && androidTracks.length) tracks = androidTracks;
      }
    } catch { /* fall back to web captionTracks */ }
  }

  const baseUrl = pickTrackUrl(tracks);
  if (baseUrl) {
    const capXml = await getText(baseUrl, 'YouTube captions', browserHdrs).catch(() => { /* caption fetch optional */ return ''; });
    const transcript = parseYouTubeTranscriptXml(capXml || '');
    if (transcript) {
      return `YouTube Transcript: ${title}\n${watchUrl}\n\n${transcript.slice(0, 8000)}${transcript.length > 8000 ? `\n\n[... truncated at 8000 of ${transcript.length} chars]` : ''}`;
    }
  }
  const ytDlpText = await ytDlpTranscript(watchUrl, videoId).catch(() => { /* yt-dlp optional */ return ''; });
  if (ytDlpText) {
    return `YouTube Transcript (yt-dlp): ${title}\n${watchUrl}\n\n${ytDlpText.slice(0, 8000)}${ytDlpText.length > 8000 ? `\n\n[... truncated at 8000 of ${ytDlpText.length} chars]` : ''}`;
  }
  const extra = searchList.length > 1 ? `\nOther matching videos:\n${searchList.slice(1).map((id) => `- https://www.youtube.com/watch?v=${id}`).join('\n')}` : '';
  return `YouTube: ${title}\n${watchUrl}\n${desc ? `Description / Chapters:\n${desc.slice(0, 2000)}` : 'No closed captions or description available.'}${extra}`;
}

export function dedupeVttLines(cues = []) {
  const parts = [];
  let prev = '';
  for (const c of cues) {
    const line = String(c?.text || '').replace(/\s+/g, ' ').trim();
    if (!line || line === prev) continue;
    if (prev && line.startsWith(prev)) {
      const added = line.slice(prev.length).trim();
      if (added) parts.push(added);
    } else if (!prev.endsWith(line)) {
      parts.push(line);
    }
    prev = line;
  }
  return parts.join(' ').replace(/\s+/g, ' ').trim();
}

export async function transcribeAudioLocal(audioFile, { exec = execFileAsync } = {}) {
  const py = process.platform === 'win32' ? 'python' : 'python3';
  const script = `import sys
from faster_whisper import WhisperModel
model = WhisperModel("tiny", device="cpu", compute_type="int8")
segs, _ = model.transcribe(sys.argv[1], beam_size=1)
print(" ".join(s.text.strip() for s in segs if s.text))`;
  try {
    const { stdout } = await exec(py, ['-c', script, audioFile], { windowsHide: true, timeout: 90000, maxBuffer: 4 * 1024 * 1024 });
    const out = String(stdout || '').replace(/\s+/g, ' ').trim();
    if (out) return out;
  } catch { /* faster_whisper unavailable; try whisper CLI if configured */ }
  if (process.env.AGENT_STUDIO_WHISPER) {
    try {
      const tmpOut = path.dirname(audioFile);
      const bin = process.env.AGENT_STUDIO_WHISPER === '1' ? 'whisper' : process.env.AGENT_STUDIO_WHISPER;
      await exec(bin, [audioFile, '--model', 'tiny', '--output_format', 'txt', '--output_dir', tmpOut], { windowsHide: true, timeout: 90000 });
      const txt = (await fs.readdir(tmpOut)).find((f) => /\.txt$/i.test(f));
      if (txt) return (await fs.readFile(path.join(tmpOut, txt), 'utf8')).replace(/\s+/g, ' ').trim();
    } catch { /* whisper CLI unavailable */ }
  }
  return '';
}

async function runYtDlp(args, { exec = execFileAsync, timeout = 20000 } = {}) {
  try {
    return await exec('yt-dlp', args, { windowsHide: true, timeout });
  } catch {
    const py = process.platform === 'win32' ? 'python' : 'python3';
    return exec(py, ['-m', 'yt_dlp', ...args], { windowsHide: true, timeout });
  }
}

export async function ytDlpTranscript(watchUrl, videoId, { exec = execFileAsync } = {}) {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'as-yt-'));
  try {
    const outTpl = path.join(tmpDir, `${videoId}.%(ext)s`);
    await runYtDlp(['--skip-download', '--write-auto-subs', '--write-subs', '--sub-langs', 'en', '--sub-format', 'vtt', '--no-playlist', '--no-warnings', '--js-runtimes', 'node', '-o', outTpl, watchUrl], { exec, timeout: 20000 })
      .catch(() => { /* check downloaded .vtt even if a non-critical warning exited non-zero */ });
    const files = (await fs.readdir(tmpDir)).filter((f) => /\.vtt$/i.test(f));
    if (files.length) {
      const vtt = await fs.readFile(path.join(tmpDir, files[0]), 'utf8');
      const parsed = captionFile(vtt, { format: 'vtt' });
      const joined = dedupeVttLines(parsed.cues || []);
      if (joined) return joined;
    }
    const audioTpl = path.join(tmpDir, `${videoId}.%(ext)s`);
    await runYtDlp(['-f', 'worstaudio/bestaudio', '--max-filesize', '25M', '--no-playlist', '--no-warnings', '-o', audioTpl, watchUrl], { exec, timeout: 35000 }).catch(() => { /* audio download optional */ });
    const audio = (await fs.readdir(tmpDir)).find((f) => /\.(mp3|m4a|wav|webm|opus)$/i.test(f));
    if (audio) return await transcribeAudioLocal(path.join(tmpDir, audio), { exec });
  } catch { /* yt-dlp / whisper best-effort */ return ''; } finally {
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => { /* temp cleanup best-effort */ });
  }
  return '';
}

async function scholar(q) {
  const hits = await searchSerperVertical('scholar', q).catch(() => { /* serper scholar fallback */ return null; });
  if (Array.isArray(hits) && hits.length) {
    return `Google Scholar results for "${q}":\n` + hits.slice(0, 6).map((h, i) => {
      const meta = [h.publicationInfo, h.date, h.citedBy != null ? `${h.citedBy} citations` : ''].filter(Boolean).join(', ');
      return `${i + 1}. ${h.title}${meta ? ` (${meta})` : ''}\n   ${h.url}${h.pdfUrl ? ` | PDF: ${h.pdfUrl}` : ''}\n   ${cut(h.snippet || '', 240)}`;
    }).join('\n');
  }
  const oa = await openalex(q);
  return `(Serper Scholar unavailable or exhausted; fell back to OpenAlex)\n${oa}`;
}

async function patents(q) {
  const hits = await searchSerperVertical('patents', q).catch(() => { /* serper patents fallback */ return null; });
  if (Array.isArray(hits) && hits.length) {
    return `Google Patents results for "${q}":\n` + hits.slice(0, 6).map((h, i) => {
      return `${i + 1}. ${h.title}${h.date ? ` (${h.date})` : ''}\n   ${h.url}\n   ${cut(h.snippet || '', 240)}`;
    }).join('\n');
  }
  const oa = await openalex(`${q} patent`).catch(() => { /* openalex patent fallback optional */ return ''; });
  return `Patents were NOT searched (that needs a Serper key); the user can search them at https://patents.google.com/?q=${encodeURIComponent(q.trim())}${oa ? `\nPapers about it (not patents):\n${oa}` : ''}`;
}

async function similar(q) {
  const clean = q.trim();
  const isUrl = /^https?:\/\//i.test(clean) || (!/\s/.test(clean) && clean.includes('.'));
  if (isUrl) {
    const targetUrl = /^https?:\/\//i.test(clean) ? clean : `https://${clean}`;
    const hits = await findSimilarApi(targetUrl, { numResults: 6 }).catch(() => { /* exa findSimilar fallback */ return []; });
    if (hits.length) {
      return `Similar pages to ${targetUrl} (via Exa):\n` + hits.map((h, i) => `${i + 1}. ${h.title}${h.date ? ` (${h.date})` : ''}\n   ${h.url}\n   ${cut(h.snippet || '', 220)}`).join('\n');
    }
  }
  // Searching for the address itself gave pages about "https" for home-assistant.io (2026-12-24): its name is asked for.
  const site = isUrl && new URL(/^https?:/i.test(clean) ? clean : `https://${clean}`).hostname.replace(/^www\./, '').split('.').slice(0, -1).at(-1)?.replace(/-/g, ' ');
  const fallback = await webSearch(site ? `${site} alternatives` : clean);
  return `(Exa findSimilar unavailable or exhausted; fell back to web search)\n${fallback}`;
}

async function githubIssues(q) {
  const hdrs = { ...UA, accept: 'application/vnd.github+json' };
  const j = await getJson(`https://api.github.com/search/issues?q=${encodeURIComponent(q.trim())}&per_page=6`, 'GitHub Issues', hdrs);
  const items = j?.items || [];
  if (!items.length) return `GitHub Issues/PRs returned no results for "${q}".`;
  return items.map((it, i) => {
    const repo = String(it.repository_url || '').split('/').slice(-2).join('/') || 'repo';
    const kindTag = it.pull_request ? 'PR' : 'Issue';
    const date = String(it.updated_at || it.created_at || '').slice(0, 10);
    return `${i + 1}. [${it.state || 'open'} ${kindTag}] ${repo}#${it.number}: ${it.title} (${it.comments ?? 0} comments, ${date})\n   ${it.html_url}\n   ${cut(it.body || '', 220)}`;
  }).join('\n');
}

async function bluesky(q) {
  const clean = q.trim();
  const formatFeedItems = (items) => items.map((item, i) => {
    const p = item.post || item;
    const handle = p.author?.handle || 'user';
    const rkey = String(p.uri || '').split('/').pop() || '';
    const postUrl = rkey ? `https://bsky.app/profile/${handle}/post/${rkey}` : `https://bsky.app/profile/${handle}`;
    const date = String(p.record?.createdAt || p.indexedAt || '').slice(0, 10);
    return `${i + 1}. @${handle}${date ? ` (${date})` : ''}\n   ${postUrl}\n   ${cut(p.record?.text || '', 240)}`;
  }).join('\n');

  let why = '';
  const direct = await getJson(`https://public.api.bsky.app/xrpc/app.bsky.feed.searchPosts?q=${encodeURIComponent(clean)}&limit=6`, 'Bluesky').catch((e) => { why = whyOf(e); /* searchPosts may require auth */ return null; });
  if (direct?.posts?.length) return formatFeedItems(direct.posts);

  // Public fallback: resolve handle or search matching Bluesky actors, then read their public author feed.
  const handles = clean.startsWith('@') || /^[a-z0-9.-]+\.[a-z]{2,}$/i.test(clean) ? [clean.replace(/^@/, '')] : [];
  if (!handles.length) {
    const actors = await getJson(`https://public.api.bsky.app/xrpc/app.bsky.actor.searchActors?q=${encodeURIComponent(clean)}&limit=5`, 'Bluesky actors').catch(() => { /* actor search optional */ return null; });
    for (const a of (actors?.actors || []).slice(0, 3)) {
      if (a?.did || a?.handle) handles.push(a.did || a.handle);
    }
  }
  if (handles.length) {
    const feeds = await Promise.all(handles.map((actor) =>
      getJson(`https://public.api.bsky.app/xrpc/app.bsky.feed.getAuthorFeed?actor=${encodeURIComponent(actor)}&limit=6`, 'Bluesky feed').catch(() => { /* author feed optional */ return null; }),
    ));
    const items = feeds.flatMap((f) => f?.feed || []).slice(0, 6);
    if (items.length) return `${direct ? '' : `Bluesky's post search could not be used (${why}). `}Recent posts of the accounts whose name matches "${q}" (not a search of all posts):\n${formatFeedItems(items)}`;
  }
  return direct ? `Bluesky returned no unauthenticated posts for "${q}".` : unreached('Bluesky', q, why || 'no answer');
}

async function mastodon(q) {
  let why = '', replied = false;
  const j = await getJson(`https://mastodon.social/api/v2/search?q=${encodeURIComponent(q.trim())}&type=statuses&limit=5`, 'Mastodon').catch((e) => { why = whyOf(e); /* search endpoint fallback */ return null; });
  let statuses = j?.statuses || [];
  if (!statuses.length) {
    const tag = q.trim().replace(/^#/, '').replace(/[^a-z0-9_]/gi, '');
    if (tag) {
      const tl = await getJson(`https://mastodon.social/api/v1/timelines/tag/${encodeURIComponent(tag)}?limit=5`, 'Mastodon tag').catch(() => { /* tag timeline optional */ return null; });
      if (Array.isArray(tl)) { statuses = tl; replied = true; }
    }
  }
  if (!statuses.length && !j?.statuses && !replied) return unreached('Mastodon', q, why || 'no answer');
  if (!statuses.length) return `Mastodon public timelines returned no statuses for "${q}".`;
  return statuses.map((s, i) => `${i + 1}. @${s.account?.acct || 'user'} (${String(s.created_at || '').slice(0, 10)})\n   ${s.url}\n   ${cut(decodeHtml(s.content || ''), 240)}`).join('\n');
}

let ccIndexCache = { at: 0, api: '' };
async function commoncrawl(q) {
  const target = q.trim();
  try {
    if (!ccIndexCache.api || Date.now() - ccIndexCache.at > 6 * 3600 * 1000) {
      const cols = await getJson('https://index.commoncrawl.org/collinfo.json', 'Common Crawl index');
      const latest = Array.isArray(cols) && cols[0]?.['cdx-api'];
      if (latest) ccIndexCache = { at: Date.now(), api: latest };
    }
    if (ccIndexCache.api) {
      const raw = await getText(`${ccIndexCache.api}?url=${encodeURIComponent(target)}&output=json&limit=6&filter=status:200`, 'Common Crawl CDX');
      const lines = String(raw || '').trim().split('\n').filter(Boolean).slice(0, 6);
      if (lines.length) {
        return lines.map((line, i) => {
          try {
            const r = JSON.parse(line);
            const ts = String(r.timestamp || '');
            const date = ts.length >= 8 ? `${ts.slice(0, 4)}-${ts.slice(4, 6)}-${ts.slice(6, 8)}` : ts;
            return `${i + 1}. Capture ${date} (${r.mime || 'text/html'}, HTTP ${r.status}) — ${r.url}\n   https://web.archive.org/web/${ts}/${r.url}`;
          } catch { /* ignore malformed NDJSON line */ return `${i + 1}. ${line.slice(0, 180)}`; }
        }).join('\n');
      }
    }
  } catch { /* fall back to Wayback Machine CDX when Common Crawl gateway times out */ }
  let down = '';
  const wb = await archive(target).catch((e) => { down = whyOf(e); /* archive fallback optional */ return ''; });
  if (wb && !wb.includes('has no HTTP 200 snapshots')) return `(Common Crawl CDX unavailable; fell back to Wayback CDX)\n${wb}`;
  if (down) return `The web archives could NOT be checked (${down}). This does not mean there is no saved copy of "${target}": try again later.`;
  return `Neither Common Crawl nor Wayback CDX had snapshots for "${target}".`;
}

async function courtlistener(q) {
  const clean = q.trim();
  const hdrs = process.env.COURTLISTENER_API_KEY
    ? { ...UA, authorization: `Token ${process.env.COURTLISTENER_API_KEY}` }
    : UA;
  let j = await getJson(`https://www.courtlistener.com/api/rest/v4/search/?q=${encodeURIComponent(clean)}&type=o`, 'CourtListener v4', hdrs).catch(() => { /* try v3 or open legal fallback */ return null; });
  if (!j?.results) j = await getJson(`https://www.courtlistener.com/api/rest/v3/search/?q=${encodeURIComponent(clean)}`, 'CourtListener v3', hdrs).catch(() => { /* courtlistener unavailable without WAF/token */ return null; });
  const list = (j?.results || []).slice(0, 5);
  if (list.length) {
    return list.map((c, i) => {
      const link = c.absolute_url ? `https://www.courtlistener.com${c.absolute_url}` : 'https://www.courtlistener.com/';
      const cite = Array.isArray(c.citation) ? c.citation[0] : (c.citation || '');
      return `${i + 1}. ${c.caseName || c.caseNameFull || 'Case'} (${c.court || 'Court'}, ${c.dateFiled || '?'}${cite ? `, ${cite}` : ''})\n   ${link}\n   ${cut(decodeHtml(c.snippet || c.syllabus || ''), 240)}`;
    }).join('\n');
  }
  // Public zero-key fallback: US Federal Register API (rules/notices/legal docs) + Wikipedia case law summaries.
  const fr = await getJson(`https://www.federalregister.gov/api/v1/documents.json?conditions%5Bterm%5D=${encodeURIComponent(clean)}&per_page=4`, 'Federal Register').catch(() => { /* federal register fallback optional */ return null; });
  // Only documents about the question: "fair use training data" gave railroad brake training rules (2026-12-24).
  const words = [...new Set(clean.toLowerCase().match(/[\p{L}\p{N}]{4,}/gu) || [])];
  const docs = (fr?.results || []).filter((d) => { const t = `${d.title} ${d.abstract || ''}`.toLowerCase(); return words.filter((w) => t.includes(w)).length >= Math.max(1, words.length * 0.7); });
  const closed = 'Court opinions were NOT searched: CourtListener now needs a free API key (COURTLISTENER_API_KEY). For cases, use web_search with the case name or the question plus "court opinion".';
  if (docs.length) {
    return `${closed}\nUS Federal Register rules and notices (not court cases) for "${q}":\n` + docs.map((d, i) => `${i + 1}. ${d.title} (${d.type || 'Notice'}, ${d.publication_date || '?'})\n   ${d.html_url}\n   ${cut(d.abstract || '', 220)}`).join('\n');
  }
  const page = await wiki(`${clean} court case`).catch(() => ''); // optional extra
  return page ? `${closed}\nWikipedia's closest page:\n${page}` : closed;
}

async function pubmed(q) {
  const j = await getJson(`https://www.ebi.ac.uk/europepmc/webservices/rest/search?query=${encodeURIComponent(q.trim())}&format=json&resultType=core&pageSize=5`, 'EuropePMC / PubMed');
  const list = j?.resultList?.result || [];
  if (!list.length) return `PubMed / EuropePMC returned no biomedical articles for "${q}".`;
  return list.map((w, i) => {
    const link = w.pmcid ? `https://pmc.ncbi.nlm.nih.gov/articles/${w.pmcid}/` : (w.doi ? `https://doi.org/${w.doi}` : `https://pubmed.ncbi.nlm.nih.gov/${w.pmid || ''}/`);
    const oa = w.isOpenAccess === 'Y' ? ' [Open Access]' : '';
    return `${i + 1}. ${decodeHtml(w.title || '(untitled)')} (${w.pubYear || '?'}, ${w.journalTitle || 'PubMed'})${oa}\n   ${link}\n   ${cut(decodeHtml(w.abstractText || ''), 260)}`;
  }).join('\n');
}

async function unpaywall(q) {
  const clean = q.trim();
  const doi = clean.match(/\b(10\.\d{4,9}\/[^\s)>\]"'`]+)/i)?.[1]?.replace(/[.,;?!:]+$/, '') || '';
  if (doi) {
    const u = await getJson(`https://api.unpaywall.org/v2/${encodeURIComponent(doi)}?email=agentstudio@localhost`, 'Unpaywall').catch(() => { /* unpaywall lookup fallback */ return null; });
    const loc = u?.best_oa_location || (u?.oa_locations || [])[0];
    if (loc?.url_for_pdf || loc?.url) {
      return `Unpaywall Open Access copy for DOI ${doi}:\nTitle: ${u.title || doi} (${u.year || '?'})\nOpen URL: ${loc.url_for_pdf || loc.url}\nHost type: ${loc.host_type || 'repository'}, License: ${loc.license || 'unspecified'}`;
    }
  }
  const ep = await getJson(`https://www.ebi.ac.uk/europepmc/webservices/rest/search?query=${encodeURIComponent(`(${clean}) AND OPEN_ACCESS:y`)}&format=json&pageSize=4`, 'EuropePMC OA').catch(() => { /* europepmc oa optional */ return null; });
  const hits = ep?.resultList?.result || [];
  if (hits.length) {
    return `Legal Open-Access matches for "${q}":\n` + hits.map((w, i) => `${i + 1}. ${w.title} (${w.pubYear || '?'})\n   ${w.pmcid ? `https://pmc.ncbi.nlm.nih.gov/articles/${w.pmcid}/` : `https://doi.org/${w.doi}`}`).join('\n');
  }
  return arxiv(clean);
}

async function osm(q) {
  const hdrs = { 'user-agent': 'AgentStudio/1.0 (local assistant; nominatim lookup)' };
  const j = await getJson(`https://nominatim.openstreetmap.org/search?q=${encodeURIComponent(q.trim())}&format=jsonv2&limit=5&addressdetails=1`, 'OpenStreetMap Nominatim', hdrs);
  const rows = Array.isArray(j) ? j : [];
  if (!rows.length) return `OpenStreetMap Nominatim found no matches for "${q}".`;
  return rows.map((r, i) => `${i + 1}. ${r.display_name} [${r.type || r.class || 'place'}] (${r.lat}, ${r.lon})\n   https://www.openstreetmap.org/${r.osm_type || 'node'}/${r.osm_id || ''}`).join('\n');
}

async function archive(q) {
  const target = q.trim();
  const rows = await getJson(`https://web.archive.org/cdx/search/cdx?url=${encodeURIComponent(target)}&output=json&limit=5&filter=statuscode:200&collapse=timestamp:6`, 'Wayback CDX');
  if (!Array.isArray(rows) || rows.length < 2) {
    return `Wayback Machine CDX has no HTTP 200 snapshots for "${target}". Try wildcard suffix "${target.replace(/\/$/, '')}/*" or Common Crawl index.`;
  }
  const list = rows.slice(1).map((r, i) => {
    const ts = r[1];
    const orig = r[2];
    const date = `${ts.slice(0, 4)}-${ts.slice(4, 6)}-${ts.slice(6, 8)}`;
    return `${i + 1}. Snapshot ${date} — https://web.archive.org/web/${ts}/${orig}`;
  });
  return `Wayback CDX snapshots for ${target}:\n${list.join('\n')}`;
}

async function site_dive(a) {
  const { siteDive } = await import('./deepresearch.js');
  const rawQ = String(a.query || '').trim();
  let domain = String(a.domain || a.target || '').trim();
  let terms = rawQ;
  if (!domain && rawQ.includes('|')) {
    const [d, ...rest] = rawQ.split('|');
    domain = d.trim();
    terms = rest.join('|').trim();
  } else if (!domain) {
    const parts = rawQ.split(/\s+/);
    if (parts[0] && (parts[0].includes('.') || /^https?:\/\//i.test(parts[0]))) {
      domain = parts.shift();
      terms = parts.join(' ').trim();
    }
  }
  if (!domain) throw new Error('site_dive needs domain in domain or "domain.com | search terms" in query.');
  return siteDive(domain, terms);
}

async function cacheLookup(q) {
  const passages = await cacheSearchPassages(q, { limit: 6 });
  if (passages.length) {
    return passages.map((p, i) => `${i + 1}. ${p.title || p.url} [at ${p.offset_char}] (cached ${new Date(p.fetched_at).toISOString().slice(0, 10)})\n   ${p.url}\n   ${cut(p.text, 550)}`).join('\n');
  }
  const hits = await cacheSearch(q, { limit: 5 });
  if (!hits.length) return `Local web cache has no fresh pages matching "${q}".`;
  return hits.map((h, i) => `${i + 1}. ${h.title || h.url} (cached ${new Date(h.fetched_at).toISOString().slice(0, 10)})\n   ${h.url}\n   ${cut(h.text, 400)}`).join('\n');
}

export async function lookup(a) {
  const kind = String(a.kind || '').toLowerCase();
  const q = String(a.query || '').trim();
  if (kind === 'recalls') return recalls(a);
  if (kind === 'vin') return vin(a.query || a.vin);
  if (kind === 'site_dive') return site_dive(a);
  if (!q) throw new Error('Give query.');
  if (kind === 'wiki') return wiki(q);
  if (kind === 'define') return define(q);
  if (kind === 'drug') return drug(q);
  if (kind === 'arxiv') return arxiv(q);
  if (kind === 'github') return github(q);
  if (kind === 'github_issues') return githubIssues(q);
  if (kind === 'npm') return npm(q);
  if (kind === 'pypi') return pypi(q);
  if (kind === 'hn') return hn(q);
  if (kind === 'news') return news(q);
  if (kind === 'openalex') return openalex(q);
  if (kind === 'scholar') return scholar(q);
  if (kind === 'patents') return patents(q);
  if (kind === 'similar') return similar(q);
  if (kind === 'stackexchange') return stackexchange(q);
  if (kind === 'sec') return sec(q);
  if (kind === 'reddit') return reddit(q);
  if (kind === 'youtube') return youtube(q);
  if (kind === 'bluesky') return bluesky(q);
  if (kind === 'mastodon') return mastodon(q);
  if (kind === 'commoncrawl') return commoncrawl(q);
  if (kind === 'courtlistener') return courtlistener(q);
  if (kind === 'pubmed') return pubmed(q);
  if (kind === 'unpaywall') return unpaywall(q);
  if (kind === 'osm') return osm(q);
  if (kind === 'archive') return archive(q);
  if (kind === 'cache') return cacheLookup(q);
  throw new Error('kind must be wiki, define, recalls, vin, drug, arxiv, github, github_issues, npm, pypi, hn, news, openalex, scholar, patents, similar, stackexchange, sec, reddit, youtube, bluesky, mastodon, commoncrawl, courtlistener, pubmed, unpaywall, osm, archive, site_dive or cache.');
}
