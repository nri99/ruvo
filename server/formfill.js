// fill_form: fills an application form (job applications, sign-ups, contact forms) from the facts the
// user gave, the same way every time. Each field is matched by its label to one profile key or to one
// of the user's own answers; a field nothing matches is never touched and is listed for the user.
// The model only chooses which facts to pass, not what to click: an agent clicking fields by number on
// a Workable form that kept re-rendering answered "yes, I worked for Jenzabar before" (2026-10-19).
import fs from 'node:fs';
import path from 'node:path';

// Profile keys and the field labels they fill. `not` keeps a key off look-alike fields.
export const PROFILE_FIELDS = [
  ['first_name', /\b(first|given)\s*name\b|\bforename\b/i, /preferred|nick/i],
  ['last_name', /\b(last|family)\s*name\b|\bsurname\b/i],
  ['preferred_name', /\bpreferred\s*(first\s*)?name\b|\bnickname\b/i],
  ['full_name', /^\s*(full\s*|legal\s*|your\s*)?name\s*\*?\s*$/i],
  ['email', /\be-?mail\b/i, /confirm|re-?enter/i],
  ['phone', /\b(phone|mobile|cell)\b/i, /country|extension|type\b/i],
  ['street', /\b(street|address\s*(line)?\s*1?)\b/i, /e-?mail|line\s*2/i],
  ['city', /\bcity\b|\btown\b|\blocation\s*\(city\)/i],
  ['state', /\bstate\b|\bprovince\b/i, /united states|statement/i],
  ['zip', /\bzip\b|\bpostal\b|\bpost\s*code\b/i],
  ['country', /^\s*country\b|\bcountry\s*(of\s*residence)?\s*\*?\s*$/i, /code|citizenship/i],
  ['location', /^\W*(current\s*)?location\b/i, /relocat/i],
  ['linkedin', /linked\s*in/i],
  ['github', /\bgit\s*hub\b/i],
  ['website', /\bwebsite\b|\bportfolio\b|\bpersonal\s*(site|url)\b/i],
  ['current_company', /\b(current|present|most recent)\s*(company|employer)\b|^\s*(company|employer)(\s*name)?\s*\*?\s*$/i],
  ['current_title', /\b(current|present|most recent)\s*(job\s*)?(title|position|role)\b|^\s*(job\s*)?title\s*\*?\s*$/i],
  ['school', /\b(school|university|college|institution)\b/i],
  ['degree', /^\s*degree\b|\bdegree\s*(type|earned|obtained)?\s*\*?\s*$|\b(highest\s*(level\s*of\s*)?education|level\s*of\s*education|education\s*level)\b/i],
  ['discipline', /\bmajor\b|\bfield\s*of\s*study\b|\bdiscipline\b/i],
  // The graduation date or year, not every label with "graduate" in it: SpaceX's "GPA (Graduate)" got
  // "2025" (apply-23, 2026-11-05).
  ['graduation', /\bgraduat/i, /\bgpa\b|grade point|\bgraduate (school|degree|program|studies)\b/i],
  // "Source" alone, not "the source of your right to work" (Twilio, 2026-10-19).
  ['heard_about', /how did you (?:first |initially )?(hear|find|learn)|where did you (?:first )?(hear|find|see|learn)|(?<!\bopen[- ]|\bdata |\bsingle )\bsource\b(?! code\b| of (your|the) (right|authori[sz]ation|eligibility|work))|\breferral\s*source\b/i],
];
// Questions about the user's past or relationships with this employer, legal status or demographics:
// only an answer the user gave fills these, never a profile key (an employer's name in "Have you
// previously worked for us?" must not match current_company).
const NEVER_FROM_PROFILE = /\b(previous(ly)?|former(ly)?|ever|before|related to|relative|referred|refer(ral)? (by|from)|employee of|reference)\b|authori[sz]ed|sponsor|visa|citizen|clearance|salary|compensation|pay\b|start date|notice|relocat|gender|race|ethnic|veteran|disabilit|pronoun|sexual|age\b|birth|criminal|convict|felony|background check|drug|consent|agree|acknowledg|certify|attest|signature/i;
const FILE_KEYS = [['resume_file', /r[eé]sum[eé]|\bcv\b|curriculum/i], ['cover_letter_file', /\bcover\s*letter\b/i]];
const AUTOFILL_BOX = /\bauto-?fill\b|\bparse\b|\bimport (?:from|your)\b/i;

