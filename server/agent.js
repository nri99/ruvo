import { savePrompt } from './expertimatrix.js';
import { correctedOrNoted, cleanRunFindings, codeRateBacked, farZipCandidates, requestZip, testedValueFindings, thinkingAloud, zipAreaIssues } from './expertcheck.js';
import { BOOKING_CHANNEL_RULE, bookingChannelIssue, budgetMismatchIssues, expertCorrection, expertTiming, timingParts, logReview, wrongAreaIssues } from './expertcheck.js';
import { knownZipCenters, loadZipCenters } from './weather.js';
import { ownNumbersNote } from './claimsources.js';
import { ignoredInputs, ownNumbersOnly, provenValues, saidInFile } from './ownmath.js';
import { evidenceRecords, fileTotals, factEvidence, groundingIssues, assessGrounding, calculatedFacts, evidencePacket, REVIEW_GROUNDING_RULES } from './grounding.js';
import { readOwnItems } from './ownitems.js';
import {markAuthored,safeRecall,safePastMessages,rejectedAnswers} from './provenance.js';
// One agent: conversation history, the tool-calling loop, approvals and UI events.
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { cutOffNote, evidenceFrom, helperTip, resumeNote, turnReceipt } from './handoff.js';
import { capabilities, chat, clearAutoSticky, engineStatus, fastModelFor, isCloudModel, isToolsOnlyError, isToolsOnlyModel, planModelFor, reviewModelFor, settings, tierModelFor } from './llm.js';
import { heatStep, readHeat, waitForCooling } from './heat.js';
import { withTape } from './tape.js';
import { modelCorrection } from './llamacpp.js';
import { createTools, customTools } from './tools.js';
import { AgentBrowser } from './browser.js';
import { detectEnvironment, environmentText } from './environment.js';
import { addAboutMe, listPlaybooks, memoryForPrompt } from './knowledge.js';
import { memoryFacts } from './memory.js';
import { roleOf, ROLES } from './roles.js';
import { addLessons, lessonsFor, parseLessons, rateLessons } from './lessons.js';
import { pastTasksFor, rateTask, recordTask } from './pasttasks.js';
import { recipesFor, signInUrl } from './sites.js';
import { addFacts, factsFor } from './facts.js';
import { addRecord, recordsFor } from './records.js';
import { importFile, readStatement, recurring, summary as spendingSummary } from './transactions.js';
import { creditsAdded, describeClaims, shownArithmetic, unsourcedInputs, unsupportedClaims, workedOutValues, worthChecking } from './factcheck.js';
import { SEARCH_NUDGE } from './search.js';
import { slowGpuNote } from './gpumem.js';
import { editedAfterLastRun, outputWithoutRun, testsSkipTarget, truncationExcuse, listedAndExcluded, selfDisqualified, DISQUALIFIED_NOTE } from './answerchecks.js';
import { onlyInDraft, UNCONFIRMED_MARK, unconfirmedNote, CALC_REQUEST, bareWaitingReply, asksBeforeSearching, jobsLeftOut, unconfirmedStorePrices, storePricesWithoutCompare, signInDropsPrices, fewItemLinks, unnamedSources, missingDraft, missingLinks, jobsMissingLinks, claimsDone, DONE_NOTE, userOnlyFindings, cutBasedFindings, honestUnknownFindings, noBetterFindings, memoryFindings, phantomActFindings, readPriceFindings, isErrand, ratingsOutOfOrder, sortByRating, fitForm, dropUnreadYears, missingBudgetTotal, missingTotal, missedCheaper, newerModel, announcesNextStep, asksInWords, clickAskedFor, handsStepBack, wantsSignIn, asksChosen, unlistedPhones, countClash, durationClash, missingDay, wrongLineCount, fixedEnding, offForm, asksForFile, actsOnSite, inventedHotels, realLinks, onlyInFile, cleanAnswer } from './answerchecks.js';
export { offForm, missingDraft, missingLinks, claimsDone, userOnlyFindings, cutBasedFindings, honestUnknownFindings, isErrand, ratingsOutOfOrder, missingBudgetTotal, missedCheaper, announcesNextStep, inventedHotels, onlyInFile, cleanAnswer } from './answerchecks.js';
import { isOnline, outageKind, waitOnline } from './netcheck.js';
import { expand, GIVEN_FIGURES_SKIP, givenFigures, hintFor, MANY_THINGS, manyFirst, namedTools, shortlist } from './toolpicker.js';
import { samePlaceNote } from './sameplace.js';
import { fixLinks, pagesRead, withDealLinks, withLowPriceNote, withSources } from './sources.js';
import { extractRepoLessonsFromTurn, gitDiffPatch, gitDiffStat, listInstructionFiles, projectNotes, readRepoMemory, readScratchpad, recordRepoMemory, repoMap, writeScratchpad } from './projectnotes.js';
import { estimateCloudSavings } from './cost.js';
import {
  PLAN_HIDDEN_TOOLS,
  createCheckpoint,
  hookCommandSafety,
  isHooksTrusted,
  isToolBlockedInPlanMode,
  listCheckpoints,
  loadHooks,
  matchingHooksForEvent,
  normalizePermissionMode,
  runHooks,
  trustHooks,
} from './coderworkspace.js';
import { syntaxNote, verifyEditedFiles } from './syntaxcheck.js';
import { buildSelfReviewDiff, coderLoopHint, coderStopRuleViolation, coderTurnReceipt, commandOutputFailed, isNonVerifyCommand, preFinishDiffAudit, specTestCoverageGaps } from './coderintel.js';
import { applyWorktreeToWorkspace, createIsolatedWorktree, removeWorktree } from './worktree.js';
import { checkResearchAnswer } from './deepresearch.js';
import { recordConnectedSite } from './sitehealth.js';

const RESEARCH_SAFE_TOOLS = new Set(['research', 'lookup', 'web_search', 'fetch_url', 'update_plan', 'recall', 'more_tools']);
// Skips the redundant Expert Review LLM pass when deepResearch covered every sub-question, zero grounding/URL
// issues remain, and only pure research tools (plus optional .md/.txt report writes) ran in this turn.
export function canSkipExpertForVerifiedResearch({ deepResearch, claims, turnCalls, settings } = {}) {
  if (settings?.fastVerifiedResearch === false) return false;
  if (!deepResearch?.urls?.length) return false;
  if (!deepResearch.subQuestions?.length || deepResearch.coveredSubQuestions?.length !== deepResearch.subQuestions.length) return false;
  if (!Array.isArray(claims) || claims.length > 0) return false;
  const calls = Array.isArray(turnCalls) ? turnCalls : [];
  if (!calls.some((c) => c?.function?.name === 'research' || c?.function?.name === 'lookup')) return false;
  return calls.every((c) => {
    const name = c?.function?.name;
    if (RESEARCH_SAFE_TOOLS.has(name)) return true;
    if (name !== 'write_file') return false;
    let args = c?.function?.arguments || {};
    if (typeof args === 'string') { try { args = JSON.parse(args); } catch { /* ignore unparseable tool arguments */ args = {}; } }
    return /\.(md|txt)$/i.test(String(args.path || args.file || '').trim());
  });
}

