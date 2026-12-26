// fill_form must fill only what the user gave it and leave every other question alone.
// Run: node scripts/formfill-test.mjs  (a local test page; no website is visited)
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright';
import { fillForm } from '../server/formfill.js';
import { AgentBrowser } from '../server/browser.js';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-'));
fs.writeFileSync(path.join(dir, 'resume.docx'), 'resume');
fs.writeFileSync(path.join(dir, 'cover.docx'), 'cover');
const frame = `<label for="q1">How did you hear about us?</label><input id="q1">`;
fs.writeFileSync(path.join(dir, 'frame.html'), `<!doctype html><body>${frame}</body>`);
fs.writeFileSync(path.join(dir, 'form.html'), `<!doctype html><body><form>
<label for="fn">First Name *</label><input id="fn" required>
<label for="pn">Preferred First Name</label><input id="pn">
<label for="ln">Last Name *</label><input id="ln" required>
<label for="em">Email *</label><input id="em" type="email" required>
<label for="ph">Phone</label><input id="ph" type="tel">
<label for="co">Country *</label><select id="co" required><option></option><option>Canada</option><option>United States</option></select>
<label for="ci">Location (City) *</label><input id="ci" role="combobox" aria-autocomplete="list">
<ul role="listbox" id="opts"></ul>
<label for="li">LinkedIn Profile</label><input id="li">
<label for="cc">Current Company</label><input id="cc">
<label for="pe">Previous employer</label><input id="pe">
<fieldset><legend>Have you previously worked for Jenzabar? *</legend>
<label><input type="radio" name="prev" value="yes">Yes</label><label><input type="radio" name="prev" value="no">No</label></fieldset>
<fieldset><legend>Are you legally authorized to work in the United States? *</legend>
<label><input type="radio" name="auth" value="yes">Yes</label><label><input type="radio" name="auth" value="no">No</label></fieldset>
<label for="sp">Will you require visa sponsorship?</label><select id="sp"><option></option><option>Yes</option><option>No</option></select>
<label for="sal">Desired salary</label><input id="sal">
<label for="ge">Gender</label><select id="ge"><option></option><option>Male</option><option>Female</option><option>Decline</option></select>
<label><input type="checkbox" id="ag"> I certify the information above is true</label>
<label for="rs">Resume/CV *</label><input id="rs" type="file">
<label for="cl">Cover Letter</label><input id="cl" type="file">
<div id="ups"><div><h4>Resume</h4><div>Drop or select (.doc / .docx / .pdf)<input id="up1" type="file"></div></div>
<div><h4>Cover letter</h4><div>Drop or select (.doc / .docx / .pdf)<input id="up2" type="file"></div></div></div>
<label for="cli">Do you currently work for a Jenzabar client/institution?</label><input id="cli">
<label for="loc">Location textbox</label><input id="loc">
<label for="ref">If other, or referred by current employee, please provide the employee's full name.</label><input id="ref">
<iframe src="frame.html"></iframe>
</form>
<script>
const ci = document.getElementById('ci'), opts = document.getElementById('opts');
ci.addEventListener('input', () => { opts.innerHTML = ci.value ? '<li role="option">Springfield, Tennessee, United States</li><li role="option">Springfield Beach, Tennessee, United States</li>' : ''; });
opts.addEventListener('click', (e) => { ci.value = e.target.textContent; ci.dataset.picked = '1'; opts.innerHTML = ''; });
</script></body>`);

