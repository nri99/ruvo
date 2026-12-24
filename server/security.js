// Security and OSINT lookups for the user's cybersecurity work (they asked 2026-10-31), all from free,
// keyless public sources and passive (nothing is scanned except, on approval, the user's own machine or
// home network):
// - cve: a CVE's details and CVSS from NIST's NVD, whether CISA lists it as exploited in the wild (KEV,
//   with ransomware use and the federal due date), and its EPSS chance of being exploited in 30 days.
//   A keyword searches NVD instead.
// - whois: a domain's or IP's registration (RDAP): registrar or network owner, dates, status, name servers.
// - dns: a domain's records, and its email defenses: SPF, DMARC and common DKIM selectors.
// - subdomains: names seen in certificate transparency logs (crt.sh), newest certificates first.
// - site: a website's security headers, graded, and its TLS certificate (issuer, dates, protocol).
// - email_headers: a raw email header block read for phishing signs (authentication results, mismatched
//   From / Return-Path / Reply-To domains, the relay path and the sending IP).
// - ports: which common TCP ports answer on the user's own machine or home network (private addresses only).
// People-search OSINT (finding a person by name or username) is left out on purpose: it mostly targets
// private individuals. deps: tests pass fetchJson, dns and tls stand-ins.
import dnsPromises from 'node:dns/promises';
import net from 'node:net';
import tls from 'node:tls';
import {discoverLocalNetwork} from './localnetwork.js';

const UA = { 'user-agent': 'AgentStudio/1.0 (local assistant)', accept: 'application/json, application/rdap+json' };
async function fetchJsonLive(url, what) {
  const res = await fetch(url, { headers: UA, signal: AbortSignal.timeout(30000) });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`${what} answered ${res.status}.`);
  return res.json();
}
const cut = (s, n) => { s = String(s || '').replace(/\s+/g, ' ').trim(); return s.length > n ? `${s.slice(0, n)}…` : s; };
const day = (s) => String(s || '').slice(0, 10);

// ---- cve -----------------------------------------------------------------------------------------
let kevCache = null; // { at, list }
async function kevList(fetchJson) {
  if (kevCache && Date.now() - kevCache.at < 12 * 3600000) return kevCache.list;
  const k = await fetchJson('https://www.cisa.gov/sites/default/files/feeds/known_exploited_vulnerabilities.json', 'CISA KEV');
  if (!Array.isArray(k?.vulnerabilities)) throw new Error('CISA KEV feed did not return a vulnerability list');
  kevCache = { at: Date.now(), list: k.vulnerabilities };
  return kevCache.list;
}
export function resetKevCache() { kevCache = null; }

export function formatCve(cve, epss, kev, { kevKnown = true } = {}) {
  const desc = (cve.descriptions || []).find((d) => d.lang === 'en')?.value || '';
  const m = cve.metrics || {};
  const metric = [...(m.cvssMetricV40 || []), ...(m.cvssMetricV31 || []), ...(m.cvssMetricV30 || [])];
  const best = metric.find((x) => x.type === 'Primary') || metric[0];
  const cvss = best ? `CVSS ${best.cvssData.version} ${best.cvssData.baseScore} ${best.cvssData.baseSeverity} (${best.cvssData.vectorString}, scored by ${best.source})` : 'no CVSS score yet';
  const cwes = [...new Set((cve.weaknesses || []).flatMap((w) => w.description.map((d) => d.value)).filter((v) => /^CWE-\d+/.test(v)))];
  const refs = (cve.references || []).slice(0, 6).map((r) => `- ${r.url}${r.tags?.length ? ` (${r.tags.join(', ')})` : ''}`);
  return [
    `${cve.id} (published ${day(cve.published)}, updated ${day(cve.lastModified)}, ${cve.vulnStatus || 'status unknown'})`,
    cvss,
    !kevKnown ? 'KEV status: not confirmed; the CISA feed lookup failed. A failed lookup is not evidence of absence.' : kev ? `EXPLOITED IN THE WILD: on CISA's Known Exploited Vulnerabilities list since ${kev.dateAdded} (${kev.vendorProject} ${kev.product}); ransomware use: ${kev.knownRansomwareCampaignUse}; federal remediation due ${kev.dueDate}. Required action: ${cut(kev.requiredAction, 300)}` : 'Not on CISA\'s Known Exploited Vulnerabilities list.',
    // 0.99999 shown as 99.999%, not rounded up to a certain 100%.
    epss === undefined ? `EPSS: the lookup failed (FIRST's API didn't answer); the score is at https://api.first.org/data/v1/epss?cve=${cve.id}` : epss ? `EPSS: ${String(+(Number(epss.epss) * 100).toFixed(3))}% chance of exploitation in the next 30 days (percentile ${String(+(Number(epss.percentile) * 100).toFixed(2))} of all scored CVEs), as of ${epss.date}.` : 'EPSS: no score.',
    cwes.length ? `Weakness: ${cwes.join(', ')}` : '',
    `Description: ${cut(desc, 900)}`,
    refs.length ? `References:\n${refs.join('\n')}` : '',
    // 2026-11-09: cite the feed actually checked; a paginated catalog's empty snapshot is not a refutation.
    `KEV source: https://www.cisa.gov/sites/default/files/feeds/known_exploited_vulnerabilities.json`,
    `Source: https://nvd.nist.gov/vuln/detail/${cve.id}`,
  ].filter(Boolean).join('\n');
}

