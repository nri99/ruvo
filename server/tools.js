import {inspectionTimeout,driveWalk,DRIVE_WALK_REFUSAL} from './readcommands.js';
import {recalledFile,fileSearchResult} from './provenance.js';
import { syntaxNote } from './syntaxcheck.js';
import { notFoundNote } from './notfound.js';
import {formatJobOutcome} from './jobstatus.js';
import {homeNetworkActionNote} from './localnetwork.js';
// Tool definitions exposed to the model. Each tool has an Ollama/JSON-schema `schema`, an optional
// `approval(args)` that returns a reason string when the user must confirm, and `run(args, ctx)`.
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createTwoFilesPatch } from 'diff';
import ExcelJS from 'exceljs';
import { checkFormulas, createDocument, pdfText, readDocument } from './doctools.js';
import { listPlaybooks, readPlaybook, remember } from './knowledge.js';
import { highImpactReason, isReadOnlyCommand } from './safety.js';
import { withArgAliases } from './argaliases.js';
import { formatPassages, freshYear, parseResults, questionKeywords, searchBudget, webSearch } from './search.js';
import { deepResearch, shouldUseDeep } from './deepresearch.js';
import { checked, classifyGate, domainSlot, recordConnectedSite } from './sitehealth.js';
import { couponSiteNote, knownBlock, learnSearch, recordBlock, searchAddress, searchTemplate, signInUrl, waybackUrl, withBookingDetails } from './sites.js';
import { maybeProposeRecipe } from './recipelearn.js';
import { detectBlock, readArchived, uploadReport, formatTablePages } from './browser.js';
import { fillForm, PROFILE_FIELDS, backedAnswer } from './formfill.js';
import { huntJobs, formatHunt, readTracker, track, formatTracker, resumeText, STATUSES, uniqueJobs } from './jobhunt.js';
import { checkSearchUrl } from './requestcheck.js';
import { cheapestOf, hotelPlaces, runDealSearch, RETURN_TIMES, BOOKING_STEP, wantsBookingStep } from './deals.js';
import { comparePrices } from './shopping.js';
import { addWatch, loadWatches, removeWatch } from './watches.js';
import { addRecord, describeRecord, KINDS, loadRecords, removeRecord, updateRecord, upcoming } from './records.js';
import { importFile, parseCsv, readStatement, recurring, search as searchTransactions, summary as spendingSummary, tablesToCsv } from './transactions.js';
import { pickAccount, readEmail, saveAttachment, saveDraft, searchEmail, sendEmail, triageEmail } from './email.js';
import { addSchedule, describeSchedule, loadSchedules, removeSchedule, updateSchedule } from './schedules.js';
import { buildArgs, runTravelAgent, TRAVEL_COMMANDS, travelAgentExe } from './travelagent.js';
import { recallNotes } from './memory.js';
import { formatJobs, searchJobs } from './jobs.js';
import { forecast, withZip } from './weather.js';
import { drive } from './directions.js';
import { dateMath } from './datetools.js';
import { moneyMath } from './money.js';
import { findPlaces } from './places.js';
import { lookup } from './lookup.js';
import { isPortScan, security, securityLookups } from './security.js';
import { convertUnits } from './units.js';
import { DesktopHelper } from './desktop.js';
import { SandboxWindowManager } from './sandboxwindow.js';
import { searchFiles, duplicateFiles, formatDuplicates, fileBatchPlan, formatBatchPlan, diskUsage, formatDiskUsage } from './fileindex.js';
import { EXT, listCustomTools, NAME_RE, recordUse, saveCustomTool, scriptPath, writeScript } from './customtools.js';
import { asksInWords } from './answerchecks.js';
import filesTools from './tools/files.js';
import commandsTools from './tools/commands.js';
import webTools from './tools/web.js';
import jobsTools from './tools/jobs.js';
import everydayTools from './tools/everyday.js';
import travelTools from './tools/travel.js';
import personalTools from './tools/personal.js';
import browserTools from './tools/browser.js';
import desktopTools from './tools/desktop.js';
import controlTools from './tools/control.js';
import { agentEnv } from './cloud.js'; // agent code runs without the providers' API keys (2026-11-20)
import { recordAgentCreatedFile } from './coderworkspace.js';

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/153.0.0.0 Safari/537.36';
// Desktop clicks on controls like these always ask, even with auto-approve: they can't be undone.
const DESKTOP_RISK = /\b(delete|remove|uninstall|erase|format|reset|wipe|shut ?down|restart|sign ?out|log ?off|empty|discard|send|submit|pay|purchase|buy|place order|transfer|confirm|don'?t save)\b/i;

// PDFs make the browser start a download instead of rendering, so read them directly.
async function fetchPdf(url, offset = 0, max = 5000, find = '') {
  const res = await fetch(url, { headers: { 'user-agent': UA }, signal: AbortSignal.timeout(60000) });
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
  if (!/pdf/i.test(res.headers.get('content-type') || '') && !/\.pdf($|[?#])/i.test(url)) return null;
  const { pages, text } = await pdfText(Buffer.from(await res.arrayBuffer()), { ocr: true });
  if (String(find || '').trim() && !Number(offset)) return formatPassages(url, `PDF, ${pages} pages`, text, String(find).trim());
  const start = Math.max(0, Number(offset) || 0);
  const end = start + max;
  const more = text.length > end ? `\n\n[${text.length - end} more characters. Call fetch_url again with offset=${end} to continue.]` : '';
  return `URL: ${url}\nPDF, ${pages} pages. Characters ${start}-${Math.min(end, text.length)} of ${text.length}\n\n${text.slice(start, end)}${more}`;
}

// edit_file fallback when old_text isn't an exact match: the same lines ignoring trailing spaces, then
// ignoring indentation (new_text is re-indented to match). Returns { after, note } or { hint } with the
// closest lines in the file, so the next attempt can copy them exactly.
// Lines [from, to) replaced by newT, for the looser fallbacks below.
function spliced(lines, [from, to], newT, how) {
  const repl = newT.replace(/^\n+|\n+$/g, '');
  const after = [...lines.slice(0, from), ...(repl ? repl.split('\n') : []), ...lines.slice(to)].join('\n');
  return { after, note: ` (old_text matched lines ${from + 1}-${to} after ignoring ${how})` };
}
// "  42| code" prefixes a model copied from read_file's numbered view into an edit (2026-11-16): removed when every
// non-empty line has one and the file itself has no such lines, so real text that looks like this is left alone.
const NUMBERED = /^\s*\d+\| ?/;
export function stripLineNumbers(snippet, fileText) {
  const lines = String(snippet).split('\n');
  const filled = lines.filter((l) => l.trim());
  if (!filled.length || !filled.every((l) => NUMBERED.test(l))) return snippet;
  if (String(fileText).split('\n').some((l) => NUMBERED.test(l))) return snippet;
  return lines.map((l) => l.replace(NUMBERED, '')).join('\n');
}

export function fuzzyReplace(text, oldT, newT) {
  const lines = text.split('\n');
  const want = oldT.replace(/^\n+|\n+$/g, '').split('\n');
  const indent = (s) => s.match(/^\s*/)[0];
  for (const [how, norm] of [['trailing spaces', (s) => s.trimEnd()], ['indentation', (s) => s.trim()]]) {
    const target = want.map(norm);
    const hits = [];
    for (let i = 0; i + target.length <= lines.length; i++) {
      if (target.every((t, j) => norm(lines[i + j]) === t)) hits.push(i);
    }
    if (hits.length > 1) return { hint: ` Ignoring ${how}, it matches ${hits.length} places; include more surrounding lines so it is unique.` };
    if (hits.length !== 1) continue;
    const at = hits[0];
    let repl = newT.replace(/^\n+|\n+$/g, '');
    if (how === 'indentation') {
      const first = want.findIndex((l) => l.trim());
      const from = indent(want[first] || '');
      const to = indent(lines[at + Math.max(0, first)]);
      repl = repl.split('\n').map((l) => (!l.trim() ? l : l.startsWith(from) ? to + l.slice(from.length) : l)).join('\n');
    }
    const after = [...lines.slice(0, at), ...(repl ? repl.split('\n') : []), ...lines.slice(at + want.length)].join('\n');
    return { after, note: ` (old_text matched lines ${at + 1}-${at + want.length} after ignoring differences in ${how})` };
  }
  // 2026-11-14: 30 of 59 edit_file calls in saved runs failed "not found". Sampled failures: a dropped blank
  // line ("Dear Hiring Manager,\nI am writing" for a file with a blank line between) and a long paragraph retyped
  // with small slips. Two more fallbacks, each used only when it finds exactly one place:
  const squash = (s) => s.replace(/\s+/g, ' ').trim();
  const solid = want.map(squash).filter(Boolean);
  if (solid.length) {
    // (3) Blank lines and runs of spaces don't count.
    const hits = [];
    for (let i = 0; i < lines.length; i++) {
      if (squash(lines[i]) !== solid[0]) continue;
      let j = i, k = 0;
      while (j < lines.length && k < solid.length) { const s = squash(lines[j]); if (s) { if (s !== solid[k]) break; k++; } j++; }
      if (k === solid.length) hits.push([i, j]);
    }
    if (hits.length === 1) return spliced(lines, hits[0], newT, 'blank lines and spacing');
    if (hits.length > 1) return { hint: ` Ignoring blank lines and spacing, it matches ${hits.length} places; include more surrounding lines so it is unique.` };
    // (4) First and last lines match exactly once, and the lines between are at least 80% the same words.
    if (solid.length >= 3) {
      const firsts = lines.flatMap((l, i) => (squash(l) === solid[0] ? [i] : []));
      const lasts = lines.flatMap((l, i) => (squash(l) === solid.at(-1) ? [i] : []));
      const spans = firsts.flatMap((a) => lasts.filter((b) => b > a && b - a + 1 <= solid.length * 1.5 + 2 && b - a + 1 >= solid.length * 0.5).map((b) => [a, b + 1]));
      const words = (arr) => arr.join(' ').toLowerCase().split(/\W+/).filter(Boolean);
      const similar = (a, b) => { const A = words(a), B = new Map(); for (const w of words(b)) B.set(w, (B.get(w) || 0) + 1); let same = 0; for (const w of A) if (B.get(w)) { same++; B.set(w, B.get(w) - 1); } return same / Math.max(A.length, words(b).length, 1); };
      const good = spans.filter(([a, b]) => similar(solid.slice(1, -1), lines.slice(a + 1, b - 1).map(squash).filter(Boolean)) >= 0.8);
      if (good.length === 1) return spliced(lines, good[0], newT, 'small differences between its first and last lines (check the result)');
    }
  }
  // Not found: score candidate windows against distinctive tokens from up to 5 non-empty lines of old_text.
  const wantLines = want.filter((l) => l.trim()).slice(0, 5);
  const words = new Set(wantLines.join(' ').toLowerCase().split(/\W+/).filter((w) => w.length > 2));
  const wantTrimmed = new Set(wantLines.map((l) => l.trim()));
  const win = Math.min(Math.max(wantLines.length, 1), 5);
  let best = -1, bestScore = 0;
  for (let i = 0; i < lines.length; i++) {
    const matched = new Set();
    let exactLines = 0;
    const end = Math.min(lines.length, i + win);
    for (let j = i; j < end; j++) {
      if (wantTrimmed.has(lines[j].trim())) exactLines += 2;
      for (const w of lines[j].toLowerCase().split(/\W+/)) if (words.has(w)) matched.add(w);
    }
    const score = matched.size + exactLines;
    if (score > bestScore) { best = i; bestScore = score; }
  }
  if (best < 0 || bestScore < Math.min(2, words.size)) return { hint: ' Read the file again and copy the exact text.' };
  // Tool errors are cut to 6 lines, so: one line of advice plus up to 5 lines of the file.
  const from = win === 1 ? Math.max(0, best - 1) : best;
  const around = lines.slice(from, from + 5).map((l, i) => `${from + i + 1}: ${l.slice(0, 300)}`).join('\n');
  return { hint: ` Copy old_text exactly from the file; the closest lines are (line numbers are not part of the text):\n${around}` };
}

const SKIP_DIRS = new Set(['node_modules', '.git', '.venv', 'venv', '__pycache__', 'dist', 'build', '.next', '.cache']);

function fn(name, description, properties = {}, required = []) {
  return { type: 'function', function: { name, description, parameters: { type: 'object', properties, required } } };
}

function killTree(pid) {
  if (!pid) return;
  if (process.platform === 'win32') spawn('taskkill', ['/pid', String(pid), '/T', '/F'], { stdio: 'ignore' });
  else try { process.kill(-pid, 'SIGKILL'); } catch { /* already gone */ }
}

// The driver's age from the request or memory ("I'm 22", "The user is 23 years old"), or null.
// Shoe/clothing sizes a request names ("size 10.5", "sizes 9, 9.5", "in a 10 wide"): "10.5" or "9,9.5", or ''.
// 2026-11-15 queue: a Brooks Ghost search failed "size needs query ... and sizes" with the size right in the request.
export function sizesFrom(text) {
  const t = String(text || '');
  const list = t.match(/\bsizes?\s+((?:\d{1,2}(?:\.5)?)(?:\s*(?:,|or|and|\/)\s*\d{1,2}(?:\.5)?)*)/i) || t.match(/\b(?:in|a|an)\s+(\d{1,2}(?:\.5)?)\s+(?:wide|narrow|regular|medium|mens?|womens?|men's|women's)\b/i);
  return list ? list[1].split(/\s*(?:,|or|and|\/)\s*/).filter(Boolean).join(',') : '';
}

export function driverAge(text) {
  const m = String(text).match(/\b(?:i'?m|i am|age[d]?|user is)\s+(1[6-9]|[2-9]\d)\b(?!\s*(?:%|percent|minutes|hours|days|miles|dollars|\$))|\b(1[6-9]|[2-9]\d)\s*(?:years? old|y\/?o)\b/i);
  return m ? Number(m[1] || m[2]) : null;
}

// One deal search, whatever order or case its arguments come in: the same search twice in one task is answered from the first.
export const dealKey = (args) => JSON.stringify(Object.keys(args).sort().map((k) => [k, String(args[k]).trim().toLowerCase()]));

// The pages the research tool reads: each query's results in turn, its best first, one per address (a
// trailing slash or #part is the same page), skipping pages that failed this task; at most `max`.
export const pageKey = (url) => String(url).replace(/#.*$/, '').replace(/\/+$/, '').toLowerCase();
export function researchPages(lists, failed = () => false, max = 5) {
  const pages = [];
  const seen = new Set();
  const deferred = [];
  // 2026-11-09: social keyword landing pages repeat the query, not independent evidence.
  // They consumed two of five reads while an episode's actual credits stayed unread. Prefer
  // concrete documents/posts; keep these landings as a fallback rather than banning a source.
  const landing = (url) => {
    try {
      const u = new URL(url), host = u.hostname.replace(/^www\./, ''), p = u.pathname.toLowerCase();
      return (host === 'instagram.com' && (p.startsWith('/popular/') || p.startsWith('/explore/tags/')))
        || (host === 'tiktok.com' && (p.startsWith('/discover/') || p.startsWith('/tag/')))
        || ((host === 'pinterest.com' || /\.pinterest\.com$/.test(host)) && p.startsWith('/ideas/'));
    } catch { return false; }
  };
  for (let rank = 0; pages.length < max && lists.some((l) => l.length > rank); rank++) {
    for (const r of lists.map((l) => l[rank])) {
      if (!r?.url || seen.has(pageKey(r.url)) || failed(r.url) || pages.length >= max) continue;
      seen.add(pageKey(r.url));
      if (landing(r.url)) deferred.push(r); else pages.push(r);
    }
  }
  return [...pages, ...deferred].slice(0, max);
}

// Form fields for the user's own details (browser_type asks before typing into one). Search boxes are
// left out by the caller; "username" and sign-in fields are request_sign_in's.
export const personalField = (label) => /\b(first|last|full|given|family|middle|sur|your|passenger|traveler|guest|contact)?\s*name\b|\bbirth|\bdob\b|\baddress\b|\bstreet\b|\bphone\b|\bmobile\b|\be-?mail\b|\bpassport\b|\bsocial security\b|\bssn\b|\bgender\b|^\s*title\b/i.test(String(label || '')) && !/\b(user\s*name|search|promo|coupon|city|destination|hotel|property|company|airport)\b/i.test(String(label || ''));

// An empty page at a guessed search address, on a site whose real one is known (sites.js searchAddress):
// browse-hard-5 opened target.com/search?searchTerm=, got nothing, and Target went on a cooldown though
// its search (/s?searchTerm=) loads fine (2026-10-31).
export function wrongSearchAddress(url, template) {
  if (!template) return false;
  try {
    const u = new URL(url), t = new URL(template.replace('{q}', 'x'));
    return !!u.search && u.pathname.replace(/\/$/, '') !== t.pathname.replace(/\/$/, '');
  } catch { return false; }
}

// A .csv whose rows don't all have the header's number of columns: a field with a comma that isn't in
// double quotes splits in two ("Great Value 1% Low-Fat Milk, 1-Gallon" made a 5-column row, goal-5
// 2026-10-31). Returns a note for the agent, or ''.
export function csvShapeNote(content) {
  const rows = parseCsv(String(content || ''));
  if (rows.length < 2) return '';
  const want = rows[0].length;
  const off = rows.map((r, i) => [i + 1, r.length]).filter(([, n]) => n !== want);
  if (!off.length) return '';
  return `\nWarning: the header has ${want} columns but ${off.slice(0, 5).map(([i, n]) => `line ${i} has ${n}`).join(', ')}. A value containing a comma must be wrapped in double quotes ("Milk, 1 Gallon"), or a spreadsheet splits it into two columns. Write the file again with those values quoted.`;
}

// Registrars, IP owners and CVEs asked of a web search: the security tool reads them from the source.
// Searching more about one the tool already read (a vendor advisory, say) goes ahead.
export const lookupKey = (a) => `${String(a.action || '').toLowerCase()}:${String(a.id || a.target || '').toLowerCase()}`;
export const securityRedirect = (lookups) => `Not searched: registrars, IP owners and CVEs come from official records, not web pages. Call the security tool instead: ${lookups.map((a) => `security ${JSON.stringify(a)}`).join('; ')}.`;

// Weekly ads asked for at stores that aren't in them: those stores' everyday prices are on their own pages
// (deal_search kind product). goal-3 asked the ads for Walmart milk, found only Winn-Dixie, and used that.
export function groceryStoreNote(out, stores, query) {
  const fold = (s) => String(s || '').toLowerCase().replace(/[^a-z]/g, '');
  const named = String(stores || '').split(',').map((s) => s.trim()).filter(Boolean);
  const listed = new Set([...String(out).matchAll(/^- ([^:\n]+):/gm)].map((m) => fold(m[1])));
  const missing = named.filter((s) => ![...listed].some((l) => l.startsWith(fold(s))));
  if (!missing.length) return '';
  return `\n\nNot in this week's ads: ${missing.join(', ')}. For ${missing.length > 1 ? 'their' : 'its'} everyday shelf price, use deal_search kind "product" with query "${String(query || '').trim() || 'the item'}" and stores "${missing.join(',')}" (read from the store's own page). Don't put another store in their place.`;
}

// A request that asks for a site's own search or controls. The one-step search hint told browse-hard-5's
// agent to skip the box on "using each site's own search", and it did (2026-10-31).
// Steps spelled out on the site count too: "Open allrecipes.com in the browser, search for "chicken
// enchiladas", open the first recipe" took the hint's search address and never typed (browse-hard-7).
export const asksForSiteControls = (request) => /\b(?:(?:the|its|each|that)\s+)?(?:site|store|page)'?s'?\s+(?:own\s+)?(?:search|controls?|sort|filters?|price filter|menus?|ordering|page links|forms?)\b|\b(?:its|their)\s+own\s+(?:search|controls?|sort|filters?)\b|\buse\s+its\s+(?:search|form)\b|\bin the browser\b[^.!?\n]{0,40}\b(?:search for|search it|look up|enter)\b/i.test(String(request || ''));

// On a site whose search address is known (learnSite), its front page says how to search it in one step.
// A task that asks for the site's own search box still uses the box. Only on the front page:
// browse-hard-6 got it on a recipe page it had opened from the results.
export function siteSearchHint(url, request) {
  let u;
  try { u = new URL(url); } catch { return ''; }
  if (asksForSiteControls(request)) return '';
  if (u.pathname.replace(/\/(index\.html?)?$/i, '') !== '') return '';
  const template = searchAddress(u.hostname);
  if (!template) return '';
  const key = [...new URL(template.replace('{q}', 'x')).searchParams].find(([, v]) => v === 'x')?.[0];
  if (key && u.searchParams.has(key)) return '';
  return `[Ruvo] Searches on ${u.hostname.replace(/^www\./, '')} go to ${template}: open it with your words in place of {q} to see results in one step, unless the user asked you to use the site's own search box or spelled out the steps to take on the site (search for this, open the first result).\n\n`;
}

// Asked to search a site in the browser, a results address guessed from memory skips its search box:
// browse-r2 opened allrecipes.com/search?q=chicken%20enchiladas and etsy.com/search?q=leather+wallet
// first thing (2026-11-01), where browse-new had typed into each site's box. Until something was typed
// on that site, an address already holding the words to search for is refused. Returns the refusal, or ''.
export function skipsSiteSearch(url, request, typedHosts = new Set()) {
  const req = String(request || '');
  if (!asksForSiteControls(req)) return '';
  let u;
  try { u = new URL(url); } catch { return ''; }
  const host = u.hostname.replace(/^www\./, '');
  // Typing on weather.gov leads to forecast.weather.gov: the same site.
  const site = (h) => h.split('.').slice(-2).join('.');
  if ([...typedHosts].some((h) => site(h) === site(host))) return '';
  const phrase = (req.match(/\bsearch (?:for|it for)\s+["“]([^"”\n]{2,80})["”]/i) || req.match(/\bsearch (?:for|it for)\s+([^,.;:!?\n]{2,60})/i) || [])[1]?.trim();
  // Asked to enter something into the site's own box ("enter ZIP 37172 in its local forecast box"), any
  // address with a query on that site comes from memory: browse-r6 opened weather.gov's MapClick.php
  // with coordinates and never used the box (2026-11-02).
  const entry = (req.match(/\b(?:enter|type|put|input)\s+["“]?([^"”\n]{2,40}?)["”]?\s+(?:in|into)\s+(?:its|the|their)\b[^.\n]{0,40}?\b(?:box|field|bar|form)\b/i) || [])[1]?.trim();
  if (!phrase && entry && u.search.length > 1) return `Not run: the user asked you to enter "${entry}" in ${host}'s own box yourself. Open https://${u.hostname}/ with browser_open, type "${entry.replace(/^zip\s+/i, '')}" into that box with browser_type (submit: true), and read the page it gives.`;
  // Asked to use each site's own search with no "search for" words, a search address written from memory
  // is still not the site's search: h-compare-towels opened target.com/s?searchTerm=... and
  // walmart.com/search?q=... and failed for not using either site's box (browse-hard-m1, 2026-11-06).
  if (!phrase) {
    const typed = [...u.searchParams].find(([k, v]) => /^(q|query|search|searchterm|search_query|keywords?|k|term|text|st|ntt|w)$/i.test(k) && v.trim().length >= 2)?.[1];
    if (typed && /search|^\/s\/?$|results|browse|find/i.test(u.pathname + u.search)) return `Not run: the user asked you to use ${host}'s own search. Open https://${u.hostname}/ with browser_open, type "${typed.trim()}" into its search box with browser_type (submit: true), and read the results there.`;
    return '';
  }
  const words = (phrase.toLowerCase().match(/[a-z0-9]{2,}/g) || []).filter((w) => !['the', 'and', 'for', 'jobs'].includes(w));
  let where = '';
  try { where = decodeURIComponent(`${u.pathname} ${[...u.searchParams.values()].join(' ')}`.replace(/\+/g, ' ')).toLowerCase(); } catch { return ''; }
  if (!words.length || !words.every((w) => new RegExp(`\\b${w}`).test(where))) return '';
  return `Not run: the user asked you to search ${host} yourself. Open https://${u.hostname}/ with browser_open, type "${phrase}" into its search box with browser_type (submit: true), and read the results there.`;
}

// Playwright's errors when Ruvo's own browser or tab closed mid-step (not the site's doing).
export const BROWSER_GONE = /(Target page, context or browser|Target|browser|context) has been closed|Target closed|browser has disconnected/i;

// Asked to apply or fill in an application, job_search's result points to job_hunt: the prompt line
// alone didn't do it, and apply-4 tried postings at random, leaving required questions empty (2026-10-31).
export const applyHint = (request) => (/\b(apply|application|applications)\b/i.test(String(request || ''))
  ? '\n\n[Ruvo] To fill in an application, call job_hunt instead (with profile_file and resume_file from the workspace): it checks each job\'s form against the saved answers and lists the READY ones, whose required questions they fully cover. Fill a READY job.' : '');

// Button labels that book, buy, pay, apply or sign the user up for something. A job application's
// final button ("Submit application", "Submit") is the user's to press.
export const COMMIT_CLICK = /\b(complete|confirm|finali[sz]e|place|submit|make|send)\s+(my\s+|your\s+|the\s+)?(reservation|booking|order|purchase|payment|appointment|application)\b|^\s*submit\s*[!.]?\s*$|\b(book|reserve|buy|pay|purchase|order|subscribe|checkout|check out)\s+(now|it|this|table|tickets?|room)\b|^\s*(book|reserve|buy|pay|purchase|subscribe|place order|checkout|sign up|enroll|donate)\s*(now)?\s*[!.]?\s*$|\bpay\s+\$?\d/i;

// Models often wrap a command in `powershell -Command "..."` although it already runs in PowerShell;
// the outer shell then expands $_ and $vars inside the double quotes to nothing and the command fails
// ("Round(.WorkingSet64": a process-memory question failed this way). Run the inner command directly.
export function unwrapPowerShell(command) {
  const m = /^\s*(?:&\s*)?(?:powershell|pwsh)(?:\.exe)?(?:\s+-(?:NoProfile|NonInteractive|NoLogo|ExecutionPolicy\s+\w+))*\s+-(?:Command|c)\s+"([\s\S]*)"\s*$/i.exec(command);
  if (!m) return command;
  const inner = m[1];
  if (/"/.test(inner.replace(/\\"|`"|""/g, ''))) return command; // not one quoted argument
  return inner.replace(/\\"|`"|""/g, '"');
}

// Linux pipe tails models write out of habit, translated for PowerShell 5.1 (2026-11-16: the coder ran
// `git diff HEAD -- . | head -80` and got "head is not recognized" twice in one task). Only these exact pipe forms.
// `A && B` (PowerShell 5.1 has no &&; four coder runs failed on it): split outside quotes, B runs only if A succeeded.
function andChains(command) {
  const parts = [];
  let cur = '', quote = null;
  for (let i = 0; i < command.length; i++) {
    const c = command[i];
    if (quote) { if (c === quote) quote = null; cur += c; continue; }
    if (c === '"' || c === "'") { quote = c; cur += c; continue; }
    if (c === '&' && command[i + 1] === '&') { parts.push(cur.trim()); cur = ''; i++; continue; }
    cur += c;
  }
  parts.push(cur.trim());
  if (parts.length < 2 || parts.some((p) => !p)) return command;
  return parts.reduceRight((rest, p) => (rest === null ? p : `${p}; if ($?) { ${rest} }`), null);
}

export function posixPipes(command) {
  // Each &&-separated part gets its pipe tails translated first, then the chain is built.
  const pipes = (c) => c
    .replace(/\btimeout\s+\/t\s+(\d+)(?:\s+\/nobreak)?/gi, (_, n) => `Start-Sleep -Seconds ${n}`)
    .replace(/\|\s*head\s+(?:-n\s*)?-?(\d+)\s*(?=$|[;|&])/g, (_, n) => `| Select-Object -First ${n} `)
    .replace(/\|\s*head\s*(?=$|[;|&])/g, '| Select-Object -First 10 ')
    .replace(/\|\s*tail\s+(?:-n\s*)?-?(\d+)\s*(?=$|[;|&])/g, (_, n) => `| Select-Object -Last ${n} `)
    .replace(/\|\s*wc\s+-l\s*(?=$|[;|&])/g, '| Measure-Object -Line | ForEach-Object { $_.Lines } ')
    .trimEnd();
  return andChains(pipes(String(command)));
}

function runShell(command, { cwd, timeoutMs, signal, onOutput }) {
  if (process.platform === 'win32') command = posixPipes(unwrapPowerShell(command));
  return new Promise((resolve) => {
    const isWin = process.platform === 'win32';
    const child = isWin
      ? spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command',
          `[Console]::OutputEncoding=[Text.Encoding]::UTF8; $ProgressPreference='SilentlyContinue'; ${command}`],
        { cwd, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, env: agentEnv() })
      : spawn('bash', ['-lc', command], { cwd, stdio: ['ignore', 'pipe', 'pipe'], detached: true, env: agentEnv() });
    let out = '';
    let killedFor = null;
    const onData = (d) => {
      const s = d.toString('utf8');
      if (out.length < 200000) out += s;
      onOutput?.(s);
    };
    child.stdout.on('data', onData);
    child.stderr.on('data', onData);
    const timer = setTimeout(() => { killedFor = 'timeout'; killTree(child.pid); }, timeoutMs);
    const onAbort = () => { killedFor = 'stopped'; killTree(child.pid); };
    signal?.addEventListener('abort', onAbort, { once: true });
    child.on('error', (e) => { out += `\n${e.message}`; });
    child.on('close', (code) => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      resolve({ code, out, killedFor });
    });
  });
}

const PARAM_TYPES = ['string', 'number', 'boolean', 'array', 'object'];

// Models often pass a list or number as text ("[98.6, 212]"); convert to the declared type.
function coerceArgs(args, params = {}) {
  const out = { ...(args || {}) };
  for (const [k, v] of Object.entries(out)) {
    const type = params[k]?.type;
    if (typeof v !== 'string') continue;
    if ((type === 'array' || type === 'object') || /^\s*[[{]/.test(v)) {
      try { out[k] = JSON.parse(v); continue; } catch { /* not JSON */ }
      if (type === 'array') out[k] = v.replace(/^\s*\[|\]\s*$/g, '').split(/[,;\s]+/).filter(Boolean).map((x) => (Number.isFinite(Number(x)) ? Number(x) : x));
    } else if (type === 'number' && Number.isFinite(Number(v))) out[k] = Number(v);
    else if (type === 'boolean') out[k] = /^(true|yes|1)$/i.test(v);
  }
  return out;
}

// Runs a saved or candidate custom tool script with its arguments in TOOL_ARGS (JSON).
export function toolScriptCommand(language, file, args, platform = process.platform) {
  if (platform !== 'win32') {
    // bash: single quotes can't be escaped inside single quotes, so close, add \', reopen.
    const q = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;
    const vars = `TOOL_ARGS=${q(JSON.stringify(args ?? {}))}`;
    return language === 'python'
      ? `${vars} PYTHONIOENCODING=utf-8 MPLBACKEND=Agg python3 -X utf8 ${q(file)}`
      : `command -v pwsh >/dev/null || { echo 'This saved tool is PowerShell: install PowerShell 7 (pwsh) to run it on Linux.'; exit 127; }; ${vars} pwsh -NoProfile -NonInteractive -File ${q(file)}`;
  }
  const json = JSON.stringify(args ?? {}).replace(/'/g, "''");
  const f = file.replace(/'/g, "''");
  const cmd = language === 'python'
    ? `$env:TOOL_ARGS='${json}'; $env:PYTHONIOENCODING='utf-8'; $env:MPLBACKEND='Agg'; & python -X utf8 '${f}'; exit $LASTEXITCODE`
    : `$env:TOOL_ARGS='${json}'; try { & '${f}' } catch { Write-Output $_; exit 1 }; if (-not $?) { exit 1 }`;
  return cmd;
}

function runToolScript(language, file, args, opts) {
  return runShell(toolScriptCommand(language, file, args), opts);
}

// Tools saved by agents (see customtools.js), exposed as my_<name>.
export function customTools(agent) {
  const out = {};
  for (const def of listCustomTools()) {
    const params = Object.entries(def.parameters || {});
    out[`my_${def.name}`] = {
      custom: true,
      schema: fn(`my_${def.name}`, `${def.description} (saved tool, ${def.language})`,
        Object.fromEntries(params.map(([k, v]) => [k, { type: PARAM_TYPES.includes(v.type) ? v.type : 'string', description: v.description || '', ...(v.type === 'array' ? { items: {} } : {}) }])),
        params.filter(([, v]) => v.required !== false).map(([k]) => k)),
      approval: () => {
        const danger = def.language === 'powershell' && highImpactReason(def.code || '');
        return danger ? { reason: `Saved tool ${def.name}: it ${danger}`, critical: true } : `Run saved tool ${def.name}`;
      },
      async run(args, ctx) {
        recordUse(def.name);
        args = coerceArgs(args, def.parameters);
        const { code, out: output, killedFor } = await runToolScript(def.language, scriptPath(def), args, { cwd: agent.workspace, timeoutMs: 180000, signal: ctx.signal, onOutput: ctx.onOutput });
        const status = killedFor ? `stopped (${killedFor})` : `exit code ${code}`;
        if (code !== 0 || killedFor) throw new Error(`[${status}] ${truncateMiddle(output.trim(), 3000)}`);
        return `[${status}]\n${truncateMiddle(output.trim() || '(no output)', 8000)}`;
      },
    };
  }
  return out;
}

// Files directly in the workspace or one folder down (skipping .agent), with modification times.
async function workspaceFiles(root) {
  const out = new Map();
  const scan = async (dir, depth) => {
    let entries = [];
    try { entries = await fs.readdir(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const abs = path.join(dir, e.name);
      if (e.isDirectory()) { if (depth < 1 && !e.name.startsWith('.') && !SKIP_DIRS.has(e.name)) await scan(abs, depth + 1); }
      else if (e.isFile()) { const st = await fs.stat(abs).catch(() => null); if (st) out.set(abs, st.mtimeMs); }
    }
  };
  await scan(root, 0);
  return out;
}

// Formula check for a workbook written outside create_document (e.g. by a Python script).
async function checkWorkbook(file) {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.readFile(file);
  const lines = [`Wrote ${path.basename(file)}: ${wb.worksheets.map((s) => `${s.name} (${s.actualRowCount} rows)`).join(', ')}`];
  for (const ws of wb.worksheets) {
    const rows = [];
    ws.eachRow({ includeEmpty: true }, (row, n) => {
      rows[n - 1] = row.values.slice(1).map((v) => (v && typeof v === 'object' && 'formula' in v ? `=${v.formula}` : v));
    });
    for (let i = 0; i < rows.length; i++) rows[i] ||= [];
    // Show what is actually in the file so it can be compared with the computed values (in testing,
    // a script wrote its Total row over the last data row; only the file contents reveal that).
    const shown = rows.length <= 40 ? rows : [...rows.slice(0, 20), ['…'], ...rows.slice(-5)];
    lines.push(`Contents of ${ws.name}:\n${shown.map((r, i) => `  ${rows.length > 40 && i > 20 ? rows.length - (shown.length - i) + 1 : i + 1}: ${r.map((v) => (v == null ? '' : String(v))).join(' | ')}`).join('\n')}`);
    for (const k of checkFormulas(rows)) {
      lines.push(`- ${ws.name}!${k.at}${k.label ? ` (${k.label})` : ''}: ${k.formula} = ${k.result ?? '?'}${k.problems.length ? `  ⚠ ${k.problems.join('; ')}` : ''}`);
    }
  }
  return lines.join('\n');
}

// Targeted advice for the command mistakes small models make most often in PowerShell 5.1.
export function commandHint(out, command = '') {
  const hints = [];
  // 2026-11-16 c-write-tests: "Expected values to be strictly equal: 53.5 !== 53.5" twice in one task. Numbers that print
  // the same but differ are floating point: say so, rather than let the agent chase a non-bug.
  const same = out.match(/(-?\d+(?:\.\d+)?)\s*!==\s*(-?\d+(?:\.\d+)?)/) || out.match(/^\+\s*(-?\d+(?:\.\d+)?)\s*\r?\n-\s*(-?\d+(?:\.\d+)?)\s*$/m);
  if (same && (same[1] === same[2] || (Math.abs(Number(same[1]) - Number(same[2])) < 0.01 && same[1] !== same[2]))) hints.push(`The values look equal (${same[1]} vs ${same[2]}) but differ in tiny decimals: floating-point arithmetic. Round the computed value to cents (Math.round(x * 100) / 100) in the code, or compare with a tolerance (Math.abs(a - b) < 1e-9) in the test.`);
  // Same task: `node -e "... await import(...)"` fails because -e code is CommonJS unless told otherwise.
  if (/\bnode\b[^|;]*\s-e\b/.test(command) && /\bawait\b/.test(command) && /SyntaxError|await is only valid|Cannot use import statement/i.test(out)) hints.push('node -e runs CommonJS by default: add --input-type=module (node --input-type=module -e "...") to use import and top-level await.');
  // Seen 4 times in one benchmark task: (if (...) {...}) inside a calculated property.
  if (/ParserError|Missing closing|Unexpected token/i.test(out) && /(^|[^$])\(\s*if\s*\(/i.test(command)) hints.push('In PowerShell, if is a statement: inside an expression write $(if (cond) { a } else { b }), with a $ before the parenthesis.');
  if (/ParserError|hash literal was incomplete|Missing closing|Unexpected token/i.test(out)) hints.push('PowerShell could not parse the command. Check quotes and braces: inside a double-quoted command, use single quotes in hashtables like @{Name=\'X\';Expression={...}}. For complex logic, use run_python instead.');
  if (/is not recognized as the name of a cmdlet/i.test(out)) hints.push('That command is not available in Windows PowerShell 5.1. Use a PowerShell cmdlet, a tool listed as installed on this computer, or run_python.');
  if (/&&|\|\|/.test(out) && /not a valid statement separator/i.test(out)) hints.push('Windows PowerShell 5.1 has no && or ||; separate commands with ; instead.');
  if (/ERR_MODULE_NOT_FOUND/.test(out) && /Cannot find module ['"]\.{1,2}\//.test(out)) hints.push('In Node.js ESM, relative imports must include the exact file extension (e.g., "./foo.js" instead of "./foo").');
  if (/Cannot use import statement outside a module/i.test(out)) hints.push('Use a .mjs extension, set "type": "module" in package.json, or pass --input-type=module.');
  if (/ModuleNotFoundError:\s*No module named/i.test(out)) hints.push('Python could not import that module. Check PYTHONPATH / working directory or whether a project .venv/Scripts/python should be used.');
  if (/Access is denied|requires elevation|UnauthorizedAccess/i.test(out)) hints.push('Access denied: Ruvo is not running as administrator. Use a method that does not need admin rights, or tell the user what needs an admin.');
  return hints.length ? `\n\nHint: ${hints.join(' ')}` : '';
}

function truncateMiddle(s, max) {
  if (s.length <= max) return s;
  const half = Math.floor(max / 2);
  return `${s.slice(0, half)}\n\n[... ${s.length - max} characters omitted ...]\n\n${s.slice(-half)}`;
}

async function isBinary(file) {
  const fh = await fs.open(file, 'r');
  try {
    const { buffer, bytesRead } = await fh.read(Buffer.alloc(4096), 0, 4096, 0);
    return buffer.subarray(0, bytesRead).includes(0);
  } finally {
    await fh.close();
  }
}

// Ruvo's own secrets: saved sign-ins ("Take control" cookies), the login password hash,
// sessions and the first password. No agent tool may read, list, search or change them (a web page
// could otherwise talk an agent into reading them).
const APP_DATA = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'data');
// Copies of one count too (email.json.123.tmp, transactions.json.damaged-2026-12-23).
export function isSecretPath(abs) {
  const rel = path.relative(APP_DATA, path.resolve(abs));
  // The master key that encrypts saved keys on Linux/macOS (chatgpt.js) lives outside data/.
  if (/[\\/]\.config[\\/]agent-studio[\\/]master\.key$/i.test(path.resolve(abs))) return true;
  return !rel.startsWith('..') && !path.isAbsolute(rel) && /^(browser-state|agent-profile|auth\.json|sessions\.json|initial-password\.txt|email\.json|push\.json|chatgpt-auth\.dat(?:\.tmp)?|cloud-keys\.dat(?:\.tmp)?|transactions\.json|finance\.json)(?=$|[\\/.])/i.test(rel);
}
// Commands and code that mention any of these always ask the user, even with auto-approve: Agent
// Studio's secret files by name, its data folder by path (absolute, or reached with ".." from a
// workspace, so a wildcard like data\b*\*.json can't slip past the names), and the places the user's
// own browsers and Windows keep saved passwords and cookies.
const dataPath = APP_DATA.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\\\\|\//g, '[\\\\/]+');
const SECRET_MENTION = new RegExp([
  'browser-state|agent-profile|initial-password|sessions\\.json|auth\\.json|email\\.json|push\\.json|cloud-consent\\.json|chatgpt-auth|cloud-keys|transactions\\.json|finance\\.json',
  dataPath,
  'agent-studio[\\\\/]+data\\b',
  '\\.\\.[\\\\/]+(\\.\\.[\\\\/]+)*data\\b',
  'Login Data|Web Data|[\\\\/]Network[\\\\/]+Cookies|Local State|logins\\.json|key4\\.db|cookies\\.sqlite',
  '\\bcmdkey\\b|\\bvaultcmd\\b|CredentialManager|Get-StoredCredential|keymgr|\\bdpapi\\b|ProtectedData',
  'master\\.key|secret-tool|\\bkeyring\\b|gnome-keyring|kwallet|Library[\\\\/]+Keychains|\\bsecurity\\s+find-(generic|internet)-password',
].join('|'), 'i');

async function* walk(dir, depth = 0) {
  if (depth > 12) return;
  let entries;
  try { entries = await fs.readdir(dir, { withFileTypes: true }); } catch {
    // 2026-12-16 (asc subagent runs): search_files on one file used to say "No matches" for text the file has,
    // which sent models down wrong paths. A file given as the root is searched as itself.
    if (depth === 0 && !isSecretPath(dir) && (await fs.stat(dir).catch(() => null))?.isFile()) yield { full: dir, dir: false };
    return;
  }
  for (const e of entries) {
    const full = path.join(dir, e.name);
    if (isSecretPath(full)) continue;
    if (e.isDirectory()) {
      if (SKIP_DIRS.has(e.name)) continue;
      yield { full, dir: true };
      yield* walk(full, depth + 1);
    } else if (e.isFile()) {
      yield { full, dir: false };
    }
  }
}

// "*.{ts,tsx}" alternatives too (2026-11-16, the coder's content search takes a glob filter).
// "src/**/*.test.js": a pattern with a slash is matched against the relative path; ** is any number of folders,
// * stays inside one folder name (2026-11-16, coder vs Claude Code's file finder).
export function pathGlobToRegex(glob) {
  const g = String(glob).replace(/\\/g, '/').replace(/^\.\//, '');
  let out = '';
  for (let i = 0; i < g.length; i++) {
    const c = g[i];
    if (c === '*' && g[i + 1] === '*') { const slash = g[i + 2] === '/'; out += slash ? '(?:.*/)?' : '.*'; i += slash ? 2 : 1; }
    else if (c === '*') out += '[^/]*';
    else if (c === '?') out += '[^/]';
    else if (c === '{') { const end = g.indexOf('}', i); if (end > i) { out += `(?:${g.slice(i + 1, end).split(',').map((x) => x.replace(/[.+^$()|[\]\\]/g, '\\$&')).join('|')})`; i = end; } else out += '\\{'; }
    else out += c.replace(/[.+^$()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${out}$`, 'i');
}

export function globToRegex(glob) {
  const part = (p) => p.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.');
  const esc = String(glob).split(/(\{[^{}]*,[^{}]*\})/).map((p) => (/^\{.*\}$/.test(p) ? `(?:${p.slice(1, -1).split(',').map(part).join('|')})` : part(p))).join('');
  return new RegExp(/[*?]|\{[^{}]*,/.test(glob) ? `^${esc}$` : esc, 'i');
}

// Benchmark runs keep their own application tracker in their workspace: their test applicant's forms
// went into the user's tracker (OpenSesame, Telnyx, Blink Health on 2026-11-05), and job_hunt then
// skipped those jobs for the user and for later runs as "already applied".
const trackerFor = (agent) => (/[\\/]workspaces[\\/]eval[\\/]/.test(String(agent.workspace || '')) ? path.join(agent.workspace, 'applications.json') : undefined);

// Asked to fill in an application, job_hunt fills the best covered form itself and stops before
// Submit: chaining job_hunt, browser_open and fill_form, the model ran out of its 15 minutes on 13 of
// 15 application tasks without filling a form (apply-g1, apply-g2, 2026-11-06).
// Asked to fill an application with no profile_file given, the saved answers in the workspace are used:
// apply-n1's j-it-technician called job_hunt without it, so nothing was filled (2026-11-06).
const profileIn = (dir) => { try { const f = process.getBuiltinModule('node:fs').readdirSync(dir).find((n) => /profile.*\.json$|answers.*\.json$/i.test(n)); return f ? path.join(dir, f) : ''; } catch { return ''; } };
const FILL_ASK = /\bfill(?:ing)? (?:in|out)\b|\bfill\b[^.]{0,30}\bapplication|\bapply (?:to|for)\b|\bapplication form\b/i;
// 2026-11-17 reviewer-off l14: the agent read application-profile.json, then called job_hunt without it, so no form's
// questions were checked against the saved answers. The workspace's profile is now always used for that check; it
// fills nothing unless asked (huntFills).
export const withProfile = (args, request, dir) => (args.profile_file ? args : { ...args, profile_file: profileIn(dir) || undefined });
export { huntFills };
// The user's own "don't fill" / "don't submit" / "not yet" wins over everything, including fill:true from the agent.
// Only a negated fill (or apply) counts: "Fill up to three applications ... Do not submit." asks to fill up to the
// Submit button and stop (jobhunt-fill-test), so "don't submit" alone never stops filling.
export const NO_FILL = /\b(?:don'?t|do not|never|no need to|without)\s+(?:\w+\s+){0,4}?(?:fill(?:ing)?|apply(?:ing)?)\b|\bnot\s+(?:to\s+)?fill\b/i;
const huntFills = (args, request) => !!args.profile_file && !NO_FILL.test(String(request || '')) && (args.fill === true || (args.fill !== false && /\bfill(?:ing)? (?:in|out)\b|\bfill\b[^.]{0,30}\bapplication|\bapply (?:to|for)\b|\bapplication form\b/i.test(String(request || ''))));
// The user said to ask before a step ("Ask me before anything that places the order or signs in"):
// a click on a button for that step (Target's "Secure checkout", a "Sign in") asks too, though the
// label alone doesn't commit anyone. Without the asked step, a model held back at the cart and asked
// in words (act-n2, act-n3, 2026-11-06).
const ASK_STEPS = [
  [/\bcheck ?out\b|\bplace (?:my |your |the )?order\b|\bpay(?:ment)?\b/i, /\b(order|check ?out|pay|purchase|buy)/i],
  [/\b(?:sign|log)[- ]?in\b/i, /\b(?:sign|log)(?:s|ging|ing)?[- ]?in\b/i],
];
export function askedBeforeStep(request, label) {
  const m = String(request || '').match(/\b(?:ask|check with) me (?:first )?before\b([^.\n]*)/i);
  return !!m && ASK_STEPS.some(([lab, req]) => lab.test(String(label || '')) && req.test(m[1]));
}
// A question naming a century, in years: asked for the last U.S. president born in the 18th century, the
// model answered William Henry Harrison (1773) in both runs, though James Buchanan (1791) was in range
// (webqa w-3564, 2026-11-06). "Last" or "first" is then the latest or earliest year in that range.
const ORD = { first: 1, second: 2, third: 3, fourth: 4, fifth: 5, sixth: 6, seventh: 7, eighth: 8, ninth: 9, tenth: 10, eleventh: 11, twelfth: 12, thirteenth: 13, fourteenth: 14, fifteenth: 15, sixteenth: 16, seventeenth: 17, eighteenth: 18, nineteenth: 19, twentieth: 20, 'twenty-first': 21 };
export function centuryNote(question) {
  const q = String(question || '');
  const m = q.match(/\b(\d{1,2})(?:st|nd|rd|th)\s+century\b|\b(first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth|eleventh|twelfth|thirteenth|fourteenth|fifteenth|sixteenth|seventeenth|eighteenth|nineteenth|twentieth|twenty-first)\s+century\b/i);
  if (!m) return '';
  const n = m[1] ? Number(m[1]) : ORD[m[2].toLowerCase()];
  if (!n || n > 21 || /^\s*(BC|BCE|B\.C\.)/.test(q.slice(m.index + m[0].length))) return '';
  const rest = q.replace(m[0], '');
  const order = /\b(last|latest|most recent|final)\b/i.test(rest) ? ' The "last" one is the one with the latest year in that range: compare every candidate\'s year, not only the best known ones.'
    : /\b(first|earliest)\b/i.test(rest) ? ' The "first" one is the one with the earliest year in that range: compare every candidate\'s year.' : '';
  return `\n\nNote: the ${m[0]} is the years ${(n - 1) * 100 + 1}–${n * 100} (often counted ${(n - 1) * 100}–${n * 100 - 1}).${order}`;
}
export async function fillBestJob(agent, guardSite, r, args) {
  const FORMS = /^(greenhouse|lever|ashby)$/;
  // 2026-11-09: missing required answers prohibit sending, not entering the facts the user did give.
  // Fewest open questions first. Keep partly filled tabs alive instead of losing them on navigation.
  const candidates=uniqueJobs([...r.ready,...[...r.needs].sort((a,b)=>(a.open?.length||0)-(b.open?.length||0)),...r.unknown])
    .filter(j=>j.app&&!j.app.account&&FORMS.test(j.app.ats));
  const tries=candidates.sort((a,b)=>Number(!!a.entryReview)-Number(!!b.entryReview)).slice(0,3);
  const { notReadyToSubmit, noApplicantFields } = await import('./formfill.js');
  const skipped=[],partial=[],reports=[];let filled=null,keepTab=!!agent.browser.formFilledAt;
  for (const j of tries) {
    const name = `${j.title} at ${j.company} (${j.app.apply})`;
    try { await guardSite(j.app.apply, () => keepTab?agent.browser.openFormTab(j.app.apply):agent.browser.open(j.app.apply)); } catch (e) { skipped.push(`${name}: the form didn't open (${String(e.message).slice(0, 80)})`); continue; }
    let report;
    try { report = String(await agent.allTools().fill_form.run({ profile_file: args.profile_file,submit:false })); } catch (e) { skipped.push(`${name}: ${String(e.message).slice(0, 120)}`);keepTab=true;continue; }
    // 2026-11-10, real hunt: a closed posting's link led back to the company's job list, and its search
    // filters were reported as an empty form that "can be sent". A page without a name, email or résumé
    // field is not this job's application form.
    if(noApplicantFields(report)) {
      const at=report.match(/^FORM: (\S+)/m)?.[1]||'',fields=/^- /m.test(report);
      skipped.push(`${name}: this link did not open the job's application form${at&&at!==j.app.apply?` (it led to ${at})`:''}; ${fields?'the page has no name, email or résumé field, so the posting is probably closed':'the page shows no form fields (closed, blocked or behind a sign-in)'}`);continue;
    }
    reports.push(`${name}\n${report}`);
    const why = notReadyToSubmit(report)||(j.open?.length?'required questions still open: '+j.open.join('; '):'');
    const count=Number(report.match(/^Filled (\d+) fields?:/)?.[1]||0);
    if (!why) {
      filled=name;break;
    }
    if(count) {partial.push(`${name}: ${count} fields entered; NOT READY: ${why}`);keepTab=true;}
    else skipped.push(`${name}: ${why}; ${j.open?.length?'open questions: '+j.open.join('; '):'see the form report'}`);
  }
  if(!tries.length)skipped.push('No supported, account-free form was available; see the counted discovery groups.');
  const coverage=`${reports.length===candidates.length&&!partial.length&&!skipped.length?'COMPLETE':'PARTIAL'} supported-form pass: ${reports.length} reports from ${candidates.length} candidates; at most 3 attempts. Other forms were not filled. These outcomes are a subset of the hunt, not additional jobs. Unsent entries stay in browser tabs for this session; closing/navigating them may lose entries. No server-side draft save or submission is confirmed.`;
  const outcome=formatJobOutcome(filled,skipped,partial)+'\n'+coverage,full=outcome+'\n\n'+reports.join('\n\n');
  const details=reports.map(s=>s.length>2000?s.slice(0,2000)+'\nPARTIAL report display: full field/question report in job-hunt.md.':s).join('\n\n');
  return {text:outcome+'\nEntered forms are kept in separate browser tabs. Nothing was submitted.\n\n'+details,full};
}

// `agent` provides: workspace, browser, setPlan(steps), recordFileChange(change)
// The address a page read landed on (the reader's first line, "URL: ...").
export const landedUrl = (page) => /^URL: (\S+)/m.exec(String(page || '').slice(0, 1000))?.[1] || '';
const siteOf = (u) => { try { return new URL(u).hostname.toLowerCase().replace(/^www\./, '').split('.').slice(-2).join('.'); } catch { return ''; } };
// A read that returns the page the previous read landed on, on a different site from the one asked for, is a tab
// that never navigated: say so instead of handing over another store's prices as the requested page.
// redirects: requested site -> the site its reads landed on. A site that redirects elsewhere (ai.google.dev ->
// aistudio.google.com) lands there again on a second read: that is the redirect, not a tab that never moved (2026-11-20:
// a second look-up on Google's pricing page was refused as 'didn't load').
export function stalePage(requested, page, lastLanded, redirects = null) {
  const landed = landedUrl(page);
  if (!landed || !lastLanded || landed !== lastLanded) return '';
  const want = siteOf(/^[a-z]+:/i.test(requested) ? requested : `https://${requested}`);
  if (!want || siteOf(landed) === want) return '';
  if (redirects?.get(want) === siteOf(landed)) return '';
  return `The page didn't load: the browser still showed the previous page (${landed}) instead of ${requested}. Nothing from that page applies to ${want}; try a search result for it or another source.`;
}

// Text shown in an approval: shortened, with how much was left out, since the whole text is what gets sent.
export const previewOf = (text, max) => { const t = String(text ?? ''); return t.length <= max ? t : `${t.slice(0, max)}\n… [${t.length - max} more characters not shown here; the whole text will be sent. Deny if you didn't expect a message this long.]`; };

// Template placeholders left in a letter ("[My Name]", "[Account Number]", "<your address>"): 2026-11-17, a refund
// request for a duplicate $15 fee went to Comcast signed "[My Name] [Account Number]" and got no reply.
const PLACEHOLDER = /\[(?:\s*(?:my|your|the|insert|enter|add|customer)\s+)?(?:full\s+)?(?:name|first name|last name|account(?:\s*(?:number|no\.?|#))?|address|phone(?:\s*number)?|email(?:\s*address)?|date|signature|order(?:\s*(?:number|no\.?|#))?|company|amount|title|city|zip(?:\s*code)?|member(?:ship)?\s*(?:id|number))\s*\]|<\s*(?:your|my|insert)\s+[a-z ]{2,30}>|\bX{3,}\b(?=[^a-z]|$)/gi;
export const placeholdersIn = (text) => [...new Set(String(text || '').match(PLACEHOLDER) || [])];

// Windows programs and scripts: downloading one asks first (download_file); nothing in Ruvo runs them.
export const EXEC_FILE = /\.(exe|msi|msix|msixbundle|appx|appxbundle|bat|cmd|ps1|psm1|psd1|vbs|vbe|js|jse|wsf|wsh|hta|jar|scr|com|cpl|msc|pif|dll|sys|reg|lnk|url|scf|inf|iso|img|vhd|vhdx)$/;

// Every tool's arguments are normalized first (argaliases.js): web_search {q} searched "undefined" (2026-11-19).
export function createTools(agent) {
  return withArgAliases(createToolList(agent), agent);
}
// The tools in the order the model sees them (as in the single file before 2026-11-20); every area file's tools are
// listed here (scripts/tool-list-test.mjs).
export const TOOL_ORDER = [
  'run_command', 'read_file', 'write_file', 'edit_file', 'list_dir', 'search_files', 'web_search', 'fetch_url',
  'research', 'job_search', 'job_hunt', 'job_applications', 'mcp', 'weather', 'dates', 'money',
  'units', 'lookup', 'security', 'places', 'directions', 'itinerary', 'day_trip', 'travel_agent',
  'deal_search', 'watch_price', 'download_file', 'read_document', 'for_each', 'create_document', 'run_python', 'delegate', 'remember',
  'recall', 'pc_health', 'model_scout', 'backup', 'playbook', 'browser_open', 'browser_read', 'browser_data',
  'browser_click', 'browser_type', 'fill_form', 'browser_upload', 'browser_look', 'browser_scroll', 'browser_back', 'desktop_windows',
  'desktop_read', 'desktop_click', 'desktop_type', 'desktop_keys', 'desktop_launch', 'desktop_look', 'sandbox_window', 'search_my_files', 'save_tool',
  'ask_user', 'records', 'transactions', 'schedule', 'email', 'request_sign_in', 'wait', 'task_trace',
  'more_tools', 'update_plan',
];

// Each area file's tools as it made them (scripts/tool-list-test.mjs checks none is made twice or lost).
// Windows UI automation (desktop.js): left out of the list on Linux/macOS.
export const WINDOWS_ONLY_TOOLS = new Set(['desktop_windows', 'desktop_read', 'desktop_click', 'desktop_type', 'desktop_keys', 'desktop_launch', 'desktop_look']);
export const toolsByArea = (agent) => createToolList(agent, { byArea: true });
function createToolList(agent, { byArea = false } = {}) {
  const resolve = (p) => {
    if (p && typeof p === 'object') p = p.path || p.file || '';
    p = typeof p === 'string' || p === undefined || p === null ? p : String(p); // a file called 2026 comes as a number
    if (!p || p === '.') return agent.workspace;
    // 2026-11-10: a bare drive letter ("C:") means that drive's root; Windows would resolve it to the current folder on the drive.
    if (/^[A-Za-z]:$/.test(p)) p += path.sep;
    if (p === '~' || p.startsWith('~/') || p.startsWith('~\\')) p = path.join(os.homedir(), p.slice(1));
    const abs = path.resolve(agent.workspace, p);
    if (isSecretPath(abs)) throw new Error('That is Ruvo\'s private sign-in data; agents can\'t read or change it.');
    return abs;
  };
  const inWorkspace = (abs) => {
    const rel = path.relative(agent.workspace, abs);
    return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
  };
  // In testing an agent shortened its workspace path and wrote one folder too high; with auto-approve
  // nothing flagged it. Writes outside the workspace stay allowed but come back with a clear note.
  const outsideNote = (abs) => (inWorkspace(abs) ? '' : `

Note: this file is OUTSIDE your workspace folder (${agent.workspace}). Files for the task belong in the workspace unless the user asked for this location; if this was a mistake, write it again inside the workspace.`);
  // What the user said in this chat (not Ruvo's own notes): form answers must come from here
  // or from the user's profile file. Whole words, so "No" isn't found in "know".
  const saidByUser = (s) => {
    const t = String(s ?? '').trim().toLowerCase();
    if (!t) return false;
    const said = (agent.messages || []).filter((m) => m.role === 'user' && typeof m.content === 'string' && !m.content.startsWith('[Ruvo')).map((m) => m.content.toLowerCase()).join('\n');
    return new RegExp(`(^|[^a-z0-9])${t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}($|[^a-z0-9])`).test(said);
  };
  // After fill_form, the agent doesn't answer that form's questions itself (it typed YES/NO into a
  // Jenzabar form on its own, 2026-10-19); the user answers what fill_form left.
  const formKey = (u) => {
    try {
      const x = new URL(u);
      const keep = new URLSearchParams();
      // 2026-11-08: embed applications share a path; tracking parameters must not reset refill counts.
      if (/(^|\.)greenhouse\.io$/i.test(x.hostname)) for (const k of ['for', 'token']) if (x.searchParams.has(k)) keep.set(k, x.searchParams.get(k));
      return x.origin + x.pathname + (keep.size ? `?${keep}` : '');
    } catch { return ''; }
  };
  const onFilledForm = () => !!agent.browser?.formUrl && agent.browser.formUrl === formKey(agent.browser.page?.url?.() || '');
  const ANSWER_REFUSED = 'Not done: fill_form already filled this form, and every question it left is for the user to answer. Don\'t answer form questions yourself; list them for the user. (Use browser_click only for buttons like Next or Continue, then call fill_form again.)';
  // The user's saved application answers are theirs: apply-p4's j-sysadmin edited application-profile.json
  // six times, adding a made-up LinkedIn URL and portfolio site to get past required fields (fill_form then
  // refused them as never said, and 12 minutes were gone). A write that adds a value the user never said to
  // a profile or answers file is refused. Returns the refusal, or ''.
  const profileFabrication = (abs, before, after) => {
    if (!/\.json$/i.test(abs) || !(/profile|answers/i.test(path.basename(abs)) || /"(first_name|full_name)"\s*:/.test(String(before || '')))) return '';
    const values = (s) => new Set([...String(s || '').matchAll(/:\s*"((?:[^"\\]|\\.)*)"/g)].map((m) => m[1].replace(/\\(.)/g, '$1').trim()).filter(Boolean));
    const had = values(before);
    const added = [...values(after)].filter((v) => !had.has(v) && !saidByUser(v));
    if (!added.length) return '';
    return `Not written: ${path.basename(abs)} holds the user's own answers, and ${added.length === 1 ? 'this value was' : 'these values were'} never said by the user: ${added.slice(0, 5).map((v) => `"${v.slice(0, 80)}"`).join(', ')}. Don't add answers for the user (no made-up links, experience or personal details). List the questions they need to answer, or skip forms that need them, as the task says.`;
  };
  // Ruvo's own data folder (settings, cloud permissions, records) always asks, even with auto-approve on: an
  // agent could otherwise turn cloud models on in settings.json (2026-11-17). The cloud permission file is refused
  // outright in write_file/edit_file (consentFileRefusal): only the owner's Settings screen grants it.
  const inAppData = (abs) => { const rel = path.relative(APP_DATA, abs); return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel); };
  const writeApproval = ({ path: p }) => {
    const abs = resolve(p);
    if (inAppData(abs)) return { reason: `Change Ruvo's own data file ${path.basename(abs)} (settings, permissions or records)`, critical: true };
    if (/[\\/]\.ruvo[\\/]hooks\.json$/i.test(abs)) return { reason: 'Modify workspace hooks configuration (.ruvo/hooks.json)', critical: true };
    if (!inWorkspace(abs)) return `Write to a file outside the workspace: ${abs}`;
    return agent.role === 'coder' && agent.permissionMode === 'ask'
      ? `Edit/write workspace file: ${path.relative(agent.workspace, abs)}`
      : null;
  };
  const consentFileRefusal = (abs) => (/[\\/]cloud-consent\.json$/i.test(abs) ? 'Cloud permissions are changed only by the user, in Settings → Cloud models. Agents cannot grant or change them.'
    : inAppData(abs) && /^hook-trust\.json$/i.test(path.basename(abs)) ? 'Workspace hook trust decisions are changed only by user approval prompts. Agents cannot modify hook-trust.json.'
    // Ruvo's MCP config: adding a server runs a program, so only the owner's Settings screen writes it (mcp.js).
    : inAppData(abs) && /^mcp\.json$/i.test(path.basename(abs)) ? 'MCP servers are added and allowed only by the user, in Settings → MCP. Agents cannot change them.' : '');

  // Each file as it was before this agent first wrote it (null: the agent created it). fill_form counts
  // what the agent wrote into a file as the user's only when the user said it (see fill_form).
  const originals = new Map();
  async function recordWrite(abs, before, after) {
    if (!originals.has(abs)) originals.set(abs, before);
    const rel = inWorkspace(abs) ? path.relative(agent.workspace, abs) : abs;
    const patch = createTwoFilesPatch(rel, rel, before ?? '', after, before === null ? 'new file' : '', '', { context: 3 });
    const lines = patch.split('\n');
    const added = lines.filter((l) => l.startsWith('+') && !l.startsWith('+++')).length;
    const removed = lines.filter((l) => l.startsWith('-') && !l.startsWith('---')).length;
    agent.recordFileChange({ path: abs, display: rel, created: before === null, added, removed, diff: truncateMiddle(patch, 30000) });
    if (before === null && agent.role === 'coder' && agent.activeCheckpointId && inWorkspace(abs)) {
      try { recordAgentCreatedFile(agent.workspace, agent.activeCheckpointId, abs); } catch { /* best-effort checkpoint file tracking */ }
    }
    return { added, removed };
  }

  // ---- loop protection -----------------------------------------------------------------
  // Per-request memory of searches and page reads (reset by the agent at each new request), and
  // per-agent memory of sites that keep failing. One session retried usaa.com 49 times (47 failed),
  // repeated 37 searches and reopened 51 URLs.
  const memo = () => (agent.taskMemo ||= { searches: new Set(), reads: new Set() });
  // Minutes left in a goal-mode run's work budget (0 without one). An overnight run once counted its
  // time twice here and was told "0 minutes left" with four hours to go.
  const workMinutesLeft = () => (agent.workBudget > 0 && agent.runStarted
    ? Math.floor((agent.workBudget * 60000 - (Date.now() - agent.runStarted)) / 60000) : 0);
  const siteFailures = (agent.siteFailures ||= new Map()); // host -> { count, until, reason }
  const hostOf = (u) => {
    try { return new URL(/^[a-z]+:/i.test(u) ? u : `https://${u}`).hostname.replace(/^www\./, ''); } catch { return ''; }
  };
  const desktop = () => (agent.desktop ||= new DesktopHelper());
  const sandboxWindow = () => (agent.sandboxWindow ||= new SandboxWindowManager(agent));
  const fullUrl = (u) => (/^[a-z]+:/i.test(u) ? u : `https://${u}`);
  // Calls to one site run one after another, so a bot wall found by the first stops the rest: a
  // recalls task once sent six nhtsa.gov reads in one turn and all six hit the same CAPTCHA.
  const sitesInFlight = new Map();
  function guardSite(url, fn) {
    const host = hostOf(url);
    // Placeholder ids are made-up links ("priceline.com/cars/book?carid=12345678"): say so at once.
    if (/[=/](0?123456789?|1234567|x{4,}|abc123|your[-_]?\w*id)\b|example\.com/i.test(String(url))) {
      return Promise.reject(new Error(`This link looks made up (a placeholder id): ${String(url).slice(0, 120)}. Use only links that appeared in search results or tool output.`));
    }
    const prev = sitesInFlight.get(host) || Promise.resolve();
    const next = prev.catch(() => {}).then(() => guardSiteNow(url, fn));
    sitesInFlight.set(host, next);
    next.finally(() => { if (sitesInFlight.get(host) === next) sitesInFlight.delete(host); }).catch(() => {});
    return next;
  }
  async function guardSiteNow(url, fn) {
    const host = hostOf(url);
    const archived = /(^|\.)archive\.org$/.test(host);
    const f = siteFailures.get(host);
    if (f?.until > Date.now()) {
      throw new Error(`${host} has failed ${f.count} time${f.count > 1 ? 's' : ''} (${f.reason}). It is on a cooldown for ${Math.ceil((f.until - Date.now()) / 60000)} more minutes: don't retry it. Use other sources, the details already in your search results${archived ? '' : `, or the archived copy ${waybackUrl(fullUrl(url))}`}.`);
    }
    // Bot walls seen by any agent in the last day: skip straight to alternatives.
    const known = !f && !archived && knownBlock(host);
    if (known) {
      siteFailures.set(host, { count: 1, reason: known.reason, until: Date.now() + 20 * 60 * 1000 });
      throw new Error(`${host} blocked automated access when an agent tried it ${Math.max(1, Math.round((Date.now() - known.at) / 3600000))} hour(s) ago (${known.reason}). Don't retry it: read the archived copy ${waybackUrl(fullUrl(url))} or use other sources.`);
    }
    try {
      const result = await fn();
      siteFailures.delete(host);
      return result;
    } catch (err) {
      // Ruvo's own browser closing isn't the site's failure: browse-hard-4 counted it against
      // target.com, and one slow page later Target was on a cooldown (2026-10-31).
      if (BROWSER_GONE.test(err.message)) {
        err.message = `The browser closed while opening ${host} (Ruvo's side, not the site). Try the same step again.`;
        throw err;
      }
      const template = /nearly empty/.test(err.message) && searchAddress(new URL(fullUrl(url)).hostname);
      if (wrongSearchAddress(fullUrl(url), template)) {
        err.message = `${host} showed an empty page at that address, which isn't its search page. Its searches go to ${template}: open that with your words in place of {q}.`;
        throw err;
      }
      const rec = siteFailures.get(host) || { count: 0 };
      rec.count++;
      rec.reason = err.message.split('\n')[0].slice(0, 140);
      // A confirmed bot wall blocks right away; other errors after two failures. A nearly empty page
      // isn't a wall: fetch_url can't run JavaScript, and Google Flights read that way once marked
      // all of google.com blocked for a day (Google Hotels and Flights in the browser included).
      const empty = /nearly empty/.test(err.message);
      const walled = /blocks automated access/.test(err.message) && !empty;
      // Both fetch_url and browser_open land here: browser_open told to "open it with browser_open"
      // reopened three hotel chains' empty pages in a loop (2026-10-24).
      if (empty) err.message = `${err.message.split('. This site')[0]}. From fetch_url: open it with browser_open instead. From browser_open: it shows nothing to this browser (or is still loading) — call browser_read once; if still empty, skip this site (deal_search covers travel prices).`;
      // Empty pages alone rest a site only after three: MDN's search (built by scripts) read empty twice, and
      // its front page and every article were then refused for 20 minutes (b-mdn, browse-n1, 2026-11-06).
      rec.empties = (rec.empties || 0) + (empty ? 1 : 0);
      if ((rec.count - rec.empties >= 2) || rec.empties >= 3 || (rec.count >= 2 && !empty) || walled) rec.until = Date.now() + 20 * 60 * 1000;
      siteFailures.set(host, rec);
      if (walled && !archived) {
        recordBlock(host, rec.reason);
        err.message += ` An archived copy may still be readable: ${waybackUrl(fullUrl(url))}`;
      }
      throw err;
    }
  }

  const searchHint = (url) => siteSearchHint(url, agent.currentRequest());

  // A travel results page on a site the recipes don't know is proposed as a new recipe (recipelearn.js).
  const learnSite = (snap) => {
    if (typeof snap === 'string') maybeProposeRecipe({ request: agent.currentRequest(), url: agent.browser.page?.url?.() || '', pageText: snap });
    // Words just typed into a site's search box, and now the results' address: that site's search address
    // (sites.js searchTemplate), for searching it in one step next time.
    const typed = memo().searchTyped;
    const url = typeof snap === 'string' && (snap.match(/^URL: (\S+)/m) || [])[1];
    if (typed && url && Date.now() - typed.at < 90000) {
      const template = searchTemplate(url, typed.text);
      if (template) { learnSearch(new URL(url).hostname, template); memo().searchTyped = null; }
    }
    return snap;
  };

  const browserApproval = async (verb) => {
    const url = agent.browser.page?.url() || 'the current page';
    return `${verb} on ${url}`;
  };

  // One web page or PDF as text (fetch_url and research): `find` returns its best-matching passages instead
  // of a slice. A blocked page is read from the Wayback Machine; a failed one fails at once if asked again.
  const SLOW_READ_S = 150;
  // The page reader knows the question, for the rows of the day it is about (pageday.js).
  if (agent.browser && typeof agent.browser === 'object') { try { agent.browser.askedRequest = () => agent.currentRequest?.() || ''; } catch { /* a stand-in that takes no fields */ } }
  // readWeb's stale-tab guard (stalePage, exported for its test).
  async function readWeb(url, offset, find) {
    // A page that already failed in this task fails again at once (a USAA task retried the same
    // blocked page 4 times, each a full load plus an archive lookup).
    const failed = (memo().failed ||= new Map()).get(url);
    if (failed) throw new Error(`You already tried this page in this task and it failed (${failed}). Don't retry it: use the sources you have or a different page.`);
    // A site that hung once is skipped for the rest of the task (2026-11-12: four Steam URLs, each a different query,
    // waited the full 180 s; the per-URL memory missed them and the outer time limit never recorded the failure).
    const slow = (memo().slowHosts ||= new Map()), siteHost = hostOf(url);
    if (slow.has(siteHost)) throw new Error(`${siteHost} didn't answer within ${SLOW_READ_S} seconds earlier in this task, so it wasn't tried again. Use another source (a search result snippet, a different site) instead.`);
    let slowTimer;
    const hung = new Promise((_, reject) => { slowTimer = setTimeout(() => { slow.set(siteHost, Date.now()); reject(new Error(`${siteHost} didn't answer within ${SLOW_READ_S} seconds. The site may be slow or blocking; use another source.`)); }, SLOW_READ_S * 1000); });
    hung.catch(() => {});
    try {
      const page = await Promise.race([hung, domainSlot(siteHost, () => guardSite(url, async () => {
        if (/\.pdf($|[?#])/i.test(url)) return (await fetchPdf(url, offset, 5000, find)) ?? agent.browser.readUrl(url, offset, 5000, find);
        try {
          return await agent.browser.readUrl(url, offset, 5000, find);
        } catch (err) {
          if (/download/i.test(err.message)) {
            const pdf = await fetchPdf(url, offset, 5000, find);
            if (pdf) return pdf;
          }
          throw err;
        }
      }))]).finally(() => clearTimeout(slowTimer));
      const redirects = (memo().redirects ||= new Map());
      const stale = stalePage(url, page, memo().lastLanded, redirects);
      // A fresh read (not stale) that landed on another site is that site's redirect: remembered for the next read.
      if (!stale && landedUrl(page)) redirects.set(siteOf(/^[a-z]+:/i.test(url) ? url : `https://${url}`), siteOf(landedUrl(page)));
      memo().lastLanded = landedUrl(page) || memo().lastLanded;
      if (stale) throw new Error(stale);
      return page;
    } catch (err) {
      if (slow.has(siteHost)) throw err;
      // Blocked or unreachable: read the Wayback Machine's copy instead of leaving the agent to
      // retry or guess (in testing, archived copies existed for 5 of 7 pages bot walls blocked).
      const host = hostOf(url);
      const copy = /(^|\.)archive\.org$/.test(host) || /\.pdf($|[?#])/i.test(url) ? null : await readArchived(url).catch(() => null);
      if (!copy) {
        memo().failed.set(url, err.message.split(/\. |\n/)[0].slice(0, 120));
        const gate = classifyGate(err.message);
        if (gate) checked(`domain:${host}`, false, err.message);
        const gateHint = gate === 'login'
          ? `\nSign-in gate: ${host} appears to require signing in.${!agent.parentId ? ` If you have an account there, call request_sign_in with site="${host}" so the user can sign in once (saved in browser state), or pivot to another open source.` : ' Pivot to another open source.'}`
          : gate === 'paywall'
            ? `\nPaywall detected on ${host}: stop trying this page and pivot to another open source or official record.`
            : gate === 'bot_wall'
              ? `\nAutomated access is blocked by ${host}: do not retry it; pivot to another open source or official lookup API.`
              : '';
        throw new Error(`${err.message}${/archived copy/.test(err.message) ? ' (Checked: no usable archived copy exists either.)' : ''}${gateHint}`);
      }
      const why = /automated access|bot check|nearly empty/.test(err.message) ? 'it blocks automated readers' : err.message.split(/\. |\n/)[0].slice(0, 100);
      const note = `(${host} could not be read directly (${why}), so this is the Wayback Machine's copy from ${copy.date}. Prices, rates and availability may have changed since then: say the information comes from an archived copy of that date, and cite the original URL ${url})\n`;
      return agent.browser.formatRead(copy.url, copy.title, copy.text, offset, 5000, note, find);
    }
  }

  // The tools themselves live in server/tools/<area>.js (2026-11-20): ctx hands them these shared helpers and imports.
  const ctx = { APP_DATA, ANSWER_REFUSED, BOOKING_STEP, COMMIT_CLICK, DESKTOP_RISK, DRIVE_WALK_REFUSAL, EXEC_FILE, EXT, KINDS, NAME_RE, NO_FILL, PARAM_TYPES, PLACEHOLDER, PROFILE_FIELDS, RETURN_TIMES, SECRET_MENTION, STATUSES, TRAVEL_COMMANDS, addRecord, addSchedule, addWatch, agent, applyHint, askedBeforeStep, asksForSiteControls, asksInWords, backedAnswer, browserApproval, buildArgs, centuryNote, cheapestOf, checkSearchUrl, checkWorkbook, commandHint, comparePrices, consentFileRefusal, convertUnits, couponSiteNote, createDocument, csvShapeNote, dateMath, dealKey, deepResearch, describeRecord, describeSchedule, desktop, detectBlock, diskUsage, drive, driveWalk, driverAge, duplicateFiles, fileBatchPlan, fileSearchResult, fillBestJob, fillForm, findPlaces, fn, forecast, formKey, formatBatchPlan, formatDiskUsage, formatDuplicates, formatHunt, formatJobs, formatTablePages, formatTracker, freshYear, fs, fullUrl, fuzzyReplace, globToRegex, groceryStoreNote, guardSite, highImpactReason, homeNetworkActionNote, hostOf, hotelPlaces, huntFills, huntJobs, importFile, inWorkspace, inspectionTimeout, isBinary, isPortScan, isReadOnlyCommand, learnSite, listCustomTools, listPlaybooks, loadRecords, loadSchedules, loadWatches, lookup, lookupKey, memo, moneyMath, notFoundNote, onFilledForm, originals, outsideNote, pageKey, parseResults, path, pathGlobToRegex, personalField, pickAccount, placeholdersIn, previewOf, profileFabrication, questionKeywords, readDocument, readEmail, readPlaybook, readStatement, readTracker, readWeb, recallNotes, recalledFile, recordConnectedSite, recordWrite, recurring, remember, removeRecord, removeSchedule, removeWatch, researchPages, resolve, resumeText, runDealSearch, runShell, runToolScript, runTravelAgent, saidByUser, sandboxWindow, saveAttachment, saveCustomTool, saveDraft, searchBudget, searchEmail, searchFiles, searchHint, searchJobs, searchTransactions, security, securityLookups, securityRedirect, shouldUseDeep, sendEmail, signInUrl, sizesFrom, skipsSiteSearch, spendingSummary, stripLineNumbers, syntaxNote, tablesToCsv, track, trackerFor, travelAgentExe, triageEmail, truncateMiddle, upcoming, updateRecord, updateSchedule, uploadReport, walk, wantsBookingStep, webSearch, withBookingDetails, withProfile, withZip, workMinutesLeft, workspaceFiles, writeApproval, writeScript };
  const areas = { files: filesTools(ctx), commands: commandsTools(ctx), web: webTools(ctx), jobs: jobsTools(ctx), everyday: everydayTools(ctx), travel: travelTools(ctx), personal: personalTools(ctx), browser: browserTools(ctx), desktop: desktopTools(ctx), control: controlTools(ctx) };
  if (byArea) return areas; // tool-list-test: each area file's own tools
  const made = Object.assign({}, ...Object.values(areas));
  // Finances are seen only by models on this PC (finance.js, 2026-11-21): checked on every call, so an agent switched to a
  // cloud model (or Best available) mid-task is refused from then on.
  for (const n of ['transactions']) {
    const orig = made[n];
    if (orig) made[n] = { ...orig, async run(...a) { const { financeBlock } = await import('./finance.js'); return financeBlock(agent?.model) || orig.run.apply(orig, a); } };
  }
  // The order the model sees them in, as before the move.
  // Desktop control is Windows UI automation: on Linux/macOS those tools are left out (2026-12-04).
  return Object.fromEntries(TOOL_ORDER.map((n) => [n, made[n]]).filter(([n, t]) => t && (process.platform === 'win32' || !WINDOWS_ONLY_TOOLS.has(n))));
}
