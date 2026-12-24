// web_search query fixes. Run: node scripts/search-test.mjs
import { freshYear } from '../server/search.js';

let failed = 0;
const check = (name, ok) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}`); if (!ok) failed++; };
const now = new Date('2026-10-22T12:00:00');

// A meal plan's searches asked for "2024" grocery prices in 2026 (2026-10-22).
check('"Publix weekly ad 2024" in 2026: searched as 2026', freshYear('Publix weekly ad 2024 prices', 'Plan meals under $40', now).query === 'Publix weekly ad 2026 prices');
check('the replaced year is reported', freshYear('best budget meals 2025', '', now).from === '2025');
check('a year the user asked about stays', freshYear('2024 election results Florida', 'Who won Florida in 2024?', now).query === '2024 election results Florida');
check('this year and next year stay', freshYear('CompTIA CySA+ price 2026 2027', '', now).from === '');

// A quoted name must be in the result (engines ignore the quotes).
const { relevant } = await import('../server/search.js');
const ranches = [{ title: 'Best ranches near Albuquerque', snippet: 'Ranch stays in New Mexico', url: 'https://x.com/ranches' }, { title: 'Tuktu Ranch glamping', snippet: 'Tent camping in Rio Rancho', url: 'https://airbnb.com/rooms/1' }, { title: 'Tuktu-Ranch reviews', snippet: '', url: 'https://tuktu-ranch.com' }];
check('quoted name: only results that have it', relevant('"Tuktu Ranch" Rio Rancho', ranches).length === 2);
check('quoted name no result has: results kept', relevant('"Zzyzx Lodge" Rio Rancho', ranches).length > 0);
// A 3-letter word ("SOC") counts as one of the query's words: with it, a result matching only one word
// goes (a planted bug that dropped 3-letter words went unnoticed, mutate.mjs 2026-10-31).
{
  const soc = [{ title: 'SOC Analyst - Springfield, FL', snippet: '', url: 'https://jobs.example.com/1' }, { title: 'Analyst jobs in Springfield', snippet: '', url: 'https://jobs.example.com/2' }, { title: 'Springfield weather', snippet: '', url: 'https://wx.example.com/3' }];
  const kept = relevant('SOC analyst Springfield', soc).map((r) => r.url.slice(-1));
  check('a 3-letter word counts: two-word matches stay, the one-word match goes, best first', kept.join() === '1,2', kept.join());
}
check('an old year stays (history, not the cutoff)', freshYear('Springfield hurricane 2004 Ivan', '', now).query === 'Springfield hurricane 2004 Ivan');
check('taxes are filed for last year: "2025 tax brackets" stays', freshYear('2025 tax brackets single filer', 'Do my taxes', now).from === '');
check('a season range stays', freshYear('NBA 2025-26 schedule', '', now).from === '');
check('a number inside a word is not a year', freshYear('RTX 2025X review', '', now).query === 'RTX 2025X review');

// A PS5 "current price" came from a snippet dated Mar 30, 2026, read in October (2026-10-22).
const { staleNote } = await import('../server/search.js');
check('a snippet dated 7 months ago says so', /7 months old/.test(staleNote({ snippet: 'Mar 30, 2026 ... $649 from Amazon, opens in a new tab.' }, now)));
check('a result date over a year ago says so', /1 year old/.test(staleNote({ date: 'Jun 23, 2025', snippet: '' }, now)));
check('a recent snippet: nothing added', staleNote({ snippet: 'Oct 2, 2026 ... PS5 Slim $499 at Walmart' }, now) === '');
check('a date later in the snippet text is not its date', staleNote({ snippet: 'The PS5 launched worldwide, and prices rose on Aug 21, 2025 for...' }, now) === '');
check('no date: nothing added', staleNote({ snippet: 'PlayStation 5 Console (Slim) · $649.99.' }, now) === '');

// The search budget: passing lessons never needed more than 21; runs with 26+ all timed out.
const { searchBudget, SEARCH_NUDGE, SEARCH_LIMIT } = await import('../server/search.js');
check('search 1 and search 20: no note, not stopped', searchBudget(1).note === '' && !searchBudget(SEARCH_NUDGE).stop && searchBudget(SEARCH_NUDGE).note === '');
check('search 21: searched, with a note to answer soon', !searchBudget(SEARCH_NUDGE + 1).stop && /Search 21 of at most 30/.test(searchBudget(SEARCH_NUDGE + 1).note));
check('search 30 still runs; 31 is stopped with a way to answer', !searchBudget(SEARCH_LIMIT).stop && searchBudget(SEARCH_LIMIT + 1).stop && /say plainly what you couldn't confirm/.test(searchBudget(SEARCH_LIMIT + 1).note));
check('the limit stays above the most any passing lesson used (21)', SEARCH_LIMIT > 21 && SEARCH_NUDGE >= 15);

// The organization's own site is marked (rome2rio's $1 fare beat cabq.gov's "Zero Fares", 2026-10-23).
const { officialNote } = await import('../server/search.js');
const off = (url, q) => officialNote({ url }, q) === ' [official site]';
check('official: a .gov site', off('https://www.cabq.gov/transit', 'ABQ airport to Old Town bus'));
check('official: a domain spelled from the query words', off('https://www.springfieldlighthouse.org/page/visit', 'Springfield Lighthouse hours tickets') && off('https://www.cityofspringfield.com/x', 'city of springfield council meeting'));
check('official: a city word alone is not enough', !off('https://www.springfield.com/x', 'Springfield Lighthouse hours'));
check('official: aggregators are not', !off('https://www.rome2rio.com/a', 'ABQ airport to Old Town bus') && !off('not a url', 'x'));

// Reading DuckDuckGo's page (parseDdg). Its real bot-check page (scripts/fixtures/ddg-captcha.html, what
// this computer got on 2026-10-24) must be recognized, not read as "no results"; a results page is
// built here in DuckDuckGo's layout, with an ad and a redirect link.
{
  const fs = await import('node:fs');
  const { parseDdg } = await import('../server/search.js');
  const captcha = fs.readFileSync(new URL('./fixtures/ddg-captcha.html', import.meta.url), 'utf8');
  check('DuckDuckGo\'s real bot check is recognized', (() => { try { parseDdg(captcha); return false; } catch (e) { return /captcha/i.test(e.message); } })());
  const block = (href, title, snip) => `<div class="result results_links results_links_deep web-result"><h2><a rel="nofollow" class="result__a" href="${href}">${title}</a></h2><a class="result__snippet" href="${href}">${snip}</a></div>`;
  const page = `<html>${block('//duckduckgo.com/l/?uddg=https%3A%2F%2Fwww.goldengate.org%2Ftoll%2F&amp;rut=x', 'Tolls &amp; Payment | Golden Gate', 'The toll is &#36;9.75 for FasTrak&#x2F;cars.')}${block('https://duckduckgo.com/y.js?ad_domain=x', 'Ad: Cheap Tolls', 'Sponsored')}${block('https://en.wikipedia.org/wiki/Golden_Gate_Bridge', 'Golden Gate Bridge - Wikipedia', 'A suspension bridge spanning the Golden Gate.')}</html>`;
  const r = parseDdg(page);
  check('results: the ad is left out, the rest kept in order', r.length === 2 && /goldengate\.org/.test(r[0].url) && /wikipedia/.test(r[1].url));
  check('results: the redirect link is the real page', r[0].url === 'https://www.goldengate.org/toll/');
  check('results: titles and snippets are decoded', r[0].title === 'Tolls & Payment | Golden Gate' && /\$9\.75 for FasTrak\/cars/.test(r[0].snippet));
  const { relevant, strongMatches } = await import('../server/search.js');
  const res = [{ title: 'Southern Dental Associates Springfield', snippet: 'dentist', url: 'https://sda.example' }, { title: 'Georgia Southern University', snippet: 'college', url: 'https://gsu.example' }, { title: 'Dental care Springfield', snippet: 'Southern Dental', url: 'https://x.example' }];
  check('relevance: results matching only one word go when others match more', relevant('Southern Dental Associates Springfield', res).every((x) => !/Georgia/.test(x.title)) && strongMatches('Southern Dental Associates Springfield', res) === 2);
  const three = [{ title: 'Blue Ridge Parkway camping', snippet: '', url: 'https://a.example' }, { title: 'Blue cheese recipes', snippet: '', url: 'https://b.example' }];
  check('relevance: a three-word search drops one-word matches too', relevant('Blue Ridge camping', three).length === 1);
const filler = [{ title: 'Nature', snippet: 'Trees', url: 'https://a.example' }, { title: 'Crispy Fish Cakes', snippet: 'Recipe', url: 'https://b.example' }];
check('relevance: filler with none of the words is nothing, one real match stays', relevant('Anovasolutions company official website', filler).length === 0 && relevant('Anovasolutions company official website', [...filler, { title: 'Anova Solutions | IT services', snippet: '', url: 'https://anovasolutions.com' }]).length === 1);
}

// Reading by question (bestPassages, formatPassages): real Wikipedia articles as the API returns them, with
// SimpleQA questions whose answers sit deep in them (scripts/eval/webqa-tasks.mjs).
{
  const { bestPassages, formatPassages, parseResults } = await import('../server/search.js');
  const fs = await import('node:fs');
  const page = (name) => fs.readFileSync(new URL(`./fixtures/page-${name}.txt`, import.meta.url), 'utf8');
  const lamps = bestPassages(page('Cape_Hatteras_Lighthouse'), 'How many lamps did the original Cape Hatteras Lighthouse contain?');
  check('lighthouse (12,500 characters): the part with "18 lamps" (at 3,774) comes back', lamps.some((p) => /18 lamps/.test(p.text)));
  const award = bestPassages(page('IEEE_Frank_Rosenblatt_Award'), 'Who received the IEEE Frank Rosenblatt Award in 2010?');
  check('award list: the part with "2010: Michio Sugeno"', award.some((p) => /2010: Michio Sugeno/.test(p.text)));
  const bu = page('James_Buchanan');
  const born = bestPassages(bu, 'Which U.S. president was the last one to be born in the 18th century? James Buchanan birth born');
  check('a 64,000-character article: the part with his birth (1791) is among the 5 kept', born.some((p) => /born .*1791/.test(p.text) && p.at > 2000));
  check('at most 5 parts, in page order, each about 700 characters', born.length <= 5 && born.every((p, i) => !i || born[i - 1].at < p.at) && born.every((p) => p.text.length <= 700));
  check('each part starts where it says (its offset reads on from it)', born.every((p) => bu.slice(p.at, p.at + 40) === p.text.slice(0, 40)));
  check('question words alone match nothing', bestPassages(bu, 'Who was it, and when?').length === 0);
  check('a 5-letter word matches by its stem ("award" finds "awards"), a short one only whole ("art" not "party")', bestPassages(`Past awards went to many.${' x'.repeat(340)}\n\nThe party was late.${' y'.repeat(340)}`, 'award art').map((p) => p.text.slice(0, 25)).join() === 'Past awards went to many.');
  check('accents and case are ignored ("Garçons" finds "Garcons")', bestPassages('Junya Watanabe joined Comme des Garcons in 1984.\n\nOther text.', 'Comme des Garçons') .length === 1);
  check('a quoted phrase found as written ranks first', bestPassages('The lamp was red.\n\nNotes on fresnel lens types and red lamps.\n\nThe "red lamp" district.', '"red lamp" history', { count: 1 })[0].text.includes('"red lamp"'));
  const shown = formatPassages('https://en.wikipedia.org/wiki/X', 'X', page('Cape_Hatteras_Lighthouse'), 'original lamps');
  check('formatted: each part with its offset, and how to read on', /^URL: .*\nTitle: X\n(Page starts: [^\n]+\n)?The \d parts of this page \(12541 characters\)/.test(shown) && /\[at 3774\]/.test(shown) && /fetch_url with offset/.test(shown));
  // browse-hard-6: a PyPI page searched for "version" (its start and the "--version" command it matched).
  const pypi = 'ontobdc 0.26.2\n\nOntoBDC (Ontology-Based Datasets & Containers)\n\npip install ontobdc\n' + 'x '.repeat(7000) + '\nIntent Check installed version; Command ontobdc --version | -v\n';
  check('formatted: the page\'s first lines come with parts found further down', /Page starts: ontobdc 0\.26\.2 \| OntoBDC \(Ontology-Based Datasets & Containers\) \| pip install ontobdc/.test(formatPassages('https://pypi.org/project/ontobdc/', 'ontobdc · PyPI', pypi, 'version')));
  check('nothing matching: says so and gives the start', /^URL[\s\S]*Nothing on this page \(\d+ characters\) matches "zebra quantum"/.test(formatPassages('u', 't', page('Cape_Hatteras_Lighthouse'), 'zebra quantum')));
  const listed = parseResults('1. IEEE Frank Rosenblatt Award - Wikipedia\n   https://en.wikipedia.org/wiki/IEEE_Frank_Rosenblatt_Award\n   The IEEE Frank Rosenblatt Award is a Technical Field Award\n2. Recipients\n   https://cis.ieee.org/awards\n   ');
  check('search results read back for the research tool', listed.length === 2 && listed[0].url === 'https://en.wikipedia.org/wiki/IEEE_Frank_Rosenblatt_Award' && listed[1].title === 'Recipients');
  // A real web_search result (the web-finding baseline, 2026-10-30): 8 results, with notes in their titles.
  const real = parseResults(fs.readFileSync(new URL('./fixtures/search-rosenblatt.txt', import.meta.url), 'utf8'));
  check('a real result list reads back whole (8, with links)', real.length === 8 && real.every((x) => /^https:\/\//.test(x.url)) && real[1].url.endsWith('/IEEE_Frank_Rosenblatt_Award'));
  const { researchPages } = await import('../server/tools.js');
  const other = [{ title: 'Wiki again', url: 'https://en.wikipedia.org/wiki/IEEE_Frank_Rosenblatt_Award/#Recipients' }, { title: 'B', url: 'https://b.example/' }, { title: 'C', url: 'https://c.example' }];
  const picked = researchPages([real, other]);
  check('research reads each query\'s best results in turn, 5 at most', picked.length === 5 && picked[0].url === real[0].url && picked[1].title === 'Wiki again');
  check('research reads a page once (a #part or slash is the same page)', picked.filter((p) => /wiki\/IEEE_Frank/.test(p.url)).length === 1);
  check('research skips pages that failed this task', !researchPages([real], (u) => /arxiv/.test(u)).some((p) => /arxiv/.test(p.url)));
  check('research with no results reads nothing', researchPages([[], []]).length === 0);
  const concrete = {title:'Episode cast and credits',url:'https://credits.example/episode/credits'};
  const social = {title:'Actor name',url:'https://www.instagram.com/popular/actor-name/'};
  check('research reads a concrete source before social keyword landing pages', researchPages([[social, concrete]], () => false, 1)[0] === concrete);
  check('research keeps ordinary social posts as concrete sources', researchPages([[{title:'Published post',url:'https://www.instagram.com/p/abc123/'}, concrete]], () => false, 1)[0].title === 'Published post');
  check('research can still read a landing when it is the only source', researchPages([[social]], () => false, 1)[0] === social);
  check('research never restores a failed landing as fallback', researchPages([[social]], () => true).length === 0);
  check('research respects the read cap and deduplicates deferred landings', researchPages([[social,social,concrete]], () => false, 2).length === 2);

}

// Sites' search addresses (sites.js searchTemplate): what agents typed into live sites' search boxes in the
// browser-use benchmark (2026-10-30) and the address each site went to.
{
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const { searchTemplate, searchUrl, learnSearch, searchAddress } = await import('../server/sites.js');
  const real = JSON.parse(fs.readFileSync(new URL('./fixtures/search-addresses.json', import.meta.url), 'utf8'));
  const t = (task, re) => { const r = real.find((x) => x.task === task && (!re || re.test(x.url))); return r && searchTemplate(r.url, r.typed); };
  check('REI, Target, USAJobs, IMDb: the search key becomes {q}', t('b-rei') === 'https://www.rei.com/search?q={q}' && t('b-target') === 'https://www.target.com/s?searchTerm={q}' && t('b-usajobs') === 'https://www.usajobs.gov/search/results/?k={q}' && t('b-imdb', /find/) === 'https://www.imdb.com/find/?q={q}');
  check('eBay: tracking dropped, the rest kept', t('b-ebay') === 'https://www.ebay.com/sch/i.html?_nkw={q}&_sacat=0');
  check('Home Depot\'s redirect to a category page is not a search address', t('b-homedepot', /searchRedirect/) === null);
  check('a make picked from a list is not either (fueleconomy.gov)', real.filter((x) => x.task === 'b-fueleconomy').every((x) => searchTemplate(x.url, x.typed) === null));
  check('an article or a home page the search led to is not either', t('b-wiki') === null && t('b-npm') === null);
  const rei = real.find((x) => x.task === 'b-rei');
  check('filled in again, it is the address the site itself went to', searchUrl(t('b-rei'), rei.typed) === rei.url && searchUrl(t('b-usajobs'), 'IT Specialist') === real.find((x) => x.task === 'b-usajobs').url);
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'search-')), 'site-search.json');
  const arxiv = real.filter((x) => x.task === 'b-arxiv').map((x) => searchTemplate(x.url, x.typed)).filter(Boolean);
  for (const tpl of arxiv) learnSearch('arxiv.org', tpl, file);
  check('the general search stays over a narrower one learned later (arXiv physics)', arxiv.length === 2 && searchAddress('arxiv.org', file) === 'https://arxiv.org/search/?query={q}&searchtype=all');
  learnSearch('www.rei.com', t('b-rei'), file);
  check('kept per site, without "www."', searchAddress('www.rei.com', file) === 'https://www.rei.com/search?q={q}' && searchAddress('rei.com', file) === 'https://www.rei.com/search?q={q}');
}

// OpenTable links get the party, date and time from the request (sites.js withBookingDetails), and sign-in
// pages for a bare site name (signInUrl). Requests worded like the l2-booking lessons; "now" is a Friday,
// Oct 30 2026. No test covered either before (mutate.mjs, 2026-10-31).
{
  const { withBookingDetails, signInUrl } = await import('../server/sites.js');
  const now = new Date(2026, 9, 30, 15, 0);
  const page = 'https://www.opentable.com/r/angelenas-springfield';
  const book = (req) => withBookingDetails(page, req, now).url;
  check('opentable: "tomorrow at 7 PM" for 2', book('Book me a table for 2 at an Italian restaurant in Springfield tomorrow at 7 PM.') === `${page}?covers=2&dateTime=2026-10-31T19%3A00`);
  check('opentable: "Friday" on a Friday is next week\'s', book('Get a table for 4 on Friday at 7:30 pm') === `${page}?covers=4&dateTime=2026-11-06T19%3A30`);
  check('opentable: "Sunday" is the coming Sunday', /dateTime=2026-11-01T18%3A00/.test(book('Reserve a table for 2 on Sunday at 6 PM')));
  check('opentable: a party of 0 or 21+ isn\'t passed on', !/covers/.test(book('party of 0 tomorrow at 7 PM')) && !/covers/.test(book('party of 21 tomorrow at 7 PM')) && /covers=20/.test(book('party of 20 tomorrow at 7 PM')));
  check('opentable: a time with no day, or a day with no time, adds no date', !/dateTime/.test(book('a table for 2 at 7 PM')) && !/dateTime/.test(book('a table for 2 tomorrow')));
  check('opentable: a link that has them already, or another site, is left alone', withBookingDetails(`${page}?covers=3`, 'table for 2 tomorrow at 7 PM', now).note === '' && withBookingDetails('https://www.resy.com/x', 'table for 2 tomorrow at 7 PM', now).url === 'https://www.resy.com/x');
  check('sign-in: a bare "statefarm.com" gets www.', signInUrl('statefarm.com').startsWith('https://www.statefarm.com'));
  check('sign-in: a full sign-in address is kept as given', signInUrl('https://secure.example.com/login?x=1') === 'https://secure.example.com/login?x=1');
  check('sign-in: not a site, nothing', signInUrl('') === '' && signInUrl('localhost') === '');
}

// A remembered bot check lasts 6 hours: browse-hard-4 skipped Open Library over one 10 hours old.
{
  const { knownBlock, BLOCK_RULES } = await import('../server/sites.js');
  const seen = (hours, rules = BLOCK_RULES) => ({ 'openlibrary.org': { at: Date.now() - hours * 3600000, reason: 'the site shows a bot check', rules } });
  check('blocks: one seen 2 hours ago is still trusted', !!knownBlock('openlibrary.org', seen(2)));
  check('blocks: one seen 10 hours ago is tried again', knownBlock('openlibrary.org', seen(10)) === null);
  check('blocks: one seen with older bot-check rules is tried again', knownBlock('openlibrary.org', seen(1, BLOCK_RULES - 1)) === null);
  check('blocks: a site never blocked is not', knownBlock('target.com', seen(1)) === null);
  // The real error browse-hard-4 got when Ruvo's browser closed, and a real bot-check message.
  const { BROWSER_GONE } = await import('../server/tools.js');
  check('blocks: the browser closing is told apart from a site blocking', BROWSER_GONE.test('page.goto: Target page, context or browser has been closed') && !BROWSER_GONE.test('www.target.com: the page is nearly empty (likely a bot check or a page that needs a real browser). This site blocks automated access.') && !BROWSER_GONE.test('openlibrary.org: the site shows a bot check ("verify you are human")'));
  // The set's own wording asks for the site's controls; everyday requests don't.
  const { asksForSiteControls } = await import('../server/tools.js');
  const { BROWSE_HARD_TASKS: HARD_TASKS } = await import('./eval/browse-tasks.mjs');
  const towels = HARD_TASKS.find((t) => t.id === 'h-compare-towels').task;
  check('controls: "using each site\'s own search" asks for the box (browse-hard-5)', asksForSiteControls(towels));
  check('controls: "with the site\'s sort control", "its search box", "its form" do too', ['sort by price from low to high with the site\'s sort control', 'use its search box to find the article', 'use its form to look up recalls'].every(asksForSiteControls));
  check('controls: everyday requests don\'t', !['Find the cheapest paper towels at Target', 'search target.com for a PS5 and give me the link', 'What does the site say about returns?', 'check the store\'s hours'].some(asksForSiteControls));
  // The one-step search tip: on the front page only, never on a page opened from the results (browse-hard-6).
  const { siteSearchHint } = await import('../server/tools.js');
  const { searchAddress } = await import('../server/sites.js');
  check('search tip: not on a recipe page opened from the results', siteSearchHint('https://www.allrecipes.com/recipe/47374/easy-chicken-enchiladas/', 'find enchiladas') === '');
  if (searchAddress('allrecipes.com')) check('search tip: on the front page, with the steps the user spells out as an exception', /spelled out the steps/.test(siteSearchHint('https://www.allrecipes.com/', 'find enchiladas')));
  const recipe = HARD_TASKS.find((t) => t.id === 'h-allrecipes-recipe').task;
  check('controls: "Open allrecipes.com in the browser, search for ..." spells out the steps (browse-hard-7)', asksForSiteControls(recipe) && siteSearchHint('https://www.allrecipes.com/', recipe) === '');
  check('controls: "look it up in the browser" alone doesn\'t', !asksForSiteControls('Look up the Publix weekly ad in the browser and tell me the meat deals'));
  // browse-r2 opened guessed results addresses for "Open X in the browser, search for ..." (2026-11-01).
  const { skipsSiteSearch } = await import('../server/tools.js');
  const etsy = 'Open etsy.com in the browser, search for "leather wallet", and list 2 listings from the results with their prices and links. Don\'t buy anything.';
  const jobs = 'Open usajobs.gov in the browser, search for "IT Specialist" jobs, and list 3 job titles with their agencies and links from the results.';
  check('skip search: a guessed results address is refused, with the front page and the words to type', /^Not run: .*https:\/\/www\.etsy\.com\/ with browser_open, type "leather wallet"/.test(skipsSiteSearch('https://www.etsy.com/search?q=leather+wallet', etsy))
    && !!skipsSiteSearch('https://www.allrecipes.com/search?q=chicken%20enchiladas', recipe) && !!skipsSiteSearch('https://www.usajobs.gov/Search/Results?k=IT+Specialist', jobs));
  check('skip search: the front page, another address, or after typing on the site is fine', skipsSiteSearch('https://www.etsy.com/', etsy) === '' && skipsSiteSearch('https://www.etsy.com/search?q=wallet+card', etsy) === ''
    && skipsSiteSearch('https://www.etsy.com/search?q=leather+wallet&page=2', etsy, new Set(['etsy.com'])) === '' && skipsSiteSearch('https://www.etsy.com/search?q=leather+wallet', 'Find me a leather wallet on etsy under $40') === '');
  // browse-r6's weather task: asked to use the site's box, it opened a coordinates address instead.
  const weather = 'Open weather.gov in the browser, enter ZIP 32501 in its local forecast box, and tell me tonight\'s forecast low from the page, with the link.';
  check('skip box: an address with a query on the site is refused, with what to type', /^Not run: .*https:\/\/forecast\.weather\.gov\/ with browser_open, type "32501"/.test(skipsSiteSearch('https://forecast.weather.gov/MapClick.php?textField1=30.356&textField2=-87.214', weather)), skipsSiteSearch('https://forecast.weather.gov/MapClick.php?textField1=30.356&textField2=-87.214', weather));
  check('skip box: the front page, or after typing on the site, is fine', skipsSiteSearch('https://www.weather.gov/', weather) === '' && skipsSiteSearch('https://forecast.weather.gov/MapClick.php?lat=30.4&lon=-87.2', weather, new Set(['weather.gov'])) === '');
  // browse-hard-m1's towels (2026-11-06): "using each site's own search" with no "search for" words.
  const ownSearch = 'In the browser, find the price of a Bounty Select-A-Size paper towels pack on target.com and on walmart.com, using each site\'s own search. Give both prices with links to both products. Don\'t add anything to a cart.';
  check('skip search: "each site\'s own search" refuses a search address from memory, with the words to type', /^Not run: the user asked you to use target\.com's own search\. Open https:\/\/www\.target\.com\/ with browser_open, type "Bounty Select-A-Size paper towels"/.test(skipsSiteSearch('https://www.target.com/s?searchTerm=Bounty+Select-A-Size+paper+towels', ownSearch))
    && !!skipsSiteSearch('https://www.walmart.com/search?q=Bounty+Select-A-Size+paper+towels', ownSearch), skipsSiteSearch('https://www.target.com/s?searchTerm=Bounty+Select-A-Size+paper+towels', ownSearch));
  check('skip search: its front page, a product page, or after typing there is fine', skipsSiteSearch('https://www.target.com/', ownSearch) === '' && skipsSiteSearch('https://www.target.com/p/bounty-select-a-size/-/A-54406334', ownSearch) === ''
    && skipsSiteSearch('https://www.walmart.com/search?q=bounty', ownSearch, new Set(['walmart.com'])) === '');
  // browse-hard-5's addresses on target.com: its known search address, and the guessed one that was empty.
  const { wrongSearchAddress } = await import('../server/tools.js');
  const TARGET = 'https://www.target.com/s?searchTerm={q}';
  check('blocks: an empty guessed search address on a site with a known one isn\'t counted', wrongSearchAddress('https://www.target.com/search?searchTerm=paper+towels', TARGET));
  check('blocks: the known search address itself, a product page, or a site with none still count', !wrongSearchAddress('https://www.target.com/s?searchTerm=paper+towels&sortBy=PriceLow', TARGET) && !wrongSearchAddress('https://www.target.com/p/make-a-size-paper-towels/-/A-79727134', TARGET) && !wrongSearchAddress('https://www.target.com/search?searchTerm=x', null));
  // goal-3's weekly-ad answers for Walmart milk (lines of the real output): Walmart wasn't in them.
  const { groceryStoreNote } = await import('../server/tools.js');
  const ads = 'Weekly-ad items matching "milk" near ZIP 32501 (11 found at 5 stores: Winn-Dixie, Family Dollar, Rouses Supermarkets, Costco , BJ\'s Wholesale Club), read 12:58 PM from the stores\' own digital ads (via Flipp). Running now first, then buy-one-get-one/free, then cheapest:\n- Winn-Dixie: Promised Land Milk — BUY ONE GET ONE FREE* (through Tue, Nov 3)\n- Family Dollar: Chestnut Hill Sweetened Condensed Milk — $1.50';
  const note = groceryStoreNote(ads, 'walmart', 'milk');
  check('grocery: Walmart missing from the ads points to its own page price', /Not in this week's ads: walmart/.test(note) && /kind "product"/.test(note) && /stores "walmart"/.test(note));
  check('grocery: no note when the store is in the ads, or none was named', groceryStoreNote(ads, 'winn-dixie', 'milk') === '' && groceryStoreNote(ads, '', 'milk') === '');
  check('grocery: "No weekly-ad items" for a named store gets the note too', /walmart/.test(groceryStoreNote('No weekly-ad items matching "1-gallon milk" near 32501 right now.', 'walmart', '1-gallon milk')));
}

// A 5-letter word matches by its start ("hotel" in Hotels.com), and a word every passage has counts less
// than a rare one (planted bugs went unnoticed, mutate.mjs 2026-11-01; made-up text).
{
  const { strongMatches, bestPassages } = await import('../server/search.js');
  check('relevance: "hotel" matches "Hotels"', strongMatches('cheap hotel', [{ title: 'Hotels in Springfield', snippet: '', url: 'https://hotels.com/x' }]) === 1);
  const text = ['Springfield news. Springfield weather in Springfield today, Springfield traffic and Springfield events.', 'The old lighthouse was built in 1859 near the naval air station.', 'Springfield Beach has white sand and a fishing pier.', 'Springfield Bay is crossed by a long bridge to Gulf Breeze.'].join('\n\n');
  check('passages: the rare word outranks a word every passage has', /lighthouse/.test(bestPassages(text, 'springfield lighthouse', { count: 1, size: 100 })[0]?.text || ''));
}
// Learned site addresses (sites.js fillTemplate): place names are encoded, airport codes and dates aren't,
// and US dates come out as MM/DD/YYYY (planted bugs went unnoticed, mutate.mjs 2026-11-03).
{
  const { fillTemplate } = await import('../server/sites.js');
  const q = { from: 'PNS', to: 'DEN', where: 'New York', city: 'Denver, CO', d1: '2027-03-14', d2: '2027-03-17' };
  check('template: where and city are encoded, codes and dates are not', fillTemplate('/s/{where}/{city}?f={from}&t={to}&a={d1}&b={d2}', q) === '/s/New%20York/Denver%2C%20CO?f=PNS&t=DEN&a=2027-03-14&b=2027-03-17');
  check('template: US dates, plain and encoded', fillTemplate('{d1us}|{d2usx}', q) === '03/14/2027|03%2F17%2F2027');
}

// The whole search (webSearch) with every engine replaced, nothing sent: SearXNG's JSON, Startpage and
// Bing through a stand-in browser, DuckDuckGo and Wikipedia failing or empty. Last in this file: a
// search that worked is saved to the disk cache 5 seconds later, and the test has ended by then.
{
  const { webSearch } = await import('../server/search.js');
  delete process.env.TAVILY_API_KEY;
  delete process.env.BRAVE_API_KEY;
  const realFetch = globalThis.fetch;
  const SX = 'grand canyon south rim shuttle schedule xq71';
  globalThis.fetch = async (url) => {
    const u = String(url);
    if (/\/search\?format=json/.test(u) && u.includes(encodeURIComponent(SX))) {
      return { ok: true, status: 200, json: async () => ({ results: [
        { title: 'Grand Canyon South Rim Shuttle Bus Routes &amp; Schedule', url: 'https://www.nps.gov/grca/planyourvisit/shuttle-buses.htm', content: 'Free shuttle schedule for the South Rim: Village, Kaibab Rim and Hermit Road routes.', engines: ['google', 'bing'] },
        { title: 'South Rim shuttle schedule - Grand Canyon guide', url: 'https://www.grandcanyon.example/south-rim-shuttle', content: 'Shuttle buses on the Grand Canyon South Rim run every 15 minutes.', engines: ['duckduckgo'] },
        { title: 'Grand Canyon shuttle: South Rim schedule by season', url: 'https://travel.example/grand-canyon-shuttle', content: 'When the South Rim shuttle runs, season by season.', engines: ['brave'] },
      ] }) };
    }
    if (/\/search\?format=json/.test(u)) return { ok: false, status: 502, json: async () => ({}) };
    if (/wikipedia\.org/.test(u)) return { ok: true, status: 200, json: async () => ({ query: { search: [] } }) };
    throw new TypeError('fetch failed'); // DuckDuckGo and anything else: offline
  };
  try {
    const sx = await webSearch(SX);
    check('search: SearXNG results are listed with their titles (entities decoded), links and snippets', /^1\. Grand Canyon South Rim Shuttle Bus Routes & Schedule/m.test(sx) && /https:\/\/www\.nps\.gov\/grca\/planyourvisit\/shuttle-buses\.htm/.test(sx) && /Free shuttle schedule/.test(sx));
    // Startpage gave one result: not enough, so Bing is asked too; a Bing reader that hands back nothing
    // usable (undefined) must not break the search.
    const one = [{ title: 'Springfield Lighthouse and Maritime Museum hours', url: 'https://www.springfieldlighthouse.org/visit', snippet: 'Open daily 10 to 5.' }];
    const sp = await webSearch('springfield lighthouse museum hours xq72', { searchStartpage: async () => one, searchBing: async () => undefined });
    check('search: Startpage\'s result is kept when Bing gives back nothing usable', /Springfield Lighthouse and Maritime Museum hours/.test(sp) && /\[official site\]/.test(sp), sp);
    // Two empty Startpage answers in a row mean a block: it isn't asked again for 15 minutes.
    let asked = 0;
    const blocked = { searchStartpage: async () => { asked++; return []; } };
    for (const q of ['mesa verde cliff palace tour xq73', 'mesa verde balcony house tour xq74', 'mesa verde spruce tree house xq75']) await webSearch(q, blocked);
    check('search: after two empty Startpage answers it is skipped (not asked a third time)', asked === 2, asked);
    { // Every engine down is "not searched", an engine that answers with nothing is "no results" (2026-12-24).
      const was = globalThis.fetch;
      globalThis.fetch = async () => new Response('busy', { status: 503 });
      const down = await webSearch('zorbleflax quintupod xq81', { searchStartpage: async () => [], searchBing: async () => 'No results found. Search page said: Verify you are human' });
      check('no engine answering is told as not searched', /^NOT SEARCHED: no search engine answered/.test(down) && /does not mean there is nothing/.test(down) && !/No results found/.test(down), down);
      const none = await webSearch('zorbleflax quintupod xq82', { searchStartpage: async () => [], searchBing: async () => 'No results found. Search page said: There are no results for zorbleflax quintupod' });
      check('an engine that says there is nothing is believed', /^No results found/.test(none), none);
      globalThis.fetch = was;
    }
  } finally {
    globalThis.fetch = realFetch;
  }
}

// research's note on a century (webqa w-3564 answered Harrison, 1773, for the last president born in the
// 18th century; Buchanan, 1791, is; 2026-11-06).
{
  const { centuryNote } = await import('../server/tools.js');
  const n = centuryNote('Which U.S. president was the last one to be born in the 18th century?');
  check('century: the 18th century is 1701–1800, and "last" is the latest year in it', /1701–1800/.test(n) && /latest year/.test(n));
  check('century: written out, with "first"', /1901–2000/.test(centuryNote('Who was the first woman pilot of the twentieth century?')) && /earliest year/.test(centuryNote('Who was the first woman pilot of the twentieth century?')));
  check('century: none named, or BC, no note', centuryNote('When was the paper published?') === '' && centuryNote('Which city was founded in the 5th century BC?') === '');
}
// Crossword-clue pages echo what people typed (w-324, webqa-p2 2026-11-07: "$1.25 million" from a
// wordplays.com crossword-solver page). They are dropped from results, unless the question is a crossword.
{
  const { echoPage, parseResults } = await import('../server/search.js');
  const clue = 'https://www.wordplays.com/crossword-solver/Howard-Schultz-donated-$1.25-million-October-24,-2008-Obama-for-America';
  check('clue pages: a crossword-solver page is no source', echoPage(clue, 'Howard Schultz donation Obama 2008') && echoPage('https://www.danword.com/crossword/Starbucks_founder', 'Starbucks founder'));
  check('clue pages: news pages stay, and a crossword question keeps them', !echoPage('https://www.nytimes.com/2008/10/25/us/politics/donors.html', 'Howard Schultz donation') && !echoPage(clue, 'crossword clue for a Starbucks founder'));
  const text = `1. Howard Schultz donated $1.25 million\n   ${clue}\n   Crossword answers\n2. Obama donors list\n   https://www.opensecrets.org/donor-lookup/results?name=howard+schultz\n   Howard Schultz, Starbucks, $2,300`;
  check('clue pages: the research tool never reads one', parseResults(text).map((r) => r.url).join() === 'https://www.opensecrets.org/donor-lookup/results?name=howard+schultz');
  // Grokipedia (w-3456, webqa-p2: Darrud's population 5,171 there, 4,979 on Wikipedia): Wikipedia's article
  // of the same title is read instead.
  const grok = parseResults('1. Darrud — Grokipedia\n   https://grokipedia.com/page/darrud\n   Darrud is a city in Razavi Khorasan');
  check('grokipedia: its Wikipedia article is read instead', grok[0].url === 'https://en.wikipedia.org/wiki/darrud' && grok[0].title === 'Darrud - Wikipedia', JSON.stringify(grok));
  // 2026-11-08: changing the link cannot turn Grokipedia's snippet or timestamp into Wikipedia evidence.
  const { realSource } = await import('../server/search.js');
  const suspect = { title: 'Darrud — Grokipedia', url: 'https://grokipedia.com/page/darrud', snippet: 'The population was 5,171.', date: '2026-11-07' };
  const replacement = realSource(suspect);
  check('grokipedia: the replacement link carries no old snippet or date', replacement.url === 'https://en.wikipedia.org/wiki/darrud' && !('snippet' in replacement) && !('date' in replacement));
  check('grokipedia: parsed search results carry no old claim', !grok[0].snippet);
  check('grokipedia: rewriting leaves the original result untouched', suspect.snippet === 'The population was 5,171.' && suspect.date === '2026-11-07');
  const original = { title: 'Darrud - Wikipedia', url: 'https://en.wikipedia.org/wiki/Darrud', snippet: 'Original Wikipedia snippet', date: '2026-11-06' };
  check('other sources keep their own snippets and dates', realSource(original) === original && original.snippet === 'Original Wikipedia snippet' && original.date === '2026-11-06');
}
// A changelog passage keeps the version heading it's listed under (w-1080, webqa-p3 2026-11-08: 7-Zip's
// history.txt line about LZFSE was read without "18.01" and the answer took 18.06 from another site).
{
  const { bestPassages } = await import('../server/search.js');
  const filler = Array.from({ length: 30 }, (_, i) => `- Some bug number ${i} was fixed in the archive handler code.`).join('\n');
  const log = `18.05          2018-04-30\n-------------------------\n- Faster compression.\n\n\n18.01          2018-01-28\n-------------------------\n${filler}\n- 7-Zip now can unpack DMG archives that use LZFSE compression method.\n- Other fixes.\n\n\n17.01          2017-12-01\n- Old.`;
  const ps = bestPassages(log, 'Which 7-Zip release can unpack DMG archives that use LZFSE compression', { count: 1, size: 300 });
  check('changelog: a passage keeps the version it is listed under', ps[0] && /LZFSE/.test(ps[0].text) && /under the heading "18\.01 +2018-01-28"/.test(ps[0].text), ps[0]?.text.slice(0, 120));
}

