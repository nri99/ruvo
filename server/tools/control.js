// How the agent works: asking the user, waiting, past task traces, more tools and the plan.
// Moved unchanged from tools.js's createToolList (2026-11-20, one area per file); ctx carries the helpers and imports
// these tools share (built in tools.js). Keep each tool's text as it is: its name, description and inputs are what
// the model sees (scripts/tool-list-test.mjs).
export default function controlTools(ctx) {
  const { agent, asksInWords, fn, hostOf, resolve, signInUrl, workMinutesLeft } = ctx;
  return {
    ask_user: {
      schema: fn('ask_user', 'Ask the user one short question when the request is ambiguous in a way that changes the result (which account, which dates, which file, which of two readings they mean). Do not ask about things you can find out yourself with tools. The question appears in their app (and as a notification); keep working on everything that does not depend on the answer, which arrives later as a new message.', {
        question: { type: 'string', description: 'One clear question' },
        options: { type: 'array', items: { type: 'string' }, description: 'Optional quick-reply choices (2-5 short options)' },
      }, ['question']),
      available: () => !agent.parentId, // helpers report to their parent instead
      run({ question, options }) {
        if (!question || String(question).trim().length < 5) throw new Error('Write the question in full.');
        if (agent.pendingQuestion) throw new Error('You already have an unanswered question. Wait for that answer before asking another; continue with other work meanwhile.');
        // Asking for the OK to do the last step: the step itself asks, with an Approve button, and goes
        // ahead in the same run once approved. act-2 asked "Should I click "Complete reservation"...?"
        // here after being told not to ask in words (2026-10-31).
        if (!agent.approvalAsked && asksInWords(agent.currentRequest?.() || '', String(question))) {
          throw new Error('Not asked: don\'t ask for the OK to do the last step with ask_user. Call the step itself now (click the final button such as Complete reservation, Place order or Submit, send the email, or for a filled application call fill_form again with submit: true): Ruvo pauses it and shows the user your step with an Approve button, so nothing happens without their OK. Use ask_user only for missing information or a choice between options.');
        }
        // Asking the user to sign in on the open sign-in page: show the sign-in card ("Sign in now").
        const pageUrl = agent.browser.page && !agent.browser.page.isClosed() ? agent.browser.page.url() : '';
        if (agent.browser.onSignInPage && pageUrl.startsWith('http') && /\b(sign|log)[\s-]?(in|on)\b|take control|credentials|password/i.test(question)) {
          const host = hostOf(pageUrl).replace(/^www\./, '');
          agent.askUser(`Please sign in to ${host}. Press "Sign in now", sign in on the page (2-step codes too; tick "Remember this device" if it is offered, so later sign-ins skip the code), then press Done.`, [], { signIn: host, signInUrl: pageUrl });
          return `The user has been asked to sign in to ${host} with "Take control". Don't use the browser until they finish. End your turn now; a message arrives when they are done, then call browser_read and continue.`;
        }
        agent.askUser(question, Array.isArray(options) ? options : []);
        return 'Question sent to the user. Continue with any work that does not depend on the answer. If nothing else can be done, end your turn with everything you have found so far (results, prices, links) and one line on what you are waiting for; their answer will arrive as a new message.';
      },
    },

    // Brief pause (1-30 seconds in any non-sandbox chat) or long-running pause (1-60 minutes in goal mode).
    wait: {
      available: () => !agent.sandbox,
      schema: fn('wait', 'Pause briefly in seconds (1 to 30, e.g. to let a video play or page update) or pause in minutes (1 to 60, only in long-running goal mode). Uses no computer resources while waiting.', {
        seconds: { type: 'number', description: 'How long to wait briefly, 1 to 30 seconds' },
        minutes: { type: 'number', description: 'How long to wait in goal mode, 1 to 60 minutes' },
        reason: { type: 'string', description: 'What you will do after waiting' },
      }),
      async run({ seconds, minutes, reason } = {}, ctx = {}) {
        const cleanReason = reason ? ` Now: ${String(reason).slice(0, 120)}` : '';
        if (seconds != null && Number(seconds) > 0 && !(Number(minutes) > 0)) {
          const s = Math.min(Math.max(Math.round(Number(seconds)), 1), 30);
          if (agent.workBudget > 0 && workMinutesLeft() < 1) {
            return `Not waiting: only about ${Math.max(workMinutesLeft(), 0)} minutes of work time are left. Give your final answer with the best result found.`;
          }
          agent.setActivity(`Waiting ${s}s${reason ? `, then: ${String(reason).slice(0, 80)}` : ''}`);
          await new Promise((resolve) => {
            const t = setTimeout(resolve, s * 1000);
            ctx.signal?.addEventListener('abort', () => { clearTimeout(t); resolve(); }, { once: true });
          });
          agent.setActivity(null);
          if (ctx.signal?.aborted) throw new Error('Stopped.');
          return `Waited ${s} seconds.${cleanReason}`;
        }
        if (minutes != null && Number(minutes) > 0) {
          if (!(agent.workBudget > 0)) {
            return 'Minute-level waits require long-running goal mode (workBudget > 0). Use seconds (1 to 30) for a brief pause in a normal chat.';
          }
          const leftMin = workMinutesLeft();
          const want = Math.min(Math.max(Math.round(Number(minutes) || 1), 1), 60);
          const m = Math.min(want, leftMin - 5);
          if (m < 1) return `Not waiting: only about ${Math.max(leftMin, 0)} minutes of work time are left. Give your final answer with the best result found.`;
          agent.setActivity(`Waiting ${m} min${reason ? `, then: ${String(reason).slice(0, 80)}` : ''}`);
          await new Promise((resolve) => {
            const t = setTimeout(resolve, m * 60000);
            ctx.signal?.addEventListener('abort', () => { clearTimeout(t); resolve(); }, { once: true });
          });
          agent.setActivity(null);
          if (ctx.signal?.aborted) throw new Error('Stopped.');
          return `Waited ${m} minutes (it is now ${new Date().toLocaleString('en-US', { weekday: 'short', hour: 'numeric', minute: '2-digit' })}). About ${leftMin - m} minutes of work time are left.${reason ? ` Now: ${reason}` : ''}`;
        }
        throw new Error('Specify seconds (1 to 30) or minutes (1 to 60, in goal mode).');
      },
    },

    // What happened in a past task, and Ruvo's own errors (trace.js, log.js): for finding why a task failed.
    task_trace: {
      schema: fn('task_trace', 'Look at how past tasks went: "list" the recent tasks (agent, model, time, steps, failures), "show" one task\'s steps with inputs, results, timings and the answer (the latest, or by id or agent name), "log" for Ruvo\'s recent errors and warnings, or "feedback" for what the user flagged as wrong in the app.', {
        command: { type: 'string', enum: ['list', 'show', 'log', 'feedback'], description: 'list, show, log or feedback' },
        id: { type: 'string', description: 'For show: a trace id from list (YYYY-MM-DD/...); empty = the latest' },
        agent: { type: 'string', description: 'Only tasks of the agent with this name' },
        limit: { type: 'number', description: 'How many tasks or log lines (default 10)' },
        full: { type: 'boolean', description: 'For show: longer results and expert findings' },
      }, ['command']),
      async run({ command, id, agent: who, limit, full }) {
        const { listTraces, readTrace, formatTrace } = await import('../trace.js');
        const n = Math.min(Math.max(Math.round(Number(limit) || 10), 1), 100);
        // What the owner flagged in the app (feedback.js): the improvement queue, most reported kind first.
        if (command === 'feedback') return (await import('../feedback.js')).formatFeedback({ limit: n });
        if (command === 'log') {
          const { log } = await import('../log.js');
          const lines = log.recent({ limit: n });
          return lines.length ? lines.map((l) => `${l.ts} ${l.level} [${l.area}] ${l.message}${l.trace ? ` (trace ${l.trace})` : ''}`).join('\n') : 'No errors or warnings logged.';
        }
        if (command === 'show') {
          const pick = id ? readTrace(id) : (() => { const r = listTraces({ limit: 1, agent: who }); return r[0] && readTrace(r[0].id); })();
          return pick ? formatTrace(pick, { full: !!full }) : `No task trace${id ? ` with id ${id}` : who ? ` for an agent named "${who}"` : ''} yet. Traces are written when a task finishes.`;
        }
        const rows = listTraces({ limit: n, agent: who });
        return rows.length ? rows.map((r) => `${r.id}  ${r.name} (${r.model}) ${r.status} ${r.seconds}s, ${r.toolCalls} calls${r.failed ? `, ${r.failed} failed` : ''}: ${r.request}`).join('\n') : 'No task traces yet. Traces are written when a task finishes.';
      },
    },

    more_tools: {
      schema: fn('more_tools', 'Your tool list was picked for this task. Call this when you need a tool that isn\'t in it: say what you need (e.g. "browser to fill a form", "email", "open a Windows app", "reminders", "loan math"), or "everything".', {
        need: { type: 'string', description: 'What you need to do that your current tools can\'t' },
      }, ['need']),
      available: () => !!agent.toolShortlist,
      run: ({ need }) => agent.expandTools(String(need || '')),
    },

    update_plan: {
      schema: fn('update_plan', 'Create or update your step-by-step plan, shown to the user as a checklist. Use for any task with 3+ steps; update statuses as you progress.', {
        steps: {
          type: 'array',
          description: 'The full list of steps',
          items: {
            type: 'object',
            properties: {
              step: { type: 'string' },
              status: { type: 'string', enum: ['pending', 'in_progress', 'done'] },
            },
            required: ['step', 'status'],
          },
        },
      }, ['steps']),
      run({ steps }) {
        if (!Array.isArray(steps)) throw new Error('steps must be an array');
        const clean = steps.map((s) => (typeof s === 'string' ? { step: s, status: 'pending' } : {
          step: String(s.step ?? s.text ?? ''),
          status: ['pending', 'in_progress', 'done'].includes(s.status) ? s.status : 'pending',
        }));
        agent.setPlan(clean);
        const done = clean.filter((s) => s.status === 'done').length;
        const cur = clean.find((s) => s.status === 'in_progress')?.step;
        return `Plan updated (${done}/${clean.length} done${cur ? `; in progress: ${cur.slice(0, 80)}` : ''}).`;
      },
    },
  };
}
