// Company job boards met while hunting, remembered so later hunts read them in full: a web search shows one posting of an
// employer, its board shows all of them. Names only, newest first, in data/job-boards.json.
// Greenhouse, Ashby and Lever are read in jobs.js; the hiring systems below here (2026-12-23: 230 jobs found, a quarter of
// them on systems whose boards were never read). Rippling's list shuts automated readers out, so it isn't asked.
import fs from 'node:fs';
import { writeFileAtomic } from './savefile.js';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const FILE = () => path.join(process.env.AGENT_STUDIO_DATA || path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'data'), 'job-boards.json');
const KEEP = 400; // of each kind: every board is one small request per hunt, kept for three hours
const read = () => { try { return JSON.parse(fs.readFileSync(FILE(), 'utf8')); } catch { return {}; } }; // none remembered yet
export const knownBoards = (kind) => read()[kind] || [];
const NOT_A_BOARD = new Set(['embed', 'v1', 'api', 'jobs', 'j', 'www', 'app', 'apply', 'help', 'support', 'developers']);
// The board a posting's link belongs to: { kind, name }, or null. A Workday board's name is "host/site".
export function boardOf(url) {
  let u; try { u = new URL(url); } catch { return null; } // not a link
  const h = u.hostname.toLowerCase(), parts = u.pathname.split('/').filter(Boolean), sub = h.split('.')[0];
  const of = (kind, name) => (/^[a-z0-9][\w.-]{1,60}$/i.test(name || '') && !NOT_A_BOARD.has(name.toLowerCase()) ? { kind, name } : null);
  if (/(^|\.)ashbyhq\.com$/.test(h)) return of('ashby', (parts[0] || '').toLowerCase());
  if (/(^|\.)greenhouse\.io$/.test(h)) return of('greenhouse', (u.searchParams.get('for') || parts[0] || '').toLowerCase());
  if (h === 'jobs.lever.co') return of('lever', (parts[0] || '').toLowerCase());
  if (h === 'jobs.smartrecruiters.com') return of('smartrecruiters', (parts[0] === 'oneclick-ui' ? parts[2] : parts[0] || '').toLowerCase());
  if (h === 'apply.workable.com') return of('workable', (parts[0] || '').toLowerCase());
  const own = h.match(/^[a-z0-9-]+\.(bamboohr\.com|breezy\.hr|pinpointhq\.com)$/);
  if (own) return of({ 'bamboohr.com': 'bamboohr', 'breezy.hr': 'breezy', 'pinpointhq.com': 'pinpoint' }[own[1]], sub);
  if (/^[a-z0-9-]+\.wd\d+\.myworkdayjobs\.com$/.test(h)) {
    const site = parts.filter((p) => !/^[a-z]{2}-[A-Z]{2}$/.test(p))[0];
    return site && of('workday', site) && !/^(job|wday)$/i.test(site) ? { kind: 'workday', name: `${h}/${site}` } : null;
  }
  return null;
}
export function rememberBoards(urls) {
  const had = read(), next = { ...had }, low = (l) => l.map((x) => x.toLowerCase());
  for (const b of urls.map(boardOf)) if (b && !low(next[b.kind] || []).includes(b.name.toLowerCase())) next[b.kind] = [b.name, ...(next[b.kind] || [])].slice(0, KEEP);
  if (JSON.stringify(next) === JSON.stringify(had)) return;
  writeFileAtomic(FILE(), JSON.stringify(next));
}

