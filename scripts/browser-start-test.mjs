// A browser that is just starting stays open (server/browser.js). Once a minute Ruvo shuts the browsers nothing is open in; one that had
// started a moment before, with its first page still to come, was shut as well, and the task that asked for it failed with "Target page,
// context or browser has been closed" (2026-12-25). Only a blank page is opened.
import { AgentBrowser, closeAllBrowsers, tidyBrowsers } from '../server/browser.js';

let failed = 0;
const check = (name, ok, detail = '') => { if (!ok) failed++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok || !detail ? '' : `: ${detail}`}`); };
const b = new AgentBrowser({ isolated: true });
let done = false;
const got = b.getPage().then((p) => p.context().browser(), (e) => e.message.split('\n')[0]).finally(() => { done = true; });
while (!done) { tidyBrowsers(); await new Promise((r) => setTimeout(r, 20)); }
const browser = await got;
check('the tidy-up leaves a browser alone that is just starting', typeof browser === 'object' && browser.isConnected(), String(browser));
tidyBrowsers(Date.now() + 10 * 60000);
await new Promise((r) => setTimeout(r, 800));
check('...and one with a page open, however long ago it started', browser.isConnected());
await b.close();
tidyBrowsers();
await new Promise((r) => setTimeout(r, 800));
check('one asked for within the last minute is kept for the next page', browser.isConnected());
await new Promise((r) => setTimeout(r, 1100));
tidyBrowsers(Date.now() + 10 * 60000);
for (let i = 0; i < 20 && browser.isConnected(); i++) await new Promise((r) => setTimeout(r, 250));
check('one nobody uses any more is shut', !browser.isConnected());
await closeAllBrowsers();
console.log(failed ? `\n${failed} check(s) failed` : '\nall checks passed');
process.exit(failed ? 1 : 0);
