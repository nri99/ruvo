// Browser forms (server/browser.js): search forms submit without approval (isSearchForm), dates are picked
// in calendars (pickDate) and guest counters set by their buttons (setStepper). Run: node scripts/browser-forms-test.mjs
import { chromium } from 'playwright';
import { AgentBrowser, parseDateText, pickOption } from '../server/browser.js';

let failed = 0;
const check = (name, ok, detail = '') => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${!ok && detail ? ` (${detail})` : ''}`); if (!ok) failed++; };
// Dropdown options by the agent's words (browse-hard-6: Autotrader's "$15,000" asked for as "15,000").
{
  const prices = ['Any', '$5,000', '$10,000', '$15,000', '$150,000'].map((l, i) => ({ label: l, value: i ? l.replace(/\D/g, '') : '' }));
  check('menu: "15,000" and "15000" pick "$15,000", not "$150,000"', pickOption(prices, '15,000') === 3 && pickOption(prices, '15000') === 3);
  const states = ['Select', 'Florida', 'Georgia'].map((l) => ({ label: l, value: l.slice(0, 2).toUpperCase() }));
  check('menu: exact label, a value, or the one label containing the words', pickOption(states, 'Florida') === 1 && pickOption(states, 'GE') === 2 && pickOption(states, 'flor') === 1);
  let err = '';
  try { pickOption(states, 'Texas'); } catch (e) { err = e.message; }
  check('menu: no fit names the options', /No option "Texas" in this menu\. Its options: "Select", "Florida", "Georgia"/.test(err), err);
}
check('date text is read', parseDateText('2027-01-23')?.getDate() === 23 && parseDateText('01/23/2027')?.getMonth() === 0 && parseDateText('Jan 23, 2027')?.getFullYear() === 2027 && parseDateText('Rio Rancho') === null);

// Two common calendars: days labeled for screen readers, and a plain grid of numbers under "Month Year".
// Both open on October 2026 and need the next arrow to reach January 2027.
const calendar = (labeled) => `<input id="ci" readonly placeholder="Check-in"><div id="cal" style="display:none">
<button id="prev" aria-label="Previous month">‹</button><h3 id="head"></h3><button id="next" aria-label="Next month">›</button><div id="days"></div></div>
<script>
const M=['January','February','March','April','May','June','July','August','September','October','November','December'];
let y=2026,m=9;const cal=document.getElementById('cal');
function draw(){document.getElementById('head').textContent=M[m]+' '+y;const box=document.getElementById('days');box.innerHTML='';
 for(let d=1;d<=new Date(y,m+1,0).getDate();d++){const b=document.createElement('button');b.textContent=d;
  ${labeled ? "b.setAttribute('aria-label',new Date(y,m,d).toLocaleDateString('en-US',{weekday:'long',month:'long',day:'numeric',year:'numeric'}));" : ''}
  const dd=d;b.onclick=()=>{document.getElementById('ci').value=(m+1)+'/'+dd+'/'+y;cal.style.display='none';};box.appendChild(b);}}