const day = (s) => String(s || '').slice(0, 10), text = (s) => String(s || '').replace(/<!--[\s\S]*?-->/g, ' ');
const place = (...p) => [...new Set(p.map((x) => String(x || '').trim()).filter((x) => x && !/^remote$/i.test(x)))].join(', '); // "Remote" as a town is said once, by its reader
// Workday says "Posted Yesterday" or "Posted 30+ Days Ago".
export function workdayPosted(s, now = new Date()) {
  const t = String(s || ''), n = /today/i.test(t) ? 0 : /yesterday/i.test(t) ? 1 : t.match(/(\d+)\+/) ? Number(t.match(/(\d+)\+/)[1]) + 1 : t.match(/(\d+) days?/i) ? Number(t.match(/(\d+) days?/i)[1]) : null;
  return n == null ? '' : day(new Date(now.getTime() - n * 86400000).toISOString());
}
// One reader per system: (board name, titles, get, post) -> its jobs. get and post are jobs.js's, kept for three hours.
export const READERS = {
  async smartrecruiters(c, titles, get) {
    const base = `https://api.smartrecruiters.com/v1/companies/${encodeURIComponent(c)}/postings?limit=100&country=us`, first = await get(base);
    // A big employer's list is asked for the titles wanted, not read page by page.
    const lists = first.totalFound > 100 ? [first, ...(await Promise.all(titles.map((t) => get(`${base}&q=${encodeURIComponent(t.join(' '))}`).catch(() => null))))].filter(Boolean) /* one title's search failing leaves the others */ : [first];
    return [...new Map(lists.flatMap((l) => l.content || []).map((j) => [j.id, j])).values()].map((j) => ({ title: j.name, company: j.company?.name || c, location: `${j.location?.remote ? 'Remote, ' : ''}${j.location?.fullLocation || place(j.location?.city, j.location?.region, j.location?.country?.toUpperCase())}`, url: `https://jobs.smartrecruiters.com/${j.company?.identifier || c}/${j.id}`, posted: day(j.releasedDate), source: 'SmartRecruiters', remote: !!j.location?.remote }));
  },
  async workable(c, titles, get) {
    const d = await get(`https://apply.workable.com/api/v1/widget/accounts/${encodeURIComponent(c)}?details=true`);
    return (d.jobs || []).map((j) => ({ title: j.title, company: d.name || c, location: `${j.telecommuting ? 'Remote, ' : ''}${place(j.city, j.state, j.country)}`, url: `https://apply.workable.com/${c}/j/${j.shortcode}/`, posted: day(j.published_on), source: 'Workable', remote: !!j.telecommuting, desc: text(j.description) }));
  },
  async bamboohr(c, titles, get) {
    return ((await get(`https://${c}.bamboohr.com/careers/list`)).result || []).map((j) => { const l = j.atsLocation || {}, remote = j.isRemote === true || String(j.locationType) === '1'; return { title: j.jobOpeningName, company: c, location: `${remote ? 'Remote, ' : ''}${place(j.location?.city || l.city, j.location?.state || l.state, l.country)}`, url: `https://${c}.bamboohr.com/careers/${j.id}`, posted: '', source: 'BambooHR', remote }; });
  },
  async breezy(c, titles, get) {
    return (await get(`https://${c}.breezy.hr/json`)).map((j) => { const hybrid = /hybrid/i.test(j.location?.remote_details?.value || ''), remote = !!j.location?.is_remote && !hybrid; return { title: j.name, company: j.company?.name || c, location: `${remote ? 'Remote, ' : ''}${place(j.location?.name, j.location?.country?.name)}`, url: j.url, posted: day(j.published_date), source: 'Breezy', remote }; });
  },
  async pinpoint(c, titles, get) {
    return ((await get(`https://${c}.pinpointhq.com/postings.json`)).data || []).map((j) => ({ title: String(j.title || '').trim(), company: c, location: `${j.workplace_type === 'remote' ? 'Remote, ' : ''}${place(j.location?.name, j.location?.province)}`, url: j.url, posted: '', source: 'Pinpoint', remote: j.workplace_type === 'remote', desc: [j.description, j.key_responsibilities, j.skills_knowledge_expertise, j.benefits].map(text).join('\n') }));
  },
  async workday(name, titles, get, post) {
    const [host, site] = name.split('/'), t = host.split('.')[0];
    const lists = await Promise.all(titles.map((w) => post(`https://${host}/wday/cxs/${t}/${site}/jobs`, { appliedFacets: {}, limit: 20, offset: 0, searchText: w.join(' ') })));
    return [...new Map(lists.flatMap((l) => l.jobPostings || []).filter((j) => j.externalPath).map((j) => [j.externalPath, j])).values()].map((j) => ({ title: j.title, company: t, location: j.locationsText || '', url: `https://${host}/en-US/${site}${j.externalPath}`, posted: workdayPosted(j.postedOn), source: 'Workday', remote: /remote/i.test(`${j.locationsText} ${j.externalPath}`) }));
  },
};
// Every remembered board of these systems. A few at a time for each system: hundreds of requests at once to one site is
// how a reader gets shut out. One board failing costs only that board.
export async function readBoards(titles, { get, post, boards = read(), atOnce = 6 } = {}) {
  const wanted = titles.slice(0, 3), out = [];
  // Workday counts every request of a visitor together and shuts one out who asks too fast (2026-12-25): one board at a time
  // there, and none after it says so.
  const lanes = { workday: 1 };
  await Promise.all(Object.entries(READERS).map(async ([kind, reader]) => {
    const todo = [...(boards[kind] || [])];
    await Promise.all(Array.from({ length: lanes[kind] || atOnce }, async () => {
      while (todo.length) { const name = todo.shift(); try { out.push(...(await reader(name, wanted, get, post))); } catch (e) { if (e?.status === 429) todo.length = 0; /* else gone, moved or resting: the next one */ } }
    }));
  }));
  return out;
}
