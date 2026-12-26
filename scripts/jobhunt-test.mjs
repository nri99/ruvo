// job_hunt: dealbreakers, résumé fit, the application tracker and form coverage, on known cases from
// the user's sessions. Run: node scripts/jobhunt-test.mjs  (offline)
//                          node scripts/jobhunt-test.mjs --live  (also a real, read-only hunt)
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { postingNeeds } from '../server/jobs.js';
import {formatJobOutcome,skippedJobsClaims} from '../server/jobstatus.js';
import { fit, skillTerms, track, readTracker, jobKey, openQuestions, huntJobs, formatHunt, relatedTitles, formQuestions, appFromUrl } from '../server/jobhunt.js';

let failed = 0;
const check = (name, ok, detail = '') => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? ` (${detail})` : ''}`); if (!ok) failed++; };

{
 const old="FILLED, NOT SENT: Analyst at Acme (https://jobs.example/acme). The form is open in the browser.\nSkipped first:\n- Information Security Analyst @ Profound ...: required questions the saved answers don't cover: Why do you want to work at Profound?\n- Security Analyst at Privatehealthmanagement ...: some answers need checking";
 const records=[{name:'job_hunt',kind:'source',args:{},text:old}];
 const wrong=skippedJobsClaims('Profound: filled but may need verification.\nPrivatehealthmanagement: filled but may need verification.',records);
 check('exact skipped jobs cannot be described as filled pending verification',wrong.length===2);
 check('honest skipped/partial-entry descriptions are accepted',skippedJobsClaims('Profound was skipped because an essay is missing. Some fields were entered for Privatehealthmanagement; the application was not completed.',records).length===0);
 const result=formatJobOutcome('Analyst at Acme (https://jobs.example/acme)',["Information Security Analyst at Profound: required essay not covered"]);
 check('the outcome separates FILLED NOT SENT from SKIPPED',/FILLED, NOT SENT: Analyst at Acme/.test(result)&&/SKIPPED \(not completed; NOT SENT\):\n- Information Security Analyst at Profound/.test(result));
 check('no covered job reports zero completed forms',/FILLED, NOT SENT: none/.test(formatJobOutcome(null,['All forms need answers'])));
 const latest=[...records,{name:'job_hunt',kind:'source',args:{},text:formatJobOutcome('Information Security Analyst at Profound',[])}];
 check('a later successful fill supersedes an older skip',skippedJobsClaims('Profound was filled, not sent.',latest).length===0);
 check('company spacing and a different completed job do not cause false skips',skippedJobsClaims('Private Health Management was filled, not sent.',[{name:'job_hunt',kind:'source',text:formatJobOutcome('Support Analyst at Private Health Management',['Security Analyst at Privatehealthmanagement: missing essay'])}]).length===0);
}

// Dealbreakers the postings themselves state.
{ const years = (t) => postingNeeds(t).years; // written out as real postings do (2026-12-25: three jobs were lost to these)
  check('a range of years counts from its lower end, however it is written', years('2&#8211;4 years of experience in a Service Desk role.') === 2 && years('Three (3) to five (5) years of verifiable related work experience.') === 3 && years('2 to 4 years of experience.') === 2 && years('3&ndash;5 years of IT experience') === 3);
  check('"a degree or 5+ years" does not ask for five', years('May require an associate’s degree in a related area or 5+ years of experience in the field.') === undefined);
  check('a plain demand still counts', years('Bachelor degree and 5+ years of experience.') === 5 && years('Requires 4+ years of experience in IT support.') === 4 && years("Master's degree or 5+ years of experience.") === 5); }
{ const { choicesOf } = await import('../server/jobhunt.js'); check("a form question's choices are read with it; a plain box has none", JSON.stringify(choicesOf({ fields: [{ type: 'multi_value_single_select', values: [{ label: 'Yes', value: 1 }, { label: 'No', value: 2 }] }] })) === '{"options":["Yes","No"]}' && JSON.stringify(choicesOf({ fields: [{ type: 'input_text', values: [] }] })) === '{}'); }
{ const { readBoards } = await import('../server/jobboards.js'); let n = 0, at = 0, most = 0; await readBoards([['it']], { boards: { workday: ['a.wd1.myworkdayjobs.com/X', 'b.wd1.myworkdayjobs.com/X', 'c.wd1.myworkdayjobs.com/X'] }, get: async () => ({}), post: async () => { n++; at++; most = Math.max(most, at); await new Promise((r) => setTimeout(r, 5)); at--; if (n === 2) throw Object.assign(new Error('429'), { status: 429 }); return { jobPostings: [] }; } });
  check('Workday boards are read one at a time, and no more once it says it is too much', n === 2 && most === 1, `${n} ${most}`); }
check('Makpar: "(Bilingual-Spanish)" in the title needs Spanish', postingNeeds('Help users with tickets.', 'Junior Help Desk Support Agent (Bilingual-Spanish)').languages?.includes('spanish'));
check('"fluent in Spanish and English" needs Spanish', postingNeeds('Requirements: fluent in Spanish and English. 1 year of help desk experience.').languages?.includes('spanish'));
check('"Spanish a plus" is not a requirement', !postingNeeds('Requirements: 1 year of help desk experience. Bilingual in Spanish is a plus.').languages);
check('no language mentioned: none needed', !postingNeeds('Requirements: 1 year of help desk experience.').languages);
check('Huntress: "authorized to work in Australia" is another country', /australia/i.test(postingNeeds('Are you authorized to work in Australia for any employer?.').area || ''));
check('"authorized to work in the United States" is not', !postingNeeds('Are you legally authorized to work in the United States?.').area);
check('"must be a U.S. citizen" = citizenship required', postingNeeds('Candidates must be a U.S. citizen due to contract requirements.').citizenship === true);
check('work authorization alone is not citizenship', !postingNeeds('Must be authorized to work in the U.S.').citizenship);

// Résumé fit.
const resume = 'Desktop Support Contractor. Troubleshoot VPN, Citrix and hardware issues with PowerShell. Splunk SPL queries, ServiceNow, Active Directory, Entra ID, Group Policy, Nessus, SCCM. CompTIA Security+.';
const terms = skillTerms(resume);
check('résumé skills found', ['powershell', 'servicenow', 'active directory', 'security+', 'sccm', 'vpn', 'nessus'].every((k) => terms.has(k)), [...terms.keys()].join(', '));
check('no half-phrases ("active", "directory")', !terms.has('active') && !terms.has('directory'));
const f = fit('IT Support Specialist. You will use ServiceNow and Active Directory, PowerShell scripting, Splunk and Salesforce, and know Kubernetes. Salesforce admins and Kubernetes clusters are part of the job.', terms);
check('fit: shared skills matched, including Splunk (starts a résumé sentence)', ['ServiceNow', 'PowerShell', 'Splunk'].every((s) => f.matched.includes(s)) && f.matched.some((s) => /active directory/i.test(s)), f.matched.join(', '));
check('fit: skills the résumé lacks listed', f.missing.includes('Salesforce') && f.missing.includes('Kubernetes'), f.missing.join(', '));

// Tracker: one row per job; "filled" never undoes "submitted".
const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'jh-')), 'applications.json');
await track({ company: 'Mogli Technologies', title: 'Technical Support Specialist', apply: 'https://job-boards.greenhouse.io/embed/job_app?for=mogli&token=5267077007' }, file);
await track({ company: 'Mogli Technologies', title: 'Technical Support Specialist', status: 'submitted' }, file);
await track({ apply: 'https://job-boards.greenhouse.io/embed/job_app?for=mogli&token=5267077007', status: 'filled' }, file);
let list = await readTracker(file);
check('tracker: one row per job', list.length === 1, JSON.stringify(list));
check('tracker: refilling keeps "submitted"', list[0].status === 'submitted');
check('tracker: same job with "Inc" and "Remote" matches', jobKey('Mogli Technologies, Inc.', 'Technical Support Specialist - Remote') === list[0].key);
let threw = false; try { await track({ company: 'x', title: 'y', status: 'hired!' }, file); } catch { threw = true; }
check('tracker: unknown status refused', threw);

const { formUrl } = await import('../server/jobhunt.js');
check('links: two Greenhouse forms stay different', formUrl('https://job-boards.greenhouse.io/embed/job_app?for=mogli&token=1') !== formUrl('https://job-boards.greenhouse.io/embed/job_app?for=twilio&token=2'));
check('links: a posting and its embed form are the same job', formUrl('https://job-boards.greenhouse.io/mogli/jobs/5267077007?gh_src=x') === formUrl('https://job-boards.greenhouse.io/embed/job_app?for=mogli&token=5267077007'));

check('links: generic portal job query ids stay different',formUrl('https://careers.acme.invalid/apply?jobId=1')!==formUrl('https://careers.acme.invalid/apply?jobId=2'));
check('links: opaque case-sensitive query ids do not collapse',formUrl('https://careers.acme.invalid/apply?id=AbC')!==formUrl('https://careers.acme.invalid/apply?id=abc'));
check('links: tracking/order do not duplicate the same query-identified form',formUrl('https://careers.acme.invalid/apply?jobId=1&for=team&utm_source=x')===formUrl('https://careers.acme.invalid/application?for=team&jobId=1'));

// Form coverage: required questions the saved answers leave open.
// Generated facts only: unit tests must never read the user's application profile.
const profile = {first_name:'Test',resume_file:'synthetic-resume.docx',country:'United States',answers:[{question:'Are you legally authorized to work in the United States?',answer:'Yes'},{question:'Will you require sponsorship?',answer:'No'}]};
const form = { questions: [
  { label: 'First Name', required: true }, { label: 'Resume/CV', required: true, file: true },
  { label: 'Are you legally authorized to work in the United States?', required: true },
  { label: 'Will you require sponsorship?', required: true },
  { label: 'Do you have a particular wage requirement, and is our stated range in alignment?', required: true },
  { label: 'Optional: anything else?', required: false },
] };
const open = openQuestions(form, profile);
check('coverage: only the unanswered required question is open', open?.length === 1 && /wage requirement/.test(open[0]), JSON.stringify(open));

// Not skills: states, time zones, benefits, the company's own name.
const junk = fit('Service Desk Analyst at NTT DATA. Remote from KY or IA, EST hours, 9 AM to 5 PM. PTO and 401k. Report to the CEO. Use ServiceNow.', terms, { company: 'NTT DATA' });
check('fit: no states, time zones, PTO, CEO or company name', !junk.missing.some((m) => /^(ky|ia|est|am|pm|pto|ceo|ntt|data)$/i.test(m)), junk.missing.join(', '));

// Google's results page: one card per title heading, with its own list of qualifications inside.
const { googleCards } = await import('../server/bigtech.js');
const card = (title, slug, place, level, quals) => `<li><div><h3 class="QJPWVe">${title}</h3><span>corporate_fare</span><span>Google</span><span>place</span><span>${place}</span><span>bar_chart</span><span aria-label="${level}, Learn more">${level}</span><div>Minimum qualifications<ul>${quals.map((q) => `<li>${q}</li>`).join('')}</ul></div><a href="jobs/results/123456789012-${slug}?q=x">Learn more</a></div></li>`;
const cards = googleCards(`<ul>${card('Data Center Technician', 'data-center-technician', 'Richmond, VA, USA', 'Early', ['Experience troubleshooting hardware.', 'Ability to lift 50lb.'])}${card('Senior Security Manager', 'senior-security-manager', 'Mountain View, CA, USA', 'Advanced', ['10 years of experience.'])}</ul>`);
check('Google cards: the early-career job read, the senior one left out', cards.length === 1 && cards[0].title === 'Data Center Technician' && cards[0].location === 'Richmond, VA, USA' && /lift 50lb/.test(cards[0].desc), JSON.stringify(cards.map((c) => [c.title, c.location])));

// The report fits what the agent sees (10,000 characters), READY jobs first with their links, and the
// rest counted; the file version has everything.
const { companyFilter } = await import('../server/jobhunt.js');
const mk = (i, extra = {}) => ({ title: `IT Support Specialist ${i}`, company: `Company ${i}`, location: 'Remote (United States)', url: `https://example.com/listing/${i}`, posted: '2026-10-20', needs: { yearsText: '1-2 years of experience', pay: '$50K-$60K' }, fit: { matched: ['PowerShell', 'ServiceNow', 'active directory', 'Windows', 'Splunk'], missing: ['SaaS', 'MDM'] }, ...extra });
const big = { ready: Array.from({ length: 5 }, (_, i) => mk(`r${i}`, { app: { ats: 'greenhouse', apply: `https://job-boards.greenhouse.io/embed/job_app?for=c&token=${i}` }, open: [] })), needs: Array.from({ length: 15 }, (_, i) => mk(`n${i}`, { app: { ats: 'lever', apply: `https://jobs.lever.co/c/${i}/apply` }, open: ['Why do you want this job?', 'Years with Salesforce?'] })), unknown: Array.from({ length: 20 }, (_, i) => mk(`u${i}`, { app: { ats: 'workday', apply: `https://x.wd5.myworkdayjobs.com/job/${i}/apply`, account: true } })), noForm: Array.from({ length: 30 }, (_, i) => mk(`l${i}`)), left: { applied: 3, years: 4 }, searched: ['boards 100'], seconds: 30 };
const shortReport = formatHunt(big, { queueFile: 'job-hunt.md' });
check('report: fits under 10,000 characters with 70 jobs', shortReport.length < 10000, `${shortReport.length}`);
check('report: every READY job with its link', big.ready.every((j) => shortReport.includes(j.app.apply)));
check('report: says how many more are in job-hunt.md', /Not shown here[^)]*job-hunt\.md/.test(shortReport));
check('report: "account needed" marked', /account needed/.test(shortReport));
check('file version: every job', [...big.ready, ...big.needs, ...big.unknown, ...big.noForm].every((j) => formatHunt(big, { full: true }).includes(j.title)));
check('related titles: SOC analyst gets the security analyst names, not itself', relatedTitles('remote SOC analyst').includes('security analyst') && relatedTitles('SOC analyst').includes('cybersecurity analyst') && !relatedTitles('SOC analyst').includes('SOC analyst'), JSON.stringify(relatedTitles('SOC analyst')));
check('related titles: level words drop ("junior system administrator")', relatedTitles('junior system administrator, JSA').includes('IT administrator') && !relatedTitles('junior system administrator').includes('system administrator'), JSON.stringify(relatedTitles('junior system administrator')));
check('related titles: none for a role it doesn\'t know', relatedTitles('pastry chef').length === 0);
const bt = companyFilter('big tech');
check('companies "big tech": Amazon, Google, Capital One, Stripe in; a small MSP out', ['Amazon', 'Google', 'capitalone', 'Capital One', 'stripe', 'Palo Alto Networks'].every(bt) && !bt('Red Cup IT') && !bt('Hivex'));
check('companies by name: "Stripe, Datadog"', companyFilter('Stripe, Datadog')('stripe') && companyFilter('Stripe, Datadog')('Datadog') && !companyFilter('Stripe, Datadog')('Okta'));

