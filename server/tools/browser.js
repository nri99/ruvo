// The agent's browser: open, read, click, type, forms, uploads, sign-in hand-off.
// Moved unchanged from tools.js's createToolList (2026-11-20, one area per file); ctx carries the helpers and imports
// these tools share (built in tools.js). Keep each tool's text as it is: its name, description and inputs are what
// the model sees (scripts/tool-list-test.mjs).
export default function browserTools(ctx) {
  const { ANSWER_REFUSED, COMMIT_CLICK, NO_FILL, PROFILE_FIELDS, agent, askedBeforeStep, backedAnswer, browserApproval, checkSearchUrl, couponSiteNote, fillForm, fn, formKey, formatTablePages, fs, fullUrl, guardSite, hostOf, inWorkspace, learnSite, memo, notFoundNote, onFilledForm, originals, path, personalField, recordConnectedSite, resolve, saidByUser, searchHint, signInUrl, skipsSiteSearch, track, trackerFor, uploadReport, withBookingDetails } = ctx;
  // browser_open's screenshot: a JPEG of the opened page saved in the workspace, so a picture can be shown to the
  // user even from a one-off tool run (scripts/tool.mjs gets a fresh browser per call, so browser_look after it
  // finds no page). Workspace only; capture() already refuses sign-in pages.
  const savePageShot = async (name) => {
    const abs = resolve(String(name).replace(/\.(png|jpe?g|webp)$/i, '') + '.jpg');
    if (!inWorkspace(abs)) throw new Error(`Screenshot not saved: ${abs} is outside the workspace. Give a file name inside it, e.g. "page.jpg".`);
    const image = await agent.browser.capture();
    if (!image) return 'Screenshot not saved: the page did not load.\n\n';
    await fs.mkdir(path.dirname(abs), { recursive: true });
    await fs.writeFile(abs, Buffer.from(image, 'base64'));
    agent.recordFileChange?.({ path: abs, display: path.relative(agent.workspace, abs), created: true, added: 0, removed: 0, diff: `Screenshot of ${agent.browser.page?.url?.() || 'the page'}` });
    return `Screenshot saved: ${abs}\n\n`;
  };
  return {
    browser_open: {
      schema: fn('browser_open', 'Open a URL in your interactive browser (visible to the user). Returns the page with numbered interactive elements you can click or type into.', {
        url: { type: 'string', description: 'The URL to open' },
        screenshot: { type: 'string', description: 'Optional: also save a picture of the opened page to this workspace file (e.g. "house.jpg"), to show the user' },
        new_tab: { type: 'boolean', description: 'Optional: open in a new tab instead of replacing the current tab' },
        wait_for: { type: 'string', description: 'Optional: wait up to 5s for this CSS selector or visible text before reading the page' },
      }, ['url']),
      run: async ({ url, screenshot, new_tab, wait_for }) => {
        // OpenTable: party, date and time from the request go in the link (sites.js withBookingDetails).
        const booking = withBookingDetails(fullUrl(String(url || '')), agent.currentRequest());
        if (booking.note) url = booking.url;
        const skip = skipsSiteSearch(fullUrl(String(url || '')), agent.currentRequest(), memo().typedHosts);
        if (skip) throw new Error(skip);
        const snap = await guardSite(url, () => agent.browser.open(url, { newTab: !!new_tab, waitFor: wait_for || '' }));
        // A refused screenshot (sign-in page, outside the workspace) is a note: the page itself still opened.
        const saved = screenshot ? await savePageShot(screenshot).catch((e) => `Screenshot not saved: ${e.message.replace(/^Screenshot not saved: /, '')}\n\n`) : '';
        return saved + learnSite(notFoundNote(snap) + booking.note + checkSearchUrl(fullUrl(String(url || '')), agent.currentRequest()) + couponSiteNote(fullUrl(String(url || ''))) + searchHint(fullUrl(String(url || ''))) + snap);
      },
    },

    browser_read: {
      schema: fn('browser_read', 'Re-read the current browser page: URL, regions, numbered interactive elements and visible text. Give find to search controls anywhere on the page without scrolling, wait_for to wait for a selector/text, or tabs to list/switch/close open tabs.', {
        find: { type: 'string', description: 'Words to look for in elements anywhere on the page, e.g. "sort", "next page", "price filter", "add location"' },
        wait_for: { type: 'string', description: 'Optional: wait for this CSS selector or visible text before reading' },
        wait_ms: { type: 'number', description: 'Optional: max milliseconds to wait for wait_for (500-10000, default 5000)' },
        tabs: { type: 'string', enum: ['list', 'switch', 'close'], description: 'Optional: manage open tabs (list, switch, close)' },
        tab_index: { type: 'number', description: '1-based tab number for tabs="switch" or tabs="close"' },
      }),
      run: ({ find, wait_for, wait_ms, tabs, tab_index } = {}) => {
        if (tabs === 'list') return agent.browser.listTabs();
        if (tabs === 'switch') return agent.browser.switchTab(tab_index);
        if (tabs === 'close') return agent.browser.closeTab(tab_index);
        return agent.browser.snapshot({ find, full: true, waitFor: wait_for || '', waitMs: wait_ms });
      },
    },

    // The records behind a page (browser.js recordsIn): what shops, travel sites and listings fetch in the
    // background, as clean fields, where the page text is cluttered or cut off.
    browser_data: {
      schema: fn('browser_data', 'Read this page’s background records (personal/sign-in data excluded). action="tables" collects visible tables via same-origin Next links and totals sum_columns; action="items" extracts repeating cards/lists across infinite scroll and Next links with dedupe. No clicks/submissions.', {
        action: { type: 'string', enum: ['background', 'tables', 'items'] },
        table_index: { type: 'number', description: 'tables: zero-based visible table index (default 0)' },
        max_pages: { type: 'number', description: 'tables/items: page cap (tables default 5 max 10; items default 3 max 5)' },
        max_scrolls: { type: 'number', description: 'items: infinite-scroll cap per page (default 3, max 6)' },
        max_items: { type: 'number', description: 'items: max unique items to return (default 40, max 80)' },
        sum_columns: { type: 'array', items: { type: 'string' }, description: 'tables: exact column header names to total' },
      }),
      run: async (args = {}) => {
        if (args.action && !['tables', 'background', 'items'].includes(args.action)) throw new Error('browser_data action must be background, tables or items.');
        if (args.action === 'tables') return formatTablePages(await agent.browser.collectTables(args));
        if (args.action === 'items') return agent.browser.collectItems(args);
        return agent.browser.pageDataText();
      },
    },

    browser_click: {
      schema: fn('browser_click', 'Click an element on the current page by its [number] ref from the latest listing, or by visible text/label and optional role.', {
        ref: { type: 'number', description: 'Element ref number' },
        text: { type: 'string', description: 'Optional: visible text or label to match when ref is omitted' },
        role: { type: 'string', description: 'Optional: role filter when matching by text (e.g. "button", "link", "tab")' },
      }),
      async approval({ ref, text, role }) {
        const target = ref != null ? ref : { text, role };
        // A click that commits the user (books, orders, pays, signs up) always asks, even with
        // auto-approve: asked to book a table, an agent clicked through OpenTable's booking form on its
        // own, for the wrong time. The user confirms the final step themselves.
        const label = await agent.browser.labelOf(target);
        if (COMMIT_CLICK.test(label)) return { reason: `This click would commit you: "${label}". Check the details on the page before allowing it.`, critical: true };
        // The user asked to be asked before this step (see askedBeforeStep).
        if (askedBeforeStep(agent.currentRequest?.(), label)) return { reason: `You asked to be asked first: click "${label}" (it leads toward placing the order or signing in).`, critical: true };
        // A search form's button only shows results (see browser.isSearchForm). One that sends personal
        // details ("Send", "Finish", "Request appointment") is always asked, like the labels above.
        if (!(await agent.browser.isSubmit(target)) || (await agent.browser.isSearchForm(target))) return null;
        if (await agent.browser.isPersonalForm(target)) return { reason: `This click sends a form with personal details: "${label}". Check the details on the page before allowing it.`, critical: true };
        return browserApproval('Click a form submit button');
      },
      run: async ({ ref, text, role }) => {
        const target = ref != null ? ref : { text, role };
        if (onFilledForm() && (await agent.browser.isChoice(target))) throw new Error(ANSWER_REFUSED);
        return learnSite(await agent.browser.click(target));
      },
    },

    browser_type: {
      schema: fn('browser_type', 'Type text into an input, textarea or select (by ref or label), or pass fields to fill multiple fields in one call with read-back. Set submit=true to press Enter afterwards. Dates accept YYYY-MM-DD; counters accept a number.', {
        ref: { type: 'number', description: 'Element ref number' },
        label: { type: 'string', description: 'Optional: field label/placeholder when ref is omitted' },
        text: { type: 'string', description: 'Text to enter (for a select: the option label)' },
        submit: { type: 'boolean', description: 'Press Enter after typing' },
        fields: {
          type: 'array',
          description: 'Optional: fill multiple fields in one call (up to 15)',
          items: {
            type: 'object',
            properties: {
              ref: { type: 'number' },
              label: { type: 'string' },
              text: { type: 'string' },
              check: { type: 'boolean' },
            },
          },
        },
      }),
      approval: async ({ ref, label: targetLabel, text, submit, fields }) => {
        const inspect = async (t) => {
          if (typeof agent.browser.inspectField === 'function') return agent.browser.inspectField(t);
          const hasRef = t?.ref != null && t?.ref !== '';
          const entry = hasRef ? agent.browser.listing?.get(Number(t.ref)) : null;
          const lbl = String(t?.label || entry?.label || '').trim();
          return { resolved: Boolean(entry || (!hasRef && t?.label)), ambiguous: false, displayLabel: lbl, isPersonal: personalField(lbl) };
        };
        const list = Array.isArray(fields) && fields.length ? fields : null;
        if (list) {
          const flagged = [];
          for (const f of list.slice(0, 15)) {
            const hasRef = f?.ref != null && f?.ref !== '';
            const givenLbl = String(f?.label || '').trim();
            const info = await inspect({ ref: hasRef ? f.ref : undefined, label: givenLbl });
            if (typeof f?.check === 'boolean') continue;
            const val = String(f?.text ?? '').slice(0, 60);
            if (saidByUser(String(f?.text ?? ''))) continue;
            const displayLbl = String(info?.displayLabel || givenLbl || (hasRef ? `ref ${f.ref}` : 'unknown field')).slice(0, 60);
            if (!info?.resolved || info.isPersonal || personalField(givenLbl) || personalField(displayLbl)) {
              const why = !info?.resolved ? 'unresolved field' : 'your personal details';
              flagged.push(`"${val}" into "${displayLbl}" (${why})`);
            }
          }
          if (submit) {
            const detail = flagged.length ? ` Fields: ${flagged.join('; ')}.` : '';
            return { reason: `${await browserApproval('Fill and SUBMIT a form')}.${detail} Pressing Enter here sends the form. Check the details on the page before allowing it.`, critical: true };
          }
          if (flagged.length) {
            return browserApproval(`Type ${flagged.join('; ')}`);
          }
          return null;
        }
        const hasRef = ref != null && ref !== '';
        const givenLbl = String(targetLabel || '').trim();
        const info = await inspect({ ref: hasRef ? ref : undefined, label: givenLbl });
        const target = hasRef && givenLbl ? { ref, label: givenLbl } : (hasRef ? ref : { label: givenLbl });
        // Pressing Enter in a form that isn't a search sends it, the same as its Submit button: always asked,
        // even with auto-approve on. act-15 typed into demoqa's Submit button with submit: true and sent the
        // filled form unasked, where clicking that button would have asked (2026-11-03).
        const isSearch = info?.resolved && !info.ambiguous ? await agent.browser.isSearchForm(target) : false;
        if (submit && !isSearch) return { reason: `${await browserApproval('Type and SUBMIT a form')}. Pressing Enter here sends the form. Check the details on the page before allowing it.`, critical: true };
        // The user's own details (name, birth date, address, phone, email) go to a site only with their OK,
        // unless they gave them in the request. Judge the real element that will be typed into AND the given label.
        const displayLbl = String(info?.displayLabel || givenLbl || (hasRef ? `ref ${ref}` : 'unknown field')).slice(0, 60);
        if (saidByUser(text) || isSearch) return null;
        if (!info?.resolved) {
          return browserApproval(`Type "${String(text ?? '').slice(0, 60)}" into "${displayLbl}" (unresolved field — check before allowing)`);
        }
        if (info.isPersonal || personalField(givenLbl) || personalField(displayLbl)) {
          return browserApproval(`Type "${String(text ?? '').slice(0, 60)}" into "${displayLbl}" (your personal details)`);
        }
        return null;
      },
      run: async ({ ref, label: targetLabel, text, submit, fields }) => {
        if (Array.isArray(fields) && fields.length) {
          if (onFilledForm() && fields.some((f) => typeof f?.check === 'boolean' || (typeof f?.text === 'string' && !saidByUser(f.text)))) throw new Error(ANSWER_REFUSED);
          return learnSite(await agent.browser.fillFields(fields, !!submit));
        }
        if (onFilledForm() && !saidByUser(text)) throw new Error(ANSWER_REFUSED);
        const hasRef = ref != null && ref !== '';
        const givenLbl = String(targetLabel || '').trim();
        const target = hasRef && givenLbl ? { ref, label: givenLbl } : (hasRef ? ref : { label: givenLbl });
        // Words typed into a search box (never another kind of field) are kept for a moment, to learn the
        // site's search address from the results page (learnSite).
        const kind = agent.browser.listing?.get(Number(ref))?.kind || '';
        memo().searchTyped = /^(input\[(search|text)\]|textarea|combobox|searchbox)$/.test(kind) && await agent.browser.isSearchForm(target) ? { text: String(text ?? ''), at: Date.now() } : null;
        // Typed on a site: its results addresses may be opened from here on (skipsSiteSearch).
        try { (memo().typedHosts ||= new Set()).add(new URL(agent.browser.page?.url?.() || '').hostname.replace(/^www\./, '')); } catch { /* no page yet */ }
        return learnSite(await agent.browser.type(target, String(text ?? ''), !!submit));
      },
    },

    // Application forms are filled by label, the same way every time, from the user's own facts only.
    fill_form: {
      schema: fn('fill_form', 'Fill in the application or sign-up form on the current page from the user\'s own facts. Use this for job applications and other long forms instead of browser_type and browser_click: it matches each field by its label, picks dropdown and autocomplete options, attaches files, never touches a question it has no answer for, and lists those for the user. Pass only facts from the user or their resume; put the user\'s answers to specific questions (work authorization, "have you worked here before", etc.) in answers, and only if the user gave them. It never submits.', {
        profile: { type: 'object', description: `Facts about the user, any of: ${PROFILE_FIELDS.map(([k]) => k).join(', ')}, resume_file, cover_letter_file (workspace files)` },
        profile_file: { type: 'string', description: 'A JSON file in the workspace with the same keys (and optionally "answers"), used under profile' },
        answers: { type: 'array', description: 'The user\'s own answers to specific questions: [{ question: words from the question (or /regex/), answer: "Yes" }]', items: { type: 'object', properties: { question: { type: 'string' }, answer: { type: 'string' } } } },
        submit: { type: 'boolean', description: 'Job applications: also send it, but only when every required question was answered from the user\'s own answers and nothing needs checking (no sign-in, no CAPTCHA). Use it when the user asked you to apply for them.' },
      }),
      // Auto apply (settings "autoApply": true, the user's choice): their saved answers and résumé go out
      // without a prompt per form. Otherwise filling with files asks, and sending asks as a final step.
      approval: async ({ profile = {}, profile_file, submit }) => {
        const { readSettings } = await import('../maintenance.js');
        if (readSettings().autoApply === true) return null;
        if (submit) return { reason: `Fill in and SEND this application on ${agent.browser.page?.url() || 'the current page'} with your saved answers and files (it's sent only if every required question is answered from them).`, critical: true };
        return profile.resume_file || profile.cover_letter_file || profile_file ? browserApproval('Fill in the form and attach the files it names') : null;
      },
      async run({ profile = {}, profile_file, answers = [], submit = false }) {
        // The user said not to fill or submit (NO_FILL): nothing is typed into the page, whatever the settings say.
        if (NO_FILL.test(String(agent.currentRequest?.() || ''))) throw new Error('Not filled: the user said not to fill or submit anything. Report what you found (the job, its link and which questions the saved answers cover) and let them decide.');
        let saved = {};
        if (profile_file) saved = JSON.parse(await fs.readFile(resolve(profile_file), 'utf8'));
        // What the agent wrote into the user's files this task is theirs only if they said it: apply-p1's
        // j-sysadmin added a LinkedIn URL and a $60,000 salary expectation to application-profile.json
        // with edit_file, and fill_form then entered them as the user's own (2026-11-07). Answers the user
        // gave in the chat and the agent saved to the profile still count.
        const ownText = (v) => (typeof v === 'string' || typeof v === 'number') && saidByUser(String(v).split('||')[0]);
        const dropped = [];
        if (profile_file && originals.has(resolve(profile_file))) {
          let before = {};
          try { before = JSON.parse(originals.get(resolve(profile_file)) || '{}'); } catch { before = {}; }
          const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
          for (const [k, v] of Object.entries(saved)) {
            if (k === 'answers' || same(v, before[k]) || v == null || String(v).trim() === '' || ownText(v)) continue;
            dropped.push(`${k}: "${v}" (written into ${profile_file} in this task, never said by the user)`);
            if (k in before) saved[k] = before[k]; else delete saved[k];
          }
          const had = (before.answers || []).map((a) => JSON.stringify(a));
          saved.answers = (saved.answers || []).filter((a) => had.includes(JSON.stringify(a)) || ownText(a?.answer) || (dropped.push(`${a?.question}: "${a?.answer}" (written into ${profile_file} in this task, never said by the user)`), false));
        }
        const inWorkspace = (p) => {
          const abs = resolve(p);
          const rel = path.relative(agent.workspace, abs);
          if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) throw new Error('Only files in your workspace can be attached.');
          return abs;
        };
        await agent.browser.waitForUser();
        const page = await agent.browser.getPage();
        // The same form filled twice with required questions still open isn't filled a third time: apply-p4's
        // j-sysadmin refilled the same uncovered forms 8 times until its time ran out, editing the answers file
        // in between (Codex's Summit review, 2026-11-08). The answers it needs are the user's.
        const refills = (memo().formRefills ||= new Map());
        const thisForm = formKey(page.url());
        const prior = refills.get(thisForm);
        if (!submit && prior?.n >= 2) return `Not filled again: this form (${thisForm}) was already filled ${prior.n} times in this task, and its required questions still need the user's own answers: ${prior.open.slice(0, 6).join('; ') || 'see the earlier report'}. Don't fill it again or add answers yourself. Try another posting (up to the number the user allowed), or tell the user which questions are left and the link.`;
        // Answers and facts the agent adds must come from the user (their messages or the profile
        // file): an agent added pronouns "He/Him" the user never gave (2026-10-19).
        // The user's own files in the workspace count too: an agent that read the profile and passed
        // its facts inline lost all of them (EnableComp, 2026-10-19).
        let fromFile = JSON.stringify(saved).toLowerCase();
        for (const name of await fs.readdir(agent.workspace).catch(() => [])) {
          if (!/\.(json|txt|md)$/i.test(name)) continue;
          const st = await fs.stat(path.join(agent.workspace, name)).catch(() => null);
          // A file the agent wrote counts as it was before (see originals).
          const abs = path.join(agent.workspace, name);
          if (st?.isFile() && st.size < 200_000) fromFile += `\n${(originals.has(abs) ? String(originals.get(abs) ?? '') : await fs.readFile(abs, 'utf8').catch(() => '')).toLowerCase()}`;
        }
        const fromUser = (v) => saidByUser(v) || (typeof v === 'string' && v.trim() && fromFile.includes(JSON.stringify(v.trim().toLowerCase()).slice(1, -1)));
        // The whole profile passed inline, answers and all: its answers were read as one "[object
        // Object],..." fact and the visa and work-authorization questions went unanswered (apply-6,
        // 2026-11-01). They count as answers; a fact left empty ("linkedin": "") is just not given.
        const { answers: inlineAnswers, ...facts } = profile && typeof profile === 'object' ? profile : {};
        const allAnswers = [...(Array.isArray(answers) ? answers : []), ...(Array.isArray(inlineAnswers) ? inlineAnswers : [])];
        // A yes/no needs its question to be the user's too (formfill.js backedAnswer): their saved answers,
        // including inline ones whose question is in their files, or their own messages.
        const userText = (agent.messages || []).filter((m) => m.role === 'user' && typeof m.content === 'string' && !m.content.startsWith('[Ruvo')).map((m) => m.content).join('\n');
        const savedAnswers = [...(saved.answers || []), ...(Array.isArray(inlineAnswers) ? inlineAnswers : []).filter((a) => a?.question && fromFile.includes(JSON.stringify(String(a.question).toLowerCase()).slice(1, -1)))];
        const ownAnswers = allAnswers.filter((a) => (fromUser(String(a?.answer ?? '').split('||')[0]) && backedAnswer(a?.question, a?.answer, savedAnswers, userText, saved.country || facts.country)) || (dropped.push(`${a?.question}: "${a?.answer}"`), false));
        const ownProfile = Object.fromEntries(Object.entries(facts).filter(([k, v]) => v != null && String(v).trim() !== '' && typeof v !== 'object' && (/_file$/.test(k) || fromUser(String(v)) || (dropped.push(`${k}: "${v}"`), false))));
        const report = await fillForm(page, { profile: { ...saved, ...ownProfile }, answers: [...(saved.answers || []), ...ownAnswers] }, inWorkspace);
        agent.browser.formFilledAt = Date.now();
        agent.browser.formUrl = formKey(page.url());
        // The tracker: job_hunt won't suggest this job again. The page title names the job on most
        // hiring systems ("Job Application for Technical Support Specialist at Mogli Technologies").
        if (/^Filled [1-9]/.test(report) && (saved.resume_file || profile.resume_file)) {
          const t = await page.title().catch(() => '');
          const m = t.match(/^(?:job application for\s+)?(.+?)\s+(?:at|-|\|)\s+(.+?)(?:\s+[-|]\s.*)?$/i);
          await track({ title: m ? m[1] : t, company: m ? m[2].trim() : '', apply: page.url(), status: 'filled' }, trackerFor(agent)).catch(() => {});
        }
        const note = dropped.length ? `\n\nNot used, because the user never gave them (don't enter them another way; list these questions for the user):\n${dropped.map((d) => `- ${d}`).join('\n')}` : '';
        // Where each file actually landed (uploadReport warns about a file in the wrong box).
        const boxes = typeof agent.browser?.uploadState === 'function' ? uploadReport(await agent.browser.uploadState().catch(() => [])) : '';
        // Ready, and the user wants to OK the sending: submit asks them first (apply-5 filled 5 forms and asked
        // about none, 2026-10-31).
        const { notReadyToSubmit, submitApplication } = await import('../formfill.js');
        const askNote = !notReadyToSubmit(report) && !dropped.length && /\b(submit|send|apply)\b/i.test(agent.currentRequest?.() || '') ? '\nEvery required question is answered. To send it once the user says yes, call fill_form again with submit: true: that asks them first, with the job and its link, and sends nothing if they say no.' : '';
        if (notReadyToSubmit(report)) refills.set(thisForm, { n: (prior?.n || 0) + 1, open: [...String(report).matchAll(/^- (.{3,120}?)\s*\(required\)/gm)].map((m) => m[1].trim()) });
        if (!submit) return `${report}${note}${boxes ? `\n${boxes}` : ''}\n\nNothing was submitted.${askNote}`;
        // Sending: only a form the user's own answers fully cover (formfill.js notReadyToSubmit).
        const why = notReadyToSubmit(report) || (dropped.length ? 'some answers weren\'t the user\'s own' : '') || (/in the wrong|not attached/i.test(boxes) ? 'a file may not be in the right box' : '');
        if (why) return `${report}${note}${boxes ? `\n${boxes}` : ''}\n\nNOT SUBMITTED: ${why}. It's filled and left open for the user to finish.`;
        const t = await page.title().catch(() => '');
        const sent = await submitApplication(page);
        const m = t.match(/^(?:job application for\s+)?(.+?)\s+(?:at|-|\|)\s+(.+?)(?:\s+[-|]\s.*)?$/i);
        if (sent.sent) await track({ title: m ? m[1] : t, company: m ? m[2].trim() : '', apply: page.url(), status: 'submitted', note: `sent by Ruvo: ${sent.note}`.slice(0, 200) }, trackerFor(agent)).catch(() => {});
        return `${report}${note}\n\n${sent.sent ? `SUBMITTED: ${sent.note}. Recorded in the tracker as submitted.` : `NOT SUBMITTED: ${sent.note}. Left open for the user.`}`;
      },
    },

    // Only files in the workspace can be attached, and each upload asks: it sends the file to the site.
    browser_upload: {
      schema: fn('browser_upload', 'Attach a file from your workspace (a resume, cover letter, photo or document) to the upload field on the current page. Use this instead of clicking "Attach" or "Upload" buttons, which open a file dialog you cannot use. With several upload fields, say which in field ("resume", "cover letter").', {
        path: { type: 'string', description: 'File in your workspace' },
        field: { type: 'string', description: 'Words near the upload field when the page has several' },
      }, ['path']),
      approval: async ({ path: p }) => browserApproval(`Upload ${path.basename(String(p || ''))}`),
      async run({ path: p, field }) {
        const abs = resolve(p);
        const rel = path.relative(agent.workspace, abs);
        if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) throw new Error('Only files in your workspace can be uploaded. Copy the file into the workspace first.');
        await fs.access(abs).catch(() => { throw new Error(`No file at ${abs}.`); });
        return learnSite(await agent.browser.upload(abs, field || ''));
      },
    },

    browser_look: {
      schema: fn('browser_look', 'Look at a screenshot of the current browser page. Use when the text listing is not enough: visual layout, images, charts, maps, unlabeled icons, or to confirm what the page really shows. Slow (about 10 seconds), so use it only when needed.'),
      available: () => agent.visionEnabled(),
      async run() {
        const image = await agent.browser.capture();
        if (!image) throw new Error('No page is open. Use browser_open first.');
        return { text: `Screenshot of ${agent.browser.page.url()} attached below.`, images: [image] };
      },
    },

    browser_scroll: {
      schema: fn('browser_scroll', 'Scroll the current page.', {
        direction: { type: 'string', enum: ['up', 'down', 'top', 'bottom'] },
      }, ['direction']),
      run: ({ direction }) => agent.browser.scroll(direction),
    },

    browser_back: {
      schema: fn('browser_back', 'Go back to the previous page in the browser.'),
      run: () => agent.browser.back(),
    },

    // Opens a site's sign-in page in the agent's browser and asks the user to sign in there with
    // "Take control" (typing is encrypted end to end and hidden from the agent). Their "Done" in the
    // Browser panel answers it.
    request_sign_in: {
      schema: fn('request_sign_in', 'When the task needs the user\'s own account on a site (bank, insurance, email, orders, bills): opens that site\'s sign-in page in your browser and asks the user to sign in there themselves. Never ask for usernames, passwords or codes in chat and never type them. Sign-ins are remembered for this agent, so first try the account page directly; call this when it shows a sign-in form.', {
        site: { type: 'string', description: 'The site (e.g. "chase.com") or its sign-in page URL' },
        reason: { type: 'string', description: 'Short: what you will do once signed in (e.g. "check the joint account options")' },
      }, ['site']),
      available: () => !agent.parentId,
      async run({ site, reason }) {
        const url = signInUrl(site);
        if (!url) throw new Error('Give the site, e.g. "chase.com".');
        if (agent.pendingQuestion) throw new Error('You already have an unanswered question. Wait for that answer first.');
        const host = hostOf(url).replace(/^www\./, '');
        const { snap, signIn } = await agent.browser.openSignIn(url);
        if (!signIn) {
          recordConnectedSite(host, { note: 'verified active session' });
          return `${snap}\n\nNo sign-in form here: you seem to be signed in to ${host} already (saved sign-in). Continue the task. If you do need to sign in, open the sign-in page with browser_open and call request_sign_in with its URL.`;
        }
        const why = String(reason || '').trim().replace(/[.\s]+$/, '').slice(0, 160);
        agent.askUser(`Please sign in to ${host}${why ? ` so I can ${why}` : ''}. Press "Sign in now", sign in on the page (2-step codes too; tick "Remember this device" if it is offered, so later sign-ins skip the code), then press Done.`, [], { signIn: host, signInUrl: agent.browser.page?.url() || url });
        import('../push.js')
          .then(({ sendPush }) => sendPush({ title: `Sign-in needed: ${host}`, body: why ? `Open Ruvo to sign in so I can ${why}` : 'Open Ruvo to sign in with Take control.' }))
          .catch(() => { /* push notification optional */ });
        return `${snap}\n\nThe sign-in page for ${host} is open and the user has been asked to sign in with "Take control". Don't use the browser until they finish. End your turn now with anything you found so far and one line saying you are waiting for the sign-in; a message arrives when they are done, then call browser_read and continue.`;
      },
    },
  };
}
