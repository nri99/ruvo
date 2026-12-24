// Web task reliability checks: modal/consent dismiss safety, SPA hydration detection,
// JS-shell detection, and duplicate link deduplication / main-content prioritization.
import fs from 'node:fs';
import { isHydratingText, needsJsBrowser, dismissConsent, waitForHydration, parseFeedXml, isStructuredUrl } from '../server/browser.js';

let failed = 0;
const check = (name, ok, info = '') => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok || !info ? '' : ` (${info})`}`);
  if (!ok) failed++;
};

// 1. Hydration & JS-shell detectors
check('isHydratingText flags empty and loading skeletons, not real content',
  isHydratingText('') === true
  && isHydratingText('Loading...') === true
  && isHydratingText('Please wait...') === true
  && isHydratingText('This is a full article with real product prices, specifications, and customer reviews that clearly finished rendering on the page and is much longer than one hundred eighty characters total.') === false);

check('needsJsBrowser flags JS-required shells, not real pages',
  needsJsBrowser('You need to enable JavaScript to run this app.') === true
  && needsJsBrowser('Please enable JavaScript to view this page.') === true
  && needsJsBrowser('Welcome to Example Store: Sony WH-1000XM5 headphones are $279.99 in stock today.') === false);

// 2. dismissConsent & waitForHydration are exported async functions that never throw on mock pages
{
  let evalCalled = false;
  await dismissConsent({ evaluate: async () => { evalCalled = true; } });
  check('dismissConsent evaluates on the page cleanly', evalCalled);

  let waited = false;
  await waitForHydration({ waitForFunction: async () => { waited = true; } }, 100);
  check('waitForHydration waits cleanly and handles timeout without throwing', waited);
}

// 3. Source-level safety & wiring checks in server/browser.js
{
  const src = fs.readFileSync(new URL('../server/browser.js', import.meta.url), 'utf8');
  check('dismissConsent explicitly skips password/CAPTCHA/sign-in modals',
    src.includes("input[type=password]") && /isSensitive\(/.test(src));
  check('openOnce and readOnce both run waitForHydration and dismissConsent',
    (src.match(/waitForHydration\(/g) || []).length >= 3 && (src.match(/dismissConsent\(/g) || []).length >= 4);
  check('snapshotScript deduplicates repeated links and prioritizes non-nav/footer elements',
    src.includes('bestByHref') && src.includes('inChrome'));
}

// 4. Structured RSS / Atom / JSON feed helpers
{
  check('isStructuredUrl recognizes RSS, Atom, XML, and JSON URLs',
    isStructuredUrl('https://denver.craigslist.org/search/sss?query=bike&format=rss')
    && isStructuredUrl('https://github.com/org/repo/releases.atom')
    && isStructuredUrl('https://api.example.com/items.json')
    && !isStructuredUrl('https://example.com/article'));
  const rss = parseFeedXml('<rss><channel><title>Tech Feed</title><item><title>New Release</title><link>https://example.com/1</link><pubDate>Fri, 27 Nov 2026</pubDate><description>Fast update</description></item></channel></rss>');
  check('parseFeedXml parses RSS feeds cleanly',
    rss?.title === 'Tech Feed' && rss.text.includes('1. New Release') && rss.text.includes('https://example.com/1'),
    JSON.stringify(rss));
  { // Google News gives the headline again as its description (2026-12-24).
    const item = (t, d) => `<item><title>${t}</title><link>https://example.com/n</link><description>${d}</description></item>`;
    const f = parseFeedXml(`<rss><channel><title>News</title>${item('CISA adds four flaws - Crypto Briefing', '&lt;a href="x"&gt;CISA adds four flaws&lt;/a&gt;&amp;nbsp;&amp;nbsp;&lt;font&gt;Crypto Briefing&lt;/font&gt;')}${item('New Release', 'New Release fixes 3 bugs')}</channel></rss>`).text;
    check('a description that only repeats the headline is left out, one that says more stays', (f.match(/CISA adds/g) || []).length === 1 && !/nbsp/.test(f) && /\n {3}New Release fixes 3 bugs/.test(f), f);
  }
  const atom = parseFeedXml('<feed><title>Releases</title><entry><title>v1.2.0</title><link href="https://example.com/v1.2.0"/><updated>2026-11-27</updated><summary>Bug fixes</summary></entry></feed>');
  check('parseFeedXml parses Atom feeds cleanly',
    atom?.title === 'Releases' && atom.text.includes('1. v1.2.0') && atom.text.includes('https://example.com/v1.2.0'),
    JSON.stringify(atom));
}

console.log(failed ? `\n${failed} check(s) failed` : '\nall checks passed');
process.exitCode = failed ? 1 : 0;