if (process.argv.includes('--live')) {
  const { webSearch } = await import('../server/search.js');
  const { resumeText } = await import('../server/jobhunt.js');
  const real = process.env.JOBHUNT_RESUME ? await resumeText(process.env.JOBHUNT_RESUME) : resume;
  const r = await huntJobs({ titles: 'help desk, IT support specialist, technical support specialist, service desk analyst, SOC analyst', location: 'remote', level: 'entry', min_pay: 40000, profile, resume: real, tracker: list, limit: 25, search: (q) => webSearch(q) });
  console.log(formatHunt(r).slice(0, 6000));
  const all = [...r.ready, ...r.needs, ...r.unknown, ...r.noForm];
  check('live: found jobs', all.length > 0, `${all.length} jobs in ${r.seconds}s`);
  check('live: most have their own application page', r.ready.length + r.needs.length + r.unknown.length >= Math.min(5, all.length / 3), `${r.ready.length} ready, ${r.needs.length} need answers, ${r.unknown.length} unknown, ${r.noForm.length} listing only`);
  check('live: none is for another country or language', !all.some((j) => /australia|bilingual|spanish/i.test(`${j.title} ${j.location}`)));
}
// Board links are labeled as board pages; employer links as the application (l14, 2026-10-24).
{
  const { formatJobs, DIRECT_APPLY } = await import('../server/jobs.js');
  const text = formatJobs({ jobs: [{ title: 'Help Desk', company: 'A', url: 'https://boards.greenhouse.io/a/jobs/1' }, { title: 'IT Support', company: 'B', url: 'https://himalayas.app/companies/b/jobs/it-support-1', source: 'Himalayas' }], total: 2, counts: [] }, {});
  check('employer link labeled as the application', text.includes("jobs/1 (employer's application)"));
  check('Himalayas link labeled as a board listing', text.includes('it-support-1 (Himalayas listing;'));
  const { TEMPLATE_GAP, NOT_REMOTE } = await import('../server/jobs.js');
  check('template postings are recognized', TEMPLATE_GAP.test('Requires [Insert Number] years') && TEMPLATE_GAP.test('Join [Company Name]') && !TEMPLATE_GAP.test('Salary [$50K-$60K]'));
  check('"remote" postings that say hybrid or on-site', NOT_REMOTE.test('This role is hybrid, 3 days per week in the office.') && NOT_REMOTE.test('This is not a remote position.') && NOT_REMOTE.test('expected to work in the office 3 days a week') && !NOT_REMOTE.test('Fully remote. Occasional travel to our office.'));
  check('"ability to obtain Public Trust" doesn\'t rule a job out; an active Secret does', postingNeeds('Clearance Required : Ability to Obtain Public Trust. Must be able to OBTAIN and MAINTAIN a Federal PUBLIC TRUST.', 'IT Service Desk').clearance.required === false && postingNeeds('Active Secret clearance required.', 'NOC').clearance.required === true
    && postingNeeds('Clearance Required : Ability to Obtain Public Trust What You Will Do : Administer Microsoft Windows Servers (Active Directory)', 'IT Service Desk Specialist').clearance.required === false);
  const { siteFromUrl } = await import('../server/bigtech.js');
  check('an employer\'s Workday or Oracle site is read from its job link', JSON.stringify(siteFromUrl('https://guidehouse.wd1.myworkdayjobs.com/en-US/External/job/x')) === JSON.stringify({ kind: 'workday', host: 'guidehouse.wd1.myworkdayjobs.com', tenant: 'guidehouse', site: 'External' }) && siteFromUrl('https://jobs.acmecu.example/hcmUI/CandidateExperience/en/sites/acmecu/pages/careers')?.site === 'acmecu' && siteFromUrl('https://example.com/careers') === null);
  // A skill written only in the résumé's text ("wrote runbooks in confluence") still counts as had.
  check('a skill only in the résumé\'s text counts as had', fit('We need Splunk and Confluence. Splunk Splunk. Confluence.', 'Monitored alerts. Splunk dashboards were built weekly. Wrote runbooks in confluence.').matched.includes('Confluence'));
  check('the employer\'s own name is never a missing skill', !fit('GuidePoint Security is hiring. GuidePoint uses ServiceNow and CMDB. GuidePoint GuidePoint.', 'ServiceNow', { company: 'Guidepointsecurity' }).missing.some((m) => /guidepoint/i.test(m)));
  // Each rule that leaves a job out, and the same job kept when the rule doesn't apply.
  const { jobRules, leftOutFor } = await import('../server/jobs.js');
  const why = (desc, opts = {}, extra = {}) => leftOutFor({ title: 'IT Support Specialist', desc, ...extra }, jobRules({ location: 'remote', ...opts })).why;
  check('rules: an active clearance rules a job out, unless the person has one', why('Requires an active Secret clearance.') === 'clearance' && why('Requires an active Secret clearance.', { query: 'jobs for someone with an active secret clearance' }) === null);
  check('rules: years over the level rule it out (entry 3+, mid 7+)', why('Requires 4+ years of experience.') === 'years' && why('Requires 4+ years of experience.', { level: 'mid' }) === null && why('Requires 2 years of experience.') === null);
  check('rules: US citizenship only when the person said they aren\'t one', why('Must be a U.S. citizen.', { citizen: false }) === 'citizenship' && why('Must be a U.S. citizen.') === null);
  check('rules: another language rules it out unless spoken', why('Must be fluent in Spanish.') === 'language' && why('Must be fluent in Spanish.', { languages: ['spanish'] }) === null);
  check('rules: "remote" that says hybrid is out for remote-only, in for a place', why('This role is hybrid, 3 days per week in the office.') === 'onsite' && why('This role is hybrid, 3 days per week in the office.', { location: 'Austin TX' }) === null);
  check('rules: a template posting is out; a normal one kept', why('Requires [Insert Number] years.') === 'template' && why('Help users with Windows and Microsoft 365.') === null);
  check('rules: pay in another currency means based abroad', why('Great role.', {}, { payAbroad: 'INR' }) === 'area');
  check('Dayforce and applytojob count as direct', DIRECT_APPLY.test('https://jobs.dayforcehcm.com/en-US/x/1') && DIRECT_APPLY.test('https://x.applytojob.com/apply/1') && !DIRECT_APPLY.test('https://remotive.com/x'));
}
// The whole search on real recorded postings (scripts/fixtures/job-feeds.json: eight public job feeds,
// saved 2026-10-25), with no network. Expected properties are checked against the raw postings here.
{
  const { searchJobs } = await import('../server/jobs.js');
  const fx = JSON.parse(fs.readFileSync(new URL('./fixtures/job-feeds.json', import.meta.url), 'utf8'));
  const groups = fx.query.split(',').map((t) => t.trim().toLowerCase().split(/\s+/));
  const word = (title, w) => new RegExp(`\\b${w}s?\\b`, 'i').test(title) || (w === 'security' && /\bcyber/i.test(title));
  const matchesTitle = (t) => groups.some((g) => g.every((w) => word(t, w)));
  const senior = /\b(senior|sr\.?|lead|principal|staff|manager|director|head|architect|vp|chief)\b/i;
  const r = await searchJobs({ query: fx.query, level: 'entry', location: 'remote', recorded: fx.sources, limit: 50 });
  check('feeds: every result matches one of the titles asked for', r.jobs.length >= 5 && r.jobs.every((j) => matchesTitle(j.title)));
  check('feeds: entry level leaves senior, lead and manager roles out', r.jobs.every((j) => !senior.test(j.title)));
  const key = (j) => `${j.title}|${j.company}`.toLowerCase().replace(/[^a-z0-9|]/g, '');
  check('feeds: no job listed twice', new Set(r.jobs.map(key)).size === r.jobs.length);
  check('feeds: remote means remote in the US (nothing open only abroad)', r.jobs.every((j) => !/\b(india|philippines|united kingdom|uk only|europe only|emea|latam|brazil|canada only|germany)\b/i.test(`${j.location} ${j.title}`)));
  check('feeds: every result has a link', r.jobs.every((j) => /^https?:\/\//.test(j.url)));
  // Recall: every posting that clearly qualifies (title matches, not senior, US/anywhere remote, no
  // posting text that rules it out) is found.
  const all = Object.values(fx.sources).flat();
  // (My first version missed the feed's own level, the pay currency and a country named in the text, and
  // blamed the search for leaving out a Canada-only job, an India job and two mid/senior ones.)
  const clear = all.filter((j) => matchesTitle(j.title) && !senior.test(j.title) && !/intermediate|mid|senior/i.test(j.level || '') && !j.payAbroad && /remote/i.test(j.location || '') && /(anywhere|\bus\b|usa|united states)/i.test(j.location || '') && !/clearance|years|citizen|fluent|bilingual|hybrid|on-?site|canada|india|europe|united kingdom|philippines/i.test(j.desc || '') && (j.desc || '').length > 200);
  const found = new Set(r.jobs.map(key));
  check('feeds: every clearly qualifying posting is found', clear.length >= 1 && clear.every((j) => found.has(key(j))), `${clear.filter((j) => !found.has(key(j))).map((j) => j.title).join('; ')}`);
  const mid = await searchJobs({ query: fx.query, level: 'mid', location: 'remote', recorded: fx.sources, limit: 50 });
  check('feeds: mid level finds at least as many as entry', mid.total >= r.total);
  // The real feeds had no US sales-operations job, so two made-up US postings test the rule.
  const two = { x: [{ title: 'Sales Operations Analyst', company: 'A', location: 'Remote (United States)', url: 'https://a.example/1', remote: true, desc: 'x'.repeat(300) }, { title: 'IT Operations Analyst', company: 'B', location: 'Remote (United States)', url: 'https://b.example/1', remote: true, desc: 'x'.repeat(300) }] };
  const ops = await searchJobs({ query: 'operations analyst', level: 'any', location: 'remote', recorded: two });
  const sales = await searchJobs({ query: 'sales operations analyst', level: 'any', location: 'remote', recorded: two });
  check('feeds: "operations analyst" leaves the sales one out; asking for sales finds it', ops.jobs.map((j) => j.company).join() === 'B' && sales.jobs.some((j) => j.company === 'A'));
  // "any" is anywhere in the US: the real feeds' jobs open only abroad go, US ones stay. Worked out here
  // from the feeds, not from the code (planted bugs in this rule went unnoticed, mutate.mjs 2026-10-31).
  const any = await searchJobs({ query: fx.query, level: 'any', location: 'any', recorded: fx.sources, limit: 60 });
  const abroadOnly = (j) => /\b(india|philippines|united kingdom|london|germany|canada|toronto|brazil|europe|emea|latam)\b/i.test(`${j.location} ${j.title}`) && !/\b(us|usa|united states|north america|americas)\b|, [A-Z]{2}\b/i.test(j.location || '');
  const feedAbroad = Object.values(fx.sources).flat().filter(abroadOnly).length;
  check('feeds: "any" leaves out jobs only abroad', feedAbroad > 0 && !any.jobs.some(abroadOnly), `${feedAbroad} abroad in the feeds`);
  check('feeds: "any" keeps US jobs, remote or not', any.jobs.length > 0 && any.jobs.some((j) => /united states|\busa?\b|remote/i.test(j.location || '')));
  const international = ['London, UK','Dublin, IE','Toronto, ON','Paris, FR','London, KY','Paris, TX','Columbus, OH'].map((location, i) => ({title:'IT Support Engineer',company:'Company '+i,location,url:'https://jobs.example/'+i,desc:'Troubleshoot Windows and network hardware. '.repeat(10)}));
  const domestic = await searchJobs({query:'IT support',level:'any',location:'any',recorded:{fixture:international},limit:30});
  check('any: two-letter foreign country/province codes are not US states', domestic.jobs.every(j=>!['London, UK','Dublin, IE','Toronto, ON','Paris, FR'].includes(j.location)));
  check('any: real US state codes keep US cities with international names', ['London, KY','Paris, TX','Columbus, OH'].every(location=>domestic.jobs.some(j=>j.location===location)));
  // A careers-site link naming another country, listed only as "Remote" (l13-entry-remote, 2026-12-18): not US remote.
  const desc = 'Monitor SIEM alerts and triage incidents; entry level, no clearance. '.repeat(8);
  const linked = { x: [{ title: 'Junior Security Analyst', company: 'Kapsch', location: 'Remote', url: 'https://kapsch.wd3.myworkdayjobs.com/en-US/onestepahead_Poland/job/Junior-Security-Analyst_RF-009558', remote: true, desc },
    { title: 'Junior Security Analyst', company: 'Acme', location: 'Remote', url: 'https://acme.wd1.myworkdayjobs.com/en-US/Careers/job/Junior-Security-Analyst_R1', remote: true, desc },
    { title: 'Junior Security Analyst', company: 'Globex', location: 'Remote (United States)', url: 'https://jobs.example/emea/junior-security-analyst', remote: true, desc }] };
  for (const where of ['remote', 'any']) {
    const got = (await searchJobs({ query: 'security analyst', level: 'any', location: where, recorded: linked })).jobs.map((j) => j.company).sort().join();
    check(`${where}: a link naming another country (Poland) is left out, unless the listing says United States`, got === 'Acme,Globex', got);
  }
  // The employer's own link is looked up for the postings shown, not for ones left out a moment later:
  // its 20 lookups and 8 searches went to clearance and 3+ year postings, and 8 of 15 remote help desk
  // jobs kept a Himalayas link (2026-11-06). The lookup here only records what it was given.
  const asked = [];
  const { DIRECT_APPLY } = await import('../server/jobs.js');
  const looked = await searchJobs({ query: fx.query, level: 'entry', location: 'remote', recorded: fx.sources, limit: 10, lookup: async (list) => { asked.push(...list); if (list[0]) list[0].url = 'https://job-boards.greenhouse.io/example/jobs/1'; } });
  const shownKeys = new Set(looked.jobs.map(key));
  const boardShown = looked.jobs.filter((j) => j.url !== 'https://job-boards.greenhouse.io/example/jobs/1' && !DIRECT_APPLY.test(j.url));
  const leftOut = Object.values(looked.left).reduce((a, b) => a + b, 0);
  check('links: looked up only for postings shown, never for ones left out', leftOut > 0 && asked.length > 0 && asked.every((j) => shownKeys.has(key(j))), `${asked.filter((j) => !shownKeys.has(key(j))).map((j) => j.title).join('; ')}`);
  check('links: every board posting shown was looked up', boardShown.every((j) => asked.some((a) => key(a) === key(j))));
  check('links: a posting given its employer\'s link shows it', looked.jobs.some((j) => j.url === 'https://job-boards.greenhouse.io/example/jobs/1'));
}

// Employers' own job lists on Manatal (careers-page.com), real answers saved 2026-11-06
// (scripts/fixtures/job-employer-boards.json), for jobs Himalayas listed with only its own link.
{
  const { employerLinks, DIRECT_APPLY } = await import('../server/jobs.js');
  const fx = JSON.parse(fs.readFileSync(new URL('./fixtures/job-employer-boards.json', import.meta.url), 'utf8'));
  const get = async (u) => { if (fx.responses[u]) return fx.responses[u]; throw new Error('404'); };
  const jobs = [
    { title: 'Help Desk Specialist', company: 'Ovextech', url: 'https://himalayas.app/companies/ovextech/jobs/help-desk-specialist?utm_source=api' },
    { title: 'IT Help Desk | End-User Support', company: 'Sebenza LLC', url: 'https://himalayas.app/companies/sebenza-llc/jobs/it-help-desk-end-user-support?utm_source=api' },
    { title: 'Remote IT Support Specialist', company: 'Team Car Care LLC / Jiffylube', url: 'https://himalayas.app/companies/team-car-care-llc-jiffylube/jobs/remote-it-support-specialist-199172621?utm_source=api' },
  ];
  // Each one's link worked out from the saved lists: the job with that title, careers-page.com/<board>/job/<hash>.
  const want = jobs.map((j) => { const [u, d] = Object.entries(fx.responses).find(([, d]) => d.results.some((x) => x.position_name.replace(/\s*\(remote\)/i, '') === j.title)); const b = u.match(/career-page\/([\w-]+)\//)[1]; return `https://www.careers-page.com/${b}/job/${d.results.find((x) => x.position_name.replace(/\s*\(remote\)/i, '') === j.title).hash}`; });
  await employerLinks(jobs, null, { get });
  check('boards: Manatal jobs get the employer\'s own careers-page.com link (board named as in the Himalayas link, or with "LLC")', jobs.every((j, i) => j.url === want[i]), jobs.map((j) => j.url).join(' '));
  check('boards: careers-page.com counts as the employer\'s application', DIRECT_APPLY.test(want[0]));
  // Web search answers (the Red Cup IT one as webSearch printed it on 2026-11-06; the Steno link is made
  // up: the real Concept Plus search had "Help Desk Specialist - Steno" on Built In, not on a hiring system).
  const searched = [{ title: 'IT Support Engineer', company: 'Red Cup IT', url: 'https://himalayas.app/companies/red-cup-it/jobs/it-support-engineer?utm_source=api' }, { title: 'Help Desk Specialist', company: 'Concept Plus', url: 'https://himalayas.app/companies/concept-plus/jobs/help-desk-specialist?utm_source=api' }];
  const pages = {
    '"Red Cup IT" "IT Support Engineer" apply': '1. IT Support Engineer at Red Cup IT, Inc.\n   https://red-cup-it-inc.breezy.hr/p/4b73da5d3133-it-support-engineer\n2. Red Cup IT IT Support Engineer Job in Los Angeles, CA - ZipRecruiter\n   https://www.ziprecruiter.com/c/Red-Cup-IT/Job/IT-Support-Engineer/-in-Remote,US?jid=613baf0cf7809c56',
    '"Concept Plus" "Help Desk Specialist" apply': '1. Help Desk Specialist at Concept Plus, LLC — United States - LinkedIn\n   https://www.linkedin.com/jobs/view/help-desk-specialist-at-concept-plus-llc-4450829676\n2. Help Desk Specialist - Steno\n   https://job-boards.greenhouse.io/steno/jobs/123',
  };
  await employerLinks(searched, async (q) => pages[q] || '', { get });
  check('search: the employer\'s own posting found by web search is used', searched[0].url === 'https://red-cup-it-inc.breezy.hr/p/4b73da5d3133-it-support-engineer');
  check('search: the same title at another company isn\'t this job', searched[1].url.startsWith('https://himalayas.app/'));
}

// Yearly pay from pay text, worked out by hand.
{
  const { payMax } = await import('../server/jobhunt.js');
  check('pay: "$85K-$105K" tops out at $105,000', payMax('$85K-$105K') === 105000);
  check('pay: "$110,000 - $140,000" tops out at $140,000', payMax('$110,000 - $140,000') === 140000);
  check('pay: "$24.00 - $26.00 /hr" is $54,080 a year (26 x 2080)', payMax('$24.00 - $26.00 /hr') === 54080);
  check('pay: "$1,200/week" is $62,400 a year, not $416,000', payMax('$1,200/week') === 62400);
  check('pay: "$5,000 a month" is $60,000 a year', payMax('$5,000 a month') === 60000);
  check('pay: no pay given is unknown', payMax('') === null && payMax('Competitive salary') === null);
}

// Each feed's own format (scripts/fixtures/job-feeds-raw.json: raw answers from Jobicy, Remotive and
// Himalayas, saved 2026-10-25). Every job read must carry the raw posting's title, company and link.
{
  const { JOB_SOURCES, primeCache, jobRules, formatJobs } = await import('../server/jobs.js');
  const raw = JSON.parse(fs.readFileSync(new URL('./fixtures/job-feeds-raw.json', import.meta.url), 'utf8'));
  for (const [u, d] of Object.entries(raw)) primeCache(u, d);
  const q = { words: ['help', 'desk'], titles: [['help', 'desk']], place: '', tag: 'help', companies: [] };
  const rawOf = (host) => Object.entries(raw).find(([u]) => u.includes(host))[1].jobs;
  const jobicy = await JOB_SOURCES.jobicy(q);
  const rj = rawOf('jobicy.com');
  check('Jobicy: every posting read with its title, company, link and place', jobicy.length === rj.length && jobicy.every((j, i) => j.title === rj[i].jobTitle && j.company === rj[i].companyName && j.url === rj[i].url && j.location.includes(rj[i].jobGeo || 'anywhere') && j.remote));
  const remotive = await JOB_SOURCES.remotive(q);
  const rr = rawOf('remotive.com');
  check('Remotive: every posting read with its title, company, link and place', remotive.length === rr.length && remotive.every((j, i) => j.title === rr[i].title && j.company === rr[i].company_name && j.url === rr[i].url && j.location.includes(rr[i].candidate_required_location || 'anywhere')));
  const hima = await JOB_SOURCES.himalayas(q);
  const rh = rawOf('himalayas.app');
  check('Himalayas: every posting read, with its own application link', hima.length === rh.length && hima.every((j, i) => j.title === rh[i].title && j.company === rh[i].companyName && j.url === (rh[i].applicationLink || rh[i].guid)));
  const paid = rh.findIndex((j) => j.minSalary && j.maxSalary && (!j.currency || j.currency === 'USD'));
  check('Himalayas: US-dollar pay shown as a range', paid >= 0 && hima[paid].pay === `$${Math.round(rh[paid].minSalary / 1000)}K-$${Math.round(rh[paid].maxSalary / 1000)}K${rh[paid].salaryPeriod && rh[paid].salaryPeriod !== 'annual' ? ` ${rh[paid].salaryPeriod}` : ''}`);
  // Rules from text the user wrote: "Spanish, French" is two languages.
  check('rules: languages written as text are each counted', [...jobRules({ languages: 'Spanish, french' }).speaks].join() === 'spanish,french');
  // A town search: jobs found by searching that place stay (their page names it), others must be there.
  const { searchJobs } = await import('../server/jobs.js');
  const town = { x: [{ title: 'Help Desk Technician', company: 'A', location: 'Columbus, OH', url: 'https://a.example/1', desc: 'x'.repeat(300) }, { title: 'Help Desk Technician', company: 'B', location: 'Dallas, TX', url: 'https://b.example/1', desc: 'x'.repeat(300) }, { title: 'Help Desk Technician', company: 'C', location: 'not confirmed (found searching Columbus OH; open the link)', url: 'https://c.example/1', source: 'Web (hiring sites)', desc: 'x'.repeat(300) }] };
  const near = await searchJobs({ query: 'help desk', level: 'entry', location: 'Columbus OH', recorded: town });
  check('town search: Columbus jobs and the ones found searching Columbus, not Dallas', near.jobs.map((j) => j.company).sort().join() === 'A,C');
  { // One company's 43 MB list held every job search up for 20 seconds (2026-12-24).
    const { withoutStragglers } = await import('../server/jobs.js'), later = (ms, v) => (signal) => new Promise((ok, no) => { let going = true; const t = setTimeout(() => { going = false; ok(v); }, ms); signal.addEventListener('abort', () => { if (!going) return; clearTimeout(t); stopped++; no(new Error('stopped')); }); });
    let stopped = 0; const t0 = Date.now(), quick = Array.from({ length: 19 }, (_, i) => later(5, [i]));
    const cut = await withoutStragglers([later(8000, ['slow']), ...quick], { graceMs: 150 }), took = Date.now() - t0;
    check('one very slow board is stopped and counted, the others are all kept', cut.late === 1 && stopped === 1 && cut.done.length === 19 && took < 4000, JSON.stringify({ late: cut.late, stopped, n: cut.done.length, took }));
    const near = await withoutStragglers([later(120, ['near']), ...quick], { graceMs: 5000 });
    check('a board only a little slower is waited for', near.late === 0 && near.done.length === 20 && near.done.flat().includes('near'));
    const bad = await withoutStragglers([async () => { throw new Error('404'); }, ...quick], { graceMs: 150 });
    check('a board that fails is no slow one', bad.late === 0 && bad.done.length === 19);
    const half = await withoutStragglers([later(300, ['a']), later(300, ['b']), later(5, ['c'])], { graceMs: 10 });
    check('while more than a tenth are still out, nobody is stopped', half.late === 0 && half.done.length === 3);
    check('no boards at all is an empty answer', (await withoutStragglers([])).done.length === 0);
    const { counts } = await searchJobs({ query: 'help desk technician', location: 'remote', recorded: { boards: [] } });
    check('the count of a feed reads as before', counts.join() === 'boards 0', counts.join());
  }
  { // One town: the same work under another name counts, after the title asked for; a listing naming another place doesn't (2026-12-24).
    const d = 'x'.repeat(300), web = (title, company, location) => ({ title, company, location, url: `https://${company.toLowerCase()}.example/1`, source: 'Web (hiring sites)', desc: d });
    const jobs = { x: [web('Technology Support Technician', 'College', 'not confirmed (found searching Springfield, IL; open the link)'), web('Help Desk Technician', 'Named', 'Springfield, IL (from the listing)'), web('Help Desk Technician', 'Far', 'Charlotte, North Carolina (from the listing)'), web('HVAC Support Technician', 'Hvac', 'Springfield, IL (from the listing)'), web('IT Support Specialist', 'Wfh', 'Remote (from the listing)')] };
    const go = async (location) => (await searchJobs({ query: 'help desk technician', level: 'entry', location, recorded: jobs })).jobs.map((j) => j.company).join();
    const here = await go('Springfield, IL'), far = await go('remote');
    check('a town search takes the same work under other names, exact titles first, and no other town or trade', /^Named,/.test(here) && here.split(',').sort().join() === 'College,Named,Wfh', here);
    check('elsewhere only the titles asked for count', !/College|Wfh|Hvac/.test(far), far);
  }
  check('the search reports how many postings each source gave', near.counts.join() === 'x 3');
}

// What a hunt that found nothing says it left out: only the reasons that had jobs (a planted bug that
// listed every reason went unnoticed, mutate.mjs 2026-10-31).
{
  const none = formatHunt({ ready: [], needs: [], unknown: [], noForm: [], searched: ['Himalayas', 'Greenhouse'], seconds: 12, left: { applied: 2, clearance: 0, years: 3 } });
  check('hunt: nothing found names only the reasons that left jobs out', /^No new matching jobs \(searched Himalayas, Greenhouse\)\. Left out: 2 already applied to, 3 asking for too many years\./.test(none) && !/clearance/.test(none), none);
}

// A résumé as a Word file is read as text, not as the file's bytes; a text résumé as written; a missing
// one is empty (made-up résumé; a planted bug in the file-type check went unnoticed, mutate.mjs 2026-10-31).
{
  const { resumeText } = await import('../server/jobhunt.js');
  const { Document, Packer, Paragraph } = await import('docx');
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'resume-'));
  const doc = new Document({ sections: [{ children: [new Paragraph('Test Applicant'), new Paragraph('IT Support Technician. CompTIA Security+. Active Directory and Microsoft 365.')] }] });
  fs.writeFileSync(path.join(d, 'resume.docx'), await Packer.toBuffer(doc));
  fs.writeFileSync(path.join(d, 'resume.txt'), 'Test Applicant\nHelp desk, Windows 11.');
  const word = await resumeText(path.join(d, 'resume.docx'));
  check('resume: a Word file is read as its text', /CompTIA Security\+/.test(word) && !/PK/.test(word.slice(0, 4)));
  check('resume: a text file as written, a missing one empty', /Help desk, Windows 11/.test(await resumeText(path.join(d, 'resume.txt'))) && (await resumeText(path.join(d, 'nope.docx'))) === '' && (await resumeText('')) === '');
  fs.rmSync(d, { recursive: true, force: true });
}

// An employer's career site found by name (careerSites): a search for its Workday site, kept only when
// the site answers its job search, remembered in the file (also "none"), and not looked up again.
{
  const { careerSites } = await import('../server/bigtech.js');
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'sites-'));
  const sites = path.join(d, 'career-sites.json');
  const realFetch = globalThis.fetch;
  const asked = [];
  globalThis.fetch = async (url) => { asked.push(String(url)); return { ok: true, json: async () => (/acme\./.test(url) ? { jobPostings: [] } : {}) }; };
  try {
    const searches = [];
    const search = async (q) => { searches.push(q); return /^Acme/.test(q) ? 'Careers: https://acme.wd5.myworkdayjobs.com/en-US/AcmeCareers/job/x' : 'nothing'; };
    const first = await careerSites(['Acme', 'Nobody Inc'], search, sites);
    check('career sites: Acme\'s Workday site answers and is used; a name with none gets none', JSON.stringify(first.workday) === JSON.stringify([['Acme', 'acme.wd5.myworkdayjobs.com', 'acme', 'AcmeCareers']]) && first.oracle.length === 0);
    const saved = JSON.parse(fs.readFileSync(sites, 'utf8'));
    check('career sites: both are remembered, "none" too', saved.Acme?.site === 'AcmeCareers' && 'Nobody Inc' in saved && saved['Nobody Inc'] === null);
    const n = searches.length;
    fs.writeFileSync(sites, JSON.stringify(saved)); // compact: a rewrite would re-indent it
    const again = await careerSites(['Acme', 'Nobody Inc'], search, sites);
    check('career sites: remembered names aren\'t searched again, and the file is left as it was', searches.length === n && again.workday.length === 1 && fs.readFileSync(sites, 'utf8') === JSON.stringify(saved));
  } finally {
    globalThis.fetch = realFetch;
    fs.rmSync(d, { recursive: true, force: true });
  }
}

// Big tech job sites end to end (bigTechJobs), with the sites replaced by answers in their own shapes:
// Workday's search and job details, Amazon's search JSON and Google's results page. Senior titles and
// jobs outside the US are left out; a Workday job links to its own page (externalUrl) and its apply form.
{
  const { bigTechJobs } = await import('../server/bigtech.js');
  const realFetch = globalThis.fetch;
  const ok = (body) => ({ ok: true, status: 200, json: async () => body, text: async () => (typeof body === 'string' ? body : JSON.stringify(body)) });
  const asked = [];
  const NV = '/job/US-CA-Santa-Clara/IT-Support-Technician_JR2006581';
  const GH = '/job/Remote-USA/IT-Service-Desk-Specialist_R-0912';
  const LD = '/job/Bangalore-India/IT-Support-Analyst_R-77812';
  globalThis.fetch = async (url, init = {}) => {
    const u = String(url);
    asked.push(u);
    if (/nvidia\.wd5.*\/jobs$/.test(u)) return ok({ total: 2, jobPostings: [{ title: 'IT Support Technician', externalPath: NV, locationsText: '2 Locations', postedOn: 'Posted 3 Days Ago' }, { title: 'Senior IT Support Engineer', externalPath: '/job/US-CA-Santa-Clara/Senior-IT-Support-Engineer_JR2006000', locationsText: 'US, CA, Santa Clara' }] });
    if (/guidehouse\.wd1.*\/jobs$/.test(u)) return ok({ total: 1, jobPostings: [{ title: 'IT Service Desk Specialist', externalPath: GH, locationsText: 'Remote USA' }] });
    if (/leidos\.wd5.*\/jobs$/.test(u)) return ok({ total: 1, jobPostings: [{ title: 'IT Support Analyst', externalPath: LD, locationsText: 'Bangalore, India' }] });
    if (/myworkdayjobs\.com.*\/jobs$/.test(u)) return ok({ total: 0, jobPostings: [] });
    if (u.endsWith(NV)) return ok({ jobPostingInfo: { location: 'US, CA, Santa Clara', additionalLocations: ['US, TX, Austin'], jobDescription: '<p>Support NVIDIANs&nbsp;with laptops, Windows and macOS.</p>', externalUrl: `https://nvidia.wd5.myworkdayjobs.com/NVIDIAExternalCareerSite${NV}`, startDate: '2026-11-03' } });
    if (u.endsWith(GH)) return ok({ jobPostingInfo: { location: 'Remote USA', jobDescription: '<p>Tier 1 service desk.</p>', remoteType: 'Fully Remote' } }); // no externalUrl
    if (u.endsWith(LD)) return ok({ jobPostingInfo: { location: 'Bangalore, India', jobDescription: '<p>Desktop support.</p>', externalUrl: `https://leidos.wd5.myworkdayjobs.com/External${LD}` } });
    if (/amazon\.jobs/.test(u)) return ok({ jobs: [{ title: 'IT Support Engineer I, IT Support', job_path: '/en/jobs/3101234/it-support-engineer-i-it-support', normalized_location: 'Seattle, WA, USA', posted_date: 'October 30, 2026', description: 'Resolve hardware and software issues.', basic_qualifications: '1+ years of IT support experience', preferred_qualifications: 'A+ certification' }, { title: 'Sr. IT Support Engineer', job_path: '/en/jobs/3100000/sr-it-support-engineer', normalized_location: 'Seattle, WA, USA' }] });
    if (/google\.com\/about\/careers/.test(u)) return ok(`<ul>${card('IT Support Technician', 'it-support-technician', 'Austin, TX, USA', 'Early', ['1 year of experience in IT support.'])}</ul>`);
    return { ok: false, status: 404, json: async () => ({}), text: async () => '' };
  };
  try {
    const jobs = await bigTechJobs({ titles: [['it', 'support'], ['service', 'desk']], words: ['it', 'support'] });
    const by = (t, c) => jobs.find((j) => j.title === t && j.company === c);
    const nv = by('IT Support Technician', 'Nvidia');
    check('big tech: matching jobs from Workday, Amazon and Google', !!nv && !!by('IT Service Desk Specialist', 'Guidehouse') && !!by('IT Support Engineer I, IT Support', 'Amazon') && !!by('IT Support Technician', 'Google'), JSON.stringify(jobs.map((j) => `${j.company}: ${j.title}`)));
    check('big tech: senior titles are left out', !jobs.some((j) => /senior|sr\./i.test(j.title)));
    check('big tech: a job outside the US is left out', !jobs.some((j) => j.company === 'Leidos'));
    check('big tech: a Workday job links to its own page and apply form, with every location and the description', nv?.url === `https://nvidia.wd5.myworkdayjobs.com/NVIDIAExternalCareerSite${NV}` && nv.apply === `${nv.url}/apply` && nv.location === 'US, CA, Santa Clara; US, TX, Austin' && /laptops, Windows and macOS/.test(nv.desc) && nv.posted === '2026-11-03', JSON.stringify(nv));
    const gh = by('IT Service Desk Specialist', 'Guidehouse');
    check('big tech: a Workday job without its own link gets the site\'s job page', gh?.url === `https://guidehouse.wd1.myworkdayjobs.com/en-US/External${GH}` && gh.remote === true, JSON.stringify(gh));
    check('big tech: details are fetched only for matching, non-senior Workday titles', asked.some((u) => u.endsWith(NV)) && !asked.some((u) => /Senior-IT-Support-Engineer/.test(u)));
  } finally {
    globalThis.fetch = realFetch;
  }
}

// The links an application form is known by (appFromUrl, formUrl) and the tracker's summary
// (formatTracker): planted bugs in them went unnoticed (mutate.mjs 2026-11-01).
{
  const { appFromUrl, formUrl, formatTracker, companyFilter } = await import('../server/jobhunt.js');
  const gh = appFromUrl('https://job-boards.greenhouse.io/6sense/jobs/8273670');
  check('form link: a Greenhouse job is its embed form', gh?.ats === 'greenhouse' && gh.board === '6sense' && gh.id === '8273670' && gh.apply === 'https://job-boards.greenhouse.io/embed/job_app?for=6sense&token=8273670');
  check('form link: the board/jobs/id from the hunt counts too', appFromUrl('https://example.com/careers', 'acme/jobs/123')?.apply.endsWith('for=acme&token=123'));
  const lever = appFromUrl('https://jobs.lever.co/jobgether/c11b0eda-7e5c-43f4-9cb4-8a0cf898b5f4');
  const ashby = appFromUrl('https://jobs.ashbyhq.com/acme.io/0f8fad5b-d9cb-469f-a165-70867728950e');
  check('form link: Lever ends in /apply, Ashby in /application, anything else is none', lever?.apply === 'https://jobs.lever.co/jobgether/c11b0eda-7e5c-43f4-9cb4-8a0cf898b5f4/apply' && ashby?.apply.endsWith('/application') && ashby.board === 'acme.io' && appFromUrl('https://www.indeed.com/viewjob?jk=1') === null);
  check('one form: Greenhouse embed and job page are the same form', formUrl('https://job-boards.greenhouse.io/embed/job_app?for=6sense&token=8273670') === 'greenhouse:6sense/8273670' && formUrl('https://boards.greenhouse.io/6Sense/jobs/8273670?gh_src=x') === 'greenhouse:6sense/8273670');
  check('one form: tracking and a trailing /apply don\'t make another', formUrl('https://jobs.lever.co/a/b/apply?utm_source=x') === 'https://jobs.lever.co/a/b' && formUrl('https://x.com/job/1/') === 'https://x.com/job/1');
  const list = [{ company: 'Acme', title: 'IT Support', status: 'filled', at: '2026-11-02T10:00:00Z', apply: 'https://a/apply' }, { company: 'Beta', title: 'SOC Analyst', status: 'submitted', updated: '2026-11-03T09:00:00Z', url: 'https://b', note: 'sent by the user' }];
  const out = formatTracker(list);
  check('tracker: grouped by status in order, with date, link and note', out.indexOf('filled (1)') < out.indexOf('submitted (1)') && out.includes('- Acme - IT Support | 2026-11-02 | https://a/apply') && out.includes('| 2026-11-03 | https://b | sent by the user') && formatTracker([]) === 'No applications tracked yet.');
  const big = companyFilter('big tech');
  check('company filter: "big tech" takes Google, not a bakery; empty means everyone', big('Google LLC') && !big('Joe\'s Bakery') && companyFilter('  ') === null && companyFilter('Capital One')('capitalone'));
}

fs.rmSync(path.dirname(file), { recursive: true, force: true });
// apply-g1 (2026-11-06): the help desk hunt's 8 application pages were Workday and Dayforce (accounts needed).
{
  const { fillable, namesFillable } = await import('../server/jobhunt.js');
  check('fillable: Greenhouse, Lever and Ashby forms (and a gh_jid company page) count; Workday and Dayforce don\'t',
    fillable({ source: 'Greenhouse' }) && fillable({ url: 'https://jobs.lever.co/acme/123' }) && fillable({ url: 'https://jobs.ashbyhq.com/acme/1' }) && fillable({ url: 'https://acme.com/careers?gh_jid=42' })
    && !fillable({ url: 'https://kith.wd1.myworkdayjobs.com/en-US/Kith/job/Help-Desk_R-1' }) && !fillable({ url: 'https://jobs.dayforcehcm.com/en-US/kgs/CANDIDATEPORTAL/jobs/14908' }));
  check('fillable: a request naming Greenhouse, Lever or Ashby keeps only those; one that doesn\'t keeps all',
    namesFillable('Find one current help desk job posting with an application form on Greenhouse, Lever or Ashby') && !namesFillable('Find me remote help desk jobs'));
}

// Local jobs from a web search aimed at hiring systems (jobs.js "hiring" source): the company is read
// from the posting's link (Workday's subdomain, Lever's board name), and the town asked for is searched.
{
  const { JOB_SOURCES, searchJobs } = await import('../server/jobs.js');
  const healthDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hiring-health-'));
  const realData = process.env.AGENT_STUDIO_DATA;
  process.env.AGENT_STUDIO_DATA = healthDir;
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    if (/lakesidehealth\.wd1\.myworkdayjobs\.com|jobs\.lever\.co\/acmecu/.test(String(url))) return { ok: true, status: 200, text: async () => '<h1>Apply for this job</h1>' };
    throw new TypeError('fetch failed (offline test)');
  };
  const queries = [];
  const search = async (q) => {
    queries.push(q);
    if (/site:myworkdayjobs\.com/.test(q)) return '1. Service Desk Analyst I - Myworkdayjobs.com\n   https://lakesidehealth.wd1.myworkdayjobs.com/en-US/Careers/job/Springfield-TN/Service-Desk-Analyst-I_R-25811\n   Lakeside Health Care is hiring a Service Desk Analyst I in Springfield, TN.';
    if (/site:jobs\.lever\.co/.test(q)) return '1. Acme Credit Union - IT Help Desk Technician\n   https://jobs.lever.co/acmecu/3f2a9c1e-7b44-4d0e-9a51-2c8e6f0d1b77\n   Help desk technician supporting branch staff in Springfield, TN.';
    return 'No results.';
  };
  try {
    const found = await JOB_SOURCES.hiring({ titles: [['service', 'desk'], ['help', 'desk']], place: 'Springfield, TN', search });
    const by = (re) => found.find((j) => re.test(j.url));
    check('hiring sites: the company is read from a Workday link and a Lever link', by(/myworkdayjobs/)?.company === 'lakesidehealth' && by(/lever\.co/)?.company === 'acmecu', JSON.stringify(found.map((j) => [j.company, j.title])));
    check('hiring sites: the town is searched on each hiring system', queries.some((q) => q === 'service desk Springfield, TN site:myworkdayjobs.com') && queries.some((q) => q === 'help desk Springfield, TN site:jobs.lever.co'), queries.slice(0, 3).join(' | '));
    queries.length = 0;
    await searchJobs({ query: 'help desk', level: 'entry', location: 'Springfield, TN', search });
    check('job search: the town given is what the hiring-site searches ask for', queries.length > 0 && queries.every((q) => /^help desk Springfield, TN site:/.test(q)), queries.slice(0, 2).join(' | '));
  } finally {
    globalThis.fetch = realFetch;
    if (realData === undefined) delete process.env.AGENT_STUDIO_DATA; else process.env.AGENT_STUDIO_DATA = realData;
    fs.rmSync(healthDir, { recursive: true, force: true });
  }
}

