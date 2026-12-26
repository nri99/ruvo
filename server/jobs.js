// job_search: real postings with direct application links, without fighting job-board bot walls.
// In the user's sessions, job hunts took 20-40 minutes each, Indeed, Monster and SimplyHired blocked
// the browser, and the user had to ask for "actual entry-level position links". This reads public job
// data instead: remote job feeds (Jobicy, Remotive, The Muse) and companies' own career boards on
// Greenhouse and Lever (the hiring systems many companies use; each posting links straight to its
// application). Filters: entry level (drops senior, lead, manager, staff, II/III...), remote or a
// place, and the search words. Results are cached for 3 hours.
import { bigTechJobs } from './bigtech.js';
import { fromSource } from './sitehealth.js';
import { failed } from './log.js';
import { knownBoards, readBoards, rememberBoards } from './jobboards.js';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0 Safari/537.36';

// Career boards checked by default (tech and security employers that post on Greenhouse or Lever).
// Names that don't exist are skipped quietly; the user can add more with `companies`.
const GREENHOUSE = ['cloudflare', 'datadog', 'okta', 'coinbase', 'robinhood', 'stripe', 'airbnb', 'discord', 'figma', 'gitlab', 'elastic', 'mongodb', 'twilio', 'dropbox', 'reddit', 'pinterest', 'lyft', 'instacart', 'samsara', 'rubrik', 'huntress', 'abnormalsecurity', 'tanium', 'arcticwolf', 'redcanary', 'expel', 'chainguard', 'vanta', 'drata', 'axonius', 'wiz', 'snyk', 'lacework', 'netskope', 'zscaler', 'sentinelone', 'recordedfuture', 'bugcrowd', 'hackerone', 'blackbaud', 'anduril', 'asana', 'duolingo', 'grammarly'];
const LEVER = ['palantir', 'spotify', 'kraken', 'nerdwallet', 'shieldai', 'whoop', 'binance'];
// Employers posting IT support and help desk jobs (a probe of public boards, 2026-11-06): Ashby's boards
// weren't searched at all, and the security-company boards above rarely post entry-level support jobs.
const GREENHOUSE_IT = ['trace3', 'expel', 'ziprecruiter', 'zocdoc', 'mercury', 'justworks', '6sense', 'affirm'];
const ASHBY = ['elevenlabs', 'drata', 'vanta', 'linear', 'notion', 'openai', 'plaid', 'sentry', 'supabase', 'alloy', 'ramp', 'deel', 'zapier', 'retool', 'airtable', 'rippling'];

