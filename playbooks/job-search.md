# Job search
Find jobs that fit a person's résumé, and help them apply: tailored résumé, cover letter, salary, interview prep, tracking. Works for any field.
When: find me jobs, find me a job, job search, jobs i'm qualified for, jobs that fit, jobs that match, jobs near me, job openings, hiring near me, apply for, cover letter for, tailor my resume, interview questions for, application tracker, job alert, salary for

1. Read the résumé (read_document, or search_my_files for "resume" if no path is given). Profile facts are copied, never upgraded: the current title exactly as written (an IT support contractor was once called a "security analyst"), only real certifications as certifications (competitions and awards like NCL or CCDC are not certifications), and a degree marked "expected" or "candidate" is in progress, not held. Write a short profile in update_plan: current and past titles, years of experience (use the dates tool on the job dates), level (entry under 2 years, mid 2-5, senior 5+), top tools and skills, certifications, degrees, city, and remote or not if the person said so.
2. Pick 4-6 job titles that fit the profile: the current title, the next step up the person is ready for, and close neighbors (a SOC analyst also fits "security analyst" and "vulnerability analyst"; an RN also fits "registered nurse" and the specialty). Don't pick titles needing far more experience, a license, a clearance or a degree the résumé doesn't show.
3. Call job_search with those titles, the level from step 1, and location "<city> or remote" unless the person said otherwise.
4. Local jobs outside tech (healthcare, trades, retail, government): also check the 2-3 biggest local employers in that field (web_search "<employer> careers <title>", then fetch_url their careers page).
5. Open the best 5-8 links with fetch_url. Keep a job only if the page shows it is still open and the person meets its must-have requirements. Drop closed postings and ones in the wrong place.
6. Answer with a table: title, company, location, link, why it fits (2-3 résumé matches), and any gap. Include only postings whose link you opened, best fits first.
7. Résumés and cover letters for a posting: use only facts from the résumé (no new years, tools, certifications, degrees or numbers). Use the posting's own words where the résumé backs them up. Fix obvious typos in the original.
8. Salary questions: give a range for that role and place, with sources (the posting, BLS, or salary sites), and say which source each number comes from.
9. Interview prep: questions likely for that posting (technical and behavioral), each with a short answer built from the résumé's real experience.
10. Trackers and alerts: a tracker is a spreadsheet (job, company, link, date applied, status, next step). A job alert is one schedule call: kind "task", when in the user's words ("weekdays at 8am"), and instructions that say to run job_search with the titles, level, location and posted_within_days 2, and list the new postings with links. Don't build scripts or Windows tasks for it.
11. Work efficiently: open each link at most once, and stop once you have enough good matches.

## Learned 2026-11-30
Verify that claimed "ready" jobs actually allow application with existing data by inspecting the specific application form fields, rather than relying on summaries.


1. **Extract Direct Links**: Identify the exact application URL for each candidate job (e.g., Greenhouse, Lever, or company-specific forms).
2. **Inspect Form Fields**: Open the direct application link in a browser or tool. Do not rely on the job description summary; read the actual input fields required (e.g., "Full Name," "Work Eligibility," "LinkedIn URL").
3. **Compare Against Saved Answers**: Check if the user's `application-profile.json` contains values for every mandatory field identified in step 2.
4. **Categorize Accurately**: Classify jobs as "READY" only if all mandatory fields are covered. Mark as "NEEDS ANSWERS" if any field is missing, and list specifically which fields are absent.
5. **Avoid Summary Assumptions**: Never claim a job is "Ready" based solely on the job title or description; always verify the application interface requirements directly.