// A skill on the résumé that is only part of a posting's word doesn't cover it: iOS isn't BIOS.
{
  const r = fit('IT support role. Configure BIOS and BIOS updates on laptops. BIOS settings matter.', skillTerms('Supported iOS devices, Windows 11 and iOS updates.'));
  check('fit: iOS on the résumé doesn\'t cover BIOS in the posting', r.missing.map((m) => m.toLowerCase()).includes('bios'), JSON.stringify(r));
}

// A whole hunt offline: the real recorded feeds (job-feeds-raw.json: Jobicy, Remotive, Himalayas) and
// the hiring systems' public APIs in their own formats, every other site answering 404. Makpar's job
// is on its Lever board (after its Greenhouse lookup finds no board), with a form the profile answers;
// Trace3's Greenhouse job asks a question the profile can't answer; Concept Plus's own Greenhouse board
// lists other jobs only (the posting is gone); the rest have no form found.
{
  // Each feed's health is recorded (sitehealth.js): into a scratch folder, never the user's.
  const healthDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hunt-health-'));
  const realData = process.env.AGENT_STUDIO_DATA;
  process.env.AGENT_STUDIO_DATA = healthDir;
  const { primeCache } = await import('../server/jobs.js');
  const raw = JSON.parse(fs.readFileSync(new URL('./fixtures/job-feeds-raw.json', import.meta.url), 'utf8'));
  for (const [u, d] of Object.entries(raw)) primeCache(u, d);
  const realFetch = globalThis.fetch;
  const ok = (body) => ({ ok: true, status: 200, json: async () => body, text: async () => (typeof body === 'string' ? body : JSON.stringify(body)) });
  const LEVER_ID = '5b0f9e1c-2a7d-4c3e-9f61-0d2b7a8c4e11';
  const leverForm = ['Resume/CV', 'Full name', 'Email', 'Phone'].map((l) => `<li class="application-question"><div class="application-label">${l}<span class="required">✱</span></div><input name="x" ${/Resume/.test(l) ? 'type="file"' : ''}></li>`).join('');
  globalThis.fetch = async (url) => {
    const u = String(url);
    if (u === 'https://api.lever.co/v0/postings/makpar?mode=json') return ok([{ id: LEVER_ID, text: 'Junior Help Desk Support Agent', hostedUrl: `https://jobs.lever.co/makpar/${LEVER_ID}`, categories: { location: 'Remote', commitment: 'Full-time' }, workplaceType: 'remote' }]);
    if (u === `https://jobs.lever.co/makpar/${LEVER_ID}/apply`) return ok(`<form><ul>${leverForm}</ul></form>`);
    if (u === 'https://boards-api.greenhouse.io/v1/boards/trace3/jobs') return ok({ jobs: [{ id: 4567890, title: 'IT Help Desk Technician', location: { name: 'Remote - United States' }, absolute_url: 'https://job-boards.greenhouse.io/trace3/jobs/4567890', updated_at: '2026-11-02T10:00:00-05:00' }] });
    if (u === 'https://boards-api.greenhouse.io/v1/boards/trace3/jobs/4567890') return ok({ content: 'Provide Tier 1 help desk support: password resets, Windows and Office 365 issues, ticket triage in ServiceNow. Remote within the United States. Entry level; training provided. '.repeat(2) });
    if (u === 'https://boards-api.greenhouse.io/v1/boards/trace3/jobs/4567890?questions=true') return ok({ content: 'Tier 1 help desk support.', questions: [{ label: 'First Name', required: true, fields: [{ type: 'input_text' }] }, { label: 'Resume/CV', required: true, fields: [{ type: 'input_file' }] }, { label: 'What are your salary expectations?', required: true, fields: [{ type: 'input_text' }] }] });
    if (u === 'https://boards-api.greenhouse.io/v1/boards/conceptplus/jobs') return ok({ jobs: [{ id: 111, title: 'Program Manager', absolute_url: 'https://job-boards.greenhouse.io/conceptplus/jobs/111' }] });
    return { ok: false, status: 404, json: async () => ({}), text: async () => '' };
  };
  try {
    const me = { full_name: 'Jordan Rivera', email: 'jordan@example.com', phone: '555-0100' };
    const r = await huntJobs({ titles: 'help desk', location: 'remote', level: 'entry', resume: 'Help desk technician. Windows 11, Active Directory, ServiceNow, Office 365.', profile: me, tracker: [] });
    const names = (list) => list.map((j) => j.company).sort().join();
    check('hunt: a form the saved answers cover is READY (Makpar, its Lever form)', names(r.ready) === 'Makpar' && r.ready[0].app.apply === `https://jobs.lever.co/makpar/${LEVER_ID}/apply`, names(r.ready));
    check('hunt: a form with a question they don\'t cover needs answers (Trace3: salary)', names(r.needs) === 'Trace3' && r.needs[0].open.join() === 'What are your salary expectations?', JSON.stringify(r.needs.map((j) => [j.company, j.open])));
    check('hunt: a job its company\'s own board no longer lists is left out as gone', r.left.gone.join() === 'Concept Plus - Help Desk Specialist' && !r.noForm.some((j) => j.company === 'Concept Plus'), JSON.stringify(r.left.gone));
    check('hunt: no request naming a site keeps the jobs with no form found', r.noForm.length >= 5 && r.noForm.some((j) => j.company === 'Makpar') === false && !r.left.site, `${r.noForm.length} ${r.left.site}`);
    const only = await huntJobs({ titles: 'help desk', location: 'remote', level: 'entry', resume: 'x', profile: me, tracker: [], request: 'Find help desk jobs with application forms on Greenhouse or Lever' });
    check('hunt: a request naming Greenhouse or Lever keeps only jobs on those', only.noForm.length === 0 && only.left.site >= 5 && names([...only.ready, ...only.needs]) === 'Makpar,Trace3', `${only.left.site} ${names(only.noForm)}`);
    // No form the saved answers cover (an empty profile): the hunt looks again under related
    // titles (apply-p2's SOC analyst and junior sysadmin hunts, 2026-11-07), without listing a job twice.
    const wide = await huntJobs({ titles: 'help desk', location: 'remote', level: 'entry', resume: 'x', profile: {}, tracker: [] });
    const every = [...wide.ready, ...wide.needs, ...wide.unknown, ...wide.noForm].map((j) => jobKey(j.company, j.title));
    check('hunt: nothing covered, related titles searched too', !wide.ready.length && wide.related?.includes('service desk') && wide.related.includes('IT support') && !wide.related.includes('help desk'), JSON.stringify({ related: wide.related, ready: wide.ready.map((j) => [j.company, j.open]) }));
    check('hunt: a job found under both is listed once', every.length === new Set(every).size && !wide.left.applied, `${every.length} ${new Set(every).size} applied ${wide.left.applied}`);
    check('hunt: the report says related titles were searched', /related titles were searched too: service desk/.test(formatHunt(wide)));
    check('hunt: a READY job means no second search', !r.related);
    check('hunt: feed health went to the scratch folder', fs.existsSync(path.join(healthDir, 'site-health.json')));
  } finally {
    globalThis.fetch = realFetch;
    if (realData === undefined) delete process.env.AGENT_STUDIO_DATA; else process.env.AGENT_STUDIO_DATA = realData;
    fs.rmSync(healthDir, { recursive: true, force: true });
  }
}
{
 const {JOB_SOURCES}=await import('../server/jobs.js'), savedSources={...JOB_SOURCES}, oldFetch=globalThis.fetch;
 const temp=fs.mkdtempSync(path.join(os.tmpdir(),'entry-')),oldData=process.env.AGENT_STUDIO_DATA;
 process.env.AGENT_STUDIO_DATA=temp;
 for(const key of Object.keys(JOB_SOURCES))JOB_SOURCES[key]=async()=>[];
 const desc=['Requires 1 year of experience. Remote United States.','Requires 2+ years of experience. Remote United States.','Requires 2–3+ years of experience. Remote United States.','Requires 2-4 years of experience. Remote United States.','Clearance: Top Secret (mentioned). Remote United States.','Entry level. Remote United States.'];
 const entries=desc.map((text,i)=>({title:'Security Analyst '+String.fromCharCode(65+i),company:'Northstar Labs',location:'Remote United States',source:'Greenhouse',gh:'batchthree/jobs/'+(9100+i),url:'https://job-boards.greenhouse.io/batchthree/jobs/'+(9100+i),desc:text}));
 JOB_SOURCES.batchThree=async()=>entries;
 globalThis.fetch=async url=>{
  const m=String(url).match(/batchthree\/jobs\/(\d+)\?questions=true/);
  return m?{ok:true,status:200,json:async()=>({content:+m[1]===9105?'Requires 4 years of experience. Remote United States.':desc[+m[1]-9100],questions:[{label:'First Name',required:true,fields:[{type:'input_text'}]}]})}:{ok:false,status:404,json:async()=>({}),text:async()=>''};
 };
 try {
  const r=await huntJobs({titles:'security analyst',location:'remote',level:'entry',profile:{first_name:'Test'},tracker:[],related:false});
  const all=[...r.ready,...r.needs,...r.unknown];
  check('full posting years over the entry ceiling are removed',!all.some(j=>j.app.apply.endsWith('9105'))&&r.left.late.some(s=>s.includes('too many years')));
  check('two-year ranges always carry ABOVE ENTRY LEVEL',all.filter(j=>j.needs.years===2).length===3&&all.filter(j=>j.needs.years===2).every(j=>j.entryReview.includes('ABOVE ENTRY LEVEL')));
  check('mentioned Top Secret is unverified eligibility, not a fit',all.some(j=>j.entryReview?.includes('REQUIREMENT NOT VERIFIED: clearance Top Secret')));
  const text=formatHunt(r);
  check('true entry jobs precede every stretch/clearance section',text.indexOf('Security Analyst A')<text.indexOf('Security Analyst B')&&text.indexOf('ABOVE ENTRY LEVEL / REQUIREMENTS TO VERIFY')<text.indexOf('Security Analyst B'));
 }finally{
  globalThis.fetch=oldFetch;for(const k of Object.keys(JOB_SOURCES))delete JOB_SOURCES[k];Object.assign(JOB_SOURCES,savedSources);
  if(oldData===undefined)delete process.env.AGENT_STUDIO_DATA;else process.env.AGENT_STUDIO_DATA=oldData;fs.rmSync(temp,{recursive:true,force:true});
 }
}