document.getElementById('ci').onclick=()=>{cal.style.display='block';draw();};
document.getElementById('next').onclick=()=>{m++;if(m>11){m=0;y++;}draw();};
document.getElementById('prev').onclick=()=>{m--;if(m<0){m=11;y--;}draw();};
</script>`;

// Helpers run on a browser-shaped context, including its per-call stop checks.
const context = props => Object.assign(Object.create(AgentBrowser.prototype), props);
const browser = await chromium.launch();
for (const labeled of [true, false]) {
  const page = await browser.newPage();
  await page.setContent(calendar(labeled));
  const ctx = context({ page, locator: (s) => page.locator(s) });
  const note = await AgentBrowser.prototype.pickDate.call(ctx, page.locator('#ci'), new Date(2027, 0, 23));
  const value = await page.inputValue('#ci');
  check(`${labeled ? 'labeled days' : 'plain day numbers'}: Jan 23 2027 picked three months ahead`, value === '1/23/2027' && /Picked/.test(note), `value ${value}, note ${note}`);
  await page.close();
}
// Guest counters: "Adults − 1 +" set to 2 by its buttons (browser.setStepper).
const sp = await browser.newPage();
await sp.setContent(`<div class="guests"><label>Adults</label><button aria-label="Decrease adults">−</button><span id="n">1</span><button aria-label="Increase adults">+</button></div>
<script>const n=document.getElementById('n');document.querySelector('[aria-label="Increase adults"]').onclick=()=>n.textContent=+n.textContent+1;document.querySelector('[aria-label="Decrease adults"]').onclick=()=>n.textContent=+n.textContent-1;</script>`);
const spCtx = context({ page: sp, locator: (s) => sp.locator(s) });
const set = await AgentBrowser.prototype.setStepper.call(spCtx, sp.locator('#n'), 2);
check('a guest counter is set to 2 with its + button', (await sp.textContent('#n')) === '2' && /Set the count to 2/.test(set), set);
await AgentBrowser.prototype.setStepper.call(spCtx, sp.locator('label'), 1);
check('and back down to 1 from its label', (await sp.textContent('#n')) === '1');

// A box that suggests as you type, like census.gov's QuickFacts (browse-hard-6): its suggestion that is
// exactly the words typed is clicked; one that isn't is named, not clicked.
const suggest = `<input id="q" role="combobox" aria-autocomplete="list"><ul id="list" role="listbox"></ul><p id="went"></p>
<script>const q=document.getElementById('q'),list=document.getElementById('list');
q.addEventListener('keyup',()=>{list.innerHTML='';if(q.value.length<3)return;['Robertson County, Tennessee','Robertson County, Alabama'].filter(s=>s.toLowerCase().startsWith(q.value.toLowerCase().slice(0,3))).forEach(s=>{const li=document.createElement('li');li.setAttribute('role','option');li.textContent=s;li.onclick=()=>{document.getElementById('went').textContent='went to '+s;};list.appendChild(li);});});</script>`;
const ac = await browser.newPage();
await ac.setContent(suggest);
await ac.fill('#q', 'Robertson County, Tennessee');
const acNote = await AgentBrowser.prototype.pickSuggestion.call(context({ page: ac }), ac.locator('#q'), 'Robertson County, Tennessee');
check('suggest box: the suggestion that is the typed words is clicked (typed key by key after fill() brought none)', /Picked the box's suggestion "Robertson County, Tennessee"/.test(acNote) && (await ac.textContent('#went')) === 'went to Robertson County, Tennessee', acNote);
const ac2 = await browser.newPage(); // a fresh page: setContent keeps the page's script globals
await ac2.setContent(suggest);
await ac2.fill('#q', 'Robertson');
const acOther = await AgentBrowser.prototype.pickSuggestion.call(context({ page: ac2 }), ac2.locator('#q'), 'Robertson');
check('suggest box: no exact suggestion: they are named, none clicked', /suggested "Robertson County, Tennessee", "Robertson County, Alabama"/.test(acOther) && (await ac2.textContent('#went')) === '', JSON.stringify([acOther, await ac2.textContent('#went')]));
// census.gov's real box (browse-hard-8): jQuery UI's class, no ARIA, and on a busy machine its list
// came up after 0.8 seconds.
const ac3 = await browser.newPage();
await ac3.setContent(`<input id="qf-search-box" class="ui-autocomplete-input" autocomplete="off"><ul class="ui-autocomplete"></ul><p id="went"></p>
<script>const q=document.getElementById('qf-search-box'),ul=document.querySelector('ul');
q.addEventListener('input',()=>{clearTimeout(window.t);window.t=setTimeout(()=>{ul.innerHTML='<li>Sumner County, Tennessee</li>';ul.firstChild.onclick=()=>{document.getElementById('went').textContent='added';};},1500);});</script>`);
await ac3.fill('#qf-search-box', 'Sumner County, Tennessee');
const late = await AgentBrowser.prototype.pickSuggestion.call(context({ page: ac3 }), ac3.locator('#qf-search-box'), 'Sumner County, Tennessee');
check('suggest box: a jQuery UI box\'s list that comes up late is still picked', /Picked the box's suggestion "Sumner County, Tennessee"/.test(late) && (await ac3.textContent('#went')) === 'added', late);
await ac3.close();
await ac.setContent('<input id="plain2">');
check('a box with no suggestions: nothing', (await AgentBrowser.prototype.pickSuggestion.call(context({ page: ac }), ac.locator('#plain2'), 'pdf')) === '');

const page = await browser.newPage();
await page.setContent('<input id="plain" placeholder="Name">');
check('a field with no calendar: nothing picked (typed normally)', (await AgentBrowser.prototype.pickDate.call(context({ page, locator: (s) => page.locator(s) }), page.locator('#plain'), new Date(2027, 0, 23))) === '');
// Search forms vs personal forms (isSearchForm).
const sf = await browser.newPage();
await sf.setContent(`
<form id="hotel" action="/hotels/search"><input name="destination" id="d" placeholder="Where to?"><input type="date" name="checkin"><input type="date" name="checkout"><select name="adults"><option>2</option></select><button id="go">Find Hotels</button></form>
<form id="login"><input name="username" id="u"><input type="password" name="password"><button id="signin">Sign in</button></form>
<form id="pay"><input name="destination" id="d2"><input name="cardNumber" placeholder="Card number"><button id="paybtn">Continue</button></form>
<form id="contact"><input name="q" id="q2"><textarea name="message"></textarea><button id="send">Send</button></form>
<input type="search" id="bare" aria-label="Search the site">`);
const sfCtx = { page: sf, locator: (sel) => sf.locator(sel), at: async (sel) => sf.locator(sel) };
const isSearch = (sel) => AgentBrowser.prototype.isSearchForm.call(sfCtx, sel);
check('a hotel search form: no approval needed', (await isSearch('#go')) && (await isSearch('#d')));
check('a sign-in form still asks', !(await isSearch('#signin')) && !(await isSearch('#u')));
check('a form with a card field still asks, even with a destination', !(await isSearch('#paybtn')));
check('a form with a message box still asks', !(await isSearch('#send')));
check('a lone search box (no form) needs none', await isSearch('#bare'));
// Forms that send personal details (isPersonalForm): their submit is always asked, whatever its label.
const isPersonal = (sel) => AgentBrowser.prototype.isPersonalForm.call(sfCtx, sel);
check('personal form: sign-in, card and message forms are; the hotel search and a lone box aren\'t', (await isPersonal('#signin')) && (await isPersonal('#paybtn')) && (await isPersonal('#send')) && !(await isPersonal('#go')) && !(await isPersonal('#bare')));
// Which clicks submit a form (they ask for approval unless it's a search form).
await sf.setContent(`<form><input name="n"><input type="submit" id="isub" value="Apply"><button id="bsub">Send</button><button type="button" id="bplain">Show more</button><input type="button" id="ibtn" value="Add"></form><button id="loose">Go</button>`);
const isSubmit = (sel) => AgentBrowser.prototype.isSubmit.call(sfCtx, sel);
check('submit clicks: input type=submit and a form\'s plain button submit', (await isSubmit('#isub')) && (await isSubmit('#bsub')));
check('submit clicks: type=button, an input button and a button outside a form don\'t', !(await isSubmit('#bplain')) && !(await isSubmit('#ibtn')) && !(await isSubmit('#loose')));

// Sending a filled application (formfill.js): ready-to-submit rules and the submit itself.
const { notReadyToSubmit, submitApplication } = await import('../server/formfill.js');
check('a fully answered form may be sent', notReadyToSubmit('Filled 9 fields:\n- First name: Alex') === '');
check('a required question no saved answer covers stops it', /Are you authorized/.test(notReadyToSubmit('Filled 5 fields:\n- a\n\nNot filled: nothing the user gave answers these (1).\n- Are you authorized? (required)')));
check('an answer that needs checking stops it', notReadyToSubmit('Filled 3 fields:\n- a\n\nNeeds checking (1):\n- x') !== '');
// apply-5's salary question asked per hour, and the saved answer is per year.
const { payUnitClash } = await import('../server/formfill.js');
check('pay: per hour asked, per year given, is a clash', !!payUnitClash('Please provide your salary expectations. Don\'t say negotiable, please enter a $ range (per hour).*', '$50,000 - $60,000 per year'));
check('pay: the same unit, or no unit in the question, is not', !payUnitClash('Desired salary (annual)', '$50,000 - $60,000 per year') && !payUnitClash('Salary expectations', '$50,000 - $60,000 per year'));
const app = await browser.newPage();
await app.setContent('<form onsubmit="event.preventDefault();document.body.innerHTML=\'<h1>Thank you for applying!</h1>\'"><input name="first" value="Alex"><button type="submit">Submit application</button></form>');
check('submitted when the site confirms', (await submitApplication(app)).sent === true);
await app.setContent('<form><input name="user"><input type="password" name="pw"><button type="submit">Submit</button></form>');
check('a sign-in form is never submitted', (await submitApplication(app)).sent === false);
await app.setContent('<form><div class="g-recaptcha"></div><button type="submit">Submit</button></form>');
{
  const r = await submitApplication(app);
  check('a CAPTCHA stops it for the user: not sent, and says why', r.sent === false && /CAPTCHA/.test(r.note));
}

// Element numbers after the page re-renders (resolveRef): Wikipedia's real home page (saved 2026-10-30) and
// the listing an agent got of it in the browser-use benchmark. A redraw is what frameworks do: each element
// replaced by a fresh copy, which drops the numbers the listing put on it.
{
  const fs = await import('node:fs');
  const { parseListing } = await import('../server/browser.js');
  const real = parseListing(fs.readFileSync(new URL('./fixtures/listing-wikipedia-home.txt', import.meta.url), 'utf8'));
  check('listing read back: the search box, the Search button, the three "Donate now" links in order',
    real.get(11)?.kind === 'input[search]' && real.get(11)?.label === 'search' && real.get(13)?.label === 'Search'
    && [16, 18, 22].map((r) => `${real.get(r)?.label}#${real.get(r)?.nth}`).join() === 'Donate now#1,Donate now#2,Donate now#3');
  const page = await browser.newPage();
  await page.setContent(fs.readFileSync(new URL('./fixtures/wikipedia-home.html', import.meta.url), 'utf8').replace(/<script[\s\S]*?<\/script>/gi, ''));
  const b = Object.assign(Object.create(AgentBrowser.prototype), { page, getPage: async () => page, waitForUser: async () => {}, screenshot: async () => {}, downloadsNote: async () => '' });
  const listing = await b.snapshot();
  const refOf = (label, nth = 1) => Number(([...b.listing].find(([, e]) => e.label === label && e.nth === nth) || [])[0]);
  const redraw = () => page.evaluate(() => document.querySelectorAll('[data-agent-ref]').forEach((el) => { const c = el.cloneNode(true); c.removeAttribute('data-agent-ref'); el.replaceWith(c); }));
  // The box is named "search"; its <label for> says "Search Wikipedia", which is what's listed.
  const box = refOf('Search Wikipedia');
  check('the real page lists its search box by its own label', box > 0 && /input\[search\] "Search Wikipedia"/.test(listing));
  // find: whole words, all of them when an element has them all, filler words left out.
  const sw = await b.snapshot({ find: 'search to wikipedia' });
  check('find "search to wikipedia" lists just the search box, not the Search button or every "to"', /matching "search to wikipedia": 1 of \d+/.test(sw) && /\[1\] input\[search\] "Search Wikipedia"/.test(sw), sw.split('Main text')[0].slice(-200));
  const none = await b.snapshot({ find: 'zzzq' });
  check('find with no match says so instead of an empty list', /No element on the page has any of the words "zzzq"/.test(none));
  await b.snapshot();
  await redraw();
  const typed = await b.type(box, 'Springfield', false);
  check('after a redraw, typing finds the same box and says so', (await page.inputValue('#searchInput')) === 'Springfield' && /page had changed since its last listing: input\[search\] "Search Wikipedia"/.test(typed), typed.slice(0, 160));
  const search = refOf('Search');
  await redraw();
  await page.evaluate(() => document.querySelectorAll('button').forEach((el) => { if (el.innerText.trim() === 'Search') el.remove(); }));
  check('a button that is really gone fails, with the reason', await b.click(search).then(() => false, (e) => /nothing with its label is on the page now/.test(e.message)));
  // Twins: Hacker News's real front page (saved 2026-10-30) has a "hide" link on each story.
  await page.setContent(fs.readFileSync(new URL('./fixtures/hackernews-front.html', import.meta.url), 'utf8').replace(/<script[\s\S]*?<\/script>/gi, ''));
  await b.snapshot();
  const hides = [...b.listing].filter(([, e]) => e.label === 'hide').length;
  const third = refOf('hide', 3);
  const thirdHref = await page.locator(`[data-agent-ref="${third}"]`).getAttribute('href');
  await redraw();
  const label = await b.labelOf(third);
  const now = b.aliases.get(third);
  check(`the third of ${hides} "hide" links is found again as the third, not the first`, hides >= 3 && label === 'hide' && (await page.locator(`[data-agent-ref="${now}"]`).getAttribute('href')) === thirdHref);
  check('the approval check and the click that follows use the same element', (await b.resolveRef(third))?.ref === now);
  await page.close();
}

