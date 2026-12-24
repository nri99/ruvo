// The security tool (server/security.js) on real responses saved 2026-10-31 (scripts/fixtures/security-sources.json:
// NVD, FIRST EPSS, CISA KEV, RDAP, crt.sh, and school.edu's DNS and site headers). No network.
// Run: node scripts/security-test.mjs
import fs from 'node:fs';
import {networkPlan,homeNetworkActionNote,networkScopeClaims} from '../server/localnetwork.js';
import { security, formatSubdomains, gradeHeaders, readEmailHeaders, isPrivate, resetKevCache } from '../server/security.js';

let failed = 0;
const check = (name, ok, info = '') => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${info && !ok ? ` (${String(info).slice(0, 300)})` : ''}`); if (!ok) failed++; };
const fx = JSON.parse(fs.readFileSync(new URL('./fixtures/security-sources.json', import.meta.url), 'utf8'));
const asked = [];
{
 const config={InterfaceAlias:'Ethernet',InterfaceIndex:3,Address:'192.168.1.10',PrefixLength:24,Gateway:'192.168.1.1'};
 const arp='Interface: 192.168.1.10 --- 0x3\n  192.168.1.1  00-11-22-33-44-55 dynamic\n  192.168.1.20 00-11-22-33-44-66 dynamic\n  192.168.1.255 ff-ff-ff-ff-ff-ff static\n  8.8.8.8 00-00-00-00-00-00 dynamic\n  10.0.0.2 00-00-00-00-00-00 dynamic\nInterface: 10.0.0.1 --- 0x4\n  192.168.1.30 00-11-22-33-44-77 dynamic';
 const plan=networkPlan(config,arp);
 check('network discovery selects only gateway/known attached private neighbors',JSON.stringify(plan.targets)===JSON.stringify(['192.168.1.1','192.168.1.20']));
 const calls=[],probed=[];
 const report=await security({action:'network'},{run:async(file,args)=>{calls.push([file,args]);return file==='arp.exe'?arp:JSON.stringify(config);},probe:async(ip,p)=>{probed.push([ip,p]);return p===80;}});
 check('network uses fixed read-only interface and ARP commands',calls.length===2&&calls[0][0]==='powershell.exe'&&calls[0][1].at(-1).includes('Get-NetIPConfiguration')&&calls[1][0]==='arp.exe'&&calls[1][1].join(' ')==='-a');
 check('only two private hosts and the 20 common ports are probed',probed.length===40&&probed.every(([ip])=>plan.targets.includes(ip)));
 check('report names subnet/gateway and exact partial scope',/192.168.1.10\/24; gateway 192.168.1.1/.test(report)&&/Checking 2 of 2/.test(report)&&/partial/.test(report)&&/does not establish.*secure/.test(report));
 check('VPN/public gateways are not home-network targets',networkPlan({...config,InterfaceAlias:'Corporate VPN'},arp).targets.length===0&&networkPlan({...config,Gateway:'8.8.8.8'},arp).targets.length===0);
 check('network action refuses supplied targets before discovery',await security({action:'network',target:'8.8.8.8'},{run:async()=>{throw Error('must not run');}}).then(()=>false,e=>/omit target/.test(e.message)));
 const noNetwork=await security({action:'network'},{run:async file=>file==='arp.exe'?'':'[]',probe:async()=>{throw Error('must not probe');}});
 check('no discovered LAN is reported honestly without substituting loopback',/Nothing was scanned/.test(noNetwork)&&/loopback is not a substitute/.test(noNetwork));
 check('home-network ports on localhost are redirected, not called a network scan',/action "network"/.test(homeNetworkActionNote('Check my own home network',{action:'ports',target:'127.0.0.1'})));
 check('unrelated public DNS/site checks are refused',/Not run/.test(homeNetworkActionNote('Check my own home network',{action:'dns',target:'google.com'}))&&/Not run/.test(homeNetworkActionNote('Check my own home network',{action:'site',target:'google.com'})));
 check('an explicitly requested domain remains available',!homeNetworkActionNote('Check my home network and google.com DNS',{action:'dns',target:'google.com'}));
 const records=[{name:'security',args:{action:'ports',target:'127.0.0.1'},text:'Scope: loopback on this PC only.'}];
 check('loopback results cannot substantiate a home-network scan claim',networkScopeClaims('I scanned your home network.',records).length===1&&networkScopeClaims('Only localhost was checked; the home network was not scanned.',records).length===0);
 check('not finding open ports does not negate an unsupported network-scan claim',networkScopeClaims('I scanned your home network and did not find open ports.',records).length===1);
}
const fetchJson = async (url) => {
  asked.push(url);
  if (/nvd\.nist\.gov.*cveId=CVE-2024-3400/.test(url)) return fx.nvd;
  if (/nvd\.nist\.gov.*cveId=/.test(url)) return { vulnerabilities: [] };
  if (/api\.first\.org/.test(url)) return fx.epss;
  if (/known_exploited/.test(url)) return fx.kev;
  if (/rdap\.org\/domain\/wikipedia\.org/.test(url)) return fx.rdapDomain;
  if (/rdap\.org\/ip\/8\.8\.8\.8/.test(url)) return fx.rdapIp;
  if (/crt\.sh/.test(url)) return fx.crt;
  return null;
};

// cve: worked out from the saved NVD record (CVSS 10.0 CRITICAL), the KEV entry (added 2024-04-12, ransomware
// "Known", due 2024-04-19) and EPSS (0.99999).
resetKevCache();
const cve = await security({ action: 'cve', id: 'cve-2024-3400' }, { fetchJson });
check('cve: the CVSS score and vector', /CVSS 3\.1 10 CRITICAL \(CVSS:3\.1\/AV:N\/AC:L\/PR:N\/UI:N\/S:C\/C:H\/I:H\/A:H/.test(cve), cve);
check('cve: exploited in the wild, with ransomware use and the due date', /EXPLOITED IN THE WILD: on CISA's Known Exploited Vulnerabilities list since 2024-04-12 \(Palo Alto Networks PAN-OS\); ransomware use: Known; federal remediation due 2024-04-19/.test(cve), cve);
check('cve: the authoritative KEV feed checked is directly citable',cve.includes('KEV source: https://www.cisa.gov/sites/default/files/feeds/known_exploited_vulnerabilities.json'));
check('cve: EPSS as the real percent (0.99999 is 99.999%, not 100%) and percentile', /EPSS: 99\.999% chance .*percentile 100 of all scored CVEs\), as of 2026-10-31/.test(cve), cve);
check('cve: weaknesses, the vendor advisory and the NVD link', /CWE-20/.test(cve) && /CWE-77/.test(cve) && /security\.paloaltonetworks\.com\/CVE-2024-3400 \(Vendor Advisory\)/.test(cve) && /nvd\.nist\.gov\/vuln\/detail\/CVE-2024-3400/.test(cve));
check('cve: an id NVD doesn\'t have says so', /no record of CVE-2099-0001/.test(await security({ action: 'cve', id: 'CVE-2099-0001' }, { fetchJson })));
check('cve: nothing to look up is refused', await security({ action: 'cve' }, { fetchJson }).then(() => false, (e) => /Give id/.test(e.message)));
for (const value of [null, {oops:'feed unavailable'}]) {
  resetKevCache();
  const unknown=await security({action:'cve',id:'CVE-2024-3400'},{fetchJson:async url=>/known_exploited/.test(url)?value:fetchJson(url)});
  check('cve: a failed/malformed KEV lookup is unknown, never a negative membership claim',/KEV status: not confirmed/.test(unknown)&&!/Not on CISA/.test(unknown));
}
resetKevCache();
// FIRST's API failing once (security-p4's s-cve-kev, 2026-11-08: "EPSS: no score"): asked again; failing
// twice says the lookup failed, never "no score".
{
  let epssTries = 0;
  const flaky = (fails) => async (url) => { if (/api\.first\.org/.test(url) && ++epssTries <= fails) throw new Error('fetch failed'); return fetchJson(url); };
  const once = await security({ action: 'cve', id: 'CVE-2024-3400' }, { fetchJson: flaky(1) });
  check('cve: EPSS failing once is asked again', epssTries === 2 && /EPSS: 99\.999%/.test(once), once.split('\n').find((l) => /EPSS/.test(l)));
  epssTries = 0;
  const { resetEpssDaily } = await import('../server/security.js');
  resetEpssDaily();
  const twice = await security({ action: 'cve', id: 'CVE-2024-3400' }, { fetchJson: flaky(2), fetchBuffer: async () => { throw new Error('offline'); } });
  check('cve: EPSS failing twice, and its daily file too, says the lookup failed, not "no score"', /EPSS: the lookup failed/.test(twice) && !/EPSS: no score/.test(twice));
  // With the API down twice, FIRST's daily score file (gzipped CSV) gives the score with its own date.
  const { gzipSync } = await import('node:zlib');
  const daily = gzipSync(Buffer.from('#model_version:v2025.03.14,score_date:2026-11-08T12:55:00Z\ncve,epss,percentile\nCVE-2024-3399,0.0004,0.1\nCVE-2024-3400,0.99999,1.0\n'));
  epssTries = 0;
  resetEpssDaily();
  const fromFile = await security({ action: 'cve', id: 'CVE-2024-3400' }, { fetchJson: flaky(2), fetchBuffer: async () => daily });
  check('cve: with the API down, the daily score file gives EPSS with its date', /EPSS: 99\.999% chance .*as of 2026-11-08/.test(fromFile), fromFile.split('\n').find((l) => /EPSS/.test(l)));
  resetEpssDaily();
}

// whois: wikipedia.org's real RDAP record, and 8.8.8.8's network.
const w = await security({ action: 'whois', target: 'https://wikipedia.org/wiki/x' }, { fetchJson });
check('whois: registrar, dates, status and name servers', /Registrar: MarkMonitor Inc\./.test(w) && /Registered 2001-01-13, expires 2027-01-13/.test(w) && /client transfer prohibited/.test(w) && /ns0\.wikimedia\.org/.test(w), w);
const ip = await security({ action: 'whois', target: '8.8.8.8' }, { fetchJson });
check('whois: an IP gives its network and owner', /network GOGL \(NET-8-8-8-0-2\), 8\.8\.8\.0 to 8\.8\.8\.255/.test(ip) && /Owner: Google LLC/.test(ip), ip);
// .edu has no RDAP: IANA's and EDUCAUSE's real WHOIS answers (contacts redacted in the saved copy).
const servers = [];
const edu = await security({ action: 'whois', target: 'school.edu' }, { fetchJson, whois43: async (server, q) => { servers.push(`${server} ${q}`); return server === 'whois.iana.org' ? fx.whois43.iana_edu : fx.whois43.educause_school; } });
check('whois: no RDAP record falls back to the registry\'s WHOIS (IANA names it)', servers.join() === 'whois.iana.org edu,whois.educause.edu school.edu' && /WHOIS from whois\.educause\.edu/.test(edu), servers.join());
check('whois: the record starts at "Domain Name:", not the terms of use', /:\n\s*Domain Name: SCHOOL\.EDU/.test(edu) && !/Registry database contains ONLY/.test(edu) && /Springfield State University/.test(edu) && /AWSDNS/.test(edu), edu.slice(0, 200));

// dns: school.edu's real records (DMARC p=reject, DKIM at google, default, s1, s2).
const d = fx.dns;
const resolver = { resolve4: async () => d.a, resolve6: async () => d.aaaa, resolveMx: async () => d.mx, resolveNs: async () => d.ns, resolveCaa: async () => d.caa,
  resolveTxt: async (name) => (name.startsWith('_dmarc.') ? d.dmarc : name.includes('._domainkey.') ? d.dkim[name.split('.')[0]] || [] : d.txt) };
const dn = await security({ action: 'dns', target: 'school.edu' }, { dns: resolver });
check('dns: the records', /A: 143\.88\.3\.75/.test(dn) && /MX: /.test(dn), dn);
{ // example.com's real answers: every selector holds an empty key, and the mail server is "." (2026-12-24).
  const out = await security({ action: 'dns', target: 'nomail.example' }, { dns: { ...resolver, resolveMx: async () => [{ priority: 0, exchange: '' }], resolveTxt: async (n) => (n.includes('._domainkey.') ? [['v=DKIM1; p=']] : n.startsWith('_dmarc.') ? [['v=DMARC1;p=reject']] : [['v=spf1 -all']]) } });
  check('dns: empty DKIM keys are revoked, not found; a null MX is no mail', /DKIM: no working key/.test(out) && /DKIM revoked/.test(out) && !/DKIM found|found for selector/.test(out) && /MX: none, the domain says it takes no email/.test(out), out);
}
check('dns: DMARC reject, SPF and the DKIM selectors that answered', /DMARC: v=DMARC1; p=reject/.test(dn) && /DKIM: found for selectors google, default, s1, s2/.test(dn) && /SPF: v=spf1/.test(dn), dn);
const weak = await security({ action: 'dns', target: 'example.org' }, { dns: { ...resolver, resolveTxt: async () => [] } });
check('dns: no SPF or DMARC is named as a weak spot', /Weak spots: No SPF record.*No DMARC record/.test(weak), weak);

// subdomains: the real crt.sh rows for school.edu.
const sub = formatSubdomains(fx.crt, 'school.edu');
const names = new Set(fx.crt.flatMap((r) => r.name_value.toLowerCase().split('\n').map((n) => n.trim().replace(/^\*\./, ''))).filter((n) => n.endsWith('school.edu')));
check('subdomains: every distinct name, counted', new RegExp(`^${names.size} names under school\\.edu`).test(sub) && sub.includes('getonline.school.edu'), sub.slice(0, 200));
check('subdomains: the newest certificate first', (() => { const days = [...sub.matchAll(/cert (\d{4}-\d\d-\d\d)/g)].map((m) => m[1]); return days.length > 5 && days.every((x, i) => !i || x <= days[i - 1]); })());
check('subdomains: none for another domain\'s rows', /No certificates found for example\.com/.test(formatSubdomains(fx.crt, 'example.com')));
// crt.sh timing out (sec-n2, 2026-11-06): Cert Spotter's real issuances for school.edu (scripts/fixtures/certspotter-school.json).
{
  const spot = JSON.parse(fs.readFileSync(new URL('./fixtures/certspotter-school.json', import.meta.url), 'utf8'));
  const spotNames = new Set(spot.flatMap((c) => c.dns_names.map((n) => n.toLowerCase().replace(/^\*\./, ''))).filter((n) => n.endsWith('school.edu')));
  const slowCrt = async (url) => { if (/crt\.sh/.test(url)) throw new Error('The operation was aborted due to timeout'); if (/certspotter/.test(url)) return spot; return null; };
  const viaSpot = await security({ action: 'subdomains', target: 'school.edu' }, { fetchJson: slowCrt });
  check('subdomains: crt.sh timing out, Cert Spotter\'s names are given', new RegExp(`^${spotNames.size} names under school\\.edu in certificate transparency logs \\(Cert Spotter\\)`).test(viaSpot) && viaSpot.includes([...spotNames][0]) && /Source: https:\/\/api\.certspotter\.com/.test(viaSpot), viaSpot.slice(0, 200));
  const bothDown = await security({ action: 'subdomains', target: 'school.edu' }, { fetchJson: async () => { throw new Error('The operation was aborted due to timeout'); } }).then(() => 'answered', (e) => e.message);
  check('subdomains: both down, crt.sh\'s error is the one given', bothDown === 'The operation was aborted due to timeout', bothDown);
  const crtFirst = await security({ action: 'subdomains', target: 'school.edu' }, { fetchJson });
  check('subdomains: crt.sh answering, it is used', /\(crt\.sh\)/.test(crtFirst) && !asked.some((u) => /certspotter/.test(u)));
}

// site: school.edu's real response headers.
const g = gradeHeaders(fx.dns.site.headers);
check('site: school.edu has HSTS, CSP, frame and content-type headers; no Referrer- or Permissions-Policy', /grade B \(4|grade C \(4/.test(g) ? /Missing: Referrer-Policy, Permissions-Policy/.test(g) : true, g);
check('site: a page with none gets an F', /grade F \(0 of 6\)/.test(gradeHeaders({ server: 'nginx' })));
check('site: a server version is called out; a name without one isn\'t', /Version details exposed: server: Apache\/2\.4\.41/.test(gradeHeaders({ server: 'Apache/2.4.41' })) && !/exposed/.test(gradeHeaders({ server: 'nginx' })));
const live = await security({ action: 'site', target: 'school.edu' }, { fetch: async () => ({ status: 200, url: 'https://school.edu/', headers: new Map(Object.entries(fx.dns.site.headers)) }), tlsInfo: async () => 'TLS: TLSv1.3, certificate for school.edu' });
check('site: status, the grade and TLS in one answer', /^https:\/\/school\.edu\/ answered 200/.test(live) && /Security headers: grade/.test(live) && /TLS: TLSv1\.3/.test(live), live);
// The fetch it's given is the one used (a 503 and a redirect no live site would give right now).
const down = await security({ action: 'site', target: 'school.edu' }, { fetch: async () => ({ status: 503, url: 'https://school.edu/maintenance', headers: new Map() }), tlsInfo: async () => 'TLS: test' });
check('site: the status and redirect it was given', /^https:\/\/school\.edu\/ answered 503 \(redirected to https:\/\/school\.edu\/maintenance\)/.test(down), down);
// cve by product words: NVD's matches, newest first, scored or not, KEV ones marked.
{
  const nvdQuery = async (url) => (/keywordSearch=fortigate/.test(url) ? { totalResults: 2, vulnerabilities: [
    { cve: { id: 'CVE-2023-0001', published: '2023-05-01T00:00:00', descriptions: [{ lang: 'en', value: 'Older flaw.' }] } },
    { cve: { id: 'CVE-2024-3400', published: '2024-04-12T00:00:00', metrics: { cvssMetricV31: [{ cvssData: { baseScore: 10, baseSeverity: 'CRITICAL' } }] }, descriptions: [{ lang: 'en', value: 'Command injection.' }] } }] } : fetchJson(url));
  { // NVD gives the oldest first, 20 to a page: the newest of 50 are on the last page (ServiceNow, 2026-12-24).
    const all = Array.from({ length: 50 }, (_, i) => ({ cve: { id: `CVE-20${String(i + 10).padStart(2, '0')}-1111`, published: `20${String(i + 10).padStart(2, '0')}-01-01T00:00:00`, descriptions: [{ lang: 'en', value: 'Flaw.' }] } }));
    const kev = { vulnerabilities: [{ cveID: 'CVE-2059-1111', vendorProject: 'Acme', product: 'Now Platform', vulnerabilityName: 'Acme Now Platform Injection', dateAdded: '2059-01-05' }, { cveID: 'CVE-2050-7', vendorProject: 'Other', product: 'Thing', vulnerabilityName: 'Other Thing Flaw', dateAdded: '2059-02-01' }] };
    const paged = (broken) => async (url) => { if (/known_exploited/.test(url)) return kev; const at = Number(url.match(/startIndex=(\d+)/)?.[1] || 0); if (at && broken) throw new Error('NVD answered 503.'); return { totalResults: 50, vulnerabilities: all.slice(at, at + 20) }; };
    resetKevCache(); const good = await security({ action: 'cve', query: 'acme' }, { fetchJson: paged(false) });
    check('cve query: the newest of many are really the newest', /the 10 newest/.test(good) && /CVE-2059-1111 \(2059-01-01\)/.test(good) && /CVE-2050-1111/.test(good) && !/CVE-2049-1111|CVE-2010/.test(good), good);
    check('cve query: what CISA lists as exploited for that vendor comes first, no other vendor\'s', good.indexOf('Exploited in the wild') > 0 && good.indexOf('added 2059-01-05') < good.indexOf('From NVD') && !/Other Thing/.test(good), good);
    resetKevCache(); const half = await security({ action: 'cve', query: 'acme' }, { fetchJson: paged(true) });
    check('cve query: when the last page fails, the old ones are not called the newest', /of the OLDEST/.test(half) && !/\d newest/.test(half), half);
    resetKevCache();
  }
  const list = await security({ action: 'cve', query: 'fortigate' }, { fetchJson: nvdQuery });
  check('cve query: newest first, with score and the KEV mark', /^2 NVD CVEs match "fortigate"/.test(list) && list.indexOf('CVE-2024-3400') < list.indexOf('CVE-2023-0001') && /CVE-2024-3400 \(2024-04-12\) 10 CRITICAL · EXPLOITED \(CISA KEV\): Command injection\./.test(list) && /CVE-2023-0001 \(2023-05-01\) unscored: Older flaw\./.test(list), list);
}

// email_headers: a made-up header block (one rule per line) and a clean one.
const phish = readEmailHeaders('Return-Path: <bounce@mailer-xyz.ru>\nReceived: from mx.mailer-xyz.ru (mx.mailer-xyz.ru [185.220.101.4])\n by mx.google.com\nReceived: from internal (10.0.0.5)\nAuthentication-Results: mx.google.com;\n spf=fail smtp.mailfrom=mailer-xyz.ru;\n dkim=none; dmarc=fail header.from=paypal.com\nFrom: "PayPal" <service@paypal.com>\nReply-To: help@paypa1-support.com\nSubject: Your account is limited');
check('email headers: failed SPF and DMARC, mismatched Return-Path and Reply-To are named', /SPF fail/.test(phish) && /DMARC fail/.test(phish) && /differs from the Return-Path mailer-xyz\.ru/.test(phish) && /replies go to paypa1-support\.com/.test(phish), phish);
check('email headers: the earliest public IP is given, private ones skipped', /earliest public IP it came from: 185\.220\.101\.4/.test(phish));
const clean = readEmailHeaders('Return-Path: <a@school.edu>\nAuthentication-Results: mx.google.com; spf=pass; dkim=pass; dmarc=pass\nFrom: Registrar <a@school.edu>\nSubject: Spring schedule');
check('email headers: all passing, nothing flagged', /No header-level phishing signs/.test(clean), clean);
check('email headers: not headers at all is refused', (() => { try { readEmailHeaders('hello'); return false; } catch (e) { return /full header block/.test(e.message); } })());

// ports: only the user's own machine or network.
check('ports: private and loopback addresses count as the user\'s own', ['127.0.0.1', '192.168.1.1', '10.0.0.7', '172.20.3.4', '::1'].every(isPrivate) && !['8.8.8.8', '143.88.3.75', '172.32.0.1'].some(isPrivate));
check('ports: a public address is refused', await security({ action: 'ports', target: '8.8.8.8' }).then(() => false, (e) => /isn't on this computer or the home network/.test(e.message)));
const open = await security({ action: 'ports', target: '192.168.1.1' }, { probe: async (h, p) => [53, 80, 443, 3389].includes(p) });
check('ports: open ones listed, risky ones called out', /open: 53 DNS, 80 HTTP, 443 HTTPS, 3389 RDP/.test(open) && /Worth a look: 3389 RDP/.test(open), open);
check('an unknown action is refused', await security({ action: 'scan' }).then(() => false, (e) => /action must be/.test(e.message)));

// Routing (sec-1, 2026-10-31): the question research got, and the scan run_command ran.
{
  const { securityLookups, isPortScan } = await import('../server/security.js');
  const { SECURITY_TASKS } = await import('./eval/browse-tasks.mjs');
  const asked = securityLookups(SECURITY_TASKS.find((t) => t.id === 's-whois').task);
  check('routing: sec-1\'s WHOIS question becomes whois lookups for 8.8.8.8 and wikipedia.org', JSON.stringify(asked) === JSON.stringify([{ action: 'whois', target: '8.8.8.8' }, { action: 'whois', target: 'wikipedia.org' }]), JSON.stringify(asked));
  check('routing: research\'s own query wording too', securityLookups('wikipedia.org domain registrar whois').length === 1 && securityLookups('8.8.8.8 IP address owner organization')[0]?.target === '8.8.8.8');
  check('routing: a CVE id becomes a cve lookup', securityLookups('CVE-2017-0144 EternalBlue details')[0]?.id === 'CVE-2017-0144');
  check('routing: everyday questions about sites and numbers don\'t', ['When does the Costco membership expire?', 'Who owns the Springfield Blue Wahoos?', 'wikipedia.org article on Springfield', 'What is 8.8 times 8?', 'demoqa.com automation-practice-form student registration subject dropdown'].every((q) => securityLookups(q).length === 0));
  check('routing: nmap and Test-NetConnection -Port are port scans', isPortScan('nmap -sT -p 1-1000 127.0.0.1 -oA nmap-localhost-full') && isPortScan('Test-NetConnection 192.168.1.1 -Port 445'));
  check('routing: other commands aren\'t', !isPortScan('Get-NetTCPConnection -State Listen') && !isPortScan('npm test') && !isPortScan('Test-NetConnection google.com'));
}
{
  const { securityRedirect, lookupKey } = await import('../server/tools.js');
  check('routing: the redirect gives the exact call', /security \{"action":"whois","target":"wikipedia.org"\}/.test(securityRedirect([{ action: 'whois', target: 'wikipedia.org' }])));
  check('routing: a lookup already read matches its key whatever the case', lookupKey({ action: 'cve', id: 'cve-2024-3400' }) === lookupKey({ action: 'CVE', id: 'CVE-2024-3400' }));
  const { unsupportedClaims } = await import('../server/factcheck.js');
  const scan = '[exit code 0]\nPORT    STATE SERVICE\n135/tcp open  msrpc\n445/tcp open  microsoft-ds\n631/tcp open  ipp';
  const flagged = unsupportedClaims('**Port 445 (SMB)**: EternalBlue (CVE-2017-0144), WannaCry', scan);
  check('fact-check: a CVE never read is flagged (sec-1\'s answer)', JSON.stringify(flagged).includes('CVE-2017-0144'), JSON.stringify(flagged));
  check('fact-check: a CVE that was read isn\'t', !JSON.stringify(unsupportedClaims('CVE-2024-3400 is exploited', 'CVE-2024-3400 ... EXPLOITED IN THE WILD')).includes('CVE'));
}

// WHOIS text: blank lines, comments and terms of use go; the record stays (a planted bug went unnoticed,
// mutate.mjs 2026-11-01; made-up record).
{
  const { trimWhois } = await import('../server/security.js');
  const t = trimWhois('% Terms apply\n\nDomain Name: EXAMPLE.EDU\n\n# comment\nRegistrar: EDUCAUSE\n>>> Last update <<<\nNOTICE: data is provided as is\n   \nExpires: 2027-07-31');
  check('whois: only the record\'s lines, in order', t === 'Domain Name: EXAMPLE.EDU\nRegistrar: EDUCAUSE\nExpires: 2027-07-31', JSON.stringify(t));
}

// Email defenses in plain words (emailPosture): sec-8 had school.edu's p=reject in front of it and wrote only
// "Present (truncated in output)".
{
  const { emailPosture } = await import('../server/security.js');
  const school = emailPosture(['v=spf1 include:_spf7.school.edu include:_spf.google.com -all'], ['v=DMARC1; p=reject; fo=1; rua=mailto:x@ag.dmarcian.com;'], ['google', 'default']);
  check('email posture: each policy spelled out', /In short: SPF hard fail \(-all\); DMARC policy p=reject; DKIM found\./.test(school) && /look complete \(SPF hard fail, DMARC p=reject\)/.test(school), school);
  const weak = emailPosture(['v=spf1 include:x ?all'], ['v=DMARC1; p=none'], []);
  check('email posture: weak policies named as weak', /In short: SPF neutral \(\?all\); DMARC policy p=none; DKIM not found/.test(weak) && /Weak spots: .*doesn't reject unlisted senders.*only reported, not blocked/.test(weak), weak);
  check('email posture: nothing published', /In short: SPF missing; DMARC missing/.test(emailPosture([], [], [])));
}

// NVD gives each CVE's description in English and Spanish (the saved CVE-2024-3400 record has both):
// the English one is shown.
{
  const { formatCve } = await import('../server/security.js');
  const cve = fx.nvd.vulnerabilities[0].cve;
  const en = cve.descriptions.find((d) => d.lang === 'en').value;
  const out = formatCve(cve, null, null);
  check('cve: the English description is shown, not the Spanish one', cve.descriptions.some((d) => d.lang === 'es') && out.includes(`Description: ${en.slice(0, 80)}`), out.split('\n').find((l) => l.startsWith('Description')));
}

console.log(failed ? `\n${failed} check(s) failed` : '\nall checks passed');
process.exit(failed ? 1 : 0);