const profile = { school: 'Springfield State University', location: 'Springfield, TN', first_name: 'Alex', last_name: 'Doe', email: 'you@example.com', phone: '555-555-0123', country: 'United States', city: 'Springfield, Tennessee, United States', linkedin: 'https://linkedin.com/in/test-profile', current_company: 'Acme Credit Union', heard_about: 'Job board', resume_file: 'resume.docx', cover_letter_file: 'cover.docx' };
const browser = await chromium.launch();
const page = await browser.newPage();
await page.goto(`file:///${path.join(dir, 'form.html').replace(/\\/g, '/')}`);
await page.waitForTimeout(500);
let failed = 0;
const check = (name, ok, detail = '') => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? ` (${detail})` : ''}`); if (!ok) failed++; };
const val = (sel) => page.locator(sel).inputValue();
const checked = (sel) => page.locator(sel).isChecked();

// 1. Only the profile: every question the user didn't answer stays empty.
const report = await fillForm(page, { profile }, (p) => path.resolve(dir, p));
check('form status preserves required gaps and entered count without claiming submission',report.includes('COUNTS: FIELDS FILLED='+report.match(/^Filled (\d+)/)[1])&&/REQUIRED UNFILLED=[1-9]/.test(report)&&report.includes('NEEDS CHECKING='));
check('first name', (await val('#fn')) === 'Alex');
check('preferred name left empty', (await val('#pn')) === '');
check('last name', (await val('#ln')) === 'Doe');
check('email', (await val('#em')) === 'you@example.com');
check('phone', (await val('#ph')) === '555-555-0123');
check('country picked from the list', (await page.locator('#co').evaluate((s) => s.selectedOptions[0].text)) === 'United States');
check('city picked from its suggestions', (await page.locator('#ci').getAttribute('data-picked')) === '1', await val('#ci'));
check('linkedin', (await val('#li')) === profile.linkedin);
check('current company', (await val('#cc')) === 'Acme Credit Union');
check('previous employer NOT filled', (await val('#pe')) === '');
check('"previously worked for Jenzabar?" NOT answered', !(await checked('input[name=prev][value=yes]')) && !(await checked('input[name=prev][value=no]')));
check('work authorization NOT answered', !(await checked('input[name=auth][value=yes]')) && !(await checked('input[name=auth][value=no]')));
check('sponsorship NOT answered', (await val('#sp')) === '');
check('salary NOT filled', (await val('#sal')) === '');
check('gender NOT answered', (await val('#ge')) === '');
check('certify checkbox NOT checked', !(await checked('#ag')));
check('resume attached', (await page.locator('#rs').evaluate((e) => e.files[0]?.name)) === 'resume.docx');
check('cover letter attached', (await page.locator('#cl').evaluate((e) => e.files[0]?.name)) === 'cover.docx');
check('Aerwave-style boxes: nothing extra once both files are attached', (await page.locator('#up1').evaluate((e) => e.files.length)) === 0 && (await page.locator('#up2').evaluate((e) => e.files.length)) === 0);
check('"work for a Jenzabar client/institution?" NOT filled with the school', (await val('#cli')) === '');
check('location', (await val('#loc')) === 'Springfield, TN');
check('"referred by an employee" NOT filled', (await val('#ref')) === '');
check('field inside a frame filled', (await page.frames()[1].locator('#q1').inputValue()) === 'Job board');
check('report lists the unanswered required questions', /previously worked for Jenzabar\? \*.*\(required\)/s.test(report) && /authorized to work/i.test(report));

// 2. The user's own answers fill exactly those questions.
await fillForm(page, { profile: {}, answers: [{ question: 'previously worked for', answer: 'No' }, { question: 'authorized to work', answer: 'Yes' }, { question: 'sponsorship', answer: 'No' }] });
check('user answer: not a former employee', await checked('input[name=prev][value=no]'));
check('user answer: authorized', await checked('input[name=auth][value=yes]'));
check('user answer: no sponsorship', (await page.locator('#sp').evaluate((s) => s.selectedOptions[0].text)) === 'No');

// 2b. Answers with alternative wordings, matched as whole words.
await page.setContent(`<label for="d">Disability status</label><select id="d"><option></option><option>I do not want to answer</option><option>Yes, I have a disability</option><option>No, I do not have a disability and have not had one in the past</option></select>
<label for="v">Veteran status</label><select id="v"><option></option><option>I identify as a protected veteran</option><option>I am not a protected veteran</option><option>I don't wish to answer</option></select>
<fieldset><legend>Are you a veteran?</legend><label><input type="radio" name="vv" value="y">Yes</label><label><input type="radio" name="vv" value="n">No</label></fieldset>
<label for="o">Disability</label><select id="o"><option></option><option>I do not wish to say</option><option>Yes</option></select>`);
await fillForm(page, { answers: [{ question: '/veteran/', answer: 'I am not a protected veteran||No' }, { question: '/disabilit/', answer: 'No, I do not have a disability||No' }] });
check('disability: the "No, I do not have" option', (await page.locator('#d').evaluate((s) => s.selectedOptions[0].text)).startsWith('No, I do not'));
check('veteran: "I am not a protected veteran"', (await page.locator('#v').evaluate((s) => s.selectedOptions[0].text)) === 'I am not a protected veteran');
check('veteran yes/no radio: No (second wording)', await page.locator('input[name=vv][value=n]').isChecked());
check('"No" does not pick "I do not wish to say"', (await page.locator('#o').evaluate((s) => s.selectedOptions[0].text)) === '');
// apply-5: a salary box asking per hour is left, and flagged, when the saved answer is per year.
await page.setContent('<label for="s">Please provide your salary expectations. Don\'t say negotiable, please enter a $ range (per hour).*</label><input id="s" required>');
const pay = await fillForm(page, { answers: [{ question: '/salary|compensation/', answer: '$50,000 - $60,000 per year' }] });
check('pay: per-hour box not filled with a yearly answer, and flagged', (await page.inputValue('#s')) === '' && /Needs checking[\s\S]*asks for an hourly amount, but the user's answer is "\$50,000 - \$60,000 per year"/.test(pay), pay);
// apply-5's Lever form: "Full name ✱", questions in a block above a "Type your response" box, and a
// degree dropdown with no label of its own.
await page.setContent(`<ul>
<li><label><div class="application-label">Full name<span class="required">✱</span></div><div class="application-field"><input name="name" type="text" required></div></label></li>
<li class="application-question"><div class="application-label"><div class="text">Are you willing to relocate?<span class="required">✱</span></div></div><div class="application-field"><input id="rel" type="text" placeholder="Type your response" required></div></li>
<li class="application-question"><div class="application-label"><div class="text">Highest level of education<span class="required">✱</span></div></div><div class="application-field"><select id="edu" required><option>Select...</option><option>High School</option><option>Bachelor's Degree</option></select></div></li>
</ul>`);
const lever = await fillForm(page, { profile: { full_name: 'Test Applicant', degree: 'Bachelor\'s Degree' }, answers: [{ question: '/relocat/', answer: 'No' }, { question: '/high school|\\bged\\b/', answer: 'Yes' }] });
check('lever: "Full name ✱" gets the full name', (await page.inputValue('input[name=name]')) === 'Test Applicant', lever);
check('lever: a "Type your response" box is labeled by the question above it', (await page.inputValue('#rel')) === 'No', lever);
check('lever: an unlabeled dropdown is its question, not its options: the degree, not "Yes" from the high-school answer', (await page.locator('#edu').evaluate((s) => s.selectedOptions[0].text)) === 'Bachelor\'s Degree' && !/"Yes" isn't one of its options/.test(lever), lever);
// apply-9's RFA form: only optional questions left is said in so many words, and it's ready to send;
// a required one left keeps the old wording and stops it.
{
  const { notReadyToSubmit } = await import('../server/formfill.js');
  await page.setContent('<label for="fn">Full name *</label><input id="fn" required><label for="co">Current company</label><input id="co"><label for="li">LinkedIn URL</label><input id="li">');
  const optional = await fillForm(page, { profile: { full_name: 'Test Applicant' } });
  check('left: only optional ones are said to be optional, and it\'s ready to send', /Not filled, all optional \(2\)/.test(optional) && !/ask the user/.test(optional) && notReadyToSubmit(optional) === '', optional);
  await page.setContent('<label for="fn">Full name *</label><input id="fn" required><label for="sh">Can you work nights? *</label><input id="sh" required><label for="co">Current company</label><input id="co">');
  const required = await fillForm(page, { profile: { full_name: 'Test Applicant' } });
  check('left: a required one keeps "ask the user" and stops it', /Not filled: nothing in the user's saved answers/.test(required) && /nights/.test(notReadyToSubmit(required)), required);
}

// 3. Upload boxes labeled only "Drop or select", under one container naming both files (Aerwave).
await page.setContent('<div><div><h4>Résumé</h4><div>Drop or select (.doc / .docx / .pdf)<input id="u1" type="file"></div></div><div><h4>Cover letter</h4><div>Drop or select (.doc / .docx / .pdf)<input id="u2" type="file"></div></div></div>');
await fillForm(page, { profile: { resume_file: 'resume.docx', cover_letter_file: 'cover.docx' } }, (p) => path.resolve(dir, p));
check('unlabeled box under "Resume" gets the resume', (await page.locator('#u1').evaluate((e) => e.files[0]?.name)) === 'resume.docx');
check('unlabeled box under "Cover letter" gets the cover letter', (await page.locator('#u2').evaluate((e) => e.files[0]?.name)) === 'cover.docx');

// 3a. Ashby: an "Autofill from resume" box above the required Resume box (Vultr's form, apply-n3,
// 2026-11-06): the résumé goes in the Resume box; with no other résumé box the autofill box gets it.
await page.setContent('<div><label for="af">Autofill from resume</label><p>Upload your resume here to autofill key application fields.</p><input id="af" type="file"></div><div><label for="rz">Resume*</label><input id="rz" type="file" required></div>');
const ashby = await fillForm(page, { profile: { resume_file: 'resume.docx' } }, (p) => path.resolve(dir, p));
check('Ashby: the résumé goes in the Resume box, not the autofill box', (await page.locator('#rz').evaluate((e) => e.files[0]?.name)) === 'resume.docx' && !(await page.locator('#af').evaluate((e) => e.files.length)), ashby.slice(0, 200));
await page.setContent('<div><label for="af">Autofill from resume</label><input id="af" type="file"></div>');
await fillForm(page, { profile: { resume_file: 'resume.docx' } }, (p) => path.resolve(dir, p));
check('Ashby: an autofill box that is the only résumé box still gets it', (await page.locator('#af').evaluate((e) => e.files[0]?.name)) === 'resume.docx');

// 3b. browser_upload with field "cover letter" on that page, with the résumé already attached: the
// cover-letter box, not the résumé box (Aerwave, 2026-10-19).
await page.setContent('<div><div><h4>Résumé</h4><div>Drop or select (.doc / .docx / .pdf)<input id="u1" type="file"><span>Alex_Doe_Resume.docx uploaded</span></div></div><div><h4>Cover letter</h4><div>Drop or select (.doc / .docx / .pdf)<input id="u2" type="file"></div></div></div>');
const fakeBrowser = Object.assign(Object.create(AgentBrowser.prototype), { waitForUser: async () => {}, getPage: async () => page, settle: async () => {}, snapshot: async () => '' });
await AgentBrowser.prototype.upload.call(fakeBrowser, path.join(dir, 'cover.docx'), 'cover letter');
await AgentBrowser.prototype.upload.call(fakeBrowser, path.join(dir, 'resume.docx'), 'résumé');
check('browser_upload: cover letter into the cover-letter box', (await page.locator('#u2').evaluate((e) => e.files[0]?.name)) === 'cover.docx');
check('browser_upload: résumé into the résumé box', (await page.locator('#u1').evaluate((e) => e.files[0]?.name)) === 'resume.docx');

// 4. Greenhouse-style comboboxes next to an open phone country list: "No" must pick this field's own
// "No", never "Lebanon +961"; with no matching choice the typed text is cleared.
await page.setContent(`<ul role="listbox" id="cc"><li role="option">Lebanon+961</li><li role="option">Norway+47</li><li role="option">United States+1</li></ul>
<label for="sp">Will you require sponsorship for employment visa status?*</label><input id="sp" role="combobox" aria-controls="sp-list"><div id="sp-list"></div>
<label for="src">What is the source of your right to work?*</label><input id="src" role="combobox" aria-controls="src-list"><div id="src-list"></div>
<script>
for (const [id, opts] of [['sp', ['Yes', 'No']], ['src', ['Citizen', 'Permanent resident', 'Work visa']]]) {
  const el = document.getElementById(id), list = document.getElementById(id + '-list');
  el.addEventListener('input', () => { list.innerHTML = opts.map((o) => '<div role="option">' + o + '</div>').join(''); });
  list.addEventListener('click', (e) => { el.dataset.picked = e.target.textContent; list.innerHTML = ''; });
}
</script>`);
const r4 = await fillForm(page, { answers: [{ question: 'sponsorship', answer: 'No' }, { question: 'right to work', answer: 'Yes' }] });
check('sponsorship combobox: its own "No"', (await page.locator('#sp').getAttribute('data-picked')) === 'No', r4);
check('no answer picked from the phone country list', !/Lebanon|Norway/.test(r4));
check('unmatched combobox left empty and reported', (await val('#src')) === '' && !(await page.locator('#src').getAttribute('data-picked')) && r4.includes('none of its choices matched "Yes" (Citizen / Permanent resident / Work visa); ask the user which choice fits') && !/pick one yourself/.test(r4), r4);

// 4.5 A question asking for writing doesn't take a one-word saved answer (apply-p4's j-sysadmin: "Please
// summarize your experience with Azure, IIS, SQL Server and PowerShell. Include years..." got "2").
await page.setContent('<label for="sum">Please summarize your experience with Microsoft Azure, IIS, SQL Server, and PowerShell. Include years of experience with each technology. *</label><textarea id="sum" required></textarea><label for="yrs">How many years of IT experience do you have? *</label><input id="yrs" required>');
const years = [{ question: '/years of (it |technical )?experience|how many years/', answer: '2' }];
const r45 = await fillForm(page, { answers: years });
check('a "summarize your experience" box stays empty; a "how many years" box gets 2', (await page.inputValue('#sum')) === '' && (await page.inputValue('#yrs')) === '2', r45);
// 2026-11-08: a genuine short answer to this exact question is still usable; broad matches stay guarded.
await page.setContent('<label for="leaving">Why are you leaving your current role? *</label><textarea id="leaving" required></textarea><label for="explain">Please explain your reason for leaving *</label><textarea id="explain" required></textarea>');
const leavingAnswers = [{ question: 'leaving', answer: 'Career growth' }, { question: 'WHY ARE YOU LEAVING YOUR CURRENT ROLE?', answer: 'Company downsizing' }];
const r46 = await fillForm(page, { answers: leavingAnswers });
check('an exact saved written answer is kept even when short, after a broad match is skipped', (await page.inputValue('#leaving')) === 'Company downsizing', r46);
check('a broad short answer still does not fill a different writing prompt', (await page.inputValue('#explain')) === '', r46);
const { plannedValue: writtenPlan } = await import('../server/formfill.js');
check('coverage planning accepts the same exact short answer', writtenPlan('Why are you leaving your current role? *', {}, leavingAnswers) === 'Company downsizing');
check('a short regex match still needs the writing guard', writtenPlan('Why are you leaving your current role?', {}, [{ question: '/Why are you leaving/', answer: 'Company downsizing' }]) === null);
// "Source" on a form is where you heard of the job; "open-source work" is not (2026-12-26: an account of one's projects got "LinkedIn").
{ const { plannedValue: planned } = await import('../server/formfill.js'), me = { heard_about: 'LinkedIn' };
  check('"open-source" is no question about where you heard of the job', planned('Tell us about two projects you are proud of, such as open-source work.', me, []) === null && planned('Do you write source code?', me, []) === null && planned('Source', me, []) === 'LinkedIn'); }
// 4a. A country list in its own words: "United States" picks "USA" (OneImaging on Greenhouse, apply-p2's
// j-sysadmin, 2026-11-07), and the user's country as a native select's answer works the same way. An answer
// naming no country, or a list where two choices name it, picks nothing.
await page.setContent(`<label for="wc">What country do you live in and work from?*</label><input id="wc" role="combobox" aria-controls="wc-list"><div id="wc-list"></div>
<label for="ns">Country of residence</label><select id="ns"><option></option><option>Mexico</option><option>U.S.A.</option><option>Canada</option></select>
<label for="two">Where are you based?</label><select id="two"><option></option><option>USA (East)</option><option>USA (West)</option></select>
<script>
const wc = document.getElementById('wc'), wl = document.getElementById('wc-list');
const all = ['USA', 'Mexico', 'Canada', 'Philippines', 'India', 'EU (any)', 'Turkey', 'Other'];
wc.addEventListener('click', () => { wl.innerHTML = all.map((o) => '<div role="option">' + o + '</div>').join(''); });
wc.addEventListener('input', () => { wl.innerHTML = all.filter((o) => o.toLowerCase().startsWith(wc.value.toLowerCase())).map((o) => '<div role="option">' + o + '</div>').join(''); });
wl.addEventListener('click', (e) => { wc.dataset.picked = e.target.textContent; wl.innerHTML = ''; });
</script>`);
const r4a = await fillForm(page, { answers: [{ question: 'What country do you live in and work from?', answer: 'United States' }, { question: 'Country of residence', answer: 'United States' }, { question: 'Where are you based?', answer: 'United States' }] });
check('country list: "United States" picks "USA"', (await page.locator('#wc').getAttribute('data-picked')) === 'USA', r4a);
check('native country select: "United States" picks "U.S.A."', (await val('#ns')) === 'U.S.A.', r4a);
check('two choices naming the country: neither is picked', (await val('#two')) === '' && /Where are you based\?[^\n]*isn't one of its options/.test(r4a), r4a);

// 4b. A list covered by something else (a sticky bar): the plain click times out, the option is still
// picked (apply-n2's Greenhouse demographics went to Needs checking, 2026-11-06).
await page.setContent(`<div style="height:40px"></div>
<label for="g">Gender</label><input id="g" role="combobox" aria-controls="g-list"><div id="g-list"></div>
<div style="position:fixed;inset:0;z-index:9;background:transparent"></div>
<script>
const g = document.getElementById('g'), gl = document.getElementById('g-list');
g.addEventListener('input', () => { gl.innerHTML = '<div role="option">Male</div><div role="option">Female</div><div role="option">Decline to self-identify</div>'; });
gl.addEventListener('click', (e) => { g.dataset.picked = e.target.textContent; gl.innerHTML = ''; });
</script>`);
const r4b = await fillForm(page, { answers: [{ question: 'gender', answer: 'Decline to self-identify' }] });
check('covered list: the option is still picked', (await page.locator('#g').getAttribute('data-picked')) === 'Decline to self-identify' && !/could not fill|Needs checking/.test(r4b), r4b);

// 5. Breezy's repeated work-history rows get the employer once; a plain City box gets the city only.
await page.setContent(`<label for="c1">Company</label><input id="c1"><label for="c2">Company</label><input id="c2"><label for="c3">Company</label><input id="c3">
<label for="city">City *</label><input id="city"><label for="st">State</label><input id="st">`);
await fillForm(page, { profile: { current_company: 'Acme Credit Union', city: 'Springfield, Tennessee, United States' } });
check('employer in the first row only', (await val('#c1')) === 'Acme Credit Union' && (await val('#c2')) === '' && (await val('#c3')) === '');
check('plain City box: "Springfield"', (await val('#city')) === 'Springfield');

// 6. The user's saved answers: no salary in an hourly-rate or current-salary question, no "Yes" for
// "the source of your right to work".
// Synthetic saved-answer fixture; never depend on a personal Documents file.
const saved={country:'United States',answers:[{question:'What are your desired salary expectations?',answer:'70000'},{question:'Are you legally authorized to work in the United States?',answer:'Yes'}]};
if (saved.answers) {
  const { plannedValue } = await import('../server/formfill.js');
  const plan = (l) => plannedValue(l, saved, saved.answers);
  // The profile's own salary number, whatever it is now (the user raised it to 65000 on 2026-11-05).
  const salaryAnswer = saved.answers.find((a) => /salary/.test(a.question) && /^\d{4,6}$/.test(a.answer))?.answer;
  check('desired salary: the profile\'s number', !!salaryAnswer && plan('What are your desired salary expectations?') === salaryAnswer, plan('What are your desired salary expectations?'));
  check('hourly-rate question left for the user', plan('This role is paid at an hourly rate; what hourly rate of compensation are you expecting? Compensation expectations') == null);
  check('current salary left for the user', plan('What is your current salary and desired compensation?') == null);
  check('"source of your right to work" left for the user', plan('What is the source of your right to work where this role is listed?') == null);
  check('work authorization: Yes', plan('Are you legally authorized to work in the United States?') === 'Yes');
}

// A broken /regex/ answer matches nothing, and a field that changes what was typed is reported, while a
// phone the site reformats is fine. Planted bugs in both went unnoticed (mutate.mjs, 2026-10-31).
{
  const p2 = await browser.newPage();
  await p2.setContent(`<form><label for="sp">Will you require sponsorship?</label><input id="sp">
