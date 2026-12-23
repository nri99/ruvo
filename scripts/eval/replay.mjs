// Replaying the answer checks on a saved lesson run. The checks (server/answerchecks.js and
// server/factcheck.js) are pure: given the request, a draft answer and the tool results seen so far,
// they decide whether the agent is sent back and with what note. A run's signature is everything they
// decided on every draft it wrote and every Python script it ran. When only the checks change and the
// signature computed with the new checks equals the one saved with the run, the agent would have got
// exactly the same nudges, so the run still counts for the release check (impact.mjs). The user asked
// for this (2026-10-23) after a round of measured check fixes cost two nights of full lesson runs.
//
// Everything answerchecks.js and factcheck.js export must be covered here: scripts/replay-test.mjs
// fails when a new export isn't listed in COVERED.
import crypto from 'node:crypto';
import * as checks from '../../server/answerchecks.js';
import * as fact from '../../server/factcheck.js';

// Exports this signature exercises. describeClaims and phoneBelongs only feed the fact-check log and
// unsupportedClaims; the rest are called below.
export const COVERED = {
  answerchecks: ['CALC_REQUEST', 'missingDraft', 'onlyInDraft', 'missingLinks', 'jobsMissingLinks', 'jobsLeftOut', 'claimsDone', 'DONE_NOTE', 'userOnlyFindings', 'cutBasedFindings', 'honestUnknownFindings', 'noBetterFindings', 'memoryFindings', 'phantomActFindings', 'readPriceFindings', 'unconfirmedStorePrices', 'storePricesWithoutCompare', 'isErrand', 'ratingsOutOfOrder', 'sortByRating', 'fitForm', 'dropUnreadYears', 'missingBudgetTotal', 'missingTotal', 'missedCheaper', 'newerModel', 'announcesNextStep', 'asksBeforeSearching', 'bareWaitingReply', 'signInDropsPrices', 'fewItemLinks', 'unnamedSources', 'asksInWords', 'clickAskedFor', 'handsStepBack', 'wantsSignIn', 'asksChosen', 'unlistedPhones', 'countClash', 'durationClash', 'missingDay', 'wrongLineCount', 'fixedEnding', 'offForm', 'asksForFile', 'actsOnSite', 'inventedHotels', 'realLinks', 'onlyInFile', 'cleanAnswer', 'unconfirmedNote', 'UNCONFIRMED_MARK', 'editedAfterLastRun', 'outputWithoutRun', 'testsSkipTarget', 'truncationExcuse', 'listedAndExcluded', 'selfDisqualified', 'DISQUALIFIED_NOTE'],
  factcheck: ['unsupportedClaims', 'worthChecking', 'workedOutValues', 'shownArithmetic', 'creditsAdded', 'unsourcedInputs', 'describeClaims', 'phoneBelongs', 'wrongDateSpans', 'backwardsVerdicts', 'totalsMismatch', 'scheduleOutOfOrder', 'couponProof', 'wrongWeekdays', 'hoursContradiction', 'computerContradictions', 'endsTodayClaims'],
};

const toolText = (c) => `${c.name} ${JSON.stringify(c.args || {})}\n${String(c.result || '')}`;
const safe = (f) => { try { return f(); } catch (e) { return `error: ${e.message}`; } };
const okAsked = (request, text) => safe(() => checks.asksInWords(request, text)) !== false;

