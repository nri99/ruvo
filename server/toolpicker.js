// Fewer, better tool choices for a small model. A 9B model picks worse from ~60 tools than from 15, so:
// 1. shortlist(): at the start of a task, the tools its words call for (plus a small always-on set)
//    are picked by keywords, without the model, so it costs nothing. Only the General role is
//    shortlisted; other roles already have short lists.
// 2. more_tools (tools.js): the escape hatch. A wrong shortlist costs one step, not the task.
// 3. The plan: for 3+ step tasks the agent names each step's tool in update_plan (agent.js prompt).
// 4. hintFor(): after a tool call, a one-line tip when a dedicated tool does that job exactly
//    (loan math written in Python -> money, Google Maps for a dentist -> places). The tip also adds
//    that tool to the shortlist. Each tip is given once per task.
// The shortlist is fixed for the task (it only grows), so the prompt cache stays valid.

// playbook joins when a playbook matches the task (agent.js loadTaskContext), and save_tool when the task
// is about code: in every saved run neither save_tool nor watch_price was called, and playbook twice, yet
// they and the playbook list cost ~1,100 tokens on every step (2026-11-07).
const ALWAYS = ['read_file', 'write_file', 'edit_file', 'list_dir', 'update_plan', 'remember', 'recall', 'ask_user', 'web_search', 'fetch_url', 'research', 'run_python', 'more_tools'];

// The same job on many things (for_each): "each invoice", "all the receipts in this folder", "sort the reviews by topic",
// "list every fee in the lease". Not "every morning" or "each month": those are schedules and prices.
const READ_ONE_BY_ONE = 'files?|invoices?|receipts?|bills?|pdfs?|documents?|docs|pages?|reviews?|comments?|rows?|messages?|links?|urls?|articles?|resum[eé]s?|cvs|contracts?|leases?|agreements?|statements?|letters?|responses?|transcripts?|chapters?|scans?|forms?|tickets?|complaints?|quotes?|reports?';
const FOUND_IN_THEM = 'fees?|deadlines?|due dates?|obligations?|clauses?|penalt(?:y|ies)|charges?|names?|amounts?|dates?|risks?';
// The same question for many files, rows or passages. "each" alone is no sign of it: it stood in 76 of 355 saved requests, nearly
// all about something else (2026-12-24), so it counts only before things that are read one by one, and never in a coding task.
export const MANY_THINGS = new RegExp(String.raw`^(?![\s\S]*(?:\bsrc[\\/]|\bbugs?\b|\brefactor|\bunit tests?\b|\b[\w-]+\.(?:m?js|tsx?|py|rs|go|java|cpp?)\b))[\s\S]*?(?:`
  + String.raw`\b(?:each|every)\s+(?:single\s+|one of (?:the|my|these|those)\s+)?(?:[a-z]+\s+)?(?:${READ_ONE_BY_ONE}|${FOUND_IN_THEM})\b`
  + String.raw`|\ball\s+(?:of\s+)?(?:(?:the|my|these|those|its|\d+)\s+)*(?:[a-z]+\s+)?(?:${READ_ONE_BY_ONE}|${FOUND_IN_THEM})\b`
  + String.raw`|\b(?:my|the|these|those|has|have|with|are)\s+(?!(?:1|2)\s)\d{1,5}\s+(?:[a-z]+\s+)?(?:${READ_ONE_BY_ONE})\b|\b(?:these|those)\s+(?:${READ_ONE_BY_ONE})\b`
  + String.raw`|\b(?:folder|directory|batch|pile|stack)\s+(?:of|full of|with)\b|\b(?:${READ_ONE_BY_ONE})\s+(?:folder|directory)\b|\bfolder\s+(?:${READ_ONE_BY_ONE})\b`
  + String.raw`|\b(?:categori[sz]e|classify)\b|\b(?:label|tag)\s+(?:each|every|all|them|these|those|the|my)\b)`, 'i');