<label for="ci">City</label><input id="ci" maxlength="5">
<label for="ph">Phone</label><input id="ph" type="tel"></form>
<script>document.getElementById('ph').addEventListener('input', (e) => { const d = e.target.value.replace(/\\D/g, ''); if (d.length === 10) e.target.value = '(' + d.slice(0, 3) + ') ' + d.slice(3, 6) + '-' + d.slice(6); });</script>`);
  await fillForm(p2, { answers: [{ question: '/([/', answer: 'Broken' }] });
  check('a /regex/ answer that isn\'t valid fills nothing', (await p2.locator('#sp').inputValue()) === '');
  await fillForm(p2, { answers: [{ question: '/SPONSOR/', answer: 'No' }] });
  check('a /regex/ answer matches without caring about case', (await p2.locator('#sp').inputValue()) === 'No');
  const cut = await fillForm(p2, { profile: { city: 'Springfield' } });
  check('a field that cut what was typed is reported', /City: typed "Springfield" but the field shows "Sprin"/.test(cut), cut.slice(0, 160));
  const phone = await fillForm(p2, { profile: { phone: '615-555-0142' } });
  check('a phone the site reformats counts as filled', /Phone: 615-555-0142/.test(phone) && !/Needs checking/.test(phone), phone.slice(0, 160));
  await p2.setContent(`<form><label for="sa">Desired salary</label><input id="sa" maxlength="3">