// FIRST's whole daily score file, for when its API doesn't answer (Codex's Summit review, 2026-11-08):
// "#model_version:...,score_date:2026-11-08T00:00:00Z" then "cve,epss,percentile" rows. Read once a day.
const EPSS_DAILY = 'https://epss.empiricalsecurity.com/epss_scores-current.csv.gz';
let epssDaily = null; // { day, date, rows: Map }
export async function epssFromDaily(cveId, fetchBuffer) {
  const day = new Date().toISOString().slice(0, 10);
  if (!epssDaily || epssDaily.day !== day) {
    const { gunzipSync } = await import('node:zlib');
    const text = gunzipSync(await fetchBuffer(EPSS_DAILY)).toString('utf8');
    const date = (text.match(/score_date:(\d{4}-\d{2}-\d{2})/) || [])[1] || '';
    const rows = new Map();
    for (const line of text.split('\n')) { const [c, e, p] = line.split(','); if (/^CVE-/.test(c)) rows.set(c, { cve: c, epss: e, percentile: p, date }); }
    epssDaily = { day, date, rows };
  }
  return epssDaily.rows.get(cveId) || null;
}
export function resetEpssDaily() { epssDaily = null; }
const fetchBufferLive = async (url) => { const r = await fetch(url, { headers: { 'user-agent': UA['user-agent'] }, redirect: 'follow', signal: AbortSignal.timeout(60000) }); if (!r.ok) throw new Error(`EPSS daily file: HTTP ${r.status}`); return Buffer.from(await r.arrayBuffer()); };