// Runs in the page: every fillable control with its label, required flag and options. Each control
// gets a data-ff attribute so it can be found again.
function scanForm() {
  const clean = (s) => String(s || '').replace(/\s+/g, ' ').trim();
  const visible = (el) => { const r = el.getBoundingClientRect(); const cs = getComputedStyle(el); return el.type === 'file' || (r.width > 1 && r.height > 1 && cs.visibility !== 'hidden' && cs.display !== 'none'); };
  const labelOf = (el) => {
    const parts = [];
    for (const l of el.labels || []) parts.push(l.innerText);
    const by = el.getAttribute('aria-labelledby');
    if (by) for (const id of by.split(/\s+/)) parts.push(document.getElementById(id)?.innerText || '');
    parts.push(el.getAttribute('aria-label') || '');
    if (!clean(parts.join(' ')) && (el.type === 'radio' || el.type === 'checkbox')) parts.push(el.closest('fieldset')?.querySelector('legend')?.innerText || '');
    // A placeholder that only says to type ("Type your response", "Select...") isn't the question: Lever
    // puts the question in a block above the box (apply-5 listed 8 questions as "Type your response").
    const placeholder = el.getAttribute('placeholder') || '';
    if (!clean(parts.join(' ')) && !/^\s*((type|enter|write)( in)?( your)? (response|answer|text)( here)?|your (response|answer)|select\.*)\s*$/i.test(placeholder)) parts.push(placeholder);
    if (!clean(parts.join(' '))) {
      // The nearest text around the box, without the box's own (a dropdown's options aren't its question).
      const own = clean(el.innerText);
      for (let p = el.parentElement, i = 0; p && i < 4; p = p.parentElement, i++) {
        // A searchable dropdown's own "Select..." text isn't the question either: Greenhouse's left 11
        // required questions listed as "Select... (required)" (apply-6, 2026-11-01).
        const t = clean(clean(own ? clean(p.innerText).replace(own, '') : p.innerText).replace(/(^|\s)(select|choose)( an? (option|answer|one))?\s*(\.{2,}|…)(?=\s|$)/gi, ' ').replace(/^(select|choose)( an? (option|answer|one)| one)?$/i, ''));
        if (t) { parts.push(t.slice(0, 160)); break; }
      }
    }
    // Required marks other than "*" (Lever's "✱") read as "*".
    // One wording once: a label and an aria-label saying the same thing read "First Name* First Name", and
    // a required question was listed twice over (real hunt, 2026-11-10). The starred wording is kept.
    const said = parts.map((p) => clean(p).replace(/[✱∗＊]/g, '*')).filter(Boolean);
    const bare = (s) => s.replace(/[*\s]+$/, '').toLowerCase();
    const once = said.filter((p, i) => !said.some((q, j) => j !== i && bare(q) === bare(p) && (q.length > p.length || (q.length === p.length && j < i))));
    return clean(once.join(' ')).slice(0, 200);
  };
  // The question of a group of choices whose own markup doesn't name it: the nearest text before the
  // first choice that isn't one of the choices, taken as its whole block. Lever puts the question in a
  // block above a list of "<label><input type=radio> Yes</label>": eight required questions were reported
  // as "Yes (required) [options: Yes / No]" and the agent asked the user what the questions were
  // (real hunt, 2026-11-10).
  const questionBefore = (mates, own) => {
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    walker.currentNode = mates[0];
    while (walker.previousNode()) {
      const n = walker.currentNode;
      if (!clean(n.textContent) || own.some((o) => o.contains(n)) || /^(SCRIPT|STYLE|OPTION)$/.test(n.parentElement?.tagName || '')) continue;
      let b = n.parentElement;
      if (!b || mates.some((m) => b.contains(m))) return clean(n.textContent);
      while (b.parentElement && !mates.some((m) => b.parentElement.contains(m))) b = b.parentElement;
      return clean(b.innerText || b.textContent);
    }
    return '';
  };
  const out = [];
  let n = Number(document.body.dataset.ffNext || 0);
  const tag = (el) => { if (!el.dataset.ff) el.dataset.ff = String(++n); return el.dataset.ff; };
  const groups = new Map();
  for (const el of document.querySelectorAll('input, textarea, select')) {
    const type = (el.getAttribute('type') || el.tagName).toLowerCase();
    if (['hidden', 'submit', 'button', 'reset', 'image', 'search', 'password'].includes(type) || el.disabled || !visible(el)) continue;
    // A dropdown's unseen stand-in (react-select's required-value input: aria-hidden, not focusable) is not
    // a field: Greenhouse's listed every required dropdown question twice and "typed Male but the field
    // shows nothing" was reported for it (real hunt, 2026-11-10). Its "required" belongs to the dropdown.
    if (type !== 'file' && el.getAttribute('aria-hidden') === 'true' && el.tabIndex < 0) {
      const last = out[out.length - 1];
      const lastEl = last && document.querySelector(`[data-ff="${last.ff}"]`);
      if (el.required && lastEl) for (let p = el.parentElement, i = 0; p && i < 3; p = p.parentElement, i++) if (p.contains(lastEl)) { last.required = true; break; }
      continue;
    }
    const required = el.required || el.getAttribute('aria-required') === 'true' || /\*\s*$/.test(labelOf(el));
    if (type === 'radio') {
      // A radio group: the question is the group's label (legend or the text above the options).
      const name = el.name || tag(el);
      if (!groups.has(name)) {
        const box = el.closest('fieldset, [role=radiogroup], [role=group]') || el.parentElement?.parentElement;
        const named = box?.querySelector('legend, [id$=label], label:not([for])');
        // A choice's own label is not the group's question.
        const mates = el.name ? [...document.querySelectorAll('input[type=radio]')].filter((r) => r.name === el.name && r.form === el.form) : [el];
        const own = mates.map((r) => r.closest('label') || r.labels?.[0] || r.parentElement).filter(Boolean);
        const fromChoice = !!named && own.some((o) => o === named || o.contains(named));
        const legend = clean((!fromChoice && named?.innerText) || box?.getAttribute('aria-label') || '');
        const label = legend || (fromChoice && questionBefore(mates, own).replace(/[✱∗＊]/g, '*').slice(0, 200)) || clean(box?.innerText).slice(0, 160);
        groups.set(name, { kind: 'radio', ff: tag(el), label, required: required || /\*/.test(label), options: [] });
        out.push(groups.get(name));
      }
      groups.get(name).options.push({ ff: tag(el), label: clean(((el.closest('label') || el.labels?.[0])?.innerText) || el.value) });
      continue;
    }
    let label = labelOf(el);
    // Upload boxes are often labeled only "Drop or select (.doc / .docx / .pdf)": the heading above
    // says what the file is (Aerwave's résumé box, 2026-10-19).
    // The nearest text before the box decides: a container mentioning both "Resume" and "Cover letter"
    // put the cover letter in Aerwave's résumé box.
    if (type === 'file' && !/r[eé]sum[eé]|\bcv\b|cover/i.test(label)) {
      const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      walker.currentNode = el;
      let before = '';
      while (before.length < 300 && walker.previousNode()) {
        const t = clean(walker.currentNode.textContent);
        // An attached file's name ("Alex_Doe_Resume.docx") isn't a heading.
        if (!t || /\.(docx?|pdf|rtf|txt|odt)\b/i.test(t)) continue;
        before = `${t} ${before}`;
        const all = [...before.matchAll(/r[eé]sum[eé]|curriculum vitae|\bcv\b|cover letter/gi)];
        if (all.length) { label = `${all.at(-1)[0]}: ${label}`; break; }
      }
    }
    const item = { kind: el.tagName === 'SELECT' ? 'select' : type === 'file' ? 'file' : type === 'checkbox' ? 'checkbox' : 'text', ff: tag(el), label, required, value: el.type === 'file' ? [...(el.files || [])].map((f) => f.name).join(', ') : el.value || '' };
    if (item.kind === 'text') item.combo = el.getAttribute('role') === 'combobox' || !!el.getAttribute('aria-autocomplete') || !!el.getAttribute('list');
    // All of them: the first 60 of a list of countries end long before "United States". The report shows a few.
    if (item.kind === 'select') item.options = [...el.options].map((o) => clean(o.text)).filter(Boolean).slice(0, 1000);
    if (item.kind === 'checkbox') item.value = el.checked;
    out.push(item);
  }
  document.body.dataset.ffNext = String(n);
  return out;
}