// Links listed with where they go: Hacker News's real front page (saved 2026-10-30), served at its own
// address so relative links resolve as they do live. Agents made addresses up when only link text was listed.
{
  const fs = await import('node:fs');
  const html = fs.readFileSync(new URL('./fixtures/hackernews-front.html', import.meta.url), 'utf8');
  const page = await browser.newPage();
  await page.route('https://news.ycombinator.com/**', (r) => r.fulfill({ contentType: 'text/html', body: html }));
  await page.route(/\.(js|css|png|gif|ico|svg)(\?|$)/, (r) => r.abort());
  await page.goto('https://news.ycombinator.com/');
  const b = Object.assign(Object.create(AgentBrowser.prototype), { page, getPage: async () => page, waitForUser: async () => {}, screenshot: async () => {}, downloadsNote: async () => '' });
  const listing = await b.snapshot();
  const first = html.match(/<span class="titleline"><a href="([^"]+)"/)[1];
  const item = html.match(/href="(item\?id=\d+)"/)[1];
  check('a story link is listed with its real address', listing.includes(`-> ${new URL(first, 'https://news.ycombinator.com/').href}`), first);
  check('a relative link is listed as the full address on the site', listing.includes(`-> https://news.ycombinator.com/${item}`), item);
  check('script links are not listed as addresses', !/-> javascript:/i.test(listing));
  // find: the "More" link to page 2 sits at the bottom, past the first 60 elements.
  const more = html.match(/href="(\?p=2)"[^>]*>More</)?.[1] || html.match(/href="(news\?p=2)"[^>]*>More</)?.[1];
  check('the plain listing stops before the bottom and says how to find more', !listing.includes('"More"') && /browser_read with find/.test(listing));
  const found = await b.snapshot({ find: 'more' });
  check('find lists the "More" link from the bottom, with its address, numbered', /\[\d+\] a "More" -> https:\/\/news\.ycombinator\.com\/\S*p=2/.test(found) && /Only elements matching "more"/.test(found), more);
  const ref = Number(found.match(/\[(\d+)\] a "More"/)?.[1]);
  check('and that number is the element on the page', (await page.locator(`[data-agent-ref="${ref}"]`).innerText()).trim() === 'More');
  await page.close();
}

