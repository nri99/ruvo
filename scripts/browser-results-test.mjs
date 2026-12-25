// Result cards on a results page (server/browser.js snapshotScript's pageResults and resultsText): the
// items with their names, prices and links, found by shape on any site, not the navigation, suggestions or
// filters listed before them. Run: node scripts/browser-results-test.mjs
import { chromium } from 'playwright';
import { AgentBrowser, resultsText } from '../server/browser.js';

let failed = 0;
const check = (name, ok, detail = '') => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${!ok && detail ? ` (${detail})` : ''}`); if (!ok) failed++; };

// Shaped like eBay's sorted search (browse-hard-i1): a header of links, 12 related searches, a filter
// column, then the items (one ad card with no price), each with a long tracking query on its link.
const related = ['usb c hub anker', 'usb c hub hdmi', 'usb c docking station', 'usb c dock', 'usb c hub powered', 'usb c to usb c hub', 'usb c hub macbook pro', 'usb c splitter', 'usb hub 3.0', 'usb c block', 'thunderbolt hub', 'usb c hub ipad pro'];
const items = [['USB C Hub 4 Port USB 3.0 Multiport Adapter OTG Splitter', '$1.30', '4.5 out of 5 stars'], ['Type-C Hub 7 in 1 HDMI 4K Adapter for MacBook', '$3.49', ''], ['Anker 332 USB-C Hub (5-in-1) with 4K HDMI', '$12.99', '4.8 out of 5 stars'], ['UGREEN USB C Hub 4 Ports 3.0 Aluminum', '$7.25', '']];
const ebay = `<header><a href="/signin">Sign in</a> <a href="/deals">Daily Deals</a> <a href="/help">Help &amp; Contact</a></header>
<div class="srp-related">${related.map((r) => `<a class="rel" href="/sch/i.html?_nkw=${encodeURIComponent(r)}">${r}</a>`).join(' ')}</div>
<aside><ul>${['Computers/Tablets', 'USB Cables, Hubs', 'Cell Phones', 'Consumer Electronics'].map((c, i) => `<li><a href="/sch/${i}/i.html">${c}</a></li>`).join('')}</ul></aside>
<ul class="srp-results">
<li class="s-item s-item__pl-on-bottom"><div class="s-item__info"><a class="s-item__link" href="https://www.ebay.com/sch/promo"><span>Shop the deals on hubs today</span></a></div></li>
${items.map(([t, p, r], i) => `<li class="s-item s-item__pl-on-bottom"><div class="s-item__image"><a href="https://www.ebay.com/itm/39${i}12345678?hash=item5b&amp;_trkparms=amclksrc%3DITM%26aid%3D1110006%26algo%3DHOMESPLICE.SIM%26ao%3D1%26asc%3D20201210111314&amp;itmmeta=01JC"><img alt="${t}"></a></div>
<div class="s-item__info"><a class="s-item__link" href="https://www.ebay.com/itm/39${i}12345678?hash=item5b&amp;_trkparms=amclksrc%3DITM%26aid%3D1110006%26algo%3DHOMESPLICE.SIM%26ao%3D1%26asc%3D20201210111314&amp;itmmeta=01JC"><div class="s-item__title"><span>${t}</span></div></a>
<span class="s-item__price">${p}</span>${r ? `<div class="x-star-rating"><span>${r}</span></div>` : ''}<span class="s-item__shipping">Free shipping</span></div></li>`).join('\n')}
</ul><footer><a href="/about">About eBay</a> <a href="/policies">Policies</a> <a href="/careers">Careers</a></footer>`;

// Shaped like Open Library's author search: works with no prices, each card a heading link and an author link.
const books = ['Dune', 'Children of Dune', 'Dune Messiah', 'God Emperor of Dune', 'The Dosadi Experiment'];
const openlibrary = `<nav><a href="/">Home</a> <a href="/browse">Browse</a> <a href="/lists">Lists</a> <a href="/account/login">Log In</a></nav>
<main><h1>Search results</h1><ul class="list-books">${books.map((b, i) => `<li class="searchResultItem"><div class="details"><h3 class="booktitle"><a href="/works/OL${893400 + i}W/${b.replace(/ /g, '_')}?edition=key">${b}</a></h3>
<span class="bookauthor">by <a href="/authors/OL79034A/Frank_Herbert">Frank Herbert</a></span><span class="publishedYear">First published in ${1965 + i * 3}</span></div></li>`).join('')}</ul></main>`;

// An article: paragraphs and a few in-text links, no list of results.
const article = `<main><article><h1>How to pick a USB-C hub</h1><p>Hubs differ in ports and power. <a href="/guides/power">Power delivery</a> matters for laptops.</p>
<p>Look for <a href="/guides/hdmi">4K HDMI</a> and <a href="/guides/usb3">USB 3.0</a> ports.</p><p>Prices start around $10.</p></article></main>`;

const browser = await chromium.launch();
const page = await browser.newPage();
const snap = async (html, url) => {
  await page.route(url, (route) => route.fulfill({ contentType: 'text/html', body: `<!doctype html><html><body>${html}</body></html>` }));
  await page.goto(url);
  const ctx = { page, pageData: [], getPage: async () => page, waitForUser: async () => {}, trackData: () => {}, screenshot: async () => {}, downloadsNote: async () => '' };
  return AgentBrowser.prototype.snapshot.call(ctx);
};

// Below the fold, plain links (menus, footers) are capped at 8; buttons, fields and page links stay
// (23% of every listing was offscreen links, browse-p1, 2026-11-07). Tracking parameters are dropped.
{
  const footer = Array.from({ length: 40 }, (_, i) => `<a href="/info/page-${i}?utm_source=footer&amp;lnk=ft">Footer link ${i}</a>`).join(' ');
  const html = `<a href="/home?prehydrateClick=true">Home</a><div style="height:3000px"></div><button>Sort by price</button><input placeholder="Min price"><a href="/s?page=2">2</a><a href="/s?page=2&amp;utm_campaign=x">Next</a>${footer}`;
  const s = await snap(html, 'https://shop.example/s?q=towels');
  check('scroll: exact coordinates accompany the human position line', /^Position: scrolled \d+%/m.test(s) && /^Scroll: y=0 height=\d+ viewport=\d+/m.test(s));
  const els = s.split('Interactive elements')[1] || '';
  const offLinks = (els.match(/\[\d+\] a "Footer link \d+"[^\n]*\(offscreen\)/g) || []).length;
  check('offscreen: plain links capped at 8, with a note on finding the rest', offLinks === 8 && /more elements not listed: browser_read with find/.test(els), `${offLinks} footer links`);
  check('offscreen: buttons, fields and page links are all listed', /button "Sort by price"/.test(els) && /placeholder="Min price"/.test(els) && /a "2" -> https:\/\/shop\.example\/s\?page=2/.test(els) && /a "Next" -> https:\/\/shop\.example\/s\?page=2 /.test(els), els.slice(0, 600));
  check('links: tracking parameters dropped, the address kept', /a "Home" -> https:\/\/shop\.example\/home\s/.test(els) && !/utm_|lnk=|prehydrateClick/.test(els), els.slice(0, 300));
  const found = await (async () => { const ctx = { page, pageData: [], getPage: async () => page, waitForUser: async () => {}, trackData: () => {}, screenshot: async () => {}, downloadsNote: async () => '' }; return AgentBrowser.prototype.snapshot.call(ctx, { find: 'footer link 33' }); })();
  check('offscreen: find still reaches a link past the cap', /Footer link 33/.test(found));
}

const e = await snap(ebay, 'https://www.ebay.com/sch/i.html?_nkw=usb+c+hub&_sop=15');
const block = e.split('Interactive elements')[0];
check('eBay: the items are listed before the page\'s controls', /Results on this page, in its order/.test(block), block.slice(0, 300));
check('eBay: the cheapest item first, with its price, rating and link (tracking dropped)', block.includes('1. USB C Hub 4 Port USB 3.0 Multiport Adapter OTG Splitter | $1.30 | 4.5 stars | https://www.ebay.com/itm/39012345678'), block);
check('eBay: every item with a price is there, in order', items.every(([t, p], i) => block.includes(`${t} | ${p}`)) && block.indexOf('Anker 332') > block.indexOf('Type-C Hub 7'));
check('eBay: no related search, filter, header or footer link is listed as a result', !/usb c hub anker|Computers\/Tablets|Daily Deals|Careers/.test(block), block);

const o = await snap(openlibrary, 'https://openlibrary.org/search?q=Frank+Herbert');
const ob = o.split('Interactive elements')[0];
check('Open Library: works without prices are listed by their title link', books.every((b) => ob.includes(b)) && ob.includes('https://openlibrary.org/works/OL893400W/Dune?edition=key'), ob);
check('Open Library: a card\'s title, not its author link, names it', !/\d\. Frank Herbert \|/.test(ob), ob);

// Shaped like arXiv's search results (browse-n1, 2026-11-06): the title is a <p class="title">, the
// links are the id, pdf and authors (author links go back into the search).
const papers = [['2610.26730', 'Retrieval-Augmented Generation for Particle Physics Literature'], ['2610.05004', 'Benchmarking Retrieval Augmented Generation on Lab Notebooks'], ['2609.27579', 'A Survey of Retrieval-Augmented Generation in Astronomy']];
const arxiv = `<main><ol class="breathe-horizontal">${papers.map(([id, t]) => `<li class="arxiv-result"><div class="is-marginless"><p class="list-title is-inline-block"><a href="https://arxiv.org/abs/${id}">arXiv:${id}</a> <span>[<a href="https://arxiv.org/pdf/${id}">pdf</a>]</span></p></div>
<p class="title is-5 mathjax">${t}</p><p class="authors"><span>Authors:</span> <a href="/search/physics?searchtype=author&amp;query=Mirfakhar%2C+S+F">Seyedeh Fatemeh Mirfakhar</a>, <a href="/search/physics?searchtype=author&amp;query=Lee%2C+J">Jin Lee</a></p></li>`).join('')}</ol></main>`;
const ax = (await snap(arxiv, 'https://arxiv.org/search/physics?query=retrieval+augmented+generation')).split('Interactive elements')[0];
check('arXiv: each paper by its title, linked to its abstract page, not to an author search', papers.every(([id, t], i) => ax.includes(`${i + 1}. ${t} | https://arxiv.org/abs/${id}`)) && !/searchtype=author/.test(ax), ax);
// A card with a DOI link, longer than its arXiv id (browse-n2's ZeroRAG paper, 2026-11-06): still its arXiv page.
const withDoi = arxiv.replace('<p class="title is-5 mathjax">Benchmarking', '<p class="comments is-size-7"><span>doi</span> <a href="https://doi.org/10.1145/3801927.3858412">10.1145/3801927.3858412</a></p><p class="title is-5 mathjax">Benchmarking');
const axDoi = (await snap(withDoi, 'https://arxiv.org/search/?query=retrieval+augmented+generation')).split('Interactive elements')[0];
check('arXiv: a card\'s DOI link doesn\'t replace its arXiv page', withDoi !== arxiv && axDoi.includes('2. Benchmarking Retrieval Augmented Generation on Lab Notebooks | https://arxiv.org/abs/2610.05004') && !/doi\.org/.test(axDoi.split('Results on this page')[1] || ''), axDoi);