<label><input type="checkbox" id="tx" checked>Text me about openings</label>
<label><input type="checkbox" id="ag">I agree to the privacy notice</label></form>`);
  const salary = await fillForm(p2, { answers: [{ question: 'Desired salary', answer: '50000' }] });
  check('a number the field cut ("500" for 50000) is reported, not taken as reformatted', /typed "50000" but the field shows "500"/.test(salary), salary.slice(0, 160));
  await fillForm(p2, { answers: [{ question: 'Text me', answer: 'No' }, { question: 'privacy notice', answer: 'Yes' }] });
  check('checkboxes: "No" unticks, "Yes" ticks', !(await p2.locator('#tx').isChecked()) && await p2.locator('#ag').isChecked());
  const { submitApplication } = await import('../server/formfill.js');
  const noButton = await submitApplication(p2);
  check('submitting a form with no submit button says so, and nothing is sent', noButton.note === 'no submit button found' && noButton.sent === false);
  await p2.close();
}

// apply-6 (2026-11-01): a searchable dropdown whose only nearby text is its own "Select..." takes the
// question above it, and "Decline to self-identify" picks the one choice that declines.
{
  const p3 = await browser.newPage();
  await p3.setContent(`<div><label>Will you now or in the future require visa sponsorship? *</label><div><div>Select...</div><div><input id="vs" aria-required="true"></div></div></div>