// Well-known vulnerability nicknames -> their CVE ids: NVD's keyword search doesn't know them ("log4shell": "NVD has
// no CVEs matching", 2026-11-19 tool tour).
export const CVE_NICKNAMES = {
  log4shell: 'CVE-2021-44228', heartbleed: 'CVE-2014-0160', shellshock: 'CVE-2014-6271', eternalblue: 'CVE-2017-0144',
  bluekeep: 'CVE-2019-0708', zerologon: 'CVE-2020-1472', printnightmare: 'CVE-2021-34527', proxylogon: 'CVE-2021-26855',
  proxyshell: 'CVE-2021-34473', 'citrix bleed': 'CVE-2023-4966', citrixbleed: 'CVE-2023-4966', spring4shell: 'CVE-2022-22965',
  follina: 'CVE-2022-30190', dirtycow: 'CVE-2016-5195', 'dirty cow': 'CVE-2016-5195', 'dirty pipe': 'CVE-2022-0847', dirtypipe: 'CVE-2022-0847',
  poodle: 'CVE-2014-3566', 'regresshion': 'CVE-2024-6387', 'xz backdoor': 'CVE-2024-3094', 'xz utils backdoor': 'CVE-2024-3094',
  moveit: 'CVE-2023-34362', 'http/2 rapid reset': 'CVE-2023-44487', 'rapid reset': 'CVE-2023-44487', 'looney tunables': 'CVE-2023-4911',
};
async function cveLookup({ id, query }, fetchJson, fetchBuffer = fetchBufferLive) {
  const nick = CVE_NICKNAMES[String(id || query || '').trim().toLowerCase().replace(/[\s_-]+(vulnerability|bug|exploit|cve)$/, '').replace(/-/g, '')]
    ?? CVE_NICKNAMES[String(id || query || '').trim().toLowerCase()];
  const cveId = (nick || String(id || query || '').toUpperCase().match(/CVE-\d{4}-\d{4,}/)?.[0]);
  if (cveId) {
    const [nvd, epssApi, kev] = await Promise.all([
      fetchJson(`https://services.nvd.nist.gov/rest/json/cves/2.0?cveId=${cveId}`, 'NVD'),
      // Tried twice: s-cve-kev got "EPSS: no score" for CVE-2024-3400 when FIRST's API failed once, and the
      // answer called the score unconfirmed (security-p4, 2026-11-08; the API answered 0.99999 minutes later).
      fetchJson(`https://api.first.org/data/v1/epss?cve=${cveId}`, 'EPSS').catch(() => fetchJson(`https://api.first.org/data/v1/epss?cve=${cveId}`, 'EPSS')).catch(() => undefined),
      kevList(fetchJson).catch(() => null),
    ]);
    const cve = nvd?.vulnerabilities?.[0]?.cve;
    if (!cve) return `NVD has no record of ${cveId} (it may be reserved or not yet published).`;
    // undefined: the lookup failed (said so); null: FIRST has no score for it. With the API down twice, the
    // daily file gives the score with its own date.
    let epss = epssApi === undefined ? undefined : epssApi?.data?.find((e) => e.cve === cveId) || null;
    if (epss === undefined) epss = await epssFromDaily(cveId, fetchBuffer).catch(() => undefined);
    return formatCve(cve, epss, kev?.find((k) => k.cveID === cveId), { kevKnown: kev !== null });
  }
  const words = String(query || '').trim();
  if (!words) throw new Error('Give id (a CVE id like CVE-2024-3400) or query (a product or words, e.g. "fortinet fortigate ssl vpn").');
  // NVD lists the oldest first, so the newest are on the last page: for "ServiceNow" the first page ended in 2024 and was
  // called the newest, in a week with an exploited one (2026-12-24).
  const search = `https://services.nvd.nist.gov/rest/json/cves/2.0?keywordSearch=${encodeURIComponent(words)}&resultsPerPage=20`;
  let nvd = await fetchJson(search, 'NVD'), newest = true;
  if (nvd?.totalResults > 20) {
    const last = await fetchJson(`${search}&startIndex=${nvd.totalResults - 20}`, 'NVD').catch(() => null); // said in the heading below
    if (last?.vulnerabilities?.length) nvd = last; else newest = false;
  }
  const list = (nvd?.vulnerabilities || []).map((v) => v.cve).sort((a, b) => String(b.published).localeCompare(String(a.published))).slice(0, 10);
  const kev = await kevList(fetchJson).catch(() => []);
  // CISA's list of what is being exploited, by vendor and product: NVD's text may not have the words.
  const asked = words.toLowerCase().split(/\s+/), hot = kev.filter((k) => { const t = `${k.vendorProject} ${k.product} ${k.vulnerabilityName}`.toLowerCase(); return asked.every((w) => t.includes(w)); })
    .sort((a, b) => String(b.dateAdded).localeCompare(String(a.dateAdded)));
  const exploited = hot.length ? [`Exploited in the wild (CISA KEV), ${hot.length > 5 ? `the 5 latest of ${hot.length}` : `${hot.length} in all`}:`, ...hot.slice(0, 5).map((k) => `- ${k.cveID} (added ${k.dateAdded}): ${cut(k.vulnerabilityName, 120)}`)] : [];
  if (!list.length) return [`NVD has no CVEs matching "${words}".`, ...exploited].join('\n');
  return [`${nvd.totalResults} NVD CVE${nvd.totalResults === 1 ? '' : 's'} match "${words}"${nvd.totalResults > list.length ? `; ${newest ? `the ${list.length} newest` : `${list.length} of the OLDEST (the page with the newest could not be read: try again)`}` : ''} (open one with id for EPSS and details):`,
    `COUNTS: MATCHES NOT SHOWN=${Math.max(0,nvd.totalResults-list.length)}`,
    ...exploited, ...(exploited.length ? ['From NVD:'] : []),
    ...list.map((c) => {
      const m = c.metrics || {};
      const s = [...(m.cvssMetricV40 || []), ...(m.cvssMetricV31 || []), ...(m.cvssMetricV30 || [])][0]?.cvssData;
      return `- ${c.id} (${day(c.published)}) ${s ? `${s.baseScore} ${s.baseSeverity}` : 'unscored'}${kev.some((k) => k.cveID === c.id) ? ' · EXPLOITED (CISA KEV)' : ''}: ${cut((c.descriptions || []).find((d) => d.lang === 'en')?.value, 160)}`;
    })].join('\n');
}