// Data pages load in the background (recordsIn, browser_data): real responses saved 2026-10-30 from
// hn.algolia.com (a search for "rust") and usajobs.gov ("IT Specialist"), as those sites' scripts fetched them.
{
  const fs = await import('node:fs');
  const http = await import('node:http');
  const { recordsIn, formatRecords } = await import('../server/browser.js');
  const load = (f) => JSON.parse(fs.readFileSync(new URL(`./fixtures/${f}`, import.meta.url), 'utf8'));
  const hn = load('data-hn-algolia-rust.json');
  const jobs = load('data-usajobs-it-specialist.json');
  const [hits] = recordsIn(hn.json);
  check('Algolia search: its 30 hits are the list, with titles and links', hits?.path === 'hits' && hits.rows.length === 30 && ['title', 'url', 'points'].every((k) => hits.keys.includes(k)), hits?.path);
  const [listed] = recordsIn(jobs.json);
  check('USAJobs: the job list with title, salary and location', listed?.path === 'Jobs' && ['Title', 'SalaryDisplay', 'LocationDisplay'].every((k) => listed.keys.includes(k)) && listed.rows.length === jobs.json.Jobs.length, listed?.path);
  const text = formatRecords(listed, 'www.usajobs.gov/Search/ExecuteSearch');
  check('formatted: the useful fields, the first 15 rows, the rest counted', /^\d+ records from www\.usajobs\.gov/.test(text) && text.includes(`1. Title: ${jobs.json.Jobs[0].Title}`) && /SalaryDisplay: /.test(text) && text.split('\n').filter((l) => /^\d+\. /.test(l)).length === Math.min(15, jobs.json.Jobs.length));
  // Personal fields never pass, whatever the site sends: the real first hit with an email and a token added.
  const withSecrets = { hits: hn.json.hits.slice(0, 3).map((h) => ({ ...h, email: 'x@y.z', authToken: 'abc', user: { phone: '555' } })) };
  check('fields that look personal or secret are dropped', recordsIn(withSecrets)[0].keys.every((k) => !/email|token|phone/i.test(k)));
  // The capture itself, in a browser: the page fetches the real responses as the sites do.
  const site = http.createServer((req, res) => {
    if (req.url === '/') { res.setHeader('content-type', 'text/html'); return res.end('<!doctype html><title>Search</title><p>results</p><script>fetch("/1/indexes/Item_dev/query").then(() => fetch("/api/account/saved"))</script>'); }
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify(req.url.includes('account') ? jobs.json : hn.json));
  });
  await new Promise((r) => site.listen(0, '127.0.0.1', r));
  const page = await browser.newPage();
  const b = Object.assign(Object.create(AgentBrowser.prototype), { page, getPage: async () => page, waitForUser: async () => {}, screenshot: async () => {}, downloadsNote: async () => '' });
  b.trackData(page);
  await page.goto(`http://127.0.0.1:${site.address().port}/`);
  await page.waitForTimeout(1500);
  const shown = b.pageDataText();
  check('the records the page fetched are kept and shown', /30 records from 127\.0\.0\.1\/1\/indexes\/Item_dev\/query \(hits\)/.test(shown) && shown.includes(hn.json.hits[0].title), shown.slice(0, 200));
  check('an account request is never kept, even with listings in it', !/IT Specialist|account/i.test(shown));
  check('the page listing says the data is there', /loaded 30 records in the background/.test(await b.snapshot()));
  await page.goto(`http://127.0.0.1:${site.address().port}/other`).catch(() => {});
  check('a new page starts afresh', /loaded no lists/.test(b.pageDataText()));
  await page.close();
  site.close();
}