<label for="gi">How would you describe your gender identity?</label><select id="gi"><option></option><option>Man</option><option>Woman</option><option>I prefer not to answer</option></select>
<label for="tr">Do you identify as transgender?</label><select id="tr"><option></option><option>Yes</option><option>No</option></select>`);
  const r = await fillForm(p3, { answers: [{ question: '/sponsor|visa/', answer: 'No' }, { question: '/gender|transgender/', answer: 'Decline to self-identify' }] });
  check('"Select..." isn\'t the question: the label above it is', await p3.locator('#vs').inputValue() === 'No' && !/Select\.\.\./.test(r), r.slice(0, 200));
  check('declining picks the one choice that declines', await p3.locator('#gi').inputValue() === 'I prefer not to answer');
  check('no declining choice: left for the user, not guessed', await p3.locator('#tr').inputValue() === '');
  await p3.close();
}
// apply-8's Greenhouse forms (2026-11-01): a required preferred first name and the certifications the
// résumé names; a user's own answers win, and a résumé naming none leaves the box.
{
  const p4 = await browser.newPage();
  const form = `<label for="pf">Preferred First Name*</label><input id="pf" required>
    <label for="ce">What professional certifications do you currently hold? *</label><input id="ce" required>`;
  fs.writeFileSync(path.join(dir, 'cv.txt'), 'Test Applicant\nIT Support Technician (2024-present).\nCompTIA Security+. CCNA. B.S. Information Technology.\n');
  fs.writeFileSync(path.join(dir, 'cv2.txt'), 'Test Applicant\nIT Support Technician.\n');
  const at = (p) => path.resolve(dir, p);
  await p4.setContent(form);
  await fillForm(p4, { profile: { first_name: 'Test', resume_file: 'cv.txt' } }, at);
  check('required preferred first name: the first name', await p4.locator('#pf').inputValue() === 'Test');
  check('certifications: the ones the résumé names', await p4.locator('#ce').inputValue() === 'CompTIA Security+, CCNA');
  await p4.setContent(form);
  await fillForm(p4, { profile: { first_name: 'Test', preferred_name: 'Tess', resume_file: 'cv.txt' }, answers: [{ question: '/certif/', answer: 'None yet' }] }, at);
  check('a given preferred name and certification answer win', await p4.locator('#pf').inputValue() === 'Tess' && await p4.locator('#ce').inputValue() === 'None yet');
  await p4.setContent(form);
  await fillForm(p4, { profile: { first_name: 'Test', resume_file: 'cv2.txt' } }, at);
  check('a résumé with no certifications leaves the box', await p4.locator('#ce').inputValue() === '');
  await p4.close();
}

// A box named only by aria-label, and checkboxes from yes/no answers (planted bugs went unnoticed,
// mutate.mjs 2026-11-01).
{
  const p5 = await browser.newPage();
  await p5.setContent(`<input id="ln" aria-label="LinkedIn profile"><label><input type="checkbox" id="tx"> Text me about this job</label>
    <label><input type="checkbox" id="tm" checked> I agree to the terms</label><label><input type="checkbox" id="nl" checked> Send me the newsletter</label>`);
  await fillForm(p5, { profile: { linkedin: 'https://linkedin.com/in/test' }, answers: [{ question: 'text me', answer: 'agree' }, { question: 'terms', answer: 'yes' }, { question: 'newsletter', answer: 'No' }] });
  check('aria-label: the box is filled by its label', await p5.locator('#ln').inputValue() === 'https://linkedin.com/in/test');
  check('checkboxes: "agree" and "yes" check, "No" unchecks', await p5.locator('#tx').isChecked() && await p5.locator('#tm').isChecked() && !(await p5.locator('#nl').isChecked()));
  await p5.close();
}

// apply-9's Workleap form: "How did you first hear about Workleap?" is the heard-about question too.
{
  const { plannedValue } = await import('../server/formfill.js');
  const p = { heard_about: 'Job board' };
  check('heard about: "first hear" and "where did you first see" get it; "hear back" doesn\'t', plannedValue('How did you first hear about Workleap?*', p) === 'Job board' && plannedValue('Where did you first see this job?', p) === 'Job board' && plannedValue('Did you hear back from us?', p) == null);
}
// apply-23's SpaceX form: "GPA (Graduate)*" got the graduation year "2025".
{
  const { plannedValue } = await import('../server/formfill.js');
  const p = { graduation: '2025' };
  check('graduation: the year fills "Graduation Year" and "Graduation Date", never "GPA (Graduate)"',
    plannedValue('Graduation Year*', p) === '2025' && plannedValue('Graduation Date', p) === '2025'
    && plannedValue('GPA (Graduate)*', p) == null && plannedValue('Graduate Degree Program', p) == null);
}

// apply-10: "Do you have a legal right to work in Canada?" took the saved country-less "right to work:
// Yes" of a user in the United States. Another country's question is left; the user's own still fills.
{
  const { plannedValue, backedAnswer } = await import('../server/formfill.js');
  const p = { country: 'United States', answers: [{ question: '/authori[sz]ed to work|eligible to work|right to work/', answer: 'Yes' }, { question: '/sponsor|visa/', answer: 'No' }, { question: 'Are you based in Canada', answer: 'No' }] };
  const plan = (l) => plannedValue(l, p, p.answers);
  check('country: right to work in Canada is left for a US user', plan('Do you have a legal right to work in Canada if hired by Greenhouse?*') == null && plan('Will you require visa sponsorship to work in the United Kingdom?') == null);
  check('country: the user\'s own country, or none named, still fills', plan('Are you legally authorized to work in the United States?*') === 'Yes' && plan('Are you authorized to work in the U.S.?') === 'Yes' && plan('Are you legally eligible to work?') === 'Yes' && plan('Will you require sponsorship to work for us?') === 'No');
  check('country: a saved answer naming that country fills it', plan('Are you based in Canada?') === 'No');
  check('country: "Canada or the US" is the user\'s too', plan('Are you authorized to work in Canada or the USA?') === 'Yes');
  check('country: the agent\'s "Yes" to Canada isn\'t backed by a US user\'s answer', !backedAnswer('Do you have a legal right to work in Canada?', 'Yes', p.answers, 'apply for me', 'United States') && backedAnswer('Are you authorized to work in the US?', 'Yes', p.answers, 'apply for me', 'United States'));
}

// A yes/no the agent adds is the user's only for a question they answered (backedAnswer): apply-9's
// agent said "Yes" to a 9:30AM - 6:30PM PHT shift on its own (2026-11-01).
{
  const { backedAnswer } = await import('../server/formfill.js');
  const saved = [{ question: '/authori[sz]ed to work|eligible to work/', answer: 'Yes' }, { question: '/sponsor|visa/', answer: 'No' }];
  check('yes/no: "Yes" to a shift question nobody answered isn\'t the user\'s', !backedAnswer('SHIFT', 'Yes', saved, 'Find one remote SOC job and fill it in') && !backedAnswer('Please confirm you are able to work this shift: 9:30AM - 6:30PM PHT', 'Yes', saved, 'apply for me'));
  check('yes/no: a saved answer\'s question with its own answer is', backedAnswer('Are you authorized to work in the US?', 'Yes', saved) && backedAnswer('/sponsor|visa/', 'No', saved));
  check('yes/no: the opposite of the saved answer isn\'t', !backedAnswer('Will you require sponsorship?', 'Yes', saved));
  check('yes/no: the user naming the subject in chat is enough; other answers are checked elsewhere', backedAnswer('Can you work night shifts?', 'Yes', saved, 'I can work night shifts, yes') && backedAnswer('Current location', 'Springfield, TN', saved));
}

// Questions in fieldsets, as many ATS forms write them: a radio group whose question is the legend
// (each option in its own wrapper with its own label), a box named only by its placeholder under a
// section title, and a checkbox with no label of its own under a legend.
{
  const p6 = await browser.newPage();
  await p6.setContent(`<form>
    <fieldset><legend>Are you willing to work rotating night shifts?</legend>
      <div class="opt"><label><input type="radio" name="nights" value="yes"> Yes</label></div>
      <div class="opt"><label><input type="radio" name="nights" value="no"> No</label></div></fieldset>
    <fieldset><legend>Contact details</legend><input id="em6" type="text" placeholder="Email address"></fieldset>
    <fieldset><legend>Do you have a valid driver's license?</legend><input type="checkbox" id="dl"></fieldset>
  </form>`);
  await fillForm(p6, { profile: { email: 'applicant@example.com' }, answers: [{ question: 'Are you willing to work rotating night shifts?', answer: 'No' }, { question: 'Do you have a valid driver\'s license?', answer: 'Yes' }] });
  check('fieldset: a radio group\'s question is its legend, not its first option', await p6.locator('input[name=nights][value=no]').isChecked() && !(await p6.locator('input[name=nights][value=yes]').isChecked()));
  check('fieldset: a box named only by its placeholder is filled by it, not by the section title', await p6.locator('#em6').inputValue() === 'applicant@example.com');
  check('fieldset: a checkbox with no label of its own takes the legend\'s question', await p6.locator('#dl').isChecked());
  await p6.close();
}

// A real hunt, 2026-11-10 (the shapes of its two forms; the questions are made up).
{
  const { noApplicantFields } = await import('../server/formfill.js');
  const p7 = await browser.newPage();
  // Choices under a question block, each choice with its own label; the second group also sits inside
  // an outer label, as some of these forms write it.
  await p7.setContent(`<form><ul>
    <li class="application-question"><label><div class="application-label"><div class="text">Full name<span class="required">✱</span></div></div><div class="application-field"><input name="name" type="text" required></div></label></li>
    <li class="application-question custom-question"><div class="application-label"><div class="text">Have you used a ticketing system at work?<span class="required">✱</span></div></div>
      <div class="application-field"><ul data-qa="multiple-choice"><li><label><input type="radio" name="q1" value="Yes" required><span class="application-answer-alternative">Yes</span></label></li><li><label><input type="radio" name="q1" value="No"><span class="application-answer-alternative">No</span></label></li></ul></div></li>
    <li class="application-question custom-question"><label><div class="application-label"><div class="text">Can you start within a month?<span class="required">✱</span></div></div>
      <div class="application-field"><ul data-qa="multiple-choice"><li><label><input type="radio" name="q2" value="Yes" required><span class="application-answer-alternative">Yes</span></label></li><li><label><input type="radio" name="q2" value="No"><span class="application-answer-alternative">No</span></label></li></ul></div></label></li>
    <li class="application-question custom-question"><div class="application-label"><div class="text">How soon could you begin?<span class="required">✱</span></div></div>
      <div class="application-field"><ul data-qa="multiple-choice"><li><label><input type="radio" name="q3" value="a" required><span class="application-answer-alternative">0 to 1 month</span></label></li><li><label><input type="radio" name="q3" value="b"><span class="application-answer-alternative">2 months</span></label></li></ul></div></li>
  </ul></form>`);
  const r7 = await fillForm(p7, { profile: { full_name: 'Test Applicant' }, answers: [{ question: 'Can you start within a month?', answer: 'Yes' }] });
  check('choices under a question block: an unanswered group is listed by its question, with its choices', /- Have you used a ticketing system at work\?\s?\* \(required\) \[options: Yes \/ No\]/.test(r7) && /- How soon could you begin\?\s?\* \(required\) \[options: 0 to 1 month \/ 2 months\]/.test(r7), r7);
  check('choices under a question block: no group is listed by its first choice', !/^- (Yes|0 to 1 month)\b/m.test(r7), r7);
  check('choices under a question block: the answered group gets the user\'s answer and the others stay empty', await p7.locator('input[name=q2][value=Yes]').isChecked() && !(await p7.locator('input[name=q1]:checked').count()) && !(await p7.locator('input[name=q3]:checked').count()), r7);
  check('choices under a question block: a form with a name field is an application form', !noApplicantFields(r7));

  // A dropdown with a label and the same aria-label, an unseen required stand-in beside it, and
  // choices that only exist once it is opened.
  await p7.setContent(`<form>
   <div class="field"><label id="fn-l" for="fn">First Name*</label><input id="fn" aria-label="First Name" required></div>
   <div class="select"><label id="bg-l" for="bg">Which team do you prefer? (Mark all that apply)*</label>
     <div class="shell" style="position:relative"><div class="control"><input id="bg" role="combobox" aria-labelledby="bg-l" aria-controls="bg-list"></div>
     <input tabindex="-1" aria-hidden="true" required value="" style="opacity:0;position:absolute;width:100%;bottom:0;left:0;pointer-events:none"></div><div id="bg-list"></div></div>
   <div class="select"><label id="gi-l" for="gi">How would you describe your gender identity?</label>
     <div class="shell" style="position:relative"><div class="control"><input id="gi" role="combobox" aria-labelledby="gi-l" aria-controls="gi-list"></div>
     <input tabindex="-1" aria-hidden="true" required value="" style="opacity:0;position:absolute;width:100%;bottom:0;left:0;pointer-events:none"></div><div id="gi-list"></div></div>
   <label for="g2">Gender (optional)</label><select id="g2"><option></option><option>Woman</option><option>Non-binary</option></select>
  </form>
  <script>
   for (const [id, opts] of [['bg', ['Day team', 'Night team', 'No preference']], ['gi', ['Man', 'Non-Binary', 'Woman', 'I prefer not to say']]]) {
     const input = document.getElementById(id), list = document.getElementById(id + '-list');
     input.addEventListener('click', () => { list.innerHTML = opts.map((o) => '<div role="option">' + o + '</div>').join(''); });
     input.addEventListener('keydown', (e) => { if (e.key === 'Escape') list.innerHTML = ''; });
     list.addEventListener('click', (e) => { input.dataset.picked = e.target.textContent; list.innerHTML = ''; });
   }
  </script>`);
  const r8 = await fillForm(p7, { profile: { first_name: 'Test' }, answers: [{ question: 'gender', answer: 'Male' }] });
  check('a label and aria-label saying the same thing are one label', /^- First Name\*: Test$/m.test(r8), r8);
  check('an unseen required stand-in is not a second field: the question is listed once, as required', (r8.match(/Which team do you prefer/g) || []).length === 1 && /REQUIRED UNFILLED=1;/.test(r8), r8);
  check('a required dropdown nothing answers is listed with its choices, and none is picked', /- Which team do you prefer\? \(Mark all that apply\)\* \(required\) \[options: Day team \/ Night team \/ No preference\]/.test(r8) && !(await p7.locator('#bg').evaluate((el) => el.dataset.picked || '')) && !(await p7.locator('#bg-list [role=option]').count()), r8);
  check('the saved "Male" picks the choice worded "Man"', (await p7.locator('#gi').evaluate((el) => el.dataset.picked || '')) === 'Man' && /gender identity\?: Man \(picked from its list\)/.test(r8), r8);
  check('control: with no choice in that wording, "Male" picks nothing and is reported', (await p7.locator('#g2').inputValue()) === '' && /Gender \(optional\): "Male" isn't one of its options/.test(r8), r8);
  check('nothing was typed into the stand-in', !/typed "Male" but the field shows/.test(r8), r8);

  // A number is not an answer for a list of words.
  await p7.setContent(`<form><label for="fn">Full name *</label><input id="fn" required>
   <label for="sal">What is your salary expectation? *</label><input id="sal" required>
   <label for="cur">Select the currency for your salary expectation *</label><select id="cur" required><option>Select...</option><option>EUR</option><option>GBP</option><option>USD</option></select>
   <label for="band">Which salary expectation band fits? *</label><select id="band" required><option>Select...</option><option>Under 40000</option><option>40000 to 60000</option></select></form>`);
  const r9 = await fillForm(p7, { profile: { full_name: 'Test Applicant' }, answers: [{ question: 'salary expectation', answer: '50000' }] });
  check('a number goes in the amount box', (await p7.locator('#sal').inputValue()) === '50000', r9);
  check('a list of words is not given a number: it is left for the user with its choices', (await p7.locator('#cur').evaluate((s) => s.selectedOptions[0].text)) === 'Select...' && /- Select the currency for your salary expectation \* \(required\) \[options: EUR \/ GBP \/ USD\]/.test(r9) && !/currency[^\n]*isn't one of its options/.test(r9), r9);
  check('control: a list with numbers in it still reports a number that fits none of them', /Which salary expectation band fits\? \*: "50000" isn't one of its options/.test(r9), r9);

  // Every country in the world on one list: "United States" comes after some 200 others.
  await p7.setContent(`<form><label for="fn">Full name *</label><input id="fn" required><label for="co">Country *</label><select id="co" required><option>Select...</option>${Array.from({ length: 220 }, (_, i) => `<option>Country no. ${i + 1}</option>`).join('')}<option>United States</option><option>Uruguay</option></select></form>`);
  const rAll = await fillForm(p7, { profile: { full_name: 'Test Applicant', country: 'United States' }, answers: [] });
  check('a choice far down a long list is found', (await p7.locator('#co').inputValue()) === 'United States' && !/isn't one of/.test(rAll), rAll.slice(0, 400));

  // A share of travel: the range that ends at it, never the one that begins there; none that holds it, none picked.
  const share = async (opts) => { await p7.setContent(`<form><label for="fn">Full name *</label><input id="fn" required><label for="tr">How much travel is fine? *</label><select id="tr" required><option value="">Select...</option>${opts.map((o) => `<option>${o}</option>`).join('')}</select></form>`); await fillForm(p7, { profile: { full_name: 'Test Applicant' }, answers: [{ question: 'how much travel', answer: 'Up to 25%||25%' }] }); return p7.locator('#tr').inputValue(); };
  const shares = [await share(['None', 'Less than 10%', '10-25%', '25-50%']), await share(['0%', 'Up to 10%', 'Up to 25%', 'Up to 50%']), await share(['0% - 20%', '20% - 40%', '40% - 60%']), await share(['Less than 10%', 'More than 25%'])];
  check('a percentage picks the range that ends there or holds it', shares.join('|') === '10-25%|Up to 25%|20% - 40%|', shares.join('|'));

  // A company's job list (search and filters) is not an application form.
  await p7.setContent('<form><label for="q">Search</label><input id="q"><label for="d">Department</label><select id="d"><option>All departments</option><option>Support</option></select><label for="o">Office</label><input id="o"></form>');
  const r10 = await fillForm(p7, { profile: { full_name: 'Test Applicant', email: 'applicant@example.com' }, answers: [] });
  check('a page of search filters has no applicant fields', noApplicantFields(r10) && /^Filled 0 fields:/.test(r10), r10);
  check('control: a form asking only for an email and a message is still a form', !noApplicantFields('Filled 1 field:\n- Your email: applicant@example.com\n\nNot filled, all optional (1):\n- Message'));
  await p7.close();
}

await browser.close();
fs.rmSync(dir, { recursive: true, force: true });
console.log(failed ? `\n${failed} check(s) failed\n\n${report}` : `\nall checks passed\n\n${report}`);
process.exit(failed ? 1 : 0);