const cache = new Map(); // url -> { at, data }
const deadCache = new Map(); // url -> { at, status }
// Tests load recorded raw feed responses here, so each feed's reading is tested on its real format.
export const primeCache = (url, data) => { deadCache.delete(url); cache.set(url, { at: Date.now(), data }); };
export const clearDeadCache = () => deadCache.clear();
async function getJson(url, ttl = 3 * 3600 * 1000, signal = null) {
  const hit = cache.get(url);
  if (hit && Date.now() - hit.at < ttl) return hit.data;
  const dead = deadCache.get(url);
  if (dead && Date.now() - dead.at < ttl) throw Object.assign(new Error(`${dead.status}`), { status: dead.status, cached: true });
  const res = await fetch(url, { headers: { 'user-agent': UA, accept: 'application/json' }, signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(20000)]) : AbortSignal.timeout(20000) });
  if (!res.ok) {
    if (res.status === 404 || res.status === 410) deadCache.set(url, { at: Date.now(), status: res.status });
    throw Object.assign(new Error(`${res.status}`), { status: res.status });
  }
  const data = await res.json();
  cache.set(url, { at: Date.now(), data });
  return data;
}
// Many small requests at once, without waiting for the last few: when 90% have answered, the rest get `graceMs` more and are
// then stopped and counted. One company's 43 MB list held every job search up for its whole 20-second limit (2026-12-24).
export async function withoutStragglers(asks, { share = 0.9, graceMs = 3000 } = {}) {
  const stop = new AbortController(), done = []; let left = asks.length, late = 0, timer = null, finish;
  if (!left) return { done, late };
  const over = new Promise((r) => { finish = r; });
  asks.forEach((ask, i) => Promise.resolve().then(() => ask(stop.signal)).then((v) => { done[i] = v; }, () => { /* a board that is gone or fails has no jobs */ }).finally(() => {
    if (!--left) finish(); else if (!timer && left <= asks.length * (1 - share)) timer = setTimeout(() => { late = left; finish(); stop.abort(); }, graceMs);
  }));
  await over; clearTimeout(timer);
  return { done: done.filter((x) => x !== undefined), late };
}
// The same for a list that is asked for with a form (Workday).
async function postJson(url, body, ttl = 3 * 3600 * 1000) {
  const key = `${url} ${JSON.stringify(body)}`, hit = cache.get(key);
  if (hit && Date.now() - hit.at < ttl) return hit.data;
  const res = await fetch(url, { method: 'POST', headers: { 'user-agent': UA, accept: 'application/json', 'content-type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(20000) });
  if (!res.ok) throw Object.assign(new Error(`${res.status}`), { status: res.status });
  const data = await res.json();
  cache.set(key, { at: Date.now(), data });
  return data;
}
async function getText(url, ttl = 3 * 3600 * 1000) {
  const hit = cache.get(url);
  if (hit && Date.now() - hit.at < ttl) return hit.data;
  const dead = deadCache.get(url);
  if (dead && Date.now() - dead.at < ttl) throw Object.assign(new Error(`${dead.status}`), { status: dead.status, cached: true });
  const res = await fetch(url, { headers: { 'user-agent': UA }, signal: AbortSignal.timeout(20000) });
  if (!res.ok) {
    if (res.status === 404 || res.status === 410) deadCache.set(url, { at: Date.now(), status: res.status });
    throw Object.assign(new Error(`${res.status}`), { status: res.status });
  }
  const data = await res.text();
  cache.set(url, { at: Date.now(), data });
  return data;
}
// We Work Remotely's category feeds (RSS), every field.
const WWR = ['remote-customer-support-jobs', 'remote-devops-sysadmin-jobs', 'remote-programming-jobs', 'remote-full-stack-programming-jobs', 'remote-back-end-programming-jobs', 'remote-design-jobs', 'remote-sales-and-marketing-jobs', 'remote-management-and-finance-jobs', 'remote-product-jobs', 'all-other-remote-jobs'];
const tag = (item, name) => decode((item.match(new RegExp(`<${name}>([\\s\\S]*?)</${name}>`)) || [])[1] || '').replace(/^<!\[CDATA\[|\]\]>$/g, '').trim();
const strip = (s) => String(s || '').replace(/<[^>]+>/g, ' ').replace(/&[a-z#0-9]+;/gi, ' ').replace(/\s+/g, ' ').trim();

// Each source -> [{ title, company, location, url, posted, source, remote }]
const sources = {
  async jobicy(q) {
    const d = await getJson(`https://jobicy.com/api/v2/remote-jobs?count=50${q.tag ? `&tag=${encodeURIComponent(q.tag)}` : ''}`);
    return (d.jobs || []).map((j) => ({ title: j.jobTitle, company: j.companyName, location: `Remote (${j.jobGeo || 'anywhere'})`, url: j.url, posted: String(j.pubDate || '').slice(0, 10), source: 'Jobicy', remote: true, level: j.jobLevel, desc: j.jobDescription || j.jobExcerpt || '' }));
  },
  async remotive(q) {
    const d = await getJson(`https://remotive.com/api/remote-jobs?limit=100${q.words.length ? `&search=${encodeURIComponent(q.words.slice(0, 2).join(' '))}` : ''}`);
    return (d.jobs || []).map((j) => ({ title: j.title, company: j.company_name, location: `Remote (${j.candidate_required_location || 'anywhere'})`, url: j.url, posted: String(j.publication_date || '').slice(0, 10), source: 'Remotive', remote: true, desc: j.description || '', pay: j.salary || '' }));
  },
  async themuse() {
    const out = [];
    for (let page = 0; page < 3; page++) {
      const d = await getJson(`https://www.themuse.com/api/public/jobs?page=${page}&level=Entry%20Level&category=Computer%20and%20IT&category=Data%20and%20Analytics&category=IT`);
      for (const j of d.results || []) out.push({ title: j.name, company: j.company?.name, location: (j.locations || []).map((l) => l.name).join('; '), url: j.refs?.landing_page, posted: String(j.publication_date || '').slice(0, 10), source: 'The Muse', remote: (j.locations || []).some((l) => /remote|flexible/i.test(l.name)), level: 'Entry', desc: j.contents || '' });
      if (page + 1 >= (d.page_count || 0)) break;
    }
    return out;
  },
  // Remote jobs in every field (nursing, support, security...), searched by title, US-eligible.
  async himalayas(q) {
    const out = [];
    for (const t of q.titles.slice(0, 4)) {
      const d = await getJson(`https://himalayas.app/jobs/api/search?q=${encodeURIComponent(t.join(' '))}&country=US&limit=40`);
      for (const j of d.jobs || []) out.push({ title: j.title, company: j.companyName, location: `Remote (${(j.locationRestrictions || []).join(', ') || 'anywhere'})`, url: j.applicationLink || j.guid, posted: j.pubDate ? new Date(j.pubDate * (j.pubDate < 1e12 ? 1000 : 1)).toISOString().slice(0, 10) : '', source: 'Himalayas', remote: true, level: (j.seniority || []).join(' '), desc: j.description || '', payAbroad: j.currency && j.currency !== 'USD' ? j.currency : '', pay: !j.currency || j.currency === 'USD' ? payRange(j.minSalary, j.maxSalary, j.salaryPeriod) : '' });
    }
    return out;
  },
  // More remote feeds (2026-10-19, "so good that no one has to look for jobs again"): RemoteOK,
  // Working Nomads and We Work Remotely, each in every field.
  async remoteok(q) {
    // RemoteOK tags are single words ("support", "security"): "help-desk" found nothing.
    const tags = [...new Set(q.titles.flat().filter((w) => w.length > 2 && !['analyst', 'specialist', 'engineer', 'technician', 'junior', 'level', 'tier'].includes(w)))].slice(0, 4);
    const lists = await Promise.all((tags.length ? tags : ['']).map((t) => getJson(`https://remoteok.com/api${t ? `?tag=${encodeURIComponent(t)}` : ''}`).catch(() => [])));
    return lists.flat().filter((j) => j && j.position).map((j) => ({ title: decode(j.position), company: j.company, location: `Remote (${j.location || 'anywhere'})`, url: j.url, posted: String(j.date || '').slice(0, 10), source: 'RemoteOK', remote: true, desc: j.description || '', pay: payRange(j.salary_min, j.salary_max) }));
  },
  async workingnomads() {
    const d = await getJson('https://www.workingnomads.com/api/exposed_jobs/');
    return (Array.isArray(d) ? d : []).map((j) => ({ title: j.title, company: j.company_name, location: `Remote (${j.location || 'anywhere'})`, url: j.url, posted: String(j.pub_date || '').slice(0, 10), source: 'Working Nomads', remote: true, desc: j.description || '' }));
  },
  async weworkremotely() {
    const feeds = await Promise.all(WWR.map((c) => getText(`https://weworkremotely.com/categories/${c}.rss`).catch((e) => (e?.cached ? '' : failed('jobs:weworkremotely', '')(e)))));
    return feeds.flatMap((x) => x.split('<item>').slice(1)).map((it) => {
      const [company, ...rest] = tag(it, 'title').split(': ');
      const posted = tag(it, 'pubDate');
      return { title: rest.join(': ') || company, company: rest.length ? company : '', location: `Remote (${tag(it, 'region') || 'anywhere'})`, url: tag(it, 'link') || tag(it, 'guid'), posted: posted ? new Date(posted).toISOString().slice(0, 10) : '', source: 'We Work Remotely', remote: true, desc: tag(it, 'description') };
    });
  },
  // Local jobs in any field: a web search aimed at the hiring systems employers post on (Workday,
  // iCIMS, Greenhouse, Lever...), keeping only links to those systems (each is a real posting page).
  async hiring(q) {
    if (!q.search) return [];
    // Remote too: it ran only for a town, so every remote hunt got 0 from it (2026-10-24).
    // Anywhere in the US isn't only remote (2026-12-23).
    const where = q.place || (q.anywhere ? 'United States' : 'remote');
    const out = [];
    // One site per search: search engines often ignore "site:a OR site:b" (a nurse search found 1 posting).
    const sites = ['myworkdayjobs.com', 'icims.com', 'jobs.lever.co', 'greenhouse.io', 'jobs.ashbyhq.com', 'jobs.smartrecruiters.com'];
    // Two more systems a day in turn: what they show is remembered, and those boards are then read in full every day.
    const turn = ['apply.workable.com', 'bamboohr.com/careers', 'breezy.hr/p', 'pinpointhq.com', 'applytojob.com', 'ats.rippling.com'], d = Math.floor(Date.now() / 86400000) % 3;
    sites.push(...turn.slice(d * 2, d * 2 + 2));
    const queries = q.titles.slice(0, 2).flatMap((t) => sites.map((s) => `${t.join(' ')} ${where} site:${s}`));
    const pages = await Promise.all(queries.map((s) => q.search(s).catch(failed('jobs:search', ''))));
    for (const page of pages) {
      const text = String(page);
      for (const m of text.matchAll(/^\d+\.\s+(.+)\n\s+(https?:\/\/\S+)\n\s*(.*)$/gm)) {
        const [, title, url, snippet] = m;
        if (!ATS.test(url) || /search for jobs|careers? (home|site)|job search|^jobs at/i.test(title)) continue;
        const company = (url.match(/\/\/([\w-]+)\.(?:wd\d+\.myworkdayjobs|icims)\.com/) || url.match(/(?:lever\.co|greenhouse\.io|smartrecruiters\.com|ashbyhq\.com|workable\.com|rippling\.com)\/([\w-]+)/) || url.match(/\/\/([\w-]+)\.(?:bamboohr\.com|breezy\.hr|pinpointhq\.com|applytojob\.com)/) || [])[1] || '';
        // The place comes from the search, not the posting: say so, and use the posting's own words if
        // its link or snippet names a place.
        const named = (`${url} ${snippet}`.match(STATE_NAMED) || [])[0];
        const remote = /remote|work from home|telecommut/i.test(`${title} ${snippet} ${url}`);
        // Search titles carry the site's words ("Job Application for X at Y - Greenhouse", "X - Myworkdayjobs.com"),
        // which kept the same job twice and read badly.
        const clean = title.replace(/^job application for\s+/i, '').replace(/\s*[-|–]\s*(careers?|jobs?|workday|myworkdayjobs\.com|icims|greenhouse|lever|ashby|smartrecruiters)\b.*$/i, '').replace(/\s+at\s+[^-|–]+$/i, '').replace(/^[^-–|]+\s[-–]\s(?=[A-Z])/, (m) => (/\b(inc|llc|technologies|group|corp)\b/i.test(m) ? '' : m)).replace(/\s+in$/i, '').trim();
        out.push({ title: clean, company, location: named ? `${named} (from the listing)` : remote ? 'Remote (from the listing)' : `not confirmed (found searching ${where}; open the link)`, url, posted: '', source: 'Web (hiring sites)', remote });
      }
    }
    // Search engines keep closed postings (a hospice RN job found this way was gone): keep only links
    // that still open a posting.
    // Forms that open without an account (Lever, Greenhouse, Ashby) first: Workday links, searched first,
    // took all 30 places and the help desk hunt had one fillable form (apply-g1, 2026-11-06).
    const noAccount = (u) => /lever\.co|greenhouse\.io|ashbyhq\.com/i.test(u);
    const unique = [...new Map(out.map((j) => [j.url, j])).values()].sort((a, b) => noAccount(b.url) - noAccount(a.url)).slice(0, 30);
    const open = await Promise.all(unique.map(async (j) => {
      try {
        const r = await fetch(j.url, { headers: { 'user-agent': UA }, redirect: 'follow', signal: AbortSignal.timeout(12000) });
        if ([404, 410].includes(r.status)) return false;
        if (!r.ok) return true; // blocked or rate-limited: can't tell, keep it
        return !/no longer (accepting|available)|position (has been )?(filled|closed)|job (is )?(not found|expired|closed)|this job has expired|page you are looking for/i.test((await r.text()).slice(0, 150000));
      } catch { return true; }
    }));
    return unique.filter((_, i) => open[i]);
  },
  // Big tech companies' own hiring sites (bigtech.js): Amazon, Google, Nvidia, Salesforce, Adobe,
  // Intel, HP, PayPal, Visa, Mastercard, Workday, Capital One, Cisco.
  async bigtech(q) {
    return bigTechJobs(q);
  },
  // Remembered boards of the other hiring systems (jobboards.js): SmartRecruiters, Workable, Workday, BambooHR, Breezy, Pinpoint.
  async moreboards(q) {
    return readBoards(q.titles, { get: getJson, post: postJson });
  },
  async boards(q) {
    const gh = [...new Set([...GREENHOUSE, ...GREENHOUSE_IT, ...knownBoards('greenhouse'), ...q.companies])];
    const ash = [...new Set([...ASHBY, ...knownBoards('ashby'), ...q.companies])];
    const lv = [...new Set([...LEVER, ...knownBoards('lever'), ...q.companies])];
    const asks = [
      ...gh.map((c) => async (signal) => (await getJson(`https://boards-api.greenhouse.io/v1/boards/${encodeURIComponent(c)}/jobs`, undefined, signal)).jobs.map((j) => ({ title: j.title, company: c, location: j.location?.name || '', url: j.absolute_url, posted: String(j.updated_at || '').slice(0, 10), source: 'Greenhouse', remote: /remote/i.test(j.location?.name || ''), gh: `${c}/jobs/${j.id}` }))),
      ...lv.map((c) => async (signal) => (await getJson(`https://api.lever.co/v0/postings/${encodeURIComponent(c)}?mode=json`, undefined, signal)).map((j) => ({ title: j.text, company: c, location: j.categories?.location || '', url: j.hostedUrl, posted: j.createdAt ? new Date(j.createdAt).toISOString().slice(0, 10) : '', source: 'Lever', remote: /remote/i.test(`${j.categories?.location} ${j.workplaceType}`), desc: [j.descriptionPlain, ...(j.lists || []).map((l) => `${l.text}\n${l.content}`), j.additionalPlain].join('\n') }))),
      ...ash.map((c) => async (signal) => (await getJson(`https://api.ashbyhq.com/posting-api/job-board/${encodeURIComponent(c)}`, undefined, signal)).jobs.filter((j) => j.isListed !== false).map((j) => ({ title: j.title, company: c, location: [j.location, ...(j.secondaryLocations || []).map((l) => l.location)].filter(Boolean).join('; '), url: j.jobUrl, posted: String(j.publishedAt || '').slice(0, 10), source: 'Ashby', remote: !!j.isRemote || /remote/i.test(`${j.location} ${j.workplaceType}`), desc: j.descriptionPlain || '' }))),
    ];
    const { done, late } = await withoutStragglers(asks);
    return Object.assign(done.flat(), { late });
  },
};

// Employers' own hiring systems: a link here is the real application. Job boards (Himalayas, Remotive...)
// link to their own page, and Himalayas shows automated readers a bot check (403), so the employer link
// behind it can't be read: l14 answers were full of board links (2026-10-24).
export const DIRECT_APPLY = /greenhouse\.io|lever\.co|ashbyhq\.com|workable\.com|smartrecruiters\.com|recruitee\.com|bamboohr\.com|breezy\.hr|myworkdayjobs|icims\.com|rippling\.com|jobvite\.com|paylocity\.com|ultipro\.com|adp\.com|applytojob\.com|jazzhr\.com|dayforcehcm\.com|successfactors|taleo\.net|oraclecloud\.com|teamtailor\.com|pinpointhq\.com|paycomonline\.net|careers-page\.com/i;
const ATS = /myworkdayjobs\.com|icims\.com|jobs\.lever\.co|greenhouse\.io|smartrecruiters\.com|jobs\.ashbyhq\.com|apply\.workable\.com|\.bamboohr\.com|\.breezy\.hr|\.pinpointhq\.com|\.applytojob\.com|ats\.rippling\.com/i;
const SENIOR = /\b(senior|sr\.?|lead|principal|staff|manager|director|head|architect|vp|vice president|chief|distinguished|fellow|ii|iii|iv|2|3|expert|specialist ii|intermediate|mid-level|mid level|experienced)\b/i;
// Mid level (a few years in): II-level and "experienced" roles are fine; leads, seniors and managers aren't.
const ABOVE_MID = /\b(senior|sr\.?|lead|principal|staff|manager|director|head|architect|vp|vice president|chief|distinguished|fellow|iii|iv|3)\b/i;
const ENTRY = /\b(junior|jr\.?|entry|associate|intern(ship)?|graduate|new grad|apprentice|trainee|level 1|tier 1|analyst i|engineer i|technician|i)\b/i;
// Every state (it had 18, the ones the user's own searches named, so a job hunt in Ohio or Oregon
// couldn't match its state: 2026-10-24).
const US_STATES = { al: 'alabama', ak: 'alaska', az: 'arizona', ar: 'arkansas', ca: 'california', co: 'colorado', ct: 'connecticut', de: 'delaware', dc: 'district of columbia', fl: 'florida', ga: 'georgia', hi: 'hawaii', id: 'idaho', il: 'illinois', in: 'indiana', ia: 'iowa', ks: 'kansas', ky: 'kentucky', la: 'louisiana', me: 'maine', md: 'maryland', ma: 'massachusetts', mi: 'michigan', mn: 'minnesota', ms: 'mississippi', mo: 'missouri', mt: 'montana', ne: 'nebraska', nv: 'nevada', nh: 'new hampshire', nj: 'new jersey', nm: 'new mexico', ny: 'new york', nc: 'north carolina', nd: 'north dakota', oh: 'ohio', ok: 'oklahoma', or: 'oregon', pa: 'pennsylvania', ri: 'rhode island', sc: 'south carolina', sd: 'south dakota', tn: 'tennessee', tx: 'texas', ut: 'utah', vt: 'vermont', va: 'virginia', wa: 'washington', wv: 'west virginia', wi: 'wisconsin', wy: 'wyoming' };
const STATE_NAMED = new RegExp(`\\b([A-Z][a-z]+(?:[ -][A-Z][a-z]+)?),?\\s+(${Object.keys(US_STATES).map((s) => s.toUpperCase()).join('|')}|${Object.values(US_STATES).map((s) => s.replace(/\b\w/g, (c) => c.toUpperCase())).join('|')})\\b`);

// What a posting itself asks for, read from its description: the years of experience (the first
// requirement that names them), a security clearance, a rule on where the person must live, and the pay.
// Asked for "actual entry-level" remote jobs (2026-10-18), an agent listed SOC jobs needing a Secret
// clearance, one open only to people in Guam or Hawaii, one for Atlanta residents and one asking for 5
// years and Top Secret, all as "entry level, no clearance": the listings' titles said none of that, only
// the postings did. Returns { years, yearsText, early, clearance: { text, required }, area, pay }.
const decode = (s) => String(s || '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;|&rsquo;/g, "'").replace(/&amp;/g, '&');
const US_WIDE = /\b(u\.?s\.?a?\.?|united states|anywhere|any state|all (50 )?states|nationwide|the us|the u\.s)\b/i;
export function postingNeeds(desc = '', title = '') {
  const t = strip(decode(desc).replace(/&#(8211|8212|x2013|x2014);|&[nm]dash;/gi, '-').replace(/<\/(li|p|h\d|div)>|<br\s*\/?>/gi, '. '));
  const out = {};
  if (/\b(entry[- ]level|early[- ]career|no (prior |previous )?experience (is )?(required|needed|necessary)|new grads?|recent (college )?graduates?)\b/i.test(t)) out.early = true;
  // "N years ... experience", skipping the company's own history ("a company with more than 20 years of
  // professional experience", "17 years of hospitality data").
  for (const m of t.matchAll(/\b(\d{1,2})\)?\s*\+?\s*(?:(?:-|–|to)\s*\(?\d{1,2}\)?\s*\+?\s*)?(?:years?|yrs?)\b['’]?\s*(?:of\s+)?(?:[\w/&,.()+-]+\s+){0,8}?(?:experience|exp\b)/gi)) {
    const before = t.slice(Math.max(0, m.index - 70), m.index);
    if (/\b(we|we're|our|company|firm|founded|history|has|have been)\b/i.test(before) && !/\b(you|candidates?|applicants?|requir|must|need|minimum|at least|qualif|bring|have:)/i.test(before)) continue;
    // "Three (3) to five (5) years": the lower end, which the pattern above missed for a closing bracket and a word between.
    const low = before.match(/\b(\d{1,2})\)?\s*(?:-|–|to)\s*(?:[a-z-]+\s*)?\(?$/i);
    // "An associate's degree or 5+ years": one or the other, and the degree is the shorter way.
    if (/\bdegree\b[^.;]{0,60}\bor\s+(?:at least |a minimum of )?$/i.test(before) && !/\bmaster|\bph\.?d/i.test(before)) continue;
    out.years = low ? Number(low[1]) : Number(m[1]);
    out.yearsText = m[0].replace(/\s+/g, ' ').slice(0, 90);
    break;
  }
  const c = t.match(/[^.]{0,80}\b(ts\/sci|top secret|secrete?|public trust)\b(?![- ]?(management|manager|scanning|store|vault|rotation|detection|sprawl|s)\b)[^.]{0,80}/i);
  if (c && /clearance|ts\/sci|top secret|public trust/i.test(c[0])) {
    const s = c[0].trim();
    // "Clearance Required: Ability to Obtain Public Trust" is a background check the employer starts after
    // the offer, not a clearance to already hold: Guidehouse's remote service desk job was left out
    // for it (2026-10-24). Only an active/current one, or one to have before starting, rules a job out.
    // "Active" only next to the clearance: "Administer Windows Servers (Active Directory)" beside the
    // clearance line made Guidehouse's Public Trust look active-only (2026-10-24).
    const held = /\b(active|current|existing)\s+(?:\w+\s+){0,2}(clearance|secret|top secret|ts\/sci|public trust)|\b(clearance|public trust)\s*:?\s*(active|current)\b/i.test(s);
    const toObtain = /\b(obtain|eligib|able to (get|acquire))/i.test(s) && !held;
    const required = !toObtain && (held || /\b(required|must (have|hold|possess|maintain)|minimum)\b/i.test(s)) && !/\b(preferred|a plus|nice to have|desired)\b/i.test(s);
    out.clearance = { text: `${/top secret|ts\/sci/i.test(s) ? 'Top Secret' : /public trust/i.test(s) ? 'Public Trust' : 'Secret'}${required ? ' (required)' : /obtain|eligib/i.test(s) ? ' (must be able to get one)' : ' (mentioned)'}`, required };
  }
  const a = t.match(/(?:must (?:reside|live|be located|be based)|(?:open|available) (?:only )?to (?:candidates|applicants) (?:residing|located|based|who live)|(?:candidates|applicants) must (?:reside|live|be located|be based))\s*(?:in|within)?\s*([^.;]{3,90})/i)
    || title.match(/\b[Rr]emote[- ](?:in|from)\s+([A-Z]{2}(?:,\s*(?:or\s+)?[A-Z]{2})+[^)]*)/) || title.match(/\b(?:remote|located)\b[^)]*?\b((?:mid-atlantic|northeast|southeast|north central|south central|west coast|east coast|midwest)\b[^)]*)/i);
  if (a && !US_WIDE.test(a[1])) out.area = a[1].trim().replace(/\s+/g, ' ');
  // Listed as US remote, but the work is abroad ("gelegentliche Vor-Ort-Einsätze in Deutschland").
  const abroad = t.match(/\b(?:on-?site|vor-ort|in-office|in the office)[^.]{0,80}?\b(germany|deutschland|united kingdom|canada|india|ireland|netherlands|poland|philippines|mexico|brazil)\b/i);
  if (!out.area && abroad) out.area = `${abroad[1]} (the posting has on-site work there)`;
  // A role for another country's workers ("authorized to work in Australia": Huntress, 2026-10-19).
  const country = `${title}. ${t}`.match(/\b(?:authori[sz]ed|eligible|entitled|right|permitted) to work (?:in |for an? (?:employer in )?)(?:the )?(australia|australian|canada|canadian|united kingdom|uk|britain|ireland|india|germany|philippines|new zealand|singapore|mexico|brazil|south africa|netherlands|poland|spain|france)\b/i);
  if (!out.area && country) out.area = `${country[1].replace(/n$/i, '').replace(/^uk$/i, 'United Kingdom')} (must be able to work there)`;
  // "Technical Support Engineer | D2B | Remote (Africa Only)" reached a US user's list (2026-11-15): a "(<place> only)" tag.
  const only = `${title} ${t}`.match(/\(\s*(?:remote\s*[-:,]?\s*)?([A-Za-z][A-Za-z ,/&.-]{1,40}?)\s+only\s*\)/i);
  if (!out.area && only && !US_WIDE.test(only[1]) && !/^(us|usa|u\.s\.?|united states|remote|full[- ]time|part[- ]time|contract)$/i.test(only[1].trim())) out.area = only[1].trim();
  // Languages the job needs besides English ("Junior Help Desk Agent (Bilingual-Spanish)": Makpar).
  const LANG = 'spanish|french|german|portuguese|mandarin|chinese|cantonese|japanese|korean|arabic|italian|dutch|russian|hindi|vietnamese|tagalog|polish|hebrew|turkish|haitian creole|creole|asl|american sign language';
  const langs = new Set();
  for (const m of `${title}. ${t}`.matchAll(new RegExp(`\\b(?:bilingual|fluen(?:t|cy)|native|proficien(?:t|cy)|speak(?:s|ing)?|written and (?:verbal|spoken))\\b[^.;]{0,40}?\\b(${LANG})\\b|\\b(${LANG})\\b[^.;]{0,25}?\\b(?:required|fluency|speaking|speaker|bilingual|proficiency)\\b`, 'gi'))) {
    const s = m[0];
    const lang = (m[1] || m[2]).toLowerCase();
    if (/\b(preferred|a plus|nice to have|bonus|desired|helpful)\b/i.test(t.slice(m.index, m.index + s.length + 40))) continue;
    langs.add(lang === 'chinese' ? 'mandarin' : lang);
  }
  if (langs.size) out.languages = [...langs];
  // US citizenship required (many government contractors), not just work authorization.
  if (/\b(?:must be|only)\b[^.]{0,20}\b(?:u\.?s\.?|united states|american) citizens?\b|\b(?:u\.?s\.?|united states) citizenship (?:is )?(?:required|mandatory|needed)|\brequires? (?:u\.?s\.?|united states) citizenship\b/i.test(t)) out.citizenship = true;
  out.pay = (t.match(/\$\s?\d{2,3}(?:,\d{3})?(?:\.\d+)?\s*[kK]?\s*(?:-|–|—|to)\s*\$?\s?\d{2,3}(?:,\d{3})?(?:\.\d+)?\s*[kK]?(?:\s*(?:\/|per|an?)\s*(?:hour|hr|year|yr))?/) || [])[0] || '';
  return out;
}

// Whether a posting's link names another country ("…/job/Spain---Remote/IT-Help-Desk-Technician").
// Behind a dash too when it ends its part ("Remote-Brazil/", "Halyard-India/": both were filled in, 2026-12-24), never New Mexico.
export const abroadLink = (u) => { let d = String(u || ''); try { d = decodeURIComponent(d); } catch {} return /[/_](poland|polska|india|philippines|uk|united[-_]kingdom|canada|mexico|germany|deutschland|france|spain|netherlands|ireland|brazil|argentina|colombia|singapore|australia|japan|romania|portugal|czech|hungary|ukraine|nigeria|kenya|pakistan|vietnam|indonesia|malaysia|emea|apac|latam)(?=[/_?#-]|$)|(?<!\bnew)-(poland|india|philippines|uk|united[-_]kingdom|canada|mexico|germany|france|spain|netherlands|ireland|brazil|argentina|colombia|singapore|australia|japan|taiwan|romania|portugal|malaysia|emea|apac|latam)(?=[/_?#]|$)/i.test(d); };

// languages: what the person speaks besides English; citizen: true / false / null (unknown).
export async function searchJobs({ query = '', level = 'entry', location = '', companies = [], limit = 25, search = null, days = 0, request = null, languages = [], citizen = null, head: headSize = 80, recorded = null, lookup = null } = {}) {
  // recorded: { source: [jobs] } saved from the real feeds, for tests: no network, no site-health records.
  // lookup: what finds employers' own links (employerLinks; tests hand in their own).
  const from = recorded ? Object.fromEntries(Object.entries(recorded).map(([n, list]) => [n, async () => list.map((j) => ({ ...j }))])) : sources;
  const words = String(query).toLowerCase().match(/[a-z0-9+#]{2,}/g)?.filter((w) => !['jobs', 'job', 'position', 'positions', 'role', 'roles', 'entry', 'level', 'remote', 'the', 'and', 'for'].includes(w)) || [];
  // The query is one or more job titles separated by commas ("SOC analyst, help desk, IT support"): a
  // posting matches a title when every word of it is in the posting's title, as a whole word (so "help
  // desk" doesn't match a sales "SE Desk" job). Plurals and short forms count ("analysts", "security"
  // for "cybersecurity").
  const titles = String(query).toLowerCase().split(/,|;|\/|\bor\b|\|/).map((p) => p.match(/[a-z0-9+#]{2,}/g)?.filter((w) => !['jobs', 'job', 'position', 'positions', 'role', 'roles', 'entry', 'level', 'remote', 'the', 'and', 'for', 'in', 'at'].includes(w)) || []).filter((p) => p.length);
  const place = String(location || '').replace(/\b(or|and)?\s*remote\b|\bany\b/gi, '').replace(/[^\w ,.-]/g, '').trim();
  const q = { words, titles, place, anywhere: /^\s*any\s*$/i.test(location), search, tag: words[0], companies: (Array.isArray(companies) ? companies : String(companies).split(/\s*[,;]\s*/)).map((c) => String(c).toLowerCase().replace(/[^a-z0-9-]/g, '')).filter(Boolean).slice(0, 20) };
  // Each source is recorded (sitehealth.js): one that keeps failing rests and is tried again later.
  const settled = await Promise.allSettled(Object.entries(from).map(async ([name, fn]) => {
    const r = recorded ? { value: await fn(q) } : await fromSource(`jobs:${name}`, () => fn(q));
    if (r.error) throw new Error(r.error);
    return { name, jobs: r.value, skipped: r.skipped, late: r.value?.late };
  }));
  const counts = settled.map((r) => (r.status === 'fulfilled' ? `${r.value.name} ${r.value.skipped ? 'resting (failing lately)' : r.value.jobs.length}${r.value.late ? ` (${r.value.late} too slow, left out)` : ''}` : `${Object.keys(from)[settled.indexOf(r)]} failed`));
  let jobs = settled.flatMap((r) => (r.status === 'fulfilled' ? r.value.jobs : [])).filter((j) => j.title && j.url);
  if (!recorded) rememberBoards(jobs.map((j) => j.url));
  const has = (title, w) => new RegExp(`\\b${w.replace(/[+#]/g, '\\$&').replace(/s$/, '')}s?\\b`).test(title) || (w === 'cybersecurity' && /\b(cyber|security)\b/.test(title));
  if (titles.length) {
    // In one town few jobs are posted, and an employer words them its own way: a college's "Technology Support Technician"
    // was found by neither "help desk technician" nor "IT support" (2026-12-24). The same work under another name counts there,
    // after the titles asked for.
    const others = q.place ? (await import('./jobhunt.js')).relatedTitles(titles.map((p) => p.join(' ')).join(', ')).map((t) => t.toLowerCase().split(/\s+/)) : [];
    jobs = jobs.map((j) => {
      const t = j.title.toLowerCase();
      const best = Math.max(...titles.map((p) => (p.every((w) => has(t, w)) ? p.length : 0))) || (others.some((p) => p.every((w) => has(t, w))) ? 0.5 : 0);
      return { ...j, hits: best };
    }).filter((j) => j.hits > 0);
  }
  if (level === 'entry') jobs = jobs.filter((j) => !SENIOR.test(j.title) && !/senior|lead|manager|director|executive/i.test(j.level || ''));
  // Internships only when asked: "5 actual entry-level cybersecurity jobs" (lesson 13) came back as four
  // internships and one junior role, and an agent then put "intern" in its own search. The person's
  // request decides when the tool has it.
  if (!/\bintern(ship)?s?\b|co-?op/i.test(request ?? query)) jobs = jobs.filter((j) => !/\b(intern(ship)?s?|co-?op)\b/i.test(j.title));
  // "New jobs from the last 2 days" (job alerts): postings without a date are left out. For a week or
  // more, the hiring-site results stay (they carry no date, but each link was checked to still open a
  // posting): a 30-day hunt dropped all 29 of them (2026-10-24).
  if (Number(days) > 0) {
    const since = new Date(Date.now() - Number(days) * 86400000).toISOString().slice(0, 10);
    jobs = jobs.filter((j) => (j.posted ? j.posted >= since : Number(days) >= 7 && /^(Web \(hiring sites\)|BambooHR|Pinpoint)$/.test(j.source))) /* these two list only what is open now, without dates */;
  }
  if (level === 'mid') jobs = jobs.filter((j) => !ABOVE_MID.test(j.title) && !/senior|lead|manager|director|executive/i.test(j.level || ''));
  const loc = String(location || '').toLowerCase().trim();
  // A careers-site link naming another country ("…myworkdayjobs.com/en-US/onestepahead_Poland/job/Junior-Security-Analyst",
  // listed as "Remote"): offered for a US remote search (l13-entry-remote, 2026-12-18). The only such link in every saved
  // job search was that one.
  const linkAbroad = abroadLink;
  // "any" is anywhere in the US, on-site or remote: a US job hunt listed IT jobs in Dublin and Mexico
  // City (2026-10-22). A job whose location names only another country goes.
  if (loc === 'any') {
    const ABROAD = /\b(ireland|dublin|united kingdom|uk|london|england|scotland|mexico|canada|toronto|vancouver|india|bengaluru|bangalore|hyderabad|germany|berlin|france|paris|spain|madrid|netherlands|amsterdam|poland|brazil|argentina|colombia|philippines|singapore|australia|sydney|japan|tokyo|israel|tel aviv|korea|china|shanghai|hong kong|uae|dubai|emea|apac|latam|europe|costa rica|portugal|lisbon|romania|sweden|switzerland|italy|czech|ukraine)\b/i;
    const US_HERE = /\b(us|usa|united states|remote[- ]us|north america|americas)\b|\b(alabama|alaska|arizona|arkansas|california|colorado|connecticut|delaware|florida|georgia|hawaii|idaho|illinois|indiana|iowa|kansas|kentucky|louisiana|maine|maryland|massachusetts|michigan|minnesota|mississippi|missouri|montana|nebraska|nevada|new hampshire|new jersey|new mexico|new york|north carolina|north dakota|ohio|oklahoma|oregon|pennsylvania|rhode island|south carolina|south dakota|tennessee|texas|utah|vermont|virginia|washington|west virginia|wisconsin|wyoming)\b/i;
    // 2026-11-09: a two-letter country suffix (London, UK) is not a US state.
    const usState = new RegExp(`,\\s*(?:${Object.keys(US_STATES).join('|')})\\b`, 'i');
    jobs = jobs.filter((j) => !((ABROAD.test(`${j.location} ${j.title}`) || linkAbroad(j.url)) && !US_HERE.test(j.location || '') && !usState.test(j.location || '')));
  }
  if (loc && loc !== 'any') {
    const wantsRemote = /remote|anywhere|work from home|wfh/.test(loc);
    const place = loc.replace(/\b(or|and)?\s*remote\b/g, '').replace(/[^a-z ,]/g, '').split(/[ ,]+/).filter((w) => w.length >= 2);
    const stateNames = place.map((p) => US_STATES[p]).filter(Boolean);
    const STATE_WORDS = new Set([...Object.keys(US_STATES), ...Object.values(US_STATES).flatMap((s) => s.split(' '))]);
    const towns = loc.replace(/\b(or|and)?\s*remote\b/g, '').split(/,|;|\bor\b|\band\b/).map((s) => s.replace(/[^a-z ]/g, ' ').trim().split(/\s+/).filter((w) => w.length >= 2 && !STATE_WORDS.has(w) && !/^(county|area|near|nearby|surrounding|around|city|the|region|metro|any)$/.test(w)).join(' ')).filter((t) => t.length >= 3);
    jobs = jobs.filter((j) => {
      const l = `${j.location}`.toLowerCase();
      // Remote means remote in the US: a posting naming only other countries is left out.
      const us = /\b(us|usa|u\.s\.|united states|north america|americas|anywhere|worldwide|global)\b/.test(l) || stateNames.some((s) => l.includes(s));
      const abroad = /\b(europe|emea|uk|united kingdom|ireland|india|apac|asia|latam|canada|germany|france|spain|netherlands|poland|brazil|mexico|argentina|colombia|philippines|singapore|australia|japan|israel|korea|china|hong kong|dubai|uae|south africa|portugal|romania|sweden|switzerland|costa rica|chile|peru|vietnam|thailand|indonesia|malaysia|new zealand|nigeria|kenya|egypt|turkey|ukraine|italy|belgium|denmark|norway|finland|austria|czech)\b/.test(l);
      // A title naming another country or region ("SOC Analyst I - Philippines", "(LATAM only)") isn't US remote.
      const titleAbroad = /\b(philippines|latam|latin america|india|europe|emea|apac|uk|canada|mexico|brazil|colombia|argentina|nigeria|kenya|pakistan|vietnam|indonesia)\b/i.test(j.title);
      if (titleAbroad || (!us && linkAbroad(j.url))) return false;
      if (wantsRemote && (j.remote || /remote/.test(l)) && (us || !abroad)) return true;
      // Found by searching for this place, unless its own words name another one (a job in Charlotte, for Springfield).
      if (j.source === 'Web (hiring sites)') return !/\(from the listing\)/.test(l) || /remote/.test(l) || towns.some((t) => l.includes(t)) || [...stateNames, ...place.filter((p) => p.length > 3)].some((s) => l.includes(s)) || place.some((p) => p.length === 2 && new RegExp(`\\b${p}\\b`).test(l));
      // Towns named ("Arcata CA, Eureka CA"): the job must be in one of them. The state alone let any
      // California job through, San Francisco and Los Angeles included (2026-10-20). Only a state
      // ("Florida", "TX") matches statewide.
      if (towns.length) return towns.some((t) => new RegExp(`\\b${t}\\b`).test(l));
      return place.some((p) => p.length > 2 && l.includes(p)) || stateNames.some((s) => l.includes(s)) || place.some((p) => p.length === 2 && new RegExp(`\\b${p}\\b`).test(l));
    });
  }
  // The same job on a board and on the employer's own system: keep the employer's link.
  const direct = (j) => (DIRECT_APPLY.test(j.url) ? 1 : 0);
  jobs.sort((a, b) => direct(b) - direct(a));
  const seen = new Set();
  // Another line of work matched by a shared word: "operations" brought Sales Operations and Revenue
  // Operations into an IT hunt (2026-10-24). Left out unless the search names that kind of work.
  const OFF = /\b(sales|account executive|business development|marketing|recruit(er|ing)|talent acquisition|people operations|revenue|renewals|payroll|accounting|accounts (payable|receivable)|underwrit|loan officer|customer success manager|merchandis)/i;
  if (!OFF.test(String(query))) jobs = jobs.filter((j) => !OFF.test(j.title));
  // Company names from links ("camdennational", "careers-centralhealth", "Remote, USA") made readable,
  // and recruiters' reposts said to be one (Jobgether posts other companies' jobs as its own).
  for (const j of jobs) {
    let c = String(j.company || '');
    if (/^(remote|usa|us|united states)\b/i.test(c) || !c) c = (String(j.url).match(/\/\/(?:careers-|jobs-)?([a-z0-9-]+)\.(?:wd\d+\.myworkdayjobs|icims)\.com/i) || [, c])[1];
    c = c.replace(/^(careers|jobs|corporatecareers|general-careers)-/i, '').replace(/-(careers|jobs)$/i, '');
    if (/^[a-z0-9-]+$/.test(c) && c.length > 2) c = c.replace(/-/g, ' ').replace(/\b\w/g, (x) => x.toUpperCase());
    j.company = c;
    if (/^(jobgether|jobot|dice|cybercoders|insight global|teksystems|robert half|kforce|motion recruitment)$/i.test(c.trim())) j.company = `${c} (recruiter: the employer is unnamed)`;
    j.title = String(j.title).replace(/^(jobgether|jobot)\s*[-–]\s*/i, '').replace(/\s+in\s+(remote\b.*|[A-Z][a-z]+,\s*[A-Z][a-z]+.*)$/, '').trim();
  }
  // Hiring systems' demo and test boards aren't employers ("leverdemo-8" listed a Cybersecurity Analyst).
  jobs = jobs.filter((j) => !/(^|[^a-z])(demo|test|sandbox|example)([^a-z]|\d|$)|demo-?\d*$/i.test(`${j.company} ${String(j.url).split('/')[3] || ''}`));
  // Letters only: "Private Health Management" and "privatehealthmanagement" (its board name) are one employer.
  // A place tacked on the title (" - Mid-Atlantic region", "(US REMOTE)") and words like "Security LLC"
  // after the name don't make it another job: GuidePoint's showed twice (2026-10-24).
  const titleKey = (t) => String(t).toLowerCase().replace(/\s+[-–|]\s+(?:(?!\s[-–|]\s).)*\b(region|remote|us|usa|united states|[a-z]{2})\s*$/i, '').replace(/\((us\s*)?remote[^)]*\)/i, '').replace(/[^a-z0-9]/g, '');
  const companyKey = (c) => String(c).toLowerCase().replace(/\(.*\)/, '').replace(/\b(inc|llc|ltd|corp|corporation|co|security|technologies|group|holdings)\b\.?/g, '').replace(/[^a-z0-9]/g, '').replace(/(inc|llc|ltd|corp|security)$/, '');
  jobs = jobs.filter((j) => { const k = `${titleKey(j.title)}|${companyKey(j.company)}`; if (seen.has(k)) return false; seen.add(k); return true; });
  jobs.sort((a, b) => (b.hits || 0) - (a.hits || 0) || direct(b) - direct(a) || (ENTRY.test(b.title) ? 1 : 0) - (ENTRY.test(a.title) ? 1 : 0) || String(b.posted).localeCompare(String(a.posted)));
  // Read what the leading postings ask for (Greenhouse lists carry no descriptions: fetch those), and
  // leave out the ones the person can't take: a clearance they didn't mention, more years than the
  // level, or a rule that they live somewhere else.
  const head = jobs.slice(0, headSize);
  // Postings found through web search come without their text, so years, clearance and place weren't
  // checked ("experience not stated" on every one): read it from the hiring system itself.
  const readText = (list) => Promise.all([
    ...list.filter((j) => !j.desc && !j.gh).slice(0, 40).map(async (j) => { try { j.desc = await postingText(j.url); } catch { /* unread */ } }),
    ...list.filter((j) => j.gh && !j.desc).map(async (j) => { try { j.desc = (await getJson(`https://boards-api.greenhouse.io/v1/boards/${j.gh}`)).content || ''; } catch { /* unread */ } }),
  ]);
  if (!recorded) await readText(head);
  const left = { clearance: 0, years: 0, area: 0, language: 0, citizenship: 0, template: 0, onsite: 0 };
  const rules = jobRules({ query, location, request, level, languages, citizen });
  const check = (list) => list.filter((j) => { const { why, needs } = leftOutFor(j, rules); if (why) { left[why]++; return false; } j.needs = needs; return true; });
  let kept = check(head.map((j) => ({ ...j })));
  const shown = Math.min(150, Number(limit) || 25);
  // The employer's own application for board copies, looked up only for postings that will be shown:
  // done before the dealbreaker check, its 20 lookups and 8 web searches went to postings left out
  // right after (clearance, years), and 8 of 15 remote help desk jobs kept a Himalayas link while
  // Red Cup IT's own Breezy page was one search away (2026-11-06). A posting found this way with no
  // text yet is read from the hiring system and checked again.
  const links = lookup || (!recorded && employerLinks);
  if (links) {
    const board = kept.slice(0, shown).filter((j) => !DIRECT_APPLY.test(j.url) && j.company).slice(0, 20);
    await links(board, search);
    const moved = board.filter((j) => DIRECT_APPLY.test(j.url) && !j.desc);
    if (moved.length && !recorded) { await readText(moved); const ok = new Set(check(moved)); kept = kept.filter((j) => !moved.includes(j) || ok.has(j)); }
  }
  return { jobs: kept.slice(0, shown), total: kept.length + Math.max(0, jobs.length - head.length), counts, left, level };
}

// What rules a job out for this person, from their search (a function of its own so tests can check
// each rule: the planted-bug check found none of these were tested, 2026-10-24).
export function jobRules({ query = '', location = '', request = '', level = 'entry', languages = [], citizen = null } = {}) {
  // Cleared jobs only for someone who has (or asks for) a clearance: "no clearance" doesn't count.
  const asked = `${query} ${location} ${request || ''}`;
  const wantsClearance = /\b(with|have|has|holding|hold|active|current|cleared|my)\b[^.]{0,20}\b(clearance|secret|ts\/sci|public trust)\b|\b(secret|top secret|ts\/sci|public trust) clearance\b/i.test(asked) && !/\b(no|without|don'?t (need|have|want)|not)\b[^.]{0,25}\b(clearance|secret)\b/i.test(asked);
  const placeWords = String(location || '').toLowerCase().replace(/\b(or|and)?\s*remote\b|\bany\b/g, '').split(/[^a-z]+/).filter((w) => w.length >= 2);
  return {
    wantsClearance, placeWords, placeStates: placeWords.map((p) => US_STATES[p]).filter(Boolean), anywhere: String(location || '').toLowerCase().trim() === 'any',
    // Asked for remote work only: a feed's "remote" tag isn't enough when the posting says otherwise.
    remoteOnly: /remote|anywhere|work from home|wfh/i.test(String(location || '')) && !placeWords.length,
    maxYears: level === 'entry' ? 3 : level === 'mid' ? 7 : 99,
    speaks: new Set((Array.isArray(languages) ? languages : String(languages || '').split(/[,;]+/)).map((l) => String(l).trim().toLowerCase()).filter(Boolean)),
    citizen,
  };
}
// { why: 'clearance' | 'years' | 'area' | 'language' | 'citizenship' | 'template' | 'onsite' | null, needs }.
export function leftOutFor(j, r) {
  const n = postingNeeds(j.desc, j.title);
  // Listed as US remote but paid in another currency (a "SOC Analyst" paying INR 700K-900K): based abroad.
  if (j.payAbroad && !n.area) n.area = `the country that pays in ${j.payAbroad} (pay isn't in US dollars)`;
  const out = (why) => ({ why, needs: n });
  if (n.clearance?.required && !r.wantsClearance) return out('clearance');
  if (n.years != null && n.years >= r.maxYears) return out('years');
  if (n.area) {
    const area = n.area.toLowerCase();
    const fits = r.placeWords.some((p) => (p.length === 2 ? new RegExp(`\\b${p}\\b`, 'i').test(n.area) : area.includes(p))) || r.placeStates.some((s) => area.includes(s));
    if (!fits && !r.anywhere) return out('area');
  }
  if (n.languages?.some((l) => !r.speaks.has(l))) return out('language');
  if (n.citizenship && r.citizen === false) return out('citizenship');
  // An unfilled template ("[Insert Number] years", "[Company Name]") isn't a real opening (2026-10-21).
  if (TEMPLATE_GAP.test(`${j.title} ${j.desc || ''}`)) return out('template');
  if (r.remoteOnly && NOT_REMOTE.test(String(j.desc || '').replace(/<[^>]+>/g, ' '))) return out('onsite');
  return out(null);
}

// A job board's copy (Himalayas, Remotive, RemoteOK...) gets the employer's own application link when the
// employer posts on Greenhouse, Lever or Ashby under its name: Himalayas shows automated readers a bot
// check, so its listings reached the user with no way to apply but the board (2026-10-24). The same
// title on the employer's board is the match; the board is tried once per company per run.
// Board names tried: the company's name with and without dashes, the name with its "LLC" kept, and the
// board's own name for the company in its link: Sebenza's board is "sebenzallc" and Team Car Care's is
// "team-car-care-llc-jiffylube", the very name in its Himalayas link (2026-11-06).
const slugs = (company, url = '') => {
  const full = String(company).toLowerCase().replace(/[^a-z0-9 ]/g, '').replace(/\s+/g, ' ').trim();
  const w = String(company).toLowerCase().replace(/[,.]?\s+(inc|llc|ltd|corp|co|corporation|group|technologies|software|security)\.?$/i, '').replace(/[^a-z0-9 ]/g, '').replace(/\s+/g, ' ').trim();
  const own = (String(url).match(/himalayas\.app\/companies\/([\w-]+)/) || [])[1];
  return [...new Set([w.replace(/ /g, ''), w.replace(/ /g, '-'), full.replace(/ /g, ''), own].filter(Boolean))].filter((s) => s.length >= 3);
};
const sameTitle = (a, b) => { const n = (s) => String(s).toLowerCase().replace(/\(.*?\)|[^a-z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim(); return n(a) === n(b) || (n(a).length > 10 && (n(b).startsWith(n(a)) || n(a).startsWith(n(b)))); };
async function boardJobs(slug, get = getJson) {
  const tries = [
    async () => (await get(`https://boards-api.greenhouse.io/v1/boards/${slug}/jobs`)).jobs.map((j) => ({ title: j.title, url: j.absolute_url })),
    async () => (await get(`https://api.lever.co/v0/postings/${slug}?mode=json`)).map((j) => ({ title: j.text, url: j.applyUrl || j.hostedUrl })),
    async () => (await get(`https://api.ashbyhq.com/posting-api/job-board/${slug}`)).jobs.map((j) => ({ title: j.title, url: j.applyUrl || j.jobUrl })),
    // Smaller employers' systems: BambooHR, Workable, Breezy, Recruitee.
    async () => (await get(`https://${slug}.bamboohr.com/careers/list`)).result.map((j) => ({ title: j.jobOpeningName, url: `https://${slug}.bamboohr.com/careers/${j.id}` })),
    async () => (await get(`https://apply.workable.com/api/v1/widget/accounts/${slug}`)).jobs.map((j) => ({ title: j.title, url: j.url || j.shortlink })),
    async () => (await get(`https://${slug}.breezy.hr/json`)).map((j) => ({ title: j.name, url: j.url })),
    async () => (await get(`https://${slug}.recruitee.com/api/offers`)).offers.map((j) => ({ title: j.title, url: j.careers_url })),
    // Manatal's careers-page.com: Ovextech, Sebenza and Team Car Care (Jiffy Lube) post their remote
    // help desk jobs there, and Himalayas lists them with only its own link (2026-11-06).
    async () => (await get(`https://api.manatal.com/open/v3/career-page/${slug}/jobs/`)).results.map((j) => ({ title: j.position_name, url: `https://www.careers-page.com/${slug}/job/${j.hash}` })),
  ];
  for (const t of tries) { try { const list = await t(); if (list?.length) return list; } catch { /* not on this one */ } }
  return [];
}
// A posting's full text from its hiring system's public API, by its link ('' when not one of these).
// Other hiring systems' own posting page: most carry the whole description as schema.org JobPosting data (Ashby, Pinpoint,
// Breezy, ApplyToJob, Paylocity). A quarter of the forms were judged without it: an application went out unread (2026-12-23).
export function pageDescription(html) {
  const h = String(html || '');
  for (const m of h.matchAll(/<script[^>]*application\/ld\+json[^>]*>([\s\S]*?)<\/script>/gi)) {
    let data; try { data = JSON.parse(m[1]); } catch { continue; /* broken data on their page: the next block, or the text */ }
    const job = [data].flat().flatMap((x) => x?.['@graph'] || x).find((x) => /JobPosting/.test(String(x?.['@type'])));
    if (String(job?.description || '').length >= 200) return String(job.description);
  }
  const text = h.replace(/<(script|style|nav|header|footer|noscript)\b[\s\S]*?<\/\1>/gi, ' ').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ')
    // The page's own share buttons: "Share Facebook Line LinkedIn X Whatsapp Email" read as an employer who hires over WhatsApp.
    .replace(/\bshare(?: (?:this|job|on|via|to|facebook|line|linkedin|x|\(formerly twitter\)|twitter|whats ?app|telegram|email|copy link))+/gi, ' ').trim();
  return text.length >= 800 && /\b(responsibilit|qualificat|requirement|what you('|’)ll do|duties)/i.test(text) ? text : '';
}
async function postingPage(url) {
  const at = String(url).replace(/\/(apply|application|applications\/new)\/?(?=[?#]|$)/, '').replace(/([?&])apply=true&?/, '$1');
  if (!/^https:\/\//.test(at)) return '';
  const res = await fetch(at, { headers: { 'user-agent': UA, accept: 'text/html' }, signal: AbortSignal.timeout(15000) });
  return res.ok ? pageDescription(await res.text()) : '';
}
export async function postingText(url) {
  try { const t = await systemText(url); if (t) return t; } catch (e) { if (e.status === 404 || e.status === 410) throw e; /* busy or changed: its page is read instead */ }
  return postingPage(url);
}
async function systemText(url) {
  const u = String(url);
  let m = u.match(/https?:\/\/([\w-]+)\.(wd\d+)\.myworkdayjobs\.com\/(?:[a-z]{2}-[A-Z]{2}\/)?([\w-]+)(\/job\/[^?#]+?)(?:\/apply.*)?(?:[?#]|$)/);
  if (m) return (await getJson(`https://${m[1]}.${m[2]}.myworkdayjobs.com/wday/cxs/${m[1]}/${m[3]}${m[4]}`)).jobPostingInfo?.jobDescription || '';
  m = u.match(/jobs\.lever\.co\/([\w-]+)\/([0-9a-f-]{36})/);
  if (m) { const j = await getJson(`https://api.lever.co/v0/postings/${m[1]}/${m[2]}`); return [j.descriptionPlain, ...(j.lists || []).map((l) => `${l.text}: ${l.content}`), j.additionalPlain].filter(Boolean).join('\n'); }
  m = u.match(/greenhouse\.io\/(?:embed\/job_app\?for=([\w-]+)&token=(\d+)|([\w-]+)\/jobs\/(\d+))/);
  if (m) return (await getJson(`https://boards-api.greenhouse.io/v1/boards/${m[1] || m[3]}/jobs/${m[2] || m[4]}`)).content || '';
  m = u.match(/jobs\.smartrecruiters\.com\/([\w-]+)\/(\d{9,})/);
  if (m) return Object.values((await getJson(`https://api.smartrecruiters.com/v1/companies/${m[1]}/postings/${m[2]}`)).jobAd?.sections || {}).map((x) => `${x?.title || ''}\n${x?.text || ''}`).join('\n');
  m = u.match(/apply\.workable\.com\/([\w-]+)\/j\/([A-Z0-9]{8,})/i);
  if (m) { const j = await getJson(`https://apply.workable.com/api/v2/accounts/${m[1]}/jobs/${m[2]}`); return [j.description, j.requirements, j.benefits].filter(Boolean).join('\n'); }
  m = u.match(/\/\/([\w-]+)\.bamboohr\.com\/careers\/(\d+)/);
  if (m) return (await getJson(`https://${m[1]}.bamboohr.com/careers/${m[2]}/detail`)).result?.jobOpening?.description || '';
  return '';
}

// A search result names the employer in its title or link: "Help Desk Specialist - Steno" came up in
// the search for Concept Plus's "Help Desk Specialist" (2026-11-06), and the same title isn't the same job.
const namesCompany = (company, text) => {
  const flat = String(text).toLowerCase().replace(/[^a-z0-9]/g, '');
  return String(company).split(/\s*[/(]\s*/).map((c) => c.toLowerCase().replace(/[,.]?\s+(inc|llc|ltd|corp|co|corporation)\.?\)?$/i, '').replace(/[^a-z0-9]/g, '')).some((k) => k.length >= 3 && flat.includes(k));
};
// get: reads the hiring systems' public job lists (tests hand in recorded answers).
export async function employerLinks(jobs, search = null, { get = getJson } = {}) {
  const boards = new Map();
  await Promise.all(jobs.map(async (j) => {
    for (const slug of slugs(j.company, j.url)) {
      if (!boards.has(slug)) boards.set(slug, boardJobs(slug, get));
      const hit = (await boards.get(slug)).find((b) => sameTitle(b.title, j.title));
      if (hit?.url) { j.boardUrl = j.url; j.url = hit.url; return; }
    }
  }));
  // Still a board link (the employer's account name isn't its company name): the web's link to its
  // hiring system for that title, at most 8 searches.
  if (!search) return;
  await Promise.all(jobs.filter((j) => !DIRECT_APPLY.test(j.url)).slice(0, 8).map(async (j) => {
    const page = String(await search(`"${j.company}" "${j.title}" apply`).catch(() => ''));
    for (const m of page.matchAll(/^\d+\.\s+(.+)\n\s+(https?:\/\/\S+)/gm)) {
      if (DIRECT_APPLY.test(m[2]) && namesCompany(j.company, `${m[1]} ${m[2]}`) && (sameTitle(m[1].replace(/\s*[-|–@]\s.*$/, ''), j.title) || m[1].toLowerCase().includes(j.title.toLowerCase().slice(0, 18)))) { j.boardUrl = j.url; j.url = m[2]; return; }
    }
  }));
}

export const TEMPLATE_GAP = /\[\s*(insert|enter|add|company|number|location|job title|x+)\b[^\]]{0,30}\]/i;
export const NOT_REMOTE = /\b(this is not a remote|not a remote (position|role|job)|this (role|position|job) is (on-?site|in[- ]office|hybrid)|(must|required to|expected to) (work|report|be) (on-?site|in (the|our) office)|in[- ]office \d+ days|\d+ days (a|per) week in (the|our) office|hybrid (role|position|schedule|work arrangement))\b/i;

// A salary range as the list shows it: "$65K-$80K" a year, "$25-$32/hour" for hourly amounts. Hourly pay was rounded
// to thousands and shown as "pay: $0K-$0K hourly" (2026-11-19 tool tour). '' when missing or zero.
export function payRange(min, max, period = '') {
  const a = Number(min) || 0, b = Number(max) || 0;
  if (!a && !b) return '';
  const lo = a || b, hi = b || a;
  const per = String(period || '').toLowerCase();
  if (/hour/.test(per) || hi < 500) return `$${+lo.toFixed(2)}${hi !== lo ? `-$${+hi.toFixed(2)}` : ''}/hour`;
  if (/month/.test(per) || hi < 20000) return `$${Math.round(lo).toLocaleString('en-US')}${hi !== lo ? `-$${Math.round(hi).toLocaleString('en-US')}` : ''}/${/week/.test(per) ? 'week' : 'month'}`;
  return `$${Math.round(lo / 1000)}K${hi !== lo ? `-$${Math.round(hi / 1000)}K` : ''}`;
}
// A long list of allowed countries, shortened: "Remote (United States, Canada, Mexico and 39 more places)". One Arctiq
// posting listed 42 countries in full, twice (2026-11-19 tool tour). The United States goes first when listed.
export function shortLocation(loc) {
  const m = String(loc || '').match(/^(.*?)\((.*)\)\s*$/s);
  if (!m) return loc;
  const parts = m[2].split(/,\s*(?![^()]*\))/).map((s) => s.trim()).filter(Boolean);
  if (parts.length <= 4) return loc;
  const us = parts.findIndex((p) => /^(united states|usa?|u\.s\.)$/i.test(p));
  const ordered = us > 0 ? [parts[us], ...parts.filter((_, i) => i !== us)] : parts;
  return `${m[1]}(${ordered.slice(0, 3).join(', ')} and ${ordered.length - 3} more places)`;
}
// One posting's requirements as the job list shows them.
function needsLine(n = {}, pay = '') {
  const exp = n.yearsText ? `asks for ${n.yearsText}` : n.early ? 'says entry level / early career' : 'experience not stated';
  return [exp, n.clearance ? `clearance: ${n.clearance.text}` : 'no clearance mentioned', n.area ? `must live in: ${n.area}` : '', n.languages ? `must speak: ${n.languages.join(', ')}` : '', n.citizenship ? 'US citizenship required' : '', pay || n.pay ? `pay: ${pay || n.pay}` : ''].filter(Boolean).join('; ');
}

export function formatJobs({ jobs: all, total, counts, left = {} }, args) {
  // One posting under two titles (the same application link) is shown once.
  const seenUrl = new Set();
  const jobs = all.filter((j) => !j.url || !seenUrl.has(j.url.replace(/^http:/, 'https:')) && seenUrl.add(j.url.replace(/^http:/, 'https:')));
  total -= all.length - jobs.length;
  const status=`COUNTS: FAILED OR RESTING FEEDS=${counts.filter(s=>/ failed$| resting \(failing lately\)$/.test(s)).length}`;
  const out = [left.clearance ? `${left.clearance} needing a security clearance` : '', left.years ? `${left.years} asking for ${args.level === 'mid' ? '7' : '3'}+ years` : '', left.area ? `${left.area} open only to people living in certain areas` : '', left.language ? `${left.language} needing a language besides English` : '', left.citizenship ? `${left.citizenship} requiring US citizenship` : '', left.template ? `${left.template} unfilled template postings ("[Insert ...]")` : '', left.onsite ? `${left.onsite} tagged remote whose posting says on-site or hybrid` : ''].filter(Boolean);
  const leftOut = out.length ? `Left out after reading the postings: ${out.join(', ')}.` : '';
  // Jobs already in the user's application tracker are marked, so the agent doesn't offer them as new: a help-desk
  // search listed Concept Plus's "Help Desk Specialist", filled on 2026-10-20 (2026-11-19 tool tour).
  const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  const tracked = new Map((args.tracked || []).filter((r) => r.company && r.title).map((r) => [`${norm(r.company)}|${norm(r.title)}`, r]));
  const trackNote = (j) => { const r = tracked.get(`${norm(j.company)}|${norm(j.title)}`); return r ? ` [ALREADY IN YOUR APPLICATION TRACKER: ${r.status} ${String(r.at || '').slice(0, 10)}; not a new job]` : ''; };
  if (!jobs.length) return `No matching postings (searched: ${counts.join(', ')}). ${leftOut} Try fewer or broader words, location "any", or more companies (Greenhouse/Lever board names).`.replace(/\s+/g, ' ')+'\n'+status;
  return `${total} matching postings${total > jobs.length ? `, best ${jobs.length} shown` : ''} (${args.level === 'entry' ? 'entry level; ' : args.level === 'mid' ? 'mid level; ' : ''}${args.location ? `location: ${args.location}; ` : ''}searched ${counts.join(', ')}). ${leftOut} Every link opens the real posting; the line under each is what the posting itself asks for:\n`
    + status+'\n'+jobs.map((j) => `- ${j.title} | ${j.company}${trackNote(j)} | ${shortLocation(j.location) || '?'} | posted ${j.posted || '?'} | ${j.url}${DIRECT_APPLY.test(j.url) ? ' (employer\'s application)' : ` (${j.source || 'job board'} listing; the employer's application is linked from it)`}\n    ${needsLine(j.needs, j.pay)}`).join('\n')
    // An agent once spent its whole 12 minutes opening Himalayas links (a bot check) to "verify" them.
    + '\nThese came from the job boards\' own listings and were open when searched: answer with them directly. Don\'t open the links to check them (Himalayas and most boards show a bot check to automated readers); open one only to read its full description when the user needs details.'
    + ' Give each job\'s requirements from the line under it (experience, clearance, where you must live, pay) in your answer. Call a job entry level only when its line says entry level / early career or asks for 0-2 years; "experience not stated" means the posting doesn\'t say, so say that instead of guessing.';
}
export { sources as JOB_SOURCES }; // for recording test data (scripts/jobhunt-test.mjs)