// [name, words that call for it, tools]
export const GROUPS = [
  ['many items', MANY_THINGS, ['for_each', 'read_document', 'create_document']],
  // Prices for a trip come from deal_search and travel_agent; the trip planners, the calendar, weather,
  // directions and money join when the task's words ask for them (a rental car search carried ~2,900
  // tokens of them on every step, 2026-11-07).
  ['travel', /\b(flights?|fly|airfare|airport|hotels?|motels?|lodging|stay|rental car|rent a car|car rental|turo|trip|vacation|getaway|itinerary|travel|cruise|airbnb)\b/i, ['deal_search', 'travel_agent']],
  // "Where can I go for cheap in March?" named no flight, hotel or trip, so no travel tool was offered (2026-12-23).
  ['somewhere to go', /\bwhere (can|could|should|to) (i |we )?(go|fly|travel|visit)\b|\b(go|get away|escape|take (me|us|my \w+)) somewhere\b|\b(places?|somewhere|destinations?) to (go|visit|fly|travel)\b|\b(weekend|week|few days) (away|off somewhere)\b|\bsurprise me with\b|\banniversary\b/i, ['deal_search', 'travel_agent']],
  ['trip plan', /\b(itinerar\w*|plan (my|a|the|our) (\d+ |two |three |four |five )?(trip|day|days|weekend|visit|stay|time)|fits? around|flight times|day trips?|things to do|what to do|activities|sightseeing|schedule for|\d+[- ]days? (in|at)|visit\w*)\b/i, ['itinerary', 'day_trip', 'dates', 'weather', 'directions']],
  ['groceries', /\b(free (food|meals?|items?)|freebies?|food deals?|bogo|buy one get one|coupons?|weekly ads?|grocer(y|ies)|supermarkets?|publix|winn-?dixie|aldi|kroger|safeway|walmart|target|on sale)\b/i, ['deal_search', 'places', 'dates']],
  // Gas prices near a place: deal_search kind gas (gas.js).
  ['gas', /\b(gas (prices?|stations?)|(cheap|cheapest|regular|premium|unleaded) gas|diesel|fuel prices?|petrol)\b/i, ['deal_search', 'places']],
  // One item's price at stores ("which store has the PS5 cheapest"): deal_search kind product.
  ['shopping', /\b(cheapest|lowest price|best price|price (of|for|at|on)|how much (is|are|does|do)|in stock|which store|best buy|amazon|walmart|target|costco|home depot|lowe'?s|on sale)\b/i, ['deal_search']],
  ['browser', /\b(website|site|web ?page|https?:\/\/|www\.|\.com\b|browser|sign ?in|log ?in|account|book(ing)?|reserve|order|buy|checkout|cart|form|fill out|apply|portal|click|tabs?|switch tab|new tab|infinite scroll|product grid)\b/i, ['browser_open', 'browser_read', 'browser_data', 'browser_click', 'browser_type', 'browser_scroll', 'browser_back', 'browser_look', 'request_sign_in']],
  ['timing', /\b(wait\s+\d+|wait for|pause\s+\d+|sleep|seconds?|video|trailer|playback|watch\w*)\b/i, ['wait']],
  // Forms and uploads only for tasks that fill something in: an eBay search got fill_form, browser_upload
  // and download_file (~620 tokens a step) for its ".com".
  ['forms', /\b(forms?|fill (in|out)|apply|application|sign ?up|register|book\w*|reserv\w*|checkout|check out|place (the |an )?order|upload|attach|resum[eé]|résumé|cv|cover letter)\b/i, ['fill_form', 'browser_upload']],
  ['download', /\b(download|save (the |a |it )?(file|pdf|page)|pdf|csv|xlsx?|spreadsheet|dataset)\b/i, ['download_file']],
  // Money math, not every price: "price" and "$" alone gave an eBay search the money and units tools
  // (~1,100 tokens a step); no saved run called money for a price lookup (2026-11-07).
  // Kept for worked-out prices: "cheaper per ounce", "by how much", "over a year", "VAT", "break even"
  // (lessons that called money in saved runs: l2-coffee, l3-bill-dates, l4-cables, l4-return, l8-bakery...).
  ['offer comparison', /\b(compare|comparison)\b[\s\S]{0,80}\b(prices?|plans?|offers?|ratings?|review counts?)\b|\b(phone plans?|priced offers?)\b/i, ['money']],
  ['money', /\b(loan|mortgage|interest|apr|monthly payments?|payments? (of|per|each|a month)|budget|savings?|save up|invest|split|tip|tax|vat|afford|exchange rate|currency|convert \$?\d|euros?|€|pesos?|yen|pounds? sterling|percent|salary|paycheck|debt|credit card|refinanc\w*|raise|increase|discount|profit|roi|margin|resale|resell\w*|arbitrage|flip(ping|s)?|break[- ]even|restocking|per (person|hour|hr|night|item|month|year|unit|ounce|oz|pound|lb|gram|kg|liter|litre|gallon|foot|ft)|by how much|in total|total cost|cost in total|over (a|one|two|three|\d+) (years?|months?)|how much (will|would|do|does|did|can|should) (i|we|you|it|they|each)|each pays|owe)\b|%|€|\bcheaper\b(?=[\s\S]*\$\s?\d)|\$\s?\d[\s\S]*\bcheaper\b/i, ['money']], // the user's own transactions and records: 'spending' and 'bills'
  ['flip alerts', /\b(flip alert|arbitrage|resell\w*|resale (value|price|profit)|sold comps?|craigslist|buy it now|snipe|price watch|watch_price|price drop)\b/i, ['deal_search', 'watch_price', 'money']],
  ['code', /\b(script|code|python|program|automat\w*|reusable|save (it |this )?as a tool)\b/i, ['save_tool']],
  ['spending', /\b(spend(ing)?|spent|statement|transactions?|bank export|ofx|qfx|subscriptions?|recurring|charges?|categor)/i, ['transactions', 'records', 'read_document', 'create_document']],
  ['bills', /\b(bills?|due|renewals?|warrant(y|ies)|insurance|polic(y|ies)|appointments?|birthdays?|anniversar|subscriptions?|what'?s coming up)\b/i, ['records', 'schedule', 'dates']],
  ['schedule', /\b(remind|reminder|every (day|morning|night|week|month|monday|tuesday|wednesday|thursday|friday|saturday|sunday|weekday)|daily|weekly|monthly|tomorrow at|schedule|alarm|notify me|alert me)\b/i, ['schedule', 'dates']],
  ['dates', /\b(days? (before|after|until|from)|weeks? (before|after)|months? (before|after|between)|deadline|due date|notice|move out|lease ends?|hired|since|accru\w*|pto|vacation days|anniversary|expires?|this (friday|monday|tuesday|wednesday|thursday|saturday|sunday)|next (week|month)|how many days|calendar|holidays?|time (in|zone)|what time|timezone|o'?clock|free (time|slot|block)|when am i free|open slot|availability|available (time|slot)|\d+[- ]minute (slot|block|meeting)|late fees?|grace period)\b|\bpa(y|ying|id) (my |the )?(rent |bill |it )?(late|on the \d{1,2}(st|nd|rd|th)?)\b/i, ['dates', 'money']],
  ['weather', /\b(weather|forecast|rain|snow|temperature|hot|cold|storm|hurricane)\b/i, ['weather']],
  ['places', /\b(near(by| me)?|closest|nearest|around here|in town|dentists?|doctors?|pharmac|clinic|urgent care|hospital|mechanic|vet|grocer|gym|restaurants?|coffee|store|shop|salon|barber|laundr|gas station)\b/i, ['places', 'directions']],
  ['directions', /\b(drive|driving|miles (from|to|between)|how far|distance|directions|route|commute)\b/i, ['directions']],
  // Conversions, not every unit named: "1-gallon milk" and "miles" got the units tool before.
  ['units', /\b(convert\w*|conversions?|metric|imperial|celsius|fahrenheit)\b|°[cf]\b|\bper (ounce|oz|pound|lb|gram|kg|liter|litre|ml|gallon)\b|\bhow many (cups?|tbsp|tablespoons?|teaspoons?|grams?|kg|kilos?|pounds?|lbs?|ounces?|oz|liters?|litres?|gallons?|ml|km|kilometers?|miles?|inches|feet|meters?|square)\b|\b(in|to|into) (cups?|tbsp|tablespoons?|teaspoons?|grams?|kg|kilos?|kilograms?|pounds?|lbs?|ounces?|oz|liters?|litres?|ml|gallons?|km|kilometers?|miles?|inches|feet|meters?|cm|centimeters?|sq ?ft|square (feet|meters))\b/i, ['units']],
  ['recipe scaling', /\b(recipes?|ingredients?|servings?|shopping list)\b/i, ['units']],
  ['web tables', /\b(web table|paginated|pagination|several pages|across.*pages|total.*column|sum.*column)\b/i, ['browser_open','browser_read','browser_data','browser_click']],
  ['lookup', /\b(who (is|was)|what (is|was|are) (a|an|the)|define|definition|meaning of|what does .* mean|history of|recalls?|vin\b|medicine|medication|drug|dosage|dose|side effects|ibuprofen|tylenol|acetaminophen|advil|aspirin|github|repo|repository|issues?|pull requests?|arxiv|openalex|scholar|patents?|prior art|similar to|pubmed|europepmc|unpaywall|doi\b|paper|citations?|clinical trial|npm|pypi|hacker news|stack ?overflow|stack ?exchange|sec\b|edgar|10-k|10-q|8-k|reddit|youtube|transcript|bluesky|bsky|mastodon|fediverse|common ?crawl|court ?listener|case law|docket|openstreetmap|nominatim|wayback|archive|site_dive|sitemap|llms\.txt|news|cache|lookup)\b/i, ['lookup']],
  ['jobs', /\b(jobs?|hiring|career|resume|résumé|cv\b|cover letter|interview|apply|application|linkedin|salary)\b/i, ['job_search', 'job_hunt', 'job_applications', 'read_document', 'create_document', 'search_my_files']],
  ['image and captions', /\b(ocr|scanned|receipt|images?|pictures?|photos?|transcripts?|captions?|vtt|srt)\b|\.(png|jpe?g|bmp|tiff?|gif|webp|heic|heif|avif)\b/i, ['read_document']],
  ['batch files', /\b(exif|date taken|organize (my |the )?(photos|pictures|files)|sort (my |the )?(photos|pictures)|rename.*photos|batch plan)\b/i, ['search_files']],
  ['documents', /\b(docx?|word document|excel|xlsx|spreadsheet|pdf|powerpoint|pptx|slides?|report|document|invoice|lease|contract|handbook|policy|letter|meal plan|tracker)\b/i, ['read_document', 'create_document', 'search_my_files']],
  ['my files', /\b(my (files|documents|folder|notes|records|resume|lease|contract|downloads|desktop|pictures|photos)|on my (pc|computer)|in my (folder|workspace))\b/i, ['search_my_files', 'read_document', 'search_files', 'run_command']],
  // An email address given as a detail ("phone 850-555-0100 and email test@example.com", "my email
  // address") isn't a task about mail: a booking got the email tool for that (2026-10-31).
  ['email', /\b(inbox|gmail|outlook|mail from|reply to|draft)\b|(?<!\b(and|or|phone|name)[\s,]+)\be-?mails?\b(?!\s+address)/i, ['email']],
  ['security', /\b(cves?|cve-\d{4}|vulnerab\w*|exploit(ed|s|ation)?|kev|epss|cvss|patch(es|ed)?|whois|rdap|dns|spf|dmarc|dkim|subdomains?|ssl|tls|certificates?|security headers?|hsts|phishing|spoof\w*|open ports?|ports? (scan|check)|ports? (are |is )?(open|listening|exposed)|registrars?|registrants?|domain (registration|expir\w*)|ip address(es)?|\d{1,3}(\.\d{1,3}){3}|firewall|osint|threat intel\w*|ioc|attack surface|harden\w*)\b|\b(check|audit|assess|scan|secure|protect)\b[^.?!\n]{0,40}\b(domain|website|site|server|network|router)\b/i, ['security']], // not "cybersecurity jobs"
  ['disk usage', /\b(disk (?:space|usage)|drive space|storage space|what.*(?:using|taking up).*space|largest folders?|folder sizes?|where.*space.*go)\b/i, ['search_files','pc_health']],
  ['pc', /\b(pc|computer|laptop|windows|disk|drive space|ram|cpu|gpu|driver|slow|crash|error|install|uninstall|update|powershell|command|script|code|program|python|bug|folder|files?|temp(erature)?s?|overheat\w*|hot)\b/i, ['run_command', 'pc_health', 'search_files', 'list_dir', 'delegate']],
  // Ruvo's own upkeep (maintenance.js): a better local model, a backup.
  ['upkeep', /\b(better|newer|best|faster|smarter|bigger) (local |ai )?models?\b|\bmodels? (that|which) (fit|run)|\bllm\b|\bback ?up\b|\bbackups?\b/i, ['model_scout', 'backup']],
  ['desktop', /\b(app|application|window|open (word|excel|notepad|settings|outlook)|desktop|click (on|the) (button|menu)|control panel|settings)\b/i, ['desktop_windows', 'desktop_read', 'desktop_click', 'desktop_type', 'desktop_keys', 'desktop_launch', 'desktop_look']],
  ['research', /\b(research|compare|comparison|best|review|reviews|vs\.?|versus|options|news|latest|sources?|report on|look into|find out)\b/i, ['download_file', 'read_document', 'delegate', 'lookup']],
  ['wait', /\b(keep (checking|searching|trying)|all night|until (it|you|the price)|monitor|watch (the|for|it))\b/i, ['wait', 'watch_price']],
];

// The tools for a task (names), or null when the shortlist would be most of them anyway.
export function shortlist(text, available) {
  const t = String(text || '');
  const picked = new Set(ALWAYS);
  const groups = [];
  for (const [name, re, tools] of GROUPS) if (re.test(t)) { groups.push(name); tools.forEach((x) => picked.add(x)); }
  const names = available.filter((n) => picked.has(n) || n.startsWith('my_'));
  if (names.length >= available.length * 0.8) return null;
  return { names, groups };
}

// A question that already holds the figures to decide between (lesson 10): "one site says $146, another
// says $131, which should I book?". An agent given that once searched Booking.com itself, priced a
// different hotel and called the user's $131 outdated. True when the request has 2+ dollar amounts,
// asks for a choice, and asks for no lookup and no files.
export const GIVEN_FIGURES_SKIP = ['deal_search', 'travel_agent', 'watch_price', 'web_search', 'fetch_url', 'browser_open', 'search_my_files', 'job_search', 'job_hunt', 'job_applications'];
export function givenFigures(text) {
  const t = String(text || '');
  if ((t.match(/\$\s?\d/g) || []).length < 2) return false;
  if (!/\b(which (one |site |plan |option |deal |offer )?(should|is|would|do)|which is (cheaper|better)|better deal|is it worth|should i (book|buy|choose|pick|go with|take|get))\b/i.test(t)) return false;
  return !/\b(find|search|look ?up|look for|check (online|the web|prices|current|again)|latest|today'?s price|current price|my (files|documents|folder)|workspace)\b|\.(csv|docx?|pdf|txt|xlsx?)\b|https?:/i.test(t);
}

// Tools for a more_tools request: the groups its words match, or everything.
export function expand(need, available) {
  const s = shortlist(need, available);
  const extra = s ? GROUPS.filter(([, re]) => re.test(String(need || ''))).flatMap(([, , tools]) => tools) : available;
  return extra.length ? [...new Set(extra)].filter((n) => available.includes(n)) : available;
}

// [tool, test(name, args, request), tip]
const HINTS = [
  // Read one by one, the first files are forgotten by the tenth (their text is cut from a small model's history).
  ['for_each', (n, a, req) => ['read_document', 'read_file'].includes(n) && MANY_THINGS.test(req) && /\.(pdf|docx?|txt|md|csv|tsv|xlsx?|html?|eml|png|jpe?g)$/i.test(a.path || '') && !/\b(code|script|function|bug|test)s?\b/i.test(req), 'This task asks the same of many files, rows or passages. for_each does it in one call: items (the folder, a pattern like "folder/*.pdf", the sheet or the long document), instruction, and fields (the columns). It reads every one completely and adds up the totals itself.'],
  ['search_files',(n,a,req)=>n==='run_command'&&/\b(disk space|drive space|storage|largest folders?|folder sizes?|using.*space|taking up.*space)\b/i.test(req),'Use search_files mode usage: inventory all drives, then measure one root with a bounded deadline and explicit unexplained bytes. Recursive shell totals can time out and miss other roots.'],
  // Asked to find a posting and fill its application, j-help-desk searched the web and opened six postings
  // by hand and ran out of time without filling one (apply-i2, 2026-11-06); job_hunt does both in one call.
  ['job_hunt', (n, a, req) => ['web_search', 'job_search', 'browser_open', 'fetch_url'].includes(n) && /\bfill (in|out)\b|\bapply (to|for)\b|\bapplication form\b|\bits application\b/i.test(req) && /\bjobs?\b|posting|hiring|greenhouse|lever|ashby/i.test(`${a.query || ''} ${a.url || ''} ${a.titles || ''} ${req}`), 'job_hunt finds current postings (Greenhouse, Lever and Ashby forms first) and, given profile_file, fills the best one with the saved answers itself, trying up to 3 and stopping before Submit. Call job_hunt with titles, location and profile_file now instead of searching and filling by hand.'],
  ['money', (n, a) => n === 'run_python' && /\*\*\s*-?\s*\(?\s*n\b|\*\*\s*-\w+|amortiz|monthly_payment|pmt\(|\(1\s*\+\s*r\)|exchange|fx_rate|usd_to|to_usd|tip\s*=|split/i.test(a.code || ''), 'The money tool does loan payments (amortize returns the full payoff ledger, including extra payments and the smaller final payment), savings growth, bill splits with tax and tip, percent change and currency conversion exactly, with the inputs shown. Use it for the money math in this task.'],
  ['units', (n, a) => n === 'run_python' && /\b(2\.54|0\.4535|453\.59|1\.609|0\.6213|3\.785|28\.349|236\.58|9\s*\/\s*5|5\s*\/\s*9)\b/.test(a.code || ''), 'The units tool converts lengths, weights, volumes, temperatures and cooking cups to grams exactly. Use it for conversions.'],
  ['places', (n, a) => ['browser_open', 'fetch_url'].includes(n) && /google\.[a-z.]+\/maps|maps\.google|yelp\.com|yellowpages/i.test(a.url || ''), 'The places tool lists nearby businesses with address, phone and hours (OpenStreetMap) in one call, without a maps page.'],
  ['places', (n, a) => n === 'web_search' && (/\b(near me|nearby|closest)\b/i.test(a.query || '') || /\bnear [A-Z]/.test(a.query || '')) && !/\b(jobs?|hiring|apartments?|homes?|houses?|rent|hotels?|flights?)\b/i.test(a.query || ''), 'For nearby businesses, the places tool gives names, addresses, phones and hours in one call; keep web_search for reviews and ratings.'],
  ['lookup', (n, a) => ['browser_open', 'fetch_url'].includes(n) && /wikipedia\.org\/wiki/i.test(a.url || ''), 'lookup kind "wiki" returns a Wikipedia summary with its link directly.'],
  ['lookup', (n, a) => n === 'web_search' && /\brecalls?\b/i.test(a.query || '') && /\b(19|20)\d\d\b/.test(a.query || ''), 'lookup kind "recalls" gives the official NHTSA recall list for a year, make and model.'],
  ['lookup', (n, a) => n === 'web_search' && /\b(define|definition of|meaning of|what does \w+ mean)\b/i.test(a.query || ''), 'lookup kind "define" gives dictionary definitions directly.'],
  ['lookup', (n, a) => n === 'web_search' && /\b(dosage|dose|side effects|how often can i take|max(imum)? (per|a) day)\b/i.test(a.query || ''), 'lookup kind "drug" gives the medicine\'s FDA label (uses, warnings, directions).'],
  ['dates', (n, a) => n === 'web_search' && /\b(time (is it )?in|time zone|holidays? (in|for|20\d\d))\b/i.test(a.query || ''), 'The dates tool has holidays (any country and year) and time_in (the time now in a city and the hour difference).'],
  ['dates', (n, a) => n === 'run_python' && /timedelta|relativedelta|calendar\.|monthrange/.test(a.code || ''), 'The dates tool does calendar math exactly (add, between, occurrences); hand-written date loops have skipped months before.'],
  ['money', (n, a) => n === 'web_search' && /\b(exchange rate|convert \d|usd to|to usd|in dollars)\b/i.test(a.query || ''), 'money action "convert" gives today\'s market exchange rate and the converted amount.'],
  ['weather', (n, a) => ['web_search', 'browser_open', 'fetch_url'].includes(n) && /\bweather|forecast\b|wttr\.in|weather\.com|accuweather/i.test(`${a.query || ''} ${a.url || ''}`), 'The weather tool gives the exact forecast (high, low, rain chance) for any city.'],
  // A first look is fine, but "make sure" and booked flights are the travel agent's job (an agent asked to
  // double-check the cheapest flight spent 12 minutes re-reading Kayak and Google Flights instead).
  ['travel_agent', (n, a, req) => n === 'deal_search' && /\b(make sure|for sure|definitely|double[- ]check|already booked|flights? (are|is) (already )?booked|whole trip|plan (my|a|the) trip)\b/i.test(req), 'This request wants the thorough search: run travel_agent now (stay with car=true for booked flights; flight or trip for the cheapest for sure), then answer from both.'],
  ['deal_search', (n, a) => n === 'browser_open' && /kayak\.com\/(cars|flights)|google\.com\/travel\/flights|booking\.com\/searchresults/i.test(a.url || ''), 'deal_search reads this same search (and a second site) as a ready table in seconds; use the browser for booking pages and sites it doesn\'t cover.'],
  // "The newest iPhone" priced by a model number from memory: goal-5 priced the iPhone 15 and Pixel 8 when
  // the stores sold the 18 and 11, and found out only after its page limit (2026-10-31).
  ['web_search', (n, a, req) => n === 'deal_search' && /\b(newest|latest|current|most recent)\b/i.test(req) && /\d/.test(a.query || ''), 'You named a model number from memory, and what you remember as the newest model may be years out of date. Search the maker\'s current lineup first (e.g. "<brand> phones lineup site:<maker\'s store>"), then price the model it lists as newest.'],
];

// Tools a tool result sends the agent to ("Call the security tool instead", "go through the security
// tool"). They join the shortlist: sec-2 (2026-10-31) was told seven times to call security, which
// wasn't on its list, and kept searching.
export function namedTools(text, available) {
  const names = [...String(text || '').matchAll(/\b(?:call|use|run|through|try) the ([a-z_]+) tool\b/gi)].map((m) => m[1].toLowerCase());
  return [...new Set(names)].filter((n) => available.includes(n));
}

// A tip for a better tool after this call, or null. `given` is the task's Set of tips already given.
/**
 * Reading one after another in a task that asks the same of many: page 2 of a long document, or a second file among many of its
 * kind. The tip after page 1 was ignored (the 9B read nine pages of an agreement and left out 5 of 14 fees), and so, at times,
 * was a call turned back with a ready one (it wrote its own script, then opened 60 files; both 2026-12-24). So the agent reads
 * them all at once itself (readManyNow in agent.js); the text is for when that can't be done. Said once a task: the same file
 * asked for again is read. reads: the full paths read so far; folder(file): { n, bytes } of the files of its kind beside it.
 */
export function manyFirst(name, args, request, { file, reads, folder }) {
  if (!['read_file', 'read_document'].includes(name) || args.find || !MANY_THINGS.test(String(request || '')) || !/\.(pdf|docx?|odt|rtf|txt|md|csv|tsv|xlsx?|html?|eml|png|jpe?g)$/i.test(file)) return null;
  const further = Number(args.start_line) > 1 || Number(args.offset) > 0 || Number(args.start_page) > 1, ext = file.match(/\.[a-z]+$/i)[0], whole = reads.includes(file) && further;
  const dir = file.replace(/[\\/][^\\/]*$/, ''), another = !reads.includes(file) && reads.some((r) => r.replace(/[\\/][^\\/]*$/, '') === dir && r.toLowerCase().endsWith(ext.toLowerCase()));
  if (!whole && !another) return null;
  // Three short letters are better read as they are; many, or a few long ones, are forgotten.
  const { n = 0, bytes = 0 } = whole ? {} : folder(file);
  if (!whole && n < 6 && !(n >= 3 && bytes > 25000 && /\.(txt|md|csv|tsv|html?|eml)$/i.test(ext))) return null;
  const items = whole ? file : `${dir}/*${ext}`;
  return { whole, items, n, text: `Not read yet: ${whole ? 'this is a further part of a long file' : `this is the second of ${n} files`}, and read one after another the first is forgotten by the last. Call for_each once instead. It reads every ${whole ? 'part' : 'file'} completely, checks each value and adds up: ${JSON.stringify({ items, instruction: String(request).replace(/\s+/g, ' ').trim().slice(0, 300), fields: whole ? 'finding; amount (money)' : 'date (date); total (money); kind (one / two / other)' })}. Change the fields to the columns this question needs. (If you really need only this one ${whole ? 'part' : 'file'}, ask for it again.)` };
}

export function hintFor(name, args, request, available, given) {
  for (const [tool, test, tip] of HINTS) {
    if (tool === name || given.has(tip) || !available.includes(tool)) continue;
    let hit = false;
    try { hit = test(name, args || {}, String(request || '')); } catch { hit = false; }
    if (hit) { given.add(tip); return { tool, tip: `[Ruvo tip] ${tip}` }; }
  }
  return null;
}