const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
// Countries a label names. "US" counts only in capitals, so "work for us" isn't the United States.
const COUNTRY_NAMES = [['us', /\bunited states\b|\bamerica\b/i], ['us', /\bU\.S\.(A\.)?|\bUSA?\b/], ['canada', /\bcanad(a|ian)\b/i], ['uk', /\bunited kingdom\b|\bbritain\b|\bengland\b/i], ['uk', /\bU\.?K\.?\b/],
  ['ireland', /\bireland\b/i], ['australia', /\baustralia/i], ['new zealand', /\bnew zealand\b/i], ['germany', /\bgerman(y)?\b/i], ['france', /\bfrance\b/i], ['spain', /\bspain\b/i], ['netherlands', /\bnetherlands\b/i],
  ['poland', /\bpoland\b/i], ['portugal', /\bportugal\b/i], ['india', /\bindia\b/i], ['philippines', /\bphilippines\b/i], ['mexico', /\bmexico\b/i], ['brazil', /\bbrazil\b/i], ['colombia', /\bcolombia\b/i],
  ['argentina', /\bargentina\b/i], ['south africa', /\bsouth africa\b/i], ['japan', /\bjapan\b/i], ['singapore', /\bsingapore\b/i], ['israel', /\bisrael\b/i], ['eu', /\beuropean union\b/i], ['eu', /\bEU\b/]];