// Sign-in pages (snapshot's signIn): a password box, or a visible username step (USAA, Google ask for the
// name first); a search box isn't one, nor a username field hidden on the page. Planted bugs here went
// unnoticed (mutate.mjs, 2026-10-31).
{
  const page = await browser.newPage();
  const b = Object.assign(Object.create(AgentBrowser.prototype), { page, getPage: async () => page, waitForUser: async () => {}, screenshot: async () => {}, downloadsNote: async () => '' });
  const signIn = async (html) => { await page.setContent(html); await b.snapshot(); return b.onSignInPage; };
  check('sign-in: a password box is a sign-in page', await signIn('<form><input name="email"><input type="password" name="pw"><button>Log in</button></form>'));
  check('sign-in: a username step with no password yet is one', await signIn('<form><label for="u">Online ID</label><input id="u" name="onlineId"><button>Next</button></form>'));
  check('sign-in: a search box isn\'t', !(await signIn('<form><input type="search" name="q" placeholder="Search"><button>Search</button></form>')));
  check('sign-in: a hidden username field on an ordinary page isn\'t', !(await signIn('<div style="display:none"><input name="username"></div><input name="q" placeholder="Search products"><a href="#">Deals</a>')));
  // Cookie banners: optional cookies declined when the banner offers it, accepted only when that's the
  // only way to close it (OneTrust's real button ids; the others are common wordings).
  const { dismissConsent } = await import('../server/browser.js');
  const clicked = async (html) => { await page.setContent(`${html}<script>document.querySelectorAll('button').forEach((b) => b.onclick = () => { document.body.dataset.clicked = b.id; });</script>`); await dismissConsent(page); return page.evaluate(() => document.body.dataset.clicked || ''); };
  check('cookies: OneTrust\'s "Reject All" is chosen over "Accept All"', (await clicked('<div id="onetrust-banner-sdk"><button id="onetrust-accept-btn-handler">Accept All Cookies</button><button id="onetrust-reject-all-handler">Reject All</button></div>')) === 'onetrust-reject-all-handler');
  check('cookies: "Necessary only" is chosen over "Accept all"', (await clicked('<div class="cookie-banner"><button id="yes">Accept all</button><button id="min">Necessary only</button></div>')) === 'min');
  check('cookies: a banner that can only be accepted is accepted (so it stops blocking the page)', (await clicked('<div class="cookie-notice"><p>We use cookies.</p><button id="ok">Got it</button></div>')) === 'ok');
  check('cookies: no banner, nothing clicked', (await clicked('<form><button id="search">Search</button></form>')) === '');
  // "Take control" keys (applyInput): editing keys and Ctrl shortcuts go through; a plain letter sent as
  // a key doesn't (letters come as typed text).
  await page.setContent('<input id="box" value="old text">');
  await page.focus('#box');
  Object.assign(b, { stopLive: async () => {}, saveState: () => {}, startLive: async () => {} });
  await b.applyInput({ action: 'key', key: 'Control+A' });
  await b.applyInput({ action: 'key', key: 'Backspace' });
  check('take control: Ctrl+A then Backspace clears the box', (await page.inputValue('#box')) === '');
  await b.applyInput({ action: 'key', key: 'x' });
  await b.applyInput({ action: 'type', text: 'new' });
  check('take control: a plain letter as a key is ignored; typed text arrives', (await page.inputValue('#box')) === 'new');
  await page.close();
}

