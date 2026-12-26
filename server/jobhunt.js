// job_hunt: a whole job hunt in one call, for anyone, from their profile and résumé. The user asked
// (2026-10-19) for job tools "so good that me or anyone else never has to look for jobs again". In
// the sessions before, each hunt meant: search several boards, read every posting for dealbreakers
// (a clearance, another country, a language, years), find the company's own application page, see
// which of its questions the person's saved answers cover, and remember what was already applied to.
// This does all of it the same way every time:
//   1. job_search's engine over every feed (remote boards, company boards, local hiring sites)
//   2. dealbreakers read from each posting (jobs.js postingNeeds) and the person's own limits
//   3. fit against the résumé: which of its skills the posting names, and what it asks for that the
//      résumé doesn't have
//   4. the company's own application page on its hiring system (Greenhouse, Lever, Ashby, Workable,
//      SmartRecruiters, Recruitee, BambooHR, Breezy); a posting found on its list is open
//   5. for Greenhouse and Lever, the form's required questions the saved answers don't cover
//   6. the application tracker (data/applications.json): jobs already filled or applied to are skipped
// Nothing is filled or sent here; fill_form fills, the person submits.
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import crypto from 'node:crypto';
import { AsyncLocalStorage } from 'node:async_hooks';
import mammoth from 'mammoth';
import { searchJobs, postingNeeds } from './jobs.js';
import { plannedValue } from './formfill.js';
import { pdfText } from './doctools.js';

