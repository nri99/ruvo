// job_search output: hourly pay isn't shown as "$0K-$0K", a 42-country location list is shortened (US first), and
// one posting listed under two titles (same link) appears once (2026-11-19 tool tour, SOC analyst search).
import { payRange, shortLocation, formatJobs } from '../server/jobs.js';
let failed = 0;
const check = (name, ok, info = '') => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : ' ' + info}`); if (!ok) failed++; };
check('a yearly range in thousands', payRange(65000, 80000, 'annual') === '$65K-$80K', payRange(65000, 80000, 'annual'));
check('hourly pay keeps its dollars', payRange(25, 32.5, 'hourly') === '$25-$32.5/hour', payRange(25, 32.5, 'hourly'));
check('small amounts without a period are hourly', payRange(18, 22) === '$18-$22/hour', payRange(18, 22));
check('zero pay is no pay', payRange(0, 0, 'hourly') === '' && payRange(null, undefined) === '');
check('one end only', payRange(70000, 0) === '$70K');
const many = 'Remote (Anguilla, Antigua and Barbuda, Aruba, Bahamas, Canada, Mexico, United States, Virgin Islands, U.S.)';
const s = shortLocation(many);
check('a long country list is shortened with the US first', s === 'Remote (United States, Anguilla, Antigua and Barbuda and 6 more places)', s);
check('a short list is unchanged', shortLocation('Remote (United States, Canada)') === 'Remote (United States, Canada)');
check('no parentheses is unchanged', shortLocation('Springfield, TN') === 'Springfield, TN');
const job = (title, url) => ({ title, company: 'Arctiq', location: many, posted: '2026-11-19', url, needs: {}, pay: '' });
const out = formatJobs({ jobs: [job('SOC Analyst', 'https://arctiq.bamboohr.com/careers/245'), job('SOC Analyst (CAN)', 'https://arctiq.bamboohr.com/careers/245'), job('NOC Analyst', 'http://x.example/1')], total: 3, counts: ['himalayas 20'] }, {});
check('the same link under two titles is listed once', (out.match(/careers\/245/g) || []).length === 1, out);
check('...and the count says 2', /^2 matching postings/.test(out), out.slice(0, 60));
check('the job line uses the short location', out.includes('and 6 more places') && !out.includes('Antigua and Barbuda, Aruba'));
const hd = (company, title) => ({ title, company, location: 'Remote (United States)', posted: '2026-11-19', url: `https://himalayas.app/${company}`, needs: {}, pay: '' });
const marked = formatJobs({ jobs: [hd('Concept Plus', 'Help Desk Specialist'), hd('Koniag Government Services', 'Help Desk Tier I Support Specialist')], total: 2, counts: [] },
  { tracked: [{ company: 'Concept Plus', title: 'Help Desk Specialist', status: 'filled', at: '2026-10-20T12:00:00Z' }] });
check('a job already in the tracker is marked with its status and date', /Concept Plus \[ALREADY IN YOUR APPLICATION TRACKER: filled 2026-10-20; not a new job\]/.test(marked), marked);
check('a job not in the tracker is not marked', !/Koniag Government Services \[ALREADY/.test(marked));
console.log(failed ? `\n${failed} check(s) failed` : '\nall checks passed');
process.exitCode = failed ? 1 : 0;

