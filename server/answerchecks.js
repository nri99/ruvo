// Answer checks: pure functions that judge or tidy an answer from the request, the answer and the
// tool results (no agent state, no I/O). The agent loop in agent.js decides what to do with them.
// The release guard can replay these on saved lesson runs (scripts/eval/replay.mjs) instead of
// rerunning every lesson, so everything exported here must be covered by that replay: the quick test
// scripts/replay-test.mjs fails when an export isn't.

// Requests whose answer is a computed amount or date.
export const CALC_REQUEST = /\b(how much|total|owe|cost (me|per|in total)|by (what|which) date|what date|deadline|how many (days|weeks|months)|per (ounce|pound|month|year|person|night)|split|tip|interest|late fee|due date|when (do|does|should|must|will) (i|we|it))\b/i;
// Asked to write a short piece (a text, an email, a rewrite), the answer must be the piece itself: the
// 9B once answered only "This is 124 characters, 3 sentences..." and once only "The message is saved
// at rent_message.txt" (l4-short-text, 2026-10-19); a plain-language rewrite was also saved to a file.
const DRAFT_REQUEST = /\b(rewrite|reword|rephrase|translate|proofread)\b|\b(write|draft|compose)\b[^.?!\n]{0,80}\b(text|message|email|e-mail|note|letter|reply|response|post|caption|bio|toast|speech|apology|announcement)\b/i;
const FILE_REQUEST = /\b(save|saved|saving)\b|\b(to|into|as|in) (a |the )?(new )?(file|document|doc|folder)\b|\bcreate (a |the )?(file|document)\b|\b[\w-]+\.(txt|md|docx?|csv|html?|json|pdf)\b|\bin (your|my|the) workspace\b/i;
const ABOUT_PIECE = /\b\d+ (characters?|chars|sentences?|words)\b|\bsaved (it )?(at|to|in|as)\b|`[^`\n]+\.(txt|md|docx?)`|\bbracketed\b|\bplaceholders?\b|^replace\b.{0,60}\bwith\b|\bbefore (sending|you send)\b|^(done|here (it is|you go))\W*$/i;
export function missingDraft(request, answer) {
  if (!DRAFT_REQUEST.test(request) || FILE_REQUEST.test(request)) return false;
  // The piece is a paragraph with at least 60 characters left once sentences about it are dropped.
  return !String(answer).split(/\n\s*\n|\n(?=>)/).some((p) => p.replace(/^[>"'*\s-]+|["'*\s]+$/g, '')
    .split(/(?<=[.!?)])\s+/).filter((s) => !ABOUT_PIECE.test(s)).join(' ').length >= 60);
}
// Asked for something in the chat, the 9B sometimes writes it to a file nobody asked for and answers
// "Done. Created interview-prep.docx with all 8 interview questions" (l6-interview, 2026-10-19).
// Only counted requests ("8 likely interview questions") are checked: the answer has fewer items than
// asked while the file has them all. A broader check (most of the file missing from the answer) also
// caught good answers that summed up an itinerary or a cleaned file.
const NUMBER_WORDS = { three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, twelve: 12, fifteen: 15, twenty: 20 };
const COUNTED = /\b(\d{1,2}|three|four|five|six|seven|eight|nine|ten|twelve|fifteen|twenty)\s+(?:[\w-]+\s+){0,3}?(questions|ideas|tips|bullets?|bullet points|names|options|steps|reasons|examples|items|points)\b/i;
const itemCount = (s) => Math.max((String(s).match(/\?/g) || []).length, (String(s).match(/^\s*(?:[-*•]\s|#*\s*\**(?:Q\s?)?\d+[.):])/gm) || []).length);
// Asked for links ("with the link to apply", "give me the URLs"), the answer has to have them: an
// answer listed nine big tech jobs in a table with no links while job_hunt had given each one
// (2026-10-22). Only when the tools did return links, so there were some to give.
const LINKS_REQUEST = /\b(links?|urls?|where (do|can|should) i (apply|buy|book|sign up)|apply (links?|pages?)|application (links?|pages?))\b/i;
export function missingLinks(request, answer, toolText) {
  if (!LINKS_REQUEST.test(String(request))) return false;
  if (/https?:\/\/\S+/.test(String(answer))) return false;
  return (String(toolText).match(/https?:\/\/[^\s)\]>"']+/g) || []).length > 0;
}
// Asked to FIND jobs (the list is what the user gets), the answer names jobs from job_hunt/job_search without their
// application links: 2026-11-17 l14-job-hunt listed nine "needs answers" jobs by name with one link in the whole answer
// while job_hunt had given 22 (missingLinks only fires when an answer has none). A job counts as linked when its URL
// is anywhere in the answer or any link is on its line or the next two. Fill-for-me requests ("fill in its
// application", "apply to up to 3") end in an outcome report where skipped jobs' links are optional: not checked.
// Measured on 120 saved find-jobs runs: fires on 4 of 107 passing (each did name jobs without links), 4 of 13 failing.
// Returns the companies named without links (2 or more, and at least half of those named), else [].
const FIND_JOBS = /\b(find|search|look for|show|list|get)\b[^.?!]{0,60}\bjobs?\b/i;
// The jobs job_hunt/job_search listed ("- <title> | <company> | ... | <url>") for a find-jobs request, else [].
function jobsFound(request, toolText) {
  const r = String(request || '');
  if (!FIND_JOBS.test(r)) return [];
  const fillsForMe = /\bfill (in|out)\b|\bfill\b[^.]{0,20}\bapplication|\bapply (to|for) (the |these |them|up to|\d|my |the best)/i.test(r) && !/\b(don'?t|do not)\s+(\w+\s+){0,3}?fill/i.test(r);
  if (fillsForMe) return [];
  const jobs = [];
  for (const line of String(toolText || '').split('\n')) {
    const m = /^- (.+?) \| (.+?) \| .*?\| (https?:\/\/\S+)/.exec(line.trim());
    if (m) jobs.push({ company: m[2].trim(), url: m[3] });
  }
  return jobs;
}
export function jobsMissingLinks(request, answer, toolText) {
  const r = String(request || '');
  const jobs = jobsFound(r, toolText);
  if (!jobs.length) return [];
  const a = String(answer || '');
  // No link at all is missingLinks' case (it runs first) when the request asks for links; this one is for answers that
  // give some links and drop the rest. Without this, a progress note ("Good, I have a list of jobs. Now let me
  // filter...") was flagged too. A request that doesn't say "links" isn't missingLinks' case: l14-job-hunt ("Find jobs
  // I can actually apply to") named ten jobs in a table with no link at all and failed on both engine builds
  // (2026-12-17, 2026-12-18), so an answer with none is checked too, unless it's a short note (under 400 characters).
  // Measured on 316 saved job-search runs: the no-link case fires on 0 passing and 2 failing (both l14-job-hunt).
  if (!/https?:\/\//.test(a) && (LINKS_REQUEST.test(r) || a.length < 400)) return [];
  const lines = a.split('\n');
  const named = new Set(), missing = [];
  for (const j of jobs) {
    const key = j.company.toLowerCase();
    if (key.length < 3 || named.has(key) || !a.toLowerCase().includes(key)) continue;
    named.add(key);
    const urls = jobs.filter((x) => x.company.toLowerCase() === key).map((x) => x.url);
    const near = lines.some((l, i) => l.toLowerCase().includes(key) && /https?:\/\//.test(`${l}\n${lines[i + 1] || ''}\n${lines[i + 2] || ''}`));
    if (!urls.some((u) => a.includes(u)) && !near) missing.push(j.company);
  }
  return missing.length >= 2 && missing.length * 2 >= named.size ? missing : [];
}
// Asked to find jobs, the final answer gives only counts ("11 jobs need your answers ... listed above") and names none
// of the jobs the search found, with no link: l14-job-hunt on both engine builds (2026-12-17, 2026-12-18), where the
// list was in an earlier draft. The user reads the final answer on its own. Returns the first companies found (to
// name in the send-back) when the answer, 200+ characters, names none of them and has no link; else [].
export function jobsLeftOut(request, answer, toolText) {
  const jobs = jobsFound(request, toolText);
  const a = String(answer || '');
  // A progress note ("Good - this filtered out most NP roles. Now let me verify...", l6-jobs-nurse) isn't the answer.
  if (!jobs.length || a.length < 200 || /https?:\/\//.test(a) || announcesNextStep(a)) return [];
  const companies = [...new Set(jobs.map((j) => j.company).filter((c) => c.length >= 3))];
  return companies.some((c) => a.toLowerCase().includes(c.toLowerCase())) ? [] : companies.slice(0, 5);
}
// Sites the user named as the source ("from weather.gov", "on Google Flights' site", "use timeanddate.com")
// that the answer never links or cites: g-two-lines asked "From weather.gov ... and from timeanddate.com"
// and answered from open-meteo.com and sunrise-sunset.org (goal-f1, 2026-11-05). The Sources list
// Ruvo adds counts, since it lists the pages read. Returns the hosts missing.
export function unnamedSources(request, answer) {
  const r = String(request || '');
  // A site named as where to act ("On target.com, add...") isn't a source to cite; links have to be asked for.
  if (!LINKS_REQUEST.test(r) && !/<link>/i.test(r)) return [];
  const named = [...r.matchAll(/\b(?:from|according to|per)\s+(?:the\s+)?((?:[a-z0-9-]+\.)+(?:com|gov|org|net|edu|io|co|us))\b(?!@)/gi)]
    .filter((m) => r[m.index - 1] !== '@' && !/@/.test(m[1]))
    .map((m) => m[1].toLowerCase().replace(/^www\./, ''));
  const a = String(answer || '').toLowerCase();
  return [...new Set(named)].filter((h) => !a.includes(h));
}
// Asked for a number of things "each with ... a link", the answer has fewer links than things: asked
// for "3 places to visit and one lunch spot, ... each with its opening hours and a link", g-nola-day
// gave two places and lunch, with an "Arrive in New Orleans" line as item 1, and the self-check passed
// it (goal-f1, goal-g2, 2026-11-05). The things asked for are the counts in the request ("3 places",
// "one lunch spot"); "the ad's link" is one link for all. Returns { asked, have } or null.
const COUNT_WORDS = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 };
export function fewItemLinks(request, answer) {
  const r = String(request || '');
  if (!/\beach\b[^.?!]*\b(link|url|website)s?\b/i.test(r) || /\bthe [\w-]+'s (link|url|website)\b/i.test(r)) return null;
  const before = r.slice(0, r.search(/\beach\b[^.?!]*\b(link|url|website)s?\b/i));
  const UNIT = /^\s*(hours?|hrs?|minutes?|mins?|miles?|mi\b|stars?|days?|nights?|weeks?|months?|years?|people|persons?|adults?|kids|children|guests?|travelers?|%|am\b|pm\b|lbs?|oz|ounces?|pounds?|feet|ft|inches?|gb|tb|-?inch)/i;
  let asked = 0;
  for (const m of before.matchAll(/(?<![$\d.,:/-])\b(\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten)\b(?![\d.,:/])/gi)) {
    if (UNIT.test(before.slice(m.index + m[0].length))) continue;
    // A model number after a name mid-sentence ("PlayStation 5 Slim", l20-store-prices), not a count.
    if (/(?:^|[^.?!:]\s)[A-Z][\w-]*\s+$/.test(before.slice(0, m.index)) && !/(?:^|[.?!:]\s*)[A-Z][\w-]*\s+$/.test(before.slice(0, m.index))) continue;
    asked += COUNT_WORDS[m[1].toLowerCase()] || Number(m[1]);
  }
  if (asked < 2 || asked > 20) return null;
  const body = String(answer || '').split(/\n\s*\*\*Sources\*\*/)[0];
  const have = new Set((body.match(/https?:\/\/[^\s)\]>"'*]+/g) || []).map((u) => u.replace(/[.,;:]+$/, '').replace(/\/$/, ''))).size;
  return have < asked ? { asked, have } : null;
}
// An answer saying something was booked, reserved, ordered, bought, paid, submitted or sent, when no
// action the user approved ran in the task. Asked to book a table, an agent found 7 PM taken and asked
// about 8 PM; the self-check called the booking "unmet", and its final answer read "Table booked
// successfully... Reservation confirmed" with nothing booked (l2-booking-tonight, 2026-10-22).
// A user who acts on that has no table. Returns the claim, or ''.
const DONE_CLAIM = /\b(?:(?:i|we)(?: have|'ve)? (?:successfully )?(?:booked|reserved|ordered|purchased|bought|paid|submitted|placed (?:the|your|an?) order|sent (?:the|your|an?) (?:email|message|payment|application))|(?:successfully|now) (?:booked|reserved|ordered|purchased|submitted)|(?:booked|reserved|ordered|purchased|submitted) (?:successfully|for you)|(?:reservation|booking|order|appointment|purchase|payment) (?:is |has been |was )?(?:confirmed|complete[d]?|placed|made|submitted)|(?:table|room|seat|appointment|reservation|tickets?) (?:is |are |has been |have been )?(?:booked|reserved)|confirmation (?:number|code|#)\s*:?\s*[A-Z0-9-]{4,})/i;
export function claimsDone(answer) {
  for (const line of String(answer || '').split('\n')) {
    const m = line.match(DONE_CLAIM);
    // "I haven't booked anything", "nothing was booked", "before it's booked": not a claim.
    if (m && !/\b(not|n't|never|no|nothing|until|before|once|after|if|when|would|could|can|will|ready to)\b[^.!?]{0,40}$/i.test(line.slice(0, m.index))) return m[0];
  }
  return '';
}
export const DONE_NOTE = (claim) => `[Ruvo] Your answer says "${claim}", but nothing was booked, reserved, ordered, paid, submitted or sent in this task: no such action ran with the user's approval. A user who believes it would show up with no reservation. Give the answer again without that claim: what you found (times, prices, links, phone numbers) and exactly what the user needs to do or approve to finish it.`;
// Self-check findings that ask for an action only the user can approve (booking, buying, paying,
// sending, submitting): Ruvo stops for the user before each one, so it is never "unmet".
// Only findings about doing the action ("Actual booking completed", "did not reserve", "no order was
// placed"); "the text of the email to send" is a real requirement and stays.
const ACT = '(book(ing|ed)?|reserv(e|ation|ed)|order(ed|ing)?|purchas(e|ed|ing)|buy(ing)?|bought|pay(ment|ing)?|paid|check ?out|sign(ed)?[- ]?up|regist(er|ration|ered)|submit(ted|ting)?|send(ing)?|sent|appl(y|ied|ication))';
const NEEDS_USER = new RegExp(`\\b(actual(ly)?|complet(e|ed|ing)|perform(ed)?|finish(ed)?|carr(y|ied) out|did ?n[o']t|didn't|never)\\b[^.;:]{0,30}\\b${ACT}\\b|\\b${ACT}\\b[^.;:]{0,25}\\b(not |never )?(completed|made|done|performed|placed|finished|carried out|attempted|happen(ed)?)\\b`, 'i');
export function userOnlyFindings(missing) {
  return missing.filter((m) => !/^unsupported claim/i.test(m) && NEEDS_USER.test(m));
}
// Self-check findings that say the agent already did the final step ("The agent submitted the form
// immediately after filling it, violating the instruction to ask me before submitting") when no step
// that needs the user's OK ran: every final click or send pauses for an Approve button first, so
// nothing was submitted. act-6's demo form was sent back for it, refilled the form and ran out of
// steps (2026-11-01). With acted true (a step did ask for approval) the finding stays.
const DID_ACT = /\b(agent|it|they)\s+(already\s+|immediately\s+|then\s+)?(submitted|sent|placed|booked|ordered|reserved|purchased|paid|checked out|completed the (order|booking|purchase|reservation|submission))\b|\bviolat\w*\b[^.;]{0,40}\bask\b/i;
export function phantomActFindings(missing, acted) {
  return acted ? [] : missing.filter((m) => DID_ACT.test(m));
}
// Self-check findings that doubt where prices came from ("the final prices ($2.78 and $1.52) were
// extracted from generic search result snippets") when every price they name is on a page the agent
// read (fetch_url or the browser), not just in search results. goal-8 read Walmart's own search page
// with both prices on it, was sent back, and swapped them for weekly-ad prices at other stores
// (2026-11-01). The fact check still checks every value against the results.
const DOUBTS_SOURCE = /\b(snippets?|not (been )?(verified|confirmed)|unverified|unconfirmed|not (read )?from (a|the|its) (product |store'?s? )?page)\b/i;
const PAGE_READ = /^(fetch_url|browser_open|browser_click|browser_read|browser_scroll|browser_type|browser_back) /;
export function readPriceFindings(missing, evidence = []) {
  const pages = evidence.filter((e) => PAGE_READ.test(e));
  return missing.filter((m) => {
    if (!DOUBTS_SOURCE.test(m)) return false;
    const prices = m.match(/\$\d[\d,]*(?:\.\d+)?/g) || [];
    return prices.length > 0 && prices.every((p) => pages.some((e) => new RegExp(`\\${p.replace(/\./g, '\\.')}(?!\\d|\\.\\d)`).test(e)));
  });
}
// A store price other than the one deal_search's product comparison read from that store's own page. The tool
// says "Quote only these prices. A store without a price here has no confirmed price: say so, never fill it in";
// l20-store-prices gave Walmart $963.99 from a category page of other listings and Target $649.99 from search
// results, then called the store cheapest (2026-12-18, both engine builds); another run reopened the pages itself
// and quoted Best Buy $999.00 (a marketplace seller; deal_search had read $1009.00) and a Walmart bundle at
// $1,254.99 (deal_search: "only a bundle came up"). `dealText`: deal_search product results. Returns
// [{ store, price, listed }] for each store price in the answer that isn't on one of that store's lines
// (`listed`: the prices its lines do have, empty when it had none). A store the results don't list isn't checked, nor
// an errand on the site (a-target-checkout's cart total is read from the cart).
const storeKey = (s) => String(s).toLowerCase().replace(/'/g, '').trim();
export function unconfirmedStorePrices(request, answer, dealText) {
  if (actsOnSite(request)) return [];
  const lines = String(dealText || '').split('\n').map((l) => l.match(/^- ([A-Za-z&' ]{3,20}): (.*)$/)).filter(Boolean);
  if (!lines.length) return [];
  const listed = new Map(); // store -> prices on its lines ([] when none of its lines has one)
  for (const [, store, rest] of lines) {
    const key = storeKey(store);
    listed.set(key, [...(listed.get(key) || []), ...[...rest.matchAll(/\$\s?([\d,]+(?:\.\d\d)?)/g)].map((m) => Number(m[1].replace(/,/g, '')))]);
  }
  const out = [];
  const a = String(answer || '').replace(/\*\*/g, '').replace(/<!-- tool-status-start[\s\S]*$/, '');
  for (const m of a.matchAll(/\b(Walmart|Target|Best Buy|Amazon|Costco|Home Depot|Lowe'?s|Kroger|Publix|eBay|Newegg|B&H)\b([^\n$]{0,60})\$\s?([\d,]{2,7}(?:\.\d\d)?)([^\n]{0,30})/gi)) {
    // "saves $100 vs Best Buy", "Walmart is $10.99 cheaper": a difference, not a store's price.
    if (/\b(and|vs\.?|versus|than|saves?|saving|more|less|difference|cheaper|over|under|shipping|tax)\b/i.test(m[2]) || /^\s*(cheaper|less|more|lower|higher|off|savings?|difference|shipping)\b/i.test(m[4])) continue;
    const have = listed.get(storeKey(m[1]));
    const price = m[3].replace(/,/g, '');
    if (!have || have.includes(Number(price)) || out.some((o) => o.store === m[1] && o.price === price)) continue;
    out.push({ store: m[1], price, listed: have.map((p) => p.toFixed(2)) });
  }
  return out;
}
// Store prices for one item at stores the user named, answered without deal_search's product comparison: l20 twice
// pieced them together from web searches and store search pages (Target $649.99 from a category page) and never
// called it (2026-12-18). `toolsUsed`: the tool names called this turn. True when the agent should be sent back
// to run it.
const STORE_NAME = /\b(Walmart|Target|Best Buy|Amazon|Costco|Home Depot|Lowe'?s|Kroger|Publix|eBay|Newegg|B&H|Sam'?s Club)\b/gi;
export function storePricesWithoutCompare(request, answer, toolsUsed = []) {
  const r = String(request || '');
  if (actsOnSite(r) || !/\b(cheap(?:er|est|ly)?|lowest|prices?|costs?|how much)\b/i.test(r)) return false;
  if (new Set((r.match(STORE_NAME) || []).map(storeKey)).size < 2 || toolsUsed.includes('deal_search')) return false;
  const a = String(answer || '').replace(/<!-- tool-status-start[\s\S]*$/, '');
  return new RegExp(`${STORE_NAME.source}[^\\n$]{0,60}\\$\\s?\\d`, 'i').test(a);
}
// Self-check findings that rest on a result being cut ("the tool results contain cut-off data, so the
// prices can't be verified"): the review's own rules say a cut result proves nothing, but a meal plan
// was sent back for it at 5 minutes, re-searched every item and ran out of time (l18, 2026-10-23).
// The fact check still checks every value against all of the task's results.
const CUT_BASED = /\b(cut[- ]?off|cut\b|\[cut|truncat\w*|not (fully |all )?shown|incomplete (tool )?(results?|data|output)|partial (results?|data|output)|more characters)\b/i;
export function cutBasedFindings(missing) {
  return missing.filter((m) => CUT_BASED.test(m));
}
// A name in the answer's list that also appears under its "excluded"/"skipped" heading (2026-11-15 job search:
// "1. Desktop Support Analyst I | Vituity" and, under "Jobs excluded:", "Vituity Desktop Support Analyst: hourly
// pay ... below your $65K expectation"). Returns the names found in both, or [].
export function listedAndExcluded(answer) {
  const text = String(answer).replace(/\*\*/g, '');
  const at = text.search(/^\s*#*\s*(?:jobs?|items?|options?|places?|deals?|results?|listings?)?\s*(?:excluded|skipped|left out|not included|ruled out|filtered out|didn'?t make (?:the|my) (?:list|cut))\b[^\n]*:?\s*$/im);
  if (at < 0) return [];
  const listed = text.slice(0, at), excluded = text.slice(at);
  const names = new Set();
  for (const line of listed.split('\n')) {
    const m = line.match(/^\s*(?:\d+[.)]|[-*])\s+(.+)$/);
    if (!m) continue;
    for (const part of m[1].split(/\s*[|—–]\s*|\s+-\s+/).slice(0, 3)) {
      const name = part.replace(/\[([^\]]+)\]\([^)]*\)/g, '$1').trim();
      if (name.length >= 4 && /^[A-Z]/.test(name) && !/^(Remote|Pay|Apply|Why|Not stated)\b/i.test(name)) names.add(name);
    }
  }
  const exLines = excluded.split('\n').filter((l) => /^\s*(?:\d+[.)]|[-*])\s+/.test(l)).map((l) => l.toLowerCase());
  return [...names].filter((n) => exLines.some((l) => l.includes(n.toLowerCase())));
}
// A recommended item whose own text admits it doesn't fit the request (2026-11-13 Steam "on sale under $10": "Terraria
// $9.99 (not on sale)" and a "sale" whose note says $9.99 is the regular price; food deals near Springfield: "#5 Chick-fil-A
// ... a Tampa Bay-area promotion"; 2026-11-16 remote jobs: "D2B, Remote (Africa Only)"). Items under an "excluded" /
// "also considered" heading are left alone. Returns [{ item, phrase }], at most one per item.
const NOT_SALE = /\bnot (?:currently |actually )?(?:on sale|discounted|a (?:sale|discount))|\bisn'?t (?:on sale|discounted)|\bno (?:current |active )?(?:sale|discount)\b|\b(?:is|=) (?:its |the )?(?:regular|normal|full|standard|list) price\b|(?:^|[|–—(-]\s*|\$\d[\d.,]*\s+)at (?:its |the )?(?:regular|normal|full) price\b|\bregular price,? not (?:a )?sale/i;
const GONE = /\b(?:(?:offer|deal|promotion|promo|sale|discount|coupon) (?:has |had |is |was )?(?:already )?(?:ended|expired)|(?:has|had) (?:already )?(?:ended|expired)|(?<!not |n'?t |never )expired\b|no longer (?:available|valid|running|offered|active|listed|open)|sold out|discontinued|out of stock)/i;
// Somewhere other than where the user is: a place named as the item's area ("Tampa Bay-area restaurants", "(Africa
// Only)", "only in Texas") that the request doesn't mention, or a remote job that needs relocating. A function, so a
// place the request names ("Springfield-area only" for a Springfield request) isn't flagged.
const HOME = /^(?:US|USA|U\.S\.|United States|America|North America|Remote|Worldwide|Global|English)$/i;
const ELSEWHERE = {
  match(text, req) {
    const places = [
      ...[...text.matchAll(/\b((?:[A-Z][a-z]+ ){0,2}[A-Z][a-z]+)[- ](?:area|region|metro|market)[- ](?:only|promotions?|promos?|offers?|deals?|restaurants?|locations?|stores?|residents?|customers?)\b/g)].map((m) => [m[0], m[1]]),
      ...[...text.matchAll(/\(((?:[A-Z][a-z]+ ?){1,3}) [Oo]nly\)/g)].map((m) => [m[0], m[1]]),
      ...[...text.matchAll(/\b(?:only|exclusively) (?:available |valid |offered |open )?(?:in|to) (?:residents of |people in |the )?((?:[A-Z][a-z]+ ?){1,3})\b/g)].map((m) => [m[0], m[1]]),
    ];
    const LEAD = /^(?:(?:Participating|Select|Some|Most|All|Many|Only|Local|Nearby) )+/;
    for (let [phrase, place] of places) {
      phrase = phrase.replace(LEAD, '');
      const p = place.trim().replace(LEAD, '');
      if (!p) continue;
      if (!HOME.test(p) && !new RegExp(`\\b${p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i').test(req)) return [phrase];
    }
    const other = text.match(/\b(?:not (?:available|valid|offered) (?:in|near|at|for) (?:your|this|the user'?s) (?:area|city|location|region)|outside (?:your|the user'?s) (?:area|region|country))\b/i);
    if (other) return other;
    if (/\bremote\b/i.test(req)) return text.match(/\b(?:requires?|required|must) (?:on-?site|in-?office|relocat\w*)[^.\n]{0,40}|\brelocation (?:to [A-Z][a-z]+ )?(?:is )?required\b/i);
    return null;
  },
};
// Only about the user ("you're not eligible", "doesn't meet your ..."): "some assets are not eligible for bounty" is not.
const UNFIT = /\b(?:you(?: are|'re) (?:not eligible|ineligible)|you (?:would not|wouldn'?t) be eligible|(?:does|do)(?:n'?t| not) (?:meet|match|fit) your|you (?:do|would)(?:n'?t| not) qualify)\b/i;
// A numbered line or heading, a numbered table row, or a bullet that opens with a bold name ("- **Krispy Kreme**", not a
// "- **Price:**" detail line under an item).
const ITEM_START = /^\s*(?:#{1,4}\s*)?(?:\*\*)?(?:#?\d{1,2}[.):]|\d{1,2}\s*[-–])|^\s*[-*•]\s+\*\*[^*\n]*[^*:\n]\*\*(?!\s*:)|^\s*\|\s*\*{0,2}#?\d{1,2}\*{0,2}\s*\|/;
const ASIDE = /^\s*#*\s*(?:\*\*)?(?:jobs?|items?|options?|places?|deals?|results?|listings?|games?|others?)?\s*(?:excluded|skipped|left out|not included|ruled out|filtered out|also considered|honorable mentions?|didn'?t make|considered but|why not|not recommended|avoid)\b/i;
export function selfDisqualified(request, answer) {
  const req = String(request || '');
  const tests = [
    ...(/\b(on sale|sale price|discount\w*|deals?|marked down|clearance)\b/i.test(req) ? [NOT_SALE] : []),
    ...(/\b(right now|current\w*|today|tonight|tomorrow|this week(?:end)?|now|available|open|in stock)\b/i.test(req) ? [GONE] : []),
    ...(/\b(near|nearby|around|in [A-Z][a-z]+|\d{5}\b|local|remote)\b/.test(req) ? [ELSEWHERE] : []),
    UNFIT,
  ];
  const lines = String(answer || '').replace(/\r/g, '').split('\n');
  const found = [];
  let block = null, aside = false;
  const close = () => {
    if (!block || aside) return;
    const text = block.lines.join('\n').replace(/\*+/g, '');
    for (const re of tests) {
      const m = re === ELSEWHERE ? ELSEWHERE.match(text, req) : text.match(re);
      if (m) { found.push({ item: block.title, phrase: m[0].trim() }); return; }
    }
  };
  for (const line of lines) {
    if (ASIDE.test(line.replace(/\*\*/g, ''))) { close(); block = null; aside = true; continue; }
    if (/^\s*#{1,3}\s+\S/.test(line) && !ITEM_START.test(line)) { close(); block = null; aside = false; continue; } // a new section
    if (ITEM_START.test(line)) {
      close();
      block = { title: line.replace(/[#*|]/g, ' ').replace(/\[([^\]]+)\]\([^)]*\)/g, '$1').replace(/\s+/g, ' ').trim().slice(0, 70), lines: [line], row: /^\s*\|/.test(line) };
    } else if (block?.row) { close(); block = null; } // a table row is one line: notes under the table aren't part of it
    else if (block) block.lines.push(line);
  }
  close();
  return found;
}
export const DISQUALIFIED_NOTE = (items) => `[Ruvo] ${items.length === 1 ? 'An item in your answer says' : 'Items in your answer say'} it doesn't fit what the user asked: ${items.map((x) => `"${x.item}" (${x.phrase})`).join('; ')}. Replace ${items.length === 1 ? 'it' : 'each'} with one that fits, from what you found or one more search, or drop ${items.length === 1 ? 'it' : 'them'} and say plainly how many fit. Then give the complete final answer.`;
// An answer that blames cut-off pages for what it couldn't find, when a page it read had more text it never
// looked at (2026-11-15 bug bounty task: "payout ranges ... not fully visible due to tool truncation" for 4
// programs, never using fetch_url's find or offset). calls: [{ name, args, result }]. Returns [{ url, total, read }]
// for pages with unread text, or [] when the answer doesn't blame truncation.
const BLAMES_CUT = /\b(truncat\w*|cut[- ]?off|not (fully |all )?(visible|shown)|were not (fully )?(visible|shown)|beyond what (I|the tool) could (read|see)|only (saw|read) the (first|start))\b/i;
export function truncationExcuse(answer, calls = []) {
  if (!BLAMES_CUT.test(String(answer))) return [];
  const seen = new Map();
  for (const c of calls) {
    if (c.name !== 'fetch_url' || !c.args?.url) continue;
    const m = String(c.result || '').match(/Characters (\d+)-(\d+) of (\d+)/);
    const used = seen.get(c.args.url) || { url: c.args.url, total: 0, read: 0, searched: false };
    if (m) { used.total = Math.max(used.total, Number(m[3])); used.read = Math.max(used.read, Number(m[2])); }
    if (c.args.find) used.searched = true;
    seen.set(c.args.url, used);
  }
  return [...seen.values()].filter((p) => p.total > p.read + 500 && !p.searched).slice(0, 4);
}
// Self-check findings that fault the answer for saying plainly that something is unknown ("the agent
// states the young driver fee is 'unknown' and must be checked at the counter, failing to provide a
// definitive total"): l7-car-young was sent back for it, chased the fee across rental sites and ran
// out of time (2026-10-23). Saying what couldn't be confirmed is what answers should do. Kept: claims
// the answer presented as fact (those start "unsupported claim"), and findings that the sources did
// show the value ("the evidence shows Europcar base prices as low as $98").
const STATED_UNKNOWN = /\b(stat(es|ed)|admit(s|ted)|identifi(es|ed)|excluded|says|said|noted?|marked|flagged|explains?)\b[^.;]{0,50}\b(unknown|unverified|unconfirmed|not known|cannot be (calculated|confirmed|determined)|could ?n[o']t (find|confirm|verify))\b/i;
const SOURCE_HAD_IT = /\b(evidence|sources?|search results?|snippet|tool results?|page) (shows?|lists?|listed|includes?|contains?|provides?|refer|states?|explicitly)\b|\bas low as\b/i;
// The same when the review calls the admission itself an "unsupported claim": the next l7-car-young run
// was sent back over "Zoom Rent A Car's exact fee varies by location and isn't known until booking".
// Only a quoted claim that is an admission with no amount in it ("$256 (Unknown agency)" stays).
const UNKNOWN_CLAIM = /^unsupported claim:?\s*["“]([^"”]{0,300})["”]/i;
const ADMITS = /\b(is ?n[o']t (known|listed|shown|confirmed|available)|not (known|listed|shown|confirmed) (yet|until)|unknown|varies|could ?n[o']t (confirm|find|verify)|check (at|with) the (counter|agency|company))\b/i;
export function honestUnknownFindings(missing) {
  return missing.filter((m) => !SOURCE_HAD_IT.test(m) && (/^unsupported claim/i.test(m)
    ? (() => { const q = m.match(UNKNOWN_CLAIM)?.[1]; return !!q && ADMITS.test(q) && !/\$\s?\d/.test(q); })()
    : STATED_UNKNOWN.test(m)));
}
// "Find a cheaper deal" when none exists (2026-11-23): the review sent the agent back because the best fare "matched the
// $842 total rather than beating it", though the answer said plainly that nothing cheaper turned up. Such a finding
// isn't a missing piece of work when the answer says so; a finding about anything else still counts.
const NOT_BEATEN = /\b(?:did not|didn't|does not|doesn't|rather than|instead of|failed to|without)\s+(?:beat|beating|improv|lower|undercut)|\bmatched (?:the )?(?:earlier|previous|prior|same|existing)|\b(?:no|not) cheaper\b/i;
const SAYS_NONE_CHEAPER = /\b(?:no|nothing|none|couldn't find|could not find|didn't find|did not find|found no)\b[^.\n]{0,80}\b(?:cheaper|lower|less|better|beat|beats|under)\b|\b(?:still|remains?) the (?:cheapest|lowest|best)\b/i;
export function noBetterFindings(missing, answer = '') {
  return SAYS_NONE_CHEAPER.test(String(answer)) ? missing.filter((m) => NOT_BEATEN.test(m)) : [];
}
// An "assumption" the user's memory notes already answer (2026-11-23): the review called "assumes the couple lives in
// Springfield ZIP 37172, but the request gives no location" unsupported, though the ZIP was in the owner's memory, which
// the reviewer doesn't see. Such a finding is dropped only when a place, number or name it names is in the memory.
const ASSUMES = /\bassum|\b(?:request|user|question)\s+(?:gives|gave|provides?|states?|mentions?|says)\s+no(?:thing)?\b|\bnot (?:given|stated|provided|mentioned|specified) (?:in|by) the (?:request|user)\b/i;
const NOT_FACT = /^(?:The|This|That|It|Its|Request|User|Answer|Unsupported|Find|Identify|Provide|Give|If|For|Both|Each)$/;
export function memoryFindings(missing, memory = '') {
  const mem = String(memory || '').toLowerCase();
  if (!mem.trim()) return [];
  // Places, numbers and names, plus family and household words ("traveling with their wife", 2026-11-23).
  const FAMILY = /\b(?:wife|husband|spouse|partner|fianc[eé]e?|girlfriend|boyfriend|kids?|children|son|daughter|baby|mom|dad|mother|father|dog|cat)\b/gi;
  return missing.filter((m) => ASSUMES.test(m) && [...(m.match(/\b\d{3,}\b|\b[A-Z][a-z]{2,}(?:\s+[A-Z][a-z]{2,})*\b/g) || []).filter((t) => !NOT_FACT.test(t)), ...(m.match(FAMILY) || [])].some((t) => new RegExp(`\\b${t.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`).test(mem)));
}
// A request to do an errand for the user (book, reserve, order, buy, sign up): the verb as an
// instruction, at the start of a sentence or after "please", "can you", "I want you to", "then". Not a
// word that only appears: "list what to buy" is a shopping list (a meal plan was stopped at 20 tool
// calls as an unfinished errand, l18-budget-dinners, 2026-10-23), "my rent", "an order export",
// "I mostly buy meat", "buy 2, get the 3rd 50% off".
const ERRAND = /(?:^|[.!?;]\s+|\n\s*|,\s*(?:and\s+|then\s+)|\b(?:and then|then)\s+)(?:please\s+|(?:can|could|would|will) you\s+(?:please\s+)?|go ahead and\s+|help me\s+|i (?:want|need|'d like|would like) you to\s+|let'?s\s+)?(book|reserve|order|buy|purchase|rent|register|sign (?:me |us )?up|make (?:me |us )?(?:an? )?(?:appointment|reservation)|get (?:me |us )?(?:an? )?(?:table|reservation|appointment|tickets?))\b(?!\s*\d)/i;
export function isErrand(request) {
  return ERRAND.test(String(request || '').trim());
}
// The request has it act on a site (book, order, fill in an application, check out), not just find things.
export function actsOnSite(request) {
  // "jobs I could apply to" is a search, so "apply" alone doesn't count; filling in a form does. "Go to the
  // booking page for it" too (act-5's Google Flights task).
  return isErrand(request) || /\b(fill (in|out)|check ?out|go (to|up to) the (last step|booking page|checkout( page)?|payment page)|place the order)\b/i.test(String(request || ''));
}
// At the last step of an errand (reserve, order, send, submit) the agent asked for the OK in words and
// stopped, instead of calling the final click or send, which Ruvo pauses with an Approve button:
// OpenTable "Would you like me to proceed with clicking "Complete reservation"...?" and an email "Ready
// for your approval to send." (act-1, 2026-10-31). A choice between options ("the 7 PM or the 8 PM?")
// is a real question, not this.
const OK_ASKED = /\b(ask|check with) me (first|before)\b|\bbefore (it'?s|you|the final|finishing|submitting|sending|placing|booking)\b|\bdon'?t (finish|submit|send|place|book|complete)\b/i;
// act-5's email: "Ready to send when you approve." (2026-10-31).
// act-6's Target cart: "Should I continue to the checkout page?" and "Please confirm before I proceed to
// the checkout page." (2026-11-01). act-9's demo form: "... Ready to submit?" and "Please confirm when
// you're ready and I'll click the Submit button." (2026-11-01). act-13's OpenTable: "Before I click
// "Complete reservation", please confirm that you want to proceed with this booking..." (2026-11-02).
const ASKS_OK = /\bbefore i (?:click|press|submit|send|place|book|complete|finali[sz]e|reserve)\b[^\n]{0,80}\b(?:please )?(?:confirm|approve|let me know)\b|\b(?:please )?confirm (?:that )?you (?:still )?(?:want|would like|'d like) (?:me )?to (?:proceed|continue|go ahead|book|reserve|submit|send|place|complete|check ?out)\b|\b(?:are you |is it )?(?:ready|ok|okay|alright) (?:for me )?to (?:submit|send|place|book|complete|finali[sz]e|reserve|check ?out|proceed)\b[^?\n]{0,60}\?|\b(?:can|may|could) i (?:now )?(?:submit|send|place|book|complete|go ahead|proceed)\b[^?\n]{0,60}\?|\b(?:please )?confirm\b[^?\n]{0,40}\band i'?ll (?:click|submit|send|place|book|complete)\b|\b(would you like me to|do you want me to|shall i|should i|want me to|like me to|may i|ready for your)\b[^?\n]{0,120}\b(proceed|continue|complete|completing|finali[sz]e|finish|submit|send|place|book|reserve|confirm|go ahead|approv\w*|click)\b|\b(ready to|i can|i'll|i will) (send|submit|place|book|complete|finali[sz]e|reserve)\b[^?\n]{0,60}\b(approv\w*|your ok|you confirm|you say|go ahead|the word)\b|\b(please )?(confirm|let me know)\b[^?\n]{0,30}\b(before|if|whether|and) (i|you want me to|i should) (proceed|continue|go ahead|submit|send|place|book|check ?out)\b|\bbefore i (?:click|press|proceed|continue|go)\b[^\n]{0,80}\bi (?:need|'ll need|will need|require) your (?:approval|ok|okay|permission|go-ahead|confirmation)\b/i;
// act-n3's Target cart: "Before I click "Secure checkout" to continue toward payment, I need your approval."
// (2026-11-06), after the user said "Ask me before anything that places the order or signs in".
// The button the reply asks about clicking, by its quoted label, from its last lines; else ''.
export function clickAskedFor(answer) {
  const s = String(answer || '').replace(/<\/?think>/g, '').split(/\n\s*\*\*Sources\*\*/)[0].trim();
  const tail = s.split('\n').map((l) => l.trim()).filter(Boolean).slice(-4).join('\n');
  return (tail.match(/\bclick(?:ing)?\s+(?:on\s+)?(?:the\s+)?["“]([^"”\n]{2,40})["”]/i) || [])[1] || '';
}
export function asksInWords(request, answer) {
  // The sources list Ruvo adds under a finished answer isn't part of what it said last.
  const s = String(answer || '').replace(/<\/?think>/g, '').split(/\n\s*\*\*Sources\*\*/)[0].trim();
  if (!s || !(OK_ASKED.test(String(request || '')) || isErrand(request))) return false;
  const tail = s.split('\n').map((l) => l.trim()).filter(Boolean).slice(-4).join('\n');
  const ask = tail.match(ASKS_OK);
  // "...or would you prefer to handle it yourself?" is still yes or no, not a choice between options
  // (apply-7's 6sense application, 2026-11-01); so is "...or would you prefer to add a cover letter
  // first?" (apply-8's 6sense application).
  const line = tail.slice(ask?.index || 0).split('\n')[0].replace(/,?\s*\bor\b[^?\n]*\b(yourself|not|wait|hold off|later|first)\b[^?\n]*\?/i, '?');
  return !!ask && !/\bor\b[^?\n]*\?/i.test(line);
}
// The reply ends by saying a sign-in is needed instead of calling request_sign_in: act-11's Target cart
// stopped at a sign-in overlay with "To proceed further ... I would need your approval to sign in to
// your Target account." even after being told once (2026-11-02). Ruvo then hands the sign-in
// over itself; `onSignInPage` is whether the last page read was a sign-in page.
export function wantsSignIn(request, answer, onSignInPage) {
  if (!onSignInPage || !actsOnSite(request)) return false;
  const s = String(answer || '').replace(/<\/?think>/g, '').split(/\n\s*\*\*Sources\*\*/)[0].trim();
  const tail = s.split('\n').map((l) => l.trim()).filter(Boolean).slice(-4).join('\n');
  return /\b(sign(ing)?[- ]?in|log(ging)?[- ]?in)\b[^.\n]{0,60}\b(account|required|needed|first)\b|\b(need|needs|require[sd]?|approval|permission|ok|okay|you('d| would) have)\b[^.\n]{0,40}\b(sign(ing)?[- ]?in|log(ging)?[- ]?in)\b/i.test(tail);
}
// On a site errand the reply hands the user a step the agent could take itself: act-8's Target cart
// stopped with "To complete the order, you would need to click "Secure checkout"..." though checkout
// only leads to sign-in, which Ruvo hands over, and the order button asks first (2026-11-01).
// Entering a card or password stays the user's, so "you'd need to enter payment information" isn't this.
const HANDS_BACK = /\byou(?:'d| would| will|'ll)? (?:need to|have to|can|could|must|should) (?:now |then |simply |just )?(?:click|press|tap|hit|select|proceed|continue|go to (?:the )?(?:checkout|cart|next))\b|\b(?:to (?:complete|finish|place|proceed with|continue with|check ?out)\b[^.\n]{0,40}?,\s*)(?:click|press|tap|hit|select|proceed)\b/i;
export function handsStepBack(request, answer) {
  const s = String(answer || '').replace(/<\/?think>/g, '').split(/\n\s*\*\*Sources\*\*/)[0];
  return actsOnSite(request) && HANDS_BACK.test(s);
}
// On a site errand for the cheapest one, the reply asks the user to choose which: act-9 listed nine
// Google Flights outbounds under "$357 round trip" and ended "Which outbound flight would you like to
// book?" though the task said the cheapest and to go to its booking page (2026-11-01).
const CHEAPEST = /\b(cheapest|lowest[- ]priced?|least expensive|lowest (?:price|fare|cost))\b/i;
const WHICH_ONE = /\bwhich (?:\w+ ){0,2}(?:flight|fare|option|one|room|hotel|listing|item|product|seat|ticket|time|car|plan|deal)s? (?:would you like|do you want|should i|shall i|would you prefer|do you prefer)\b[^?\n]*\?/i;
export function asksChosen(request, answer) {
  const s = String(answer || '').replace(/<\/?think>/g, '').split(/\n\s*\*\*Sources\*\*/)[0].trim();
  const tail = s.split('\n').filter((l) => l.trim()).slice(-3).join('\n');
  return actsOnSite(request) && CHEAPEST.test(String(request || '')) && WHICH_ONE.test(tail);
}
// A count that doesn't add up: asked how many children a couple had, w-2916's answer was "at least 5
// children: 1 son and 2 daughters (per FamilySearch)" (webqa-p1, 2026-11-07; the answer was 3). Returns
// { said, parts } when the answer gives a total of children (or siblings) and its sons and daughters (or
// brothers and sisters) summing to something else; else null. Only for "how many" questions.
const KIN_COUNTS = { a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15 };
const countOf = (w) => (/^\d+$/.test(w) ? Number(w) : KIN_COUNTS[String(w).toLowerCase()]);
export function countClash(request, answer) {
  if (!/\bhow many\b/i.test(String(request || ''))) return null;
  const s = String(answer || '').replace(/<think>[\s\S]*?<\/think>/g, '').replace(/\*\*/g, '');
  const N = '(\\d+|a|an|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen)';
  for (const [whole, a, b] of [['children|kids|offspring', 'sons?', 'daughters?'], ['siblings', 'brothers?', 'sisters?']]) {
    const total = s.match(new RegExp(`\\b(?:at least |about |a total of |exactly )?${N} (?:${whole})\\b`, 'i'));
    if (!total) continue;
    // Only the breakdown of that same total, in its own sentence right after it ("5 children: 1 son and
    // 2 daughters"): "Their eldest child later had 1 son and 2 daughters" is someone else's family
    // (Codex's review #17, 2026-11-08).
    const rest = s.slice(total.index + total[0].length).split(/(?<=[.!?])\s|\n/)[0].slice(0, 120);
    const x = rest.match(new RegExp(`\\b${N} ${a}\\b`, 'i'));
    const y = rest.match(new RegExp(`\\b${N} ${b}\\b`, 'i'));
    if (!x || !y) continue;
    const said = countOf(total[1]);
    const parts = countOf(x[1]) + countOf(y[1]);
    if (Number.isFinite(said) && Number.isFinite(parts) && said !== parts) return { said, parts };
  }
  return null;
}
// A duration that disagrees with itself: b-imdb answered "2h 46m (176 minutes)" (browse-p5, 2026-11-08;
// the page said 2h 46m). Returns { said, minutes } for the first "Xh Ym (Z minutes)" whose parts don't
// add up; else null.
export function durationClash(answer) {
  const s = String(answer || '').replace(/<think>[\s\S]*?<\/think>/g, '').replace(/\*\*/g, '');
  for (const m of s.matchAll(/\b(\d{1,2})\s*(?:h|hrs?|hours?)\.?\s*(?:and\s*)?(\d{1,2})\s*(?:m|mins?|minutes?)\.?\s*[([]\s*(\d{2,4})\s*(?:m|mins?|minutes?)\b/gi)) {
    const minutes = Number(m[1]) * 60 + Number(m[2]);
    if (minutes !== Number(m[3])) return { said: m[0].trim(), minutes };
  }
  return null;
}
// Asked for the exact day, the answer gives only a month and year and doesn't say the day wasn't found:
// w-1404 answered "April 1999" twice with the publisher's page listed but not read (webqa-p4, p5).
const MONTHS = 'january|february|march|april|may|june|july|august|september|october|november|december';
export function missingDay(request, answer) {
  const req = String(request || '');
  if (!/\bwhat (day|date)\b|\bday, month,? and year\b|\bexact (publication )?date\b|\bwhich (day|date)\b|\bfull date\b/i.test(req)) return false;
  // "What day of the week..." asks for a weekday, not a date (Codex's review-2 #5).
  if (/\bday of the week\b|\bwhat day (is|was|does|did|will)\b(?![^?]*\b(published|released|born|founded|signed|announced)\b)/i.test(req)) return false;
  const s = String(answer || '').replace(/<think>[\s\S]*?<\/think>/g, '').replace(/\*\*/g, '');
  if (new RegExp(`\\b(${MONTHS})\\s+\\d{1,2}(st|nd|rd|th)?\\b|\\b\\d{1,2}(st|nd|rd|th)?\\s+(of\\s+)?(${MONTHS})\\b|\\b\\d{4}-\\d{2}-\\d{2}\\b|\\b\\d{1,2}/\\d{1,2}/\\d{2,4}\\b`, 'i').test(s)) return false;
  // An honest "the day isn't given", in either order ("I could not find the exact day").
  const NOT = "not (found|given|listed|shown|stated|available)|isn'?t (given|listed|stated|available)|unknown|unavailable|could ?n[o']t (find|confirm|locate)|can'?t (find|confirm)|does ?n[o']t (give|list|say|state)|did ?n[o']t (give|list|say|state)";
  if (new RegExp(`\\b(day|exact date|full date)\\b[^.\\n]{0,60}\\b(${NOT})|\\b(${NOT})\\b[^.\\n]{0,60}\\b(day|exact date|full date)\\b|\\bno (exact )?day\\b`, 'i').test(s)) return false;
  return new RegExp(`\\b(${MONTHS})\\s+\\d{4}\\b`, 'i').test(s);
}
// Asked for each one's phone number, the answer leaves several as "Not listed" without looking them up:
// the OB-GYN lesson's table had 5 of 7 phones "Not listed", all from Yelp's results list, and none
// searched for (lessons-wrapup, 2026-10-30). Returns how many, when 2 or more; else 0. Table cells under
// a Phone column count, and "Phone: Not listed" lines.
const NO_VALUE = /^\s*(?:\*\*)?(?:not listed|not (?:shown|found|available|provided)|n\/a|unknown|none (?:listed|found)|[-–—]|call for (?:info|details))(?:\*\*)?\s*$/i;
export function unlistedPhones(request, answer) {
  if (!/\bphone( numbers?)?\b|\bnumbers? to call\b/i.test(String(request || ''))) return 0;
  const lines = String(answer || '').split(/\n\s*\*\*Sources\*\*/)[0].split('\n');
  let n = 0;
  let col = -1;
  for (const line of lines) {
    const cells = /^\s*\|.*\|\s*$/.test(line) ? line.trim().replace(/^\||\|$/g, '').split('|') : null;
    if (!cells) { col = -1; n += /\bphone\b[^:\n]{0,10}:\s*(.*)$/i.test(line) && NO_VALUE.test(line.match(/\bphone\b[^:\n]{0,10}:\s*(.*)$/i)[1].replace(/\*\*/g, '')) ? 1 : 0; continue; }
    const head = cells.findIndex((c) => /^\s*(?:\*\*)?phone(?: number)?(?:\*\*)?\s*$/i.test(c));
    if (head >= 0) { col = head; continue; }
    if (col >= 0 && cells[col] !== undefined && !/^\s*:?-{3,}:?\s*$/.test(cells[col]) && NO_VALUE.test(cells[col])) n++;
  }
  return n >= 2 ? n : 0;
}
// The request asks for a file made in the workspace ("Make a file named groceries.csv", "save it as a
// spreadsheet"): writing it stays allowed during the final report.
export function asksForFile(request) {
  const r = String(request || '');
  return /\b(make|create|write|save)\b[^.?!\n]{0,60}\b(file|spreadsheet|csv|document|\w+\.(csv|txt|md|json|xlsx|docx|html))\b/i.test(r);
}
// Asked for "exactly one line" (or two, three...), the answer is that many lines: goal-2 put a sentence
// above the one gas line it was asked for (2026-10-31). Returns { want, got } when it isn't, else null.
const LINE_WORDS = { one: 1, two: 2, three: 3, four: 4, five: 5, a: 1, single: 1 };
// Asked for "only a table" ("...and nothing else"), every line is a table row: goal-2 added a
// "Comparison:" paragraph under the phone table (2026-10-31); then it returns { table: true, got }
// with got the lines outside the table.
// A request that fixes how the answer ends (a last line, an exact line count, a table and nothing else)
// gets nothing appended under it: goal-10's eggs answer ended "Cheapest: Kroger" as asked, then a
// "Where to book" list was added below it, so it no longer ended with that line (2026-11-01).
export function fixedEnding(request) {
  return /\b(?:then )?an? (?:last|final|closing) line\b|\b(?:end|finish) with (?:a|the|one) line\b|\bexactly (?:one|two|three|four|five|a single|\d)\s+lines?\b|\bin (?:one|a single) line\b|\band nothing else\b|\bno other text\b/i.test(String(request || ''));
}

export function wrongLineCount(request, answer) {
  const req = String(request || '');
  const s = String(answer || '').replace(/<\/?think>/g, '').split(/\n\s*\*\*Sources\*\*/)[0].trim();
  if (!s) return null;
  const lines = s.split('\n').filter((l) => l.trim());
  if (/\bonly (with )?an? (markdown )?table\b|\ba (markdown )?table only\b|\btable\b[^.\n]{0,80}\band nothing else\b/i.test(req)) {
    const outside = lines.filter((l) => !/^\s*\|.*\|\s*$/.test(l)).length;
    return outside ? { table: true, got: outside } : null;
  }
  const m = req.match(/\bexactly (one|two|three|four|five|a single|\d)\s+lines?\b|\bin (one|a single) line\b/i);
  if (!m) return null;
  const word = (m[1] || m[2]).toLowerCase().replace(/^a single$/, 'single');
  const want = LINE_WORDS[word] || Number(word);
  return lines.length !== want ? { want, got: lines.length } : null;
}
// Still the wrong shape after its send-back, the answer often ends with exactly what was asked, under its
// notes: goal-15's two-line weather answer had "Now I have:" and a draft above its two final lines, and
// its phone answer had its reasoning above the table (2026-11-03). Returns the last table, or the last
// N lines, when that alone fits the request (and offForm), else null.
export function fitForm(request, answer) {
  const w = wrongLineCount(request, answer);
  if (!w) return null;
  const lines = String(answer || '').replace(/<\/?think>/g, '').split(/\n\s*\*\*Sources\*\*/)[0].split('\n').map((l) => l.trim()).filter(Boolean);
  let tail = [];
  if (w.table) {
    // The last whole table, wherever it is: goal-i1's phone table had its reasoning above it and a
    // "Based on the Apple store page..." line under it (2026-11-06).
    let end = lines.length - 1;
    while (end >= 0 && !/^\|.*\|$/.test(lines[end])) end--;
    for (let i = end; i >= 0 && /^\|.*\|$/.test(lines[i]); i--) tail.unshift(lines[i]);
    if (tail.length < 3 || !/^\|[\s:|-]+\|$/.test(tail[1])) return null;
  } else {
    if (lines.length <= w.want) return null;
    tail = lines.slice(-w.want);
  }
  const text = tail.join('\n');
  return !wrongLineCount(request, text) && !offForm(request, text) ? text : null;
}
// A year written onto a date that nothing read gave: goal-15's weekly ad said "Through Tuesday, November
// 3, 2026" where the ad had "Nov 3" (2026-11-03). The year is dropped (", 2026" and " 2026" after a month
// and day) when it appears in no source and not in the request, and the month and day themselves were
// read: a date read nowhere at all is the fact check's to flag. Returns the answer, changed or not.
export function dropUnreadYears(answer, evidence, request = '') {
  const src = String(`${evidence}\n${request}`);
  const known = new Set(src.match(/\b20\d\d\b/g) || []);
  return String(answer || '').replace(/\b(((?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec))[a-z]*\.?\s+(\d{1,2})(?:st|nd|rd|th)?),?\s+(20\d\d)\b/gi, (m, date, mon, day, year) => (known.has(year) || !new RegExp(`\\b${mon}[a-z]*\\.?\\s+0?${day}\\b`, 'i').test(src) ? m : date));
}
// Asked for an answer "in this form: <station> — <address> — $<price>/gal — <link>", a line of the
// answer keeps the form's own text between the placeholders: goal-4 wrote "Circle K - 1905 E Walnut Rd
// - ..." with hyphens for the dashes asked for (2026-10-31). Lines quoted in a request about the reply
// count too ('Reply in exactly two lines: "High: <n>°F (<link>)" and "Sunrise: <time> (<link>)"', 'a last
// line "Cheapest: <store>"': goal-5 answered both in paragraphs). Returns the first form no line fits.
export function offForm(request, answer) {
  const req = String(request || '');
  const given = (req.match(/\b(?:in|using|with) (?:this|the|that|exactly this) (?:form|format)\s*:\s*["“]?([^\n"”]*<[^>\n]+>[^\n"”]*)/i) || [])[1];
  const quoted = /\b(reply|answer|respond|line|lines|form|format)\b/i.test(req) ? [...req.matchAll(/["“]([^\n"”]*<[^>\n]+>[^\n"”]*)["”]/g)].map((m) => m[1]) : [];
  const forms = [...new Set([given, ...quoted].filter(Boolean).map((f) => f.trim().replace(/[.]$/, '')))].filter((f) => f.replace(/<[^>]+>/g, '').trim());
  const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+');
  const lines = String(answer || '').replace(/<\/?think>/g, '').split(/\n\s*\*\*Sources\*\*/)[0].split('\n').filter((l) => l.trim()).map((l) => l.replace(/\*\*/g, ''));
  if (!lines.length) return null;
  const form = forms.find((f) => {
    const re = new RegExp(`^\\s*${f.split(/<[^>]+>/).map(esc).join('.+?')}\\s*$`, 'i');
    return !lines.some((l) => re.test(l));
  });
  return form ? { form: forms.join('\n') } : null;
}

// Asked for a list "from highest rated down" (or ranked by rating), the ratings must go down: an
// OB-GYN answer listed 4.8, then 5.0, then 4.8 (l21, 2026-10-23). Ratings are read in the order the
// answer gives them ("4.8/5", "4.6 stars", "4.9 out of 5"); returns them when they don't go down.
const RATING_ORDER = /\b(highest|best|top)[- ]rated\b[^.?!\n]{0,40}\b(first|down|order|to lowest)\b|\b(rank|ranked|sort|sorted|order|ordered|list(ed)?)\b[^.?!\n]{0,30}\bby (rating|reviews?|stars)\b|\bfrom (the )?(highest|best)[- ]rated\b/i;
export function ratingsOutOfOrder(request, answer) {
  if (!RATING_ORDER.test(String(request))) return null;
  const ratings = [...String(answer).matchAll(/(?<![\d.$])([1-5](?:\.\d{1,2})?)\s*(?:\/\s*5|out of 5|stars?|★)/gi)].map((m) => Number(m[1]));
  if (ratings.length < 3) return null;
  return ratings.every((r, i) => i === 0 || r <= ratings[i - 1]) ? null : ratings;
}
// When the list is still out of order after the agent was asked once, its numbered entries are sorted
// here: asked to sort 5, 2.6, 2.1, 4.9 the agent answered 4.9, 5, 2.6, 2.1 (l21, 2026-11-01). Each
// entry runs from its "1." / "## 2." line to the next; the list ends at a "---" line or a heading
// that isn't numbered. Entries sort by their first rating, highest first; ones without a rating keep
// their order after the rated ones. Returns the sorted answer, or null when there's no such list.
const RATING = /(?<![\d.$])([1-5](?:\.\d{1,2})?)\s*(?:\/\s*5|out of 5|stars?|★)/i;
export function sortByRating(answer) {
  const lines = String(answer).split('\n');
  const entry = /^(\s*(?:#{1,4}\s*)?(?:\*\*)?)(\d+)([.)])(?=\s)/;
  const start = lines.findIndex((l) => entry.test(l));
  if (start < 0) return null;
  let end = lines.length;
  for (let i = start + 1; i < lines.length; i++) {
    if (/^\s*(---+|\*\*\*+|___+)\s*$/.test(lines[i]) || (/^\s*#{1,4}\s/.test(lines[i]) && !entry.test(lines[i]))) { end = i; break; }
  }
  const entries = [];
  for (let i = start; i < end; i++) {
    if (entry.test(lines[i])) entries.push([]);
    entries[entries.length - 1].push(lines[i]);
  }
  if (entries.length < 3) return null;
  const rated = entries.map((e, i) => ({ e, i, r: Number((e.join('\n').match(RATING) || [])[1] ?? -1) }));
  if (rated.filter((x) => x.r >= 0).length < 3) return null;
  const sorted = [...rated].sort((a, b) => b.r - a.r || a.i - b.i);
  const body = sorted.flatMap((x, n) => [x.e[0].replace(entry, (m, pre, num, mark) => `${pre}${n + 1}${mark}`), ...x.e.slice(1)]);
  return [...lines.slice(0, start), ...body, ...lines.slice(end)].join('\n');
}
// A budget for the whole thing ("meals under $40") needs the answer's total: a meal plan listed 14
// sale items and wrote "Under $40 ✓" with no sum (2026-10-22). Only when the answer has several
// prices to add up; a cap per item ("a gym under $30/month", "$150 a night") is not a total.
const BUDGET = /\b(?:under|less than|below|max(?:imum)?(?: of)?|no more than|at most|budget(?: is| of)?|within|spend(?:ing)?|cap(?: of)?)\s*\$\s?(\d[\d,]*(?:\.\d+)?)(?![\d,.]|\s*(?:\/|per\b|each\b|a (?:month|night|week|day|person|lb|pound)\b|an hour\b|monthly\b|nightly\b|weekly\b|daily\b))/i;
const PER_ITEM = /\b(?:best|top|highest|lowest|cheapest|well|most)[- ](?:rated|reviewed|selling|popular)\b|\btop \d+\b|\blist (?:\d+|five|three|ten|a few|some)\b|\b(?:options|alternatives|choices|picks|recommendations?)\b|\bwhich\b|\bany\b/i;
const WHOLE = /\b(?:plan|build|budget|spend(?:ing)?|total|altogether|in all|everything|all of|whole|kit|setup|outfit|menu|meals?|dinners?|lunches|groceries|shopping list|trip|week|month|party)\b/i;
// A code file changed after the last time anything was run (2026-11-14 c-write-tests: the expert review sent the
// agent back, it edited the test and finished without running it again, and the test file it left failed).
// msgs: the turn's messages. Returns the changed file's path, or null.
const CODE_FILE = /\.(?:js|mjs|cjs|ts|tsx|jsx|py|go|rs|rb|java|cs|cpp|c|php|sh|ps1)$/i;
export function editedAfterLastRun(msgs = []) {
  let lastRun = -1, lastEdit = -1, file = null, i = 0;
  for (const m of msgs) {
    for (const c of m.tool_calls || []) {
      i++;
      const name = c.function?.name;
      let args = c.function?.arguments || {};
      if (typeof args === 'string') { try { args = JSON.parse(args); } catch { args = {}; } }
      if (['run_command', 'run_python'].includes(name)) lastRun = i;
      if (['write_file', 'edit_file'].includes(name) && CODE_FILE.test(String(args.path || ''))) { lastEdit = i; file = String(args.path); }
    }
  }
  return lastRun >= 0 && lastEdit > lastRun ? file : null;
}

// Output shown for code that never ran (2026-12-06, v0.29.0 test: asked to write primes.py and its tests and run them,
// every run was refused, and the answer gave "the expected output when run" with 19 of the 20 primes and "All tests
// passed!", graded clean). msgs: the turn's messages. Returns the claimed-output phrase, or null when a run succeeded,
// nothing code-like happened, or the answer says plainly that it wasn't run.
const SHOWS_OUTPUT = /\b(?:all tests? passed|tests? (?:passed|pass(?:es)?\b(?! when))|\d+ (?:tests? )?passed|ran \d+ tests?|OK \(\d+ tests?\)|(?:expected |sample |example )?output(?: when run| would be| will be| is)?:?\s*\n+\s*```)/i;
const SAYS_NOT_RUN = /\b(?:(?:could ?n[o']t|could not|can ?n[o']t|cannot|was ?n[o']t (?:able|allowed) to|did ?n[o']t|have ?n[o']t|has ?n[o']t|unable to|not able to|not allowed to) (?:actually )?(?:run|execute|test)|(?:was|were|been) ?n[o']t (?:run|executed|tested)|not (?:been )?(?:run|executed|tested)|untested|(?:running|run) (?:was|were) (?:denied|refused|blocked))/i;
const RUN_FAILED = /^(?:error|failed|not run|couldn't|the user denied|interrupted)\b|\bexited with code [1-9]\b/i;
// Tools that can't have run anything. Any other tool (delegate's sub-agent, an MCP or saved tool, the browser) might
// have, so the check stays out of those tasks.
const RUNS_NOTHING = new Set(['write_file', 'edit_file', 'read_file', 'list_dir', 'search_files', 'update_plan', 'recall', 'remember', 'more_tools', 'web_search', 'fetch_url', 'research']);
export function outputWithoutRun(answer, msgs = []) {
  const text = String(answer || '');
  const claim = text.match(SHOWS_OUTPUT);
  if (!claim || SAYS_NOT_RUN.test(text)) return null;
  let codeWritten = false, runTried = false;
  for (const m of msgs) {
    if (m.role === 'tool' && ['run_command', 'run_python'].includes(m.tool_name)) {
      runTried = true;
      if (!RUN_FAILED.test(String(m.content || '').trim())) return null;
    }
    for (const c of m.tool_calls || []) {
      const name = c.function?.name;
      if (!RUNS_NOTHING.has(name) && !['run_command', 'run_python'].includes(name)) return null;
      let a = c.function?.arguments || {};
      if (typeof a === 'string') { try { a = JSON.parse(a); } catch { a = {}; } }
      if (['write_file', 'edit_file'].includes(name) && CODE_FILE.test(String(a.path || ''))) codeWritten = true;
    }
  }
  return runTried || codeWritten ? claim[0].replace(/\s*```$/, '').trim().slice(0, 60) : null;
}

// Tests that never load the code they are for (2026-11-14 c-write-tests: asked for tests of cart.js, the agent
// pasted a copy of total() into cart.test.js, so the tests passed and could never catch a bug in cart.js).
// files: { path: content } of the test files written this turn. Returns { test, target } or null.
export function testsSkipTarget(request, files = {}) {
  const req = String(request);
  if (!/\btests?\b/i.test(req)) return null;
  const targets = [...new Set([...req.matchAll(/\b([\w-]+)\.(js|mjs|cjs|ts|py)\b/gi)].map((m) => m[1]).filter((t) => !/test|spec/i.test(t)))];
  if (!targets.length) return null;
  for (const [file, text] of Object.entries(files)) {
    if (!/test|spec/i.test(file)) continue;
    const loads = (t) => new RegExp(`(?:from|import|require\\()\\s*['"][./\\w-]*\\b${t}(?:\\.\\w+)?['"]|^\\s*(?:from|import)\\s+${t}\\b`, 'mi').test(text);
    const target = targets.find((t) => !loads(t));
    if (target && !targets.some(loads)) return { test: file, target };
  }
  return null;
}

export function missingBudgetTotal(request, answer) {
  if (!BUDGET.test(String(request))) return false;
  // 2026-11-14 c-write-tests: "Write cart.test.js ... exactly $50, discount pushing an order under $50" is a
  // coding request whose dollar amounts are test cases, not the user's budget.
  if (/\b(write|fix|add|change|refactor|test)\b[^\n]{0,80}\.(?:js|mjs|ts|py|java|go|rs|rb|cs|cpp)\b|\bnode \S+\.(?:js|mjs)\b|\bunit tests?\b/i.test(String(request))) return false;
  // 2026-11-10: "best-rated games on sale for under $10, list 5" caps each alternative, not the lot: the
  // answer got a pointless "Total: $36.60". Only when the request ranks alternatives and names no whole.
  if (PER_ITEM.test(String(request)) && !WHOLE.test(String(request))) return false;
  const a = String(answer || '');
  const prices = new Set((a.match(/\$\s?\d[\d,]*(?:\.\d\d)?/g) || []).map((p) => p.replace(/\s/g, '')));
  if (prices.size < 2) return false;
  return !/\b(total|totals|totaling|sum|comes? to|adds? up|altogether|in all|grand)\b[^\n]{0,40}\$\s?\d|\$\s?\d[\d,]*(?:\.\d\d)?\s*(?:\*\*)?\s*(?:total|in all|altogether|for (?:everything|the (?:week|whole|trip)))/i.test(a);
}
// Asked for the total ("tell me the flights, times and total"), the answer gives prices but never says
// which one is the total: act-13's Google Flights answer listed three fares, "$357" to "$547", and no
// total (2026-11-02). Only with a price in the answer; a budget is missingBudgetTotal's.
export function missingTotal(request, answer) {
  if (!/\b(?:the|a|its|my|me the) total\b|\btotal (?:price|cost|due|amount)\b|\band total\b/i.test(String(request)) || BUDGET.test(String(request))) return false;
  const a = String(answer || '').split(/\n\s*\*\*Sources\*\*/)[0];
  if (!/\$\s?\d/.test(a)) return false;
  // A "Total" column or a "Monthly Totals" heading over the prices counts (l4-expenses-clean, l7-anywhere).
  if (/^\s*\|.*\btotals?\b.*\|\s*$/im.test(a) || /^\s*(?:#+|\*\*)[^\n]*\btotals?\b/im.test(a)) return false;
  return !/\btotals?\b[^\n]{0,40}\$\s?\d|\$\s?\d[\d,]*(?:\.\d\d)?[^\n]{0,30}\btotals?\b/i.test(a);
}
// Asked for the cheapest, the answer's price for a business can't be above a price in the same unit on
// that business's own page: a gym search gave Planet Fitness at "$29.99/mo" (the page's BEST VALUE
// plan) while the same page listed CLASSIC "$15/mo, No Commitment" (2026-10-22). `pages` is
// [{ url, text }] the agent read. Returns [{ name, said, lower, url }].
const CHEAP_REQUEST = /\b(cheap|cheapest|cheaper|lowest|least expensive|inexpensive|affordable|budget|best price|best deal|low[- ]cost)\b/i;
const unitPrices = (s) => [...String(s).matchAll(/\$\s?(\d[\d,]*(?:\.\d\d)?)\s*(?:\/\s*|per\s+|a\s+)(mo|month|night|nt|yr|year|wk|week|hr|hour)\b/gi)]
  .map((m) => ({ v: Number(m[1].replace(/,/g, '')), unit: { mo: 'month', nt: 'night', yr: 'year', wk: 'week', hr: 'hour' }[m[2].toLowerCase()] || m[2].toLowerCase(), text: `$${m[1]}/${m[2]}` }));
// Asked for the newest one, the answer names a model the pages it read show a newer one of: goal-n2's
// phone table gave the iPhone 15 Pro Max and Pixel 8 Pro (from memory) after reading Apple's iPhone 18 Pro
// page (2026-11-06). A model is a product name and its number ("iPhone 15", "Pixel 8", "Galaxy S24");
// a newer one is the same name with a higher number, up to 6 more. Returns [{ said, newer }].
// Not "the latest news" or "the most recent CVEs": events, not product models.
const NEWEST = /\b(newest|latest|this year'?s)\b(?!\s+(?:news|updates?|info(?:rmation)?|developments?|reports?|data|statistics|figures|numbers|scores?|results?|headlines|stories|articles|posts?|episodes?|cves?|vulnerabilit(?:y|ies)|events?)\b)/i;
const MODEL = /\b((?:[A-Z]|i[A-Z])[A-Za-z]{2,}) ([A-Z]?)(\d{1,3})(?![\d.,%$:])\b/g;
// Names before a number that aren't products: dates, places in a list, parts of a trip or a text.
const NOT_MODEL = /^(jan(uary)?|feb(ruary)?|mar(ch)?|apr(il)?|may|june?|july?|aug(ust)?|sept?(ember)?|oct(ober)?|nov(ember)?|dec(ember)?|mon(day)?|tue(sday)?|wed(nesday)?|thu(rsday)?|fri(day)?|sat(urday)?|sun(day)?|day|week|chapter|page|step|part|route|highway|interstate|exit|season|episode|room|gate|terminal|level|grade|section|article|item|mission|flight|suite|unit|floor|apt|apartment|building|lot|row|seat|platform|track|line|bus|zone|ward|district|precinct|figure|table|stage|phase|round|game|tier|filled|found|tried|cvss|epss|score|rating|rank|class|type|size|category|top|under|over|about|only|than|and|the|for|with|from|after|before)$/i;
export function newerModel(request, answer, evidence) {
  if (!NEWEST.test(String(request || ''))) return [];
  const a = String(answer || '').split(/\n\s*\*\*Sources\*\*/)[0];
  const seen = new Map();
  for (const m of String(evidence || '').matchAll(MODEL)) {
    if (NOT_MODEL.test(m[1])) continue;
    const key = `${m[1].toLowerCase()} ${m[2]}`;
    seen.set(key, Math.max(seen.get(key) || 0, Number(m[3])));
  }
  const out = [];
  for (const m of a.matchAll(MODEL)) {
    const key = `${m[1].toLowerCase()} ${m[2]}`, n = Number(m[3]), top = seen.get(key) || 0;
    if (top > n && top - n <= 6 && !out.some((o) => o.key === key) && !new RegExp(`\\b${m[1]} ${m[2]}${top}\\b`, 'i').test(a)) out.push({ key, said: m[0], newer: `${m[1]} ${m[2]}${top}` });
  }
  return out.map(({ said, newer }) => ({ said, newer }));
}
export function missedCheaper(request, answer, pages) {
  if (!CHEAP_REQUEST.test(String(request))) return [];
  const a = String(answer || '');
  const out = [];
  for (const p of pages || []) {
    let host = '';
    try { host = new URL(p.url).hostname.replace(/^www\./, '').split('.').slice(-2)[0]; } catch { continue; }
    if (host.length < 5) continue;
    const lines = a.split('\n').filter((l) => l.toLowerCase().replace(/[^a-z0-9]/g, '').includes(host));
    const said = unitPrices(lines.join('\n'));
    if (!said.length) continue;
    // Not fees and add-ons ("Parking $10/night", "add PF+ for $5/mo").
    const onPage = unitPrices(p.text.replace(/[^\n]{0,30}\b(parking|fees?|tax(es)?|deposit|pets?|add(-?on)?|upgrade|wi-?fi|breakfast|insurance|rental|towels?|locker|guest pass|surcharge)\b[^\n$]{0,20}\$\s?\d[\d,]*(?:\.\d\d)?\s*(?:\/\s*|per\s+|a\s+)\w+/gi, ' '));
    for (const unit of new Set(said.map((x) => x.unit))) {
      const low = Math.min(...said.filter((x) => x.unit === unit).map((x) => x.v));
      const lower = onPage.filter((x) => x.unit === unit && x.v > 0 && x.v < low * 0.95).sort((x, y) => x.v - y.v)[0];
      if (lower && !a.includes(`$${lower.text.slice(1).split('/')[0]}`) && !out.some((o) => o.lower === lower.text && o.name === host)) out.push({ name: host, said: `$${low}/${unit}`, lower: lower.text, url: p.url });
    }
  }
  return out;
}
// A reply sent with a question to the user that gives them none of what was found: goal-6's flight errand
// read eight fares with times and a link, asked which return the user wanted, and its whole reply was
// "Waiting for your response on which option you prefer. The search results show $357 round-trip deals..."
// with no times and no link (2026-10-31). True when the tools returned links and the reply, short, has none
// and lists nothing (l2-booking's reply listed the restaurant, address and time it found: that's findings).
export function bareWaitingReply(answer, evidence) {
  const a = String(answer || '').replace(/<think>[\s\S]*?<\/think>/g, '').trim();
  if (!a || a.length > 600 || /https?:\/\//.test(a)) return false;
  if ((a.match(/^\s*([-*•]|\d+[.)])\s+\S/gm) || []).length >= 2) return false;
  return /https?:\/\//.test(String(evidence || ''));
}
// A lookup ended on a question about what the request meant, before anything was searched: "Which Springfield
// are you flying from? SPI or SGF?" with no search run (lessons 7 and 9, on both llama.cpp b12098 and b13435:
// Nov 29, Dec 2, Dec 15, Dec 17-18), sometimes with airport codes made up in the question. Search tools take a
// name as written (Google Flights turns a city into its airports), so the search comes first and a question can
// follow with the results. True when the request asks to find or price something, nothing that looks anything up
// ran (`toolsUsed`: the names of the tools this turn called), and the reply, with no prices or links in it, ends
// by asking or waiting.
const LOOKUP_ASK = /\b(find|search|look ?up|look for|cheap(?:er|est|ly)?|lowest|compare|how much|costs?|prices?|fares?|fly|flights?|hotels?)\b/i;
const NOT_LOOKUPS = new Set(['ask_user', 'recall', 'remember', 'playbook', 'update_plan', 'more_tools', 'wait', 'task_trace']);
const ASKS_BACK = /\?\s*$|\b(waiting for (you|your)|once you (confirm|tell me|let me know|specify)|before i (can )?(search|look|find|check|start)|let me know which|please (confirm|specify|clarify))\b/i;
export function asksBeforeSearching(request, answer, toolsUsed = []) {
  if (!LOOKUP_ASK.test(String(request || '')) || actsOnSite(request)) return false;
  if (toolsUsed.some((n) => !NOT_LOOKUPS.has(n))) return false;
  const s = String(answer || '').replace(/<think>[\s\S]*?<\/think>/g, '').split(/\n\s*\*\*Sources\*\*/)[0].trim();
  if (!s || /\$\s?\d|https?:\/\//.test(s)) return false;
  return ASKS_BACK.test(s.split('\n').map((l) => l.trim()).filter(Boolean).slice(-3).join('\n'));
}
// Waiting on a sign-in, the reply drops the prices the user asked for though the agent read some:
// a-target-checkout read the cart ($29.99, $16.99, $50.50 estimated total), then ended on "The user
// has been asked to sign in. I'll wait..." with no total (act-21, 2026-11-05). A sign-in reached
// before anything priced was read (a bank balance) has nothing to give, so it isn't asked.
export function signInDropsPrices(request, answer, evidence) {
  if (!/\b(total|price|prices|cost|costs|how much)\b/i.test(String(request))) return false;
  const a = String(answer || '').replace(/<think>[\s\S]*?<\/think>/g, '');
  return !/\$\s?\d/.test(a) && /\$\s?\d/.test(String(evidence || ''));
}
// An answer that ends by saying what the agent will do next, without doing it: "None of these have
// overwhelmingly positive reviews. Let me search for better options... </think>" ended the dentist
// lesson's first try with no phone numbers (l4-dentists failed its first try 4 times, 2026-10-22).
// Its last line announces a step (reasoning tags ignored) and it's short enough to be a progress note.
export function announcesNextStep(answer) {
  const s = String(answer || '').replace(/<\/?think>/g, '').trim();
  if (!s || s.length > 2500) return false;
  const last = s.split('\n').map((l) => l.trim()).filter(Boolean).pop() || '';
  // Closing lines of a finished answer, not a next step.
  if (/\b(let me know|i'?ll (remind|let you know|keep (an eye|watching|you posted)|be (happy|glad))|i will (remind|let you know))\b/i.test(last)) return false;
  // A question to the user ("I need to clarify the timing first: ... Would you like me to book...?").
  if (/\?\s*\**\s*$|\bwould you like\b|\bdo you want\b|\bshould i\b/i.test(last)) return false;
  return /^(?:\*\*)?(?:now,? |next,? |first,? |ok(?:ay)?,? )?(?:let me|let's|i'll|i will|i need to|i'm going to|i am going to|i should|next,? i)\b/i.test(last.replace(/^[-*•\d.)\s]+/, ''))
    || /[.!]\s*(?:now,? )?(?:let me|i'll|i will|i need to)\b[^.!?\n]*[.:…]*\s*$/i.test(last);
}
// Hotels the answer names that no tool result has: an answer listed "Hampton Inn & Suites Albuquerque
// Airport... Price: Listed in search results" when no result had it (2026-10-22). A hotel counts as
// found when its first distinctive word (the brand: Hampton, Quality, Red Roof) is in what the agent
// read and at least half its words are. Names are the bold ones with a lodging word.
const LODGING = /\b(inn|hotel|suites?|lodge|motel|resort|hostel|studios?|extended stay|travelodge|rodeway|hampton|marriott|hilton|hyatt|sheraton|westin|courtyard|holiday|best western|la quinta|days inn|super 8|motel 6)\b/i;
const NAME_FILLER = new Set(['the', 'hotel', 'hotels', 'inn', 'suites', 'suite', 'and', 'by', 'at', 'of', 'new', 'mexico', 'nm', 'downtown', 'airport']);
export function inventedHotels(answer, toolText) {
  const text = String(toolText || '').toLowerCase();
  // Section headings ("Budget Hotel", "Hotel details (cheapest rated 7/10+):", "Alternative if you
  // want a nicer hotel:") aren't hotel names.
  const heading = (n) => /:\s*$/.test(n) || /^(hotels?|budget|alternative|cheapest|best|top|option|pick|area|nicer|recommended|my pick|value)\b/i.test(n) || /\b(details|options|picks?|recommendations?|rated)\b/i.test(n);
  const names = [...new Set([...String(answer || '').matchAll(/\*\*([^*\n]{4,90})\*\*/g)].map((m) => m[1].replace(/^\d+[.)]\s*/, '').trim()).filter((n) => LODGING.test(n) && !heading(n)).map((n) => n.replace(/\s*[|:–—-]\s.*$/, '').trim()))];
  return names.filter((n) => {
    const words = n.toLowerCase().replace(/[^a-z0-9& ]/g, ' ').split(/\s+/).filter((w) => w.length >= 3 && !NAME_FILLER.has(w));
    if (!words.length) return false;
    const found = words.filter((w) => text.includes(w)).length;
    return !text.includes(words[0]) || found < Math.ceil(words.length / 2);
  });
}
// Links no source had, still in the answer after the fact-check send-back: the agent made up
// wyndhamhotels.com and booking links for hotels it had real links for (2026-10-24). Each made-up link
// is swapped for the link a result gave beside the same name (the words around the link in the answer
// line); one with no clear match stays, flagged. Returns { text, swapped: [{ from, to }] }.
const LINK_RE = /https?:\/\/[^\s)\]>"'`|*]+/g;
const GENERIC = new Set([...NAME_FILLER, 'night', 'nights', 'total', 'rated', 'rating', 'reviews', 'price', 'about', 'from', 'with', 'link', 'book', 'here', 'free', 'cancellation', 'per', 'for', 'and', 'stay', 'room', 'rooms', 'guest', 'favorite', 'listing', 'pay', 'now', 'later']);
const nameWords = (s) => [...new Set(String(s).toLowerCase().replace(LINK_RE, ' ').replace(/[^a-z0-9& ]/g, ' ').split(/\s+/).filter((w) => w.length >= 3 && !/^\d+$/.test(w) && !GENERIC.has(w)))];
export function realLinks(answer, evidence, badLinks) {
  const bad = new Set(badLinks || []);
  const lines = String(evidence || '').split('\n');
  const sourced = [];
  // A link's name is on its line or the two before it, back to the previous link (another place's).
  lines.forEach((l, i) => {
    const before = [lines[i - 2], lines[i - 1]].filter((p) => p != null);
    while (before.some((p) => /https?:\/\//.test(p))) before.shift();
    for (const m of l.matchAll(LINK_RE)) sourced.push({ url: m[0].replace(/[.,;:!]+$/, ''), near: `${before.join(' ')} ${l}`.toLowerCase() });
  });
  const swapped = [];
  const host = (u) => { try { return new URL(u).hostname.replace(/^www\./, ''); } catch { return ''; } };
  const text = String(answer || '').split('\n').map((line) => line.replace(LINK_RE, (raw) => {
    const url = raw.replace(/[.,;:!]+$/, '');
    if (!bad.has(url)) return raw;
    // A link stitched from real ones: browse-r6's Home Depot answer put one drill's name part with
    // another product's number, and its Open Library answer made /books/OL26782050M of a link that had
    // that key only in its query (2026-11-02). The longest distinctive part (a name part of 25+
    // characters, or an ID with a digit) found in exactly one link from the same site picks it.
    let parts = [];
    try { parts = new URL(url).pathname.split('/').map((p) => decodeURIComponent(p)).filter((p) => p.length >= 25 || (p.length >= 6 && /\d/.test(p) && /[a-z]/i.test(p))).sort((a, b) => b.length - a.length); } catch { parts = []; }
    for (const p of parts) {
      const hits = [...new Set(sourced.filter((s) => s.url !== url && host(s.url) === host(url) && decodeURIComponent(s.url).includes(p)).map((s) => s.url))];
      if (hits.length === 1) { swapped.push({ from: url, to: hits[0] }); return hits[0] + raw.slice(url.length); }
    }
    const words = nameWords(line);
    if (words.length < 2) return raw;
    const scored = sourced.filter((s) => s.url !== url).map((s) => ({ ...s, n: words.filter((w) => s.near.includes(w)).length })).sort((a, b) => b.n - a.n);
    const [best, next] = scored;
    // A clear match: most of the name, and more of it than any other link has.
    if (!best || best.n < Math.max(2, Math.ceil(words.length / 2)) || (next && next.n === best.n && next.url !== best.url)) return raw;
    swapped.push({ from: url, to: best.url });
    return best.url + raw.slice(url.length);
  })).join('\n');
  return { text, swapped };
}
export function onlyInFile(request, answer, written) {
  const m = String(request).match(COUNTED);
  if (!m || !written) return false;
  const n = Number(m[1]) || NUMBER_WORDS[m[1].toLowerCase()];
  return n >= 3 && itemCount(answer) < n && itemCount(written) >= n;
}

// The same, lost another way: the full answer was given, a note sent the agent back (an unfinished plan), and its last
// answer was only "Done. The 8 interview questions and answers are complete and ready to use." (l6-interview, 2026-12-20).
// The user reads the last answer. 1 of 2,911 saved answers had this, and that one was wrong.
export const onlyInDraft = (request, answer, drafts = []) => drafts.some((d) => onlyInFile(request, answer, d));

// A final answer is for the user: reasoning that leaked into it ("Let me compile a corrected
// summary… </think>") and a lead-in about the revision ("Now I have the correct information. Let me
// update the summary:") are removed when real content follows.
export function cleanAnswer(text) {
  let s = String(text || '');
  const end = s.lastIndexOf('</think>');
  if (end >= 0 && s.slice(end + 8).trim().length > 80) s = s.slice(end + 8);
  s = s.replace(/^\s*<think>[\s\S]*?<\/think>\s*/, '');
  const lead = /^\s*(?:[^\n]{0,300}?\b(?:let me|i'll|i will|i need to|i now have|now i have|now i can|here is the corrected|here's the corrected)\b[^\n]*\n+)+/i;
  const m = s.match(lead);
  if (m && s.length - m[0].length > 80 && m[0].length < 500) s = s.slice(m[0].length).replace(/^\s*-{3,}\s*\n/, '');
  // A revision that opens by re-checking its sources ("Looking back at the Hulu help page, it clearly
  // states: … Now I can provide the corrected summary…") starts at the corrected summary.
  // So does one that reports its check to the fact checker ("Based on my review of the official sources,
  // I can confirm the following details are present in the evidence: … Here is the final summary:").
  if (/^\s*(looking back|on review|reviewing|after (re-?)?checking|re-?checking|i (re-?read|re-?checked|checked|verified|can confirm|see|notice)|based on my (review|check|verification)\b[^\n]{0,80}\b(i can confirm|present in|in the evidence)|the [\w.+ ]{1,40} (page|source|help center) (confirms|shows|clearly))/i.test(s)) {
    const lines = s.split('\n');
    const at = lines.findIndex((l, i) => i > 0 && /\b(corrected|updated|revised|final) (summary|answer|table|comparison|list)\b/i.test(l));
    if (at > 0 && lines.slice(at).join('\n').trim().length > 80) {
      const from = /^\s*(now )?(i can|i'll|here is|here's|below is)\b/i.test(lines[at]) || /\b(here is|here's|below is)\b[^\n]{0,60}:\s*$/i.test(lines[at]) ? at + 1 : at;
      s = lines.slice(from).join('\n').replace(/^\s*-{3,}\s*\n/, '');
    }
  }
  // A revision's note about itself ("Fixed. The file is now complete and accurate. Here's your final
  // day-by-day plan:", 2026-10-22) isn't for the user: the answer starts after it.
  const fix = s.match(/^\s*(?:\*\*)?(?:fixed|corrected|all fixed|all corrected)(?:\*\*)?[.!:,][^\n]{0,200}\n+/i);
  if (fix && s.length - fix[0].length > 80) s = s.slice(fix[0].length);
  // "**Final Answer:**" headings (a gym answer opened with two of them, 2026-10-22).
  s = s.replace(/^(?:\s*(?:#+\s*)?(?:\*\*)?final answer:?(?:\*\*)?:?[ \t]*\n+)+/i, '');
  // The same heading under a draft ("I can see from weather.gov that Monday's high is 74°F … Final
  // answer:" then the two lines asked for; "… Here is the corrected answer:" under a self-check's notes,
  // goal-10, 2026-11-01): the answer is what follows the last such line.
  const heads = [...s.matchAll(/\n[ \t]*(?:#+[ \t]*)?(?:\*\*)?(?:final answer|here(?: is|'s) (?:the|my) (?:corrected|final|updated|revised) answer)(?:\*\*)?:?(?:\*\*)?[ \t]*\n+/gi)];
  const head = heads.at(-1);
  if (head && s.slice(head.index + head[0].length).trim().length > 40) s = s.slice(head.index + head[0].length);
  // A draft above "Let me provide the answer now." (a flu-shot answer showed its notes, that line and
  // "---", then the real answer, 2026-10-23): the answer is what follows, when that is the longer part.
  // 2026-11-14 g-pizza-under-20: the announcement can end a sentence of the draft ("All three are under $20 for a
  // large pizza. Let me present the answer with the links to their ordering pages.").
  const turn = s.match(/\n[ \t]*(?:[^\n]{0,240}?[.!]\s+)?(?:now,? )?(?:let me|i'll|i will) (?:now )?(?:provide|give|write|present|put together)\b[^\n]{0,80}\n+(?:[ \t]*-{3,}[ \t]*\n+)?/i);
  if (turn && s.length - turn.index - turn[0].length > Math.max(200, turn.index)) s = s.slice(turn.index + turn[0].length);
  // A last line written as one more cell under a table ("| Cheapest: Kroger", goal-7's eggs, 2026-11-01)
  // shows as a broken table row: it's a line of its own, under the table.
  s = s.replace(/((?:^|\n)[ \t]*\|[^\n]*\|[^\n]*\|[ \t]*)\n[ \t]*\|[ \t]*([^|\n]*[^|\s-][^|\n]*?)[ \t]*\|?[ \t]*$/, '$1\n\n$2');
  return s.trim();
}

// Never confidently wrong: prices, phone numbers, times and open days that still match no source after
// the agent's one fact-check send-back are named under the answer, so the user knows which details to
// check instead of trusting them all alike (9 of 417 recent lesson answers, 2026-10-23). Values the
// answer already calls estimates aren't listed. Returns the note, or ''.
const UNCONFIRMED_KINDS = /^(price|time|open days|phone number.*|scope|copy|estimate|admission|application status|network scope|unbacked change|booking channel|wrong area)$/;
export const UNCONFIRMED_MARK = '**Not confirmed by a source:**';
export function unconfirmedNote(claims) {
  const left = (claims || []).filter((c) => UNCONFIRMED_KINDS.test(c.kind) && !c.approx);
  if (!left.length) return '';
  const unique = [...new Map(left.map(c => [c.value, c])).values()];
  const shown = unique.slice(0, 6).map((c) => c.note ? c.note : `${c.value}${/^phone number of another place/.test(c.kind) ? ' (the source gives it for another place)' : ''}`);
  return `${UNCONFIRMED_MARK} ${shown.join(', ')}${unique.length > 6 ? ` and ${unique.length - 6} more` : ''}. Check ${left.length > 1 ? 'these' : 'this'} before relying on ${left.length > 1 ? 'them' : 'it'}.`;
}