// ---- whois (RDAP) --------------------------------------------------------------------------------
const vcardName = (e) => e?.vcardArray?.[1]?.find((x) => x[0] === 'fn')?.[3] || e?.handle || '';
export function formatRdap(r, target) {
  if (!r) return `No registration record found for ${target}.`;
  const ev = (a) => day((r.events || []).find((e) => e.eventAction === a)?.eventDate);
  const role = (name) => (r.entities || []).filter((e) => (e.roles || []).includes(name)).map(vcardName).filter(Boolean).join(', ');
  if (r.objectClassName === 'ip network') {
    return [`${target}: network ${r.name || ''} (${r.handle || ''}), ${r.startAddress} to ${r.endAddress}${r.country ? `, ${r.country}` : ''}`,
      role('registrant') ? `Owner: ${role('registrant')}` : '', role('abuse') ? `Abuse contact: ${role('abuse')}` : '',
      ev('registration') ? `Registered ${ev('registration')}, last changed ${ev('last changed')}` : ''].filter(Boolean).join('\n');
  }
  return [`${r.ldhName || target}`,
    role('registrar') ? `Registrar: ${role('registrar')}` : '',
    `Registered ${ev('registration') || '?'}, expires ${ev('expiration') || '?'}, last changed ${ev('last changed') || '?'}`,
    r.status?.length ? `Status: ${r.status.join(', ')}` : '',
    r.nameservers?.length ? `Name servers: ${r.nameservers.map((n) => n.ldhName.toLowerCase()).join(', ')}` : '',
    r.secureDNS ? `DNSSEC: ${r.secureDNS.delegationSigned ? 'signed' : 'not signed'}` : '',
    role('registrant') ? `Registrant: ${role('registrant')}` : 'Registrant: not shown (usually privacy-redacted)'].filter(Boolean).join('\n');
}
// Classic WHOIS (port 43) for registries without RDAP: .edu has none, and rdap.org found nothing for
// school.edu (2026-10-31). IANA names the registry's WHOIS server; that server's answer is trimmed.
function whois43(server, query, connect = net.connect) {
  return new Promise((resolve, reject) => {
    let out = '';
    const s = connect({ host: server, port: 43, timeout: 15000 }, () => s.write(`${query}\r\n`));
    s.on('data', (d) => { out += d; if (out.length > 60000) s.destroy(); });
    s.on('end', () => resolve(out));
    s.on('close', () => resolve(out));
    s.on('timeout', () => { s.destroy(); reject(new Error(`${server} timed out`)); });
    s.on('error', reject);
  });
}
export function trimWhois(text) {
  // The record starts at "Domain Name:"; the registry's terms of use come before it (EDUCAUSE's did).
  const s = String(text || '');
  const at = s.search(/^\s*Domain Name:/im);
  const keep = (at > 0 ? s.slice(at) : s).split(/\r?\n/).map((l) => l.trimEnd())
    .filter((l) => l.trim() && !/^\s*(%|#|>>>|NOTICE|TERMS OF USE|by the following terms|The data in|this query|URL of the ICANN|For more information)/i.test(l));
  return keep.slice(0, 40).join('\n');
}
async function whois({ target }, fetchJson, query43 = whois43) {
  const t = String(target || '').trim().replace(/^https?:\/\//, '').replace(/\/.*$/, '').toLowerCase();
  if (!t) throw new Error('Give target: a domain (example.com) or an IP address.');
  const ip = net.isIP(t);
  const rdap = await fetchJson(`https://rdap.org/${ip ? 'ip' : 'domain'}/${encodeURIComponent(t)}`, 'RDAP').catch(() => null);
  if (rdap) return formatRdap(rdap, t);
  const iana = await query43('whois.iana.org', ip ? t : t.split('.').pop()).catch(() => '');
  const server = (iana.match(/^(?:refer|whois):\s*(\S+)/im) || [])[1];
  if (!server) return `No registration record found for ${t} (no RDAP or WHOIS server answered).`;
  const text = trimWhois(await query43(server, t).catch((e) => `(${e.message})`));
  return text ? `${t} (WHOIS from ${server}; this registry has no RDAP):\n${text}` : `No registration record found for ${t} at ${server}.`;
}

// ---- dns and email defenses ------------------------------------------------------------------------
export function emailPosture(txt, dmarcTxt, dkim, revoked = false) {
  const spf = txt.find((t) => /^v=spf1\b/i.test(t));
  const dmarc = dmarcTxt.find((t) => /^v=DMARC1\b/i.test(t));
  const policy = dmarc?.match(/\bp=(\w+)/i)?.[1]?.toLowerCase();
  const all = spf?.match(/([~?+-])all\b/)?.[1];
  const notes = [];
  if (!spf) notes.push('No SPF record: anyone can claim to send mail from this domain.');
  else if (all === '+' || all === '?') notes.push(`SPF ends in "${all}all": it doesn't reject unlisted senders.`);
  if (!dmarc) notes.push('No DMARC record: spoofed mail from this domain isn\'t rejected or reported.');
  else if (policy === 'none') notes.push('DMARC policy is "none": spoofed mail is only reported, not blocked.');
  return [
    `SPF: ${spf || 'none'}`,
    `DMARC: ${dmarc || 'none'}`,
    `DKIM: ${dkim.length ? `found for selector${dkim.length > 1 ? 's' : ''} ${dkim.join(', ')}` : revoked ? 'no working key: the selectors that answered hold an empty (revoked) one' : 'none of the common selectors (google, selector1, selector2, default, k1, s1, s2) answered; the domain may use others'}`,
    // The policies spelled out on their own line: told "DMARC quarantine or reject", sec-8's answer said
    // the record was "truncated" and never named p=reject, though the line above had it (2026-11-04).
    `In short: SPF ${!spf ? 'missing' : { '-': 'hard fail (-all)', '~': 'soft fail (~all)', '?': 'neutral (?all)', '+': 'allow all (+all)' }[all] || 'with no all rule'}; DMARC ${dmarc ? `policy p=${policy || 'unset'}` : 'missing'}; DKIM ${dkim.length ? 'found' : revoked ? 'revoked (empty keys)' : 'not found on common selectors'}.`,
    notes.length ? `Weak spots: ${notes.join(' ')}` : `Email spoofing defenses look complete (SPF ${all === '-' ? 'hard fail' : 'soft fail'}, DMARC p=${policy}).`,
  ].join('\n');
}
async function dnsLookup({ target }, resolver) {
  const d = String(target || '').trim().replace(/^https?:\/\//, '').replace(/\/.*$/, '').toLowerCase();
  if (!d || net.isIP(d)) throw new Error('Give target: a domain name (example.com).');
  const safe = (p) => p.catch(() => []);
  const [a, aaaa, mx, ns, txt, caa, dmarc] = await Promise.all([safe(resolver.resolve4(d)), safe(resolver.resolve6(d)), safe(resolver.resolveMx(d)), safe(resolver.resolveNs(d)),
    safe(resolver.resolveTxt(d)), safe(resolver.resolveCaa(d)), safe(resolver.resolveTxt(`_dmarc.${d}`))]);
  const selectors = ['google', 'selector1', 'selector2', 'default', 'k1', 's1', 's2'];
  const dkim = (await Promise.all(selectors.map((s) => safe(resolver.resolveTxt(`${s}._domainkey.${d}`)).then((r) => (r.length ? { s, key: !/(^|;)\s*p=\s*(;|$)/i.test(r.flat().join('')) } : null))))).filter(Boolean);
  const keys = dkim.filter((x) => x.key).map((x) => x.s), noMail = mx.length === 1 && !mx[0].exchange.replace(/\.$/, ''); // an empty p= is a key taken back (RFC 6376), MX "." is no mail (RFC 7505)
  const flat = (rows) => rows.map((r) => (Array.isArray(r) ? r.join('') : r));
  if (!a.length && !aaaa.length && !mx.length && !ns.length) return `${d} has no DNS records (it may not exist).`;
  return [`DNS for ${d}:`,
    `A: ${a.join(', ') || 'none'}`, `AAAA: ${aaaa.join(', ') || 'none'}`,
    noMail ? 'MX: none, the domain says it takes no email (null MX)' : `MX: ${mx.sort((x, y) => x.priority - y.priority).map((m) => `${m.exchange} (${m.priority})`).join(', ') || 'none'}`,
    `NS: ${ns.join(', ') || 'none'}`,
    `CAA: ${caa.map((c) => Object.entries(c).filter(([k]) => k !== 'critical').map(([k, v]) => `${k} ${v}`).join(' ')).join('; ') || 'none (any certificate authority may issue)'}`,
    `TXT: ${flat(txt).map((t) => cut(t, 120)).join(' | ') || 'none'}`,
    '', 'Email defenses:', emailPosture(flat(txt), flat(dmarc), keys, dkim.length > keys.length)].join('\n');
}

// ---- subdomains (certificate transparency) ----------------------------------------------------------
// Cert Spotter's issuances (api.certspotter.com, keyless) in crt.sh's row shape.
export const certSpotterRows = (list) => (Array.isArray(list) ? list : []).map((c) => ({ name_value: (c.dns_names || []).join('\n'), not_before: c.not_before || '', not_after: c.not_after || '', issuer_name: c.issuer?.name || c.issuer?.friendly_name || '' }));
export function formatSubdomains(rows, domain, source = 'crt.sh') {
  const names = new Map();
  for (const r of rows || []) {
    for (const n of String(r.name_value || '').toLowerCase().split('\n')) {
      const name = n.trim().replace(/^\*\./, '');
      if (!name.endsWith(domain)) continue;
      const prev = names.get(name);
      if (!prev || r.not_before > prev.not_before) names.set(name, { not_before: r.not_before, not_after: r.not_after, issuer: (r.issuer_name.match(/O=([^,]+)/) || [])[1] || r.issuer_name });
    }
  }
  if (!names.size) return `No certificates found for ${domain} in certificate transparency logs.`;
  const list = [...names].sort((a, b) => b[1].not_before.localeCompare(a[1].not_before));
  const link = source === 'crt.sh' ? `https://crt.sh/?q=%25.${domain}` : `https://api.certspotter.com/v1/issuances?domain=${domain}&include_subdomains=true&expand=dns_names`;
  return [`${names.size} names under ${domain} in certificate transparency logs (${source}), newest certificate first:`,
    `COUNTS: NAMES NOT SHOWN=${Math.max(0,list.length-60)}`,
    ...list.slice(0, 60).map(([n, c]) => `- ${n} (cert ${day(c.not_before)} to ${day(c.not_after)}, ${c.issuer})`),
    list.length > 60 ? `…and ${list.length - 60} more.` : '',
    `These are names certificates were issued for; some may no longer resolve. Source: ${link}`].filter(Boolean).join('\n');
}
// crt.sh often times out on a big domain: s-subdomains got "The operation was aborted due to timeout"
// and no names (sec-n2, 2026-11-06). Cert Spotter reads the same logs.
async function subdomains({ target }, fetchJson) {
  const d = String(target || '').trim().replace(/^https?:\/\//, '').replace(/^\*\./, '').replace(/\/.*$/, '').toLowerCase();
  if (!/^[a-z0-9.-]+\.[a-z]{2,}$/.test(d)) throw new Error('Give target: a domain name (example.com).');
  let crtError;
  try {
    const rows = await fetchJson(`https://crt.sh/?q=%25.${encodeURIComponent(d)}&output=json`, 'crt.sh');
    if (Array.isArray(rows) && rows.length) return formatSubdomains(rows, d);
  } catch (e) { crtError = e; }
  try {
    const rows = certSpotterRows(await fetchJson(`https://api.certspotter.com/v1/issuances?domain=${encodeURIComponent(d)}&include_subdomains=true&expand=dns_names&expand=issuer`, 'Cert Spotter'));
    if (rows.length || !crtError) return formatSubdomains(rows, d, 'Cert Spotter');
  } catch (e) { if (!crtError) throw e; }
  throw crtError;
}

// ---- site: security headers and TLS -----------------------------------------------------------------
const HEADERS = [
  ['strict-transport-security', 'HSTS (forces HTTPS)'], ['content-security-policy', 'Content-Security-Policy (limits scripts)'],
  ['x-frame-options', 'X-Frame-Options (blocks clickjacking)'], ['x-content-type-options', 'X-Content-Type-Options'],
  ['referrer-policy', 'Referrer-Policy'], ['permissions-policy', 'Permissions-Policy'],
];
export function gradeHeaders(headers) {
  const h = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
  const frameOk = h['x-frame-options'] || /frame-ancestors/i.test(h['content-security-policy'] || '');
  const present = HEADERS.filter(([k]) => h[k] || (k === 'x-frame-options' && frameOk));
  const missing = HEADERS.filter(([k]) => !present.some(([p]) => p === k));
  const score = present.length;
  const grade = score >= 6 ? 'A' : score >= 5 ? 'B' : score >= 3 ? 'C' : score >= 1 ? 'D' : 'F';
  const leaks = ['server', 'x-powered-by', 'x-aspnet-version'].filter((k) => h[k] && /\d/.test(h[k])).map((k) => `${k}: ${h[k]}`);
  return [`Security headers: grade ${grade} (${score} of ${HEADERS.length})`,
    present.length ? `Present: ${present.map(([, n]) => n).join(', ')}` : '',
    missing.length ? `Missing: ${missing.map(([, n]) => n).join(', ')}` : '',
    leaks.length ? `Version details exposed: ${leaks.join('; ')}` : ''].filter(Boolean).join('\n');
}
function tlsInfo(host, port = 443, connect = tls.connect) {
  return new Promise((resolve) => {
    const s = connect({ host, port, servername: host, rejectUnauthorized: false, timeout: 15000 }, () => {
      const c = s.getPeerCertificate();
      const days = Math.round((new Date(c.valid_to) - Date.now()) / 86400000);
      resolve(`TLS: ${s.getProtocol()}, certificate for ${c.subject?.CN || '?'} from ${c.issuer?.O || c.issuer?.CN || '?'}, valid ${day(new Date(c.valid_from).toISOString())} to ${day(new Date(c.valid_to).toISOString())} (${days < 0 ? `EXPIRED ${-days} days ago` : `${days} days left`})${s.authorized ? '' : `; NOT TRUSTED: ${s.authorizationError}`}`);
      s.end();
    });
    s.on('error', (e) => resolve(`TLS: could not connect (${e.message})`));
    s.on('timeout', () => { s.destroy(); resolve('TLS: timed out'); });
  });
}
async function site({ target }, deps) {
  let url;
  try { url = new URL(/^https?:\/\//i.test(target) ? target : `https://${target}`); } catch { throw new Error('Give target: a website address (example.com).'); }
  const res = await (deps.fetch || fetch)(url.href, { method: 'GET', redirect: 'follow', headers: { 'user-agent': UA['user-agent'] }, signal: AbortSignal.timeout(20000) });
  const headers = Object.fromEntries(res.headers.entries());
  const tlsLine = url.protocol === 'https:' ? await (deps.tlsInfo || tlsInfo)(url.hostname) : 'TLS: none (plain HTTP)';
  return [`${url.href} answered ${res.status}${res.url && res.url !== url.href ? ` (redirected to ${res.url})` : ''}`, gradeHeaders(headers), tlsLine].join('\n');
}

// ---- email_headers: phishing signs ------------------------------------------------------------------
const domainOf = (s) => (String(s || '').match(/@([a-z0-9.-]+\.[a-z]{2,})/i)?.[1] || '').toLowerCase();
const base = (d) => d.split('.').slice(-2).join('.');
export function readEmailHeaders(raw) {
  const text = String(raw || '').replace(/\r\n/g, '\n').replace(/\n[ \t]+/g, ' ');
  const all = (name) => [...text.matchAll(new RegExp(`^${name}:\\s*(.*)$`, 'gim'))].map((m) => m[1].trim());
  const one = (name) => all(name)[0] || '';
  if (!one('from') && !all('received').length) throw new Error('Give raw: the email\'s full header block (in Gmail: More > Show original; in Outlook: File > Properties > Internet headers).');
  const auth = all('authentication-results').join(' ');
  const result = (m) => (auth.match(new RegExp(`\\b${m}=(\\w+)`, 'i')) || [])[1]?.toLowerCase() || '';
  const spf = result('spf') || (one('received-spf').match(/^(\w+)/) || [])[1]?.toLowerCase() || '';
  const dkim = result('dkim');
  const dmarc = result('dmarc');
  const from = domainOf(one('from'));
  const returnPath = domainOf(one('return-path'));
  const replyTo = domainOf(one('reply-to'));
  const received = all('received');
  const ips = received.map((r) => (r.match(/\[(\d{1,3}(?:\.\d{1,3}){3})\]/) || [])[1]).filter((ip) => ip && !/^(10\.|127\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(ip));
  const signs = [];
  for (const [n, v] of [['SPF', spf], ['DKIM', dkim], ['DMARC', dmarc]]) if (v && !/^pass$/.test(v)) signs.push(`${n} ${v}`);
  if (from && returnPath && base(from) !== base(returnPath)) signs.push(`From domain ${from} differs from the Return-Path ${returnPath}`);
  if (from && replyTo && base(from) !== base(replyTo)) signs.push(`replies go to ${replyTo}, not the sender's ${from}`);
  if (/[^\x00-\x7f]/.test(one('from'))) signs.push('the From name has non-ASCII characters (look-alike letters are a common trick)');
  return [`From: ${one('from') || '?'}`, `Subject: ${cut(one('subject'), 140) || '?'}`,
    `Authentication: SPF ${spf || 'not shown'}, DKIM ${dkim || 'not shown'}, DMARC ${dmarc || 'not shown'}`,
    `Return-Path: ${one('return-path') || 'none'}${replyTo ? ` · Reply-To: ${one('reply-to')}` : ''}`,
    `Relay hops: ${received.length}${ips.length ? `; the earliest public IP it came from: ${ips.at(-1)} (look it up with security action whois)` : ''}`,
    signs.length ? `Phishing signs: ${signs.join('; ')}.` : 'No header-level phishing signs (the links and attachments still need checking).',
  ].join('\n');
}

// ---- ports: the user's own machine or network only ------------------------------------------------------
export const isPrivate = (ip) => net.isIP(String(ip))===4 ? /^(127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|169\.254\.)/.test(ip) : net.isIP(String(ip))===6 && (ip === '::1' || /^f[cd][0-9a-f]{2}:|^fe80:/i.test(ip));
const COMMON = [[21, 'FTP'], [22, 'SSH'], [23, 'Telnet'], [25, 'SMTP'], [53, 'DNS'], [80, 'HTTP'], [110, 'POP3'], [135, 'MS RPC'], [139, 'NetBIOS'], [143, 'IMAP'], [443, 'HTTPS'], [445, 'SMB'], [1433, 'MS SQL'], [3306, 'MySQL'], [3389, 'RDP'], [5432, 'PostgreSQL'], [5900, 'VNC'], [8080, 'HTTP alt'], [8443, 'HTTPS alt'], [9100, 'printer']];
function probe(host, port, timeout = 800, signal) {
  return new Promise((resolve) => {
    if(signal?.aborted){resolve(false);return;}
    const s = net.connect({ host, port, timeout });
    const done=value=>{signal?.removeEventListener('abort',stop);s.destroy();resolve(value);};
    const stop=()=>done(false);signal?.addEventListener('abort',stop,{once:true});
    s.on('connect', () => done(true));
    s.on('timeout', () => done(false));
    s.on('error', () => done(false));
  });
}
async function ports({ target }, deps) {
  deps.signal?.throwIfAborted();
  const host = String(target || '127.0.0.1').trim();
  let ip = host;
  if (!net.isIP(host)) { try { ip = (await (deps.dns || dnsPromises).lookup(host)).address; } catch { throw new Error(`${host} doesn't resolve.`); } }
  if (!isPrivate(ip)) throw new Error(`Not checked: ${host} (${ip}) isn't on this computer or the home network. Port checks are only for the user's own devices; checking others' systems needs their permission.`);
  const open = [];
  const check = deps.probe || probe;
  await Promise.all(COMMON.map(async ([p, name]) => { deps.signal?.throwIfAborted(); if (await check(ip, p, 800, deps.signal)) open.push([p, name]); }));
  open.sort((a, b) => a[0] - b[0]);
  const risky = open.filter(([p]) => [21, 23, 135, 139, 445, 3389, 5900].includes(p));
  return [`${host}${ip !== host ? ` (${ip})` : ''}: ${open.length ? `open: ${open.map(([p, n]) => `${p} ${n}`).join(', ')}` : 'none of the 20 common ports answered'}`,
    /^127\.|^::1$/.test(ip) ? 'Scope: loopback on this PC only. No home-network devices were scanned; use action network for the connected private LAN.' : 'Scope: this one private host only; not a subnet-wide network scan.',
    risky.length ? `Worth a look: ${risky.map(([p, n]) => `${p} ${n}`).join(', ')} ${risky.length > 1 ? 'are' : 'is'} often targeted; close or firewall ${risky.length > 1 ? 'them' : 'it'} if not needed.` : ''].filter(Boolean).join('\n');
}

async function network(args,deps) {
  if(args.target)throw new Error('network discovers local interfaces; omit target. Arbitrary subnet/host targets are not accepted.');
  const plan=await discoverLocalNetwork(deps),lines=['CONNECTED PRIVATE IPv4 NETWORK CHECK (partial)'];
  if(!plan.interfaces.length)return lines[0]+'\nCOUNTS: NETWORKS NOT ASSESSED=1\nNo attached private IPv4 interface with a same-subnet default gateway was found. Nothing was scanned; loopback is not a substitute. IPv6-only/VPN networks were not assessed.';
  lines.push(`COUNTS: HOSTS CHECKED=${plan.targets.length}; DISCOVERED HOSTS NOT CHECKED=${plan.discovered-plan.targets.length}`);
  lines.push(...plan.interfaces.map(n=>`Interface: ${n.name}; address ${n.address}/${n.prefix}; gateway ${n.gateway}`));
  lines.push(`Checking ${plan.targets.length} of ${plan.discovered} discovered private targets, 20 common TCP ports each; gateway plus known ARP neighbors, no subnet-wide sweep.`);
  for(const target of plan.targets){deps.signal?.throwIfAborted();lines.push(await ports({target},deps));}
  lines.push('Scope: only the listed hosts/ports were checked. This does not establish that the network is secure.');
  return lines.join('\n');
}

// ---- routing: questions other tools get that this one answers from the source ------------------------
// sec-1 (2026-10-31) asked research "who is the registrar for wikipedia.org" and read web pages about
// other domains, and port-scanned with nmap through run_command, outside the ports action's limits.
export function securityLookups(question) {
  const q = String(question || '');
  const out = [];
  for (const id of new Set((q.match(/\bCVE-\d{4}-\d{4,7}\b/gi) || []).map((s) => s.toUpperCase()))) out.push({ action: 'cve', id });
  // "registered", "registration" and "expires" only about a domain: act-7 searched "demoqa.com ... student
  // registration subject dropdown" and was sent to whois (2026-11-01).
  const domainAsk = /\b(registrar|whois|registrant)\b/i.test(q) || /\bdomains?\b[^.?!\n]{0,40}\b(registered|registration|expir\w*)\b|\b(registered|registration|expir\w*)\b[^.?!\n]{0,40}\bdomains?\b/i.test(q);
  if (domainAsk || /\b(owns?|owner|belongs?|whose)\b/i.test(q)) {
    for (const ip of new Set(q.match(/\b\d{1,3}(?:\.\d{1,3}){3}\b/g) || [])) out.push({ action: 'whois', target: ip });
  }
  if (domainAsk) {
    for (const d of new Set((q.match(/\b(?:[a-z0-9-]+\.)+[a-z]{2,}\b/gi) || []).map((s) => s.toLowerCase()))) out.push({ action: 'whois', target: d });
  }
  return out.slice(0, 4);
}
export const isPortScan = (command) => /^\s*(?:sudo\s+)?(?:nmap|masscan|zmap|rustscan|naabu)(?:\.exe)?\b/i.test(String(command || '')) || /\bTest-NetConnection\b[^|;]*-Port\b/i.test(String(command || ''));

export async function security(args = {}, deps = {}) {
  const fetchJson = deps.fetchJson || fetchJsonLive;
  const action = String(args.action || '').toLowerCase();
  if (action === 'cve') return cveLookup(args, fetchJson, deps.fetchBuffer);
  if (action === 'whois') return whois(args, fetchJson, deps.whois43);
  if (action === 'dns') return dnsLookup(args, deps.dns || dnsPromises);
  if (action === 'subdomains') return subdomains(args, fetchJson);
  if (action === 'site') return site(args, deps);
  if (action === 'email_headers') return readEmailHeaders(args.raw);
  if (action === 'ports') return ports(args, deps);
  if (action === 'network') return network(args,deps);
  throw new Error('action must be cve, whois, dns, subdomains, site, email_headers, ports or network.');
}
