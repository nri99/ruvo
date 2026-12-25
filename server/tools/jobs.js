// Job search, the job hunt and the applications tracker.
// Moved unchanged from tools.js's createToolList (2026-11-20, one area per file); ctx carries the helpers and imports
// these tools share (built in tools.js). Keep each tool's text as it is: its name, description and inputs are what
// the model sees (scripts/tool-list-test.mjs).
import { localDay } from '../localday.js';

export default function jobsTools(ctx) {
  const { STATUSES, agent, applyHint, browserApproval, fillBestJob, fn, formatHunt, formatJobs, formatTracker, fs, guardSite, huntFills, huntJobs, path, readTracker, resolve, resumeText, searchJobs, security, track, trackerFor, webSearch, withProfile } = ctx;
  return {
    // Real job postings with direct links (jobs.js), instead of fighting job-board bot walls.
    job_search: {
      schema: fn('job_search', 'Find real, current job postings with direct application links, in any field (tech, healthcare, trades, retail...): remote jobs (Himalayas, Jobicy, Remotive), local jobs on employers\' hiring sites (Workday, iCIMS, Greenhouse, Lever), and the career boards of many tech and security companies. Much faster and more reliable than browsing Indeed, LinkedIn or Monster, which block automated browsers. Use it first for any job search; give several job titles, comma separated.', {
        query: { type: 'string', description: 'Job titles, comma separated, e.g. "SOC analyst, vulnerability analyst, endpoint engineer" or "registered nurse, RN, charge nurse"' },
        level: { type: 'string', enum: ['entry', 'mid', 'any'], description: 'entry: 0-2 years (no senior, lead, manager or II/III roles); mid: about 2-5 years (II roles fine; no senior, lead, staff, manager); any. Choose from the person\'s years of experience.' },
        location: { type: 'string', description: '"remote", a place ("Columbus OH"), "Columbus OH or remote", or "any"' },
        companies: { type: 'array', items: { type: 'string' }, description: 'Optional extra companies to check (their Greenhouse/Lever board names, e.g. "crowdstrike")' },
        posted_within_days: { type: 'number', description: 'Only postings from the last N days (job alerts: "new jobs from the last 2 days")' },
      }, ['query']),
      async run(args) {
        const opts = { query: args.query, level: ['any', 'mid'].includes(args.level) ? args.level : 'entry', location: args.location || '', companies: args.companies || [], days: Number(args.posted_within_days) || 0, search: (q) => webSearch(q, agent.browser), request: agent.currentRequest?.() || null };
        const tracked = await (await import('../jobhunt.js')).readTracker(trackerFor(agent)).catch(() => []);
        return formatJobs(await searchJobs(opts), { ...opts, tracked }) + applyHint(opts.request);
      },
    },

    // The whole job hunt in one call (jobhunt.js): search every feed, drop dealbreakers, rank by the
    // résumé, find each company's own application page and which questions the saved answers cover,
    // skip what the tracker says is already done. Nothing is filled or sent.
    job_hunt: {
      schema: fn('job_hunt', 'A complete job hunt for the user: searches every job feed and company board, leaves out jobs they can\'t take (clearance, too many years, another country, another language, already applied), ranks the rest by how well they fit the user\'s resume, finds each job\'s own application page, and says which jobs the user\'s saved answers fully cover. Use it when the user wants jobs to apply to, or to apply to many jobs; then fill the READY ones with browser_open + fill_form. Asked to fill in an application (with profile_file), it fills up to 3 supported forms from saved answers; uncovered questions stay empty, PARTLY FILLED is not READY. Never submits. Saves the list to job-hunt.md in the workspace.', {
        fill: { type: 'boolean', description: 'Fill up to 3 supported forms from saved answers; leave uncovered questions empty. Needs profile_file. Never submits.' },
        titles: { type: 'string', description: 'Job titles, comma separated (several related ones), e.g. "help desk, IT support specialist, SOC analyst"' },
        location: { type: 'string', description: '"remote", a place ("Columbus OH"), "Columbus OH or remote", or "any" (default remote)' },
        level: { type: 'string', enum: ['entry', 'mid', 'any'], description: 'From the user\'s years of experience (default entry)' },
        profile_file: { type: 'string', description: 'The user\'s application profile JSON in the workspace (fill_form\'s format: facts, resume_file and answers), used to check each form\'s questions' },
        resume_file: { type: 'string', description: 'The user\'s resume (.docx, .pdf or .txt) in the workspace, for ranking by fit (default: the profile\'s resume_file)' },
        languages: { type: 'array', items: { type: 'string' }, description: 'Languages the user speaks besides English (jobs needing others are left out)' },
        us_citizen: { type: 'boolean', description: 'Only if the user said: false leaves out jobs requiring US citizenship' },
        min_pay: { type: 'number', description: 'Lowest yearly pay the user will take, in dollars (jobs listing less are left out)' },
        posted_within_days: { type: 'number', description: 'Only postings from the last N days (for daily or weekly checks)' },
        limit: { type: 'number', description: 'How many jobs to check in depth (default 30, max 60)' },
        companies: { type: 'string', description: 'Only these employers: "big tech" (Amazon, Google, Microsoft, Nvidia, Salesforce, Stripe, Cloudflare...), or names, comma separated' },
      }, ['titles']),
      async run(args) {
        // A résumé given as profile_file is the résumé: l6-jobs-nurse passed resume.docx there and the hunt
        // failed reading it as JSON (lessons-p4, 2026-11-08).
        if (/\.(docx?|pdf|txt|rtf|odt)$/i.test(String(args.profile_file || ''))) args = { ...args, resume_file: args.resume_file || args.profile_file, profile_file: undefined };
        args = withProfile(args, agent.currentRequest?.(), agent.workspace);
        const readJson = async (p) => { try { return JSON.parse(await fs.readFile(resolve(p), 'utf8')); } catch (e) { throw new Error(`Could not read ${p}: ${e.message}`); } };
        const profile = args.profile_file ? await readJson(args.profile_file) : {};
        const resumePath = args.resume_file || profile.resume_file;
        const resume = resumePath ? await resumeText(resolve(resumePath)) : '';
        const r = await huntJobs({
          titles: args.titles, location: args.location || profile.job_location || 'remote', level: ['mid', 'any'].includes(args.level) ? args.level : 'entry',
          languages: args.languages || profile.languages || [], citizen: typeof args.us_citizen === 'boolean' ? args.us_citizen : typeof profile.us_citizen === 'boolean' ? profile.us_citizen : null,
          min_pay: args.min_pay || profile.min_pay || 0, days: Number(args.posted_within_days) || 0, limit: args.limit, profile, resume, companies: args.companies || '',
          tracker: await readTracker(trackerFor(agent)), search: (q) => webSearch(q, agent.browser), request: agent.currentRequest?.() || null,
        });
        // The agent gets a report that fits what it can see; the file has every job in full.
        const text = formatHunt(r, { queueFile: 'job-hunt.md' });
        const filling=huntFills(args,agent.currentRequest?.())?await fillBestJob(agent,guardSite,r,args):null;
        await fs.writeFile(path.join(agent.workspace, 'job-hunt.md'), `# Job hunt, ${localDay()}\n\n${filling?filling.full+'\n\n---\nThe hunt:\n':''}${formatHunt(r, { queueFile: 'job-hunt.md', full: true })}\n`).catch(() => {});
        // The resume text it ranked by (2026-11-16: job_search read resume.docx itself, the agent never saw it, then
        // claimed the wrong employer and "2.5 years" with nothing behind it; the reviewer flagged both as unsupported).
        const resumeNote = resume ? `\n\nRESUME USED FOR RANKING (${path.basename(String(resumePath))}; base every claim about the user's experience, employers, years and certifications on these lines only):\n${String(resume).replace(/\n{3,}/g, '\n\n').trim().slice(0, 1800)}` : '';
        const out = `${text}${resume ? resumeNote : '\n(No resume given: jobs are not ranked by fit. Pass resume_file.)'}`;
        if (!filling) return out;
        // The filling first: a long hunt list mustn't push its result past what the agent is shown.
        return `${filling.text}\n\n---\nThe hunt:\n${out}`;
      },
      // Filling opens employer pages and attaches the user's files, as fill_form does.
      approval: (args) => (huntFills(withProfile(args, agent.currentRequest?.(), agent.workspace), agent.currentRequest?.()) ? browserApproval('Fill up to 3 applications with your saved answers and files (nothing is sent)') : null),
    },

    job_applications: {
      schema: fn('job_applications', 'The user\'s job application tracker (every form fill_form filled is recorded as "filled"). list: everything so far, by status. update: record a change the user tells you about: they submitted it, got an interview, an offer, a rejection, or want a job skipped. job_hunt never suggests a tracked job again.', {
        action: { type: 'string', enum: ['list', 'update'] },
        company: { type: 'string' },
        title: { type: 'string', description: 'Job title' },
        url: { type: 'string', description: 'The application or posting link' },
        status: { type: 'string', enum: STATUSES },
        note: { type: 'string', description: 'Short note, e.g. "interview Oct 24 10am" or "job is in Australia"' },
      }, ['action']),
      async run(args) {
        if (args.action === 'update') {
          if (!args.status || !(args.company || args.title || args.url)) throw new Error('update needs status and the company and title (or url).');
          const row = await track({ company: args.company || '', title: args.title || '', url: args.url || '', apply: args.url || '', status: args.status, note: args.note || '' }, trackerFor(agent));
          return `Recorded: ${row.company || '?'} - ${row.title || '?'} is now "${row.status}".`;
        }
        return formatTracker(await readTracker(trackerFor(agent)));
      },
    },
  };
}