// Boxes with no label of their own take the nearest label above them (demoqa's practice form, act-7,
// 2026-11-01: Subjects sits six levels under its label), but never one with another field in between.
{
  const page = await browser.newPage();
  const row = (label, field) => `<div class="row"><div class="col"><label id="${label}-label" class="form-label">${label}</label></div><div class="col"><div class="c"><div class="v"><div class="i"><div><div>${field}</div></div></div></div></div></div></div>`;
  await page.setContent(`<form>${row('Subjects', '<input id="subjectsInput" type="text">')}${row('State and City', '<input id="state" type="text">')}
    <div><label>Notes</label><input id="before"><input id="after2"></div></form>`);
  const b = Object.assign(Object.create(AgentBrowser.prototype), { page, getPage: async () => page, waitForUser: async () => {}, screenshot: async () => {}, downloadsNote: async () => '' });
  const listing = await b.snapshot();
  check('unlabeled boxes are listed by the label above them', /input\[text\] "Subjects"/.test(listing) && /input\[text\] "State and City"/.test(listing), listing.slice(0, 400));
  check('a label with another field in between isn\'t taken', /input\[text\] "Notes"/.test(listing) && (listing.match(/"Notes"/g) || []).length === 1, listing.slice(0, 400));
  // NPS's state list: each box's label comes after it (browse-hard-10 read each as the state above).
  await page.setContent(`<ul>${['Alabama', 'Alaska', 'Florida', 'Georgia'].map((s) => `<li><button type="button">${s}</button><input type="checkbox" value="${s}"><label>${s}</label></li>`).join('')}</ul>
    <fieldset><legend>Contact by</legend><input type="radio" name="c" value="e"></fieldset>`);
  const states = await b.snapshot();
  const boxes = [...states.matchAll(/input\[checkbox\] "([^"]*)"/g)].map((m) => m[1]);
  check('checkboxes take the label after them, not the one above', boxes.join(',') === 'Alabama,Alaska,Florida,Georgia', boxes.join(','));
  check('a radio under a legend still takes the legend', /input\[radio\] "Contact by"/.test(states), states.slice(0, 600));
  await page.close();
}
// Controls inside a web component's shadow root, like cars.com's <listing-filters> price boxes
// (browse-hard-8, 2026-11-01): listed, typed into by ref, and a password inside one keeps the page's
// values hidden.
{
  const page = await browser.newPage();
  await page.setContent(`<a href="/home">Home</a><listing-filters></listing-filters><p id="got"></p>
<script>customElements.define('listing-filters', class extends HTMLElement { connectedCallback() { const r = this.attachShadow({ mode: 'open' });
  r.innerHTML = '<label for="mx">Max</label><input id="mx" name="list_price_max" placeholder="Highest"><button id="go">Apply</button>';
  r.getElementById('go').onclick = () => { document.getElementById('got').textContent = r.getElementById('mx').value; }; } });</script>`);
  const b = Object.assign(Object.create(AgentBrowser.prototype), { page, getPage: async () => page, waitForUser: async () => {}, screenshot: async () => {}, downloadsNote: async () => '' });
  const listing = await b.snapshot();
  const ref = Number(listing.match(/\[(\d+)\] input\[text\] "Max"/)?.[1]);
  check('shadow DOM: a web component\'s box is listed after the link before it', ref === 2 && /\[3\] button "Apply"/.test(listing), listing.slice(0, 300));
  if (ref) { await b.type(ref, '15000', false); await b.click(3); }
  check('shadow DOM: typed into and clicked by ref', (await page.textContent('#got')) === '15000');
  const p2 = await browser.newPage();
  await p2.setContent(`<input id="user" value="someone@example.com"><sign-in></sign-in>
<script>customElements.define('sign-in', class extends HTMLElement { connectedCallback() { this.attachShadow({ mode: 'open' }).innerHTML = '<input type="password">'; } });</script>`);
  const b2 = Object.assign(Object.create(AgentBrowser.prototype), { page: p2, getPage: async () => p2, waitForUser: async () => {}, screenshot: async () => {}, downloadsNote: async () => '' });
  check('shadow DOM: a password box inside one makes it a sign-in page (values hidden)', !/someone@example\.com/.test(await b2.snapshot()));
  await page.close();
  await p2.close();
}