const countriesIn = (s) => new Set(COUNTRY_NAMES.filter(([, re]) => re.test(String(s || ''))).map(([c]) => c));
// The user's own answer for a question, if one of theirs matches its label. A label naming a country
// that is neither the user's (`home`) nor in the saved question doesn't take a country-less answer:
// apply-10 answered "Do you have a legal right to work in Canada?" with the saved "right to work: Yes"
// of a user in the United States (2026-11-01). Without the user's country nothing is ruled out.
// A question that asks for writing ("Please summarize your experience with Azure, IIS, SQL Server and
// PowerShell. Include years of experience with each") doesn't take a one-word saved answer: the saved
// "years of experience: 2" went in as the whole answer (apply-p4's j-sysadmin, 2026-11-08). It's left for
// the user instead.
// ("How would you describe your gender identity?" is a choice, not writing.)
const WRITTEN = /\b(summari[sz]e|describe (your|a|an|the|how|what) (\w+ )?(experience|background|role|time|situation|work|approach|project|skills?|interest|career)|explain|tell us (about|why|how)|walk us through|in your own words|elaborate|why do you|why are you|what interests you|share (an|a|your) (example|experience)|provide (an|a) (example|summary|description))\b/i;
const shortAnswer = (a) => String(a ?? '').split('||')[0].trim().split(/\s+/).length <= 3;
function answerFor(label, answers, home = '') {
  const l = norm(label);
  const named = countriesIn(label);
  const own = countriesIn(home);
  const written = WRITTEN.test(String(label || ''));
  return answers.find((a) => {
    const q = String(a.question || '');
    const pattern = /^\/.+\/[a-z]*$/i.test(q);
    // 2026-11-08: a short answer can be the user's exact answer ("Company downsizing").
    // Only broad matches need the writing guard; a generic "years: 2" still must not fill a summary.
    if (written && shortAnswer(a.answer) && (pattern || norm(q) !== l)) return false;
    if (own.size && named.size && ![...named].some((c) => own.has(c) || countriesIn(q).has(c))) return false;
    if (pattern) { try { const [, src, flags] = q.match(/^\/(.+)\/([a-z]*)$/i); return new RegExp(src, flags.includes('i') ? flags : `${flags}i`).test(label); } catch { return false; } }
    return norm(q) && l.includes(norm(q));
  });
}
// A yes/no answer the agent adds is the user's only when one of their saved answers is for that
// question with the same answer, or their own messages name the question's subject. Any "Yes" is in
// the profile file somewhere: apply-9's agent answered "able to work this shift: 9:30AM - 6:30PM PHT"
// with "Yes" on its own, and it passed as the user's (2026-11-01). Other answers are checked as before.
const ASK_WORDS = new Set(['would', 'could', 'should', 'about', 'there', 'their', 'which', 'where', 'please', 'currently', 'answer', 'question', 'questions', 'application', 'apply', 'applying', 'position', 'company', 'other']);
const GENERIC_ANSWER = /^(yes|no|y|n|true|false|n\/a|none|i agree|agree|i do|i don'?t|i am|i'?m not)$/i;
export function backedAnswer(question, answer, saved = [], userText = '', home = '') {
  const a = String(answer ?? '').split('||')[0].trim();
  if (!GENERIC_ANSWER.test(a)) return true;
  // The agent often passes a saved answer's own pattern back ("/authori[sz]ed to work/"): compared as words.
  const q = norm(question);
  const own = answerFor(String(question || ''), saved, home) || (q.length >= 6 ? saved.find((s) => norm(s.question).includes(q)) : null);
  if (own && norm(String(own.answer).split('||')[0]) === norm(a)) return true;
  const said = new Set(norm(userText).split(' '));
  return norm(question).split(' ').some((w) => w.length >= 5 && !ASK_WORDS.has(w) && said.has(w));
}
// Which profile key a label means: exactly one, or none (a label matching two keys is left alone).
// A question ("Do you currently work for a Jenzabar client/institution?") is never a profile field,
// whatever words it shares with one: school matched "institution" there (2026-10-19).
const QUESTION = /\?|^\W*(do|does|did|are|is|was|were|have|has|had|will|would|can|could|should|may|please (describe|explain|list|tell|identify|indicate)|if (yes|no|so|other)|which|what|why|how|when|where|who)\b/i;
function profileKeyFor(label, profile) {
  if (NEVER_FROM_PROFILE.test(label)) return null;
  // "How did you hear about us?" is the one question a profile key is for.
  if (QUESTION.test(label.replace(/^[\s*]+/, ''))) return profile.heard_about && PROFILE_FIELDS.find(([k]) => k === 'heard_about')[1].test(label) ? 'heard_about' : null;
  const hits = PROFILE_FIELDS.filter(([key, re, not]) => profile[key] != null && profile[key] !== '' && re.test(label) && !(not && not.test(label)));
  if (hits.length !== 1) {
    // "Location (City)" matches city and location: prefer the more specific city.
    const city = hits.find(([k]) => k === 'city');
    return hits.length === 2 && city && hits.some(([k]) => k === 'location') ? 'city' : null;
  }
  return hits[0][0];
}
// An answer may list wordings to try in order, "I am not a protected veteran||No": sites word the
// same choice differently (text fields get the first).
// Declining to answer is one choice however it's worded: "Decline to self-identify" found no match
// among Greenhouse's gender-identity choices, which say "I prefer not to answer" (apply-6, 2026-11-01).
// Only when exactly one choice declines.
const DECLINE = /\bdecline\b|\b(don'?t|do not) (wish|want) to\b|\bprefer not\b|\b(choose|chose|wish) not to\b|\bnot to (answer|say|disclose|identify|self[- ]identify)\b|\brather not\b/i;
const pickAny = (options, answer) => {
  const alts = String(answer).split('||').map((s) => s.trim()).filter(Boolean);
  // A choice that is one of the wordings exactly comes before one that only begins like the first of them.
  for (const alt of alts) { const o = options.find((x) => norm(x) && norm(x) === norm(alt)); if (o) return o; }
  const share = percentOf(options, alts);
  if (share !== undefined) return share || undefined;
  for (const alt of alts) { const o = pickOption(options, alt); if (o) return o; }
  const declines = alts.some((a) => DECLINE.test(a)) ? options.filter((o) => DECLINE.test(o)) : [];
  return declines.length === 1 ? declines[0] : undefined;
};
// "Up to 25%" on a list of shares ("10-25% / 25-50%"): the one that ends there, not the one that begins there, which would promise
// up to twice as much. '' when the list has shares and none of them holds it.
function percentOf(options, alts) {
  const top = alts.map((a) => a.match(/^(?:up to |max(?:imum)?\.? |0 ?%? ?- ?)?(\d{1,3}) ?%$/i)).find(Boolean);
  if (!top) return undefined;
  const n = Number(top[1]), spans = options.map((o) => {
    const s = String(o), two = s.match(/(\d{1,3}) ?%? ?(?:-|–|—|to) ?(\d{1,3}) ?%/i), one = s.match(/(\d{1,3}) ?%/);
    if (two) return [o, Number(two[1]), Number(two[2])];
    if (!one) return null;
    const m = Number(one[1]);
    return /\b(less|under|below|up to|or less|or under|maximum|max)\b|</i.test(s) ? [o, 0, m] : /\b(more|over|above|or more|at least|greater)\b|>|\+/i.test(s) ? [o, m, 101] : [o, m, m];
  }).filter(Boolean);
  if (spans.length < 2) return undefined;
  return (spans.find(([, a, b]) => b === n && a <= n) || spans.find(([, a, b]) => a < n && n < b) || spans.find(([, a, b]) => a === n && b <= 100) || [''])[0];
}
const pickOption = (options, want) => {
  const w = norm(want);
  // Whole words only: "No" must not pick "I do not want to answer".
  const word = (o) => w && new RegExp(`(^| )${w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}( |$)`).test(norm(o));
  return options.find((o) => norm(o) === w) || options.find((o) => norm(o).startsWith(`${w} `)) || options.find(word) || sameCountry(options, want) || sameWord(options, want);
};
// The same answer in a form's other usual wording: the saved "Male" found no match among "Man /
// Non-Binary/Non-Conforming / Woman / ..." and the question went to the user (real hunt, 2026-11-10).
// Only when exactly one choice is that word.
const SAME_WORDS = [['male', 'man'], ['female', 'woman']];
function sameWord(options, want) {
  const pair = SAME_WORDS.find((p) => p.includes(norm(want)));
  const hits = pair ? options.filter((o) => pair.includes(norm(o))) : [];
  return hits.length === 1 ? hits[0] : undefined;
}
// A country the list words its own way: "United States" found no match among OneImaging's "USA / Mexico
// / Canada / ..." on Greenhouse (apply-p2's j-sysadmin, 2026-11-07). Only when the answer is just one
// country and exactly one choice names it, so "No" or a sentence about the US never picks one.
function sameCountry(options, want) {
  const named = countriesIn(want);
  if (named.size !== 1 || norm(want).split(' ').length > 3) return undefined;
  const [c] = named;
  const hits = options.filter((o) => { const n = countriesIn(o); return n.size === 1 && n.has(c); });
  return hits.length === 1 ? hits[0] : undefined;
}

// Facts the user's own files already state, for required questions their answers leave out (apply-8,
// 2026-11-01: Greenhouse forms required "Preferred First Name" and "What professional certifications do
// you currently hold?", the résumé said "CompTIA Security+", and both were left as uncovered): the
// preferred name is the first name unless one is given, and certifications are the ones the résumé
// names in so many words (the required preferred name is in fillForm). A user's own answer always wins.
const CERTS = /\b(CompTIA (A\+|Network\+|Security\+|CySA\+|PenTest\+|CASP\+|Linux\+|Cloud\+|Server\+|Project\+|Data\+|ITF\+|Tech\+)|CISSP|CISM|CISA|CEH|OSCP|GSEC|GCIH|SSCP|CCNA|CCNP|CCIE|MCSA|MCSE|ITIL( v?\d)?( Foundation)?|PMP|CAPM|AWS Certified [A-Z][\w-]*( [A-Z][\w-]*){0,3}|Azure (Fundamentals|Administrator)|AZ-\d{3}|MS-\d{3}|SC-\d{3}|Google (IT Support|Cybersecurity) (Professional )?Certificate|RHCSA|RHCE|LPIC-\d|Certified Kubernetes (Administrator|Application Developer))(?![\w+])/g;
const CERT_QUESTION = '/\\bcertifications\\b|\\b(what|which|list)\\b[^?]{0,40}\\bcertification\\b/';
async function resumeText(abs) {
  const ext = path.extname(abs).toLowerCase();
  if (ext === '.pdf') { const { extractText, getDocumentProxy } = await import('unpdf'); return (await extractText(await getDocumentProxy(new Uint8Array(fs.readFileSync(abs))), { mergePages: true })).text; }
  if (ext === '.docx') return (await (await import('mammoth')).default.extractRawText({ path: abs })).value;
  return ['.txt', '.md', ''].includes(ext) ? fs.readFileSync(abs, 'utf8') : '';
}
export async function withResumeFacts(profile = {}, answers = [], resolveFile = (p) => p) {
  const p = { ...profile };
  const extra = [];
  if (p.resume_file && !answers.some((a) => /certif/i.test(String(a.question || '')))) {
    let text = '';
    try { text = await resumeText(resolveFile(p.resume_file)); } catch { /* no résumé facts */ }
    const certs = [...new Set(String(text).match(CERTS) || [])];
    if (certs.length) extra.push({ question: CERT_QUESTION, answer: certs.join(', ') });
  }
  return { profile: p, answers: [...answers, ...extra] };
}

// Fills the form on `page` (and its same-site frames). `resolveFile` turns a workspace path into an
// absolute one (and refuses anything outside the workspace). Returns a plain-text report.
export async function fillForm(page, { profile = {}, answers = [] } = {}, resolveFile = (p) => p) {
  ({ profile, answers } = await withResumeFacts(profile, answers, resolveFile));
  const filled = [];
  const left = [];
  const problems = [];
  const attached = new Set();
  const usedLabels = new Set();
  let peeked = 0;
  // A dropdown's own open list (aria-controls), never another list on the page: "No" picked
  // "Lebanon +961" from a phone country list on Greenhouse (2026-10-19).
  const listOf = async (frame, loc) => {
    await page.waitForTimeout(900);
    const own = await loc.evaluate((el) => el.getAttribute('aria-controls') || el.getAttribute('aria-owns') || '').catch(() => '');
    const scope = own ? frame.locator(own.split(/\s+/).map((id) => `[id="${id}"]`).join(', ')) : frame.locator('body');
    const options = scope.locator(own ? '[role=option], li, .select__option' : '[role=option]:visible, [role=listbox] li:visible, .select__option:visible');
    return { options, texts: (await options.allInnerTexts().catch(() => [])).map((t) => t.trim()) };
  };
  const frames = page.frames().filter((f) => { try { return !f.isDetached(); } catch { return false; } });
  for (const frame of frames) {
    let fields;
    try { fields = await frame.evaluate(scanForm); } catch { continue; }
    for (const f of fields) {
      const loc = frame.locator(`[data-ff="${f.ff}"]`);
      const ans = answerFor(f.label, answers, profile.country);
      try {
        if (f.kind === 'file') {
          // Ashby puts an "Autofill from resume" box above the form's own Resume box: the résumé went in
          // the autofill box and the required Resume box was left empty, so the form wasn't covered
          // (apply-n3's j-sysadmin, 2026-11-06). That box gets the résumé only when it's the only one.
          if (AUTOFILL_BOX.test(f.label) && fields.some((g) => g !== f && g.kind === 'file' && FILE_KEYS[0][1].test(g.label) && !AUTOFILL_BOX.test(g.label))) { if (f.required) left.push(f); continue; }
          const key = FILE_KEYS.find(([, re]) => re.test(f.label))?.[0];
          const file = key && profile[key];
          // One box per file: two unlabeled boxes under one heading must not both get the résumé.
          if (!file || attached.has(key)) { left.push(f); continue; }
          attached.add(key);
          const abs = resolveFile(file);
          if (!fs.existsSync(abs)) { problems.push(`${f.label}: no file at ${file}`); continue; }
          await loc.setInputFiles(abs);
          filled.push(`${f.label}: attached ${path.basename(abs)}`);
          continue;
        }
        if (f.kind === 'radio') {
          if (!ans) { left.push(f); continue; }
          const opt = pickAny(f.options.map((o) => o.label), ans.answer);
          if (!opt) { problems.push(`${f.label}: your answer "${ans.answer}" isn't one of its options (${f.options.map((o) => o.label).join(' / ')})`); continue; }
          await frame.locator(`[data-ff="${f.options.find((o) => o.label === opt).ff}"]`).check({ force: true });
          filled.push(`${f.label}: ${opt}`);
          continue;
        }
        if (f.kind === 'checkbox') {
          if (!ans) { left.push(f); continue; }
          const on = /^(y|yes|true|1|checked|on|agree)$/i.test(String(ans.answer).trim());
          await (on ? loc.check({ force: true }) : loc.uncheck({ force: true }));
          filled.push(`${f.label}: ${on ? 'checked' : 'unchecked'}`);
          continue;
        }
        let key = ans ? null : profileKeyFor(f.label, profile);
        // A required preferred name with none given is the first name (an optional one stays empty).
        if (!key && !ans && f.required && !profile.preferred_name && profile.first_name && PROFILE_FIELDS.find(([k]) => k === 'preferred_name')[1].test(f.label)) key = 'first_name';
        // A repeated section (Breezy's empty work-history rows, all "Company" / "Title") gets the
        // user's fact once, not in every row (2026-10-19).
        if (key && usedLabels.has(`${key}|${norm(f.label)}`)) key = null;
        if (key) usedLabels.add(`${key}|${norm(f.label)}`);
        let value = ans ? String(ans.answer).split('||')[0].trim() : key ? String(profile[key]) : null;
        // A plain City box (with its own State field) gets "Springfield", not "Springfield, Tennessee, United States".
        if (key === 'city' && !f.combo && f.kind === 'text') value = value.split(',')[0].trim();
        if (value == null) {
          // A required dropdown nothing answers: its choices are read (never picked), so the user can be
          // asked with them. The agent asked the user "what are the choices?" (real hunt, 2026-11-10).
          if (f.combo && f.required && peeked < 8 && (await loc.isVisible().catch(() => false))) {
            peeked++;
            try {
              await loc.click({ timeout: 3000 });
              f.options = (await listOf(frame, loc)).texts.filter(Boolean).slice(0, 12);
              await loc.press('Escape').catch(() => {});
            } catch { /* its choices stay unknown */ }
          }
          left.push(f); continue;
        }
        if (f.kind === 'select') {
          const opt = ans ? pickAny(f.options, ans.answer) : pickOption(f.options, value);
          // A bare number for a list with no number in it answers another question: the saved salary went
          // to "Select the currency for your salary expectation" as a wrong answer (real hunt, 2026-11-10).
          // The list is left for the user with its choices.
          if (!opt && /^[\d\s.,$]+$/.test(value) && !f.options.some((o) => /\d/.test(o))) { left.push(f); continue; }
          if (!opt) { problems.push(`${f.label}: "${value}" isn't one of its options (${f.options.slice(0, 12).join(' / ')})`); continue; }
          await loc.selectOption({ label: opt });
          filled.push(`${f.label}: ${opt}`);
          continue;
        }
        // A hidden twin of a dropdown (react-select's required-value input) is not a field to type in.
        if (!(await loc.isVisible().catch(() => true))) continue;
        if (f.combo) {
          // Autocomplete fields (city, country, school, Greenhouse's Yes/No dropdowns) need one of
          // their choices picked. They open on a real click and keystrokes (fill() leaves them shut).
          // Only this field's own list (aria-controls) counts, never another list on the page: "No"
          // picked "Lebanon +961" from a phone country list on Greenhouse (2026-10-19).
          const first = norm(value.split(',')[0]);
          const choose = (texts) => (ans ? pickAny(texts, ans.answer) : pickOption(texts, value) || texts.find((t) => first && norm(t).startsWith(first)));
          const listed = () => listOf(frame, loc);
          await loc.click({ timeout: 3000 }).catch(() => {});
          await loc.fill('').catch(() => {});
          // A user's answer: the opened list may already hold every choice, so its other wordings
          // ("I am not a protected veteran||No") can be tried. Otherwise type to search.
          let { options, texts } = ans ? await listed() : { options: null, texts: [] };
          let want = ans && choose(texts);
          const shown = texts;
          if (!want) {
            await loc.pressSequentially(ans ? value : value.split(',')[0].trim(), { delay: 25 });
            ({ options, texts } = await listed());
            want = choose(texts);
          }
          if (want) {
            // Greenhouse's demographic lists timed out on a plain click (something over them), and Gender,
            // Hispanic/Latino and Veteran Status went to Needs checking (apply-n2's j-it-support, 2026-11-06).
            const opt = options.nth(texts.indexOf(want));
            // The click then goes to the option itself, as react-select's options listen for it.
            await opt.click({ timeout: 3000 }).catch(() => opt.dispatchEvent('click', {}, { timeout: 3000 }));
            filled.push(`${f.label}: ${want} (picked from its list)`);
          } else {
            await loc.fill('').catch(() => {});
            await loc.press('Escape').catch(() => {});
            // The user's own answer fitting none of the choices is theirs to settle: told "pick one
            // yourself", the agent would choose a salary band for "$50,000 - $60,000", which spans two
            // (Climate First Bank, apply-10, 2026-11-01).
            const choices = (texts.length ? texts : shown).slice(0, 8);
            problems.push(`${f.label}: none of its choices matched "${value}"${choices.length ? ` (${choices.join(' / ')})` : ''}; ${ans ? 'ask the user which choice fits, never pick one for them' : 'pick one yourself'}`);
          }
          continue;
        }
        const clash = payUnitClash(f.label, value);
        if (clash) { problems.push(`${f.label}: it asks for ${clash.asks}, but the user's answer is "${value}" (${clash.has}); ask the user, never convert it yourself`); continue; }
        await loc.fill(value);
        const now = await loc.inputValue().catch(() => '');
        // Same value, site's own formatting: "(555) 555-0123" for a phone, "50,000" for a number.
        const digits = (s) => String(s).replace(/\D/g, '');
        const sameNumber = /^[\d\s().,$+-]+$/.test(value) && digits(value) && digits(now).endsWith(digits(value).slice(-10));
        if (norm(now) !== norm(value) && !sameNumber) problems.push(`${f.label}: typed "${value}" but the field shows "${now}"`);
        else filled.push(`${f.label}: ${value}`);
      } catch (e) {
        // An optional field that can't be set is left empty, which the form accepts; a half-typed value
        // isn't left behind. A required one needs checking.
        if (!f.required && f.kind !== 'file') {
          const loc = frame.locator(`[data-ff="${f.ff}"]`);
          await loc.fill('', { timeout: 1500 }).catch(() => {});
          await loc.press('Escape', { timeout: 1500 }).catch(() => {});
          left.push(f);
          continue;
        }
        problems.push(`${f.label}: could not fill (${String(e.message).split('\n')[0].slice(0, 120)})`);
      }
    }
  }
  const leftLines = left.map((f) => `- ${f.label || '(unlabeled field)'}${f.required ? ' (required)' : ''}${f.options?.length ? ` [options: ${f.options.map((o) => o.label || o).filter((o) => !/^(select|choose)( an? (option|answer|one)| one)?\s*(\.{2,}|…)?$/i.test(o)).slice(0, 8).join(' / ')}]` : ''}`);
  // Only optional ones left: said so, or they read as blockers. apply-9's RFA form had every required
  // question answered, and the agent skipped it for "4 required questions not covered" (Current company,
  // LinkedIn URL, Other website, a certification), all optional (2026-11-01).
  const leftHead = left.some((f) => f.required)
    ? `\nNot filled: nothing in the user's saved answers matched these (${leftLines.length}). If the user's résumé or files state an answer in so many words (a certification they hold, a tool they have used), call fill_form again with it in answers; never guess, and never work out a number (years, pay) yourself. Otherwise ask the user, or tell them these are left for them.`
    : `\nNot filled, all optional (${leftLines.length}): the form can be sent without them, so they don't make it a skip. Fill one only if the user's résumé or files state its answer in so many words.`;
  return [
    `Filled ${filled.length} field${filled.length === 1 ? '' : 's'}:`,
    `COUNTS: FIELDS FILLED=${filled.length}; REQUIRED UNFILLED=${left.filter(f=>f.required).length}; OPTIONAL UNFILLED=${left.filter(f=>!f.required).length}; NEEDS CHECKING=${problems.length}`,
    `FORM: ${typeof page.url==='function'?page.url():'unknown form'}`,
    ...filled.map((l) => `- ${l}`),
    problems.length ? `\nNeeds checking (${problems.length}):` : '', ...problems.map((l) => `- ${l}`),
    leftLines.length ? leftHead : '', ...leftLines,
  ].filter((l) => l !== '').join('\n');
}

// Pay asked per hour and answered per year, or the other way (apply-5: "salary expectations ... a $ range
// (per hour)" got "$50,000 - $60,000 per year"). Returns { asks, has } or null.
export function payUnitClash(label, value) {
  const unit = (s) => (/\b(per hour|hourly|an hour|\/\s?hr|\/\s?hour)\b/i.test(s) ? 'an hourly amount' : /\b(per year|yearly|annual(ly)?|a year|per annum|\/\s?yr|\/\s?year)\b/i.test(s) ? 'a yearly amount' : '');
  const asks = unit(label), has = unit(value);
  return asks && has && asks !== has ? { asks, has } : null;
}

// For planning without a page: what fill_form would put in a field with this label (null: left for
// the user). Used to see in advance which applications the user's profile fully covers.
export function plannedValue(label, profile = {}, answers = []) {
  const ans = answerFor(label, answers, profile.country);
  if (ans) return String(ans.answer).split('||')[0].trim();
  const key = profileKeyFor(label, profile);
  return key ? String(profile[key]) : null;
}

// Why a filled application must not be sent on its own (fillForm's report), or '' when it may: every
// required field answered from the user's own answers and nothing flagged. The user asked for applying
// without doing each form by hand (2026-10-24); anything uncertain stays theirs.
export function notReadyToSubmit(report) {
  const r = String(report);
  if (!/^Filled [1-9]/.test(r)) return 'nothing was filled';
  if (/\nNeeds checking \(\d+\)/.test(r)) return 'some answers need checking';
  const left = r.split('\nNot filled:')[1] || '';
  if (/\(required\)/.test(left)) return `required questions the saved answers don't cover: ${[...left.matchAll(/^- (.+?) \(required\)/gm)].map((m) => m[1]).slice(0, 4).join('; ')}`;
  return '';
}
// Whether a fill report is for an application form at all: one always asks for a name, an email or a
// résumé. A closed Greenhouse posting sent its link back to the company's job list, whose "Search /
// Department / Office" filters were reported as a form that "can be sent without them", and the answer
// told the user it could be sent empty (real hunt, 2026-11-10).
export function noApplicantFields(report) {
  const lines = String(report).split('\n').filter((l) => /^- /.test(l));
  return !lines.some((l) => /\bname\b|\be-?mail\b|r[eé]sum[eé]|\bcv\b|curriculum|\bphone\b|linked\s*in/i.test(l));
}
const CONFIRMED = /thank you for (applying|your (application|interest))|application (has been |was )?(received|submitted|sent)|we('ve| have) received your application|successfully (applied|submitted)/i;
// Sends a filled application: its own submit button, then the site's confirmation. Stops at a CAPTCHA,
// a sign-in or the site's own errors. Returns { sent: true|false, note }.
export async function submitApplication(page) {
  const body = async () => (await page.evaluate(() => document.body?.innerText || '').catch(() => '')).replace(/\s+/g, ' ');
  if (await page.locator('input[type="password"]').count().catch(() => 0)) return { sent: false, note: 'the site wants a sign-in or an account first' };
  if (await page.locator('iframe[src*="recaptcha"][src*="anchor"], iframe[src*="hcaptcha"], .g-recaptcha, .h-captcha').count().catch(() => 0)) return { sent: false, note: 'the site shows a CAPTCHA, which only you can do' };
  const button = page.locator('button[type="submit"], input[type="submit"], button:has-text("Submit application"), button:has-text("Submit Application"), button:has-text("Submit")').first();
  if (!(await button.count().catch(() => 0))) return { sent: false, note: 'no submit button found' };
  await button.click({ timeout: 8000 }).catch(() => {});
  for (let i = 0; i < 12; i++) {
    await page.waitForTimeout(1000);
    const text = await body();
    const ok = text.match(CONFIRMED);
    if (ok) return { sent: true, note: `the site said: "${text.slice(Math.max(0, ok.index - 20), ok.index + 100).trim()}"` };
    if (/captcha|verify you are human/i.test(text)) return { sent: false, note: 'the site asked for a CAPTCHA after Submit, which only you can do' };
  }
  const errors = await page.locator('[aria-invalid="true"], .error:visible, .field-error:visible, [role="alert"]').allInnerTexts().catch(() => []);
  return { sent: false, note: errors.filter((e) => e.trim()).length ? `the site showed: ${errors.filter((e) => e.trim()).slice(0, 3).join('; ').slice(0, 200)}` : 'no confirmation appeared, so it may not have gone through: check the page' };
}