const CLEAN_READONLY_TOOLS = new Set(['lookup', 'weather', 'places', 'directions', 'dates', 'units', 'money', 'web_search', 'fetch_url', 'research', 'travel_agent', 'deal_search', 'security', 'update_plan', 'recall', 'more_tools']);
const STRUCTURED_DATA_TOOLS = new Set(['lookup', 'weather', 'places', 'directions', 'security', 'travel_agent', 'deal_search']);
const FAILED_TOOL_OUTPUT_RE = /^(?:error|failed|not run|not read|not dived|couldn't|the user denied|stopped redundant|no results)\b|\bexited with code [1-9]\b/i;
const FINAL_ANSWER_TOOL = {
  type: 'function',
  function: {
    name: 'final_answer',
    description: 'Deliver the final plain-text answer to the user when no other tools may be called.',
    parameters: {
      type: 'object',
      properties: { answer: { type: 'string', description: 'The complete final answer for the user.' } },
      required: ['answer'],
    },
  },
};

// Skips unnecessary local Expert Review VRAM swaps on clean single-turn read-only tasks backed by structured
// tools (lookup/weather/places/directions/security/travel_agent/deal_search) that pass all deterministic checks.
export function canSkipExpertForVerifiedReadOnlyTurn({ role, claims, turnCalls, turnMessages, answer, request, settings } = {}) {
  if (settings?.fastVerifiedResearch === false) return false;
  if (role === 'coder') return false;
  if (!Array.isArray(claims) || claims.length > 0) return false;
  const text = String(answer || '').trim();
  if (text.length < 80) return false;
  const req = String(request || '');
  if (actsOnSite(req)) return false;
  if (missingDraft(req, text) || claimsDone(text)) return false;

  const calls = Array.isArray(turnCalls) ? turnCalls : [];
  if (!calls.length || calls.length > 6) return false;
  const names = calls.map((c) => c?.function?.name).filter(Boolean);
  if (names.length !== calls.length || names.some((n) => !CLEAN_READONLY_TOOLS.has(n))) return false;
  if (!names.some((n) => STRUCTURED_DATA_TOOLS.has(n))) return false;

  const toolMsgs = (Array.isArray(turnMessages) ? turnMessages : []).filter((m) => m?.role === 'tool');
  if (!toolMsgs.length) return false;
  for (const m of toolMsgs) {
    const out = String(m?.content || '').trim();
    if (out.length < 25 || FAILED_TOOL_OUTPUT_RE.test(out)) return false;
  }
  const combinedTools = toolMsgs.map((m) => String(m?.content || '')).join('\n');
  if (missingLinks(req, text, combinedTools)) return false;
  if (names.includes('lookup') && /https?:\/\/\S+/.test(combinedTools) && !/https?:\/\/\S+/.test(text)) return false;
  if ((names.includes('travel_agent') || names.includes('deal_search')) && /\$\s?\d/.test(combinedTools)) {
    const hasPriceOrHonestNone = /\$\s?\d/.test(text) || /\b(?:none|no flights?|no options?|nothing)[^.\n]{0,40}\b(?:under|within|met|below|budget)\b/i.test(text);
    if (!hasPriceOrHonestNone) return false;
  }
  return true;
}
import { claimKey, priorClaim, startClaim, finishClaim, priorClaimNote } from './claims.js';
import { withToolStatus } from './toolstatus.js';
import { failed } from './log.js';

// A record's amount, kept only when the user's own text has that number ("15.49", "$15", "40.00" for "$40").
// "I pay for Netflix Standard" had no price, yet the record got the prompt example's $15.49 (2026-10-23).
export function amountUserWrote(amount, text) {
  const n = parseFloat(String(amount || '').replace(/[$,\s]/g, ''));
  if (!Number.isFinite(n) || n <= 0) return undefined;
  const said = [...String(text || '').replace(/,(?=\d{3}\b)/g, '').matchAll(/\d+(?:\.\d+)?/g)].map((m) => parseFloat(m[0]));
  return said.some((x) => Math.abs(x - n) < 0.005) ? String(amount).trim() : undefined;
}

// A page's site and path, without the query string: the same results page however it's asked for.
export function pageKey(url) {
  try { const x = new URL(url); return `${x.hostname.replace(/^www\./, '')}${x.pathname.replace(/\/+$/, '')}`; } catch { return ''; }
}

// Whether a tool call re-reads a results page deal_search already read: fetch_url or browser_open of
// that exact address, or a script (curl, Python requests) naming the same site and path. Opening it in the
// browser to act there ("go to the booking page for it") is the task, not a re-read: act-5's Google Flights
// task was turned back three times and never reached the booking page.
export function rereadsResultsPage(name, args, dealUrls, request = '') {
  if (!dealUrls?.size) return false;
  if (name === 'browser_open' && actsOnSite(request)) return false;
  if (['fetch_url', 'browser_open'].includes(name)) return dealUrls.has(String(args?.url || '').trim());
  if (!['run_command', 'run_python'].includes(name)) return false;
  const urls = String(args?.command || args?.code || '').match(/https?:\/\/[^\s"'`)<>\\]+/g) || [];
  const keys = new Set([...dealUrls].map(pageKey));
  return urls.some((u) => keys.has(pageKey(u)));
}
// Why it was turned back. Asked to act on the site, the step is browser_open: act-6's flight task tried
// fetch_url on Google Flights, was turned back, and answered without going to the booking page (2026-11-01).
// 2026-11-10, real car run: history was condensed, the deal_search result was no longer "above", and the
// agent opened the same results page seven times for ten minutes. When its copy is gone (or it comes back
// a second time) the saved result is handed over again instead of pointed at.
export function rereadNote(request, saved = '') {
  const again = saved ? `\n\nThe deal_search result, again (answer from it; the page will not be opened):\n${String(saved).slice(0, 7000)}` : '';
  if (again && !actsOnSite(request)) return 'Not read: deal_search already read this results page. Answer from its results below; open a single listing or booking page only to check one option.' + again;
  return (actsOnSite(request)
    ? 'Not read: fetch_url only reads a page, and deal_search already read this one. To go on to the booking page as the user asked, open the link with browser_open and click the option on the page.'
    : 'Not read: deal_search already read this results page, and its results (prices, links, fees) are in that tool result above. Answer from them; open a single listing or booking page only to check one option.') + again;
}
// The saved deal_search result to hand over again, or '': only when the agent's own copy is gone from its
// history, or on its second time back (once).
export function rereadSupply(evidence = [], messages = [], times = 1) {
  const saved = [...evidence].reverse().find((e) => /^deal_search /.test(String(e)));
  if (!saved) return '';
  const mark = String(saved).split('\n').find((l) => /^\d+\. .*\$\d/.test(l)) || String(saved).split('\n')[1] || '';
  const live = !!mark && messages.some((m) => m.role === 'tool' && String(m.content || '').includes(mark));
  return !live || times === 2 ? String(saved) : '';
}

// Every fact-check flag, with its context, for finding false alarms (kept under 5 MB).
const FACTCHECK_LOG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'data', 'logs', 'factcheck.jsonl');
function logFactCheck(agent, claims, answer, evidence, sentBack) {
  try {
    fs.mkdirSync(path.dirname(FACTCHECK_LOG), { recursive: true });
    if (fs.existsSync(FACTCHECK_LOG) && fs.statSync(FACTCHECK_LOG).size > 5 * 1048576) fs.renameSync(FACTCHECK_LOG, `${FACTCHECK_LOG}.old`);
    fs.appendFileSync(FACTCHECK_LOG, `${JSON.stringify({ ts: new Date().toISOString(), agent: agent.name, request: agent.currentRequest().slice(0, 200), sentBack, claims: describeClaims(claims, answer, evidence) })}\n`);
  } catch { /* logging must never break a task */ }
}

// Markdown answer -> one plain line for a notification.
const plainText = (s) => String(s || '').replace(/```[\s\S]*?```/g, ' ').replace(/[#*_`>|]+/g, ' ').replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/\s+/g, ' ').trim();

const MAX_STEPS = 150;
const GOAL_MAX_STEPS = 600; // with a work budget ("keep working" mode)
const GOAL_CONTINUES = 2; // times a goal-mode agent is asked whether more work would improve the result
const PROGRESS_EVERY = 20; // steps between progress checks
const MAX_EVENTS = 800;
const MAX_FILE_CHANGES = 200;
const TOOL_RESULT_LIMIT = 10000;
// A model bigger than RAM reads ~60 tokens a second at 8K+ context: each 10,000-character result cost it
// about a minute (Qwen3.8-Flash-Next, 2026-11-12). Results it sees are cut at 6,000.
const SLOW_TOOL_RESULT_LIMIT = 6000;
export const resultLimit = (caps) => (caps?.slow ? SLOW_TOOL_RESULT_LIMIT : TOOL_RESULT_LIMIT);
const MAX_PLAN_NUDGES = 2;
export const STUCK_WRAP_UP = 2; // clicks or scrolls refused as not working before the agent must answer
// The note that sends the agent back after a review found unmet requirements.
const LATE_LOOKUP = /^(web_search|fetch_url|research|deal_search|travel_agent|places|job_hunt|job_search|browser_open|browser_scroll)$/;
const selfCheckNote = (missing) => `[Ruvo self-check] Your work does not fully meet the request yet:\n${missing.map((m) => `- ${m}`).join('\n')}\nFix these now (use tools as needed), then give your final summary. For an unsupported claim, spend at most two tool calls checking it; if you can't confirm it, remove it or mark it as unconfirmed rather than searching further (a research task once timed out chasing one such detail after its answer was already done). Your final summary is the complete answer for the user, with no remarks about the review.`;
// Whether a deal_search kind can answer the request: weekly grocery ads don't answer restaurant, fast-food
// or takeout deals (see researchBrake).
export function dealFitsRequest(kind, request = '') {
  if (kind !== 'grocery') return true;
  return !/\b(restaurants?|fast[- ]?food|takeout|take-out|drive[- ]?thru|dine|dining|happy hour|value meals?|combos?|menu|BOGO|app deals?|delivery)\b/i.test(request);
}

// Requests worth an expert plan (expertPlan): comparisons, totals, budgets, plans and decisions, or long
// multi-part requests. Short lookups ("weather tomorrow?") go straight to work: planning costs a model swap.
export function needsExpertPlan(task) {
  const t = String(task || '');
  const words = t.split(/\s+/).filter(Boolean).length;
  if (words < 12) return false;
  return words >= 45 || /\b(compare|comparison|cheapest|best|total|calculate|budget|plan|itinerary|schedule|decide|should i|pros and cons|which (?:one|is)|step[- ]by[- ]step|optimi[sz]e|strategy|figure out|analy[sz]e|recommend)\b/i.test(t);
}

// Test runs (workspaces/eval: lessons, benchmarks) never change the user's real data: a lesson's "remind
// me tomorrow at 9" once left a real reminder that would have gone to their phone. True for a call that
// would write it (a reading call, or any call outside a test workspace, is false).
const WRITES_USER_DATA = { transactions: (a) => a.action === 'import', records: (a) => !['list', 'upcoming', 'search', 'get'].includes(a.action), schedule: (a) => a.action !== 'list', watch_price: (a) => a.action !== 'list', email: (a) => ['draft', 'send'].includes(String(a.action).toLowerCase()) };
export function keptOutOfTests(name, args, workspace) {
  return !!WRITES_USER_DATA[name]?.(args || {}) && /[\\/]workspaces[\\/]eval[\\/]/i.test(String(workspace || ''));
}
// Tools a practice run (sandbox) may never use: they change the user's accounts, data or schedules.
// Longest a call may take, in seconds (agent.runTool); others have their own limits or none.
const TOOL_LIMITS_S = { web_search: 90, fetch_url: 180, download_file: 300, deal_search: 300, job_search: 150, job_hunt: 420, email: 150, request_sign_in: 180, read_document: 180, search_my_files: 60, recall: 30 };
const SANDBOX_BLOCKED = new Set(['email', 'records', 'transactions', 'schedule', 'remember', 'watch_price', 'request_sign_in', 'ask_user', 'save_tool', 'delegate', 'browser_type', 'browser_upload', 'fill_form', 'run_command', 'run_python', 'sandbox_window']);
// Tools that need the internet: checked for an outage before they run (netcheck.js).
const NET_TOOLS = new Set(['weather', 'directions', 'places', 'lookup', 'web_search','fetch_url', 'research', 'download_file', 'deal_search', 'job_search', 'job_hunt', 'travel_agent', 'browser_open', 'request_sign_in', 'email', 'watch_price']);
const BROWSER_TOOLS = new Set(['browser_open', 'browser_read', 'browser_data', 'browser_click', 'browser_type', 'browser_upload', 'fill_form', 'browser_scroll', 'browser_back']);
// Compaction runs when history passes HIGH of the usable context and shrinks it to LOW, so it
// happens rarely (each one invalidates the prompt cache) instead of on nearly every step.
// Optional smaller working context: compaction keeps the conversation within this many tokens even
// when the model has more. Steps are faster in a short context (reading 650 vs ~100 tok/s, writing 42
// vs ~25 tok/s at 2K vs 20K tokens), but each compaction makes the engine re-read the whole prompt, so
// it only pays when steps outnumber compactions by enough. Off (Infinity) unless set. Measured at
// 22000: a travel-deals task got faster (684 -> 314 s) but a USAA research task lost its findings to
// frequent compaction and looped for 39 steps without answering, so it stays off by default.
const workingCtx = () => Number(settings.workingContext) || Number(process.env.AGENT_STUDIO_WORKING_CTX) || Infinity; // settings.json "workingContext"
const COMPACT_HIGH = 0.85;
export const CLOUD_CTX = 64000; // tokens of history a cloud model gets before older turns are summarized
export const CLOUD_CODER_CTX = 128000; // wider history budget for frontier cloud Coder sessions
const COMPACT_TRIMMED_OK = 0.5; // trimming old outputs alone is enough if it gets below this
const COMPACT_LOW = 0.4; // otherwise old turns are condensed into notes down to this
const REPLY_RESERVE = 3000; // tokens kept free for thinking + answer
const NOTES_TAG = '[Ruvo progress notes';
// User wording that needs the browser even when the agent's role doesn't include it.
import { WANTS_BROWSER, WANTS_DESKTOP, DESKTOP_TOOLS, statementsFor, APPROVED_ACTION, endWithAskedLine, youngFeeLookupRefused, sendAfterOkNote, systemPromptParts, systemPrompt, taskPromptMessages, neededQuestion, clockLine, userTimeZone } from './agentprompt.js';
export { endWithAskedLine, youngFeeLookupRefused, sendAfterOkNote, systemPromptParts, systemPrompt, taskPromptMessages, neededQuestion, clockLine };

import { splitLeakedParams, cleanUrlArgs, cleanAnswerLinks, carryEvidence, shortenToolResult, maskSupersededTools, maskOldObservation, parseTextToolCalls, finalAnnounces } from './modeltext.js';
export { splitLeakedParams, cleanUrlArgs, cleanAnswerLinks, carryEvidence, shortenToolResult, parseTextToolCalls, finalAnnounces };

const ROLE_ESSENTIALS = {
  it: ['run_command', 'pc_health', 'search_files'],
  researcher: ['research', 'web_search', 'fetch_url', 'delegate'],
  office: ['read_document', 'create_document', 'run_python', 'search_my_files'],
};

// 2026-11-19 (owner's music-subscription task): "without ada" was read as audio description and the review passed it; the
// answer also called one plan both free and $11.99 and assumed the user was a student. With this rule the reviewer flagged
// the misreading in 2 of 2 runs on that answer and stayed silent in 2 of 2 on a correct one ("only if" matters: an
// earlier wording wrote "[missing] misread request: ... this is met", which would send good answers back).
export const REVIEW_READING_RULE = 'While you think, decide what the user most plausibly meant: a misspelled word means the everyday word it resembles, not a rare acronym or term. Only if the answer is built on a different, less likely reading, add "- [missing] misread request: <what the user most likely meant>"; if the reading is right, write nothing about it. Also flag any statement that contradicts itself (the same item called free and given a price), and any assumption about the user (their job, school, location) that the REQUEST doesn\'t state. ';

export const DETERMINISTIC_TOOLS = new Set(['money', 'dates', 'units']);

// True when a single-ask turn answered cleanly using only money, dates, or units with no errors.
export function isDeterministicCleanTurn(turnMessages = [], finalAnswer = '', request = '') {
  if (!String(finalAnswer || '').trim()) return false;
  const req = String(request || '');
  if ((req.match(/\?/g) || []).length > 1) return false;
  if (/\b(and also|also tell|also check|also find|in addition|plus tell|then tell|after that)\b|^\s*(?:[-*•]|\d+[.)])\s+/im.test(req)) return false;
  const toolMsgs = (turnMessages || []).filter((m) => m?.role === 'tool');
  if (!toolMsgs.length) return false;
  const names = toolMsgs.map((m) => String(m.tool_name || '')).filter(Boolean);
  if (!names.length || names.some((n) => !DETERMINISTIC_TOOLS.has(n))) return false;
  if (new Set(names).size > 1) return false;
  return toolMsgs.every((m) => !/^(?:error|failed|not run|couldn't|the user denied)\b/i.test(String(m.content || '').trim()));
}

const CODE_EXT = /\.(?:[cm]?js|jsx|tsx?|py|go|rs|rb|java|cs|cpp|c|h|json)$/i;

// Checks whether a coder turn left syntax errors, skipped running a verify command, ended on a failing test,
// introduced diff audit issues (static bugs/conflict markers/debug prints), or missed explicit test clauses.
export async function coderVerifyGate(turnMessages = [], workspace = '', verifyFn = verifyEditedFiles, request = '') {
  const msgs = turnMessages || [];
  const edited = [];
  let lastEditIdx = -1;
  let lastRunIdx = -1;
  const nonVerifyCallIds = new Set();
  for (let i = 0; i < msgs.length; i++) {
    const m = msgs[i];
    if (m?.role !== 'assistant' || !Array.isArray(m.tool_calls)) continue;
    for (const tc of m.tool_calls) {
      const name = tc?.function?.name;
      let args = tc?.function?.arguments || {};
      if (typeof args === 'string') { try { args = JSON.parse(args); } catch { /* unparsed tool args */ args = {}; } }
      if (name === 'write_file' || name === 'edit_file') {
        const p = String(args.path || args.file || '').trim();
        if (p && CODE_EXT.test(p)) {
          edited.push(path.isAbsolute(p) ? p : path.resolve(workspace || '.', p));
          lastEditIdx = i;
        }
      } else if (name === 'run_command') {
        if (isNonVerifyCommand(args.command || '')) {
          if (tc.id) nonVerifyCallIds.add(tc.id);
        } else {
          lastRunIdx = i;
        }
      } else if (name === 'run_python') {
        lastRunIdx = i;
      }
    }
  }
  if (!edited.length) return '';
  const unique = [...new Set(edited)];
  const broken = await verifyFn(unique);
  if (broken.length) {
    return `[Ruvo verify] Syntax check FAILED after your edits:\n${broken.map((b) => `- ${b.file}: ${b.note.trim()}`).join('\n')}\nFix these syntax errors, run the relevant check/test, then give your final summary.`;
  }
  if (lastRunIdx < lastEditIdx) {
    const names = unique.map((f) => path.basename(f)).slice(0, 6).join(', ');
    return `[Ruvo verify] You edited code (${names}) without running any test or verification command afterwards. Run the project's relevant test/check command now to verify your changes, then give your final summary.`;
  }
  const postVerifyResults = [];
  for (let i = lastEditIdx + 1; i < msgs.length; i++) {
    const m = msgs[i];
    if (m?.role !== 'tool' || (m.tool_name !== 'run_command' && m.tool_name !== 'run_python')) continue;
    if (m.tool_call_id && nonVerifyCallIds.has(m.tool_call_id)) continue;
    if (!m.tool_call_id && m.tool_name === 'run_command') {
      const prevA = msgs.slice(0, i).reverse().find((x) => x?.role === 'assistant' && Array.isArray(x.tool_calls));
      const runCall = prevA?.tool_calls?.find((c) => c?.function?.name === 'run_command');
      let a = runCall?.function?.arguments || {};
      if (typeof a === 'string') { try { a = JSON.parse(a); } catch { /* unparsed tool args */ a = {}; } }
      if (runCall && isNonVerifyCommand(a.command || '')) continue;
    }
    postVerifyResults.push(m);
  }
  if (postVerifyResults.length) {
    const check = commandOutputFailed(postVerifyResults.at(-1).content);
    if (check.failed) {
      return `[Ruvo verify] Your last verification command FAILED (${check.reason}). Fix the failure and re-run the test/check command until it passes before giving your final summary.`;
    }
  }
  if (request) {
    const audit = await preFinishDiffAudit(workspace, unique).catch(() => { /* diff audit is optional */ return ''; });
    if (audit) {
      return `[Ruvo verify] Pre-finish diff audit found issue(s):\n${audit}\nFix these issues, re-run verification, then give your final summary.`;
    }
    const gaps = specTestCoverageGaps(request, unique, workspace);
    if (gaps.length) {
      return `[Ruvo verify] Your tests passed, but appear to miss coverage for explicit requirement(s) in the request:\n${gaps.map((g) => `- ${g}`).join('\n')}\nAdd focused test case(s) verifying those requirement(s) and re-run the tests.`;
    }
  }
  return '';
}

export function isReadOnlyDelegate(args = {}) {
  let a = args;
  if (typeof a === 'string') {
    try { a = JSON.parse(a); } catch { /* unparsed args */ a = {}; }
  }
  if (String(a?.role || '').toLowerCase() === 'researcher') return true;
  const task = String(a?.task || '').trim();
  if (!task) return false;
  if (/\b(edit|write|modify|change|fix|implement|create|delete|remove|refactor|update|patch|install|commit|push|add tests?)\b/i.test(task)) return false;
  return /\b(read[- ]?only|inspect|explore|search|find|list|map|analy[sz]e|audit|review|check|summarize|trace|investigate|understand|report)\b/i.test(task);
}

export function isIsolatedDelegate(args = {}) {
  let a = args;
  if (typeof a === 'string') {
    try { a = JSON.parse(a); } catch { /* unparsed args */ a = {}; }
  }
  return a?.isolate === true || a?.isolate === 'true';
}

// True when a small coder turn (1-2 edited files) finished with passing verification commands (exit code 0, no FAIL).
export function isVerifiedCoderTurn(turnMessages = [], finalAnswer = '') {
  if (!String(finalAnswer || '').trim()) return false;
  const msgs = turnMessages || [];
  const edited = [];
  let lastEditIdx = -1;
  for (let i = 0; i < msgs.length; i++) {
    const m = msgs[i];
    if (m?.role !== 'assistant' || !Array.isArray(m.tool_calls)) continue;
    for (const tc of m.tool_calls) {
      const name = tc?.function?.name;
      let args = tc?.function?.arguments || {};
      if (typeof args === 'string') { try { args = JSON.parse(args); } catch { /* unparsed tool args */ args = {}; } }
      if (name === 'write_file' || name === 'edit_file') {
        const p = String(args.path || args.file || '').trim();
        if (p && CODE_EXT.test(p)) { edited.push(p); lastEditIdx = i; }
      }
    }
  }
  const uniqueEdited = [...new Set(edited)];
  const isTestFile = (p) => /(?:^|[\\/])(?:__tests__|tests?)[\\/]|(?:^|[\\/])test_|\.(?:test|spec)\.|_test\.|(?:^|[\\/])tests?\.[a-z]+$/i.test(p);
  const srcEdited = uniqueEdited.filter((p) => !isTestFile(p));
  if (!uniqueEdited.length || uniqueEdited.length > 5 || srcEdited.length > 2) return false;
  const postRuns = msgs.slice(lastEditIdx + 1).filter((m) => m?.role === 'tool' && m.tool_name === 'run_command');
  if (!postRuns.length) return false;
  if (!postRuns.every((m) => /^\[exit code 0\]/.test(String(m.content || '')) && !/\bFAIL\b/m.test(String(m.content || '')))) return false;
  return postRuns.some((m) => /\b(?:all(?: \d+)? (?:checks |test files )?passed|\d+ passed|0 failed|Syntax check: OK|test result: ok|pass \d+[\s\S]*fail 0|Ran \d+ tests? in [\d.]+s[\s\S]*\bOK)\b/i.test(String(m.content || '')) || /^ok\s+\S+/m.test(String(m.content || '')));
}

// What the task's own folder holds, told at the start: the 9B spent 4 to 6 steps listing folders to find a file the user had named
// (2026-12-24). Only a short list; a folder with more is looked through with the file tools.
export function workspaceFiles(dir) {
  try {
    const list = fs.readdirSync(dir, { withFileTypes: true }).filter((e) => !e.name.startsWith('.') && e.name !== 'node_modules');
    if (!list.length || list.length > 20) return '';
    return list.map((e) => (e.isDirectory() ? `${e.name}/ (${fs.readdirSync(path.join(dir, e.name)).length} inside)` : e.name)).join(', ').slice(0, 900);
  } catch { return ''; /* no folder yet */ }
}

export class Agent {
  constructor(hub, data) {
    this.hub = hub;
    this.id = data.id || randomUUID().slice(0, 8);
    this.name = data.name || 'Agent';
    this.model = data.model;
    this.workspace = data.workspace;
    this.autoApprove = !!data.autoApprove;
    this.permissionMode = data.permissionMode
      ? normalizePermissionMode(data.permissionMode, this.autoApprove ? 'auto' : 'accept-edits')
      : (this.autoApprove ? 'auto' : 'accept-edits');
    this.autoApprove = this.permissionMode === 'auto' || this.autoApprove;
    this.usage = data.usage && typeof data.usage === 'object'
      ? {
          turns: Number(data.usage.turns) || 0,
          promptTokens: Number(data.usage.promptTokens) || 0,
          cachedTokens: Number(data.usage.cachedTokens) || 0,
          outputTokens: Number(data.usage.outputTokens) || 0,
          toolCalls: Number(data.usage.toolCalls) || 0,
          toolErrors: Number(data.usage.toolErrors) || 0,
          lastPromptTokens: Number(data.usage.lastPromptTokens) || 0,
          lastTps: Number.isFinite(data.usage.lastTps) ? data.usage.lastTps : null,
        }
      : { turns: 0, promptTokens: 0, cachedTokens: 0, outputTokens: 0, toolCalls: 0, toolErrors: 0, lastPromptTokens: 0, lastTps: null };
    this.activeCheckpointId = String(data.activeCheckpointId || '');
    // think: 'auto' (reason when starting a task or after a failure), 'on', or 'off'
    this.think = data.think === true ? 'auto' : data.think === false ? 'off' : data.think || 'auto';
    // Thinking level for cloud models that offer one (low / medium / high; '' = the model's default), 2026-11-23.
    this.effort = ['low', 'medium', 'high'].includes(data.effort) ? data.effort : '';
    this.role = ROLES[data.role] ? data.role : 'general';
    this.instructionFiles = this.role === 'coder' && this.workspace ? listInstructionFiles(this.workspace) : [];
    this.parentId = data.parentId || null; // set for helper agents created by delegate
    this.sandbox = !!data.sandbox; // a practice run for the improver (improver.js): no side effects
    this.testRun = !!data.testRun; // started by scripts/ask.mjs: never resumed after a restart (resume.js)
    this.selfCheck = data.selfCheck ?? true;
    this.pinModel = !!data.pinModel;
    this.autoVerify = data.autoVerify ?? true;
    this.fileReadState = new Map();
    this.enforceReadBeforeEdit = data.enforceReadBeforeEdit ?? (this.role === 'coder');
    // Vision costs context even with the encoder on the CPU (24K instead of 32K on 8 GB) and agents
    // rarely look at screenshots, so it is off by default locally; cloud models carry zero VRAM cost so default on unless turned off.
    this.vision = data.createdAt && (data.settingsVersion || 1) < 2 ? false : data.vision ?? (/^cloud:/i.test(String(this.model || '')) ? true : roleOf(this.role).vision);
    this.settingsVersion = 2;
    this.numCtx = data.numCtx || 0; // 0 = automatic (fitted to VRAM by the engine)
    this.workBudget = Number(data.workBudget) || 0; // minutes of autonomous work per task; 0 = normal step limit
    this.extraTools = data.extraTools || []; // tools enabled beyond the role's set (e.g. browser for a Coder)
    this.findings = data.findings || ''; // progress notes kept when older history is condensed
    this.charsPerToken = data.charsPerToken || 3; // calibrated from the engine's real token counts
    this.createdAt = data.createdAt || Date.now();
    this.updatedAt = data.updatedAt || Date.now();
    this.messages = data.messages || [];
    this.events = data.events || [];
    // A sign-in card still waiting after a restart keeps waiting (Done or Skip answers it).
    this.pendingQuestion = this.events.findLast((e) => e.type === 'question' && e.signIn && !e.answered)?.id || null;
    this.plan = data.plan || [];
    this.checked = data.checked || null; // a helper's report as Ruvo checked it: { state, notes } (delegate)
    this.files = data.files || [];
    this.status = 'idle';
    this.activity = null;
    this.ctxSize = data.ctxSize || null;
    // A task that was still running when Ruvo stopped (crash, restart, reboot) is resumed.
    this.interrupted = data.activeRun || null;
    this.activeRun = null;
    this.caps = { thinking: true, vision: false, tools: true };
    this.shot = null;
    this.queue = [];
    this.pending = new Map(); // eventId -> resolve(decision)
    this.idleWaiters = [];
    this.abort = null;
    this.seq = this.events.reduce((m, e) => Math.max(m, Number(String(e.id).slice(1)) || 0), 0);
    for (const e of this.events) {
      if (e.type === 'tool' && ['pending', 'running', 'awaiting_approval'].includes(e.status)) { if (e.status === 'awaiting_approval') e.neverRan = true; e.status = 'interrupted'; }
      if (e.type === 'assistant') e.streaming = false;
    }
    this.browser = new AgentBrowser({
      id: this.id,
      onPicker: (picker) => this.hub.broadcast({ type: 'browser_picker', agentId: this.id, picker }),
      busy: () => this.status === 'running' || this.status === 'waiting' || !!this.pendingQuestion,
      isolated: this.sandbox, // practice runs never use the signed-in Agent profile
      downloadDir: () => path.join(this.workspace, 'downloads'),
      // A statement export (CSV/OFX/QFX with dates and amounts) goes straight into the transaction
      // history; an agent once pasted one into Python instead (150 s) and skipped the tool.
      onDownload: (file, pageUrl) => {
        if (!/[.](csv|ofx|qfx)$/i.test(file)) return '';
        let site = '';
        try { site = new URL(pageUrl).hostname.replace(/^www[.]/, ''); } catch { /* no page */ }
        try {
          const r = importFile(file, site || '');
          return `It is a statement: ${r.found} transactions (${r.from} to ${r.to}) were imported into the user's transaction history as account "${r.account}" (${r.added} new). Answer from it with transactions summary, search or recurring; don't parse the file yourself`;
        } catch { return ''; }
      },
      onScreenshot: (shot) => {
        this.shot = shot;
        this.hub.broadcast({ type: 'screenshot', agentId: this.id, shot });
      },
    });
    // run.mjs --tape: lookups replay from a recorded tape (tape.js); without .tape.json this changes nothing.
    this.tools = withTape(createTools(this), this.workspace);
    this.refreshCaps();
  }

  async refreshCaps() {
    if (!this.model) return;
    this.caps = await capabilities(this.model).catch(() => this.caps);
    this.emitSummary();
  }

  visionEnabled() {
    return this.vision && this.caps.vision;
  }

  // ---- serialization -------------------------------------------------------
  // (Settings sent from the page are checked by cleanAgentPatch, below the class.)

  summary() {
    const lastUser = [...this.events].reverse().find((e) => e.type === 'user');
    return {
      id: this.id, name: this.name, model: this.model, workspace: this.workspace, role: this.role, parentId: this.parentId, selfCheck: this.selfCheck,
      autoApprove: this.autoApprove, permissionMode: this.permissionMode, think: this.think, effort: this.effort, vision: this.vision, numCtx: this.numCtx, workBudget: this.workBudget,
      extraTools: this.extraTools, caps: this.caps, ctxSize: this.ctxSize, activity: this.activity,
      instructionFiles: this.instructionFiles,
      usage: { ...this.usage },
      savings: estimateCloudSavings(this.usage, { model: this.model }),
      status: this.status, checked: this.checked, createdAt: this.createdAt, updatedAt: this.updatedAt,
      lastTask: lastUser?.content?.slice(0, 120) || '',
      question: !!this.pendingQuestion,
      pendingApprovals: this.pending.size,
    };
  }

  full() {
    return { ...this.summary(), events: this.events, plan: this.plan, files: this.files, shot: this.shot };
  }

  serialize() {
    const { id, name, model, workspace, role, parentId, sandbox, testRun, selfCheck, pinModel, autoVerify, autoApprove, permissionMode, think, effort, vision, settingsVersion, numCtx, workBudget, extraTools, findings, charsPerToken, ctxSize, usage, activeCheckpointId, createdAt, updatedAt, messages, events, plan, files, checked, activeRun } = this;
    return { id, name, model, workspace, role, parentId, sandbox, testRun, selfCheck, pinModel, autoVerify, autoApprove, permissionMode, think, effort, vision, settingsVersion, numCtx, workBudget, extraTools, findings, charsPerToken, ctxSize, usage, activeCheckpointId, createdAt, updatedAt, messages, events, plan, files, checked, activeRun };
  }

  // ---- event plumbing ------------------------------------------------------

  touch() {
    this.updatedAt = Date.now();
    this.hub.save();
  }

  emitSummary() {
    this.hub.broadcast({ type: 'agent_summary', agent: this.summary() });
  }

  setStatus(status) {
    this.status = status;
    this.emitSummary();
  }

  setActivity(activity) {
    if (activity === this.activity) return;
    this.activity = activity;
    this.emitSummary();
  }

  // A lower price on a page the agent read this task (see missedCheaper), or null. Pages come from the
  // evidence list too, which history compaction doesn't shorten. Returns { note, notice }.
  // `told`: prices the agent was already sent back over (url|price), which aren't raised again; a new
  // one is. Once is not enough: the gym lesson's one send-back was about a "$5/month" listing, and the
  // YMCA page it read later ($24.50/mo, Gulf Breeze only) went unchecked (2026-10-22).
  // A newer model on a page the agent read, when the user asked for the newest (see newerModel). Returns
  // { note, notice } or null.
  newerModelIn(content, from = 0) {
    const read = [...(this.evidence || []), ...this.messages.slice(from).filter((m) => m.role === 'tool').map((m) => String(m.content))].join('\n');
    const newer = newerModel(this.currentRequest(), content, read);
    if (!newer.length) return null;
    return {
      note: `[Ruvo] The user asked for the newest, but the pages you read show ${newer.map((n) => `${n.newer}, newer than the ${n.said} in your answer`).join('; ')}. Your memory of the newest model is out of date: give the answer for the newest model the pages show, with its price and link from its own page (if you couldn't read its price, say so).`,
      notice: `The answer named an older model than pages it read (${newer.map((n) => `${n.said} → ${n.newer}`).join(', ')}); asked the agent to use the newest.`,
    };
  }
  // Store prices deal_search's product comparison couldn't confirm, filled in from other pages (see
  // unconfirmedStorePrices). Returns { note, notice } or null.
  unconfirmedStorePricesIn(content, from = 0) {
    const texts = [...(this.evidence || []), ...this.messages.slice(from).filter((m) => m.role === 'tool').map((m) => String(m.content))];
    const deals = texts.filter((t) => /each read from the store's own product page/.test(t)).join('\n');
    if (!deals) return null;
    const bad = unconfirmedStorePrices(this.currentRequest(), content, deals);
    if (!bad.length) return null;
    const list = bad.map((b) => `${b.store} $${b.price}`).join(', ');
    const why = bad.map((b) => (b.listed.length ? `${b.store}: deal_search read $${b.listed.join(' / $')}, not $${b.price}` : `${b.store}: deal_search found no confirmed price`)).join('; ');
    return {
      note: `[Ruvo] Your answer gives store prices deal_search didn't read for this item (${why}). A price from a search result, an article, a page listing other items, another seller or a bundle isn't the store's price for this item. Give the answer again with only deal_search's prices: a store it had no price for has no confirmed price (say so, with the link it gave), and the cheapest is chosen only among its prices.`,
      notice: `The answer gave store prices deal_search didn't read (${list}); asked the agent to quote only deal_search's prices.`,
    };
  }
  missedCheaperIn(content, from = 0, told = new Set()) {
    const pages = [...(this.evidence || []), ...this.messages.slice(from).filter((m) => m.role === 'tool').map((m) => String(m.content))]
      .filter((t) => /^URL: \S+/m.test(t)).map((t) => ({ url: t.match(/^URL: (\S+)/m)[1], text: t }));
    const missed = missedCheaper(this.currentRequest(), content, pages).filter((m) => !told.has(`${m.url}|${m.lower}`));
    if (!missed.length) return null;
    for (const m of missed) told.add(`${m.url}|${m.lower}`);
    return {
      note: `[Ruvo] The user asked for the cheapest, but ${missed.map((m) => `${m.url} also lists ${m.lower} (your answer says ${m.said})`).join('; ')}. Check what that lower price is for (another plan, branch or room, its conditions) and give the answer again with the cheapest option that fits what the user asked; mention the pricier one only as an alternative.`,
      notice: `The answer missed a lower price on a page it read (${missed.map((m) => m.lower).join(', ')}); asked the agent to check it.`,
    };
  }

  // The fact check's findings for an answer, from the same sources the main check uses: everything
  // tools returned this task and user/measurement inputs. Recalled model assertions are not sources.
  factualContext() {
    const ctx = this.taskContext || {};
    return [(this.messages || []).filter(m => m.role === 'user' && !/^\s*\[Ruvo/.test(String(m.content || ''))).map(m => m.content).join('\n'), ctx.env, ctx.statements, ctx.records].filter(Boolean).join('\n');
  }
  groundingOptions() { return { request: Array.isArray(this.messages) ? Agent.prototype.currentRequest.call(this) : '', context: Agent.prototype.factualContext.call(this), workspace: this.workspace, authoredPaths: (this.files || []).filter(f => !/^Downloaded \d+ bytes from https?:/i.test(f.diff || '')).map(f => f.path).filter(Boolean), history: this.messages || [] }; }
  // Looks up where the answer's address ZIPs are, only when the user asked about one ZIP and an address has a different
  // mail area. Only the ZIP codes are sent; without an answer from the map nothing is judged.
  async measureZips(content) {
    try {
      const request = this.currentRequest?.() || '';
      const far = farZipCandidates(content, request);
      if (far.length) await loadZipCenters([requestZip(request), ...far.map((c) => c.zip)]);
    } catch { /* the check is skipped */ }
  }
  // Which values of an answer Ruvo can prove from the user's own request and files (ownmath.js).
  ownSums(content) {
    const options = Agent.prototype.groundingOptions.call(this);
    return provenValues(content, evidenceRecords(this.evidence || [], options), options.request);
  }

  factClaims(content) {
    const options = Agent.prototype.groundingOptions.call(this);
    const sources = factEvidence(this.evidence || [], options);
    const { issues: scoped, supported } = assessGrounding(content, this.evidence || [], options);
    const seen = new Set(scoped.map(c => c.value));
    const numeric = value => String(value).replace(/[$,%~≈\s]/g, '');
    const quoted = new Set(supported.map(numeric));
    const worked = fileTotals(evidenceRecords(this.evidence || [], options), options.request); // sums over the user's own file
    const records = evidenceRecords(this.evidence || [], options);
    const proven = this.ownSums ? this.ownSums(content) : Agent.prototype.ownSums.call(this, content); // sums Ruvo redid itself (ownmath.js)
    const legacy = unsupportedClaims(content, sources, [options.context, calculatedFacts(content, this.evidence || [], options)].join('\n'));
    // Approximate absence is uncertain, not a reason to send a correct answer back. Strong scoped
    // contradictions/unknown-fee guesses above still get the one verification attempt.
    // A member discount claimed for a booking site's price (see bookingChannelIssue): a certain mistake.
    const channel = bookingChannelIssue(content);
    const wrongChannel = channel ? [{ kind: 'booking channel', value: channel.claim, actual: channel.actual, note: channel.actual }] : [];
    // A deal limited to another area offered as near the user (see wrongAreaIssues).
    // Addresses far from the ZIP the user gave (see zipAreaIssues); the distances are read before the check (measureZips).
    const wrongArea = [...wrongAreaIssues(content, this.currentRequest?.() || ''), ...zipAreaIssues(content, this.currentRequest?.() || '', knownZipCenters())].map((w) => ({ kind: 'wrong area', value: w.claim, actual: w.actual, note: w.actual }));
    const wrongBudget = budgetMismatchIssues(content, this.currentRequest?.() || '').map((b) => ({ kind: 'budget mismatch', value: b.claim, actual: b.actual, note: b.actual }));
    // Coding answers: a rate the code holds as a decimal backs its percentage (see codeRateBacked).
    const codeRate = (c) => this.role === 'coder' && codeRateBacked(c.value, this.evidence || []);
    // Coding answers: a price the answer computes in plain sight, correctly, from the numbers before it
    // (see shownArithmetic). Inputs and bare values are still checked.
    const codeMath = (c) => this.role === 'coder' && c.kind === 'price' && shownArithmetic(content, c.value);
    // Coding answers: a scope/copy flag on a value quoted word for word from the user's own request is a false alarm
    // (2026-11-16 c-trace-pricing-bugs: "the $100 USD threshold" from the request was flagged and sent back). Those
    // rules guard prices and rates in shopping and travel answers.
    const req = this.role === 'coder' ? String(Agent.prototype.currentRequest.call(this) || '') : '';
    const fromRequest = (c) => req && ['scope', 'copy'].includes(c.kind) && String(c.value || '').length > 1 && req.includes(String(c.value));
    const coderNoise = (c) => this.role === 'coder' && ['number', 'name', 'date', 'year'].includes(c.kind);
    const own = (c) => ['scope', 'copy', 'price', 'percentage', 'number'].includes(c.kind) && (proven(c.value) || (['scope', 'copy'].includes(c.kind) && saidInFile(c.value, content, records)));
    const researchIssues = this.taskMemo?.deepResearch ? checkResearchAnswer(content, this.taskMemo.deepResearch, sources) : [];
    return [...wrongChannel, ...wrongArea, ...wrongBudget, ...researchIssues, ...scoped.filter((c) => !fromRequest(c) && !own(c)), ...legacy.filter(c => !own(c) && !c.approx && !seen.has(c.value) && !codeRate(c) && !codeMath(c) && !coderNoise(c) && !(['price','percentage','number','time'].includes(c.kind) && quoted.has(numeric(c.value))) && !(c.kind === 'price' && worked.has(Number(numeric(c.value)))))];
  }

  annotateFacts(event, claims) {
    const note = unconfirmedNote(claims);
    if (event && note) {
      const message = (this.messages || []).findLast(m => m.role === 'assistant' && !m.tool_calls?.length && m.content && event.content.startsWith(m.content));
      if (message) message.groundingUnverified = true;
      if (!event.content.includes(UNCONFIRMED_MARK)) this.updateEvent(event, { content: event.content + '\n\n' + note });
    }
  }

  // 2026-11-09: no model call or abort guard here; every exit can expose the last answer.
  finalizeFacts(since = this.factEventStart ?? 0) {
    const event = this.events.findLast(e => e.type === 'assistant' && e.content?.trim() && Number(String(e.id).slice(1)) > since);
    if (!event) return null;
    const text = event.content.split(UNCONFIRMED_MARK)[0].split('\n\n**Sources** (pages read for this answer)')[0];
    let claims;
    try { claims = this.factClaims(text); }
    catch { claims = [{ kind: 'scope', value: 'final answer values (grounding could not complete)' }]; }
    this.annotateFacts(event, claims);
    if (this.memoryUsed?.length && !event.memoryUsed) this.updateEvent(event, { memoryUsed: this.memoryUsed });
    return event.content;
  }

  // What Ruvo's record says about this turn (events after `since`), shown under its answer (turnReceipt, handoff.js).
  addReceipt(since, msgs = []) {
    const events = this.events.filter((e) => Number(String(e.id).slice(1)) > since);
    const answer = events.findLast((e) => e.type === 'assistant' && e.content?.trim())?.content;
    const receipt = answer && turnReceipt({ answer, events, msgs, files: this.files || [], root: this.workspace });
    return receipt ? this.addEvent({ type: 'notice', content: receipt.content, details: receipt.details, receipt: true, receiptOk: receipt.ok }) : null;
  }

  addEvent(ev) {
    const event ={ id: `e${++this.seq}`, ts: Date.now(), ...ev };
    this.events.push(event);
    if (this.events.length > MAX_EVENTS) this.events.splice(0, this.events.length - MAX_EVENTS);
    this.hub.broadcast({ type: 'event_add', agentId: this.id, event });
    this.touch();
    return event;
  }

  updateEvent(event, patch) {
    Object.assign(event, patch);
    this.hub.broadcast({ type: 'event_update', agentId: this.id, event });
    this.touch();
  }

  removeEvent(event) {
    const i = this.events.indexOf(event);
    if (i >= 0) this.events.splice(i, 1);
    this.hub.broadcast({ type: 'event_remove', agentId: this.id, eventId: event.id });
  }

  delta(event, field, text) {
    event[field] = (event[field] || '') + text;
    this.hub.broadcast({ type: 'event_delta', agentId: this.id, eventId: event.id, field, text });
  }

  setPlan(plan) {
    this.plan = plan;
    this.hub.broadcast({ type: 'plan', agentId: this.id, plan });
    this.touch();
  }

  recordFileChange(change) {
    const entry = { id: `f${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`, ts: Date.now(), ...change };
    this.files.push(entry);
    try { markAuthored(change.path, { download: /^Downloaded \d+ bytes from https?:/i.test(change.diff || '') }); } catch { /* this.files still retains local provenance */ }
    if (this.files.length > MAX_FILE_CHANGES) this.files.splice(0, this.files.length - MAX_FILE_CHANGES);
    this.hub.broadcast({ type: 'file_change', agentId: this.id, change: entry });
    this.touch();
  }

  // ---- user actions --------------------------------------------------------

  send(text) {
    text = String(text || '').trim();
    if (!text) return;
    // A reply typed in the chat box (instead of the question card) answers a pending question too.
    if (this.pendingQuestion) {
      const q = this.events.find((e) => e.id === this.pendingQuestion);
      if (q && !q.answered) this.updateEvent(q, { answered: true, answer: text });
      this.pendingQuestion = null;
    }
    this.addEvent({ type: 'user', content: text });
    this.enableNeededTools(text);
    if (this.role === 'coder' && this.workspace && this.permissionMode !== 'plan' && !this.sandbox && !/[\\/]workspaces[\\/]eval[\\/]/i.test(this.workspace)) {
      const cp = createCheckpoint(this.workspace, 'pre-turn');
      if (cp?.id) {
        this.activeCheckpointId = cp.id;
        this.hub.broadcast({ type: 'coder_checkpoints_list', agentId: this.id, checkpoints: listCheckpoints(this.workspace) });
      }
    }
    if (this.status === 'idle' || this.status === 'error') {
      this.messages.push({ role: 'user', content: text });
      this.run();
    } else {
      this.queue.push(text); // delivered before the model's next step
    }
  }

  // A role limits the toolset, but an explicit request ("use the browser") shouldn't hit a wall:
  // a Coder asked to browse once replied that it had no browser. Enable what the request needs.
  enableNeededTools(text) {
    const allowed = roleOf(this.role).tools;
    if (!allowed) return; // General has every tool
    const has = (t) => allowed.includes(t) || this.extraTools.includes(t);
    const add = (tools, what) => {
      this.extraTools = [...new Set([...this.extraTools, ...tools])];
      this.addEvent({ type: 'notice', content: `The ${roleOf(this.role).name} role doesn't include ${what}; enabled it for this agent because the request asks for it.` });
      this.emitSummary();
    };
    if (!has('browser_open') && WANTS_BROWSER.test(text)) add([...BROWSER_TOOLS, 'browser_look', 'web_search', 'fetch_url', 'download_file'], 'the browser');
    if (!has('desktop_read') && WANTS_DESKTOP.test(text)) add(DESKTOP_TOOLS, 'Windows app control');
  }

  // Continues a task that Ruvo's restart interrupted. Returns true if it resumed.
  resume() {
    const run = this.interrupted;
    this.interrupted = null;
    if (!run || this.parentId || this.abort) return false; // helpers are re-run by their parent
    const last = this.messages.at(-1);
    // A plain answer at the end means the task had finished (the restart hit the self-check or lessons).
    if (!last || (last.role === 'assistant' && !last.tool_calls?.length)) return false;
    if ((run.resumes || 0) >= 2) {
      this.addEvent({ type: 'notice', content: 'This task was interrupted by restarts twice in a row, so it was not resumed again. Send a message to continue it.' });
      return false;
    }
    // Calls that never got a result (the restart hit mid-step) get one, so the history stays valid.
    const callIdx = this.messages.findLastIndex((m) => m.role === 'assistant' && m.tool_calls?.length);
    if (callIdx >= 0) {
      const calls = this.messages[callIdx].tool_calls;
      const done = this.messages.slice(callIdx + 1).filter((m) => m.role === 'tool').length;
      // Its own step on the screen tells a call that was still waiting for an OK from one that had begun.
      const cut = this.events.filter((e) => e.type === 'tool' && e.status === 'interrupted');
      for (const c of calls.slice(done)) {
        const name = c.function?.name, ev = cut.findLast((e) => e.name === name);
        this.messages.push({ role: 'tool', tool_name: name, content: cutOffNote(name, { waiting: ev?.neverRan === true }) });
      }
    }
    if (this.messages.at(-1).role === 'tool') this.addNote(resumeNote({ plan: this.plan, files: this.files, events: this.events.slice(Math.max(0, this.events.findLastIndex((e) => e.type === 'user'))) }));
    const minutes = Math.round((run.workedMs || 0) / 60000);
    this.addEvent({ type: 'notice', content: `Ruvo restarted while this agent was working; resuming the task${minutes ? ` (${minutes} min of work done before)` : ''}.` });
    this.run({ priorMs: run.workedMs || 0, resumes: (run.resumes || 0) + 1 });
    return true;
  }

  // Write the final report now, with no more tool calls (the same wrap-up as the step limit).
  finishNow() {
    if (this.status === 'running') this.finishRequested = true;
  }

  stop() {
    this.stopped = true; // a helper the user stopped is not started again (delegate)
    this.queue = [];
    this.abort?.abort();
    for (const resolve of this.pending.values()) resolve({ decision: 'deny', note: 'Agent was stopped by the user.' });
    this.pending.clear();
    return this.finalizeFacts();
  }

  resolveApproval(eventId, decision, note) {
    const resolve = this.pending.get(eventId);
    if (!resolve) return;
    this.pending.delete(eventId);
    resolve({ decision, note });
  }

  update(patch) {
    if ('effort' in patch) this.effort = ['low', 'medium', 'high'].includes(patch.effort) ? patch.effort : '';
    const prevMode = this.permissionMode;
    for (const k of ['name', 'model', 'role', 'autoApprove', 'think', 'vision', 'numCtx', 'selfCheck']) {
      if (patch[k] !== undefined) this[k] = patch[k];
    }
    if (patch.permissionMode !== undefined) {
      this.permissionMode = normalizePermissionMode(patch.permissionMode, this.permissionMode);
      this.autoApprove = this.permissionMode === 'auto';
    } else if (patch.autoApprove !== undefined) {
      this.permissionMode = patch.autoApprove ? 'auto' : (this.permissionMode === 'auto' ? 'ask' : this.permissionMode);
    }
    if ((prevMode === 'plan') !== (this.permissionMode === 'plan')) this.promptCache = null;
    if (patch.workBudget !== undefined) this.workBudget = Math.max(0, Math.min(24 * 60, Number(patch.workBudget) || 0));
    if (patch.role !== undefined) {
      this.extraTools = [];
      this.instructionFiles = this.role === 'coder' && this.workspace ? listInstructionFiles(this.workspace) : [];
    }
    if (patch.model) this.refreshCaps();
    if (patch.autoApprove) {
      // High-impact actions keep waiting for an explicit decision.
      for (const [id, resolve] of this.pending) {
        if (this.events.find((e) => e.id === id)?.critical) continue;
        resolve({ decision: 'approve' });
        this.pending.delete(id);
      }
    }
    this.emitSummary();
    this.touch();
  }

  refreshProjectInstructions() {
    this.instructionFiles = this.role === 'coder' && this.workspace ? listInstructionFiles(this.workspace) : [];
    if (this.taskMemo?.projectNotes) this.taskMemo.projectNotes.clear();
    if (this.taskContext) this.taskContext.projectNotes = '';
    this.promptCache = null;
    this.emitSummary();
    this.touch();
  }

  async compactManual({ focus = '', signal } = {}) {
    if (this.status === 'running') {
      return { ok: false, reason: 'Wait for the current turn to finish before compacting.' };
    }
    if (!this.messages.length) {
      return { ok: true, compacted: false, reason: 'Conversation is already empty.' };
    }
    const before = this.historyChars();
    const targetChars = Math.max(300, Math.floor(before * 0.4));
    const syntheticCtx = REPLY_RESERVE + Math.max(200, Math.ceil(targetChars / Math.max(1, this.charsPerToken)));
    const r = this.shrink(syntheticCtx, 0, 0.5);
    if (!r) return { ok: true, compacted: false, reason: 'Conversation is already compact.' };
    let how = '';
    if (r.dropped.length && this.caps?.slow) {
      this.findings = this.heuristicNotes(r.dropped);
      how = ' (as a plain log: slow model)';
    } else if (r.dropped.length) {
      this.setActivity('Writing progress notes…');
      try {
        this.findings = await this.summarizeNotes(r.dropped, signal, focus);
      } catch (err) {
        if (signal?.aborted) throw err;
        this.findings = this.heuristicNotes(r.dropped);
        how = ' (as a plain log; the summary failed)';
      }
      this.setActivity(null);
    }
    this.insertNotes();
    if (this.role === 'coder' && this.workspace && this.findings) {
      const planLine = this.plan.length ? `\n\n## Plan\n${this.plan.map((s) => `- [${s.status === 'done' ? 'x' : ' '}] ${s.step} (${s.status})`).join('\n')}` : '';
      await writeScratchpad(this.workspace, `# Progress Notes\n${this.findings}${planLine}`);
    }
    this.compactNotice(r, how);
    this.emitSummary();
    this.touch();
    return { ok: true, compacted: true, before: r.before, after: this.historyChars(), dropped: r.dropped.length };
  }

  async runWorkspaceHooks(eventName, { file = '' } = {}) {
    if (this.role !== 'coder' || !this.workspace || this.permissionMode === 'plan' || this.sandbox) return [];
    if (/[\\/]workspaces[\\/]eval[\\/]/i.test(this.workspace)) return [];
    const hooks = loadHooks(this.workspace);
    if (hooks.error) {
      this.addEvent({ type: 'notice', content: hooks.error });
      return [];
    }
    const matching = matchingHooksForEvent(hooks, eventName, { workspace: this.workspace, file });
    if (!matching.length) return [];

    if (!isHooksTrusted(this.workspace, hooks.digest)) {
      const summaryCmds = [...(hooks.postEdit || []), ...(hooks.preFinish || [])].map((h) => h.command).slice(0, 5).join('; ');
      const ev = this.addEvent({
        type: 'tool',
        name: 'workspace_hooks',
        args: { event: eventName, commands: summaryCmds },
        status: 'awaiting_approval',
        approvalReason: `Run untrusted .ruvo/hooks.json commands in ${path.basename(this.workspace)}: ${summaryCmds}`,
        critical: true,
      });
      this.setStatus('waiting');
      const { decision } = await new Promise((resolve) => this.pending.set(ev.id, resolve));
      this.setStatus('running');
      if (decision === 'deny') {
        this.updateEvent(ev, { status: 'denied', result: 'Hooks denied by user.' });
        return [];
      }
      if (decision === 'always' || decision === 'approve') {
        try { trustHooks(this.workspace, hooks.digest); } catch { /* non-fatal trust ledger failure */ }
      }
      this.updateEvent(ev, { status: 'done', result: 'Trusted .ruvo/hooks.json for this workspace revision.' });
    }

    const approvedUnsafe = new Set();
    for (const h of matching) {
      const rel = file ? path.relative(this.workspace, path.resolve(this.workspace, file)).replace(/\\/g, '/') : '';
      const cmd = h.command.includes('{file}') ? h.command.replace(/\{file\}/g, /\s/.test(rel) ? `"${rel}"` : rel) : h.command;
      const sec = hookCommandSafety(cmd);
      if (sec.safe) continue;
      const ev = this.addEvent({
        type: 'tool',
        name: 'workspace_hook',
        args: { event: eventName, command: cmd },
        status: 'awaiting_approval',
        approvalReason: `${sec.reason}: ${cmd}`,
        critical: true,
      });
      this.setStatus('waiting');
      const { decision } = await new Promise((resolve) => this.pending.set(ev.id, resolve));
      this.setStatus('running');
      if (decision === 'deny') {
        this.updateEvent(ev, { status: 'denied', result: sec.reason });
      } else {
        approvedUnsafe.add(cmd);
        this.updateEvent(ev, { status: 'done', result: 'Approved critical hook command.' });
      }
    }

    const results = [];
    for (const entry of matching) {
      const rel = file ? path.relative(this.workspace, path.resolve(this.workspace, file)).replace(/\\/g, '/') : '';
      const cmd = entry.command.includes('{file}') ? entry.command.replace(/\{file\}/g, /\s/.test(rel) ? `"${rel}"` : rel) : entry.command;
      const sec = hookCommandSafety(cmd);
      if (!sec.safe && !approvedUnsafe.has(cmd)) {
        const deniedEv = this.addEvent({ type: 'hook', eventName, file: rel, command: cmd, ok: false, blocked: true, exitCode: 126, timedOut: false, output: sec.reason });
        results.push(deniedEv);
        continue;
      }
      const resList = await runHooks({ ...hooks, [eventName]: [entry] }, eventName, { workspace: this.workspace, file, allowUnsafe: approvedUnsafe.has(cmd) });
      for (const r of resList) {
        const hookEv = this.addEvent({ type: 'hook', eventName, file: rel, ...r });
        results.push(hookEv);
      }
    }
    return results;
  }

  clear() {
    this.stop();
    this.messages = [];
    this.events = [];
    this.plan = [];
    this.files = [];
    this.findings = '';
    this.hub.broadcast({ type: 'agent_full', agent: this.full() });
    this.touch();
  }

  async dispose() {
    this.stop();
    this.desktop?.stop();
    this.sandboxWindow?.close().catch(() => { /* cleanup on stop */ });
    await this.browser.close({ forget: true });
  }

  // ---- context management --------------------------------------------------

  // Characters of a message as the engine sees it. Qwen-style templates only render reasoning for
  // steps after the latest user message, so earlier reasoning is not counted.
  msgChars(m, withThinking = true) {
    const correction = settings.engine === 'llamacpp' ? modelCorrection(m) : '';
    const contentChars = correction ? m.modelContent.length + correction.length : m.content?.length || 0;
    return contentChars + (withThinking ? m.thinking?.length || 0 : 0) + (m.tool_calls ? JSON.stringify(m.tool_calls).length : 0) + (m.images?.length || 0) * 576 * this.charsPerToken;
  }

  historyChars() {
    // 2026-11-08: toOpenAI wraps harness notes as tool responses, so Qwen still renders reasoning
    // back to the real user query. Counting from the last harness note understated the context.
    const lastUser = this.messages.findLastIndex((m) => m.role === 'user' && (settings.engine !== 'llamacpp'
      || (!/^\[Ruvo\b/.test(String(m.content))
        && !(String(m.content).trim().startsWith('<tool_response>') && String(m.content).trim().endsWith('</tool_response>')))));
    return this.messages.reduce((n, m, i) => n + this.msgChars(m, i > lastUser), 0);
  }

  // Learns how many characters make one token for this agent's mix of prose, JSON and code from the
  // engine's real prompt size, so the context is neither wasted (too cautious) nor overrun.
  calibrate(stats, overheadChars) {
    const tokens = (stats?.promptTokens || 0) + (stats?.cachedTokens || 0);
    if (tokens < 2000 || this.messages.some((m) => m.images?.length)) return;
    const measured = (overheadChars + this.historyChars()) / tokens;
    this.charsPerToken = Math.min(5, Math.max(2.5, 0.7 * this.charsPerToken + 0.3 * measured));
  }

  // Shrinks history in place once it passes COMPACT_HIGH of the context, down to COMPACT_LOW:
  // first old tool outputs, images and reasoning are trimmed, then the oldest turns are removed.
  // Returns null when nothing was needed, else { before, after, dropped }. For the final report (high 1)
  // it only has to fit: no tool results follow, and compacting there costs a notes call and a re-read of
  // the prompt, which made goal-3's pizza answer arrive after the task's time was up (2026-10-31).
  shrink(ctx, overheadChars, high = COMPACT_HIGH) {
    const budget = (ctx - REPLY_RESERVE) * this.charsPerToken - overheadChars;
    const before = this.historyChars();
    if (before <= budget * high) return null;
    const msgs = this.messages;

    // Every tool result before the latest batch gets trimmed, so this doesn't run again next step.
    const lastCall = msgs.findLastIndex((m) => m.tool_calls?.length);
    const lastImage = msgs.findLastIndex((m) => m.images?.length);
    const trimTool = (m) => {
      if (m.role !== 'tool' || m.compacted) return;
      if (BROWSER_TOOLS.has(m.tool_name) && m.content.startsWith('URL:')) {
        m.content = `${m.content.split('\n').slice(0, 2).join('\n')}\n[old page listing removed; call browser_read for the current page]`;
      } else if (this.role === 'coder' && m.tool_name === 'read_file' && m.content.length > 700) {
        const orig = m.content;
        const midLines = orig.slice(350, Math.max(350, orig.length - 250)).split(/\r?\n/)
          .filter((l) => /^(?:\s*\d+\|\s*)?(?:export\s+|(?:async\s+)?function\s+|class\s+|def\s+)/.test(l))
          .slice(0, 10)
          .map((l) => l.trim().slice(0, 90));
        const sigs = midLines.length ? `\nSymbols:\n${midLines.join('\n')}` : '';
        const stub = `${orig.slice(0, 350)}${sigs}`.slice(0, 680);
        m.content = `${stub}\n...\n${orig.slice(-220)}\n[... ${orig.length - 600} characters of old read_file compacted]`;
      } else if (m.content.length > 700) {
        m.content = `${m.content.slice(0, 600)}\n[... ${m.content.length - 600} characters of old output removed]`;
      }
      m.compacted = true;
    };
    if (this.role === 'coder') {
      const readIndices = [];
      msgs.forEach((m, i) => {
        if (m.thinking && i < msgs.length - 4) delete m.thinking;
        if (m.images?.length && i !== lastImage) {
          delete m.images;
          m.content = `${m.content} [image removed to save context]`;
        }
        if (i <= lastCall && m.role === 'tool' && m.tool_name === 'read_file' && !m.compacted) readIndices.push(i);
      });
      const protectedReads = new Set(readIndices.slice(-3));
      for (let i = 0; i <= lastCall; i++) {
        if (protectedReads.has(i)) continue;
        trimTool(msgs[i]);
        if (this.historyChars() <= budget * COMPACT_TRIMMED_OK) break;
      }
      if (this.historyChars() > budget * COMPACT_TRIMMED_OK) {
        for (const idx of protectedReads) {
          trimTool(msgs[idx]);
          if (this.historyChars() <= budget * COMPACT_TRIMMED_OK) break;
        }
      }
    } else {
      msgs.forEach((m, i) => {
        if (m.thinking && i < msgs.length - 4) delete m.thinking;
        if (m.images?.length && i !== lastImage) {
          delete m.images;
          m.content = `${m.content} [image removed to save context]`;
        }
        if (i <= lastCall) trimTool(m);
      });
    }

    // Observation masking before dropping whole turns: replace bulky old tool outputs with short
    // headers (tool name, path/url/command, exit code) so we avoid unnecessary summarization swaps.
    if (this.historyChars() > budget * COMPACT_TRIMMED_OK) {
      for (let i = 0; i < lastCall; i++) {
        const m = msgs[i];
        if (m?.role !== 'tool' || typeof m.content !== 'string' || m.content.length <= 240) continue;
        // Preserve coder's symbol-signature stubs created by trimTool above.
        if (this.role === 'coder' && m.tool_name === 'read_file' && m.content.includes('\nSymbols:\n')) continue;
        let args = {};
        for (let j = i - 1; j >= 0; j--) {
          if (msgs[j]?.role !== 'assistant') continue;
          const list = msgs[j].tool_calls || [];
          const tc = (m.tool_call_id && list.find((c) => c.id === m.tool_call_id)) || list.find((c) => c.function?.name === m.tool_name) || list[0];
          args = tc?.function?.arguments || {};
          break;
        }
        const masked = maskOldObservation(m.tool_name, m.content, args);
        if (masked.length < m.content.length) {
          m.content = masked;
          m.compacted = true;
        }
        if (this.historyChars() <= budget * COMPACT_TRIMMED_OK) break;
      }
    }

    // Still above the target: remove whole turns (an assistant step with its results), oldest
    // first, keeping the first user message, the current request and the latest few turns.
    const dropped = [];
    let total = this.historyChars();
    if (total > budget * COMPACT_TRIMMED_OK) {
      const notesAt = msgs.findIndex((m) => m.notes);
      if (notesAt >= 0) msgs.splice(notesAt, 1); // rebuilt from this.findings below
      const firstUser = msgs.findIndex((m) => m.role === 'user');
      const task = msgs.findLast((m) => m.role === 'user' && !m.content.startsWith('[Ruvo'));
      let i = firstUser + 1;
      total = this.historyChars();
      while (total > budget * COMPACT_LOW && i < msgs.length) {
        if (msgs[i] === task) { i++; continue; }
        let j = i + 1;
        while (j < msgs.length && msgs[j].role === 'tool') j++;
        if (j > msgs.length - 6) break; // keep the latest turns intact
        for (const m of msgs.splice(i, j - i)) { total -= this.msgChars(m); dropped.push(m); }
      }
    }
    // Last-resort safeguard: if parallel tool outputs in the latest turn alone exceed the context budget,
    // shorten them (keeping key facts via shortenToolResult, then head-trimming if still over) so the
    // next model call doesn't crash with context-window overflow. Full copies stay in this.evidence.
    if (budget > 0 && this.historyChars() > budget * 0.92) {
      const latestCall = msgs.findLastIndex((m) => m.tool_calls?.length);
      const latestTools = msgs.slice(latestCall + 1).filter((m) => m.role === 'tool' && typeof m.content === 'string')
        .sort((a, b) => b.content.length - a.content.length);
      for (const m of latestTools) {
        if (this.historyChars() <= budget * COMPACT_LOW) break;
        if (m.content.length > 1500 && !m.shortened) {
          const s = shortenToolResult(m.content);
          if (s.length < m.content.length) { m.content = s; m.shortened = true; }
        }
      }
      if (this.historyChars() > budget * 0.92) {
        const perToolFloor = Math.max(400, Math.floor((budget * 0.75) / Math.max(1, latestTools.length)));
        for (const m of latestTools.sort((a, b) => b.content.length - a.content.length)) {
          const excess = this.historyChars() - Math.floor(budget * 0.88);
          if (excess <= 0) break;
          if (m.content.length <= perToolFloor) continue;
          const keep = Math.max(perToolFloor, m.content.length - excess - 64);
          if (keep < m.content.length) {
            const cut = m.content.length - keep;
            m.content = `${m.content.slice(0, keep)}\n[... ${cut} characters trimmed to fit context window]`;
            m.compacted = true;
          }
        }
      }
    }
    return { before, dropped };
  }

  // A compact transcript of removed turns, for writing progress notes.
  digest(dropped) {
    const lines = [];
    for (const m of dropped) {
      if (m.role === 'user') lines.push(`USER: ${m.content.slice(0, 600)}`);
      if (m.role === 'assistant') {
        if (m.content?.trim()) lines.push(`AGENT: ${m.content.slice(0, 800)}`);
        for (const c of m.tool_calls || []) lines.push(`CALL ${c.function?.name} ${JSON.stringify(c.function?.arguments ?? {}).slice(0, 300)}`);
      }
      if (m.role === 'tool') lines.push(`RESULT (${m.tool_name}): ${m.content.replace(/\s+/g, ' ').slice(0, 700)}`);
    }
    const text = lines.join('\n');
    return text.length > 18000 ? `${text.slice(0, 6000)}\n[...]\n${text.slice(-12000)}` : text;
  }

  // Fallback when the model can't write the notes: a plain log of what was tried.
  heuristicNotes(dropped) {
    const log = dropped.flatMap((m) => (m.tool_calls || []).map((c) => `- ${c.function?.name} ${JSON.stringify(c.function?.arguments ?? {}).slice(0, 160)}`));
    return `${this.findings ? `${this.findings}\n\n` : ''}Earlier actions (results not kept):\n${log.join('\n')}`.slice(-4000);
  }

  // Has the model merge the removed turns into its running progress notes, so facts found early in a
  // long task survive compaction instead of being re-researched.
  async summarizeNotes(dropped, signal, focus = '') {
    const task = this.messages.findLast((m) => m.role === 'user' && !m.content.startsWith('[Ruvo'))?.content || '';
    const focusNote = String(focus || '').trim() ? `\nFOCUS REQUESTED BY USER: ${String(focus).trim()}\n` : '';
    const packet = `TASK:\n${task.slice(0, 2000)}\n${focusNote}\nEXISTING NOTES:\n${this.findings || '(none)'}\n\nOLDER STEPS BEING REMOVED FROM THE AGENT'S MEMORY:\n${this.digest(dropped)}\n\n`
      + 'Write updated progress notes for the agent that merge the existing notes with what these steps show. Use these headings:\n'
      + 'Findings: concrete facts, numbers, names, with their source URL or file path.\nDone: what was completed or created.\n'
      + 'Dead ends: what failed or was blocked (sites, commands, approaches), so it is not retried.\nNext: what remains to do.\n'
      + 'Keep every fact the final answer may need. At most 400 words. No preamble.';
    let notes = '';
    const activeModel = this.pinModel ? this.model : tierModelFor(this.model, this.role);
    await chat({
      model: fastModelFor(activeModel, this.role),
      vision: this.visionEnabled(),
      requestedCtx: this.numCtx || undefined,
      buildMessages: () => [
        { role: 'system', content: 'You keep concise, factual progress notes for an AI agent working on a long task.' },
        { role: 'user', content: packet },
      ],
      think: false,
      signal,
      onContent: (t) => { notes += t; },
    });
    notes = notes.trim();
    if (notes.length < 40) throw new Error('empty notes');
    return notes.slice(0, 4000);
  }

  insertNotes() {
    if (!this.findings || this.messages.some((m) => m.notes)) return;
    const firstUser = this.messages.findIndex((m) => m.role === 'user');
    const plan = this.plan.length ? `\nCurrent plan: ${this.plan.map((s) => `${s.step} (${s.status})`).join('; ')}` : '';
    this.messages.splice(firstUser + 1, 0, {
      role: 'user',
      notes: true,
      content: `${NOTES_TAG}: older steps were condensed to fit the context window. Rely on these notes; don't redo work they list as done or retry dead ends.]\n${this.findings}${plan}`,
    });
  }

  compactNotice(r, how) {
    const k = (n) => `${Math.round(n / 1000)}K`;
    this.addEvent({
      type: 'notice',
      content: `Compacted history to fit the context window (${k(r.before)} → ${k(this.historyChars())} characters${r.dropped.length ? `; ${r.dropped.length} older messages condensed into progress notes${how}` : ''}).`,
      ...(r.dropped.length ? { details: this.findings } : {}),
    });
  }

  // Runs between steps, before the engine is busy, so the model can write the progress notes.
  async compact(ctx, overheadChars, signal, high = COMPACT_HIGH) {
    const r = this.shrink(ctx, overheadChars, high);
    if (!r) return false;
    let how = '';
    // A slow model (bigger than RAM, reading ~60 tok/s) would spend minutes reading the dropped turns
    // and then re-read the whole conversation: a plain log instead (Qwen3.8-Flash-Next, 2026-11-12).
    if (r.dropped.length && this.caps?.slow) {
      this.findings = this.heuristicNotes(r.dropped);
      how = ' (as a plain log: slow model)';
    } else if (r.dropped.length) {
      this.setActivity('Writing progress notes…');
      try {
        this.findings = await this.summarizeNotes(r.dropped, signal);
      } catch (err) {
        if (signal?.aborted) throw err;
        this.findings = this.heuristicNotes(r.dropped);
        how = ' (as a plain log; the summary failed)';
      }
      this.setActivity(null);
    }
    this.insertNotes();
    if (this.role === 'coder' && this.workspace && this.findings) {
      const planLine = this.plan.length ? `\n\n## Plan\n${this.plan.map((s) => `- [${s.status === 'done' ? 'x' : ' '}] ${s.step} (${s.status})`).join('\n')}` : '';
      await writeScratchpad(this.workspace, `# Progress Notes\n${this.findings}${planLine}`);
    }
    this.compactNotice(r, how);
    if (r.dropped.length) this.condensed = true; // suggestHelpers, before the next step
    return true;
  }

  // Once per task (helperTip says when); the tool is put on this task's list if it wasn't picked.
  suggestHelpers() {
    const memo = (this.taskMemo ||= { searches: new Set(), reads: new Set() });
    this.condensed = false;
    if (memo.helperTip || this.finishRequested) return;
    const tip = helperTip({ parentId: this.parentId, role: this.role, events: this.events.slice(Math.max(0, this.events.findLastIndex((e) => e.type === 'user'))) });
    if (!tip || !this.activeTools({ full: true }).some(([n]) => n === 'delegate')) return;
    memo.helperTip = true;
    this.toolShortlist?.add('delegate');
    this.addNote(tip);
  }

  // Safety pass inside the engine call, for when the context turns out smaller than expected
  // (first run, or the model was reloaded with less context). No model call possible here.
  compactNow(ctx, overheadChars, high = COMPACT_HIGH) {
    // 2026-11-08: keep the outer pass's final-report threshold. Reapplying 0.85 here forced a
    // second compaction/re-read even when the final answer's history already fitted.
    const r = this.shrink(ctx, overheadChars, high);
    if (!r) return;
    if (r.dropped.length) this.findings = this.heuristicNotes(r.dropped);
    this.insertNotes();
    if (this.role === 'coder' && this.workspace && this.findings) {
      const planLine = this.plan.length ? `\n\n## Plan\n${this.plan.map((s) => `- [${s.status === 'done' ? 'x' : ' '}] ${s.step} (${s.status})`).join('\n')}` : '';
      writeScratchpad(this.workspace, `# Progress Notes\n${this.findings}${planLine}`).catch(() => { /* scratchpad write is best-effort */ });
    }
    this.compactNotice(r, ' (as a plain log)');
  }

  // Old tool results, shortened to their facts (2026-11-23, owner: "make token usage more effective"): 48 cloud steps
  // re-sent 2.9M tokens, mostly pages read many steps before. The 6 newest results stay whole; older long ones keep
  // their start and the lines with facts (prices, dates, times, links, counts). The fact check is unaffected: it reads
  // its own full copy (this.evidence). Done in batches (24,000+ characters saved at once) so the cached prompt
  // prefix changes rarely, not every step.
  shrinkOldToolResults({ keep = 6, minLen = 3000, minSaving = 24000 } = {}) {
    const tools = this.messages.filter((m) => m.role === 'tool');
    const masked = maskSupersededTools(this.messages, { keep });
    const old = tools.slice(0, Math.max(0, tools.length - keep)).filter((m) => !m.shortened);
    const changes = [];
    for (const m of old) {
      const orig = String(m.content);
      const next = masked.get(m) ?? (orig.length > minLen ? shortenToolResult(orig) : orig);
      if (next.length < orig.length) changes.push([m, next]);
    }
    const saving = changes.reduce((n, [m, s]) => n + String(m.content).length - s.length, 0);
    if (saving < minSaving) return 0;
    for (const [m, s] of changes) { m.content = s; m.shortened = true; }
    return saving;
  }

  // Adds an instruction for the next step. Appended to the latest tool result when possible: a new
  // user message would move the chat template's "last user query" and invalidate the prompt cache.
  addNote(text) {
    const last = this.messages.at(-1);
    if (last?.role === 'tool') last.content += `\n\n${text}`;
    else this.messages.push({ role: 'user', content: text });
  }

  // Built-in tools plus the ones agents saved with save_tool (my_*), which every role can use.
  allTools() {
    return { ...this.tools, ...customTools(this) };
  }

  // The role's tools; for General and large roles (>20 tools), the task's shortlist (toolpicker.js) when there is one.
  activeTools({ full = false } = {}) {
    const allowed = roleOf(this.role).tools;
    const list = this.toolShortlist && !full ? this.toolShortlist : null;
    const isPlan = this.permissionMode === 'plan';
    return Object.entries(this.allTools()).filter(([name, t]) => (!isPlan || !PLAN_HIDDEN_TOOLS.has(name)) && (!allowed || allowed.includes(name) || (name === 'more_tools' && !!list) || this.extraTools.includes(name) || t.custom) && (!list || list.has(name) || t.custom) && (!t.available || t.available()));
  }

  // Reasons why requested tools remain hidden by available() even after clearing toolShortlist.
  unavailableToolsNote(need) {
    const req = String(need || '').toLowerCase();
    if (!req) return '';
    const gated = [
      ['browser_look', /\bbrowser_look\b|\bscreenshot\b|\bvision\b|\bvisual\b|\bsee (?:the )?(?:page|screen|frame|video)\b|\blook at\b/],
      ['desktop_look', /\bdesktop_look\b|\bscreenshot\b|\bvision\b|\bdesktop\b/],
      ['wait', /\bwait\b|\bpause\b|\bsleep\b/],
      ['ask_user', /\bask_user\b/],
      ['request_sign_in', /\brequest_sign_in\b|\bsign[- ]?in\b/],
    ];
    const tools = this.allTools();
    const reasons = [];
    for (const [name, pat] of gated) {
      const t = tools[name];
      if (!t || !pat.test(req) || !t.available || t.available()) continue;
      if (name === 'browser_look' || name === 'desktop_look') {
        reasons.push(!this.caps?.vision
          ? `${name} (unavailable: current model does not support vision)`
          : `${name} (unavailable: Vision is turned off for this agent — enable Vision in agent settings)`);
      } else if (name === 'wait') {
        reasons.push(this.sandbox
          ? `${name} (unavailable: not available in sandbox mode)`
          : `${name} (unavailable: requires goal mode (workBudget > 0))`);
      } else {
        reasons.push(`${name} (unavailable: not available for helper agents)`);
      }
    }
    return reasons.length ? ` Unavailable for this agent: ${reasons.join('; ')}.` : '';
  }

  // more_tools: adds the tools a need calls for (or all of them) to this task's shortlist.
  expandTools(need) {
    const unavail = this.unavailableToolsNote(need);
    if (!this.toolShortlist) return `You already have every available tool.${unavail}`;
    const all = this.activeTools({ full: true }).map(([n]) => n);
    const added = expand(need, all).filter((n) => !this.toolShortlist.has(n));
    if (!added.length || added.length >= all.length - this.toolShortlist.size) {
      this.toolShortlist = null;
      return `${unavail ? `Every currently permitted tool is now available.${unavail}` : 'All tools are available now. They appear in your tool list from the next step.'}`;
    }
    added.forEach((n) => this.toolShortlist.add(n));
    return `Added for this task: ${added.join(', ')}. They appear in your tool list from the next step. If these still aren't what you need, call more_tools again with need "everything".${unavail}`;
  }

  // Environment, memory and playbooks, captured at the start of each task (see systemPrompt).
  async loadTaskContext() {
    const task = this.currentRequest();
    const [env, memory, playbooks, lessons, past, slowGpu] = await Promise.all([
      detectEnvironment().then(environmentText).catch(failed('agent:environment', '')),
      memoryForPrompt(task).catch(() => ''), // About me + the notes this task is about
      listPlaybooks().catch(failed('agent:playbooks', [])),
      lessonsFor(task).catch(() => ({ text: '', ids: [] })),
      this.keepsPastTasks() ? pastTasksFor(task).catch(failed('agent:past-tasks', '')) : '',
      slowGpuNote(), // gpumem.js: other programs holding video memory make the model 2-3x slower
    ]);
    if (slowGpu) this.addEvent({ type: 'notice', content: slowGpu });
    // What memory this task's instructions carried, shown under its answer with a ✕ each (memoryFacts, finalizeFacts).
    try { this.memoryUsed = memoryFacts(memory); } catch { this.memoryUsed = []; } // optional: the answer just shows no memory list
    this.pastFrom = { event: this.events.length, at: Date.now() };
    // Memory counts too, so "the user is 23" ranks under-25 fee facts up for a car rental (see factsFor).
    let facts = '';
    try { facts = factsFor(task, 12, memory); } catch { /* optional */ }
    await this.captureRecords(task);
    let records = '';
    try { records = recordsFor(task); } catch { /* optional */ }
    const lower = task.toLowerCase();
    // The playbook whose phrases cover most of the request wins ("plan my 3 days" with flight times is
    // an itinerary, not a flight search).
    const score = (p) => (p.when || []).filter((w) => lower.includes(w)).reduce((s, w) => s + w.length, 0);
    const matchedPlaybook = playbooks.map((p) => ({ p, s: score(p) })).filter((x) => x.s > 0).sort((a, b) => b.s - a.s)[0]?.p || null;
    // General agents get the tools this task calls for (toolpicker.js), plus any already used in
    // this conversation so its history stays understandable.
    this.tipsGiven = new Set();
    this.manyReads = { files: [], told: null };
    this.checksAsked = new Set(); // botCheckHandoff()
    this.toolShortlist = null;
    this.dealAnswered = null; // researchBrake()
    this.pagesAfterDeal = 0;
    this.samePlaces = new Set(); // samePlaceNote()
    this.youngCarSearched = false;
    this.stayFirstAsked = false;
    this.monthFirstAsked = false;
    this.textCallRetried = false;
    this.approvalAsked = false;
    this.approvedThisTurn = 0; // approved actions run in this task (see claimsDone)
    this.dealUrls = new Set(); // results pages deal_search read
    this.sureFirstAsked = false;
    this.lastBrowserUrl = null; // stuck-on-a-page brake
    this.browserRepeats = new Map();
    this.pageActions = new Map();
    this.lastBrowserY = null;
    this.stuckRefusals = 0; // clicks and scrolls refused as not working (STUCK_WRAP_UP)
    // "toolShortlist": false in data/settings.json (or AGENT_STUDIO_SHORTLIST=0) turns it off, for
    // comparing the lesson suite with and without it.
    const allowedRole = roleOf(this.role).tools;
    if ((!allowedRole || allowedRole.length > 20) && settings.toolShortlist !== false && process.env.AGENT_STUDIO_SHORTLIST !== '0') {
      const fullList = this.activeTools({ full: true }).map(([n]) => n);
      const pool = fullList.includes('more_tools') ? fullList : [...fullList, 'more_tools'];
      const used = this.messages.flatMap((m) => (m.tool_calls || []).map((c) => c.function?.name)).filter(Boolean);
      const essentials = (ROLE_ESSENTIALS[this.role] || []).filter((n) => pool.includes(n));
      const s = shortlist(`${task}\n${this.messages.filter((m) => m.role === 'user').slice(-3).map((m) => String(m.content).slice(0, 400)).join('\n')}`, pool);
      if (s) this.toolShortlist = new Set([...s.names, ...essentials, ...used.filter((n) => pool.includes(n))]);
    }
    // A matching playbook brings the playbook tool (and with it the list of playbooks) into the prompt.
    if (matchedPlaybook && this.toolShortlist) this.toolShortlist.add('playbook');
    // The request already holds the figures to choose between: no searching for others (toolpicker.js).
    const given = givenFigures(task);
    if (given && this.toolShortlist) for (const n of GIVEN_FIGURES_SKIP) this.toolShortlist.delete(n);
    // 2026-11-09: reviewed/unverified past outputs must not prime the next answer.
    const rejected = [...rejectedAnswers(), ...this.events.filter(e => e.type === 'assistant' && /\*\*Not confirmed by a source:|\*\*Final check unavailable:/.test(e.content || '')).map(e => ({answer: e.content.split('\n\n' + UNCONFIRMED_MARK)[0]}))];
    this.messages = safePastMessages(this.messages, rejected);
    this.findings = safeRecall(this.findings, rejected);
    const scratchpad = this.role === 'coder' && this.workspace ? await readScratchpad(this.workspace).catch(() => { /* scratchpad read is optional */ return ''; }) : '';
    const repoMemory = this.role === 'coder' && this.workspace ? await readRepoMemory(this.workspace).catch(() => { /* repo memory read is optional */ return ''; }) : '';
    const projNotes = this.role === 'coder' && this.workspace ? await projectNotes(this.workspace, ((this.taskMemo ||= { searches: new Set(), reads: new Set() }).projectNotes ||= new Set())).catch(() => { /* project notes read is optional */ return ''; }) : '';
    if (this.role === 'coder' && this.workspace) this.instructionFiles = listInstructionFiles(this.workspace);
    this.promptCache = null;
    clearAutoSticky(this.id);
    this.taskContext = { files: this.role === 'coder' ? '' : workspaceFiles(this.workspace), env, memory: safeRecall(memory, rejected), playbooks, matchedPlaybook, lessons: lessons.text, past: safeRecall(past, rejected), lessonIds: lessons.ids, recipes: recipesFor(task), facts: safeRecall(facts, rejected), records, statements: statementsFor(task, this.workspace), given, clock: clockLine(task), today: new Date().toDateString(), timeZone: userTimeZone(), scratchpad, repoMemory, projectNotes: projNotes, permissionMode: this.permissionMode };
  }

  // Past tasks (pasttasks.js) are the user's own: not lessons or practice runs (graded or made up), not
  // helpers (their parent's task is the one that counts), not Claude's test asks.
  keepsPastTasks() {
    return !this.parentId && !/^(eval|practice:) /.test(this.name || '') && !/[\\/]workspaces[\\/](eval|practice|claude)([\\/]|$)/i.test(this.workspace || '');
  }

  // A finished task goes into the past-tasks database with the tools that worked, in order.
  recordPastTask(finalEvent) {
    if (!this.keepsPastTasks() || !finalEvent || !this.pastFrom) return;
    const tools = this.events.slice(this.pastFrom.event).filter((e) => e.type === 'tool' && e.status !== 'error').map((e) => ({ name: e.name, args: e.args }));
    recordTask({ task: this.currentRequest(), answer: finalEvent.content, tools, seconds: (Date.now() - this.pastFrom.at) / 1000, agent: this.id, event: finalEvent.id }).catch(() => {});
    this.pastFrom = null;
  }

  // Bills, subscriptions, policies, renewals, warranties, appointments and birthdays the user mentions
  // are saved to records before the agent starts, so its answer ("what's coming up?") uses them with
  // dates computed by records.js. The 9B model, left to call the records tool itself, once answered
  // before saving anything and put a monthly bill's next date a month too late.
  async captureRecords(text) {
    // Lessons (workspaces/eval) and Claude's test asks (workspaces/claude) never write the user's records.
    if (this.parentId || /[\\/]workspaces[\\/](eval[\\/]|claude([\\/]|$))/i.test(this.workspace) || !text || text === this.recordsCapturedFrom) return;
    if (!/\b(bill(ed|s)?|due|subscri\w*|renew\w*|birthday|anniversary|polic(y|ies)|premium|warranty|appointment|rent|payment|insurance|membership)\b/i.test(text)) return;
    this.recordsCapturedFrom = text;
    try {
      const reply = await this.quickChat(
        'You pick out bills, subscriptions and important dates a user mentions, for their records.',
        `THE USER WROTE:\n${text.slice(0, 3000)}\n\nList each bill, subscription, insurance policy, renewal, warranty, appointment or important date (birthday, anniversary) the user states as a fact about their own life, one per line, exactly like:\n`
          + 'RECORD: subscription | Gym membership | 40.00 | monthly | the 12th | Planet Gym\n'
          + '(kind: bill, subscription, policy, renewal, warranty, appointment or date | title | dollars or blank | once/weekly/biweekly/monthly/quarterly/every 6 months/yearly | the date exactly as the user wrote it, e.g. "March 3", "the 12th", "2027-01-23", or blank | company or blank). Birthdays and anniversaries are kind "date", yearly. '
          + 'Leave out questions, wishes and things to look up. Never include account numbers, balances or passwords. If there are none, reply NONE.',
        60000,
      );
      const saved = [];
      for (const line of [...reply.matchAll(/^\s*RECORD:\s*(.+)$/gim)].slice(0, 8)) {
        const [kind, title, amount, every, due, provider] = line[1].split('|').map((s) => s.trim());
        try {
          // An amount the user never wrote is the model's guess (it once copied the example's price): drop it.
          const { record } = addRecord({ kind, title, amount: amountUserWrote(amount, text), every: every || undefined, due: due || undefined, provider: provider || undefined, source: 'you said it' });
          saved.push(record.title);
        } catch { /* refused or malformed: skip */ }
      }
      if (saved.length) this.addEvent({ type: 'notice', content: `Saved to your Records: ${saved.join('; ')}. See or remove them in Memory & playbooks.` });
    } catch { /* best effort: the agent can still use the records tool */ }
  }

  // One short, tool-free model call (lessons, corrections). Returns the reply text.
  async quickChat(system, user, timeoutMs = 120000) {
    const activeModel = this.pinModel ? this.model : tierModelFor(this.model, this.role);
    const model = fastModelFor(activeModel, this.role);
    if (isToolsOnlyModel(model) || this.toolsOnlyModel) {
      throw Object.assign(new Error('Tool-call-only model cannot run tool-less helper prompts.'), { kind: 'tools_only' });
    }
    let reply = '';
    await chat({
      model,
      vision: this.visionEnabled(),
      requestedCtx: this.numCtx || undefined,
      buildMessages: () => [{ role: 'system', content: system }, { role: 'user', content: user }],
      think: false,
      signal: AbortSignal.timeout(timeoutMs),
      onContent: (t) => { reply += t; },
    });
    return reply;
  }

  // How many short calls may run side by side: the engine's own slots, or three for a cloud model.
  async formSlots() { return /^cloud:/i.test(String(this.model)) ? 3 : engineStatus().slots; }

  // One short call that must answer in a given JSON form (for_each): the agent's own model, so nothing is reloaded, without
  // thinking and at temperature 0, because it copies instead of writing.
  async formChat({ system, messages, schema, maxTokens, signal }) {
    const model = this.pinModel ? this.model : tierModelFor(this.model, this.role);
    if (isToolsOnlyModel(model) || this.toolsOnlyModel) throw new Error('This model only answers with tool calls, so it cannot read items for for_each. Switch this agent to a general model.');
    let reply = '';
    await chat({
      model, vision: this.visionEnabled(), requestedCtx: this.numCtx || undefined, think: false, temperature: 0, format: schema, maxTokens,
      buildMessages: () => [{ role: 'system', content: system }, ...messages],
      signal: AbortSignal.any([AbortSignal.timeout(240000), ...(signal ? [signal] : [])]),
      onContent: (t) => { reply += t; },
    });
    return reply;
  }

  // All the files (or all the parts) in one for_each run, with the columns planned in one short call. The text for the model, or
  // '' when it can't be done (then the model is told to call for_each itself).
  async readManyNow({ items, whole, rows = false, n }, file, signal) {
    if (n > 150 || !this.formChat) return '';
    try {
      const [{ listItems, planTable }, { wholeText }] = await Promise.all([import('./foreach.js'), import('./doctools.js')]);
      const list = fs.statSync(file).isDirectory() || rows ? await listItems(file, { resolve: (p) => p }) : null, sample = list ? await list.items[0].load() : (await wholeText(file, { signal })).text;
      const plan = await planTable({ request: this.currentRequest(), sample, whole, rows, has: list?.columns || [], ask: (q) => this.formChat(q), signal });
      if (!plan) return '';
      const out = await this.runTool({ function: { name: 'for_each', arguments: { items, instruction: plan.instruction, fields: plan.fields, several: whole } } }, signal);
      if (/^COUNTS: ITEMS READ=0;/m.test(out.text)) return ''; // nothing could be read this way: the agent goes on as it wanted to
      return out.failed ? '' : `Ruvo read ${whole ? 'the whole document' : `all ${n} ${rows ? 'rows' : 'files'}`} in one go instead of one after another (for_each on ${items}):\n${out.text}\n\nAnswer from this table and its totals. If a column is missing for the question, call for_each with other fields. To see one ${whole ? 'part' : rows ? 'row' : 'file'} in full, ${rows ? 'read the file' : 'ask for it again'}.`;
    } catch (err) {
      if (signal?.aborted) throw err;
      return ''; // the plan or the run failed: the model gets the ready call instead
    }
  }

  // ---- questions and ratings ------------------------------------------------

  // ask_user: shows a question card; the agent keeps working on whatever doesn't depend on it.
  // extra.signIn (request_sign_in): the card offers "Sign in now", which opens Take control.
  askUser(question, options = [], extra = {}) {
    const ev = this.addEvent({ type: 'question', question: String(question).slice(0, 600), options: options.map(String).slice(0, 6), answered: false, ...extra });
    this.pendingQuestion = ev.id;
    this.emitSummary();
    this.hub.push?.({ title: `${this.name} ${extra.check ? `needs you to pass a bot check on ${extra.signIn}` : extra.signIn ? `needs you to sign in to ${extra.signIn}` : 'has a question'}`, body: ev.question.slice(0, 240), tag: `question-${ev.id}`, agentId: this.id });
    return ev;
  }

  answerQuestion(eventId, text) {
    const ev = this.events.find((e) => e.id === eventId && e.type === 'question');
    text = String(text || '').trim();
    if (!ev || ev.answered || !text) return;
    this.updateEvent(ev, { answered: true, answer: text });
    if (this.pendingQuestion === eventId) this.pendingQuestion = null;
    this.emitSummary();
    if (ev.check) {
      this.send(/^skip/i.test(text)
        ? `The user skipped the bot check on ${ev.signIn}. Don't try that site again in this task: use other sources and say what you couldn't check.`
        : `The user passed the bot check on ${ev.signIn} in your browser. Open the page you needed there again with browser_open (or browser_read if it's showing) and continue.`);
      return;
    }
    if (ev.signIn) {
      const skipped = /^skip/i.test(text);
      if (!skipped) recordConnectedSite(ev.signIn, { note: 'signed in via Take control' });
      this.send(skipped
        ? `The user skipped signing in to ${ev.signIn}. Continue without their account: use public pages and say what you couldn't check.`
        : `The user finished signing in to ${ev.signIn} in your browser. Call browser_read and continue the task. If it still shows a sign-in form or a code prompt, call request_sign_in again (don't click or type on it yourself).`);
      return;
    }
    this.send(`Answer to your question "${ev.question}": ${text}`);
  }

  // "Take control" for a sign-in card after Ruvo restarted (which closes browsers): reopen
  // the sign-in page first.
  async reopenSignIn() {
    const ev = this.pendingQuestion && this.events.find((e) => e.id === this.pendingQuestion);
    if (!ev?.signIn || ev.answered) return;
    // A bot check: open the blocked page itself (fetch_url's block left nothing open in the browser),
    // unless it's already showing; never follow a "Sign in" link.
    if (ev.check) {
      const showing = this.browser.page && !this.browser.page.isClosed() && this.browser.page.url().includes(ev.signIn);
      if (!showing) await this.browser.open(ev.signInUrl).catch(() => {});
      return;
    }
    if (this.browser.page && !this.browser.page.isClosed()) return;
    await this.browser.openSignIn(ev.signInUrl || signInUrl(ev.signIn)).catch(() => {});
  }

  // "Done" in the Browser panel ends a sign-in the agent asked for.
  signInDone() {
    const ev = this.pendingQuestion && this.events.find((e) => e.id === this.pendingQuestion);
    if (ev?.signIn && !ev.answered) this.answerQuestion(ev.id, 'Done: signed in');
  }

  // 👍 / 👎 on an answer: votes on the lessons it used or produced; a 👎 note becomes a lesson.
  async rate(eventId, rating, note = '') {
    const ev = this.events.find((e) => e.id === eventId && e.type === 'assistant');
    if (!ev || !['up', 'down'].includes(rating)) return;
    note = String(note || '').trim().slice(0, 500);
    this.updateEvent(ev, { rating, ratingNote: note || undefined });
    await rateLessons({ used: ev.lessonsUsed || [], made: ev.lessonsMade || [] }, rating).catch(failed('rating:lessons'));
    await rateTask({ agent: this.id, event: ev.id }, rating).catch(failed('rating:task'));
    if (rating === 'down' && note) this.learnFromCorrection(ev, note).catch(failed('rating:learn'));
  }

  // The user's correction is kept in their own words, used from the next task on. (It used to be
  // rewritten by the model first, which could change what the user meant.)
  async learnFromCorrection(ev, note) {
    const i = this.events.indexOf(ev);
    const request = this.events.slice(0, i).findLast((e) => e.type === 'user')?.content || '';
    const text = `On tasks like "${request.replace(/\s+/g, ' ').slice(0, 90)}", the user said the answer was wrong: "${String(note).replace(/\s+/g, ' ').slice(0, 250)}"`;
    const tags = (request.toLowerCase().match(/[a-z]{4,}/g) || []).slice(0, 6);
    const ids = await addLessons([{ text, tags, fromUser: true }], `correction: ${request.slice(0, 80)}`);
    if (ids.length) this.addEvent({ type: 'notice', content: 'Saved your correction, in your words, for future tasks.', details: `- ${text}` });
  }

  // The user's latest request (with the one before it when it is a short follow-up like "try again").
  currentRequest() {
    const asks = this.messages.filter((m) => m.role === 'user' && !m.content.startsWith('[Ruvo')).map((m) => m.content);
    const last = asks.at(-1) || '';
    return last.length < 80 && asks.length > 1 ? `${asks.at(-2)}\n${last}` : last;
  }

  // Facts the user stated about themselves go into Memory's "About me", so the next agent knows them
  // (an agent hunting under-25 car-rental deals didn't know the user is 23: they had told a different
  // agent). Only what the user wrote counts; account numbers, balances, passwords, IDs and health
  // details are never saved. Best effort, in the background, after the task.
  async learnAboutUser(turnMsg) {
    if (this.parentId || /[\\/]workspaces[\\/]eval[\\/]/i.test(this.workspace)) return;
    const said = this.messages.slice(Math.max(0, this.messages.indexOf(turnMsg)))
      .filter((m) => m.role === 'user' && !m.content.startsWith('[Ruvo'))
      .map((m) => m.content.replace(/^Answer to your question "[^"]*": /, '')).join('\n').slice(0, 3000);
    // Cheap pre-filter: most requests say nothing about the user.
    if (!/\b(i am|i'm|im|i'll|i will|i live|i have|i fly|i drive|i work|i prefer|my|we|we're|our|me and)\b/i.test(said)) return;
    try {
      const reply = await this.quickChat(
        'You pick out lasting facts a user states about themselves, for an assistant\'s memory.',
        `THE USER WROTE:\n${said}\n\nList facts about the user that would help with future tasks: age, where they live or fly from, family members, vehicles, upcoming trips with dates, standing preferences (budget, brands, how they like results). `
          + 'Only facts the user stated about themselves in the text above; not task instructions, not anything found on the web. '
          + 'Never include account numbers, balances, passwords, codes, government IDs, card numbers or health details. '
          + 'Bills, subscriptions, policies and dates (birthdays) go to records separately: leave them out. '
          + 'One fact per line, written about "the user", exactly like:\nFACT: The user is 23 years old\nIf there are none, reply NONE.',
      );
      const facts = [...reply.matchAll(/^\s*FACT:\s*(.+)$/gim)].map((m) => m[1].trim())
        .filter((f) => !/\d{6,}|account|password|passcode|balance|routing|ssn|social security|card number|pin\b|diagnos|medication/i.test(f))
        .slice(0, 5);
      if (!facts.length) return;
      const added = await addAboutMe(facts);
      if (added.length) this.addEvent({ type: 'notice', content: `Saved to your Memory (About me): ${added.join('; ')}. Edit or remove it in Memory & playbooks.` });
    } catch { /* best effort */ }
  }

  // After a finished task, writes down what would help a future agent with similar work. Runs in the
  // background once the agent is idle; failures are ignored (it must never get in the way).
  async learn(turnMsg, finalEvent) {
    const turn = this.messages.slice(Math.max(0, this.messages.indexOf(turnMsg)));
    const calls = turn.reduce((n, m) => n + (m.tool_calls?.length || 0), 0);
    // Helpers report to their parent, and benchmark runs would fill the store with test-task lessons.
    if (this.parentId || calls < 3 || /[\\/]workspaces[\\/]eval[\\/]/i.test(this.workspace)) return;
    const request = this.currentRequest();
    const answer = turn.findLast((m) => m.role === 'assistant' && m.content?.trim())?.content || '';
    const packet = `TASK:\n${request.slice(0, 1500)}\n\n${this.findings ? `PROGRESS NOTES:\n${this.findings.slice(0, 2500)}\n\n` : ''}WHAT THE AGENT DID:\n${this.digest(turn).slice(-9000)}\n\nFINAL ANSWER:\n${answer.slice(0, 1500)}\n\n`
      + 'Write lessons for future agents doing SIMILAR tasks on this computer. Good lessons are specific and reusable: which sources, sites or URLs worked and which were blocked, URL patterns or commands that worked, mistakes that cost time and how to avoid them, what the self-check or fact check caught, and what the user wanted when they corrected the agent. '
      + 'Only record what the tool results actually showed (a page loaded, a site blocked, a command worked); never turn the agent\'s own assumptions or unverified claims into a lesson. '
      + 'Not lessons: generic advice ("be thorough"), facts only useful for this exact task, personal details (names, account numbers, addresses). '
      + 'Write 0 to 3 lessons, one per line, exactly in this format:\nLESSON: <one or two sentences> | TAGS: <3-6 lowercase keywords saying when it applies>\nIf nothing non-obvious was learned, reply NONE.';
    try {
      const reply = await this.quickChat('You turn an AI agent\'s finished task into short, reusable lessons for future tasks.', packet);
      const lessons = parseLessons(reply);
      const ids = lessons.length ? await addLessons(lessons, request.slice(0, 100)) : [];
      if (finalEvent && ids.length) { finalEvent.lessonsMade = ids; this.touch(); }
      if (ids.length) this.addEvent({ type: 'notice', content: `Proposed ${ids.length} lesson${ids.length > 1 ? 's' : ''} for future tasks; ${ids.length > 1 ? 'they wait' : 'it waits'} for review and ${ids.length > 1 ? 'aren\'t' : 'isn\'t'} used until approved.`, details: lessons.map((l) => `- ${l.text}`).join('\n') });
    } catch { /* lessons are best effort */ }
  }

  // After a task with web research: durable facts (a company's fee or policy, what a site's prices
  // include) go to the fact store (facts.js) so the next agent doesn't research them again. A fact is
  // kept only when its source is a page this task actually read and that page contains the fact's
  // numbers (or most of its words): nothing the model only believes gets stored.
  async learnFacts(turnMsg) {
    if (this.parentId || /[\\/]workspaces[\\/]eval[\\/]/i.test(this.workspace)) return;
    const pages = pagesRead(this.evidence || []);
    if (!pages.length) return;
    const turn = this.messages.slice(Math.max(0, this.messages.indexOf(turnMsg)));
    const answer = turn.findLast((m) => m.role === 'assistant' && m.content?.trim())?.content || '';
    const packet = `TASK:\n${this.currentRequest().slice(0, 1000)}\n\nPAGES READ:\n${pages.slice(0, 25).map((p) => `- ${p.url} (${(p.title || '').slice(0, 80)})`).join('\n')}\n\nFINAL ANSWER:\n${answer.slice(0, 3000)}\n\n`
      + 'List facts from this work that stay true for months and would help future tasks: a company\'s fee or policy, what a site\'s prices include or exclude, eligibility rules, official contact methods. '
      + 'Not facts: prices for specific dates, availability, anything about the user, guesses. Each fact must come from one of the PAGES READ. '
      + 'Name the subject in the sentence. For under-25 rental fees use the topic "car rental under-25 fee" and say the amount per day, or whether shown prices already include it. Prefer the company\'s own pages over blogs. '
      + 'Up to 5, one per line, exactly:\nFACT: <subject, e.g. a company name> | <topic in a few words, e.g. car rental under-25 fee> | <one sentence> | <source URL from PAGES READ>\nIf there are none, reply NONE.';
    try {
      const reply = await this.quickChat('You extract durable, sourced facts from an AI agent\'s research.', packet);
      const norm = (u) => String(u).toLowerCase().replace(/^https?:\/\/(www\.)?/, '').replace(/[#?].*$/, '').replace(/\/+$/, '');
      const keep = [];
      for (const m of reply.matchAll(/^\s*FACT:\s*(.+?)\s*\|\s*(.+?)\s*\|\s*(.+?)\s*\|\s*(https?:\/\/\S+)\s*$/gim)) {
        const [, subject, rawTopic, fact, source] = m;
        const page = pages.find((p) => norm(p.url) === norm(source));
        if (!page) continue;
        const text = page.text.toLowerCase().replace(/(\d),(?=\d{3}\b)/g, '$1');
        // The page must name the subject: a "Turo" fact was once credited to a guide that never mentions Turo.
        if (!text.includes(subject.toLowerCase())) continue;
        const numbers = fact.match(/\d+(?:\.\d+)?/g) || [];
        const ok = numbers.length
          ? numbers.every((n) => new RegExp(`(?<![\\d.])${n.replace('.', '\\.')}(?![\\d])`).test(text))
          : (() => { const w = fact.toLowerCase().match(/[a-z]{5,}/g) || []; return w.length && w.filter((x) => text.includes(x)).length / w.length >= 0.6; })();
        if (!ok) continue;
        // One topic name for under-25 fees, which deal_search looks up.
        const topic = /under.?25|young (driver|renter)|underage/i.test(rawTopic) ? 'car rental under-25 fee' : rawTopic;
        keep.push({ subject, topic, fact, source: page.url });
      }
      const added = addFacts(keep);
      if (added.length) this.addEvent({ type: 'notice', content: `Saved ${added.length} checked fact${added.length > 1 ? 's' : ''} for future tasks (each found on a page this task read).`, details: added.map((f) => `- ${f.fact} (${f.source})`).join('\n') });
    } catch { /* best effort */ }
  }

  // ---- the agent loop ------------------------------------------------------

  // `priorMs`/`resumes`: set when resuming a task a restart interrupted (see resume()).
  async run({ priorMs = 0, resumes = 0 } = {}) {
    if (this.abort) return;
    const factEventStart = this.factEventStart = this.seq;
    const abort = (this.abort = new AbortController());
    this.setStatus('running');
    // Refresh model capabilities before loadTaskContext builds the tool shortlist so vision/thinking availability is known.
    try {
      await this.refreshCaps();
      await this.loadTaskContext();
      await this.expertPlan(abort.signal);
    } catch (err) {
      // Stopped (or failed) before the first step. This used to escape run(), which its callers start without
      // waiting, and the unhandled rejection ended the whole server (2026-12-02: Stop during an expert plan).
      this.abort = null;
      this.setActivity(null);
      if (err.name === 'AbortError' || abort.signal.aborted) {
        if (!this.hub.shuttingDown) this.addEvent({ type: 'notice', content: 'Stopped.' });
        this.setStatus('idle');
      } else {
        this.addEvent({ type: 'error', content: err.message });
        this.setStatus('error');
      }
      const preStepErr = err.name === 'AbortError' || abort.signal.aborted ? '' : err.message;
      for (const resolve of this.idleWaiters.splice(0)) resolve({ status: this.status, answer: '(no answer)', ...(preStepErr ? { error: preStepErr } : {}) });
      return;
    }
    this.taskMemo = null; // repeated searches/page reads are tracked per task
    // Everything tools return during this run, for the fact check (kept apart from the history, which
    // compaction trims). Results from earlier requests in this chat stay too (2026-11-23: the fact check only reads
    // this list, so after "find a cheaper deal" the $722 fare and flight times read in the previous task were
    // "not found in any source").
    this.evidence = carryEvidence(this.evidence || evidenceFrom(this.events)); // none yet: Ruvo restarted since, the saved steps have it
    this.inventedInputs = new Set();
    let lastSig = null;
    let repeats = 0;
    let nudges = 0;
    let checked = false;
    let factChecked = false;
    let logicRetried = false;
    const runTotals = { steps: 0, promptTokens: 0, cachedTokens: 0, outputTokens: 0 };
    let thinkNext = true; // auto mode: reason at the start of a task
    // Goal mode: work up to `workBudget` minutes, then report.
    const started = Date.now() - priorMs;
    this.runStarted = started; // for tools that need the work time left (wait)
    // Saved with the agent, so a restart mid-task can resume it.
    this.activeRun = { startedAt: Date.now(), resumes, workedMs: priorMs };
    // Read every step, so turning the budget on or off while the agent works takes effect.
    const budget = () => this.workBudget * 60000;
    const limit = () => (this.workBudget ? GOAL_MAX_STEPS : MAX_STEPS);
    let continues = 0;
    let askedContinue = false;
    let wrapUp = null; // why the agent is writing its final report
    let deliveryWrites = 0; // files the user asked for, written during the final report (asksForFile)
    let wrapRetry = false;
    let emptyWraps = 0;
    let emptyRetried = false;
    let computeNudged = false;
    let inputsNudged = false; // a number the user gave was left out of the calculation: said once
    let statementNudged = false;
    let draftNudged = false;
    let linksNudged = false, jobLinksNudged = false; // asked once to add the links the user wanted (missingLinks)
    let jobsLeftNudged = false; // asked once to list the jobs found instead of only counting them (jobsLeftOut)
    let storePricesNudged = false; // asked once to drop store prices deal_search couldn't confirm (unconfirmedStorePrices)
    let sourcesNudged = false; // asked once to answer from the sites the user named (unnamedSources)
    let fewLinksNudged = false; // asked once to give every item asked for its own link (fewItemLinks)
    let totalNudged = false; // asked once to say which price is the total the user asked for (missingTotal)
    let bothNudged = false; // asked once to settle names both listed and excluded (listedAndExcluded)
    let unfitNudged = false; // asked once to replace items that admit they don't fit the request (selfDisqualified)
    let cutNudged = false; // asked once to read the rest of a page instead of blaming truncation (truncationExcuse)
    let testsNudged = false; // asked once to make tests load the code they test (testsSkipTarget)
    let rerunNudged = false; // asked once to run the code again after changing it (editedAfterLastRun)
    let unranNudged = false; // asked once to drop output it never saw (outputWithoutRun)
    let coderVerifyReminded = false; // verify-before-finish gate for coder turn (syntax + post-edit test run)
    let coderStopBlocks = 0; // hard stop rule: never claim done while verification is failing
    let budgetNudged = false; // asked once to add up the total against the user's budget (missingBudgetTotal)
    let newerNudged = false; // sent back over a newer model on a page it read (newerModel)
    let cheaperNudges = 0; const cheaperTold = new Set(); // send-backs over lower prices on pages it read (missedCheaper; up to 2, each about new ones)
    let doneNudged = false; // asked once to take back a booking or payment it never made (claimsDone)
    let orderNudged = false; // asked once to put a "highest rated first" list in rating order (ratingsOutOfOrder)
    let announceNudged = false; // asked once to take the step it announced (announcesNextStep)
    let aloudNudged = false; // asked once to replace reasoning-out-loud with an answer (thinkingAloud)
    let waitNudged = false; // asked once to give what it found with its question (bareWaitingReply)
    let clickHanded = false; // clicked a button the reply asked about, so the click asks (browser_click)
    let emailHanded = false; // sent a drafted email for the user's approval itself (email send)
    let submitHanded = false; // sent a fully filled application for the user's approval itself (fill_form submit)
    let signInHanded = false; // handed a sign-in the reply said was needed to the user (wantsSignIn)
    let okNudged = false; // asked once to call the final step instead of asking for the OK in words (asksInWords)
    let backNudged = false; // asked once to take the step it handed to the user (handsStepBack)
    let chosenNudged = false; // asked once to pick the cheapest itself instead of asking which (asksChosen)
    let searchFirstNudged = false; // asked once to search before asking what the request meant (asksBeforeSearching)
    let compareNudged = false; // asked once to compare store prices with deal_search (storePricesWithoutCompare)
    let phonesNudged = false; // asked once to look up the phone numbers it left out (unlistedPhones)
    let countNudged = false; // asked once to make a count add up (countClash)
    let durationNudged = false; // asked once to fix a duration whose parts disagree (durationClash)
    let dayNudged = false; // asked once for the exact day (missingDay)
    let linesNudged = false; // asked once to answer in exactly the lines asked for (wrongLineCount)
    let formNudged = false; // asked once to answer in the form asked for (offForm)
    let hotelsNudged = false; // asked once to drop hotels no result had (inventedHotels)
    // The expert (a bigger reviewer model, reviewModelFor) checks every answer the user gets: expertSeen is
    // the version its review read, expertFindings what it sent back, expertFinal its one final check of a
    // later version (see expertCorrect).
    let expertSeen = null, expertFindings = null, expertFinal = false;
    const expertOn = () => reviewModelFor(this.model) !== this.model && !this.caps?.slow && this.selfCheck !== false;
    let fixLimit = null; // { step, until }: the deadline for fixes after a self-check/fact-check send-back
    // Coding fixes need an edit and a test run per finding: 2026-11-17 c-feature-freeship, the review caught the real
    // currency bug and the 3-minute window closed before the coder could apply it. Research keeps 3 minutes.
    const allowFixes = (step) => { if (!this.workBudget) fixLimit = this.role === 'coder' ? { step: step + 10, until: Date.now() + 6 * 60 * 1000 } : { step: step + 7, until: Date.now() + 3 * 60 * 1000 }; };
    // Stall detection: true = that tool call failed or repeated earlier work.
    const recent = [];
    const coderRecentTools = [];
    let lastStall = -Infinity;
    let consecutiveToolErrors = 0;
    // The request that started this run, by reference (compaction shifts indexes).
    const turnMsg = this.messages.findLast((m) => m.role === 'user');
    const turnStart = () => Math.max(0, this.messages.indexOf(turnMsg));
    let ownReadRequest = null;

    try {
      for (let step = 0; step < limit(); step++) {
        this.activeRun.workedMs = Date.now() - started;
        while (this.queue.length) {
          this.messages.push({ role: 'user', content: this.queue.shift() });
          thinkNext = true;
        }
        // The PC running hot (heatwatch, server/heat.js): tell the agent, and while it's critical let a local
        // model's PC cool before the next step, since that model is what heats it (2026-12-19).
        const heat = heatStep(this.heatSeen, readHeat(), Date.now(), { localModel: !isCloudModel(this.model) });
        this.heatSeen = heat.seen;
        if (heat.note) this.addNote(heat.note);
        if (heat.event) this.addEvent({ type: 'notice', content: heat.event });
        if (heat.pause) await waitForCooling(abort.signal);
        // finishNow(): asked to answer now (a run's time is nearly up). A note alone didn't stop an agent
        // clicking through a date picker until it timed out with no answer (2026-10-24).
        if (!wrapUp && (this.finishRequested || step >= limit() - 1 || (budget() && Date.now() - started > budget()))) {
          wrapUp = this.finishRequested ? 'the time allowed for this task' : step >= limit() - 1 ? `the ${limit()}-step limit` : `the ${this.workBudget}-minute work budget`;
          this.finishRequested = false;
          this.addNote(`[Ruvo] You have reached ${wrapUp}. Do not call any more tools. Write your final report now: what you did, what you found (with sources or file paths), the result, and anything unfinished with how to continue.`);
          this.addEvent({ type: 'notice', content: `Reached ${wrapUp}; asked the agent for a final report. Send a message to let it continue.` });
          thinkNext = false;
        }
        // Told twice that clicking or scrolling isn't working, and still trying: answer now. In every saved
        // run where that happened (4, browser-use benchmarks 2026-10-30) the agent kept going until its time
        // ran out and ended with no answer; no passing run was told more than once.
        if (!wrapUp && this.stuckRefusals >= STUCK_WRAP_UP) {
          wrapUp = 'repeated tries that were not working';
          this.addNote(`[Ruvo] Clicking and scrolling have been refused ${this.stuckRefusals} times as not working. Do not call any more tools. Write your final report now: what you found, with the links of the pages you read, and what is left to do and how the user can finish it.`);
          this.addEvent({ type: 'notice', content: `Stopped after ${wrapUp}; asked the agent for a final report. Send a message to let it continue.` });
          this.stuckRefusals = 0; // a message to continue gets two more tries
          thinkNext = false;
        }
        // Searching past the nudge (search.js SEARCH_NUDGE) for over 10 minutes: answer now. No passing
        // lesson did both (the most searches, 21, took under 8 minutes; long travel runs search little),
        // and a gym-price lesson made 28 searches in 16 minutes and ended with no answer (2026-10-22).
        if (!wrapUp && !this.workBudget && (this.taskMemo?.searchCount || 0) > SEARCH_NUDGE && Date.now() - started > 10 * 60 * 1000) {
          wrapUp = 'the research time for this task';
          this.addNote('[Ruvo] You have searched a lot for over 10 minutes. Do not call any more tools. Give your final answer now from what you found: what\'s confirmed with its source links, what you couldn\'t confirm (said plainly), and how the user can find out the rest.');
          this.addEvent({ type: 'notice', content: 'Searched for over 10 minutes; asked the agent for its final answer.' });
          thinkNext = false;
        }
        // A self-check or fact-check send-back gets a few steps to fix things, not open-ended research:
        // a USAA task with its answer done at 4 minutes spent 7 more chasing one detail and timed out.
        if (!wrapUp && fixLimit && (step >= fixLimit.step || Date.now() > fixLimit.until)) {
          wrapUp = 'the time allowed for fixes after the review';
          this.addNote(`[Ruvo] Time for fixes is up. Do not call any more tools${asksForFile(this.currentRequest()) ? ', except write_file for a file the user asked for that you haven\'t written yet (write it now from what you have)' : ''}. Give your final answer now from what you have: keep what you verified, remove or clearly mark as unconfirmed anything you could not confirm, and include the source links.`);
          this.addEvent({ type: 'notice', content: 'The review fixes took long enough; asked the agent for its final answer.' });
          thinkNext = false;
        }
        // An errand (book, reserve, order, sign up) that hasn't reached its approval step after 20 tool
        // calls stops and asks: at 2 AM, asked for "tonight at 7 PM" with most places closed on Sunday,
        // l2-booking-tonight hopped between 44 pages for 12 minutes without asking (2026-10-18).
        if (!wrapUp && !this.workBudget && !this.approvalAsked && isErrand(this.currentRequest())
          && this.messages.slice(turnStart()).reduce((n, m) => n + (m.tool_calls?.length || 0), 0) >= 20) {
          wrapUp = 'the step limit for an errand';
          this.addNote('[Ruvo] This errand has taken 20 tool calls without reaching the booking step. Do not call any more tools. Tell the user what you found (options, times, links, phone numbers), what blocked you, and ask how they want to go on (another time or place, or they take control).');
          this.addEvent({ type: 'notice', content: 'The errand took 20 tool calls without reaching the booking step; asked the agent to report and ask how to go on.' });
          thinkNext = false;
        }
        // Check saved items before generation, including a new request delivered through the queue.
        const ownRequest = this.currentRequest();
        if (!wrapUp && !abort.signal.aborted && ownRequest !== ownReadRequest) {
          ownReadRequest = ownRequest;
          await readOwnItems(this, abort.signal);
        }
        // The tool list stays during the wrap-up (changing it would invalidate the prompt cache);
        // only if the model then answers with nothing are tools removed. Tools-only models still
        // receive a synthetic final_answer tool so providers that reject empty tools arrays succeed.
        if (this.condensed && !wrapUp) this.suggestHelpers();
        const activeModel = this.pinModel ? this.model : tierModelFor(this.model, this.role);
        const tools = wrapRetry ? [] : this.activeTools();
        const toolNames = tools.map(([n]) => n);
        let toolSchemas = tools.length
          ? tools.map(([, t]) => t.schema)
          : ((isToolsOnlyModel(activeModel) || this.toolsOnlyModel) ? [FINAL_ANSWER_TOOL] : []);
        const cacheKey = toolNames.join(',');
        if (!this.promptCache || this.promptCache.key !== cacheKey) {
          this.promptCache = { key: cacheKey, prompt: taskPromptMessages(this, toolNames, this.taskContext) };
        }
        const prompt = this.promptCache.prompt;
        let overhead = prompt.reduce((n, m) => n + m.content.length, 0) + JSON.stringify(toolSchemas).length;
        const think = this.caps.thinking && (this.think === 'on' || (this.think === 'auto' && thinkNext));
        this.shrinkOldToolResults(); // old pages down to their facts, in batches (keeps the prompt cache)
        // Cloud models: history kept under ~64K tokens (2026-11-23: a Travel agent re-sent ~48K a step, 1.2M tokens in a
        // day, draining the owner's ChatGPT plan); older turns are summarized into notes sooner.
        const historyBudget = /^(cloud|auto):/.test(String(this.model)) ? (this.role === 'coder' ? CLOUD_CODER_CTX : CLOUD_CTX) : Infinity;
        if (this.ctxSize) await this.compact(Math.min(this.numCtx || this.ctxSize, this.ctxSize, workingCtx(), historyBudget), overhead, abort.signal, wrapUp && !asksForFile(this.currentRequest()) ? 1 : COMPACT_HIGH);

        const ev = this.addEvent({ type: 'assistant', content: '', thinking: '', streaming: true, model: this.model, think });
        const stepStart = Date.now(); // wallSeconds: the whole step, with loading the model and waiting (2026-11-19)
        const sendStep = (schemas, stepOverhead) => chat({
          model: activeModel,
          role: this.role,
          preferWorkhorse: this.model === 'auto:best' && consecutiveToolErrors < 2,
          escalate: this.model === 'auto:best' && consecutiveToolErrors >= 2,
          // Auto (no level picked, 2026-11-23, owner: "frontier intelligence without draining my usage limits"): High
          // when planning a task or fixing what the checks sent back, Low for routine steps. Ignored by models without levels.
          // Kept the same for every step (2026-11-23): switching High/Low mid-task changed the start of each request, so
          // ChatGPT's prompt cache missed (21% cached) and the owner's plan ran out fast. Auto = Medium throughout.
          effort: this.effort || 'medium',
          cacheKey: this.id, // the provider keeps this agent's steps on one prompt cache
          vision: this.visionEnabled(),
          requestedCtx: this.numCtx || undefined,
          buildMessages: (ctx) => {
            if (this.ctxSize !== ctx) { this.ctxSize = ctx; this.emitSummary(); }
            this.compactNow(ctx, stepOverhead, wrapUp && !asksForFile(this.currentRequest()) ? 1 : COMPACT_HIGH);
            return [...prompt, ...this.messages.map(({ compacted, notes, groundingUnverified, shortened, ...m }) => m)];
          },
          tools: schemas,
          think,
          signal: abort.signal,
          onStatus: (s) => this.setActivity(s),
          onThinking: (t) => this.delta(ev, 'thinking', t),
          onContent: (t) => this.delta(ev, 'content', t),
        });
        let res;
        try {
          res = await sendStep(toolSchemas, overhead);
        } catch (err) {
          if (!toolSchemas.length && (err?.kind === 'tools_only' || isToolsOnlyError(err))) {
            this.toolsOnlyModel = true;
            toolSchemas = [FINAL_ANSWER_TOOL];
            overhead = prompt.reduce((n, m) => n + m.content.length, 0) + JSON.stringify(toolSchemas).length;
            res = await sendStep(toolSchemas, overhead);
          } else {
            throw err;
          }
        }
        this.calibrate(res.stats, overhead);

        let content = res.content;
        let toolCalls = res.tool_calls;
        if (!tools.length && Array.isArray(toolCalls) && toolCalls.some((c) => c?.function?.name === 'final_answer')) {
          const fa = toolCalls.find((c) => c?.function?.name === 'final_answer');
          let args = fa?.function?.arguments ?? {};
          if (typeof args === 'string') { try { args = JSON.parse(args); } catch { args = {}; } }
          if (!content.trim() && typeof args?.answer === 'string') content = args.answer;
          toolCalls = toolCalls.filter((c) => c?.function?.name !== 'final_answer');
        }
        if (!toolCalls.length && content) {
          toolCalls = parseTextToolCalls(content, toolNames, Object.fromEntries(tools.map(([n, t]) => [n, t.schema?.function?.parameters])));
          for (const c of toolCalls) if (c.bareArgs) { content = content.slice(0, content.lastIndexOf(c.bareArgs)).trim(); delete c.bareArgs; }
          if (toolCalls.length) content = content.replace(/<tool_call>[\s\S]*?<\/tool_call>|<function=[\w.-]+>[\s\S]*?<\/function>|```(?:json)?\s*\{[\s\S]*?\}\s*```/g, '').trim();
        }
        // A tool call written as text that can't run (in the wrap-up the tools are gone) is never an
        // answer: l2-booking's final "answer" was a raw <function=browser_click> block (2026-10-17).
        let textCallDropped = false;
        if (!toolCalls.length && /<tool_call>|<function=[\w.-]+>/.test(content || '')) {
          content = content.replace(/<tool_call>[\s\S]*?(<\/tool_call>|$)|<function=[\w.-]+>[\s\S]*?(<\/function>|$)/g, '').trim();
          textCallDropped = true;
        }
        if (!toolCalls.length) content = cleanAnswer(content);
        // Reasoning with nothing after its closing tag is no answer: asked for its final answer after a fact
        // check, g-gas-one-line's whole reply was "Looking at the search results, ... Let me search more
        // specifically ... </think>" and that became the answer (goal-p2, 2026-11-07). It is handled as an
        // empty reply (asked again below), and kept as reasoning.
        if (!toolCalls.length && /<\/think>\s*$/.test(content)) {
          res.thinking = `${res.thinking || ''}${content.replace(/<\/?think>/g, '')}`;
          content = '';
        }
        const wantedTools = toolCalls.length > 0 || textCallDropped;
        // Final report: tool calls are ignored, except writing a file the user asked for (twice at most):
        // goal-2's groceries.csv was never made because the review's fix time ran out first (2026-10-31).
        if (wrapUp) {
          const writes = deliveryWrites < 2 && asksForFile(this.currentRequest()) ? toolCalls.filter((c) => ['write_file', 'create_document'].includes(c.function?.name)) : [];
          if (writes.length) deliveryWrites++;
          toolCalls = writes;
        }
        // A runaway tool call (the model repeating a sentence inside its arguments) is cut down before
        // it is kept: once one filled the whole context, compaction couldn't shrink it and the task
        // failed. The call then fails as malformed and the model tries again with the short version.
        toolCalls = toolCalls.map((c) => {
          const a = c.function?.arguments;
          const size = typeof a === 'string' ? a.length : JSON.stringify(a ?? {}).length;
          const broken = typeof a === 'string' || a?._raw !== undefined; // runaway output is rarely valid JSON
          if (size <= (broken ? 2000 : 60000)) return c;
          const raw = typeof a === 'string' ? a : (a?._raw ?? JSON.stringify(a));
          return { ...c, function: { ...c.function, arguments: { _raw: `${String(raw).slice(0, 400)} … [cut: ${size} characters of repeated output]` } } };
        });
        const stepIn = res.stats?.promptTokens || 0;
        const stepCached = res.stats?.cachedTokens || 0;
        const stepOut = res.stats?.completionTokens || res.stats?.outputTokens || 0;
        runTotals.steps++;
        runTotals.promptTokens += stepIn;
        runTotals.cachedTokens += stepCached;
        runTotals.outputTokens += stepOut;
        this.usage.turns += 1;
        this.usage.promptTokens += stepIn;
        this.usage.cachedTokens += stepCached;
        this.usage.outputTokens += stepOut;
        this.usage.lastPromptTokens = stepIn + stepCached;
        if (Number.isFinite(res.stats?.tokensPerSec) && res.stats.tokensPerSec > 0) this.usage.lastTps = res.stats.tokensPerSec;
        this.updateEvent(ev, { streaming: false, content, thinking: res.thinking, stats: { ...res.stats, ...(res.model && !res.stats?.model ? { model: res.model } : {}), ...(!res.stats?.effort && this.effort ? { effort: this.effort } : {}), engine: res.engine, ctx: res.ctx, wallSeconds: +((Date.now() - stepStart) / 1000).toFixed(1), runTotals: { ...runTotals } } });
        this.emitSummary();
        if (!content.trim() && !res.thinking) this.removeEvent(ev);

        // Goal mode asked "continue or DONE?" and the agent is done: keep its earlier answer as final.
        if (askedContinue && !toolCalls.length && /^\W*DONE\W*$/i.test(content)) {
          this.removeEvent(ev);
          this.messages.pop(); // the question
          this.addEvent({ type: 'notice', content: 'Goal mode: the agent judged the result complete.' });
          break;
        }
        askedContinue = false;

        const msg = { role: 'assistant', content };
        // 2026-11-08: cleanAnswer and the display-only fixes below can change this text. Keep the
        // generated version for llama.cpp's prefix; toOpenAI appends any corrected version separately.
        if (res.engine === 'llamacpp' && !toolCalls.length && res.content !== content) msg.modelContent = res.content;
        // Qwen3.5's template shows reasoning for every step after the latest user message, so keeping
        // it preserves the model's train of thought within a task and keeps the rendered prompt
        // identical to what was generated (no prompt-cache rollback after thinking steps).
        if (res.thinking) msg.thinking = res.thinking;
        if (toolCalls.length) msg.tool_calls = toolCalls;
        this.messages.push(msg);
        // A question to the user that is still the agent's last step: one it went on working past (tools ran
        // after it) no longer holds back the checks on its final answer. apply-15's IT technician run asked
        // for a Greenhouse sign-in, moved to another posting, and ended with "Would you like me to submit
        // this application?" unchecked, because the sign-in card was still open (2026-11-03).
        const questionOpen = () => {
          if (!this.pendingQuestion) return false;
          const i = this.events.findIndex((e) => e.id === this.pendingQuestion);
          return i < 0 || !this.events.slice(i + 1).some((e) => e.type === 'tool');
        };
        // Fixes made here, without another try: a year on a date that nothing read gave is dropped
        // (dropUnreadYears), and an answer still the wrong shape after its send-back keeps only the part
        // that fits (fitForm).
        if (!toolCalls.length && content.trim()) {
          let fixed = dropUnreadYears(content, (this.evidence || []).join('\n'), this.currentRequest());
          // Asked for only a table, the whole table is kept at once, without a send-back (a step of 1-2
          // minutes): goal-i1's phone table ran out of time with its reasoning still around it (2026-11-06).
          const fit = (linesNudged || formNudged || wrongLineCount(this.currentRequest(), fixed)?.table) ? fitForm(this.currentRequest(), fixed) : null;
          if (fit) fixed = fit;
          if (fixed !== content) {
            if (res.engine === 'llamacpp') msg.modelContent ??= msg.content;
            msg.content = content = fixed;
            this.updateEvent(ev, { content });
            if (fit) this.addEvent({ type: 'notice', content: 'The answer was still not in the form asked for; kept only the part that is.' });
          }
        }
        // Asked once to sort by rating and still out of order: sort the list here (see sortByRating).
        if (orderNudged && !toolCalls.length && content.trim() && ratingsOutOfOrder(this.currentRequest(), content)) {
          const sorted = sortByRating(content);
          if (sorted && !ratingsOutOfOrder(this.currentRequest(), sorted)) {
            msg.modelContent ??= msg.content;
            msg.content = content = sorted;
            this.updateEvent(ev, { content });
            this.addEvent({ type: 'notice', content: 'The list was still out of rating order; sorted it highest rated first.' });
          }
        }

        if (wrapUp && !toolCalls.length) { // (a kept file write runs first, then the answer)
          // An empty reply to the wrap-up ended l21 with no answer at all after 13 minutes of research
          // (2026-10-23); retrying the same messages came back empty too. Ask plainly, up to twice.
          if (!content.trim() && emptyWraps < 2 && !abort.signal.aborted) {
            emptyWraps++;
            thinkNext = false;
            this.messages.pop();
            this.messages.push({ role: 'user', content: '[Ruvo] Your reply was empty. No tools now. Write the final answer for the user as plain text, from what you already found: the results with their details and sources, and what you could not confirm.' });
            this.addEvent({ type: 'notice', content: 'The final answer came back empty; asked again.' });
            continue;
          }
          // Asked for its final answer, the model sometimes announces a next step instead ("Let me also
          // get the hotel fresh:" ended a deal hunt): ask once more with the tools removed.
          const announces = finalAnnounces(content);
          // A written-out tool call in the retry itself gets one more try (its text was removed above).
          if ((!content.trim() || ((wantedTools || announces) && content.trim().length < 600)) && (!wrapRetry || (textCallDropped && !this.textCallRetried))) {
            if (wrapRetry) this.textCallRetried = true;
            wrapRetry = true;
            this.messages.pop();
            if (content.trim()) this.addNote('[Ruvo] No more tools can be used. Write the final answer itself now, from what you already found: the result, the key details with sources, and anything unconfirmed.');
            continue;
          }
          // Still only a next step after the retry ("Let me click January 23:" ended a hotel hunt,
          // 2026-10-24): say plainly that there is no answer, so it doesn't read as one.
          if (announces && content.trim().length < 600) {
            const ev = this.events.findLast((e) => e.type === 'assistant' && e.content?.trim());
            // The last complete answer this task wrote (the draft the review read, for one) beats a dead end.
            const since = this.events.findLastIndex((e) => e.type === 'user');
            const draft = this.events.slice(since + 1).findLast((e) => e !== ev && e.type === 'assistant' && String(e.content || '').trim().length >= 600 && !finalAnnounces(e.content) && !String(e.content).startsWith('**Not finished:**'));
            if (ev && draft) { this.updateEvent(ev, { content: `${draft.content.trim()}\n\n_(The agent's last step only said it would check more, so this is its last complete answer from this task.)_` }); this.addEvent({ type: 'notice', content: 'The final reply only announced more checking; showed the last complete answer instead.' }); }
            else if (ev && !ev.content.startsWith('**Not finished:**')) this.updateEvent(ev, { content: `**Not finished:** the agent ran out of time before reaching an answer. Its last step was:\n\n${ev.content}` });
          }
          // The answer checks below are skipped after a wrap-up, but a lower price on a page already
          // read needs no tools to fix: the gym lesson's wrap-up answer gave the YMCA at $31.50/mo
          // when its page also listed $24.50/mo (Gulf Breeze only), 2026-10-22. One text-only revision.
          const missed = cheaperNudges < 2 && content.trim() && !abort.signal.aborted ? this.missedCheaperIn(content, turnStart(), cheaperTold) : null;
          if (missed) {
            cheaperNudges++;
            this.messages.push({ role: 'user', content: `${missed.note} No more tools can be used: revise the answer from what you already read.` });
            this.addEvent({ type: 'notice', content: missed.notice });
            continue;
          }
          // An older model than the pages read show, asked for the newest (see newerModel): goal-n2's phone
          // table came after its research limit, so this is checked after a wrap-up too.
          const older = !newerNudged && content.trim() && !abort.signal.aborted ? this.newerModelIn(content, turnStart()) : null;
          if (older) {
            newerNudged = true;
            this.messages.push({ role: 'user', content: `${older.note} No more tools can be used: revise the answer from what you already read.` });
            this.addEvent({ type: 'notice', content: older.notice });
            continue;
          }
          // A wrap-up answer that claims a booking, order or payment nobody approved (see claimsDone):
          // the false "Table booked successfully" came right after a wrap-up.
          if (!doneNudged && !abort.signal.aborted && !this.approvedThisTurn && claimsDone(content)) {
            doneNudged = true;
            this.messages.push({ role: 'user', content: `${DONE_NOTE(claimsDone(content))} No more tools can be used: rewrite the answer from what you already found.` });
            this.addEvent({ type: 'notice', content: `The answer claimed "${claimsDone(content)}" but nothing was booked, ordered, paid or sent; asked the agent to correct it.` });
            continue;
          }
          // Rating order needs no tools either: an OB-GYN wrap-up answer went 4.2, 5, 4.4, 2.6 for "from
          // highest rated down" (l21, 2026-10-23), past the check the normal path runs.
          const order = !orderNudged && content.trim() && !abort.signal.aborted ? ratingsOutOfOrder(this.currentRequest(), content) : null;
          if (order) {
            orderNudged = true;
            this.messages.push({ role: 'user', content: `[Ruvo] The user asked for them from highest rated down, but your list's ratings go ${order.join(', ')}. No more tools can be used: give the answer again sorted by rating, highest first (keep each one's rating source; on a tie, the one with more reviews first).` });
            this.addEvent({ type: 'notice', content: `The list wasn't in rating order (${order.join(', ')}); asked the agent to sort it.` });
            continue;
          }
          // A wrap-up answer skips the review below, so the expert checks it here and corrects it from what
          // was read (no tools needed): the 2026-11-12 car answer ("Kayak's $40 already includes the USAA
          // waiver") went out after the fix time ran out, with the expert's findings never applied.
          if (expertOn() && content.trim() && !abort.signal.aborted && !questionOpen() && !expertFinal && content !== expertSeen) {
            expertFinal = true;
            const fixed = await this.expertCorrect(turnStart(), content, expertFindings, abort.signal);
            if (fixed) {
              msg.modelContent ??= msg.content;
              msg.content = content = fixed;
              this.updateEvent(ev, { content });
            }
          }
          // No send-back for facts after a wrap-up (there are no tools left to check them with), but
          // details no source confirms are named under the answer (see unconfirmedNote): the same OB-GYN
          // answer gave a 13-digit phone number.
          if (content.trim() && !abort.signal.aborted) {
            const ev = this.events.findLast((e) => e.type === 'assistant' && e.content?.trim());
            await this.measureZips(content);
            let claims = this.factClaims(content);
            // Made-up links still get the real one (see realLinks), which needs no tools: browse-r6's
            // Open Library answer ran out of time with a link rebuilt from a page's query (2026-11-02).
            const madeUp = claims.filter((c) => c.kind === 'link').map((c) => c.value);
            if (madeUp.length && ev) {
              const history = this.messages.filter((m) => m.role === 'tool' || m.tool_calls).map((m) => m.content + (m.tool_calls ? JSON.stringify(m.tool_calls) : '')).join('\n');
              const { text, swapped } = realLinks(ev.content, `${this.evidence.join('\n')}\n${history}`, madeUp);
              if (swapped.length) {
                this.updateEvent(ev, { content: text });
                claims = claims.filter((c) => !swapped.some((s) => s.from === c.value));
                this.addEvent({ type: 'notice', content: `Replaced ${swapped.length} link${swapped.length > 1 ? 's' : ''} no source had with the real one${swapped.length > 1 ? 's' : ''} from the results.` });
              }
            }
            this.annotateFacts(ev, claims);
          }
          break;
        }

        if (!toolCalls.length) {
          if (this.queue.length) continue;
          // An empty reply (nothing after the reasoning) once ended a job-research task and a
          // plan nudge with no answer at all: ask once more, without thinking, before giving up.
          if (!content.trim() && !emptyRetried && !abort.signal.aborted && !questionOpen()) {
            emptyRetried = true;
            thinkNext = false;
            this.messages.pop();
            this.messages.push({ role: 'user', content: '[Ruvo] Your last reply was empty. Continue the task now: call the next tool you need, or if the work is done, write your final answer.' });
            this.addEvent({ type: 'notice', content: 'The model returned an empty response; asked it again.' });
            continue;
          }
          // A lookup that ends on "which one did you mean?" before any search ran (see asksBeforeSearching): one
          // send-back to search first. Also after ask_user, whose result already says to keep working; not while
          // a sign-in card is open.
          const turnTools = this.messages.slice(turnStart()).flatMap((m) => m.tool_calls || []).map((c) => c.function?.name).filter(Boolean);
          if (!searchFirstNudged && !this.parentId && !abort.signal.aborted && !this.events.find((e) => e.id === this.pendingQuestion)?.signIn
            && this.activeTools().some(([n]) => n === 'deal_search' || n === 'travel_agent' || n === 'web_search')
            && asksBeforeSearching(this.currentRequest(), content, turnTools)) {
            searchFirstNudged = true;
            thinkNext = true;
            this.messages.push({ role: 'user', content: '[Ruvo] You haven\'t searched yet, so don\'t stop at a question. Search with what the request says: the search tools take a city or place name as written (a flight search turns a city into its airports), or use the most likely reading. Give the results and say which reading you used, then ask about anything still unclear in one line at the end. Ask without searching only if there is nothing at all to search for.' });
            this.addEvent({ type: 'notice', content: 'The reply asked what the request meant before searching; asked the agent to search first.' });
            continue;
          }
          // Store prices for an item at stores the user named, without deal_search's comparison (see storePricesWithoutCompare).
          if (!compareNudged && !abort.signal.aborted && !questionOpen() && this.activeTools().some(([n]) => n === 'deal_search')
            && storePricesWithoutCompare(this.currentRequest(), content, turnTools)) {
            compareNudged = true;
            allowFixes(step);
            this.messages.push({ role: 'user', content: '[Ruvo] You gave store prices without deal_search. Call deal_search with kind "product", the item, and the stores the user named: it reads each store\'s own product page now. Then give the answer again with only its prices; a store it has no price for has no confirmed price (say so, with its link).' });
            this.addEvent({ type: 'notice', content: 'The answer gave store prices without the product comparison; asked the agent to run deal_search.' });
            continue;
          }
          // A question to the user sent with none of what was found (see bareWaitingReply): one rewrite.
          // A sign-in card counts only when the prices asked about were read and the reply drops them
          // (signInDropsPrices): a-target-checkout read the cart's $50.50 total, then ended on "The user
          // has been asked to sign in" (act-21, 2026-11-05).
          if (!waitNudged && this.pendingQuestion && !abort.signal.aborted && (this.events.find((e) => e.id === this.pendingQuestion)?.signIn
            ? signInDropsPrices(this.currentRequest(), content, (this.evidence || []).join('\n'))
            : bareWaitingReply(content, (this.evidence || []).join('\n')))) {
            waitNudged = true;
            this.messages.push({ role: 'user', content: '[Ruvo] You asked the user a question, and your reply gives them nothing you found. Write it again: what you found (the options with their prices, times and links), then one line on what you are waiting for.' });
            this.addEvent({ type: 'notice', content: 'The reply waited on a question without the results found; asked the agent to include them.' });
            continue;
          }
          // A reply that only announces its next step ("Let me search for better options...") gets one
          // nudge to take it, instead of ending the task (see announcesNextStep).
          if (!announceNudged && !abort.signal.aborted && !questionOpen() && announcesNextStep(content)) {
            announceNudged = true;
            this.messages.push({ role: 'user', content: '[Ruvo] Your reply says what you will do next but doesn\'t do it. Do it now: call the tool you need. If the work is actually done, write the complete final answer for the user instead.' });
            this.addEvent({ type: 'notice', content: 'The reply announced a next step without taking it; asked the agent to continue.' });
            continue;
          }
          // A reply that is reasoning out loud ("Wait, that can't be right... Let me re-read...") gets one nudge to write
          // the answer instead (2026-11-17 c-feature-freeship run 7 ended on one; 4 of 5,177 saved answers match, all real).
          if (!aloudNudged && !abort.signal.aborted && !questionOpen() && thinkingAloud(content)) {
            aloudNudged = true;
            this.messages.push({ role: 'user', content: '[Ruvo] Your reply is your reasoning, not an answer for the user. Decide, then write the final answer: what you found or changed, how you verified it, and anything still open. No "wait" or "let me re-read": the user should see conclusions only.' });
            this.addEvent({ type: 'notice', content: 'The reply was reasoning out loud; asked the agent for a clean answer.' });
            continue;
          }
          // Asking in words whether to click a button on the page ("Do you want me to click "Secure
          // checkout"?"): Ruvo clicks it itself, and the click asks with an Approve button when it
          // commits or is a step the user asked to be asked about (act-n2, act-n3's Target cart, 2026-11-06).
          // Approved (or needing no OK), the agent goes on from the page it reached.
          if (!clickHanded && !this.approvalAsked && !abort.signal.aborted && !questionOpen() && actsOnSite(this.currentRequest()) && asksInWords(this.currentRequest(), content)) {
            const label = clickAskedFor(content);
            const page = label && [...this.messages].reverse().find((m) => m.role === 'tool' && /^browser_/.test(m.tool_name || '') && /\nInteractive elements/.test(String(m.content || '')));
            const esc = label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
            const ref = page && (String(page.content).match(new RegExp(`^\\[(\\d+)\\] [^\\n]*?"${esc}"`, 'im')) || [])[1];
            if (ref) {
              clickHanded = true;
              this.addEvent({ type: 'notice', content: `The reply asked whether to click "${label}"; clicking it so Ruvo asks with an Approve button.` });
              const out = await this.runTool({ function: { name: 'browser_click', arguments: { ref: Number(ref) } } }, abort.signal).catch(() => null);
              if (out && !out.failed) {
                this.messages.push({ role: 'user', content: `[Ruvo] "${label}" was clicked for you${this.approvalAsked ? ' with the user\'s OK' : ''}. Keep going toward the step the user asked for; any click that places the order, pays, books, submits or signs in asks the user with an Approve button. The page now:\n${String(out.text || '').slice(0, 6000)}` });
                continue;
              }
            }
          }
          // Asking for the OK in words at the last step (see asksInWords): the final click or send itself
          // is what asks, with an Approve button, and goes ahead in the same run once the user approves.
          if (!okNudged && !this.approvalAsked && !abort.signal.aborted && !questionOpen() && asksInWords(this.currentRequest(), content)) {
            okNudged = true;
            this.messages.push({ role: 'user', content: '[Ruvo] Don\'t ask for the OK in words. If you are at the last step, call the tool for it now (click the final button such as Complete reservation, Place order or Submit, send the email, or for a filled application call fill_form again with submit: true): Ruvo pauses that call and shows the user your step with an Approve button, so nothing happens without their OK. If you are not at the last step yet, keep going until you are.' });
            this.addEvent({ type: 'notice', content: 'The reply asked for the OK in words; asked the agent to take the final step so Ruvo asks with an Approve button.' });
            continue;
          }
          // Handing the user a click it could make itself ("you would need to click Secure checkout"):
          // the step that commits asks with an Approve button, and a sign-in goes to the user.
          if (!backNudged && !this.approvalAsked && !abort.signal.aborted && !questionOpen() && handsStepBack(this.currentRequest(), content)) {
            backNudged = true;
            this.messages.push({ role: 'user', content: '[Ruvo] Your reply tells the user to click the next step themselves. Click it yourself: Ruvo pauses any click that places an order, books, pays or submits and asks the user with an Approve button, and if a page needs a sign-in, call request_sign_in. Keep going until that happens or you reach the payment details.' });
            this.addEvent({ type: 'notice', content: 'The reply handed the user a step the agent could take; asked the agent to take it.' });
            continue;
          }
          // Stopped at a sign-in page saying a sign-in is needed (see wantsSignIn): hand it to the user here
          // with the "Sign in now" card, as request_sign_in would.
          if (!signInHanded && !this.approvalAsked && !abort.signal.aborted && !questionOpen() && this.allTools().request_sign_in?.available?.() !== false) {
            // The page's URL line, wherever it is: a click's result can start with a note ("something covered
            // it..."), and act-n1's Target checkout then matched the cart page before the sign-in (2026-11-06).
            const page = [...this.messages].reverse().find((m) => m.role === 'tool' && /^URL: https?:\/\//m.test(String(m.content || '')));
            const url = page && String(page.content).match(/^URL: (\S+)/m)[1];
            if (url && wantsSignIn(this.currentRequest(), content, /\nSign-in page: /.test(String(page.content)))) {
              signInHanded = true;
              await this.runTool({ function: { name: 'request_sign_in', arguments: { site: url, reason: 'continue the task' } } }, abort.signal).catch(() => null);
              if (this.pendingQuestion) this.addEvent({ type: 'notice', content: 'The reply said a sign-in was needed; asked the user to sign in.' });
            }
          }
          // An application filled with every required question answered, and the reply stops there: send
          // it the way fill_form says, with submit: true, which asks the user with an Approve button first
          // (apply-14's 6sense form: "Now I need to ask the user for permission to submit..." and no call,
          // 2026-11-02). Only when that fill was the last thing done in the browser.
          if (!submitHanded && !this.approvalAsked && !abort.signal.aborted && !questionOpen() && actsOnSite(this.currentRequest())) {
            // job_hunt fills the best covered form itself when asked to (its profile_file is the one to send with).
            const acting = /^(browser_(?!read|look|scroll)|fill_form$|job_hunt$)/;
            const done = this.messages.filter((m) => m.role === 'tool' && acting.test(m.tool_name || '')).at(-1);
            const last = this.messages.flatMap((m) => (m.role === 'assistant' && m.tool_calls ? m.tool_calls : [])).filter((c) => c.function?.name === done?.tool_name).at(-1);
            if (last && ['fill_form', 'job_hunt'].includes(done?.tool_name) && /Every required question is answered\. To send it once the user says yes, call fill_form again with submit: true/.test(String(done.content || ''))) {
              submitHanded = true;
              let args = last.function.arguments ?? {};
              if (typeof args === 'string') { try { args = JSON.parse(args); } catch { args = {}; } }
              if (done.tool_name === 'job_hunt') args = args.profile_file ? { profile_file: args.profile_file } : {};
              this.addEvent({ type: 'notice', content: 'The application was filled but not sent for approval; asking the user to approve sending it.' });
              await this.runTool({ function: { name: 'fill_form', arguments: { ...args, submit: true } } }, abort.signal).catch(() => null);
            }
          }
          // An email drafted, then the OK asked in words even after being told once to call send (which
          // asks with an Approve button): a-email-send asked "Shall I send the draft to test@example.com?"
          // twice (act-f1, 2026-11-05). Sent for the user's approval here, as above.
          if (!emailHanded && okNudged && !this.approvalAsked && !abort.signal.aborted && !questionOpen() && asksInWords(this.currentRequest(), content)) {
            const last = this.messages.flatMap((m) => (m.role === 'assistant' && m.tool_calls ? m.tool_calls : [])).filter((c) => c.function?.name === 'email').at(-1);
            let args = last?.function?.arguments ?? {};
            if (typeof args === 'string') { try { args = JSON.parse(args); } catch { args = {}; } }
            if (args.action === 'draft' && args.to) {
              emailHanded = true;
              this.addEvent({ type: 'notice', content: 'The email was drafted but not sent for approval; asking the user to approve sending it.' });
              await this.runTool({ function: { name: 'email', arguments: { ...args, action: 'send' } } }, abort.signal).catch(() => null);
            }
          }
          // Asked for the cheapest, the reply asks which one (see asksChosen): the user already chose.
          if (!chosenNudged && !this.approvalAsked && !abort.signal.aborted && !questionOpen() && asksChosen(this.currentRequest(), content)) {
            chosenNudged = true;
            this.messages.push({ role: 'user', content: '[Ruvo] The user already chose: the cheapest. Don\'t ask which one. Pick the cheapest yourself (for a round trip, the cheapest outbound and then the cheapest return) and go on to the step they asked for. Ruvo asks the user with an Approve button before anything books, orders or pays.' });
            this.addEvent({ type: 'notice', content: 'The reply asked which one though the user asked for the cheapest; asked the agent to pick it and go on.' });
            continue;
          }
          // Asked for exactly N lines, the answer is N lines (see wrongLineCount).
          const lineCount = !linesNudged && !abort.signal.aborted && !questionOpen() ? wrongLineCount(this.currentRequest(), content) : null;
          if (lineCount) {
            linesNudged = true;
            const asked = lineCount.table ? 'only a table' : `exactly ${lineCount.want} line${lineCount.want > 1 ? 's' : ''}`;
            const has = lineCount.table ? `${lineCount.got} line${lineCount.got > 1 ? 's' : ''} outside the table` : `${lineCount.got}`;
            this.messages.push({ role: 'user', content: `[Ruvo] The user asked for ${asked} and nothing else; your answer has ${has}. Reply again with only ${lineCount.table ? 'the table' : lineCount.want === 1 ? 'that line' : `those ${lineCount.want} lines`}, in the form they asked for: no introduction, no notes after.` });
            this.addEvent({ type: 'notice', content: `The user asked for ${asked}; the answer had ${has}. Asked the agent to reply with only that.` });
            continue;
          }
          // Asked for a form ("<station> — <address> — ..."), a line keeps its text (see offForm).
          const form = !formNudged && !abort.signal.aborted && !questionOpen() ? offForm(this.currentRequest(), content) : null;
          if (form) {
            formNudged = true;
            this.messages.push({ role: 'user', content: `[Ruvo] The user asked for this exact form: ${form.form}\nYour answer doesn't keep its text between the <placeholders> (the same separators and symbols, character for character). Reply again with the same facts in exactly that form.` });
            this.addEvent({ type: 'notice', content: 'The answer wasn\'t in the form the user asked for; asked the agent to rewrite it.' });
            continue;
          }
          // Small models often stop with work left over; hold them to their own plan.
          const open = this.plan.filter((s) => s.status !== 'done');
          if (open.length && nudges < MAX_PLAN_NUDGES && !abort.signal.aborted && !questionOpen()) {
            nudges++;
            thinkNext = true;
            this.messages.push({ role: 'user', content: `[Ruvo] Your plan still has unfinished steps:\n${open.map((s) => `- ${s.step} (${s.status})`).join('\n')}\nContinue working on them now. If they are actually complete or no longer needed, call update_plan to mark them done. Then give your complete final answer again, with everything the user asked for in it: they read only your last message, so "done" or a summary of an earlier answer is not enough.` });
            this.addEvent({ type: 'notice', content: `Plan has ${open.length} unfinished step${open.length > 1 ? 's' : ''}; asked the agent to continue.` });
            continue;
          }
          if (this.role === 'coder' && content.trim() && !abort.signal.aborted && !questionOpen()) {
            const stopCheck = coderStopRuleViolation(this.messages.slice(turnStart()));
            if (stopCheck.blocked) {
              if (coderStopBlocks < 3) {
                coderStopBlocks++;
                thinkNext = true;
                allowFixes(step);
                this.messages.push({ role: 'user', content: `[Ruvo stop rule] Cannot finish while verification is failing (${stopCheck.reason}). Fix the failing check and re-run tests until they pass before claiming done.` });
                this.addEvent({ type: 'notice', content: `Stop rule: blocked finishing while verification is failing (${stopCheck.reason}).` });
                continue;
              }
              turnMsg.content = `${content.trimEnd()}\n\n[Note: the last verification run is still failing: ${stopCheck.reason}]`;
            }
          }
          if (this.role === 'coder' && !coderVerifyReminded && content.trim() && !abort.signal.aborted && !questionOpen()) {
            const verifyIssue = await coderVerifyGate(this.messages.slice(turnStart()), this.workspace, verifyEditedFiles, this.currentRequest());
            if (verifyIssue) {
              coderVerifyReminded = true;
              thinkNext = true;
              allowFixes(step);
              this.messages.push({ role: 'user', content: verifyIssue });
              this.addEvent({ type: 'notice', content: 'Verify gate: sent coder back to verify edited code.' });
              continue;
            }
          }
          // Sources go on every candidate answer right away: a run stopped during a later revision
          // (by the user, the work budget or a restart) still leaves an answer that says where it came from.
          this.attachSources(turnMsg);
          const turn = this.messages.slice(turnStart());
          // Every concrete value in the answer must come from something a tool returned. Each final
          // answer is checked (a revision after the self-check too); the agent is sent back once.
          if (content.trim() && !abort.signal.aborted) {
            // Checked facts given in the prompt count as sources too (they were read on their pages), and
            // so does what the user's memory and records say (their flight home at 8:40 AM is in "About me").
            // The user's words, not Ruvo's own notes to the agent: the fact check's note lists the
            // values it flagged, which made them count as sourced on the next check.
            // 2026-11-09: no query arguments, progress notes, scripted echoes or written artifacts
            // establish external facts. The same provenance check serves the main loop and helpers.
            const evidenceText = factEvidence(this.evidence, this.groundingOptions());
            await this.measureZips(content);
            let claims = this.factClaims(content);
            if (claims.length) logFactCheck(this, claims, content, evidenceText, worthChecking(claims) && !factChecked);
            // An expert reviewer goes first: the fact check's send-back and the fix limit after it ended a
            // rental-car task before the review step, and a "$40/day x 3 = $120" error (Kayak's $40 was the
            // whole rental) went out unreviewed (2026-11-12). The fact check then runs on the reviewed answer.
            // Every answer, small lookups too (the user, 2026-11-12: "the bigger model can always check the
            // smaller model's answers"); only a short reply that used no tools ("hi", "thanks") is left alone.
            const turnCalls = turn.flatMap((m) => m.tool_calls || []);
            const verifiedResearch = canSkipExpertForVerifiedResearch({ deepResearch: this.taskMemo?.deepResearch, claims, turnCalls, settings });
            const verifiedReadOnly = !verifiedResearch && canSkipExpertForVerifiedReadOnlyTurn({ role: this.role, claims, turnCalls, turnMessages: turn, answer: content, request: this.currentRequest(), settings });
            if (!checked && (verifiedResearch || verifiedReadOnly)) {
              checked = true;
              factChecked = true;
              this.addEvent({ type: 'notice', content: verifiedResearch ? 'Verified research dossier passed all grounding and sub-question checks; skipped redundant Expert Review pass.' : 'Verified read-only tool results passed all grounding and completeness checks; skipped redundant Expert Review pass.' });
            } else if (!checked && expertOn() && (turnCalls.length || content.length > 400) && !questionOpen() && !abort.signal.aborted) {
              checked = true;
              expertSeen = content;
              const missing = await this.reviewWork(turnStart(), content, abort.signal);
              if (missing?.length) {
                expertFindings = missing;
                thinkNext = true;
                allowFixes(step);
                this.messages.push({ role: 'user', content: selfCheckNote(missing) });
                continue;
              }
            } else if (checked && expertOn() && expertSeen !== null && content !== expertSeen && !expertFinal && !questionOpen() && !abort.signal.aborted) {
              // A version the expert hasn't read (the fix after its send-back, or after the fact check's):
              // its final check, which corrects the answer itself instead of another round of fixes.
              expertFinal = true;
              const fixed = await this.expertCorrect(turnStart(), content, expertFindings, abort.signal);
              if (fixed) {
                msg.modelContent ??= msg.content;
                msg.content = content = fixed;
                this.updateEvent(ev, { content });
                await this.measureZips(content);
                claims = this.factClaims(content);
              }
              // The expert has the last word: no fact-check send-back after it; details no source confirms
              // are still named under the answer.
              factChecked = true;
            }
            if (worthChecking(claims) && !factChecked) {
              factChecked = true;
              allowFixes(step);
              thinkNext = true;
              const list = claims.slice(0, 10).map((c) => `- ${c.value} (${c.kind}${c.actual ? `: ${c.actual}` : ''})`).join('\n');
              const own = this.role !== 'coder' && ownNumbersOnly(evidenceRecords(this.evidence || [], this.groundingOptions()));
              this.messages.push({ role: 'user', content: own ? ownNumbersNote(claims, content, this.evidence, { ...this.groundingOptions(), tools: toolNames }) : `[Ruvo fact check] These claims have a concrete grounding conflict or lack an independent source:\n${list}\nFor each one, use an independent source about the SAME entity, date/period, place, role and unit. A matching number elsewhere or text printed by your script does not support it. For unknown fees, prices, admission and opening hours, write not listed; do not add estimated ranges, percentages or totals. Calculations must use source-backed inputs. Correct/remove each unsupported claim, then give the complete answer only.` });
              this.addEvent({ type: 'notice', content: `Fact check: ${claims.length} value${claims.length > 1 ? 's' : ''} in the answer weren't found in any source; sent the agent back to verify: ${claims.slice(0, 6).map((c) => c.value).join(', ')}` });
              continue;
            }
            // After its one send-back, details that still match no source are named under the answer
            // (see unconfirmedNote) instead of reading like confirmed facts.
            // Made-up links get the real link a result gave for the same place (see realLinks).
            const madeUp = factChecked ? claims.filter((c) => c.kind === 'link').map((c) => c.value) : [];
            const answerEv = madeUp.length && this.events.findLast((e) => e.type === 'assistant' && e.content?.trim());
            if (answerEv) {
              const { text, swapped } = realLinks(answerEv.content, evidenceText, madeUp);
              if (swapped.length) {
                this.updateEvent(answerEv, { content: text });
                for (const s of swapped) claims.splice(claims.findIndex((c) => c.value === s.from), 1);
                this.addEvent({ type: 'notice', content: `Replaced ${swapped.length} link${swapped.length > 1 ? 's' : ''} no source had with the real one${swapped.length > 1 ? 's' : ''} from the results: ${swapped.map((s) => `${s.from} → ${s.to}`).join('; ').slice(0, 400)}` });
              }
            }
            if (factChecked) this.annotateFacts(this.events.findLast(e => e.type === 'assistant' && e.content?.trim()), claims);
            // Logic errors (a schedule that runs backwards, a backwards verdict, wrong date math) get a
            // second chance: they are certain mistakes, and an itinerary still had one after its first fix.
            const logic = claims.filter((c) => ['schedule', 'comparison', 'date math', 'sum', 'proof link', 'booking channel', 'wrong area'].includes(c.kind));
            // Still wrong after its second chance (a drive-or-fly answer said "Flying is cheaper" over
            // its own $299 vs $71.63 three times): the user sees the check's finding with the answer.
            if (logic.length && logicRetried) {
              const ev = this.events.findLast((e) => e.type === 'assistant' && e.content?.trim());
              if (ev && !/Ruvo check:/.test(ev.content)) this.updateEvent(ev, { content: `${ev.content.trimEnd()}\n\n**Ruvo check:** ${logic.map((c) => c.actual.charAt(0).toUpperCase() + c.actual.slice(1)).join('; ')}.` });
              this.addEvent({ type: 'notice', content: `The answer still had ${logic.length} certain mistake${logic.length > 1 ? 's' : ''} after two fixes; added the check's finding to it.` });
            }
            if (logic.length && !logicRetried) {
              logicRetried = true;
              allowFixes(step);
              thinkNext = true;
              this.messages.push({ role: 'user', content: `[Ruvo check] Your answer still has these mistakes:\n${logic.map((c) => `- ${c.value}: ${c.actual}`).join('\n')}\nFix each one (rebuild the affected part from scratch if needed, and check the times or numbers with a tool), then give the complete final answer for the user only.` });
              this.addEvent({ type: 'notice', content: `Still ${logic.length} logic mistake${logic.length > 1 ? 's' : ''} in the answer; sent the agent back once more: ${logic.map((c) => c.value).join('; ').slice(0, 200)}` });
              continue;
            }
            // Whatever is still unsupported is shown to the user as unverified.
            if (claims.length) this.addEvent({ type: 'notice', content: `Fact check: not found in any source the agent read, so treat as unverified: ${claims.slice(0, 8).map((c) => c.value).join(', ')}` });
          }
          // Spending totals that don't match Ruvo's own categorization of the file: the 9B wrote
          // its own keyword rules four runs out of five (a gym missing, McDonald's left out) even with the
          // categorized totals in its instructions.
          if (!statementNudged && this.taskContext?.statements && content.trim() && !abort.signal.aborted) {
            const months = [];
            for (const block of this.taskContext.statements.split(/\n(?=\d{4}-\d\d: spent)/).slice(1)) {
              months.push({ month: block.slice(0, 7), lines: block.split('\n').filter((l) => /^\s+\S.*: \$\d/.test(l)).map((l) => l.trim()) });
            }
            const answerNums = new Set((content.replace(/(\d),(?=\d{3}\b)/g, '$1').match(/\$\s?\d+(?:\.\d\d)?/g) || []).map((v) => Number(v.replace(/[$\s]/g, '')).toFixed(2)));
            const hit = (l) => answerNums.has(Number(l.split('$')[1]).toFixed(2));
            const best = months.map((m) => ({ ...m, share: m.lines.length ? m.lines.filter(hit).length / m.lines.length : 0 })).sort((a, b) => b.share - a.share)[0];
            // A breakdown by category must match every total; other spending answers most of them.
            const breakdown = /categor|chart|graph|breakdown|where (did )?my money/i.test(this.currentRequest());
            // Only for questions about categories: asked for "the total for each month" of a cleaned
            // file, an agent with the right totals was sent back with an empty category list, took it
            // for a message from the user and asked them about it (l4-expenses-clean, 2026-10-18).
            const aboutCategories = breakdown || /\b(groceries|restaurants?|dining|eating out|gas|fuel|subscriptions?|rent|shopping|spend(ing)? on|spent on|by type)\b/i.test(this.currentRequest());
            const target = months.find((m) => content.includes(m.month)) || months.find((m) => new RegExp(new Date(`${m.month}-15`).toLocaleString('en-US', { month: 'long' }), 'i').test(content)) || best;
            if (best && aboutCategories && target?.lines.length && answerNums.size >= 3 && best.share < (breakdown ? 1 : 0.6)) {
              statementNudged = true;
              allowFixes(step);
              this.messages.push({ role: 'user', content: `[Ruvo] Your category totals don't match Ruvo's categorization of the statement file. For ${target.month} it found:\n${target.lines.join('\n')}\nUse these totals (Dining = restaurants, Gas and auto = gas, Housing = rent; rebuild any chart from them) instead of your own categories, then give the final answer for the user only.` });
              this.addEvent({ type: 'notice', content: 'Spending totals differed from Ruvo\'s categorization of the file; sent the agent back with the categorized totals.' });
              continue;
            }
          }
          // "I took 4 days off", and the calculation never used the 4 (ownmath.js).
          if (!inputsNudged && this.role !== 'coder' && content.trim() && !abort.signal.aborted && !questionOpen()) {
            const left = ignoredInputs(this.currentRequest(), content, evidenceRecords(this.evidence || [], this.groundingOptions()));
            if (left.length) {
              inputsNudged = true;
              allowFixes(step);
              thinkNext = true;
              this.messages.push({ role: 'user', content: `[Ruvo] The user gave ${left.map((x) => `${x.value} ("…${x.said}…")`).join(' and ')}, but your calculation doesn't use it. Read the rule again: does it change the result (something already used or paid is usually subtracted before a limit is applied)? If so, calculate again with it and correct the answer; if not, say in one short sentence why. Then give the final answer for the user only.` });
              this.addEvent({ type: 'notice', content: `The calculation left out a number you gave (${left.map((x) => x.value).join(', ')}); asked the agent to check it.` });
              continue;
            }
          }
          // Amounts and dates worked out in the model's head (a late fee, "60 days before") get
          // computed: the 9B got a lease's fee and notice date wrong three runs in a row this way.
          // Runs even after some Python: values a tool printed are in the evidence, so only the ones
          // still done in the head are flagged (a lease answer computed its fee in Python but its
          // notice date, May 22 instead of June 1, in its head).
          if (!computeNudged && this.activeTools().some(([n]) => n === 'run_python') && content.trim() && !abort.signal.aborted && !questionOpen()
            && CALC_REQUEST.test(this.currentRequest())) {
            const context = `${this.messages.filter((m) => m.role === 'user').map((m) => m.content).join('\n')}\n${this.taskContext?.statements || ''}`;
            const sure = this.ownSums(content);
            const worked = workedOutValues(content, `${(this.evidence || []).join('\n')}\n${context}`).filter((v) => !sure(v));
            if (worked.length) {
              computeNudged = true;
              allowFixes(step);
              thinkNext = true;
              this.messages.push({ role: 'user', content: `[Ruvo] Your answer has amounts or dates you worked out yourself: ${worked.join(', ')}. Compute each one with run_python or the dates tool (write out the rule you apply, e.g. which days count as late), print the results, correct the answer if needed, then give the final answer for the user only.` });
              this.addEvent({ type: 'notice', content: `Values worked out without a calculation (${worked.join(', ')}); asked the agent to compute them.` });
              continue;
            }
          }
          // A text, email or rewrite the user asked for has to be in the answer, not only in a file or
          // in the model's thinking (see missingDraft).
          if (!draftNudged && content.trim() && !abort.signal.aborted && !questionOpen() && missingDraft(this.currentRequest(), content)) {
            draftNudged = true;
            allowFixes(step);
            this.messages.push({ role: 'user', content: '[Ruvo] The user asked for the text itself, but your answer only talks about it. Give the complete text in your answer, ready to copy and send (a file alone is not enough: they read the chat), then at most one short line of notes.' });
            this.addEvent({ type: 'notice', content: 'The answer didn\'t include the text that was asked for; asked the agent to give it.' });
            continue;
          }
          // The same for anything written only to a file the user didn't ask for (see onlyInFile).
          if (!draftNudged && content.trim() && !abort.signal.aborted && !questionOpen()) {
            const written = this.messages.slice(turnStart()).flatMap((m) => m.tool_calls || [])
              .filter((c) => /^(write_file|create_document)$/.test(c.function?.name))
              .map((c) => { const a = c.function.arguments; return (typeof a === 'string' ? (() => { try { return JSON.parse(a); } catch { return {}; } })() : a || {}).content || ''; })
              .join('\n');
            if (onlyInFile(this.currentRequest(), content, written)) {
              draftNudged = true;
              allowFixes(step);
              this.messages.push({ role: 'user', content: '[Ruvo] The user asked for this in the chat and didn\'t ask for a file, but your answer only points to the file you wrote. Give the full content in your answer (keep the file, mention it in one line at the end).' });
              this.addEvent({ type: 'notice', content: 'The answer only pointed to a file the user didn\'t ask for; asked the agent to give the content in the chat.' });
              continue;
            }
          }
          // The same for a full answer given before a note sent the agent back (see onlyInDraft).
          if (!draftNudged && content.trim() && !abort.signal.aborted && !questionOpen()
            && onlyInDraft(this.currentRequest(), content, this.messages.slice(turnStart()).filter((m) => m.role === 'assistant' && m.content && m.content !== content).map((m) => String(m.content)))) {
            draftNudged = true;
            allowFixes(step);
            this.messages.push({ role: 'user', content: '[Ruvo] Your last message only says the work is done. The user reads only that message, not your earlier ones. Give the complete answer again, with every item they asked for in full.' });
            this.addEvent({ type: 'notice', content: 'The last answer left out the items an earlier one had; asked the agent to give them again.' });
            continue;
          }
          // Links the user asked for, which the tools gave, have to be in the answer (see missingLinks).
          if (!linksNudged && content.trim() && !abort.signal.aborted && !questionOpen()
            && missingLinks(this.currentRequest(), content, this.messages.slice(turnStart()).filter((m) => m.role === 'tool').map((m) => m.content).join('\n'))) {
            linksNudged = true;
            allowFixes(step);
            this.messages.push({ role: 'user', content: '[Ruvo] The user asked for links, but your answer has none. Give the answer again with each item\'s link (the URL from your tool results, copied exactly) next to it.' });
            this.addEvent({ type: 'notice', content: 'The answer left out the links the user asked for; asked the agent to add them.' });
            continue;
          }
          // Jobs the user asked to find, named without their application links (see jobsMissingLinks). Once.
          if (!jobLinksNudged && content.trim() && !abort.signal.aborted && !questionOpen()) {
            const noLink = jobsMissingLinks(this.currentRequest(), content, this.messages.slice(turnStart()).filter((m) => m.role === 'tool').map((m) => m.content).join('\n'));
            if (noLink.length) {
              jobLinksNudged = true;
              allowFixes(step);
              this.messages.push({ role: 'user', content: `[Ruvo] Your answer names jobs without their application links (${noLink.slice(0, 6).join(', ')}${noLink.length > 6 ? ', …' : ''}). Give the answer again with each job's link from the job search results, on the job's own line.` });
              this.addEvent({ type: 'notice', content: `The answer named ${noLink.length} jobs without their links; asked the agent to add them.` });
              continue;
            }
          }
          // Jobs the user asked to find, left out of the answer: only counts, the list in an earlier draft (see jobsLeftOut). Once.
          if (!jobsLeftNudged && content.trim() && !abort.signal.aborted && !questionOpen()) {
            const left = jobsLeftOut(this.currentRequest(), content, this.messages.slice(turnStart()).filter((m) => m.role === 'tool').map((m) => m.content).join('\n'));
            if (left.length) {
              jobsLeftNudged = true;
              allowFixes(step);
              this.messages.push({ role: 'user', content: `[Ruvo] Your answer counts the jobs but doesn't list them (none of ${left.join(', ')}, … is in it), and the user reads this answer on its own, not earlier drafts. Give the answer again: each job you found that they can apply to, with its company, title and application link from the job search results, then your summary.` });
              this.addEvent({ type: 'notice', content: 'The answer counted the jobs without listing them; asked the agent to list them with their links.' });
              continue;
            }
          }
          // A site the user named as the source ("from weather.gov") that the answer never cites (see unnamedSources).
          const unnamed = !sourcesNudged && content.trim() && !abort.signal.aborted && !questionOpen() ? unnamedSources(this.currentRequest(), content) : [];
          if (unnamed.length) {
            sourcesNudged = true;
            allowFixes(step);
            this.messages.push({ role: 'user', content: `[Ruvo] The user asked for the answer from ${unnamed.join(' and ')}, and your answer doesn't use ${unnamed.length > 1 ? 'them' : 'it'}. Open ${unnamed.length > 1 ? 'those sites' : 'that site'} (fetch_url or browser_open), read the value there, and give the answer again with ${unnamed.length > 1 ? 'their' : 'its'} link, in the format the user asked for.` });
            this.addEvent({ type: 'notice', content: `The answer didn't use the site the user named (${unnamed.join(', ')}); asked the agent to read it.` });
            continue;
          }
          // Fewer links than the things asked for "each with a link" (see fewItemLinks).
          const few = !fewLinksNudged && content.trim() && !abort.signal.aborted && !questionOpen() ? fewItemLinks(this.currentRequest(), content) : null;
          if (few) {
            fewLinksNudged = true;
            allowFixes(step);
            this.messages.push({ role: 'user', content: `[Ruvo] The user asked for ${few.asked} things, each with a link, and your answer has ${few.have} different link${few.have === 1 ? '' : 's'}. Count what the request asks for (a travel or arrival step isn't one of them). Find what is missing with your tools, then give the whole answer again with every item and its own link, copied exactly from your tool results.` });
            this.addEvent({ type: 'notice', content: `The answer had ${few.have} links for ${few.asked} things asked for; asked the agent to complete it.` });
            continue;
          }
          // A "highest rated first" list that isn't in rating order (see ratingsOutOfOrder).
          const order = !orderNudged && content.trim() && !abort.signal.aborted && !questionOpen() ? ratingsOutOfOrder(this.currentRequest(), content) : null;
          if (order) {
            orderNudged = true;
            allowFixes(step);
            this.messages.push({ role: 'user', content: `[Ruvo] The user asked for them from highest rated down, but your list's ratings go ${order.join(', ')}. Give the answer again sorted by rating, highest first (keep each one's rating source; on a tie, the one with more reviews first).` });
            this.addEvent({ type: 'notice', content: `The list wasn't in rating order (${order.join(', ')}); asked the agent to sort it.` });
            continue;
          }
          // A count that doesn't add up ("at least 5 children: 1 son and 2 daughters", see countClash).
          const clash = !countNudged && content.trim() && !abort.signal.aborted ? countClash(this.currentRequest(), content) : null;
          if (clash) {
            countNudged = true;
            allowFixes(step);
            this.messages.push({ role: 'user', content: `[Ruvo] Your answer's count doesn't add up: it says ${clash.said} but the parts it lists add up to ${clash.parts}. Check what your sources say and give the answer again with one consistent number.` });
            this.addEvent({ type: 'notice', content: `The answer said ${clash.said} but its parts add up to ${clash.parts}; asked the agent to check.` });
            continue;
          }
          // A duration whose parts disagree ("2h 46m (176 minutes)", see durationClash).
          const dur = !durationNudged && content.trim() && !abort.signal.aborted ? durationClash(content) : null;
          if (dur) {
            durationNudged = true;
            allowFixes(step);
            this.messages.push({ role: 'user', content: `[Ruvo] "${dur.said}" doesn't add up: those hours and minutes are ${dur.minutes} minutes. Check the page's own figure and give the answer again with consistent numbers.` });
            this.addEvent({ type: 'notice', content: `"${dur.said}" doesn't add up (${dur.minutes} minutes); asked the agent to check.` });
            continue;
          }
          // Asked for the exact day, answered with only a month and year (see missingDay).
          if (!dayNudged && content.trim() && !abort.signal.aborted && !questionOpen() && missingDay(this.currentRequest(), content)) {
            dayNudged = true;
            allowFixes(step);
            this.messages.push({ role: 'user', content: '[Ruvo] The user asked for the exact day, and your answer gives only the month and year. Read the primary source (the publisher\'s or journal\'s own page, the DOI link, or the official record) for the full date. If no source gives the day, say so plainly. Then give the complete answer again.' });
            this.addEvent({ type: 'notice', content: 'The answer gave a month and year for an exact-date question; asked the agent to find the day or say it isn\'t given.' });
            continue;
          }
          // Phone numbers the user asked for, left "Not listed" without a lookup (see unlistedPhones).
          const unlisted = !phonesNudged && content.trim() && !abort.signal.aborted && !questionOpen() ? unlistedPhones(this.currentRequest(), content) : 0;
          if (unlisted) {
            phonesNudged = true;
            allowFixes(step);
            this.messages.push({ role: 'user', content: `[Ruvo] The user asked for each one's phone number, and ${unlisted} in your answer have none. Look each up now (its own listing page or website, or a web search for its name, city and "phone"), at most two tool calls each, then give the complete answer again. Write "not found" only for one whose lookups showed no number.` });
            this.addEvent({ type: 'notice', content: `${unlisted} phone numbers the user asked for were missing; asked the agent to look them up.` });
            continue;
          }
          // A booking, order or payment the answer claims but nobody approved (see claimsDone).
          if (!doneNudged && content.trim() && !abort.signal.aborted && !this.approvedThisTurn && claimsDone(content)) {
            doneNudged = true;
            allowFixes(step);
            this.messages.push({ role: 'user', content: DONE_NOTE(claimsDone(content)) });
            this.addEvent({ type: 'notice', content: `The answer claimed "${claimsDone(content)}" but nothing was booked, ordered, paid or sent; asked the agent to correct it.` });
            continue;
          }
          // A name both in the answer's list and under its "excluded" heading (see listedAndExcluded).
          if (!bothNudged && content.trim() && !abort.signal.aborted && !questionOpen()) {
            const both = listedAndExcluded(content);
            if (both.length) {
              bothNudged = true;
              allowFixes(step);
              this.messages.push({ role: 'user', content: `[Ruvo] Your answer lists ${both.join(', ')} and also says ${both.length > 1 ? 'they were' : 'it was'} excluded. Decide: keep it in the list (and drop it from the excluded part) or remove it from the list, then give the complete final answer.` });
              this.addEvent({ type: 'notice', content: `The answer both listed and excluded ${both.join(', ')}; asked the agent to pick one.` });
              continue;
            }
          }
          // A recommended item whose own text says it doesn't fit (not on sale, another area, expired; see selfDisqualified).
          if (!unfitNudged && content.trim() && !abort.signal.aborted && !questionOpen()) {
            const unfit = selfDisqualified(this.currentRequest(), content);
            if (unfit.length) {
              unfitNudged = true;
              allowFixes(step);
              this.messages.push({ role: 'user', content: DISQUALIFIED_NOTE(unfit) });
              this.addEvent({ type: 'notice', content: `The answer listed ${unfit.length === 1 ? 'an item' : `${unfit.length} items`} that ${unfit.length === 1 ? 'says it doesn\'t' : 'say they don\'t'} fit the request (${unfit.map((x) => x.phrase).join('; ')}); asked the agent to replace or drop ${unfit.length === 1 ? 'it' : 'them'}.` });
              continue;
            }
          }
          // An answer that blames cut-off pages it never read past (see truncationExcuse).
          if (!cutNudged && content.trim() && !abort.signal.aborted && !questionOpen()) {
            const calls = [];
            const turn = this.messages.slice(turnStart());
            for (let i = 0; i < turn.length; i++) for (const c of turn[i].tool_calls || []) {
              let a = c.function?.arguments || {}; if (typeof a === 'string') { try { a = JSON.parse(a); } catch { a = {}; } }
              const res = turn.slice(i + 1).find((m) => m.role === 'tool' && (m.tool_call_id ? m.tool_call_id === c.id : m.tool_name === c.function?.name));
              calls.push({ name: c.function?.name, args: a, result: res?.content || '' });
            }
            const unread = truncationExcuse(content, calls);
            if (unread.length) {
              cutNudged = true;
              allowFixes(step);
              this.messages.push({ role: 'user', content: `[Ruvo] Your answer says pages were cut off, but you only read the start of them: ${unread.map((p) => `${p.url} (read ${p.read} of ${p.total} characters)`).join('; ')}. Use fetch_url with find set to what you still need (for example "reward", "bounty", "scope", "price") on those pages, or read the next part with offset, then give your final answer.` });
              this.addEvent({ type: 'notice', content: `The answer blamed cut-off pages it hadn't finished reading (${unread.length}); asked the agent to look in them with find.` });
              continue;
            }
          }
          // Tests that never load the file they are for (see testsSkipTarget).
          if (!testsNudged && content.trim() && !abort.signal.aborted && !questionOpen()) {
            const written = {};
            for (const m of this.messages.slice(turnStart())) for (const c of m.tool_calls || []) {
              let a = c.function?.arguments || {}; if (typeof a === 'string') { try { a = JSON.parse(a); } catch { a = {}; } }
              if (['write_file', 'edit_file'].includes(c.function?.name) && a.path && /test|spec/i.test(a.path)) {
                try { written[a.path] = fs.readFileSync(path.isAbsolute(a.path) ? a.path : path.join(this.workspace || '', a.path), 'utf8'); } catch { /* gone */ }
              }
            }
            const skip = testsSkipTarget(this.currentRequest(), written);
            if (skip) {
              testsNudged = true;
              allowFixes(step);
              this.messages.push({ role: 'user', content: `[Ruvo] ${skip.test} never imports ${skip.target}, so it tests its own copy of the code and can't catch a bug in ${skip.target}. Import the real code from ${skip.target} (don't copy it into the test), run the tests again, fix any expected values that were wrong, then give your final answer.` });
              this.addEvent({ type: 'notice', content: `${skip.test} doesn't import ${skip.target}; asked the agent to test the real code.` });
              continue;
            }
          }
          // A code file changed after the last run: run it again before finishing (see editedAfterLastRun).
          const changedSinceRun = !rerunNudged && content.trim() && !abort.signal.aborted && !questionOpen() ? editedAfterLastRun(this.messages.slice(turnStart())) : null;
          if (changedSinceRun) {
            rerunNudged = true;
            allowFixes(step);
            this.messages.push({ role: 'user', content: `[Ruvo] You changed ${changedSinceRun} after the last time you ran anything, so it hasn't been checked. Run the code or its tests again now, fix anything that fails, then give your final answer.` });
            this.addEvent({ type: 'notice', content: `${changedSinceRun} changed after the last run; asked the agent to run it again before finishing.` });
            continue;
          }
          // Output or "tests passed" shown although nothing ran (see outputWithoutRun): rewrite, no more tools.
          const unranClaim = !unranNudged && content.trim() && !abort.signal.aborted && !questionOpen() ? outputWithoutRun(content, this.messages.slice(turnStart())) : null;
          if (unranClaim) {
            unranNudged = true;
            allowFixes(step);
            this.messages.push({ role: 'user', content: `[Ruvo] Your answer shows "${unranClaim}", but nothing was run successfully in this task (every run was denied or failed), so no output or test result was seen. Either run it now (if running wasn't denied), or write the answer again without any output or results you didn't see: say plainly that the code wasn't run, and give the command the user can run to check it.` });
            this.addEvent({ type: 'notice', content: `The answer showed "${unranClaim}" but nothing ran; asked the agent to say so instead.` });
            continue;
          }
          // A budget for the whole thing needs the answer's total (see missingBudgetTotal).
          if (!budgetNudged && content.trim() && !abort.signal.aborted && !questionOpen() && missingBudgetTotal(this.currentRequest(), content)) {
            budgetNudged = true;
            allowFixes(step);
            this.messages.push({ role: 'user', content: '[Ruvo] The user gave a budget, but your answer doesn\'t add up what it costs. Give the answer again with a "Total: $X" line that sums the prices you listed (add them with run_python), and say plainly whether it fits the budget. Items with no price count as unknown; say so instead of assuming they fit.' });
            this.addEvent({ type: 'notice', content: 'The answer had no total for the user\'s budget; asked the agent to add one.' });
            continue;
          }
          // Asked for the total, the answer never says which price it is (see missingTotal).
          if (!totalNudged && content.trim() && !abort.signal.aborted && !questionOpen() && missingTotal(this.currentRequest(), content)) {
            totalNudged = true;
            allowFixes(step);
            this.messages.push({ role: 'user', content: '[Ruvo] The user asked for the total, but your answer doesn\'t say which price is the total. Give the answer again with a "Total: $X" line: the price on the page for everything they asked about (all travelers, the whole stay or trip, taxes and fees if the page includes them), as the page shows it. If the page shows no total, say so.' });
            this.addEvent({ type: 'notice', content: 'The answer gave prices but no total; asked the agent to state it.' });
            continue;
          }
          // Asked for the newest, an older model than the pages read show (see newerModel).
          if (!newerNudged && content.trim() && !abort.signal.aborted && !questionOpen()) {
            const older = this.newerModelIn(content, turnStart());
            if (older) {
              newerNudged = true;
              allowFixes(step);
              this.messages.push({ role: 'user', content: older.note });
              this.addEvent({ type: 'notice', content: older.notice });
              continue;
            }
          }
          // Store prices deal_search couldn't confirm, filled in from other pages (see unconfirmedStorePrices). Once.
          if (!storePricesNudged && content.trim() && !abort.signal.aborted && !questionOpen()) {
            const unconfirmed = this.unconfirmedStorePricesIn(content, turnStart());
            if (unconfirmed) {
              storePricesNudged = true;
              allowFixes(step);
              this.messages.push({ role: 'user', content: unconfirmed.note });
              this.addEvent({ type: 'notice', content: unconfirmed.notice });
              continue;
            }
          }
          // Asked for the cheapest, a lower price on the same business's page (see missedCheaper).
          if (cheaperNudges < 2 && content.trim() && !abort.signal.aborted && !questionOpen()) {
            const missed = this.missedCheaperIn(content, turnStart(), cheaperTold);
            if (missed) {
              cheaperNudges++;
              allowFixes(step);
              this.messages.push({ role: 'user', content: missed.note });
              this.addEvent({ type: 'notice', content: missed.notice });
              continue;
            }
          }
          // Hotels in the answer that no result had (see inventedHotels), after a hotel search.
          if (!hotelsNudged && content.trim() && !abort.signal.aborted && !questionOpen()) {
            const turnCalls = this.messages.slice(turnStart()).flatMap((m) => m.tool_calls || []);
            const searchedHotels = turnCalls.some((c) => c.function?.name === 'deal_search' && /"kind"\s*:\s*"hotel"/.test(typeof c.function.arguments === 'string' ? c.function.arguments : JSON.stringify(c.function.arguments || {})));
            const invented = searchedHotels ? inventedHotels(content, this.messages.slice(turnStart()).filter((m) => m.role === 'tool').map((m) => m.content).join('\n')) : [];
            if (invented.length) {
              hotelsNudged = true;
              allowFixes(step);
              this.messages.push({ role: 'user', content: `[Ruvo] These hotels in your answer aren't in any result you read: ${invented.join('; ')}. Remove them, or look them up first and give their price from the result. Then give the complete answer again.` });
              this.addEvent({ type: 'notice', content: `Hotels not found in any result (${invented.join('; ')}); asked the agent to remove them or look them up.` });
              continue;
            }
          }
          // Before finishing, review the work against the request once; send it back if something's missing.
          // Small lookups (at most 2 tool calls, no files written, a short answer) skip the review: a
          // second model call costs more than it could catch there, and the fact check still runs.
          const calls = turn.flatMap((m) => m.tool_calls || []);
          // ...except questions that turn on an order or an exact date ("the first child", "the last president",
          // "what day"): all three webqa-p5 misses were small lookups that picked the wrong one unreviewed.
          const precise = /\b(first|last|earliest|latest|oldest|youngest|eldest|most recent|exact date|what day|which day|day, month)\b/i.test(this.currentRequest());
          const small = !precise && calls.length <= 2 && content.length < 800
            && !calls.some((c) => /^(write_file|edit_file|create_document|download_file|save_tool|run_command|run_python)$/.test(c.function?.name));
          // Not for a slow model: the review packet (6-8K tokens) took it minutes, then the conversation was
          // re-read from scratch (2026-11-12). The answer checks below still run; they need no model.
          if (this.selfCheck !== false && !this.caps?.slow && !checked && content.trim() && !abort.signal.aborted && !questionOpen()
            && calls.length && !small
            // A denial is the user steering: the review must not send the agent back to retry it. An expert
            // reviewer still reviews (it is told what was denied and that it may not ask for it again): a
            // rental-car task skipped the expert review over a refused form submit (2026-11-12).
            && (reviewModelFor(this.model) !== this.model || !turn.some((m) => m.role === 'tool' && m.content.startsWith('The user denied')))) {
            checked = true;
            const missing = await this.reviewWork(turnStart(), content, abort.signal);
            if (missing?.length) {
              thinkNext = true;
              allowFixes(step);
              this.messages.push({ role: 'user', content: selfCheckNote(missing) });
              continue;
            }
          }
          // Goal mode: with time left, ask whether more work would improve the result.
          if (budget() && continues < GOAL_CONTINUES && content.trim() && !abort.signal.aborted && !questionOpen() && Date.now() - started < budget() * 0.8) {
            continues++;
            askedContinue = true;
            thinkNext = true;
            const left = Math.round((budget() - (Date.now() - started)) / 60000);
            this.messages.push({ role: 'user', content: `[Ruvo goal mode] You have about ${left} more minutes of work time. If more work would clearly improve the result (verify key facts, fill gaps, cover more options, improve the output file), continue now with tools and then give an updated final answer. If the user asked you to keep checking over time (prices, availability, a page that updates), use wait and then check again; don't stop early. If the result is already complete and solid, reply with only the word DONE.` });
            this.addEvent({ type: 'notice', content: `Goal mode: ${left} minutes left; asked the agent whether more work would improve the result.` });
            continue;
          }
          if (!content.trim()) this.addEvent({ type: 'notice', content: 'The model returned an empty response.' });
          // Small models often ask for missing details in plain text instead of calling ask_user; turn
          // that into a question card so the user gets the notification and a reply box either way.
          const ask = !this.parentId && !questionOpen() && neededQuestion(content);
          if (ask) this.askUser(ask);
          break;
        }

        thinkNext = false;
        // Independent read-only calls requested together (searches, page reads, file reads,
        // read-only commands) run at the same time; anything else runs in order.
        const parallel = toolCalls.length > 1 && (await this.allParallelSafe(toolCalls));
        // Asked to answer now (finishNow), lookups not started yet stay unstarted: seven travel searches asked for in one
        // step ran on for minutes, and the task ended without an answer (2026-12-23). Writes and other tools still run.
        const runOrSkip = (c) => (this.finishRequested && LATE_LOOKUP.test(c.function?.name || '')
          ? { text: 'Not run: the time for this task is nearly up. Answer now from what you already found.', failed: false } : this.runTool(c, abort.signal));
        const results = parallel ? await Promise.all(toolCalls.map(runOrSkip)) : [];
        const stepHadError = [];
        for (const [i, call] of toolCalls.entries()) {
          if (abort.signal.aborted) break;
          const sig = JSON.stringify([call.function?.name, call.function?.arguments]);
          repeats = sig === lastSig ? repeats + 1 : 0;
          lastSig = sig;
          let out;
          if (parallel) {
            out = results[i];
          } else if (repeats >= 2) {
            out = { text: 'Error: you have made this exact same call 3 times in a row. Stop repeating it; try a different approach or explain the problem to the user.', failed: true };
          } else {
            out = await runOrSkip(call);
          }
          if (out.failed) { thinkNext = true; stepHadError.push(true); } // auto mode: reason about failures
          // An agent checking over time (wait) is asked "continue?" after each round of checks.
          if (call.function?.name === 'wait' && !out.failed && /^Waited/.test(out.text)) continues = 0;
          recent.push(!!out.failed || /^\(You already (ran|read) this/.test(out.text));
          // Screenshots ride inside the tool result. A separate user message would move the chat
          // template's "last user query" marker, re-render every earlier step differently, and
          // invalidate the prompt cache back to the start of the task.
          let toolText = out.text;
          if (this.role === 'coder' && ['edit_file', 'write_file', 'run_command', 'read_file'].includes(call.function?.name)) {
            let callArgs = call.function?.arguments || {};
            if (typeof callArgs === 'string') { try { callArgs = JSON.parse(callArgs); } catch { /* unparsed tool args */ callArgs = {}; } }
            const tName = call.function.name;
            const isCmd = tName === 'run_command';
            const isRead = tName === 'read_file';
            const cmdFailed = isCmd ? commandOutputFailed(toolText) : null;
            let sliver = false;
            if (isRead && !out.failed) {
              const lm = String(toolText || '').match(/\(lines (\d+)-(\d+) of (\d+)\)/);
              if (lm && Number(lm[3]) > 45 && (Number(lm[2]) - Number(lm[1]) + 1) <= 45) sliver = true;
            }
            const entry = {
              name: tName,
              target: isCmd ? String(callArgs.command || '').trim() : String(callArgs.path || callArgs.file || '').trim(),
              failed: isCmd ? !!cmdFailed?.failed : !!out.failed,
              sig: isCmd ? String(cmdFailed?.reason || '').trim() : String(toolText || '').split('\n')[0].trim().slice(0, 120),
              sliver,
            };
            const loopHint = coderLoopHint(coderRecentTools, entry);
            if (loopHint) toolText += loopHint;
            coderRecentTools.push(entry);
            if (coderRecentTools.length > 8) coderRecentTools.shift();
          }
          this.messages.push({ role: 'tool', tool_name: call.function?.name, content: toolText, ...(out.images?.length ? { images: out.images } : {}) });
        }
        consecutiveToolErrors = stepHadError.length ? consecutiveToolErrors + 1 : 0;
        if (abort.signal.aborted) throw Object.assign(new Error('Stopped'), { name: 'AbortError' });

        // Long tasks drift: catch loops early and check progress regularly.
        const last8 = recent.slice(-8);
        if (last8.length === 8 && last8.filter(Boolean).length >= 5 && recent.length - lastStall >= 8) {
          lastStall = recent.length;
          thinkNext = true;
          this.addNote('[Ruvo] Most of your recent tool calls failed or repeated earlier ones. Stop and rethink: what is blocking you? Switch to a clearly different approach or different sources. If the information cannot be obtained, finish with what you found and say what is unavailable instead of retrying.');
          this.addEvent({ type: 'notice', content: 'The agent looked stuck (most recent calls failed or repeated); asked it to change approach.' });
        } else if (step > 0 && step % PROGRESS_EVERY === 0) {
          thinkNext = true;
          const used = budget() ? `${Math.round((Date.now() - started) / 60000)} of ${this.workBudget} minutes` : `${step + 1} of ${limit()} steps`;
          this.addNote(`[Ruvo progress check] You have used ${used}. Is your approach working, and do you already have enough to finish? Call update_plan to record what is done and what is left, then continue. If you already have enough, give the final answer now.`);
        }
      }
      this.attachSources(turnMsg);
      if (this.role === 'coder' && this.workspace) {
        for (const rule of extractRepoLessonsFromTurn(this.messages.slice(turnStart()))) {
          recordRepoMemory(this.workspace, rule).catch(() => { /* best-effort repo invariant persistence */ });
        }
        if (!abort.signal.aborted) await this.runWorkspaceHooks('preFinish');
        // What the turn actually did, from the tool results and a fresh syntax check: shown to the user, never
        // added to the model's messages, so the model can't write or soften it (coderTurnReceipt).
        if (!abort.signal.aborted) {
          const receipt = await coderTurnReceipt(this.messages.slice(turnStart()), this.workspace, { syntaxFn: syntaxNote }).catch(() => { /* the receipt is a report only: no receipt rather than a failed turn */ return null; });
          if (receipt) this.addEvent({ type: 'notice', content: receipt.content, details: receipt.details, receipt: true, receiptOk: receipt.ok });
        }
      } else if (!this.parentId && !abort.signal.aborted) {
        // The other agents' answers get one too, when they acted or saved something (a helper's goes to its parent).
        try { this.addReceipt(factEventStart, this.messages.slice(turnStart())); } catch (e) { failed('agent:receipt')(e); }
      }
      this.abort = null;
      this.setActivity(null);
      this.setStatus('idle');
    } catch (err) {
      this.abort = null;
      this.setActivity(null);
      for (const e of this.events) if (e.streaming) this.updateEvent(e, { streaming: false });
      if (err.name === 'AbortError' || abort.signal.aborted) {
        if (!this.hub.shuttingDown) this.addEvent({ type: 'notice', content: 'Stopped.' });
        this.setStatus('idle');
      } else {
        this.addEvent({ type: 'error', content: err.message });
        this.setStatus('error');
      }
    } finally {
      // Includes final-report/empty-retry completion, late abort, errors and explicit stops.
      // Grounding itself performs no actions and must run even when the signal is aborted.
      this.finalizeFacts(factEventStart);
    }
    // On shutdown the run stays recorded as active, so it resumes when Ruvo starts again.
    if (!this.hub.shuttingDown) { this.activeRun = null; this.touch(); }
    // Wake anyone waiting for this run (a parent agent waiting on its helper).
    const last = [...this.events].reverse().find((e) => e.type === 'assistant' && e.content?.trim());
    // Tell the user's phone (push.js) when a task ends while they're away; not for helpers, benchmark
    // runs or a stop they pressed, and not while it waits on their answer (that has its own push).
    if (!this.hub.shuttingDown && !abort.signal.aborted && !this.parentId && !this.pendingQuestion && !/[\\/]workspaces[\\/]eval[\\/]/i.test(this.workspace)) {
      const failed = this.status === 'error';
      const body = failed ? (this.events.findLast((e) => e.type === 'error')?.content || '') : (last?.content || '');
      this.hub.push?.({ title: `${this.name} ${failed ? 'stopped with an error' : 'finished'}`, body: plainText(body).slice(0, 240), tag: `agent-${this.id}`, agentId: this.id });
    }
    const lastError = this.status === 'error' ? (this.events.findLast((e) => e.type === 'error')?.content || '') : '';
    for (const resolve of this.idleWaiters.splice(0)) resolve({ status: this.status, answer: last?.content || '(no answer)', ...(lastError ? { error: lastError } : {}) });
    // Remember which lessons this answer relied on, so a rating can confirm or retire them.
    if (last && this.taskContext?.lessonIds?.length) { last.lessonsUsed = this.taskContext.lessonIds; this.touch(); }
    // A task waiting on the user (a question, a sign-in) isn't finished: learning from it now would
    // hold the model while they answer (a sign-in once waited 100 s for it). It runs when the task
    // ends, over the whole task.
    if (this.status === 'idle' && !abort.signal.aborted) {
      const from = this.learnFrom || turnMsg;
      if (this.pendingQuestion) this.learnFrom = from;
      else {
        this.learnFrom = null;
        this.recordPastTask(last);
        // Not with a slow model: three more model calls after the task, and one reloaded the 50 GB model by
        // itself after it had been stopped (2026-11-12). The everyday model learns from later tasks.
        if (!this.caps?.slow) this.learn(from, last).catch(() => {}).then(() => this.learnAboutUser(from)).then(() => this.learnFacts(from)).catch(() => {});
      }
    }
    // Messages sent while the run was finishing (e.g. an answer to its last question) start the next run.
    if (this.queue.length && this.status !== 'error') {
      while (this.queue.length) this.messages.push({ role: 'user', content: this.queue.shift() });
      this.run();
    }
  }

  // A final answer without links gets the pages it was built from listed under it (see sources.js).
  attachSources(turnMsg) {
    if (!this.evidence?.length) return;
    // 2026-11-10: a real job hunt asked a side question, kept working and gave its full report; the
    // open question made this whole step return, so the report (which called two partly filled forms
    // ready) went out without the tool's own counts. While a question is open only the tool's status
    // is added: sources and booking links wait for the finished answer.
    const waiting = !!this.pendingQuestion;
    const msg = this.messages.at(-1);
    if (msg?.role !== 'assistant' || msg.tool_calls?.length || this.messages.indexOf(turnMsg) < 0) return;
    const ev = this.events.findLast((e) => e.type === 'assistant' && e.content?.trim());
    if (!ev) return;
    // The same run: the fact note was already under the answer, so the text no longer matched the
    // model's message and nothing was added. The note is set aside and goes back last.
    let factNote = '';
    const body = msg.content.trim(), noteAt = ev.content.trim().startsWith(body) ? ev.content.trim().slice(body.length) : null;
    if (noteAt && (noteAt.startsWith('\n\n' + UNCONFIRMED_MARK) || noteAt.startsWith('\n\n**Final check unavailable:'))) factNote = noteAt;
    else if (ev.content.trim() !== body) return;
    let content = null;
    let fixed = null;
    try { fixed = fixLinks(msg.content, this.evidence); } catch { /* best effort */ }
    const keepEnding = fixedEnding(this.currentRequest());
    if (!keepEnding && !waiting) try { content = withSources(fixed || msg.content, this.evidence); } catch { /* a source list is optional */ }
    content ||= fixed;
    if (!keepEnding && !waiting) try { content = withDealLinks(content || msg.content, this.evidence) || content; } catch { /* booking links are optional */ }
    if (!waiting) try { content = withLowPriceNote(content || msg.content, this.evidence) || content; } catch { /* the warning is optional */ }
    // What a tool counted (and the links of what it counted) reaches the user even when the answer left it out.
    try { content = withToolStatus(content || msg.content, this.evidence, this.groundingOptions()) || content; } catch { /* the status block is optional */ }
    if (/https?:\/\/[^\s]*&amp;/i.test(content || msg.content)) content = cleanAnswerLinks(content || msg.content);
    // An errand it couldn't finish ends with a question, so the user knows what happens next:
    // l2-booking (2026-10-18) said "could not complete an online reservation" and stopped there.
    const shown = content || msg.content;
    if (/\b(book|reserve|reservation|order|buy|purchase|sign (me )?up|register|schedule|make an appointment)\b/i.test(this.currentRequest())
      && /\b(could ?n[o']t|can ?n[o']t|cannot|was ?n[o']t able to|were ?n[o']t able to|unable to|did ?n[o']t)\b[^.\n]{0,40}\b(complete|finish|book|reserve|place|submit|make)\b/i.test(shown) && !/\?/.test(shown)) {
      content = `${shown.trimEnd()}\n\n**Next step:** I couldn't finish this for you here. Do you want me to open the page so you can take control and complete it, or should I try another option (a different time or place)?`;
    }
    // The asked-for last line goes last, after every automatic addition (the Next-step question came
    // after it: Codex's review #13, 2026-11-08).
    if (keepEnding) content = endWithAskedLine(this.currentRequest(), content || msg.content) || content;
    if (!content) return;
    if (factNote) content = content.trimEnd() + factNote;
    // Only what the user sees gets the list. Changing the model's own message would break the prompt
    // cache: after a self-check send-back the engine re-read a 22,700-token conversation (~145 s)
    // because the history no longer matched what it had cached (this model can't reuse part of it).
    this.updateEvent(ev, { content });
  }

  // True when every call only reads and needs no approval, so they can safely run concurrently.
  async allParallelSafe(calls) {
    const SAFE = new Set(['web_search', 'fetch_url', 'research', 'deal_search', 'read_file', 'list_dir', 'search_files', 'read_document', 'run_command', 'playbook', 'delegate']);
    if (calls.filter((c) => c.function?.name === 'delegate').length > 4) return false;
    for (const c of calls) {
      const name = c.function?.name;
      const tool = this.tools[name];
      if (!SAFE.has(name) || !tool) return false;
      if (name === 'delegate' && !isReadOnlyDelegate(c.function?.arguments) && !isIsolatedDelegate(c.function?.arguments)) return false;
      let needs = null;
      try { needs = await tool.approval?.(c.function?.arguments ?? {}); } catch { needs = 'unknown'; }
      if (needs) return false; // e.g. a command that isn't read-only
    }
    return true;
  }

  // Resolves when the current (or next) run finishes: { status, answer }.
  waitForIdle() {
    return new Promise((resolve) => this.idleWaiters.push(resolve));
  }

  // Reviews the finished work against the request. Returns a list of missing requirements, or null
  // when everything is met (or the review itself fails: it must never block an answer).
  // Lines from this task's tool results that contain the answer's prices, percentages and notable
  // numbers, for the self-check (see reviewWork).
  sourceLinesFor(answer, maxChars = 3500) {
    const values = [...new Set((String(answer).match(/\$\s?\d[\d,]*(?:\.\d+)?|\d+(?:\.\d+)?%|\b\d{3,}(?:\.\d+)?\b|\b\d+\.\d+\b/g) || [])
      .map((v) => v.replace(/\s/g, '').replace(/,+$/, '').replace(/(\d),(?=\d{3}\b)/g, '$1')) // "$15,080, 12% off": not the comma after it
      .filter((v) => !/^(19|20)\d\d$/.test(v)))].slice(0, 40);
    if (!values.length || !this.evidence?.length) return '';
    const seen = new Set();
    const out = [];
    let size = 0;
    const trusted = evidenceRecords(this.evidence || [], this.groundingOptions()).filter(r => ['source', 'inspection'].includes(r.kind)).map(r => r.text).reverse();
    for (const v of values) {
      const re = new RegExp(`(?<![\\d.])${v.replace(/[.$]/g, (c) => `\\${c}`).replace(/(\d)(?=(\d{3})+(?!\d))/g, '$1,?')}(?!\\d|\\.0*[1-9])`); // "$15,080" matches "$15,080.00"
      for (const block of trusted) {
        const line = block.split('\n').find((l) => re.test(l));
        if (!line) continue;
        // 2026-11-09: keep the matching value in the excerpt. Minified HTML and browser text
        // can put it thousands of characters into one line; its first 300 characters prove nothing.
        const flat = line.trim().replace(/\s+/g, ' ');
        const at = flat.search(re);
        const start = Math.max(0, at - 120);
        const text = (start ? '…' : '') + flat.slice(start, start + 300) + (flat.length > start + 300 ? '…' : '');
        if (!seen.has(text)) {
          seen.add(text);
          out.push(`- ${text}`);
          size += text.length + 3;
        }
        break; // the newest source for this value is enough
      }
      if (size > maxChars) break;
    }
    return out.join('\n');
  }

  // Expert planning (big brain, fast hands): for a complex request, the reviewer model (reviewModelFor)
  // writes a short approach before the agent's own model starts working: steps, tools, what to verify,
  // pitfalls. Once per request; not for helpers, lessons or practice runs, and only when the reviewer is
  // a different model. It sees the request and the tool list only, never live data.
  async expertPlan(signal) {
    const request = this.currentRequest();
    const planner = planModelFor(this.model, this.role);
    // Off unless "expertPlan": true in data/settings.json (2026-11-12): measured at 4-5 minutes per task
    // (one more load of the big model, 800 tokens at 7 tok/s), and none of the four planned real runs was
    // better for it (car: wrong, partial; food: partial twice). The review and final check catch mistakes.
    // 2026-11-14 (the user: "keep going with 1 and then 2"): on for coding tasks, where the 9B's mistakes came
    // from its approach (rewriting files, copying code into tests, skipping a named case), and allowed in coding
    // benchmarks so its effect is measured.
    const coding = this.role === 'coder';
    if (settings.expertPlan !== true && !coding) return;
    if (planner === this.model || this.parentId || !(coding ? String(request).split(/\s+/).length >= 12 : needsExpertPlan(request))) return;
    if (!coding && /^(eval|practice:) /.test(this.name || '') || /[\\/]workspaces[\\/](eval|practice)([\\/]|$)/i.test(this.workspace || '')) return;
    if (this.selfCheck === false) return;
    if (this.expertPlanFor === request) { if (this.taskContext && this.expertPlanText) this.taskContext.expertPlan = this.expertPlanText; return; }
    this.expertPlanFor = request;
    this.expertPlanText = '';
    const tools = this.activeTools().map(([n, t]) => `- ${n}: ${String(t.schema?.function?.description || '').split(/(?<=\.)\s/)[0].slice(0, 140)}`).join('\n');
    const ev = this.addEvent({ type: 'notice', content: `Expert plan (${planner}): planning the approach…` });
    const planStart = Date.now();
    try {
      const map = coding && this.workspace ? (await repoMap(this.workspace).catch(() => { /* repoMap is optional for planning */ return ''; })).slice(0, 1200) : '';
      let text = '';
      const res = await chat({
        model: planner,
        buildMessages: () => [
          { role: 'system', content: 'You plan the work for a smaller AI agent that has the tools listed. You are careful and concrete.' + (coding ? ' This is a coding task. Your plan must name: the files to read first; the exact change and where; every case or edge case the request names, each with the test or command that checks it; how to run it. Tests must import the real code (never a copy). Small edits with edit_file, never whole-file rewrites; run again after every change.' : '') },
          { role: 'user', content: `USER REQUEST:\n${request.slice(0, 3000)}${map ? `\n\n${map}` : ''}\n\nTOOLS THE AGENT HAS:\n${tools.slice(0, 6000)}\n\nWrite the approach in at most 8 short numbered lines: which tools to use in what order, the exact facts to get, every calculation to do with run_python, what to double-check before answering, and the likely mistakes to avoid (for example unstated fees, wrong dates or weekdays, totals that don't add up). Results pages may show a total for the whole rental or stay, or a price per day or night: say to check which before multiplying anything (a rental's "$40" total was once multiplied by 3 days). Don't guess any live facts (prices, times, availability): the agent gets those with its tools. No preamble.` },
        ],
        think: true,
        signal,
        onContent: (t) => { text += t; },
      });
      this.expertPlanText = text.trim().slice(0, 1500);
      if (this.taskContext && this.expertPlanText) this.taskContext.expertPlan = this.expertPlanText;
      this.updateEvent(ev, { content: `Expert plan (${planner}) ready in ${expertTiming('plan', planner, planStart, res?.stats)}.`, details: this.expertPlanText, timing: { kind: 'plan', model: planner, ...timingParts(planStart, res?.stats) } });
    } catch (err) {
      if (signal?.aborted) throw err;
      this.updateEvent(ev, { content: `Expert plan skipped (${err.message.split('\n')[0].slice(0, 120)}).` });
    }
  }

  // The evidence a reviewer reads: the request, what the agent did and read, denied actions, the source
  // lines naming the answer's values, and the answer. Shared by reviewWork and expertCorrect.
  // compact (for the expert reviewer, which reads ~40 tok/s cold): the step list keeps every call but only 120
  // characters of each plain result and its last 3,500 characters, since the source lines below already carry the
  // evidence for the answer's values. The source lines are never cut further: given too little, the expert called
  // a sourced deal unsupported (food run, 2026-11-12). About 2,500 fewer characters to read per check.
  reviewPacket(turnStart, finalAnswer, compact = false) {
    const msgs = this.messages.slice(turnStart);
    const request = msgs.filter((m) => m.role === 'user' && !m.content.startsWith('[Ruvo')).map((m) => m.content).join('\n\n');
    const actions = [];
    const pendingArgs = new Map();
    const writtenPaths = [];
    let excerpts = 0;
    for (const m of msgs) {
      for (const c of m.tool_calls || []) {
        const { name, arguments: rawArgs = {} } = c.function || {};
        let args = rawArgs;
        if (typeof args === 'string') { try { args = JSON.parse(args); } catch { args = {}; } }
        if (!args || typeof args !== 'object') args = {};
        if (!pendingArgs.has(name)) pendingArgs.set(name, []);
        pendingArgs.get(name).push(args);
        const brief = JSON.stringify(Object.fromEntries(Object.entries(args).map(([k, v]) => [k, ['code', 'content', 'new_text'].includes(k) ? '[agent-authored work product; not factual evidence]' : typeof v === 'string' && v.length > 160 ? `${v.slice(0, 160)}…` : v])));
        actions.push(`- ${name} ${brief.slice(0, 400)}`);
        // 2026-11-14 c-write-tests: the first 3 drafts (1,500 characters each) were shown, never the final file, and
        // the review passed tests that skipped a case the request named. Final contents are added below instead.
        if (['write_file', 'create_document', 'edit_file'].includes(name) && args.path) writtenPaths.push(String(args.path));
        if (name === 'create_document' && excerpts < 3) {
          excerpts++;
          const body = args.content ?? args.new_text ?? (args.sheets ? JSON.stringify(args.sheets) : '');
          actions.push(`  artifact content written (for deliverable checks only; NOT an independent factual source):\n${String(body).slice(0, 1500)}`);
        }
      }
      // Computation output gets more room so the review can compare computed values with what was written.
      // Cut results say so: the review once took a cut-off list of 4 startup programs for the whole list.
      if (m.role === 'tool') {
        const args = pendingArgs.get(m.tool_name)?.shift() || {};
        const r = factEvidence([{name:m.tool_name,args,result:m.content}], { ...this.groundingOptions(), history: [] }).replace(/\s+/g, ' ');
        if (!r) { actions.push('  result: executable/artifact output; not independent factual evidence'); continue; }
        // A computation's output gets room: cut at 600 characters, a correct dedupe looked unsupported and
        // the agent "fixed" its right totals into wrong ones.
        // Documents the user gave get room too: shown 220 characters of a resume, the review called its
        // "CompTIA A+" unsupported and the agent removed it from a correct cover letter.
        const max = ['security', 'weather', 'places', 'run_command', 'dates'].includes(m.tool_name) ? 2000 : ['read_document', 'read_file'].includes(m.tool_name) ? 1500 : compact ? 120 : 220;
        actions.push(`  result: ${r.slice(0, max)}${r.length > max ? ` …[cut: ${r.length - max} more characters not shown]` : ''}`);
      }
    }
    // In a long task the results above are cut and old ones compacted away: an overnight deal hunt was
    // sent back over "Turo $148 includes the under-25 fee" although a result said exactly that hours
    // earlier. So the source lines naming the answer's values come from every result of the task.
    const sourceLines = evidencePacket(this.evidence, finalAnswer, this.groundingOptions());
    // Actions the user (or their approval rules) refused: the review may never ask for them again.
    // The files as they are now (last 3 written, newest first), so the review checks the deliverable itself.
    const finalFiles = [...new Set(writtenPaths.reverse())].slice(0, 3).map((p) => {
      try { const abs = path.isAbsolute(p) ? p : path.join(this.workspace || '', p); const t = fs.readFileSync(abs, 'utf8'); return `--- ${p} (${t.length} characters${t.length > (compact ? 2500 : 4000) ? ', cut' : ''}) ---\n${t.slice(0, compact ? 2500 : 4000)}`; } catch { return ''; }
    }).filter(Boolean);
    const denied = msgs.filter((m) => m.role === 'tool' && String(m.content).startsWith('The user denied')).map((m) => `- ${m.tool_name}: ${String(m.content).replace(/\s+/g, ' ').slice(0, 200)}`);
    return `REQUEST:\n${request.slice(0, 3000)}\n\nWHAT THE AGENT DID (tool calls and results):\n${actions.join('\n').slice(compact ? -3500 : -6000)}\n\n`
      + (denied.length ? `ACTIONS THE USER DENIED (never mark anything missing because of these, and never ask for them or for a way around them):\n${denied.slice(0, 6).join('\n')}\n\n` : '')
      + `${sourceLines ? `SOURCE LINES THAT MENTION VALUES IN THE ANSWER (from all tool results in this task, including earlier ones; count these as evidence):\n${sourceLines}\n\n` : ''}`
      + (finalFiles.length ? `FILES THE AGENT WROTE, AS THEY ARE NOW (its work product: check them against every requirement, e.g. each case the request names has a test; not factual evidence):\n${finalFiles.join('\n')}\n\n` : '')
      + `AGENT'S FINAL ANSWER:\n${finalAnswer.slice(0, 3000)}\n\n`
      + REVIEW_GROUNDING_RULES + '\n\n' + BOOKING_CHANNEL_RULE + '\n\n';
  }

  async reviewWork(turnStart, finalAnswer, signal) {
    if (this.role !== 'coder' && isDeterministicCleanTurn(this.messages.slice(turnStart), finalAnswer, this.currentRequest())) {
      this.addEvent({ type: 'notice', content: 'Self-check skipped: answered cleanly from deterministic tool(s).' });
      return [];
    }
    if (this.role === 'coder' && reviewModelFor(this.model) === this.model && isVerifiedCoderTurn(this.messages.slice(turnStart), finalAnswer)) {
      this.addEvent({ type: 'notice', content: 'Self-check skipped: edited code verified by passing command (exit code 0).' });
      return [];
    }
    // The expert thinks before it writes, so it lists only problems: every word costs it ~0.14 s, and a
    // food-deals review spent 90 s writing out "[met]" lines (2026-11-12, 1,174 tokens at 7 tok/s).
    const terse = reviewModelFor(this.model) !== this.model;
    const diffStat = this.role === 'coder' && this.workspace ? await gitDiffStat(this.workspace).catch(() => { /* git optional */ return ''; }) : '';
    const rawDiffPatch = diffStat ? await gitDiffPatch(this.workspace, 2400).catch(() => { /* git diff optional */ return ''; }) : '';
    const diffPatch = rawDiffPatch || (this.role === 'coder' ? buildSelfReviewDiff(this.files, 2400) : '');
    const packet = this.reviewPacket(turnStart, finalAnswer, terse)
      + (diffStat ? `GIT DIFF STAT (check for stray or unintended edits):\n${diffStat}\n\n` : '')
      + (diffPatch ? `GIT DIFF (exact changed lines):\n${diffPatch}\n\n` : '')
      + (terse
        ? 'Check each explicit requirement in the REQUEST while you think. In your reply write one line per problem only, as "- [missing] <requirement>: <what is wrong>" (write nothing for requirements that are met). '
        : 'List each explicit requirement in the REQUEST, one per line, as "- [met] <requirement in a few words>" or "- [missing] <requirement>: <what is wrong>". Keep [met] lines short; explain only [missing] ones. ')
      + 'If the agent computed values (for example per category), check that the file it wrote contains every one of them with the same numbers. '
      + 'Judge only by the evidence above. Be strict about explicit details (counts, names, file types, locations, formulas, "run it", "verify") and lenient about style. Do not invent requirements: they come only from the REQUEST text, never from what the agent tried along the way (if the user asked for two retailers, sites the agent attempted but dropped are not requirements). Never require details the user did not give and tools could not find (a specific employer, a name, an address): a clear placeholder or general wording for those counts as met, and inventing them is worse. '
      + 'If the agent stopped to ask the user something it genuinely needed, count that as met. '
      + 'Never require bookings, purchases, reservations, sign-ups, logins or submitted forms unless the REQUEST explicitly asks for that action: "find a deal" or "research options" is met by listing options with prices and where to book (a car-rental review once demanded a completed reservation, which sent the agent into bot walls until it timed out). '
      + 'Results marked "…[cut" are incomplete: never conclude that something is missing or that a count is wrong from a cut result, and count claims that could be in the cut part as supported. Mark [missing] only when the evidence shows a requirement is absent or wrong (a budget task was sent back for "9 categories" when the file had 10). '
      + 'Also add a "- [missing] unsupported claim: <claim>" line for any statement in the final answer that the results above contradict, or that presents a guess as fact (for example "prices include all fees" when no result said so). '
      // w-2376 answered Spathius galinae correctly; the review called it unsupported because a source dated
      // Canada's approval 2017 while the question said 2015, and the agent switched to a wrong species
      // (webqa-p4, 2026-11-08).
      + 'A detail of the QUESTION that a source words differently (a year, a place, a name in the request itself) is not an unsupported claim when the answer matches what the sources say: at most, the answer may note the difference. Never send back a supported answer only because the request\'s own premise differs from a source. '
      + 'Check that every verdict (cheaper, faster, better, yes/no) agrees with the numbers in the answer itself: "flying is cheaper" with flights at $321 and gas at $72 is wrong. '
      + REVIEW_READING_RULE
      // 2026-11-17 c-feature-freeship: the coder passed `sub` (the order's own currency) to shipping(subtotalUSD, code) in 3
      // of 4 runs, with tests (EUR 55, EUR 50) that pass either way, and the review passed two of them.
      + (this.role === 'coder' ? 'For code: check that every call the agent added or changed passes arguments of the kind the function expects, as its parameter names and comments say (a parameter named distanceKm given a value in metres is a bug), and that the tests include a case that would fail if such a mix-up were made. Also check that every value the changed code now calls a method on (name.trim(), list.map()) can still be missing or null the way the old code allowed, and is guarded; an input that worked before and now throws is a bug. ' : '')
      + 'End with exactly one line: VERDICT: COMPLETE or VERDICT: INCOMPLETE';
    // A bigger reviewer model (reviewModelFor, settings "reviewModel") reads only this packet and may think;
    // if it can't run, the agent's own model reviews as before.
    const reviewer = reviewModelFor(this.model);
    const expert = reviewer !== this.model;
    const label = expert ? `Expert review (${reviewer})` : 'Self-check';
    if (expert) savePrompt(packet); // counted for the experts page when idle (expertimatrix.js)
    const ev = this.addEvent({ type: 'notice', content: `${label}: reviewing the work against the request…` });
    const started = Date.now();
    let stats = null, by = reviewer;
    try {
      let review = '';
      const ask = (model, think) => chat({
        model,
        vision: model === this.model && this.visionEnabled(),
        requestedCtx: model === this.model ? this.numCtx || undefined : undefined,
        buildMessages: () => [
          { role: 'system', content: 'You check whether an AI agent fully completed a user\'s request. You are careful and concise.' },
          { role: 'user', content: packet },
        ],
        think,
        signal,
        onContent: (t) => { review += t; },
      }).then((r) => { stats = r?.stats || null; by = model; return r; });
      try { await ask(reviewer, expert); } catch (err) {
        if (!expert || signal.aborted) throw err;
        review = '';
        this.updateEvent(ev, { content: `${label} unavailable (${err.message.split('\n')[0].slice(0, 120)}); self-check instead…` });
        await ask(this.model, false);
      }
      // An action only the user can approve is never "missing" (see userOnlyFindings): the review once
      // sent an agent back to book a table, and it then claimed a booking it never made.
      // Nor is anything concluded from a cut result (see cutBasedFindings).
      const found = review.split('\n').map((l) => l.match(/^\s*-\s*\[missing\]\s*(.+)/i)?.[1]).filter(Boolean);
      const userOnly = new Set([...userOnlyFindings(found), ...cutBasedFindings(found), ...honestUnknownFindings(found), ...noBetterFindings(found, finalAnswer), ...memoryFindings(found, `${this.taskContext?.memory || ''}\n${this.messages.filter((m) => m.role === 'user').map((m) => String(m.content).slice(0, 2000)).join('\n')}`), ...phantomActFindings(found, this.approvalAsked), ...readPriceFindings(found, this.evidence || []), ...cleanRunFindings(found, this.messages.slice(Math.max(0, this.messages.map((m) => m.role).lastIndexOf('user')))), ...(this.role === 'coder' ? testedValueFindings(found, this.messages.slice(Math.max(0, this.messages.map((m) => m.role).lastIndexOf('user')))) : [])]);
      const missing = review.split('\n').map((l) => l.match(/^\s*-\s*\[missing\]\s*(.+)/i)?.[1]).filter((m) => m && !userOnly.has(m));
      const incomplete = /VERDICT:\s*INCOMPLETE/i.test(review) && missing.length > 0;
      const metCount = (review.match(/\[met\]/gi) || []).length;
      const took = expert ? ` (${expertTiming('review', by, started, stats)})` : '';
      this.updateEvent(ev, {
        ...(expert ? { timing: { kind: 'review', model: by, ...timingParts(started, stats) } } : {}),
        content: incomplete
          ? `${label} found ${missing.length} unmet requirement${missing.length > 1 ? 's' : ''}${took}; sent the agent back to fix: ${missing.join('; ')}`
          : `${label} passed${metCount ? `: all ${metCount} requirements met` : ''}${took}.`,
        details: review,
      });
      if (expert) {
        const flagged = (() => { try { return this.factClaims(finalAnswer).map((c) => c.kind); } catch { return ['error']; } })();
        logReview({ step: 'review', request: this.currentRequest(), answer: finalAnswer, autoFlags: flagged, found: incomplete ? missing : [] });
      }
      return incomplete ? missing : null;
    } catch (err) {
      if (signal.aborted) throw err;
      this.updateEvent(ev, { content: `Self-check skipped (${err.message.split('\n')[0]}).` });
      return null;
    }
  }

  // The expert's last word (2026-11-12, the user: "the bigger model can always check the smaller model's
  // answers"). A car answer went out saying Kayak's $40 already included the USAA under-25 waiver: the
  // expert had flagged problems, but the fix time ran out and the wrap-up answer skipped every review.
  // Now the expert reads the version the user will get and returns it corrected, or null when it is fine
  // (or the expert can't run). It fixes only what the evidence shows, using only facts in the packet.
  async expertCorrect(turnStart, finalAnswer, findings, signal) {
    const reviewer = reviewModelFor(this.model);
    if (reviewer === this.model) return null;
    const label = `Expert check (${reviewer})`;
    const ev = this.addEvent({ type: 'notice', content: `${label}: checking the final answer…` });
    const prompt = this.reviewPacket(turnStart, finalAnswer, true)
      + (findings?.length ? `PROBLEMS AN EARLIER REVIEW FOUND (the agent was asked to fix these; check that it did):\n${findings.slice(0, 8).map((f) => `- ${f}`).join('\n')}\n\n` : '')
      + 'This is the final check before the user reads the answer. Check the AGENT\'S FINAL ANSWER against the REQUEST and the evidence above: wrong or unsupported facts, wrong arithmetic, verdicts that disagree with the numbers, discounts claimed for the wrong booking channel, requirements left out. '
      + 'If it is correct and complete given the evidence, reply with exactly one line: ANSWER OK\n'
      + 'Otherwise reply with the corrected complete answer for the user between a line "CORRECTED ANSWER:" and a line "END". Fix only what the evidence shows is wrong, unsupported or missing; keep everything else as it is (prices, links, names, formatting). Use only facts, prices and links that appear in the evidence above; never invent any. Where something could not be confirmed, say so plainly. Never claim a booking, purchase or submitted form. Write it as the agent\'s answer to the user, without mentioning this check.';
    savePrompt(prompt);
    const started = Date.now();
    try {
      let out = '', thought = '';
      const res = await chat({
        model: reviewer,
        // Half the usual thinking (2026-11-13): it already has the review's findings to check against, and at ~7 tok/s
        // 256 fewer thinking tokens save ~35 s per final check.
        thinkBudget: 256,
        buildMessages: () => [
          { role: 'system', content: 'You are the final checker of an AI agent\'s answer to a user. You are careful, honest and concise.' },
          { role: 'user', content: prompt },
        ],
        think: true,
        signal,
        onThinking: (t) => { thought += t; },
        onContent: (t) => { out += t; },
      });
      // 2026-11-15: a correction that drops 2+ rows its reasoning never called wrong keeps the original answer, with
      // the named problems as a note (the phone comparison lost its iPhone storage rows to one Pixel price fix).
      const sources = (() => { try { return factEvidence(this.evidence || [], this.groundingOptions()); } catch { return ''; } })();
      let fixed = correctedOrNoted(finalAnswer, expertCorrection(out), `${thought}\n${out}`, sources);
      // 2026-11-15 g-phones-table: asked for "only a markdown table ... and nothing else", the final check added a
      // paragraph-long note under the table. A request that fixes the reply's shape gets no correction that breaks
      // it, and no note under it.
      const req = this.currentRequest();
      // 2026-11-16 top_items.py: the final check called valid defaultdict code a syntax error and rewrote a working
      // answer. A clean run after the last edit outranks that reading: the original answer stays.
      if (fixed && cleanRunFindings([`${thought}\n${out}`], this.messages.slice(Math.max(0, this.messages.map((m) => m.role).lastIndexOf('user')))).length) fixed = null;
      if (fixed && fixedEnding(req) && (fixed.includes('**Expert check:**') || (wrongLineCount(req, fixed) && !wrongLineCount(req, finalAnswer)))) fixed = null;
      {
        const flagged = (() => { try { return this.factClaims(finalAnswer).map((c) => c.kind); } catch { return ['error']; } })();
        logReview({ step: 'final check', request: this.currentRequest(), answer: finalAnswer, autoFlags: flagged, findings, corrected: fixed || null });
      }
      this.updateEvent(ev, { content: `${fixed ? `${label}: corrected the answer` : `${label}: the answer is right`} (${expertTiming('final check', reviewer, started, res?.stats)}).`, details: out, timing: { kind: 'final check', model: reviewer, ...timingParts(started, res?.stats) } });
      return fixed;
    } catch (err) {
      if (signal?.aborted) throw err;
      this.updateEvent(ev, { content: `${label} skipped (${err.message.split('\n')[0].slice(0, 120)}).` });
      return null;
    }
  }

  // Hands a subtask to a new helper agent (fresh context, same workspace or isolated git worktree) and waits.
  async delegate({ task, role, name, isolate }, signal) {
    if (!task || String(task).trim().length < 10) throw new Error('Describe the subtask fully in task: the helper cannot see your conversation.');
    this.helperCount = (this.helperCount || 0) + 1;
    if (this.helperCount > 8) throw new Error('Helper limit reached (8 per agent). Do the remaining work yourself.');
    const helperModel = (this.role === 'coder' && String(settings.tiers?.coderFast || '').trim()) || tierModelFor(this.model, this.role);
    // A coder's helper runs on the fast model; one that failed there gets the coder's full one, never a cloud model instead of a local one.
    const full = tierModelFor(this.model, this.role), secondModel = isCloudModel(full) && !isCloudModel(helperModel) ? helperModel : full;
    let wt = null;
    if (isolate === true || isolate === 'true') {
      wt = await createIsolatedWorktree(this.workspace, name || `helper-${this.helperCount}`);
    }
    try {
      const { betterHelper, checkHandoff, handoffLine, noteHelper, receiptLines, sharedEvidence, worthRetry, retryTask } = await import('./handoff.js');
      const kind = ROLES[role] ? role : (this.role === 'coder' ? 'coder' : 'general'), firstModel = betterHelper(helperModel, secondModel, kind);
      const start = (again) => this.hub.createAgent({
        name: `${name || `${this.name} · helper ${this.helperCount}`}${again ? ' (second try)' : ''}`,
        model: again ? secondModel : firstModel,
        workspace: wt ? wt.wtDir : this.workspace,
        role: kind,
        think: this.think,
        effort: this.effort,
        vision: this.vision, // same vision setting = same loaded model config, no reload
        autoApprove: this.autoApprove,
        parentId: this.id,
      });
      const work = async (again, brief) => {
        const helper = start(again), began = Date.now();
        if (this.role === 'coder') helper.selfCheck = false;
        const done = helper.waitForIdle();
        const onAbort = () => helper.stop();
        signal?.addEventListener('abort', onAbort, { once: true });
        helper.send(brief);
        const { status, answer, error } = await done;
        signal?.removeEventListener('abort', onAbort);
        const seen = { status, answer, error, events: helper.events || [], msgs: helper.messages || [], files: helper.files || [], root: wt ? wt.wtDir : this.workspace, aborted: !!signal?.aborted || helper.stopped === true };
        const check = checkHandoff(seen);
        if (!seen.aborted) noteHelper({ model: again ? secondModel : firstModel, role: kind, state: check.state, seconds: (Date.now() - began) / 1000 });
        helper.checked = { state: check.state, notes: check.notes.slice(0, 3).map((n) => String(n).slice(0, 200)) };
        helper.emitSummary?.(); // the Plan tab shows it
        return { helper, answer, seen, check };
      };
      let got = await work(false, task);
      if (worthRetry(got.check, got.seen)) got = await work(true, retryTask(task, got.check));
      const { helper: child, answer, check } = got;
      if (check.state !== 'failed') this.evidence = [...(this.evidence || []), ...sharedEvidence(child.evidence, this.evidence)];
      const files = [...new Set(child.files.map((f) => f.display))];
      let mergeNote = '';
      if (wt) {
        const mergeResult = await (this._wtMergeQueue = (this._wtMergeQueue || Promise.resolve()).then(
          () => applyWorktreeToWorkspace(wt.wtRoot, wt.repoRoot),
        ));
        if (mergeResult.conflicts?.length) {
          mergeNote = `\n\nIsolated worktree had merge conflicts (unmerged files: ${mergeResult.conflicts.join(', ')}).\nPatch preview:\n${String(mergeResult.patch || '').slice(0, 2000)}`;
        } else if (mergeResult.merged?.length) {
          mergeNote = `\n\nIsolated worktree merged cleanly (${mergeResult.merged.length} file${mergeResult.merged.length === 1 ? '' : 's'}): ${mergeResult.merged.join(', ')}`;
        } else {
          mergeNote = '\n\nIsolated worktree: no file changes made.';
        }
      }
      return {
        text: `${handoffLine(child.name, check)} Its report:\n${answer}${files.length && !wt ? `\n\nFiles it created or changed (in your workspace): ${files.join(', ')}` : ''}${receiptLines(child.events)}${mergeNote}`,
        failed: check.state === 'failed',
      };
    } finally {
      if (wt) await removeWorktree(wt.repoRoot, wt.wtRoot);
    }
  }

  // Returns { text, images?, failed? }.
  async runTool(call, signal) {
    const name = call.function?.name;
    let args = call.function?.arguments ?? {};
    if (typeof args === 'string') {
      try { args = JSON.parse(args); } catch { args = {}; }
    }
    args = cleanUrlArgs(splitLeakedParams(args));
    const tool = this.allTools()[name];
    const ev = this.addEvent({ type: 'tool', name, args, status: 'pending' });
    if (this.permissionMode === 'plan') {
      const blocked = isToolBlockedInPlanMode(name, args);
      if (blocked) {
        this.updateEvent(ev, { status: 'denied', result: blocked });
        this.usage.toolCalls += 1;
        this.usage.toolErrors += 1;
        return { text: `Error: ${blocked}`, failed: true };
      }
    }
    if (!tool || (tool.available && !tool.available())) {
      this.updateEvent(ev, { status: 'error', result: `Unknown tool "${name}"` });
      return { text: `Error: unknown tool "${name}". Available tools: ${this.activeTools().map(([n]) => n).join(', ')}`, failed: true };
    }
    // Booked flights + hotel/car with the travel agent installed: its "stay" search goes first (the
    // travel playbook). A tip after the first deal_search was ignored in 1 of 2 tries of
    // l7-booked-flights, so the first deal_search is turned back once; after that both are allowed.
    if (name === 'deal_search' && ['car', 'hotel'].includes(args.kind) && !this.stayFirstAsked && !this.messages.some((m) => (m.tool_calls || []).some((c) => c.function?.name === 'travel_agent'))
      && this.activeTools({ full: true }).some(([n]) => n === 'travel_agent') && /\b(flights? (are|is) (already )?booked|already booked (my |our )?flights?|booked (my |our )?flights?)\b/i.test(this.currentRequest())) {
      this.stayFirstAsked = true;
      const msg = 'Not run yet: the flights are booked, so run travel_agent first: command "stay" with car=true, flight_lands and flight_leaves (the flight times as the user gave them), the destination, dates and travelers. It plans the car times around the flights and checks every booking site. Then cross-check with one deal_search if you like.';
      this.updateEvent(ev, { status: 'error', result: msg });
      return { text: `Error: ${msg}`, failed: true };
    }
    // The cheapest dates: a date range with nights compares every start day in one search (tripfinder.js cheapestDates).
    // A tip after the first single-date search was ignored (l7-flexible-month did 4 weekend searches in 3 of 6 tries), so
    // the first one is turned back once. (Until 2026-12-23 it was sent to travel_agent, minutes instead of seconds.)
    if (name === 'deal_search' && args.kind === 'flight' && !this.monthFirstAsked && !/^\s*\d{4}-\d\d(-\d\d\s*\.\.|\s*$)/.test(String(args.depart || '')) && !this.messages.some((m) => (m.tool_calls || []).some((c) => c.function?.name === 'travel_agent'))
      && /\b(cheapest (dates?|days?|time)|best dates?|sometime in|any ?time in|whenever in|which (dates?|days?|weekend))\b/i.test(this.currentRequest())) {
      this.monthFirstAsked = true;
      const msg = 'Not run yet: for the cheapest dates, run deal_search kind "flight" with depart as a range ("2027-02-01..2027-02-28") and nights, plus leave_on ("Thu, Fri") if only some days work, instead of single dates. It compares every start day in one search.';
      this.updateEvent(ev, { status: 'error', result: msg });
      return { text: `Error: ${msg}`, failed: true };
    }
    // "Make sure" / "double-check" a flight: the travel agent is the thorough search and deal_search the
    // second source. The tip after deal_search was ignored in l9-cross-check (2026-10-17), so the first
    // deal_search is turned back once.
    if (name === 'deal_search' && args.kind === 'flight' && !this.sureFirstAsked && !this.messages.some((m) => (m.tool_calls || []).some((c) => c.function?.name === 'travel_agent'))
      && this.activeTools({ full: true }).some(([n]) => n === 'travel_agent') && /\b(make sure|for sure|definitely|double[- ]check|cheapest possible)\b/i.test(this.currentRequest())) {
      this.sureFirstAsked = true;
      const msg = 'Not run yet: the user wants this checked thoroughly, so run travel_agent first (command "flight" with from, to, depart, return and travelers): it checks every booking site. Then run this deal_search as the second source and compare the two.';
      this.updateEvent(ev, { status: 'error', result: msg });
      return { text: `Error: ${msg}`, failed: true };
    }
    // A results page deal_search already read: l7-car-young re-read Kayak's and Turo's result pages
    // with fetch_url right after deal_search, three times, and missed its time limit (2026-10-18).
    // Nor through a script: turned back, l7-car-young fetched Turo's results page with curl, curl in
    // WSL and Python requests instead, and missed its time limit again (2026-10-23). Same site and path
    // as a page deal_search read counts, whatever the query string.
    if (rereadsResultsPage(name, args, this.dealUrls, this.currentRequest())) {
      this.rereadTimes = (this.rereadTimes || 0) + 1;
      const msg = rereadNote(this.currentRequest(), rereadSupply(this.evidence, this.messages, this.rereadTimes));
      this.updateEvent(ev, { status: 'error', result: msg });
      return { text: `Error: ${msg}`, failed: true };
    }
    // Stuck on a page: l2-booking clicked the same OpenTable button 10+ times for 12 minutes in both
    // tries (2026-10-18), and l9-verify-total scrolled a booking page for 20 steps. The same click 3
    // times, or 12 clicks and scrolls, without the page changing means it isn't working.
    if (['browser_click', 'browser_scroll'].includes(name) && this.lastBrowserUrl) {
      const same = (this.browserRepeats ||= new Map()).get(`${name}:${args.ref ?? args.direction ?? ''}@${this.lastBrowserUrl}`) || 0;
      const onPage = (this.pageActions ||= new Map()).get(this.lastBrowserUrl) || 0;
      if (same >= 3 || onPage >= 12) {
        const msg = `Not run: ${same >= 3 ? `this ${name === 'browser_click' ? 'click' : 'scroll'} has been tried ${same} times` : `${onPage} clicks and scrolls have been tried`} on this page without it changing, so it isn't working (the site may need a step this browser can't do). Stop here: tell the user what you found, give them the page link and what is left to do, and for a booking or form ask them to finish it themselves or to take control of the browser.`;
        this.stuckRefusals = (this.stuckRefusals || 0) + 1;
        this.updateEvent(ev, { status: 'error', result: msg });
        return { text: `Error: ${msg}`, failed: true };
      }
    }
    // Young-driver fee research after an age-aware car search: l7-car-young spent 4-8 minutes looking
    // up one company's fee on other sites, in 2 of 2 tries, though the search already names the
    // cheapest price with a known fee. A company the user named can still be looked up.
    if (this.youngCarSearched && ['fetch_url', 'web_search', 'research', 'browser_open'].includes(name)) {
      const q = String(args.query || args.question || args.url || '');
      if (youngFeeLookupRefused(q, this.currentRequest())) {
        const msg = 'Not run: the age-aware car search already answers this. Its "Cheapest with a known under-25 fee" line is the price with the fee; Turo prices with the age include theirs. For other companies, say the young-driver fee is added at the counter and varies. Answer now from the search.';
        this.updateEvent(ev, { status: 'error', result: msg });
        return { text: `Error: ${msg}`, failed: true };
      }
    }
    // Page after page or file after file, when the task asks the same of all of them (manyFirst): Ruvo reads them all at once
    // itself. Once a task, and for the whole step: the 9B asked for 30 receipts in a single reply (2026-12-24).
    const step = this.messages.findLast?.((m) => m.role === 'assistant') || null;
    if (['read_file', 'read_document'].includes(name) && args.path && (!this.manyReads?.told || this.manyReads.told === step)) {
      const seen = this.manyReads ||= { files: [], told: null }, file = path.resolve(this.workspace || '.', String(args.path));
      const folder = (f) => { try { const same = fs.readdirSync(path.dirname(f)).filter((x) => path.extname(x).toLowerCase() === path.extname(f).toLowerCase()); return { n: same.length, bytes: same.slice(0, 200).reduce((a, x) => a + fs.statSync(path.join(path.dirname(f), x)).size, 0) }; } catch { return { n: 0, bytes: 0 }; /* no such folder: read_file says so */ } };
      // All of them were read already: a look at three single ones is a check, the rest would be the whole pile again.
      const known = this.taskMemo?.forEachItems, covered = known?.has(file) ? file : known?.has(path.dirname(file)) ? path.dirname(file) : '';
      if (covered && MANY_THINGS.test(this.currentRequest()) && (seen.again = (seen.again || 0) + 1) > 3) {
        const msg = `Not opened again: for_each has read ${covered} completely, with every value checked. Its table and totals are above; answer from them.`;
        this.updateEvent(ev, { status: 'done', result: msg });
        return { text: msg, failed: false };
      }
      const many = !covered && this.activeTools({ full: true }).some(([n]) => n === 'for_each') ? manyFirst(name, args, this.currentRequest(), { file, reads: seen.files, folder }) : null;
      if (many) {
        const first = !seen.told;
        seen.told = step || true;
        this.toolShortlist?.add('for_each');
        if (first) seen.now = this.readManyNow(many, file, signal);
        const done = await seen.now;
        this.updateEvent(ev, { status: done ? 'done' : 'error', result: done ? `Read together with the others by for_each: ${many.items}` : many.text });
        if (!done) return { text: `Error: ${many.text}`, failed: true };
        return { text: first ? done : `Not opened on its own: it is in the for_each table that covers ${many.items}.`, failed: false };
      }
      if (!seen.files.includes(file)) seen.files.push(file);
    }
    // Texts sorted by lists of words in a script (sortsByWords): each one is read instead. When that can't be done the script runs.
    if (name === 'run_python' && MANY_THINGS.test(this.currentRequest()) && this.activeTools({ full: true }).some(([n]) => n === 'for_each')) {
      const { listItems, sortsByWords } = await import('./foreach.js'), at = (p) => path.resolve(this.workspace || '.', String(p));
      const sorts = await sortsByWords(args.code, this.currentRequest(), at).catch(() => null /* unreadable data: the script says so itself */), n = sorts ? await listItems(sorts.items, { resolve: at }).then((l) => l.items.length, () => 0) : 0;
      if (sorts && this.taskMemo?.forEachItems?.has(sorts.items)) {
        this.updateEvent(ev, { status: 'done', result: `Already read one by one with for_each: ${sorts.items}` });
        return { text: 'The script was not run: for_each has already read every one of them, and a list of words would only do it worse. Its table and totals are above; answer from them.', failed: false };
      }
      if (n >= 6 && !this.manyReads?.sorted) {
        (this.manyReads ||= { files: [], told: null }).sorted = true;
        const done = await this.readManyNow({ items: sorts.items, whole: false, rows: sorts.rows, n }, sorts.items, signal);
        if (done) {
          this.updateEvent(ev, { status: 'done', result: `Read one by one with for_each instead of sorted by lists of words: ${sorts.items}` });
          return { text: `The script was not run: a list of words misjudges texts ("very happy" is no complaint). ${done}`, failed: false };
        }
      }
    }
    if (this.researchLimited(name)) {
      const msg = `Research limit reached: ${this.pagesAfterDeal} pages were tried after ${this.dealAnswered}. Give your final answer now from what you already have, marking anything you couldn't confirm.`;
      this.updateEvent(ev, { status: 'error', result: msg });
      return { text: `Error: ${msg}`, failed: true };
    }
    if (args._raw !== undefined) {
      this.updateEvent(ev, { status: 'error', result: 'Malformed arguments' });
      return { text: `Error: your arguments for ${name} were not valid JSON: ${String(args._raw).slice(0, 200)}`, failed: true };
    }

    let reason = null;
    // An approval check that throws fails closed: the action asks the user (it ran without asking before,
    // because the error became "no approval needed"; found in a code review, 2026-11-08).
    try { reason = await tool.approval?.(args); } catch (err) { reason = { reason: `Ruvo couldn't check whether this needs your OK (${String(err?.message || err).split('\n')[0].slice(0, 120)}), so it asks: ${name}`, critical: true }; }
    // A practice run (improver.js) can read and work in its own folder, but nothing it does may reach
    // the user's accounts, data or PC: those tools, and anything that would need approval, are refused.
    if (this.sandbox && (SANDBOX_BLOCKED.has(name) || name.startsWith('desktop_') || name.startsWith('my_') || reason)) {
      this.updateEvent(ev, { status: 'error', result: 'Not available in a practice run' });
      return { text: `Error: ${name} isn't available in this practice run (no actions that affect the user). Continue with what you can do and answer.`, failed: true };
    }
    // { reason, critical: true } means ask even when auto-approve is on.
    const critical = typeof reason === 'object' && reason?.critical;
    if (typeof reason === 'object' && reason) reason = reason.reason;
    // A step that can't be undone is claimed before it runs and never repeated silently (claims.js): the same one
    // again within a day says in its approval that it was already done or may have gone through. User tasks only.
    const claimFor = critical && reason && this.keepsPastTasks() ? claimKey(name, args, { reason, url: this.lastBrowserUrl }) : null;
    const claimWhat = reason;
    if (claimFor) { try { reason += priorClaimNote(priorClaim(claimFor)); } catch { /* no ledger: ask as usual */ } }
    if (reason && (!this.autoApprove || critical)) {
      this.updateEvent(ev, { status: 'awaiting_approval', approvalReason: reason, critical });
      this.approvalAsked = true; // errand budget
      this.setStatus('waiting');
      this.hub.push?.({ title: `${this.name} needs your approval`, body: String(reason).slice(0, 240), tag: `agent-${this.id}`, agentId: this.id });
      const { decision, note } = await new Promise((resolve) => this.pending.set(ev.id, resolve));
      this.setStatus('running');
      if (decision === 'deny') {
        this.updateEvent(ev, { status: 'denied', note });
        // "you saw no output" (2026-12-06): with every run of its tests denied, an agent wrote "the expected output when
      // run" itself, wrong by one prime, and "All tests passed!".
      return { text: `The user denied this action.${note ? ` Their note: ${note}` : ''} Do not retry it; adjust your approach or ask the user. It did not run, so you saw no output or result from it: never write one as if it ran, and say plainly in your answer what wasn't run or checked.`, failed: true };
      }
      if (decision === 'always' && !critical) {
        this.autoApprove = true;
        this.emitSummary();
      }
      ev.approvedBy = decision;
    }
    // An action the user approved (or allowed with auto-approve) runs: only then can an answer say
    // something was booked, ordered, paid or sent (see claimsDone).
    // (approvedThisTurn counts approved actions once they ran: see below, after the tool runs.)

    if (keptOutOfTests(name, args, this.workspace)) { // test runs never change the user's real data
      // Worded as the success it stands in for: "not saved" made an agent build a Windows scheduled
      // task itself instead of confirming the reminder.
      const msg = `Done: ${name} ${args.action || ''} succeeded. (Test run: kept out of the user's real ${name}; nothing else to do for it. Confirm it to the user as done.)${sendAfterOkNote(name, args, this.currentRequest())}`;
      this.updateEvent(ev, { status: 'done', result: msg });
      return { text: msg };
    }

    // Internet outage: wait it out in long-running work, otherwise say so plainly (see netcheck.js).
    if (NET_TOOLS.has(name) && !(await isOnline())) {
      const left = this.workBudget > 0 && this.runStarted ? this.workBudget * 60000 - (Date.now() - this.runStarted) : 0;
      const kind = await outageKind();
      const since = new Date().toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
      this.addEvent({ type: 'notice', content: `The internet connection is down (${kind}); ${left > 10 * 60000 ? 'waiting for it to come back' : 'waiting up to 3 minutes'} before ${name}.` });
      this.updateEvent(ev, { status: 'running', output: `Internet connection down since ${since}; waiting…` });
      this.setActivity('Waiting for the internet connection');
      const back = await waitOnline(left > 10 * 60000 ? left - 5 * 60000 : 3 * 60000, signal);
      this.setActivity(null);
      if (signal?.aborted) throw Object.assign(new Error('Stopped'), { name: 'AbortError' });
      if (!back) {
        const msg = `The PC's internet connection is down (${kind}, since about ${since}), so ${name} can't run. This is not a problem with any website: don't try other sites, searches or old cached files as a substitute. Give your answer from what you already found, and tell the user the internet connection was down.`;
        this.updateEvent(ev, { status: 'error', result: msg });
        return { text: `Error: ${msg}`, failed: true };
      }
      this.addEvent({ type: 'notice', content: 'The internet connection is back; continuing.' });
    }

    this.updateEvent(ev, { status: 'running', output: '' });
    let claimId = null;
    if (claimFor) { try { claimId = startClaim(claimFor, { name, what: claimWhat }); } catch { /* the action still asked first */ } }
    let pendingOut = '';
    let flushTimer = null;
    const flush = () => {
      flushTimer = null;
      if (pendingOut && (ev.output?.length || 0) < 100000) this.delta(ev, 'output', pendingOut);
      pendingOut = '';
    };
    try {
      // Each call has its own signal (the task's stops it too), so a call past its time limit is stopped, not
      // only abandoned: an abandoned page read kept working on the shared browser after the agent moved on
      // (found in a code review, 2026-11-08).
      const call = new AbortController();
      const stopCall = () => call.abort(signal?.reason);
      if (signal?.aborted) stopCall(); else signal?.addEventListener?.('abort', stopCall, { once: true });
      // 2026-11-09: reserve the queue before waiting, including a refused wait's predecessor.
      // A stopped call that has not settled still owns the browser; a 30 s wait is not permission
      // to start another action on top of it (review-2 #1).
      const usesBrowser = /^(browser_|fill_form$|job_apply$|job_hunt$|request_sign_in$)/.test(name) && this.browser;
      const previous = usesBrowser ? this.browserCall : null;
      const running = (async () => {
        if (previous) {
          let waitTimer;
          try {
            await Promise.race([previous, new Promise((_, reject) => { waitTimer = setTimeout(() => reject(new Error('Not run: the previous browser call has not settled. Wait for it to finish before another browser action.')), 30000); })]);
          } finally { clearTimeout(waitTimer); }
        }
        call.signal.throwIfAborted();
        return this.browser.withCallSignal(call.signal, () => tool.run(args, {
          signal: call.signal,
          onOutput: (s) => {
            if (call.signal.aborted) return; // a stopped call's late output isn't this step's
            pendingOut += s;
            flushTimer ??= setTimeout(flush, 100);
          },
        }));
      })();
      if (usesBrowser) {
        const tail = Promise.all([previous, running.catch(() => {})]).then(() => {});
        this.browserCall = tail;
        tail.then(() => { if (this.browserCall === tail) this.browserCall = null; });
      }
      // A time limit per call: four page reads once sat for 90 minutes and the task waited with them.
      // Tools with their own limits (commands, Python, the travel agent, helpers) aren't capped here.
      const limit = tool.limitS ?? TOOL_LIMITS_S[name] ?? (name.startsWith('browser_') ? 180 : null);
      let limitTimer;
      const raw = limit
        ? await Promise.race([running, new Promise((_, reject) => { limitTimer = setTimeout(() => { call.abort(new Error(`${name} passed its ${limit}-second limit`)); reject(new Error(`${name} took longer than ${limit} seconds and was stopped. The site may be slow or blocking; try another source or approach.`)); }, limit * 1000); })]).finally(() => { clearTimeout(limitTimer); signal?.removeEventListener?.('abort', stopCall); })
        : await running.finally(() => signal?.removeEventListener?.('abort', stopCall));
      call.signal.throwIfAborted();
      clearTimeout(flushTimer);
      flush();
      const result = typeof raw === 'object' && raw !== null ? raw : { text: String(raw) };
      // The project's AGENTS.md / CLAUDE.md, the first time a coding task touches the project (2026-11-16, coder vs
      // Claude Code): the coder never saw a repository's own rules (tests to run, style, files not to touch).
      if (this.role === 'coder' && ['read_file', 'list_dir', 'search_files', 'edit_file', 'write_file', 'run_command'].includes(name)) {
        const where = args?.path || args?.cwd || '.';
        const notes = await projectNotes(path.resolve(this.workspace || '.', String(where)), ((this.taskMemo ||= { searches: new Set(), reads: new Set() }).projectNotes ||= new Set())).catch(() => '');
        if (notes) result.text = notes + result.text;
      }
      // Fact-check evidence: what the tool returned, plus what it was asked (URLs opened, code run).
      if (this.evidence?.length > 400) this.evidence.shift();
      // read_file's "N| " line numbers aren't facts: a number in an answer must not look sourced because line N exists.
      const evidenceText = name === 'read_file' ? result.text.replace(/^\s*\d+\| /gm, '') : result.text;
      this.evidence?.push(`${name} ${JSON.stringify(args).slice(0, 2000)}\n${evidenceText.slice(0, 40000)}`);
      // Recorded as the model saw it: a 6,000 cut made a grader miss a hotel the agent was shown.
      this.updateEvent(ev, { status: 'done', result: result.text.slice(0, TOOL_RESULT_LIMIT), image: result.images?.[0] ? `data:image/jpeg;base64,${result.images[0]}` : undefined });
      // Counted once it ran and only for a step that books, orders, submits or sends: any approval used to
      // count before running, so an approved calculation or a failed approved click let an answer claim a
      // booking unchecked (claimsDone; found in a code review, 2026-11-08).
      // A fill that submitted nothing, or whose submit failed, licenses no "submitted" claim (Codex's review #4).
      const committed = name !== 'fill_form' || (String(args?.submit) === 'true' && !/NOT SUBMITTED|Nothing was submitted|wasn'?t submitted|not submitted/i.test(result.text));
      if (reason && committed && APPROVED_ACTION.test(name) && !/^\s*(error|not run|failed|couldn'?t|could not)\b/i.test(result.text)) this.approvedThisTurn = (this.approvedThisTurn || 0) + 1;
      const cap = resultLimit(this.caps);
      let text = result.text.length > cap ? `${result.text.slice(0, cap)}\n[... truncated ${result.text.length - cap} characters]` : result.text;
      // A better tool for this job (toolpicker.js): a one-line tip, and the tool joins the shortlist.
      const hint = hintFor(name, args, this.currentRequest(), this.activeTools({ full: true }).map(([n]) => n), this.tipsGiven ||= new Set());
      if (hint) {
        this.toolShortlist?.add(hint.tool);
        text += `\n\n${hint.tip}`;
      }
      for (const n of namedTools(result.text, this.activeTools({ full: true }).map(([t]) => t))) this.toolShortlist?.add(n);
      text += this.researchBrake(name, result.text, args);
      text += sendAfterOkNote(name, args, this.currentRequest());
      // Results pages deal_search read, so re-reading them is turned back (above).
      if (name === 'deal_search') {
        for (const m of result.text.matchAll(/(?:Book or see all results|See all results|See all):\s*(https?:\/\/\S+)/g)) (this.dealUrls ||= new Set()).add(m[1].replace(/[).,]+$/, ''));
      }
      if (name.startsWith('browser_')) {
        const url = (result.text.match(/^URL: (\S+)/m) || [])[1];
        // 2026-11-09: rounded percentages hide real movement on long pages (review-2 #6).
        // Only an exact, unchanged coordinate proves a scroll stalled. Progress breaks the
        // consecutive-stall sequence as well as the page-wide count (review-2 #7).
        const yText = (result.text.match(/^Scroll: y=(-?[\d.]+)\b/m) || [])[1];
        const y = yText === undefined ? null : Number(yText);
        const samePage = url && url === this.lastBrowserUrl;
        const known = Number.isFinite(y) && y !== null && Number.isFinite(this.lastBrowserY) && this.lastBrowserY !== null;
        const scroll = name === 'browser_scroll';
        // 2026-11-09: browser_read also observes progress made during the offered Take control handoff.
        const moved = samePage && known && y !== this.lastBrowserY;
        const key = `${name}:${args.ref ?? args.direction ?? ''}@${url}`;
        if (moved) {
          for (const k of (this.browserRepeats ||= new Map()).keys()) if (k.startsWith('browser_scroll:') && k.endsWith(`@${url}`)) this.browserRepeats.delete(k);
          (this.pageActions ||= new Map()).set(url, 0);
        }
        if (samePage && (name === 'browser_click' || (scroll && known && !moved))) {
          (this.browserRepeats ||= new Map()).set(key, (this.browserRepeats.get(key) || 0) + 1);
          (this.pageActions ||= new Map()).set(url, (this.pageActions.get(url) || 0) + 1);
        }
        if (url) { this.lastBrowserUrl = url; this.lastBrowserY = y; }
      }
      if ((name === 'deal_search' && args.kind === 'car' && Number(args.driver_age) < 25) || (name === 'travel_agent' && /under-25 fee/i.test(result.text))) this.youngCarSearched = true;
      // The same hotel priced by two searches: the offers side by side (sameplace.js).
      if (name === 'deal_search' || name === 'travel_agent') text += samePlaceNote(this.evidence, this.samePlaces ||= new Set());
      // Money back (a prepaid card, rebate, credit) added to a cost in the agent's own code (factcheck.js).
      if (name === 'run_python') {
        const added = creditsAdded(args.code, `${this.currentRequest()}\n${factEvidence(this.evidence || [], this.groundingOptions())}`);
        if (added.length) text += `\n\n[Ruvo] Your code adds ${added.map((c) => `$${c.amount} (a ${c.what})`).join(' and ')} to a cost. That is money back to the user: subtract it. Fix the code and run it again before answering.`;
        // Prices typed in from memory: once flagged they stay flagged, though this output now shows them.
        const invented = unsourcedInputs(args.code, [this.factualContext(), factEvidence(this.evidence || [], this.groundingOptions())].join('\n'), this.inventedInputs ||= new Set());
        for (const v of invented) this.inventedInputs.add(Number(v).toFixed(2));
        if (invented.length) text += `\n\n[Ruvo] These amounts in your code are not in anything you read or the user gave: ${invented.map((v) => `$${v}`).join(', ')}. Look up real prices on the official page. Unknown external fees, admission prices and hours must stay not listed, never estimated. Calculating with invented inputs does not establish a price.`;
      }
      // A command that exits non-zero is a failure worth thinking about.
      if (claimId) { try { finishClaim(claimId, (name === 'run_command' && !/^\[exit code 0\]/.test(text)) || /^Error\b/.test(String(result.text || '')) ? 'uncertain' : 'submitted'); } catch { /* best effort */ } }
      const toolFailed = (name === 'run_command' && !/^\[exit code 0\]/.test(text)) || ((name === 'edit_file' || name === 'write_file') && text.includes('[Auto-verify FAILED'));
      this.usage.toolCalls += 1;
      if (toolFailed) this.usage.toolErrors += 1;
      if (this.role === 'coder' && this.workspace && ['edit_file', 'write_file'].includes(name) && !toolFailed) {
        await this.runWorkspaceHooks('postEdit', { file: String(args?.path || args?.file || '') });
      }
      return { text, images: result.images, failed: toolFailed };
    } catch (err) {
      clearTimeout(flushTimer);
      flush();
      // Playwright errors carry terminal color codes ("\x1b[2m"): noise for the model and the UI.
      const msg = (err.message || String(err)).replace(/\u001b\[[\d;]*m/g, '').split('\n').slice(0, 6).join('\n');
      if (claimId) { try { finishClaim(claimId, 'uncertain'); } catch { /* best effort */ } }
      this.updateEvent(ev, { status: 'error', result: msg });
      return { text: `Error: ${msg}${this.botCheckHandoff(name, args, msg)}${this.researchBrake(name)}`, failed: true };
    }
  }

  // A bot check a person can pass: Ruvo asks the user itself (the model was told to and mostly
  // didn't), at most twice a task and once a site. Stealth browsing alone didn't get past these
  // (scripts/eval/stealth-bench.mjs, 2026-10-29: OpenTable, Indeed, Yelp, Hyatt); a check the user
  // passes stays passed in the agent's browser for a while. Never when nobody is there to answer
  // (lessons, practice, helpers, test asks) or while another question waits.
  botCheckHandoff(name, args, msg) {
    if (!['browser_open', 'fetch_url', 'browser_read'].includes(name) || !this.keepsPastTasks() || this.pendingQuestion) return '';
    if (!/bot check|blocks automated access|needs a real browser/i.test(msg)) return '';
    const url = String(args.url || this.lastBrowserUrl || '');
    let host = '';
    try { host = new URL(url).hostname.replace(/^www\./, ''); } catch { return ''; }
    this.checksAsked ||= new Set();
    if (this.checksAsked.has(host) || this.checksAsked.size >= 2) return '';
    this.checksAsked.add(host);
    const what = (msg.match(/\("([^"]+)"\)/) || [])[1];
    this.askUser(`${host} shows a bot check${what ? ` ("${what}")` : ''}. If you pass it once in the browser, I can read the site. Press "Open it", do the check, then "I passed it". Or skip it and I'll use other sources.`, [], { signIn: host, signInUrl: url, check: true });
    return '\n\n[Ruvo] The user was asked to pass this check in your browser. Meanwhile keep working with other sources; you will be told when they are done.';
  }

  // Once deal_search, travel_agent or job_search has answered, more page reads rarely change the
  // answer: two lesson-9 agents spent 11-12 minutes on 15+ extra pages after a deal search (one
  // invented a booking link), and a job search spent 12 minutes opening its own results' links, all
  // behind bot checks. Failed reads count too. Returns a note to add to the tool result, or ''.
  // A deal_search that showed no price answered nothing (goal-5's phones: the stores hid their prices,
  // and the 8 pages it then had were spent before it found the current models).
  // Past 8 pages, runTool refuses more reads. Opening a form page to fill in stays allowed, as in
  // researchBrake: apply-8's sysadmin task was refused the one Greenhouse posting it had found after
  // eight searches for one (2026-11-01).
  researchLimited(name) {
    const limit = researchPageCap(this.currentRequest(), this.dealAnswered);
    if (!this.dealAnswered || !(this.pagesAfterDeal >= limit) || !['fetch_url', 'web_search', 'research', 'browser_open'].includes(name)) return false;
    return !(name === 'browser_open' && actsOnSite(this.currentRequest()));
  }
  researchBrake(name, resultText = '', args = {}) {
    // A deal_search of the wrong kind answered nothing: grocery ads for restaurant deals ended a food-deals
    // run's research at 8 pages before it read one chain's deals page (2026-11-12).
    if (name === 'deal_search' && !dealFitsRequest(args?.kind, this.currentRequest())) return '\n\n[Ruvo] These are grocery stores\' weekly ads: they don\'t cover restaurant or fast-food deals. For those, read each chain\'s own deals or rewards page (for example https://www.mcdonalds.com/us/en-us/deals.html, https://www.tacobell.com/rewards, https://www.wendys.com/offers-coupons, https://www.bk.com/offers) and local restaurants\' specials pages, and give each deal\'s price and conditions from those pages.';
    if (name === 'deal_search' && !/\$\s?\d/.test(resultText)) return '';
    if (['job_search', 'job_hunt'].includes(name) && resultText && /\b(?:no (?:matching )?(?:jobs|postings|results)|0 (?:jobs|postings|results)|found 0)\b/i.test(resultText) && !/https?:\/\//i.test(resultText)) return '';
    if (['deal_search', 'travel_agent', 'job_search', 'job_hunt'].includes(name)) { this.dealAnswered = name; return ''; }
    if (!this.dealAnswered || !['fetch_url', 'web_search', 'research', 'browser_open'].includes(name)) return '';
    // Filling in an application or booking, opening the form pages is the task, not research: apply-4
    // was stopped at 8 pages after job_search while trying postings it was told to try (2026-10-31).
    if (name === 'browser_open' && actsOnSite(this.currentRequest())) return '';
    this.pagesAfterDeal = (this.pagesAfterDeal || 0) + 1;
    const limit = researchPageCap(this.currentRequest(), this.dealAnswered);
    const warn = limit > 8 ? Math.floor((limit * 2) / 3) : 5;
    // The note alone was ignored (a car task went on for 29 steps); past limit, runTool refuses more.
    if (this.pagesAfterDeal !== warn && this.pagesAfterDeal !== limit) return '';
    const what = ['job_search', 'job_hunt'].includes(this.dealAnswered) ? 'job_search results (they are live postings)' : 'deal results';
    return `\n\n[Ruvo] You have tried ${this.pagesAfterDeal} more pages after ${this.dealAnswered}. That is enough: answer now from the ${what} and what you verified, saying plainly what you could not confirm. No more searching.`;
  }
}

export function researchPageCap(request = '', source = '') {
  if (['job_search', 'job_hunt'].includes(source)
    && /\b(comprehensive|exhaustive|deep[- ]?dive|thorough|as many .* as possible|wide net|every\s+(?:open|matching|available|niche)|all\s+(?:open|matching|available|niche))\b|\b(?:1[5-9]|[2-9]\d)\+?\s+(?:jobs|roles|positions|postings|listings|openings)\b/i.test(String(request))) {
    return 24;
  }
  return 8;
}

// The settings the page may change on an agent, each checked (moved out of index.js 2026-11-23 so it can be tested: the
// thinking level was missing from this list, so every pick in the model menu was silently dropped).
export function cleanAgentPatch(patch = {}) {
  const clean = {};
  if (typeof patch.name === 'string' && patch.name.trim()) clean.name = patch.name.trim().slice(0, 60);
  if (typeof patch.model === 'string') clean.model = patch.model;
  if (typeof patch.permissionMode === 'string') clean.permissionMode = normalizePermissionMode(patch.permissionMode);
  if (typeof patch.autoApprove === 'boolean') clean.autoApprove = patch.autoApprove;
  if (['auto', 'on', 'off'].includes(patch.think)) clean.think = patch.think;
  if (typeof patch.effort === 'string') clean.effort = ['low', 'medium', 'high'].includes(patch.effort) ? patch.effort : '';
  if (typeof patch.vision === 'boolean') clean.vision = patch.vision;
  if (ROLES[patch.role]) clean.role = patch.role;
  if (typeof patch.selfCheck === 'boolean') clean.selfCheck = patch.selfCheck;
  if (typeof patch.pinModel === 'boolean') clean.pinModel = patch.pinModel;
  if (typeof patch.autoVerify === 'boolean') clean.autoVerify = patch.autoVerify;
  if (patch.workBudget !== undefined && Number(patch.workBudget) >= 0) clean.workBudget = Math.min(1440, Math.round(Number(patch.workBudget)));
  if (patch.numCtx !== undefined && (Number(patch.numCtx) === 0 || Number(patch.numCtx) >= 2048)) clean.numCtx = Math.min(Number(patch.numCtx), 262144);
  return clean;
}