const a = await snap(article, 'https://example.com/guide');
check('an article lists no results', !/Results on this page/.test(a), a.slice(0, 400));

check('resultsText: nothing for no results', resultsText([]) === '' && resultsText(undefined) === '');

// find by an element's kind: Open Library's search box (a placeholder only, inside a web component) was
// asked for as "search input text box" and "input" and matched nothing (browse-hard-i1, 2026-11-06).
const sb = `<header><a href="/">Home</a><button>Search</button><a href="/search/howto">Search tips</a>
<search-bar></search-bar></header><main><p>Welcome</p></main>
<script>customElements.define('search-bar', class extends HTMLElement { constructor() { super(); this.attachShadow({ mode: 'open' }).innerHTML = '<form><input type="text" name="q" placeholder="Search"><button type="submit">Go</button></form>'; } });</script>`;
const findIn = async (find) => {
  await page.route('https://openlibrary.org/', (route) => route.fulfill({ contentType: 'text/html', body: `<!doctype html><html><body>${sb}</body></html>` }));
  await page.goto('https://openlibrary.org/');
  const ctx = { page, pageData: [], getPage: async () => page, waitForUser: async () => {}, trackData: () => {}, screenshot: async () => {}, downloadsNote: async () => '' };
  return AgentBrowser.prototype.snapshot.call(ctx, { find });
};
const f1 = await findIn('search input text box');
check('find: "search input text box" lists the search box alone', /\[1\] input\[text\] "[^"]*" placeholder="Search"/.test(f1) && !/\[2\]/.test(f1.split('Main text')[0]), f1.split('Main text')[0]);
const f2 = await findIn('input');
check('find: "input" lists the box, not the Search button', /input\[text\]/.test(f2) && !/button "Search"/.test(f2.split('Main text')[0]), f2.split('Main text')[0]);
const f3 = await findIn('search button');
check('find: "search button" lists the Search button, not the box', /button "Search"/.test(f3) && !/input\[text\]/.test(f3.split('Main text')[0]), f3.split('Main text')[0]);
// A click on an element under a cover goes to the element, not the cover: Google Flights' "Vacation rentals"
// card took three clicks meant for flight rows (act-i1, 2026-11-06).
{
  const covered = `<p id="got">nothing</p><button id="fly" onclick="document.getElementById('got').textContent='flight'">Southwest $389</button>
<a id="row" href="#booking">Delta $412</a>
<div onclick="document.getElementById('got').textContent='rentals'" style="position:fixed;inset:0;background:transparent;z-index:9">Vacation rentals</div>`;
  await page.route('https://www.google.com/travel/flights', (route) => route.fulfill({ contentType: 'text/html', body: `<!doctype html><html><body>${covered}</body></html>` }));
  await page.goto('https://www.google.com/travel/flights');
  const b = Object.assign(Object.create(AgentBrowser.prototype), { page, pageData: [], getPage: async () => page, waitForUser: async () => {}, trackData: () => {}, screenshot: async () => {}, downloadsNote: async () => '', settle: async () => {} });
  const listed = await b.snapshot();
  const ref = (label) => listed.match(new RegExp(`\\[(\\d+)\\] button "${label}`))?.[1] || listed.match(new RegExp(`\\[(\\d+)\\] a "${label}`))?.[1];
  const out = await b.click(ref('Southwest'));
  check('click under a cover: the button gets it, not the cover', (await page.textContent('#got')) === 'flight' && /element itself was clicked/.test(out), `${await page.textContent('#got')} | ${out.slice(0, 120)}`);
  await b.snapshot();
  await b.click(ref('Delta'));
  check('click under a cover: a link still goes where it points', page.url().endsWith('#booking'), page.url());
}
// A number typed into a filter box that applies on "change" (when the box is left), without Enter: cars.com's
// max price held "15000" and the results never changed (h-cars-price, browse-hard-m1, 2026-11-06).
{
  const filter = `<label for="max">Max price</label><input id="max" type="text"><p id="shown">all prices</p>
<script>document.getElementById('max').addEventListener('change', (e) => { document.getElementById('shown').textContent = 'up to ' + e.target.value; });</script>`;
  await page.route('https://www.cars.com/shopping/results/', (route) => route.fulfill({ contentType: 'text/html', body: `<!doctype html><html><body>${filter}</body></html>` }));
  await page.goto('https://www.cars.com/shopping/results/');
  const b = Object.assign(Object.create(AgentBrowser.prototype), { page, pageData: [], getPage: async () => page, waitForUser: async () => {}, trackData: () => {}, screenshot: async () => {}, downloadsNote: async () => '', settle: async () => {} });
  const listed = await b.snapshot();
  const ref = listed.match(/\[(\d+)\] input\[text\] "Max price"/)?.[1];
  await b.type(ref, '15000');
  check('typing a number into a filter box applies it (its change event), without Enter', (await page.textContent('#shown')) === 'up to 15000', await page.textContent('#shown'));
}
// The same page listed again with few changes: only what changed, the unchanged refs named, and clicks on
// unchanged refs still work; a new page or browser_read gets the full listing (2026-11-08).
{
  const page = await browser.newPage();
  const b = Object.assign(Object.create(AgentBrowser.prototype), { page, pageData: [], getPage: async () => page, waitForUser: async () => {}, trackData: () => {}, screenshot: async () => {}, downloadsNote: async () => '', settle: async () => {} });
  const items = Array.from({ length: 20 }, (_, i) => `<button id="b${i}" onclick="document.getElementById('out').textContent='clicked ${i}'">Item ${i}</button>`).join('');
  await page.route('https://shop.example.com/list', (r) => r.fulfill({ contentType: 'text/html', body: `<!doctype html><html><body>${items}<button id="sort" onclick="this.textContent='Sorted: price'">Sort</button><p id="out">Nothing yet</p></body></html>` }));
  await page.goto('https://shop.example.com/list');
  const first = await b.snapshot();
  const sortRef = first.match(/\[(\d+)\] button "Sort"/)?.[1];
  const after = await b.click(sortRef);
  check('same page, one element changed: only it is listed, with the count of unchanged refs', /changed or are new since the last listing/.test(after) && /button "Sorted: price"/.test(after) && !/button "Item 5"/.test(after) && /20 elements are as in the last listing: refs 1-20/.test(after), after.slice(0, 400));
  check('...and the changed main text is given', /clicked|Nothing yet/.test(after) || /Main text/.test(after));
  const item5 = first.match(/\[(\d+)\] button "Item 5"/)?.[1];
  await b.click(item5);
  check('an unchanged ref from the earlier listing still clicks the same element', (await page.textContent('#out')) === 'clicked 5');
  const read = await b.snapshot({ full: true });
  check('browser_read (full) always lists every element', /button "Item 5"/.test(read) && /Interactive elements \(use the \[number\] as ref\):/.test(read));
  await page.route('https://shop.example.com/other', (r) => r.fulfill({ contentType: 'text/html', body: `<!doctype html><html><body>${items}</body></html>` }));
  await page.goto('https://shop.example.com/other');
  check('a new page gets the full listing', /button "Item 5"/.test(await b.snapshot()));
}
// A box with a maxlength (demoqa's Mobile, 10 characters; act-p3's a-demo-form, 2026-11-08): a phone number
// goes in as its digits; other text too long is cut, and the result says so.
{
  const page = await browser.newPage();
  const b = Object.assign(Object.create(AgentBrowser.prototype), { page, pageData: [], getPage: async () => page, waitForUser: async () => {}, trackData: () => {}, screenshot: async () => {}, downloadsNote: async () => '', settle: async () => {} });
  await page.setContent('<label for="m">Mobile</label><input id="m" maxlength="10" placeholder="Mobile Number"><label for="z">Zip</label><input id="z" maxlength="5">');
  const snap = await b.snapshot();
  const mobile = snap.match(/\[(\d+)\] input\[text\] "Mobile"/)?.[1];
  const out = await b.type(mobile, '615-555-0100');
  check('a 10-character phone box gets the digits of 615-555-0100', (await page.inputValue('#m')) === '6155550100' && /went in as its digits: 6155550100/.test(out), await page.inputValue('#m'));
  const zip = snap.match(/\[(\d+)\] input\[text\] "Zip"/)?.[1];
  const z = await b.type(zip, 'Springfield');
  check('other text too long for its box is cut, and the result says so', (await page.inputValue('#z')) === 'Sprin' && /holds at most 5 characters; it kept "Sprin"/.test(z));
}
// A search box whose suggestion list swallows Enter (npmjs.com, browse-p2's b-npm, 2026-11-07): its own
// search button is pressed. A box in an order form is never submitted that way.
{
  const page = await browser.newPage();
  const b = Object.assign(Object.create(AgentBrowser.prototype), { page, pageData: [], getPage: async () => page, waitForUser: async () => {}, trackData: () => {}, screenshot: async () => {}, downloadsNote: async () => '', settle: async () => {} });
  const home = `<!doctype html><html><body><form action="/search" method="get" id="f"><input name="q" placeholder="Search packages" id="q" autocomplete="off"><button type="submit" aria-label="Search">🔍</button></form>
<script>document.getElementById('q').addEventListener('keydown', (e) => { if (e.key === 'Enter') e.preventDefault(); });</script></body></html>`;
  await page.route('https://www.npmjs.com/', (r) => r.fulfill({ contentType: 'text/html', body: home }));
  await page.route('https://www.npmjs.com/search**', (r) => r.fulfill({ contentType: 'text/html', body: '<html><body><h1>Search results</h1><a href="/package/react-day-picker">react-day-picker</a></body></html>' }));
  await page.goto('https://www.npmjs.com/');
  const ref = (await b.snapshot()).match(/\[(\d+)\] input\[text\] "q" placeholder="Search packages"/)?.[1];
  const out = await b.type(ref, 'date picker', true);
  check('Enter swallowed in a search box: its search button is pressed and the results open', /\/search\?q=date\+picker/.test(page.url()) && /search button was pressed/.test(out), page.url());
  const order = `<!doctype html><html><body><form action="/checkout"><input name="email" placeholder="Email" id="e"><button type="submit">Place order</button></form>
<script>document.getElementById('e').addEventListener('keydown', (e) => { if (e.key === 'Enter') e.preventDefault(); });</script></body></html>`;
  await page.route('https://shop.example.com/', (r) => r.fulfill({ contentType: 'text/html', body: order }));
  await page.goto('https://shop.example.com/');
  const ref2 = (await b.snapshot()).match(/\[(\d+)\] input\[text\] "email"/)?.[1];
  await b.type(ref2, 'test@example.com', true);
  check('an order form\'s button is never pressed for Enter', page.url() === 'https://shop.example.com/', page.url());
  // Codex's review (2026-11-08): a search box with no form next to a "Book now" button. Enter must never
  // press the booking button, and a search form's own "Book" button isn't its search button either.
  for (const [name, body] of [
    ['no form', '<div><input id="q" name="q" type="search" placeholder="Search"><button onclick="window.booked=1">Book now</button></div>'],
    ['search form', '<form role="search" onsubmit="return false"><input id="q" name="q" type="search" placeholder="Search"><button type="submit" onclick="window.booked=1">Book now</button></form>'],
  ]) {
    await page.setContent(`${body}<script>document.getElementById('q').addEventListener('keydown', (e) => { if (e.key === 'Enter') e.preventDefault(); });</script>`);
    const ref3 = (await b.snapshot()).match(/\[(\d+)\] input\[search\]/)?.[1];
    await b.type(ref3, 'hotels', true);
    check(`Enter in a search box (${name}) never presses a "Book now" button`, Boolean(ref3) && !(await page.evaluate(() => window.booked)), ref3);
  }
}
// Same-page listings compact, but a page just opened (and its bot check) gets the full text, and an
// internal refresh neither compacts nor moves the baseline (Codex's review #5, 2026-11-08).
{
  const page = await browser.newPage();
  const b = Object.assign(Object.create(AgentBrowser.prototype), { page, pageData: [], getPage: async () => page, waitForUser: async () => {}, trackData: () => {}, screenshot: async () => {}, downloadsNote: async () => '', settle: async () => {} });
  const links = (n) => Array.from({ length: n }, (_, i) => `<a href="#a${i}">Hotel ${i}</a>`).join(' ');
  await page.setContent(`<main><p>Hotels in Rio Rancho with lots of listing text here.</p>${links(20)}</main>`);
  await b.snapshot();
  check('the same page listed again is compacted', /changed or are new since the last listing/.test(await b.snapshot()));
  check('full: true always lists the whole page with its main text', /Main text \(beginning/.test(await b.snapshot({ full: true })) && !/changed or are new/.test(await b.snapshot({ full: true })));
  await page.evaluate(() => document.querySelector('main').insertAdjacentHTML('beforeend', '<button>Show more</button>'));
  const inner = await b.snapshot({ internal: true });
  check('an internal refresh is never compacted', !/changed or are new/.test(inner) && /Show more/.test(inner));
  check('the next listing still shows what the internal refresh saw as new', /changed or are new[\s\S]*Show more/.test(await b.snapshot()));
}
// Google Flights after the outbound pick (act-p2's a-flight-booking-page, 2026-11-07): the page says the
// return is still to choose, so the listing says picking it books nothing. The outbound results don't.
{
  const page = await browser.newPage();
  const b = Object.assign(Object.create(AgentBrowser.prototype), { page, pageData: [], getPage: async () => page, waitForUser: async () => {}, trackData: () => {}, screenshot: async () => {}, downloadsNote: async () => '', settle: async () => {} });
  await page.setContent('<main><p>Search results 3 results returned. BNA–DEN Change</p><h2>Choose return to Springfield</h2><h3>Returning flights</h3><a href="#">From 389 US dollars round trip total. 1 stop flight with Southwest</a></main>');
  check('return still to choose: the listing says to pick it and go on', /^Step: this page asks you to pick a flight for the next leg/m.test(await b.snapshot()));
  await page.setContent('<main><p>Search results 19 results returned. Best Cheapest from $389</p><h2>Top departing flights</h2><a href="#">From 389 US dollars round trip total. 1 stop flight with Southwest</a></main>');
  check('outbound results: no such step note', !/^Step: /m.test(await b.snapshot()));
}
// 2026-11-09: separate vehicle/model-year and class/year forms must not look interchangeable.
{
  const page = await browser.newPage();
  await page.setContent('<form id="vehicle"><label>From: <select><option>2026</option><option>2020</option></select></label><label>Make <input></label><button>Go</button></form><form id="class"><label>Model Year <select><option>2026</option><option>2020</option></select></label><button>Go</button></form><button form="vehicle">External submit</button>');
  const b = Object.assign(Object.create(AgentBrowser.prototype), {page,getPage:async()=>page,waitForUser:async()=>{},screenshot:async()=>{},downloadsNote:async()=>'',trackData() {}});
  const s = await b.snapshot();
  const line = label => s.split('\n').find(l=>l.includes('"'+label)) || '';
  check('multiple forms: field and submit ownership is shown consistently', /form 1/.test(line('From:')) && /form 2/.test(line('Model Year')) && /form 1/.test(line('External submit')) && /Multiple forms:/.test(s));
  check('multiple forms: identical Go buttons keep their distinct form owners', s.split('\n').some(l=>/"Go".*form 1/.test(l)) && s.split('\n').some(l=>/"Go".*form 2/.test(l)));
  await page.setContent('<form><label>Only field <input></label><button>Go</button></form>');
  check('single form: no redundant form ownership tokens', !/Multiple forms:|\(form \d+\)/.test(await b.snapshot()));
  await page.close();
}
await browser.close();
console.log(failed ? `\n${failed} check(s) failed` : '\nall checks passed');
process.exit(failed ? 1 : 0);