// A page that navigates while it is read is read again once loaded: weather.gov's forecast box failed the
// step with "Execution context was destroyed" though it had worked (2026-11-01).
{
  const page = await browser.newPage();
  await page.setContent('<h1>7-Day Forecast for Springfield TN</h1><a href="#hourly">Hourly Weather Forecast</a>');
  let reads = 0;
  const moving = new Proxy(page, { get: (t, k) => (k === 'evaluate' ? (...a) => (++reads === 1 ? Promise.reject(new Error('page.evaluate: Execution context was destroyed, most likely because of a navigation')) : t.evaluate(...a)) : typeof t[k] === 'function' ? t[k].bind(t) : t[k]) });
  const b = new AgentBrowser({});
  Object.assign(b, { waitForUser: async () => {}, getPage: async () => moving, trackData: () => {}, screenshot: async () => {}, downloadsNote: async () => '' });
  const snap = await b.snapshot().catch((e) => `threw: ${e.message}`);
  check('snapshot: a page mid-navigation is read again once loaded', reads === 2 && /Springfield TN/.test(snap) && /Hourly Weather Forecast/.test(snap), String(snap).slice(0, 200));
  let other = '';
  reads = 0;
  const broken = new Proxy(page, { get: (t, k) => (k === 'evaluate' ? () => { reads++; return Promise.reject(new Error('page.evaluate: TypeError: x is not a function')); } : typeof t[k] === 'function' ? t[k].bind(t) : t[k]) });
  b.getPage = async () => broken;
  await b.snapshot().catch((e) => { other = e.message; });
  check('snapshot: other errors aren\'t retried', reads === 1 && /not a function/.test(other), other);
  await page.close();
}
// Reading a page with no main region (readUrl): an article reads as the article Readability finds, a
// list of products keeps its whole text.
{
  const http = await import('node:http');
  const para = (i) => `<p>The Springfield Lighthouse was first lit in 1859 and climbing its 177 steps gives a view of the bay. Paragraph ${i} adds more history about the keepers, the Civil War years and the restoration that followed.</p>`;
  const pages = {
    '/article': `<html><head><title>Lighthouse history</title></head><body><div class="nav">Home Shop Deals Sign in Cart Menu Gift cards Store finder</div><div class="post"><h1>Lighthouse history</h1>${[1, 2, 3, 4, 5, 6].map(para).join('')}</div><div class="footer">Footer junk: Privacy Terms Careers Newsletter Sign up</div></body></html>`,
    '/list': `<html><head><title>Paper towels</title></head><body><div class="nav">Home Shop Deals</div>${[1, 2, 3, 4, 5, 6, 7, 8].map((i) => `<div class="card"><a href="/p/${i}">Bounty pack ${i}</a> <span>$1${i}.99</span> <button>Add to cart</button></div>`).join('')}</body></html>`,
  };
  const site = http.createServer((req, res) => { res.setHeader('content-type', 'text/html'); res.end(pages[req.url] || ''); });
  await new Promise((r) => site.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${site.address().port}`;
  const page = await browser.newPage();
  const b = new AgentBrowser({});
  Object.assign(b, { withTab: async (fn) => fn(page), saveState: () => {}, waitOutCheck: async () => {} });
  const article = await b.readUrl(`${base}/article`).catch((e) => `threw: ${e.message}`);
  check('read: an article page drops the menus and footer', /first lit in 1859/.test(article) && /Paragraph 6/.test(article) && !/Footer junk/.test(article) && !/Gift cards/.test(article), String(article).slice(0, 300));
  const list = await b.readUrl(`${base}/list`).catch((e) => `threw: ${e.message}`);
  check('read: a product list keeps every item and price', /Bounty pack 1\b/.test(list) && /Bounty pack 8/.test(list) && /\$18\.99/.test(list), String(list).slice(0, 300));
  await page.close();
  site.close();
}

await browser.close();
console.log(failed ? `\n${failed} check(s) failed` : '\nall checks passed');
process.exit(failed ? 1 : 0);