const DATA_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'data');
export const TRACKER_FILE = path.join(DATA_DIR, 'applications.json');
const UA = { 'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/141.0 Safari/537.36', accept: 'application/json' };
const cache = new Map();
const coolUntil = new Map();
const queues = new Map();
const extraBudget = new AsyncLocalStorage();
// 2026-11-08: bound the extra search without changing other hunts sharing these request queues.
async function withinBudget(fn) {
  const signal = extraBudget.getStore();
  if (!signal) return fn();
  signal.throwIfAborted();
  let cancel;
  try {
    return await Promise.race([Promise.resolve().then(fn), new Promise((_, reject) => {
      cancel = () => reject(signal.reason);
      signal.addEventListener('abort', cancel, { once: true });
    })]);
  } finally { signal.removeEventListener('abort', cancel); }
}
function throttle(host, fn, gap = 250) {
  const run = (queues.get(host) || Promise.resolve()).then(() => fn()).finally(() => new Promise((res) => setTimeout(res, gap)));
  queues.set(host, run.catch(() => {}));
  return run;
}
async function get(url, { text = false, ttl = 3 * 3600 * 1000 } = {}) {
  const key = `${text ? 't' : 'j'}:${url}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < ttl) return hit.data;
  // A miss (404: no such board) is remembered; a timeout or rate limit is retried once and not
  // cached, so one slow moment doesn't hide a company's board for hours (Pavago's Workable board,
  // found on one run, was missing on the next).
  // One request at a time per hiring system, a little apart, and a pause after a rate limit: Workable
  // answered 429 to every lookup once a hunt had asked it about 40 companies at once.
  const host = new URL(url).hostname.split('.').slice(-2).join('.');
  for (let attempt = 0; attempt < 2; attempt++) {
    if ((coolUntil.get(host) || 0) > Date.now()) return null;
    try {
      const signal = extraBudget.getStore();
      const r = await withinBudget(() => throttle(host, () => {
        signal?.throwIfAborted();
        return fetch(url, { headers: UA, redirect: 'follow', signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(15000)]) : AbortSignal.timeout(15000) });
      }));
      if (r.status === 429) { coolUntil.set(host, Date.now() + 90_000); return null; }
      if (r.ok) {
        const data = text ? await r.text() : await r.json().catch(() => null);
        cache.set(key, { at: Date.now(), data });
        return data;
      }
      if ([404, 410, 400, 401, 403].includes(r.status)) { cache.set(key, { at: Date.now(), data: null }); return null; }
    } catch { extraBudget.getStore()?.throwIfAborted(); /* timeout or network: retry */ }
    await withinBudget(() => new Promise((res) => setTimeout(res, 1500)));
  }
  return null;
}
// Runs fn over items, n at a time.
async function pool(items, n, fn) {
  const out = new Array(items.length);
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => { while (i < items.length && !extraBudget.getStore()?.aborted) { const k = i++; out[k] = await fn(items[k], k).catch(() => null); } }));
  return out;
}

// ---- Application tracker ----------------------------------------------------------------------
// One list per Ruvo install: [{ key, company, title, url, apply, status, at, updated, note }].
export const STATUSES = ['filled', 'submitted', 'interview', 'offer', 'rejected', 'skipped', 'withdrawn'];
const norm = (s) => String(s || '').toLowerCase().replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, ' ').trim();
const companyNorm = (s) => norm(s).replace(/\b(inc|llc|ltd|corp|corporation|co|company|group|technologies|technology|software|systems|global|holdings|the)\b/g, '').replace(/\s+/g, ' ').trim();
export const jobKey = (company, title) => `${companyNorm(company)}|${norm(title).replace(/\b(remote|us|usa|united states)\b/g, '').replace(/\s+/g, ' ').trim()}`;
// One form, however it's linked: no tracking parameters, no trailing /apply. Greenhouse's embed
// links differ only in ?for=...&token=..., so those stay.
export function formUrl(u) {
  const s = String(u || '').trim();
  const gh = s.match(/greenhouse\.io\/embed\/job_app\?(?:.*&)?for=([\w-]+).*?[?&]token=(\d+)|greenhouse\.io\/embed\/job_app\?(?:.*&)?token=(\d+).*?[?&]for=([\w-]+)/i);
  if (gh) return `greenhouse:${(gh[1] || gh[4]).toLowerCase()}/${gh[2] || gh[3]}`;
  const ghJob = s.match(/greenhouse\.io\/([\w-]+)\/jobs\/(\d+)/i);
  if (ghJob) return `greenhouse:${ghJob[1].toLowerCase()}/${ghJob[2]}`;
  try {
    const u=new URL(s);u.hash='';u.pathname=u.pathname.replace(/\/(apply|application)\/?$/i,'').replace(/\/+$/,'');
    // Keep unknown query keys: a job id in a generic portal must never collapse into another form.
    const pairs=[...u.searchParams].filter(([k])=>!/^utm_|^(?:gh_src|gh_source|lever-source|source|referrer|referral|fbclid|gclid)$/i.test(k)).sort(([a,x],[b,y])=>a.localeCompare(b)||x.localeCompare(y));
    u.search='';for(const [k,v] of pairs)u.searchParams.append(k,v);return u.toString().replace(/\/$/,'');
  }catch{return s.replace(/#.*$/,'').replace(/\/(apply|application)\/?$/i,'').replace(/\/+$/,'').toLowerCase();}
}
export async function readTracker(file = TRACKER_FILE) {
  try { const d = JSON.parse(await fs.readFile(file, 'utf8')); return Array.isArray(d) ? d : []; } catch { return []; }
}
async function writeTracker(list, file = TRACKER_FILE) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  await fs.writeFile(tmp, JSON.stringify(list, null, 1));
  await fs.rename(tmp, file);
}
// Adds or updates one application. A form URL the tracker already has keeps its row.
export async function track({ company = '', title = '', url = '', apply = '', status = 'filled', note = '' }, file = TRACKER_FILE) {
  if (!STATUSES.includes(status)) throw new Error(`status must be one of: ${STATUSES.join(', ')}`);
  const list = await readTracker(file);
  const key = company || title ? jobKey(company, title) : '';
  let row = list.find((r) => (key && r.key === key) || (apply && formUrl(r.apply) === formUrl(apply)) || (url && formUrl(r.url) === formUrl(url)));
  const now = new Date().toISOString();
  if (!row) { row = { key, company, title, url, apply, status, at: now, updated: now, note }; list.push(row); }
  else {
    // "filled" never moves an application back from submitted, interview...
    if (!(status === 'filled' && row.status !== 'filled')) row.status = status;
    Object.assign(row, { company: company || row.company, title: title || row.title, url: url || row.url, apply: apply || row.apply, updated: now });
    if (note) row.note = note;
    if (!row.key && (row.company || row.title)) row.key = jobKey(row.company, row.title);
  }
  await writeTracker(list, file);
  return row;
}
export function formatTracker(list) {
  if (!list.length) return 'No applications tracked yet.';
  const by = (s) => list.filter((r) => r.status === s);
  return STATUSES.filter((s) => by(s).length).map((s) => `${s} (${by(s).length}):\n${by(s).map((r) => `- ${r.company} - ${r.title} | ${String(r.updated || r.at).slice(0, 10)} | ${r.apply || r.url}${r.note ? ` | ${r.note}` : ''}`).join('\n')}`).join('\n\n');
}

// ---- Résumé fit ---------------------------------------------------------------------------------
export async function resumeText(file) {
  if (!file) return '';
  const ext = path.extname(file).toLowerCase();
  try {
    if (ext === '.docx') return (await mammoth.extractRawText({ path: file })).value;
    if (ext === '.pdf') return (await pdfText(await fs.readFile(file))).text;
    return await fs.readFile(file, 'utf8');
  } catch { return ''; }
}
// Words that look like skills, tools, certifications or licenses in any field: acronyms (SIEM, BLS,
// CDL), names with capitals or symbols (PowerShell, ServiceNow, Security+, C#), and known multi-word
// skills. Common capitalized words aren't skills.
const COMMON = new Set('A An And The Or For With To In On Of At By From As Is Are Be Our We You Your I My Me He She They It This That These Those Who What When Where Why How All Any Each Every Some Such No Not Only Own Same So Than Too Very Can Will Just Should Now New Inc LLC USA US U.S. Remote Job Jobs Role Team Teams Company Experience Years Year Skills Skill Requirements Required Preferred Responsibilities Qualifications About Benefits Salary Pay Location Full Time Part Apply Please Equal Opportunity Employer EEO Monday Friday January February March April May June July August September October November December Summary Education Work History Bachelor Master Degree University College School Certification Certifications Present Current Florida Springfield Contractor Intern Internship Analyst Engineer Specialist Technician Support Manager Director Lead Senior Junior Associate Customer Customers Client Clients Service Services Help Desk Office Training'.split(' ').map((w) => w.toLowerCase()));
const PHRASES = ['active directory', 'entra id', 'azure ad', 'group policy', 'microsoft 365', 'office 365', 'google workspace', 'help desk', 'service desk', 'incident response', 'incident management', 'vulnerability management', 'patch management', 'endpoint management', 'mobile device management', 'identity and access management', 'access management', 'network security', 'cloud security', 'threat intelligence', 'threat hunting', 'penetration testing', 'customer service', 'technical support', 'troubleshooting', 'ticketing', 'documentation', 'knowledge base', 'scripting', 'automation', 'data analysis', 'project management', 'patient care', 'phlebotomy', 'forklift', 'point of sale', 'cash handling', 'bookkeeping', 'accounts payable', 'accounts receivable', 'social media', 'content writing', 'copywriting', 'graphic design', 'video editing', 'sales', 'cold calling', 'lead generation', 'customer success', 'onboarding', 'quality assurance', 'manual testing', 'test automation', 'machine learning', 'data entry', 'scheduling', 'event planning'];
// Capitals that aren't skills: states, time zones, titles, benefits ("PTO", "EST", "KY", "CEO").
const NOT_SKILLS = new Set('al ak az ar ca co ct de fl ga hi id il in ia ks ky la me md ma mi mn ms mo mt ne nv nh nj nm ny nc nd oh ok or pa ri sc sd tn tx ut vt va wa wv wi wy dc pr est edt cst cdt mst mdt pst pdt et ct mt pt utc gmt am pm pto ceo cto cfo coo cio ciso vp hr en na eeo eoe ada faq faqs llc inc usa us uk eu emea apac latam ai it id ok etc ie eg ting desktop hardware software engineering technologies technology data global solutions group systems services application applications database cloud health management system resolution development opportunities opportunity duties abilities knowledge essential desired environment platform products product tools process processes business operations information ability strong excellent linkedin facebook twitter instagram user users policy policies center consumer wfh msonormal security hq usd bsc ba bs ms phd mba basic admin image level tier tiers south north east west remote hybrid onsite contract internet personal computer computers virtual science companies company range federal credit union navy network cyber best do credit national infosec saas'.split(' '));
const BULLET_VERBS = new Set('built led ran made wrote took set cut won drove grew kept gave met sent sold found brought taught began rebuilt overhaul own owns drive lead build write help helps serve make create design develop manage support troubleshoot resolve deliver maintain monitor triage track train assist'.split(' '));
export function skillTerms(text, { exclude = '', strict = false } = {}) {
  const t = String(text || '');
  const terms = new Map();
  const skip = new Set(norm(exclude).split(' ').filter((w) => w.length >= 2));
  const add = (s) => { const k = s.toLowerCase(); if (k.length >= 2 && !COMMON.has(k) && !NOT_SKILLS.has(k) && !skip.has(k) && !terms.has(k)) terms.set(k, s); };
  for (const m of t.matchAll(/(?<![\w])(?:[A-Z][a-z]+[A-Z][\w]*|[A-Z]{2,4}[a-z]+[\w]*|[a-z][A-Z][\w]*|[A-Z]{2,5}\d*|[A-Za-z]+[+#]+|[A-Z][a-z]+(?:\.(?:js|net|io))|[A-Z]{1,3}\/[A-Z]{1,4})(?![\w])/g)) add(m[0]);
  const low = t.toLowerCase();
  for (const p of PHRASES) if (low.includes(p)) add(p);
  // Single capitalized product names written mid-sentence (Splunk, Nessus, Citrix, Salesforce, Epic),
  // when written that way at least twice or anywhere in a short text (a résumé line).
  const caps = new Map();
  for (const m of t.matchAll(/(?<=[a-z,;:] )([A-Z][a-z]{3,})(?=[ ,;.)])/g)) caps.set(m[1], 0);
  // A résumé names tools at the start of a line or sentence too ("Splunk SPL queries...").
  // Not the verbs résumé bullets start with ("Supported", "Built", "Led").
  if (!strict) for (const m of t.matchAll(/(?:^|[.!?\n]\s*)([A-Z][a-z]{3,})(?=[ ,;.)])/g)) if (!COMMON.has(m[1].toLowerCase()) && !/(ed|ing)$/.test(m[1]) && !BULLET_VERBS.has(m[1].toLowerCase())) caps.set(m[1], 0);
  // How often each is written that way anywhere (a sentence's first word included).
  for (const w of caps.keys()) caps.set(w, (t.match(new RegExp(`\\b${w}\\b`, 'g')) || []).length);
  for (const [w, n] of caps) if (n >= 2 || (!strict && t.length < 4000)) add(w); // a posting (strict): only names it repeats
  // "Active" and "Directory" alone are parts of "active directory", not skills of their own.
  const phrases = [...terms.keys()].filter((k) => k.includes(' '));
  for (const k of [...terms.keys()]) if (!k.includes(' ') && phrases.some((p) => p.split(' ').includes(k))) terms.delete(k);
  Object.defineProperty(terms, 'text', { value: low });
  return terms;
}
// How a posting fits the résumé: the résumé's terms it names, and the terms it names that the résumé
// doesn't have (things to learn, or reasons to skip). A term anywhere in the résumé's text counts
// ("Splunk" starting a sentence).
export function fit(posting, resume, { company = '' } = {}) {
  const want = skillTerms(posting, { exclude: company, strict: true });
  const have = resume instanceof Map ? resume : skillTerms(resume);
  const text = have.text || '';
  const inText = (k) => new RegExp(`(^|[^a-z0-9])${k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}($|[^a-z0-9+#])`).test(text);
  const has = (k) => have.has(k) || inText(k) || [...have.keys()].some((h) => h.length > 3 && (h.includes(k) || k.includes(h)));
  // In common: the résumé's own skills the posting names, even once ("Splunk"). Missing: what the
  // posting itself stresses (strict: capitalized names it repeats, acronyms, known skills) that the
  // résumé lacks, so one-off capitalized words ("Washington", "Personal") aren't listed as gaps.
  const low = String(posting || '').toLowerCase();
  const inPosting = (k) => new RegExp(`(^|[^a-z0-9])${k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}($|[^a-z0-9+#])`).test(low);
  const matched = [...new Set([...[...have.keys()].filter(inPosting).map((k) => have.get(k)), ...[...want.keys()].filter(has).map((k) => want.get(k))])];
  // The employer's own name isn't a skill ("GuidePoint" missing for "Guidepointsecurity", "PHM").
  const own = String(company).toLowerCase().replace(/[^a-z0-9]/g, '');
  const initials = String(company).split(/[^A-Za-z]+/).filter(Boolean).map((w) => w[0]).join('').toLowerCase();
  const missing = [...want.keys()].filter((k) => !has(k) && !(own && k.length >= 2 && (own.includes(k.replace(/[^a-z0-9]/g, '')) || k === initials))).map((k) => want.get(k));
  return { matched, missing, score: matched.length };
}

// ---- The company's own application page ---------------------------------------------------------
const titleMatch = (a, b) => { const x = norm(a); const y = norm(b); return !!x && !!y && (x === y || x.includes(y) || y.includes(x)); };
function slugs(company, url = '') {
  const fromUrl = (url.match(/himalayas\.app\/companies\/([\w-]+)/) || [])[1];
  const base = norm(company).replace(/\s+/g, '-');
  const lean = companyNorm(company).replace(/\s+/g, '-');
  return [...new Set([fromUrl, base, lean.replace(/-/g, ''), lean.split('-')[0]].filter((s) => s && s.length >= 3))].slice(0, 3);
}
// A posting link that already is a Greenhouse, Lever or Ashby job: its form.
export function appFromUrl(url, gh = '') {
  url = String(url || '');
  let m = url.match(/greenhouse\.io\/(?:embed\/job_app\?for=)?([\w-]+)\/jobs\/(\d+)/) || (gh && String(gh).match(/^([\w-]+)\/jobs\/(\d+)/)) || url.match(/greenhouse\.io\/embed\/job_app\?for=([\w-]+)&token=(\d+)/);
  if (m) return { ats: 'greenhouse', board: m[1], id: m[2], apply: `https://job-boards.greenhouse.io/embed/job_app?for=${m[1]}&token=${m[2]}` };
  m = url.match(/jobs\.lever\.co\/([\w-]+)\/([\w-]{36})/);
  if (m) return { ats: 'lever', board: m[1], id: m[2], apply: `https://jobs.lever.co/${m[1]}/${m[2]}/apply` };
  m = url.match(/jobs\.ashbyhq\.com\/([\w.-]+)\/([\w-]{36})/);
  if (m) return { ats: 'ashby', board: m[1], id: m[2], apply: `https://jobs.ashbyhq.com/${m[1]}/${m[2]}/application` };
  return null;
}
// Returns { ats, board, id, apply }, { closed: true } when the company's own board no longer lists
// it, or null. Found on the company's live job list means open.
export async function resolveApplication(job) {
  const url = String(job.url || '');
  // Found on the company's own hiring site (bigtech.js): its link, and an account to make first.
  if (job.ats && job.apply) return { ats: job.ats, apply: job.apply, account: ['workday', 'amazon', 'google'].includes(job.ats) };
  const direct = appFromUrl(url, job.gh);
  if (direct) return direct;
  // A board under the company's full name that lists other jobs but not this one: the posting is gone
  // (Himalayas still listed Higher Logic's support job; Higher Logic's own board had only sales jobs).
  const full = new Set([norm(job.company).replace(/\s+/g, '-'), companyNorm(job.company).replace(/\s+/g, ''), (url.match(/himalayas\.app\/companies\/([\w-]+)/) || [])[1]].filter(Boolean));
  let gone = null;
  const seen = (ats, s, list) => { if (!gone && full.has(s) && Array.isArray(list) && list.length) gone = { ats, board: s, closed: true, others: list.length }; };
  for (const s of slugs(job.company, url)) {
    const r = await findOn(s, job);
    if (r?.apply) return r;
    if (r?.list) seen(r.ats, s, r.list);
  }
  return gone;
}
// Each hiring system's public job list for one board name: [system, list URL, jobs in its answer,
// a job's title, its application link].
const BOARDS = [
  ['greenhouse', (s) => `https://boards-api.greenhouse.io/v1/boards/${s}/jobs`, (d) => d?.jobs, (x) => x.title, (x, s) => ({ id: String(x.id), apply: `https://job-boards.greenhouse.io/embed/job_app?for=${s}&token=${x.id}` })],
  ['lever', (s) => `https://api.lever.co/v0/postings/${s}?mode=json`, (d) => (Array.isArray(d) ? d : null), (x) => x.text, (x) => ({ id: x.id, apply: `${x.hostedUrl}/apply` })],
  ['ashby', (s) => `https://api.ashbyhq.com/posting-api/job-board/${s}`, (d) => d?.jobs, (x) => x.title, (x) => ({ id: x.id, apply: x.applyUrl || `${x.jobUrl}/application` })],
  ['workable', (s) => `https://apply.workable.com/api/v1/widget/accounts/${s}`, (d) => d?.jobs, (x) => x.title, (x, s) => ({ id: x.shortcode, apply: `https://apply.workable.com/${s}/j/${x.shortcode}/apply/` })],
  ['smartrecruiters', (s) => `https://api.smartrecruiters.com/v1/companies/${s}/postings?limit=100`, (d) => d?.content, (x) => x.name, (x, s) => ({ id: x.id, apply: `https://jobs.smartrecruiters.com/${s}/${x.id}` })],
  ['recruitee', (s) => `https://${s}.recruitee.com/api/offers/`, (d) => d?.offers, (x) => x.title, (x) => ({ id: String(x.id), apply: `${x.careers_url}/c/new` })],
  ['bamboohr', (s) => `https://${s}.bamboohr.com/careers/list`, (d) => d?.result, (x) => x.jobOpeningName, (x, s) => ({ id: String(x.id), apply: `https://${s}.bamboohr.com/careers/${x.id}` })],
  ['breezy', (s) => `https://${s}.breezy.hr/json`, (d) => (Array.isArray(d) ? d : null), (x) => x.name, (x) => ({ id: x.id, apply: `${x.url}/apply` })],
];
// The job on one board name: { ats, board, id, apply }; { ats, list } when that system has a board by
// this name without the job; null when no system has one.
async function findOn(s, job) {
  let without = null;
  for (const [ats, listUrl, jobsOf, titleOf, link] of BOARDS) {
    const list = jobsOf(await get(listUrl(s)));
    if (!Array.isArray(list) || !list.length) continue;
    const hit = list.find((x) => titleMatch(titleOf(x), job.title));
    if (hit) return { ats, board: s, ...link(hit, s) };
    without ||= { ats, list };
  }
  return without;
}

// ---- Which required questions the saved answers leave open ---------------------------------------
// Greenhouse publishes its forms; Lever's form page is plain HTML. Other systems: known once filled.
const formSchemas = new Map();
const coverageWrites = new Map();
const COVERAGE_AGE = 7 * 86400000;
const coverageFile = () => path.join(process.env.AGENT_STUDIO_DATA || DATA_DIR, 'job-coverage.json');
function stable(value) {
  if (Array.isArray(value)) return value.map(stable);
  if (value && typeof value === 'object') return Object.fromEntries(Object.keys(value).sort().map((k) => [k, stable(value[k])]));
  return value;
}
const digest = (value) => crypto.createHash('sha256').update(JSON.stringify(stable(value))).digest('hex');
async function readCoverage(file) {
  try {
    const data = JSON.parse(await fs.readFile(file, 'utf8'));
    return data.version === 1 && Array.isArray(data.entries) ? data.entries : [];
  } catch { return []; }
}
async function saveCoverage(file, entry) {
  // Independent hunts can discover forms concurrently. Serialize read/merge/atomic-write per folder.
  const writing = (coverageWrites.get(file) || Promise.resolve()).then(async () => {
    if (extraBudget.getStore()?.aborted) return;
    const now = Date.now();
    const entries = (await readCoverage(file)).filter((e) => e.at <= now && now - e.at < COVERAGE_AGE && !(e.url === entry.url && e.profileHash === entry.profileHash));
    if (entry.open.length) entries.push(entry);
    entries.sort((a, b) => b.at - a.at);
    await fs.mkdir(path.dirname(file), { recursive: true });
    const tmp = `${file}.${crypto.randomUUID()}.tmp`;
    try {
      await fs.writeFile(tmp, JSON.stringify({ version: 1, entries: entries.slice(0, 200) }));
      await fs.rename(tmp, file);
    } finally { await fs.rm(tmp, { force: true }).catch(() => {}); }
  }).catch(() => {}); // An unwritable cache must not turn a live hunt into a failure.
  coverageWrites.set(file, writing);
  await writing;
  if (coverageWrites.get(file) === writing) coverageWrites.delete(file);
}
export async function formQuestions(app, { fresh = false } = {}) {
  const form = await readFormQuestions(app, fresh);
  if (form) formSchemas.set(`${coverageFile()}|${formUrl(app.apply)}`, digest(form.questions));
  return form;
}
// A question's choices: without them "Which best describes your work authorization?" counted as open (2026-12-25).
export function choicesOf(q) { const options = (q.fields || []).flatMap((f) => f.values || []).map((v) => String(v?.label ?? '').trim()).filter(Boolean); return options.length && options.length <= 80 ? { options } : {}; }
async function readFormQuestions(app, fresh) {
  const ttl = fresh ? 0 : 3 * 3600 * 1000;
  if (app?.ats === 'greenhouse') {
    const d = await get(`https://boards-api.greenhouse.io/v1/boards/${app.board}/jobs/${app.id}?questions=true`, { ttl });
    if (!d) return null;
    const qs = [...(d.questions || []), ...(d.location_questions || []).map((q) => ({ ...q, label: q.label || 'Location' }))];
    for (const c of d.compliance || []) for (const q of c.questions || []) qs.push(q);
    for (const q of d.demographic_questions?.questions || []) qs.push({ label: q.label, required: q.required, fields: [{ type: 'select', values: q.answer_options || [] }] });
    return { desc: d.content || '', questions: qs.map((q) => ({ label: String(q.label || '').replace(/<[^>]+>/g, '').trim(), required: !!q.required, file: (q.fields || []).some((f) => f.type === 'input_file'), ...choicesOf(q) })) };
  }
  if (app?.ats === 'lever') {
    const html = await get(app.apply, { text: true, ttl });
    if (!html) return null;
    const questions = [];
    for (const m of html.matchAll(/<li class="application-question[^"]*"[\s\S]*?<div class="application-label[^"]*">([\s\S]*?)<\/div>/g)) {
      const raw = m[1];
      questions.push({ label: raw.replace(/<[^>]+>/g, ' ').replace(/[✱*]/g, '').replace(/\s+/g, ' ').trim(), required: /required|✱/.test(raw), file: /resume|cv\b/i.test(raw) && /type="file"/.test(m[0]) });
    }
    return { desc: '', questions };
  }
  return null;
}
const SKIP_Q = /latitude|longitude|^\s*(resume|cv|cover letter)\b|first name|last name|^email|^phone|^name$/i;
export function openQuestions(form, profile = {}) {
  if (!form) return null;
  return form.questions.filter((q) => q.required && !q.file && !SKIP_Q.test(q.label) && plannedValue(q.label, profile, profile.answers || []) == null).map((q) => q.label.slice(0, 160));
}
// 2026-11-08: remember only uncovered forms. A cache hit can reject a candidate, never certify READY.
// A newly observed schema or changed posting/profile retires that rejection before its seven-day TTL.
async function coverageFor(job, profile) {
  const file = coverageFile();
  const url = formUrl(job.app.apply);
  const profileHash = digest(profile);
  const postingHash = digest([job.title, job.desc, job.posted, job.pay, job.updated, job.updated_at, job.updatedAt]);
  await coverageWrites.get(file);
  const entry = (await readCoverage(file)).find((e) => e.url === url && e.profileHash === profileHash);
  const knownSchema = formSchemas.get(`${file}|${url}`);
  if (entry && entry.at <= Date.now() && Date.now() - entry.at < COVERAGE_AGE && entry.postingHash === postingHash
    && Array.isArray(entry.questions) && Array.isArray(entry.open) && entry.open.length
    && entry.needs && typeof entry.needs === 'object' && digest(entry.questions) === entry.questionHash
    && (!knownSchema || knownSchema === entry.questionHash)) {
    job.coverageCached = true;
    return { questions: entry.questions, coverageNeeds: entry.needs, uncovered: entry.open };
  }
  const form = await formQuestions(job.app, { fresh: true });
  if (!form) return null;
  const open = openQuestions(form, profile);
  const needs = postingNeeds(`${form.desc || job.desc || ''}\n${form.questions.map((q) => `${q.label}.`).join('\n')}`, job.title);
  if (form.questions.length <= 100 && form.questions.every((q) => q.label.length <= 512)) {
    await saveCoverage(file, { url, profileHash, postingHash, at: Date.now(), questionHash: digest(form.questions), questions: form.questions, needs, open });
  }
  return { ...form, coverageNeeds: needs, uncovered: open };
}

// "big tech" or names, comma separated -> a test on a job's company (null: everyone). Board names count
// too ("capitalone", "paloaltonetworks").
export const BIG_TECH = ['amazon', 'aws', 'google', 'alphabet', 'microsoft', 'apple', 'meta', 'facebook', 'netflix', 'nvidia', 'salesforce', 'adobe', 'intel', 'hp', 'hewlett packard', 'hpe', 'dell', 'ibm', 'oracle', 'cisco', 'paypal', 'visa', 'mastercard', 'workday', 'capital one', 'servicenow', 'atlassian', 'shopify', 'block', 'square', 'uber', 'lyft', 'airbnb', 'doordash', 'instacart', 'stripe', 'coinbase', 'robinhood', 'cloudflare', 'datadog', 'okta', 'snowflake', 'databricks', 'palantir', 'crowdstrike', 'palo alto networks', 'zscaler', 'sentinelone', 'fortinet', 'twilio', 'dropbox', 'reddit', 'pinterest', 'snap', 'spotify', 'gitlab', 'github', 'mongodb', 'elastic', 'samsara', 'figma', 'discord', 'asana', 'zoom', 'qualcomm', 'amd', 'broadcom', 'vmware', 'linkedin', 'yahoo', 'ebay', 'expedia', 'booking', 'intuit', 'autodesk', 'roblox', 'epic games', 'tesla', 'spacex'];
export function companyFilter(spec) {
  const s = String(spec || '').trim().toLowerCase();
  if (!s) return null;
  const names = s.split(/[,;]+/).map((x) => x.trim()).filter(Boolean).flatMap((x) => (/^big[- ]?tech$|^faang$|^large tech/.test(x) ? BIG_TECH : [x]));
  const keys = names.map((n) => companyNorm(n).replace(/\s+/g, '')).filter(Boolean);
  return (company) => { const c = companyNorm(company).replace(/\s+/g, ''); return !!c && keys.some((k) => c === k || (k.length >= 4 && (c.startsWith(k) || c.includes(k)))); };
}
const HIRING_SITES = /myworkdayjobs\.com|icims\.com|jobvite\.com|greenhouse\.io|lever\.co|ashbyhq\.com|smartrecruiters\.com|workable\.com|bamboohr\.com|breezy\.hr|recruitee\.com|paylocity\.com|ultipro\.com|adp\.com|applytojob\.com|jazzhr\.com|dayforcehcm\.com|successfactors\.(com|eu)|taleo\.net|oraclecloud\.com|rippling\.com|teamtailor\.com|pinpointhq\.com|jobs\.gusto\.com|paycomonline\.net|hire\.trakstar\.com|workforcenow\.adp\.com/i;
// Hiring systems whose forms open without an account, so fill_form can fill them.
const FILLABLE = /greenhouse\.io|lever\.co|ashbyhq\.com|[?&]gh_jid=/i;
export const fillable = (j) => !!(j && (j.gh || ['Greenhouse', 'Lever', 'Ashby'].includes(j.source) || FILLABLE.test(String(j.url || ''))));
export const namesFillable = (request) => /\b(greenhouse|lever|ashby)\b/i.test(String(request || ''));
// ---- The hunt -----------------------------------------------------------------------------------
// The most a posting pays in a year, from its pay text ("$85K-$105K", "$24 - $26 /hr", "$1,200/week").
// A stated period counts (hour x2080, week x52, month x12); without one, under $300 is hourly. It read
// "$1,200/week" as 200, called it hourly and got $416,000 a year (2026-10-25).
export function payMax(pay) {
  const t = String(pay || '');
  const per = /\b(hour|hr|hourly)\b|\/\s*h(ou)?r\b/i.test(t) ? 2080 : /\b(week|weekly|wk)\b/i.test(t) ? 52 : /\b(month|monthly|mo)\b/i.test(t) ? 12 : 0;
  const n = [...t.matchAll(/\$\s?(\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?\s*([kK])?/g)].map((m) => Number(m[1].replace(/,/g, '')) * (m[2] ? 1000 : 1))
    .map((v) => (per ? v * per : v < 300 ? v * 2080 : v));
  return n.length ? Math.max(...n) : null;
}
// Other names employers use for the same work. A remote SOC analyst hunt found 6 jobs, none with a form
// the saved answers covered, and a junior sysadmin hunt found 5 (apply-p2, 2026-11-07); the same roles
// are often posted as "security analyst" or "IT administrator". Level words stay with `level`.
const RELATED = [
  [/\bsoc\b|\bsecurity operations\b|\bcyber ?security analyst\b|\b(information )?security analyst\b/i, ['security analyst', 'cybersecurity analyst', 'security operations analyst', 'information security analyst', 'SOC analyst']],
  [/\bhelp ?desk\b|\bservice desk\b/i, ['help desk', 'service desk', 'IT support', 'technical support', 'desktop support', 'technology support', 'computer technician', 'computer support']],
  [/\bit support\b|\btechnical support\b|\bdesktop support\b/i, ['IT support', 'help desk', 'desktop support', 'technical support specialist', 'technology support', 'computer support']],
  [/\bsys ?admin\b|\bsystems? administrator\b|\bit administrator\b/i, ['system administrator', 'systems administrator', 'IT administrator', 'Windows administrator', 'Microsoft 365 administrator']],
  [/\bit technician\b|\bsupport technician\b|\bdesktop technician\b/i, ['IT technician', 'IT support technician', 'desktop support technician', 'field technician']],
  [/\bnetwork (administrator|technician|engineer)\b/i, ['network administrator', 'network technician', 'network engineer']],
];
const LEVEL_WORDS = /\b(junior|jr\.?|entry[- ]level|associate|senior|sr\.?|lead|tier \d|level \d|l\d|i{1,3})\b/gi;
export function relatedTitles(titles) {
  const asked = String(titles || '').split(',').map((t) => t.replace(LEVEL_WORDS, ' ').replace(/\s+/g, ' ').trim().toLowerCase()).filter(Boolean);
  const out = new Set();
  for (const [re, names] of RELATED) if (asked.some((t) => re.test(t))) for (const n of names) if (!asked.includes(n.toLowerCase())) out.add(n);
  return [...out];
}

// opts: titles (comma separated), location, level, languages, citizen, min_pay, limit, profile (facts
// and answers, fill_form's format), resume (text), tracker (list), search (web search fn), request.
// With no job the saved answers cover, it looks once more under the titles' other names (relatedTitles).
export async function huntJobs(opts = {}) {
  const started = Date.now();
  const first = await huntOnce(opts);
  if (first.ready.length || opts.related === false) return first;
  const more = relatedTitles(opts.titles);
  let result = first;
  if (more.length) {
    const second = await huntOnce({ ...opts, titles: more.join(', '), tracker: huntTracker(opts, first) }).catch(() => null);
    if (second) result = { ...mergeHunts(first, second), related: more };
  }
  if (result.ready.length) return result;
  // 2026-11-08: look beyond the first 50 postings/30 forms before concluding none are covered.
  // Keep the same eligibility rules and titles. A deadline bounds this single extra pass.
  const controller = new AbortController();
  const milliseconds = Math.max(1, Math.min(90000, Number(opts.widenMs) || 90000));
  const timer = setTimeout(() => controller.abort(), milliseconds);
  const widened = 'candidate pool to 150 postings, 300 posting descriptions and 60 forms across the original and related titles';
  try {
    const extra = await extraBudget.run(controller.signal, () => withinBudget(() => huntOnce({
      ...opts, titles: [opts.titles, ...more].join(', '), tracker: huntTracker(opts, result),
      searchLimit: 150, searchHead: 300, limit: 60,
    })));
    return { ...mergeHunts(result, extra), seconds: Math.round((Date.now() - started) / 1000), widened };
  } catch {
    return { ...result, seconds: Math.round((Date.now() - started) / 1000), widened: `${widened} (extra pass stopped or unavailable within its ${milliseconds / 1000}s budget)` };
  } finally { clearTimeout(timer); controller.abort(); }
}
function huntTracker(opts, result) {
  const seen = [...result.ready, ...result.needs, ...result.unknown, ...result.noForm]
    .map((j) => ({ key: jobKey(j.company, j.title), apply: j.app?.apply, url: j.url }));
  return [...(opts.tracker || []), ...seen];
}
function mergeHunts(first, second) {
  const left = { ...first.left };
  for (const [k, v] of Object.entries(second.left)) left[k] = Array.isArray(v) ? [...(left[k] || []), ...v] : (left[k] || 0) + (k === 'applied' ? 0 : v || 0);
  return dedupeHunt({
    ...first, ready: [...first.ready, ...second.ready], needs: [...first.needs, ...second.needs], unknown: [...first.unknown, ...second.unknown], noForm: [...first.noForm, ...second.noForm],
    left, searched: [...new Set([...first.searched, ...second.searched])], seconds: first.seconds + second.seconds,
  });
}
async function huntOnce(opts = {}) {
  const t0 = Date.now();
  const titles = String(opts.titles || '').trim();
  if (!titles) throw new Error('Give the job titles to look for, comma separated (e.g. "help desk, IT support, SOC analyst").');
  const search = opts.search && ((...args) => withinBudget(() => opts.search(...args)));
  const found = await withinBudget(() => searchJobs({ query: titles, level: opts.level || 'entry', location: opts.location || 'remote', limit: opts.searchLimit || (opts.companies ? 150 : 50), head: opts.searchHead || 150, search, companies: opts.companies || [], request: opts.request, languages: opts.languages || [], citizen: opts.citizen ?? null, days: opts.days || 0 }));
  const tracker = opts.tracker || [];
  const done = new Map(tracker.map((r) => [r.key, r]));
  const appliedUrls = new Set(tracker.flatMap((r) => [r.apply, r.url]).filter(Boolean).map(formUrl));
  const resume = skillTerms(opts.resume || '');
  const minPay = Number(opts.min_pay) || 0;
  const left = { ...found.left, applied: 0, pay: 0, closed: 0 };
  let jobs = [];
  for (const j of found.jobs) {
    const prior = done.get(jobKey(j.company, j.title));
    if (prior) { left.applied++; continue; }
    const top = payMax(j.pay || j.needs?.pay);
    if (minPay && top && top < minPay) { left.pay++; continue; }
    jobs.push({ ...j, fit: fit(`${j.title}\n${j.desc || ''}`, resume, { company: j.company }) });
  }
  // Best fits first: résumé skills the posting names, entry-level wording, known pay.
  // Forms fill_form can fill without an account (Greenhouse, Lever, Ashby) count for more: apply-g1's help
  // desk hunt put 8 Workday and Dayforce jobs first, needing accounts, and filled nothing (2026-11-06).
  // When the user names those sites, only their jobs are kept.
  const entryRisk = j => (opts.level||'entry')==='entry' && (j.needs?.years>1 || !!j.needs?.clearance);
  const rank = (j) => j.fit.score * 2 + (j.needs?.early ? 3 : 0) + (j.needs?.years != null && j.needs.years <= 2 ? 2 : 0) + ((j.pay || j.needs?.pay) ? 1 : 0) - Math.min(4, j.fit.missing.length / 4) + (fillable(j) ? 4 : 0);
  jobs = uniqueJobs(jobs);
  jobs.sort((a, b) => Number(entryRisk(a))-Number(entryRisk(b)) || rank(b) - rank(a));
  if (namesFillable(opts.request) && jobs.some(fillable)) { const before = jobs.length; jobs = jobs.filter(fillable); left.site = before - jobs.length; }
  // Only the employers asked for ("big tech", or names), before the cut to the best few.
  const wanted = companyFilter(opts.companies);
  if (wanted) { const before = jobs.length; jobs = jobs.filter((j) => wanted(j.company)); left.company = before - jobs.length; }
  jobs = jobs.slice(0, Math.max(10, Math.min(60, Number(opts.limit) || 30)));
  // Each job's own application page and form, a few at a time (about 2 minutes for 30 jobs).
  await pool(jobs, 6, async (j) => {
    j.app = await resolveApplication(j);
    if (j.app?.closed) { j.closed = `${j.company} - ${j.title}`; j.app = null; return; }
    if (!j.app) return;
    // Already in the tracker by its form's link (fill_form records forms by link).
    if (appliedUrls.has(formUrl(j.app.apply))) { j.dealbreaker = 'already in your applications'; return; }
    const form = await coverageFor(j, opts.profile || {});
    // The full posting and its form questions, from the hiring system: dealbreakers a feed's short
    // excerpt missed ("Are you authorized to work in Australia?" was a Huntress form question).
    if (form) {
      const n = {...form.coverageNeeds};
      if(j.needs?.years>n.years || n.years==null&&j.needs?.years!=null)Object.assign(n,{years:j.needs.years,yearsText:j.needs.yearsText});
      const speaks = new Set((opts.languages || []).map((x) => String(x).toLowerCase()));
      j.dealbreaker = n.area && /must be able to work there|on-site work there/.test(n.area) ? `for ${n.area}`
        : n.languages?.some((x) => !speaks.has(x)) ? `must speak ${n.languages.join(', ')}`
          : n.clearance?.required ? `needs a ${n.clearance.text} clearance`
            : n.citizenship && opts.citizen === false ? 'requires US citizenship'
              : n.years >= ((opts.level||'entry')==='entry'?3:opts.level==='mid'?7:99) ? 'asks for too many years in the full posting' : '';
      j.needs = { ...j.needs, ...Object.fromEntries(Object.entries(n).filter(([, v]) => v != null && v !== '')) };
    }
    j.open = form?.uncovered ?? null;
  });
  // Listings with no page on the systems above (Himalayas links only to its own page, which refuses
  // automated readers): a web search for the company's posting on any hiring system.
  if (opts.search && !extraBudget.getStore()?.aborted) {
    await pool([...jobs.filter((j) => j.closed), ...jobs.filter((j) => !j.app && !j.closed)].slice(0, 14), 3, async (j) => {
      const text = String(await withinBudget(() => opts.search(`"${j.company}" "${j.title.replace(/\s*[-(|].*$/, '')}" apply`)).catch(() => ''));
      for (const m of text.matchAll(/^\d+\.\s+(.+)\n\s+(https?:\/\/\S+)/gm)) {
        const [, title, url] = m;
        if (!HIRING_SITES.test(url)) continue;
        const words = norm(j.title.replace(/\s*[-(|].*$/, '')).split(' ').filter((w) => w.length > 2);
        const page = norm(`${title} ${decodeURIComponent(url).replace(/[-_/]+/g, ' ')}`);
        if (!words.length || !words.every((w) => page.includes(w))) continue;
        // A live page on its hiring system: open, even if a board by the same name elsewhere lacked it
        // (a different company's "dmi" board didn't list DMI's iCIMS job).
        j.app = appFromUrl(url) || { ats: (url.match(HIRING_SITES) || [''])[0].split('.')[0], apply: url, found: 'web search' };
        j.closed = '';
        return;
      }
    });
  }
  left.gone = jobs.filter((j) => j.closed).map((j) => j.closed);
  jobs = jobs.filter((j) => !j.closed);
  const dropped = jobs.filter((j) => j.dealbreaker);
  left.late = dropped.map((j) => `${j.company} - ${j.title} (${j.dealbreaker})`);
  jobs = jobs.filter((j) => !j.dealbreaker);
  for(const j of jobs) if((opts.level||'entry')==='entry') {
    const n=j.needs||{};
    j.entryReview=[n.years>1?`ABOVE ENTRY LEVEL: asks ${n.yearsText||n.years+'+ years'}`:'',n.clearance?`REQUIREMENT NOT VERIFIED: clearance ${n.clearance.text}`:''].filter(Boolean).join('; ');
  }
  jobs=uniqueJobs(jobs);
  const ready = jobs.filter((j) => j.app && Array.isArray(j.open) && !j.open.length);
  const needs = jobs.filter((j) => j.app && Array.isArray(j.open) && j.open.length);
  const unknown = jobs.filter((j) => j.app && !Array.isArray(j.open));
  const noForm = jobs.filter((j) => !j.app);
  return { ready, needs, unknown, noForm, left, searched: found.counts, seconds: Math.round((Date.now() - t0) / 1000) };
}

// 2026-11-09: titles are not application identities. Syndication must not count one form twice.
export function uniqueJobs(jobs) {
  const by=new Map();
  for(const j of jobs) {
    const key=formUrl(j.app?.apply||j.url)||jobKey(j.company,j.title);
    const old=by.get(key);if(!old){by.set(key,j);continue;}
    const score=x=>x._huntGroup==='needs'?3:x._huntGroup==='ready'?2:Array.isArray(x.open)?x.open.length?3:2:x.app?1:0;
    const keep=score(j)>score(old)?j:old,other=keep===j?old:j;
    const needs={...other.needs,...keep.needs};
    if(other.needs?.years>needs.years || needs.years==null)Object.assign(needs,{years:other.needs?.years,yearsText:other.needs?.yearsText});
    if(other.needs?.clearance?.required)needs.clearance=other.needs.clearance;
    by.set(key,{...keep,needs,entryReview:[old.entryReview,j.entryReview].filter(Boolean).filter((v,i,a)=>a.indexOf(v)===i).join('; '),open:Array.isArray(keep.open)&&keep.open.length?[...new Set([...keep.open,...(other.open||[])])]:keep.open});
  }
  return [...by.values()];
}
export function dedupeHunt(r) {
  const all=uniqueJobs(['ready','needs','unknown','noForm'].flatMap(k=>r[k].map(j=>({...j,_huntGroup:k}))));
  return {...r,ready:all.filter(j=>j._huntGroup==='ready'),needs:all.filter(j=>j._huntGroup==='needs'),unknown:all.filter(j=>j._huntGroup==='unknown'),noForm:all.filter(j=>j._huntGroup==='noForm')};
}
const huntGroups=r=>{
  const groups=[['READY',r.ready,'Saved answers cover required questions; eligibility is separate.'],['NEEDS ANSWERS FROM THE USER',r.needs,'Uncovered questions stay empty.'],['NOT CHECKED',r.unknown,'Application page found; coverage not checked.'],['LISTING ONLY',r.noForm,'No direct application page found.']];
  return [false,true].flatMap(review=>groups.map(([name,jobs,note])=>[name,jobs.filter(j=>!!j.entryReview===review),note+(review?' ABOVE ENTRY LEVEL / REQUIREMENTS TO VERIFY; not confirmed qualified.':'')]));
};
const huntCounts=r=>`COUNTS (unique application links): READY=${r.ready.length}; JOBS NEEDING YOUR ANSWERS=${r.needs.length}; JOBS WITH FORMS NOT CHECKED=${r.unknown.length}; JOBS SEEN ONLY IN A LISTING=${r.noForm.length}.`;
const HUNT_TAIL='Keep these counted coverage groups and every job URL. Only READY confirms saved-answer coverage, never eligibility. For entry searches, 0–1 stated years is entry; two-year stretch jobs/clearance mentions are separated last and are NOT confirmed fits. A job needing more answers or an account can still be suitable only when its posting fits. Missing résumé skills/unknown requirements need checking. Discovery does not fill or submit; see APPLICATION OUTCOME for any separately requested filling.';
const line = (j) => {
  const n = j.needs || {};
  const req = [j.entryReview, n.yearsText ? `asks for ${n.yearsText}` : n.early ? 'entry level / early career' : 'experience not stated', n.clearance ? `clearance: ${n.clearance.text}` : '', n.citizenship ? 'US citizenship required' : '', j.pay || n.pay ? `pay: ${j.pay || n.pay}` : ''].filter(Boolean).join('; ');
  const f = j.fit || { matched: [], missing: [] };
  // The link on the job's own line: an agent's answer listed 15 jobs and dropped every link when it
  // was on the line below (lesson 14, 2026-10-20).
  return `- ${j.title} | ${j.company} | ${j.location || '?'} | ${j.app?.apply || j.url}${j.app ? ` (${j.app.ats}${j.app.account ? ', you create an account there first' : ''})` : ' (listing only)'}\n    posted ${j.posted || '?'}; ${req}\n    fits your résumé: ${f.matched.slice(0, 8).join(', ') || 'no listed skills in common'}${f.missing.length ? ` | not on your résumé: ${f.missing.slice(0, 6).join(', ')}` : ''}${j.open?.length ? `\n    questions your saved answers don't cover: ${j.open.slice(0, 5).map((q) => `"${q}"`).join('; ')}${j.open.length > 5 ? ` (+${j.open.length - 5} more)` : ''}` : ''}`;
};
// One line per job for the agent: the model sees at most 10,000 characters of a tool's result, and
// 40 jobs at four lines each ran past it, so an agent asked for big tech jobs saw only part of them
// and then failed to read the rest from job-hunt.md (2026-10-22).
const short = (j) => {
  const n = j.needs || {};
  const req = [j.entryReview, n.yearsText ? `asks for ${n.yearsText.slice(0, 50)}` : n.early ? 'entry level' : 'experience not stated', n.clearance ? `clearance: ${n.clearance.text}` : '', n.citizenship ? 'US citizenship required' : '', j.pay || n.pay ? `pay ${String(j.pay || n.pay).slice(0, 30)}` : ''].filter(Boolean).join('; ');
  // The fit as a number and the gaps, so jobs can be compared (only four skill names showed, 2026-10-24).
  const m = j.fit?.matched || [];
  const gaps = (j.fit?.missing || []).slice(0, 3);
  const fits = m.length ? `${m.length} résumé skills (${m.slice(0, 4).join(', ')}${m.length > 4 ? ', …' : ''})${gaps.length ? `; missing ${gaps.join(', ')}` : ''}` : '';
  const link = `${j.app?.apply || j.url}${j.app ? ` (${j.app.ats}${j.app.account ? ', account needed' : ''})` : ' (listing only)'}`;
  const qs = j.open?.length ? `\n    questions for the user: ${j.open.slice(0, 3).map((q) => `"${q.slice(0, 90)}"`).join('; ')}${j.open.length > 3 ? ` (+${j.open.length - 3})` : ''}` : '';
  return `- ${j.title} | ${j.company} | ${j.location || '?'} | ${link} | ${req}${fits ? ` | fits: ${fits}` : ''}${qs}`;
};
// The report for the agent fits `budget` characters: groups in order of use (READY, then the jobs
// that need the user's answers, then other application pages, then listings), each job on one line,
// and what doesn't fit is counted, with the full list in job-hunt.md (full: true, every detail).
export function formatHunt(r, { queueFile, budget = 9000, full = false } = {}) {
  r=dedupeHunt(r);
  if (!full) return formatShort(r, { queueFile, budget });
  return formatFull(r, { queueFile });
}
function formatShort(r, { queueFile, budget }) {
  const l = r.left || {};
  const why = [l.applied && `${l.applied} already applied to`, l.clearance && `${l.clearance} needing a clearance`, l.years && `${l.years} asking for too many years`, l.area && `${l.area} for other places or countries`, l.language && `${l.language} needing another language`, l.citizenship && `${l.citizenship} requiring US citizenship`, l.pay && `${l.pay} under the minimum pay`, l.late?.length && `${l.late.length} with a dealbreaker in the full posting`, l.gone?.length && `${l.gone.length} no longer on the company's own board`, l.company && `${l.company} at other companies`, l.site && `${l.site} on sites other than the ones asked for`].filter(Boolean);
  const total = r.ready.length + r.needs.length + r.unknown.length + r.noForm.length;
  const widening = r.widened ? ` Widened ${r.widened}.` : '';
  if (!total) return `No new matching jobs (searched ${r.searched.join(', ')}).${widening}${why.length ? ` Left out: ${why.join(', ')}.` : ''} Try more job titles, level "any", or location "any".`;
  const head = `${total} new jobs in ${r.seconds}s (searched ${r.searched.join(', ')}).${r.related?.length ? ` None under the titles asked for had a form the saved answers cover, so related titles were searched too: ${r.related.join(', ')}.` : ''}${why.length ? ` Left out: ${why.join(', ')}.` : ''}${queueFile ? ` Every job with full details: ${queueFile}.` : ''}`;
  const tail='\n'+HUNT_TAIL;
  const groups=huntGroups(r);
  let out = head + widening+'\n'+huntCounts(r);
  let room = budget - out.length - tail.length - 200;
  const cut = [];
  if (!r.ready.length) { const s = '\nREADY: none this time. (0 jobs). No job below is confirmed covered by the saved answers: don\'t call any of them ready or covered.'; out += s; room -= s.length; }
  for (const [title, jobs, note] of groups) {
    if (!jobs.length) continue;
    const header = `\n${title}: (${jobs.length} jobs) ${note}`;
    if (room < header.length + 80) { cut.push(`${jobs.length} ${title.split(':')[0].split(' (')[0].toLowerCase()}`); continue; }
    out += header; room -= header.length;
    let shown = 0;
    for (const j of jobs) {
      const s = `\n${short(j)}`;
      if (s.length > room) break;
      out += s; room -= s.length; shown++;
    }
    if (shown < jobs.length) cut.push(`${jobs.length - shown} more ${title.split(':')[0].split(' (')[0].toLowerCase()}`);
  }
  if (cut.length) out += `\n(Not shown here, to fit: ${cut.join(', ')}. They're in ${queueFile || 'job-hunt.md'}; read it in parts with read_file start_line, or run job_hunt again with companies or fewer titles.)`;
  return out + tail;
}
function formatFull(r, { queueFile } = {}) {
  const l = r.left || {};
  const why = [l.applied && `${l.applied} you already applied to`, l.clearance && `${l.clearance} needing a security clearance`, l.years && `${l.years} asking for too many years`, l.area && `${l.area} for people in other places or countries`, l.language && `${l.language} needing another language`, l.citizenship && `${l.citizenship} requiring US citizenship`, l.pay && `${l.pay} paying under your minimum`, l.late?.length && `${l.late.length} whose full posting or form showed a dealbreaker: ${l.late.join('; ')}`, l.gone?.length && `${l.gone.length} no longer on the company's own job board (filled or closed): ${l.gone.join('; ')}`].filter(Boolean);
  const total = r.ready.length + r.needs.length + r.unknown.length + r.noForm.length;
  const widening = r.widened ? ` Widened ${r.widened}.` : '';
  if (!total) return `No new matching jobs (searched ${r.searched.join(', ')}).${widening}${why.length ? ` Left out: ${why.join(', ')}.` : ''} Try more job titles, level "any", or location "any".`;
  return [
    `${total} new jobs in ${r.seconds}s (searched ${r.searched.join(', ')}).${r.related?.length ? ` Related titles searched too, as none asked for had a covered form: ${r.related.join(', ')}.` : ''}${why.length ? ` Left out after reading the postings: ${why.join(', ')}.` : ''}${queueFile ? ` Saved to ${queueFile}.` : ''}`,
    widening,
    huntCounts(r),
    !r.ready.length?"READY: none this time. (0 jobs). No job below is confirmed covered by the saved answers: don't call any ready.":'',
    ...huntGroups(r).filter(([,jobs])=>jobs.length).map(([name,jobs,note])=>`\n${name}: (${jobs.length} jobs) ${note}\n${jobs.map(line).join('\n')}`),
    HUNT_TAIL,
  ].filter(Boolean).join('\n');
}