// 2026-11-08: source headings count toward research's evidence budget too. Mock every request and page.
{
  const fs = await import('node:fs/promises');
  const os = await import('node:os');
  const path = await import('node:path');
  const { createTools } = await import('../server/tools.js');
  const ws = await fs.mkdtemp(path.join(os.tmpdir(), 'research-budget-'));
  const realFetch = globalThis.fetch;
  const apiKey = process.env.TAVILY_API_KEY;
  const prevSettingsFile = process.env.AGENT_STUDIO_SETTINGS_FILE;
  const prevDataDir = process.env.AGENT_STUDIO_DATA;
  process.env.TAVILY_API_KEY = 'offline-unit-test';
  process.env.AGENT_STUDIO_SETTINGS_FILE = path.join(ws, 'settings.json');
  process.env.AGENT_STUDIO_DATA = path.join(ws, 'data');
  globalThis.fetch = async (url) => {
    if (!String(url).startsWith('https://api.tavily.com/search')) throw new Error('Unexpected network request in offline research test');
    return { ok: true, json: async () => ({ results: Array.from({ length: 8 }, (_, i) => ({ title: `Widget Paper ${i} ${'heading '.repeat(60)}`, url: `https://research.example/paper/${i}`, content: 'Widget Paper research results.' })) }) };
  };
  try {
    const tools = createTools({ workspace: ws, messages: [], currentRequest: () => 'Research a widget paper.', browser: { readUrl: async (url) => `URL: ${url}\nTitle: Widget Paper\n${'source evidence '.repeat(400)}` } });
    const out = await tools.research.run({ question: 'Widget Paper evidence budget', queries: ['Widget Paper offline budget alpha', 'Widget Paper offline budget beta'] });
    const blocks = out.split('\n\nOther results, not read:')[0].replace(/^Research:[^\n]*\n(?:COUNTS:[^\n]*\n)?\n/, '');
    check('research keeps source headings and evidence within its 9,000-character block budget', blocks.length <= 9000 && (blocks.match(/^\d+\. Widget Paper/gm) || []).length >= 3);
  } finally {
    globalThis.fetch = realFetch;
    if (apiKey === undefined) delete process.env.TAVILY_API_KEY; else process.env.TAVILY_API_KEY = apiKey;
    if (prevSettingsFile === undefined) delete process.env.AGENT_STUDIO_SETTINGS_FILE; else process.env.AGENT_STUDIO_SETTINGS_FILE = prevSettingsFile;
    if (prevDataDir === undefined) delete process.env.AGENT_STUDIO_DATA; else process.env.AGENT_STUDIO_DATA = prevDataDir;
    await fs.rm(ws, { recursive: true, force: true });
  }
}

console.log(failed ? `\n${failed} check(s) failed` : '\nall checks passed');
process.exit(failed ? 1 : 0);