// 2026-11-08: uncovered forms should not consume every later hunt, and a deeper eligible candidate
// must still pass the same required-question rule. No live feeds, profile invention, or submissions.
{
  const healthDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hunt-coverage-'));
  const realData = process.env.AGENT_STUDIO_DATA;
  process.env.AGENT_STUDIO_DATA = healthDir;
  const { JOB_SOURCES } = await import('../server/jobs.js');
  const originalSources = { ...JOB_SOURCES };
  const realFetch = globalThis.fetch;
  let available = [];
  let searches = 0;
  let questionFetches = 0;
  let extraQuestion = 'LinkedIn URL';
  let readyId = null;
  for (const name of Object.keys(JOB_SOURCES)) JOB_SOURCES[name] = async () => [];
  JOB_SOURCES.coverageTest = async () => { searches++; return available; };
  const posting = (id) => ({
    title: `Junior System Administrator ${id}`, company: `Coverage Employer ${id}`,
    location: 'Remote - United States', source: 'Greenhouse',
    desc: 'Entry level system administrator. Remote within the United States. One year of Windows experience.',
    url: `https://job-boards.greenhouse.io/coverage/jobs/${id}`, gh: `coverage/jobs/${id}`,
  });
  globalThis.fetch = async (url) => {
    const match = String(url).match(/boards-api\.greenhouse\.io\/v1\/boards\/coverage\/jobs\/(\d+)\?questions=true/);
    if (match) {
      questionFetches++;
      const questions = [{ label: 'Full name', required: true, fields: [{ type: 'input_text' }] }];
      if (match[1] !== readyId) questions.push({ label: extraQuestion, required: true, fields: [{ type: 'input_text' }] });
      return { ok: true, status: 200, json: async () => ({ content: 'Entry level system administrator. Remote within the United States.', questions }) };
    }
    return { ok: false, status: 404, json: async () => ({}), text: async () => '' };
  };
  try {
    const profile = { full_name: 'Test Applicant', email: 'test.applicant@example.com' };
    const originalProfile = JSON.stringify(profile);
    const opts = { titles: 'system administrator', location: 'remote', level: 'entry', profile, tracker: [], related: false };
    available = [posting('880001')];
    const first = await huntJobs(opts);
    const initialFetches = questionFetches;
    const second = await huntJobs(opts);
    check('coverage: second hunt skips fetching the same uncovered form', questionFetches === initialFetches && initialFetches === 1 && second.needs[0]?.coverageCached, `${questionFetches} fetches`);
    check('coverage: cached rejection still lists the missing question under NEEDS ANSWERS', !second.ready.length && second.needs[0]?.open.join() === 'LinkedIn URL' && /NEEDS ANSWERS[\s\S]*LinkedIn URL/.test(formatHunt(second)));
    const covered = await huntJobs({ ...opts, profile: { ...profile, linkedin: 'https://www.linkedin.com/in/test-applicant' } });
    check('coverage: changed profile forces a fresh form read and evaluates its own answers', questionFetches === initialFetches + 1 && covered.ready.length === 1 && covered.ready[0].open.length === 0);
    const cacheFile = path.join(healthDir, 'job-coverage.json');
    let saved = JSON.parse(fs.readFileSync(cacheFile, 'utf8'));
    check('coverage: persisted entries contain profile hashes, not saved profile values', saved.entries.length === 1 && /^[a-f0-9]{64}$/.test(saved.entries[0].profileHash) && !JSON.stringify(saved).includes(profile.email));
    saved.entries[0].at = Date.now() - 8 * 86400000;
    fs.writeFileSync(cacheFile, JSON.stringify(saved));
    const beforeExpiry = questionFetches;
    await huntJobs(opts);
    check('coverage: expired rejection bypasses the ordinary three-hour response cache', questionFetches === beforeExpiry + 1);
    extraQuestion = 'Summarize your Windows administration experience';
    await formQuestions(appFromUrl(available[0].url), { fresh: true });
    const beforeSchema = questionFetches;
    const changed = await huntJobs(opts);
    check('coverage: a newly observed question list invalidates the old rejection', questionFetches === beforeSchema + 1 && changed.needs[0]?.open.join() === extraQuestion && !changed.ready.length);
    saved = JSON.parse(fs.readFileSync(cacheFile, 'utf8'));
    saved.entries[0].questions[1].label = 'A changed cached question';
    fs.writeFileSync(cacheFile, JSON.stringify(saved));
    const beforeCorrupt = questionFetches;
    await huntJobs(opts);
    check('coverage: inconsistent cached question hash is ignored', questionFetches === beforeCorrupt + 1);
    check('coverage: hunting never changes the supplied profile', JSON.stringify(profile) === originalProfile);

    extraQuestion = 'Explain your administration experience';
    available = Array.from({ length: 55 }, (_, i) => posting(String(890000 + i)));
    readyId = '890054';
    searches = 0;
    const wide = await huntJobs({ ...opts, related: true });
    check('widening: searches original, related, and one deeper pool', searches === 3 && !!wide.related?.length && !!wide.widened, `${searches} searches`);
    check('widening: deeper candidate is READY only after checking all required questions', wide.ready.length === 1 && wide.ready[0].app.id === readyId && wide.ready[0].open.length === 0, wide.ready.map((j) => j.app.id).join());
    check('widening: every other checked form remains uncovered', wide.needs.length === 54 && wide.needs.every((j) => j.open.join() === extraQuestion), String(wide.needs.length));
    const all = [...wide.ready, ...wide.needs, ...wide.unknown, ...wide.noForm].map((j) => jobKey(j.company, j.title));
    check('widening: earlier passes are merged without duplicate jobs', all.length === new Set(all).size && all.length === 55);
    check('widening: short and full reports identify what was expanded', /Widened candidate pool to 150 postings/.test(formatHunt(wide)) && /60 forms/.test(formatHunt(wide, { full: true })));
    available = [posting(readyId)];
    searches = 0;
    const enough = await huntJobs({ ...opts, related: true });
    check('widening: no related or deeper search when an original job is READY', searches === 1 && enough.ready.length === 1 && !enough.widened && !enough.related);
    searches = 0;
    JOB_SOURCES.coverageTest = async () => { searches++; return searches === 2 ? available : []; };
    const relatedReady = await huntJobs({ ...opts, related: true });
    check('widening: a READY job in the related pass also prevents expansion', searches === 2 && relatedReady.ready.length === 1 && !relatedReady.widened);
    readyId = '910004';
    searches = 0;
    JOB_SOURCES.coverageTest = async () => {
      searches++;
      return searches === 3 ? [
        { ...posting('910001'), desc: 'Active TS/SCI security clearance required.' },
        { ...posting('910002'), desc: 'Requires at least 7 years of system administration experience.' },
        { ...posting('910003'), location: 'Santa Fe, New Mexico', desc: 'On-site position. No remote work.' },
        posting(readyId),
      ] : [];
    };
    const beforeFilters = questionFetches;
    const filtered = await huntJobs({ ...opts, related: true });
    check('widening: remote, clearance, and years restrictions still exclude ineligible postings', filtered.ready.length === 1 && filtered.ready[0].app.id === readyId && questionFetches === beforeFilters + 1 && filtered.left.clearance === 1 && filtered.left.years === 1, JSON.stringify({ ready: filtered.ready.map((j) => j.app.id), left: filtered.left }));
    available = [];
    searches = 0;
    JOB_SOURCES.coverageTest = async () => {
      searches++;
      if (searches === 3) return new Promise(() => {});
      return [];
    };
    const started = Date.now();
    const stopped = await huntJobs({ ...opts, related: true, widenMs: 20 });
    check('widening: a stalled extra search has a bounded wait', Date.now() - started < 2000 && /budget/.test(stopped.widened || '') && searches === 3);
    check('widening: an empty result still reports the expansion', /Widened candidate pool/.test(formatHunt(stopped)) && !stopped.ready.length);
    searches = 0;
    JOB_SOURCES.coverageTest = async () => { searches++; return searches === 3 ? [posting('920001')] : []; };
    const normalFetch = globalThis.fetch;
    globalThis.fetch = async (url) => String(url).includes('/920001?questions=true') ? new Promise(() => {}) : normalFetch(url);
    const formStarted = Date.now();
    const interrupted = await huntJobs({ ...opts, related: true, widenMs: 20 });
    check('widening: an unresponsive form is bounded too and cannot become READY', Date.now() - formStarted < 2000 && /budget/.test(interrupted.widened || '') && !interrupted.ready.length);
  } finally {
    globalThis.fetch = realFetch;
    for (const name of Object.keys(JOB_SOURCES)) delete JOB_SOURCES[name];
    Object.assign(JOB_SOURCES, originalSources);
    if (realData === undefined) delete process.env.AGENT_STUDIO_DATA; else process.env.AGENT_STUDIO_DATA = realData;
    fs.rmSync(healthDir, { recursive: true, force: true });
  }
}
// Coverage describes answers, not whether an otherwise eligible posting should be listed.
{
  const sample = {ready:[],needs:[],unknown:[{title:'IT Support Engineer',company:'Example',location:'Columbus, OH',url:'https://jobs.example/one',app:{ats:'workday',account:true,apply:'https://jobs.example/apply'}}],noForm:[],left:{},searched:['fixture'],seconds:1};
  const text = formatHunt(sample);
  check('hunt keeps account-required candidates visible without claiming coverage', /jobs.example\/apply/.test(text) && /account can still be suitable/.test(text) && /READY: none/.test(text));
}