// run: { request, drafts: [{ at, text }], toolCalls: [{ name, args, result }], findings: [string] }
// `at` is how many tool results the agent had when it wrote the draft. Old runs without drafts use the
// final answer after all tool calls. Returns a short hash.
// now: "today" for date checks; replaying saved answers passes the day they were saved, or a date
// change alone changes the decisions (it did, the day after the answers were frozen).
export function checkSignature(run, now = new Date()) {
  const request = String(run.request || '');
  const calls = run.toolCalls || [];
  const drafts = run.drafts?.length ? run.drafts : [{ at: calls.length, text: String(run.answer || '') }];
  const parts = [
    `calc:${checks.CALC_REQUEST.test(request)}`,
    `errand:${checks.isErrand(request)}`,
    `done-note:${checks.DONE_NOTE('X')}`,
    `unconfirmed-mark:${checks.UNCONFIRMED_MARK}`,
  ];
  for (const d of drafts) {
    const seen = calls.slice(0, d.at);
    const evidence = seen.map(toolText).join('\n');
    const pages = seen.map((c) => String(c.result || '')).filter((t) => /^URL: \S+/m.test(t)).map((t) => ({ url: t.match(/^URL: (\S+)/m)[1], text: t }));
    const written = seen.filter((c) => /^(write_file|create_document)$/.test(c.name)).map((c) => c.args?.content || '').join('\n');
    const text = String(d.text || '');
    const claims = safe(() => fact.unsupportedClaims(text, evidence, request, now));
    // Only when a link is swapped, so runs it doesn't touch keep their saved signatures.
    const real = Array.isArray(claims) ? safe(() => checks.realLinks(text, evidence, claims.filter((c) => c.kind === 'link').map((c) => c.value)).swapped) : [];
    parts.push(JSON.stringify({
      ...(Array.isArray(real) && real.length ? { real } : {}),
      claims: Array.isArray(claims) ? claims.map((c) => `${c.kind}|${c.value}|${c.actual || ''}|${c.approx ? 1 : 0}`).sort() : claims,
      worth: Array.isArray(claims) ? fact.worthChecking(claims) : null,
      unconfirmed: Array.isArray(claims) ? checks.unconfirmedNote(claims) : null,
      worked: safe(() => fact.workedOutValues(text, evidence)),
      clean: crypto.createHash('sha1').update(String(safe(() => checks.cleanAnswer(text)))).digest('hex').slice(0, 10),
      ...(safe(() => checks.fitForm(request, text)) ? { fit: true } : {}),
      ...(safe(() => checks.dropUnreadYears(text, evidence, request)) !== text ? { years: true } : {}),
      draft: safe(() => checks.missingDraft(request, text)),
      file: safe(() => checks.onlyInFile(request, text, written)),
      // Only when it fires, so runs judged before it existed keep their signature.
      ...(safe(() => checks.onlyInDraft(request, text, drafts.slice(0, drafts.indexOf(d)).map((x) => x.text))) === true ? { lost: true } : {}),
      links: safe(() => checks.missingLinks(request, text, evidence)),
      // Only when it sends the agent back, so runs it doesn't touch keep their saved signatures.
      ...((safe(() => checks.jobsMissingLinks(request, text, evidence)) || []).length ? { jobLinks: true } : {}),
      ...((safe(() => checks.jobsLeftOut(request, text, evidence)) || []).length ? { jobsLeft: true } : {}),
      ...(safe(() => checks.storePricesWithoutCompare(request, text, seen.map((c) => c.name))) === true ? { noCompare: true } : {}),
      // Only when it sends the agent back: store prices deal_search couldn't confirm (see unconfirmedStorePrices).
      ...((safe(() => checks.unconfirmedStorePrices(request, text, seen.filter((c) => c.name === 'deal_search').map((c) => String(c.result || '')).filter((t) => /each read from the store's own product page/.test(t)).join('\n'))) || []).length ? { storePrices: true } : {}),
      done: safe(() => checks.claimsDone(text)),
      order: safe(() => checks.ratingsOutOfOrder(request, text)),
      budget: safe(() => checks.missingBudgetTotal(request, text)),
      ...(safe(() => checks.missingTotal(request, text)) === true ? { total: true } : {}),
      cheaper: safe(() => checks.missedCheaper(request, text, pages)),
      // Only when it sends the agent back, so runs it doesn't touch keep their saved signatures.
      ...((safe(() => checks.newerModel(request, text, evidence)) || []).length ? { newer: true } : {}),
      ...(safe(() => checks.countClash(request, text)) ? { count: true } : {}),
      ...(safe(() => checks.durationClash(text)) ? { duration: true } : {}),
      ...(safe(() => checks.missingDay(request, text)) ? { day: true } : {}),
      announces: safe(() => checks.announcesNextStep(text)),
      hotels: safe(() => checks.inventedHotels(text, evidence)),
      // Only when it sends the agent back, so runs it doesn't touch keep their saved signatures.
      ...(okAsked(request, text) ? { asksInWords: true } : {}),
      // The button the agent asked about clicking, clicked for it (only with asksInWords, as in the agent).
      ...(okAsked(request, text) && safe(() => checks.clickAskedFor(text)) ? { clickAsked: true } : {}),
      ...(safe(() => checks.wrongLineCount(request, text)) ? { lines: safe(() => checks.wrongLineCount(request, text)) } : {}),
      ...(safe(() => checks.offForm(request, text)) ? { form: true } : {}),
      // Coding checks on the tool calls before this draft (2026-11-14): only when they send the agent back, so
      // runs they don't touch keep their saved signatures.
      ...(() => {
        const msgs = seen.map((c) => ({ role: 'assistant', tool_calls: [{ function: { name: c.name, arguments: c.args || {} } }] }));
        const files = Object.fromEntries(seen.filter((c) => ['write_file', 'edit_file'].includes(c.name) && c.args?.path && /test|spec/i.test(c.args.path)).map((c) => [c.args.path, String(c.args.content ?? c.args.new_text ?? '')]));
        const rerun = safe(() => checks.editedAfterLastRun(msgs));
        // Output shown for code that never ran (see outputWithoutRun): needs the run results, so the tool messages too.
        const unran = safe(() => checks.outputWithoutRun(text, seen.flatMap((c) => [
          { role: 'assistant', tool_calls: [{ function: { name: c.name, arguments: c.args || {} } }] },
          { role: 'tool', tool_name: c.name, content: c.status === 'denied' && !/^the user denied/i.test(String(c.result || '')) ? `The user denied this action. ${c.result || ''}` : String(c.result ?? '') },
        ])));
        const skip = safe(() => checks.testsSkipTarget(request, files));
        const cut = safe(() => checks.truncationExcuse(text, seen));
        const both = safe(() => checks.listedAndExcluded(text));
        const unfit = safe(() => checks.selfDisqualified(request, text));
        return { ...(typeof rerun === 'string' ? { rerun } : {}), ...(typeof unran === 'string' ? { unran } : {}), ...(skip && typeof skip === 'object' ? { testsSkip: skip.target } : {}), ...(Array.isArray(cut) && cut.length ? { cutExcuse: cut.length } : {}), ...(Array.isArray(both) && both.length ? { listedAndExcluded: both } : {}), ...(Array.isArray(unfit) && unfit.length ? { unfit: unfit.map((x) => x.phrase), unfitNote: checks.DISQUALIFIED_NOTE(unfit).length } : {}) };
      })(),
      ...(safe(() => checks.fixedEnding(request)) ? { ending: true } : {}),
      ...(safe(() => checks.asksChosen(request, text)) ? { chosen: true } : {}),
      // Only while a sign-in card is out and it sends the agent back (see signInDropsPrices).
      ...(seen.some((c) => /has been asked to sign in/.test(String(c.result || ''))) && safe(() => checks.signInDropsPrices(request, text, evidence)) === true ? { signInPrices: true } : {}),
      // Only when it sends the agent back (see unnamedSources).
      ...((safe(() => checks.unnamedSources(request, text)) || []).length ? { unnamed: true } : {}),
      // Only when it sends the agent back (see fewItemLinks).
      ...(safe(() => checks.fewItemLinks(request, text)) ? { fewLinks: true } : {}),
      ...(safe(() => checks.wantsSignIn(request, text, /\nSign-in page: /.test(String([...seen].reverse().find((c) => /^URL: /.test(String(c.result || '')))?.result || '')))) ? { signIn: true } : {}),
      ...(safe(() => checks.ratingsOutOfOrder(request, text) && checks.sortByRating(text)) ? { sorted: true } : {}),
      // Only with a question to the user out (an ask_user call before this draft), as in the agent.
      ...(seen.some((c) => c.name === 'ask_user') && safe(() => checks.bareWaitingReply(text, evidence)) === true ? { wait: true } : {}),
      // Only when it sends the agent back: a lookup asked about before any search (see asksBeforeSearching).
      ...(safe(() => checks.asksBeforeSearching(request, text, seen.map((c) => c.name))) === true ? { searchFirst: true } : {}),
    }));
  }
  // Python scripts: money back added to a cost, and prices typed in from memory (they stay flagged).
  const invented = new Set();
  calls.forEach((c, i) => {
    if (c.name !== 'run_python') return;
    const prior = calls.slice(0, i);
    const sources = `${request}\n${prior.filter((p) => p.name !== 'run_python').map(toolText).join('\n')}`;
    const added = safe(() => fact.creditsAdded(c.args?.code, sources));
    const unsourced = safe(() => fact.unsourcedInputs(c.args?.code, `${request}\n${prior.map(toolText).join('\n')}`, invented));
    if (Array.isArray(unsourced)) for (const v of unsourced) invented.add(Number(v).toFixed(2));
    parts.push(JSON.stringify({ py: i, added, unsourced }));
  });
  // The self-check's raw findings (what the reviewing model listed, before the filters).
  const f = run.findings || [];
  if (f.length) parts.push(JSON.stringify({ user: checks.userOnlyFindings(f), cut: checks.cutBasedFindings(f), unknown: checks.honestUnknownFindings(f) }));
  return crypto.createHash('sha1').update(parts.join('\n')).digest('hex').slice(0, 16);
}

// The signature input for a saved lesson result.
export const runFor = (task, r) => ({ request: task.task, drafts: r.drafts, toolCalls: r.toolCalls, findings: r.findings, answer: r.answer });
