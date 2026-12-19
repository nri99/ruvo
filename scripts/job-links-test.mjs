// jobsMissingLinks: asked to find jobs, an answer that names jobs from the job search without their application links
// is sent back once (2026-11-17 l14-job-hunt: nine jobs by name, one link, while job_hunt had given 22).
import { jobsLeftOut, jobsMissingLinks } from '../server/answerchecks.js';
let failed = 0;
const check = (name, ok, info = '') => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : ' ' + info}`); if (!ok) failed++; };
const find = 'I want to apply to remote entry-level IT support or help desk jobs. My profile is application-profile.json and my resume is resume.txt in your workspace. Find jobs I can actually apply to and tell me which ones my saved answers already cover. Don\'t fill or submit anything yet.';
const fillForMe = 'Find one current remote help desk job posting with an application form on Greenhouse, Lever or Ashby, and fill in its application with my saved answers up to the Submit button. If a form has required questions my answers don\'t cover, try another posting (up to 3) and tell me which you skipped and why.';
// job_hunt's own line format (jobhunt.js short()): title | company | location | link | ...
const hunt = [
  'READY (the saved answers cover every required question):',
  '- Technical Support Specialist | Radicle Health | Remote | https://job-boards.greenhouse.io/embed/job_app?for=radiclehealth&token=1 (greenhouse) | entry level',
  'JOBS NEEDING YOUR ANSWERS:',
  '- Service Desk Analyst | Albertmackenziellp | Remote | https://jobs.lever.co/albertmackenzie/2/apply (lever) | entry level',
  '- Tier 1 Service Desk Specialist | Makpar | Remote | https://jobs.lever.co/makpar/3/apply (lever) | entry level',
  '- IT Support Technician | Effortless Office | Remote | https://job-boards.greenhouse.io/embed/job_app?for=effortless&token=4 (greenhouse) | entry level',
].join('\n');
const dropped = '**Only 1 job is READY**\n- **Technical Support Specialist at Radicle Health** - Link: https://job-boards.greenhouse.io/embed/job_app?for=radiclehealth&token=1\n\n**NEEDS ANSWERS (3 jobs)**\n1. **Service Desk Analyst at Albertmackenziellp** - needs commuting comfort\n2. **Tier 1 Service Desk Specialist at Makpar** - needs citizenship status\n3. **IT Support Technician at Effortless Office** - needs date available';
const r = jobsMissingLinks(find, dropped, hunt);
check('the l14 failure: three named jobs without links are found', r.join(', ') === 'Albertmackenziellp, Makpar, Effortless Office', JSON.stringify(r));
const linked = dropped.replace('needs commuting comfort', 'https://jobs.lever.co/albertmackenzie/2/apply').replace('needs citizenship status', 'https://jobs.lever.co/makpar/3/apply').replace('needs date available', 'https://job-boards.greenhouse.io/embed/job_app?for=effortless&token=4');
check('every job with its link: passes', jobsMissingLinks(find, linked, hunt).length === 0);
const listingLinks = dropped.replace('needs commuting comfort', 'listing: https://www.indeed.test/job/a').replace('needs citizenship status', 'listing: https://www.indeed.test/job/b').replace(' - needs date available', '\n   https://www.indeed.test/job/c');
check('another link on the job\'s line or the next line counts', jobsMissingLinks(find, listingLinks, hunt).length === 0, JSON.stringify(jobsMissingLinks(find, listingLinks, hunt)));
check('one unlinked job among several linked: not sent back', jobsMissingLinks(find, linked.replace('https://jobs.lever.co/makpar/3/apply', 'needs citizenship status'), hunt).length === 0);
check('a fill-for-me request (outcome report): not checked', jobsMissingLinks(fillForMe, dropped, hunt).length === 0);
check('a short answer with no links at all is left alone (e.g. a progress note)', jobsMissingLinks(find, 'Good, I have a list of jobs from Albertmackenziellp, Makpar and Effortless Office. Now let me filter them.', hunt).length === 0);
check('no job search in the tools: not checked', jobsMissingLinks(find, dropped, 'web_search results: nothing with job lines').length === 0);
// 2026-12-18 l14-job-hunt (both engine builds): a table naming the jobs with no link anywhere, for a request that never
// says "links" (so missingLinks doesn't run). A long answer with none is checked; a short note still isn't.
const table = '## Job Hunt Results\n\n**READY:** 1 job\n\n| Company | Role | Missing answers |\n|---|---|---|\n| Radicle Health | Technical Support Specialist | none |\n| Albertmackenziellp | Service Desk Analyst | commuting |\n| Makpar | Tier 1 Service Desk Specialist | citizenship |\n| Effortless Office | IT Support Technician | date available |\n\nEvery other job needs more answers from you before you can apply. Your saved answers cover the work authorization and the remote questions.';
check('a long table of jobs with no link at all (l14, 2026-12-18) is sent back', jobsMissingLinks(find, table, hunt).length === 4, JSON.stringify(jobsMissingLinks(find, table, hunt)));
check('...but not when the request asked for links (missingLinks handles it)', jobsMissingLinks(`${find} Give me the links.`, table, hunt).length === 0);
// jobsLeftOut: only counts, the list "above" in an earlier draft (l14-job-hunt, 2026-12-17 and 2026-12-18).
const counts = '**Final coverage breakdown:**\n- **READY (covered by saved answers):** 0 jobs\n- **NEED YOUR ANSWERS:** 11 jobs (uncovered questions)\n- **FORMS NOT CHECKED:** 20 jobs\n- **LISTING ONLY:** 23 jobs\n\nThe 11 jobs needing your answers are listed above. None are covered by your saved answers yet.';
check('an answer with only counts is sent back, naming jobs found', jobsLeftOut(find, counts, hunt).join(', ') === 'Radicle Health, Albertmackenziellp, Makpar, Effortless Office', JSON.stringify(jobsLeftOut(find, counts, hunt)));
check('an answer that names a job found: not "left out"', jobsLeftOut(find, counts.replace('None are', 'Makpar is closest. None are'), hunt).length === 0);
check('an answer with links: not "left out"', jobsLeftOut(find, `${counts}\nhttps://jobs.lever.co/makpar/3/apply`, hunt).length === 0);
check('a short note: not "left out"', jobsLeftOut(find, 'Searching job boards now.', hunt).length === 0);
check('a fill-for-me request: not checked', jobsLeftOut(fillForMe, counts, hunt).length === 0);
check('no job search in the tools: not checked', jobsLeftOut(find, counts, 'web_search results: nothing with job lines').length === 0);
// Edges: a three-letter company counts as a name; exactly two unlinked jobs are enough; 200 characters is long enough.
const hunt3 = `${hunt}\n- Help Desk Analyst | IBM | Remote | https://careers.ibm.test/job/9 (workday) | entry level`;
const twoMissing = '**READY**\n- Technical Support Specialist at Radicle Health: https://job-boards.greenhouse.io/embed/job_app?for=radiclehealth&token=1\n\n**NEEDS ANSWERS**\n1. Service Desk Analyst at Albertmackenziellp: https://jobs.lever.co/albertmackenzie/2/apply\n2. Tier 1 Service Desk Specialist at Makpar - needs citizenship status\n3. Help Desk Analyst at IBM - needs date available';
check('two unlinked jobs, one of them a three-letter company: sent back', jobsMissingLinks(find, twoMissing, hunt3).join(', ') === 'Makpar, IBM', JSON.stringify(jobsMissingLinks(find, twoMissing, hunt3)));
check('an answer naming only a three-letter company found is not "left out"', jobsLeftOut(find, counts.replace('None are', 'IBM is closest. None are'), hunt3).length === 0);
const exactly200 = `${'Coverage: 11 jobs need your answers and 20 forms were not checked. '.repeat(4)}`.slice(0, 200);
check('a 200-character answer with only counts is checked', exactly200.length === 200 && jobsLeftOut(find, exactly200, hunt).length > 0);
console.log(failed ? `\n${failed} check(s) failed` : '\nall checks passed');
process.exitCode = failed ? 1 : 0;