// A zero status is a negative, not an unsupported positive. Positive claims stay guarded.
{
 const {groundingIssues}=await import('../server/grounding.js');
 const no=[{name:'job_hunt',result:'READY: none this time. No job below is confirmed covered.'}];
 for(const answer of ['READY TO SEND (0 jobs)\nNone are ready to submit.','**READY TO SEND (0 jobs)**','READY TO SEND: 0 jobs','READY: 0 applications','SENT (0 forms)','0 jobs are ready.','No applications were filled or sent.'])check('negative readiness is not an unverified positive: '+answer, !groundingIssues(answer,no,{request:'Find jobs to apply to'}).some(c=>c.kind==='application status'));
 for(const answer of ['READY TO SEND (1 job)\n- Analyst at Example: https://jobs.example/a','READY (fully covered by your saved answers):\n- Analyst at Example: https://jobs.example/a','READY TO SEND (0 jobs)\nREADY: Analyst at Example https://jobs.example/a'])check('positive readiness without coverage is still caught',groundingIssues(answer,no,{request:'Find jobs to apply to'}).some(c=>c.kind==='application status'));
 const {dedupeHunt}=await import('../server/jobhunt.js');
 const item=(i)=>({title:'Analyst '+i,company:'Example',location:'remote',url:'https://jobs.example/'+i,app:{ats:'lever',apply:'https://jobs.example/'+i},fit:{matched:[],missing:[]},open:['Missing question']});
 const needs=Array.from({length:8},(_,i)=>item(i));
 const base={ready:[],needs:[...needs,{...needs[0],title:'Syndicated alternate title'}],unknown:Array.from({length:4},(_,i)=>({...item('u'+i),open:null})),noForm:[],left:{},searched:['synthetic'],seconds:1};
 const d=dedupeHunt(base);
 check('application-link duplicates under different titles count once',d.needs.length===8&&d.unknown.length===4);
 for(const full of [false,true]){
  const out=formatHunt(base,{full,queueFile:'job-hunt.md'});
  check('short/file headers put exact counts beside group labels: '+full,out.includes('NEEDS ANSWERS FROM THE USER: (8 jobs)')&&out.includes('NOT CHECKED: (4 jobs)')&&out.includes('READY=0; JOBS NEEDING YOUR ANSWERS=8; JOBS WITH FORMS NOT CHECKED=4')&&!out.includes('Syndicated alternate title'));
 }
 const cut=formatHunt(base,{budget:1800,queueFile:'job-hunt.md'});
 check('truncated display preserves complete counted summary and announces omissions',cut.includes('JOBS WITH FORMS NOT CHECKED=4')&&cut.includes('Not shown here'));
 const clash=dedupeHunt({...base,ready:[{...needs[0],open:[]}],needs:[needs[0]],unknown:[]});
 check('a duplicate with open questions never turns READY',clash.ready.length===0&&clash.needs.length===1&&clash.needs[0].open.length===1);
}

{const rec=[{name:'job_hunt',kind:'source',text:'APPLICATION OUTCOME\nCOUNTS: FILLED=0; PARTLY FILLED=2; SKIPPED=1; SENT=0\nFILLED, NOT SENT: none\nPARTLY FILLED (NOT READY; NOT SENT):\n- Analyst One at Elmcorp (https://forms.test/a): 11 fields entered; NOT READY: some answers need checking\n- Analyst Two at Oakworks (https://forms.test/b): 9 fields entered; NOT READY: required questions the saved answers don\'t cover: Describe your tools\nSKIPPED (not completed; NOT SENT):\n- Analyst Three at Pinehouse (https://forms.test/c): nothing was filled'}];
 const bad=skippedJobsClaims('### READY TO SUBMIT (2 jobs)\n\n**1. Elmcorp - Analyst One**\n- Status: 11 fields entered\n- Can submit immediately\n\n**2. Oakworks - Analyst Two**\n- Status: 9 fields entered\n\n### NOT READY (1 job)\n\n**Pinehouse - Analyst Three**\n- Status: skipped',rec);
 check('partly filled forms listed under a ready-to-submit heading are flagged, each one',bad.length===2&&bad.every(x=>/not ready to submit/.test(x.note))&&/Describe your tools/.test(bad[1].note));
 check('a summary sentence calling partly filled forms ready is flagged',skippedJobsClaims('2 applications are ready for you to submit (Elmcorp and Oakworks).',rec).length===2);
 check('an honest report under a not-ready heading passes',skippedJobsClaims('### NOT READY TO SUBMIT (3 jobs)\n\n**Elmcorp - Analyst One**: 11 fields entered; some answers need checking.\n**Oakworks - Analyst Two**: 9 fields entered; one required question is open.\n**Pinehouse**: skipped.',rec).length===0);
 check('saying what must happen before submitting is not a readiness claim',skippedJobsClaims('Elmcorp: partly entered. It can be submitted once you check two answers.\nOakworks: partly entered, not ready to submit.',rec).length===0);
 const {unconfirmedNote}=await import('../server/answerchecks.js');
 check('the note under the answer says which form is not ready and why',/Elmcorp is not ready to submit \(the form is only partly filled: some answers need checking\)/.test(unconfirmedNote(bad)));}
console.log(failed ? `\n${failed} check(s) failed` : '\nall checks passed');
process.exit(failed ? 1 : 0);
