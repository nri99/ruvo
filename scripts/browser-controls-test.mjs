// The agent browser's controls (server/browser.js AgentBrowser), on local pages in a headless browser:
// which clicks answer a question (isChoice, for approvals), the user's own clicks in the live view
// (applyInput: a dropdown's choices go to the panel, since Chrome doesn't stream its list), and results
// pages read in a background tab (extract). Run: node scripts/browser-controls-test.mjs
import { chromium } from 'playwright';
import { AgentBrowser } from '../server/browser.js';

let failed = 0;
const check = (name, ok, detail = '') => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${!ok && detail ? ` (${detail})` : ''}`); if (!ok) failed++; };

const browser = await chromium.launch();
try {
  // A job application's questions, written the ways sites write them.
  {
    const page = await browser.newPage();
    await page.setContent(`
      <div role="radiogroup" aria-label="Are you authorized to work in the US?">
        <div role="radio" aria-checked="false" id="yes-card"><span id="yes-text">Yes, I am authorized to work in the US</span></div>
      </div>
      <input type="checkbox" id="terms"> <label for="terms" id="terms-label">I agree to the privacy notice</label>
      <label id="ft"><input type="radio" name="type"> Full-time</label>
      <button id="no">No</button>
      <button id="submit">Submit application</button>
      <a href="#" id="link">View the job description</a>`);
    const ctx = { page, at: async (ref) => page.locator(ref) };
    const isChoice = (ref) => AgentBrowser.prototype.isChoice.call(ctx, ref);
    check('choice: text inside a custom radio card answers a question', await isChoice('#yes-text'));
    check('choice: a checkbox, and a label for one', await isChoice('#terms') && await isChoice('#terms-label'));
    check('choice: a label wrapping a radio button', await isChoice('#ft'));
    check('choice: a bare "No" button', await isChoice('#no'));
    check('choice: a submit button or a link is not', !(await isChoice('#submit')) && !(await isChoice('#link')));
    await page.close();
  }

  // The live view: the user clicks a dropdown on the streamed page.
  {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    await page.setContent(`<style>body{margin:0} select,button{position:absolute;left:100px;width:200px;height:30px}</style>
      <select id="loc" style="top:100px"><option>Choose a location</option><option>Springfield, TN</option><option disabled>Mobile, AL (full)</option></select>
      <select id="off" style="top:300px" disabled><option>Remote only</option></select>
      <button id="btn" style="top:500px" onclick="this.textContent='clicked'">Next</button>`);
    const picks = [];
    const ctx = { page, live: { page }, onPicker: (p) => picks.push(p), saveState() {}, screenshot: async () => {}, startLive: async () => {} };
    const click = (cx, cy) => AgentBrowser.prototype.applyInput.call(ctx, { action: 'click', x: cx / 1280, y: cy / 800 });
    await click(200, 115);
    check('live view: a click on a dropdown sends its choices to the panel', picks.length === 1 && picks[0].options.map((o) => o.text).join('|') === 'Choose a location|Springfield, TN|Mobile, AL (full)' && picks[0].options[2].disabled && picks[0].selected === 0, JSON.stringify(picks));
    await AgentBrowser.prototype.applyInput.call(ctx, { action: 'pick', index: 1 });
    check('live view: the user\'s pick is selected on the page', (await page.inputValue('#loc')) === 'Springfield, TN');
    await click(200, 315);
    check('live view: a disabled dropdown opens no choices', picks.length === 1);
    await click(200, 515);
    check('live view: a click elsewhere is a click on the page', (await page.textContent('#btn')) === 'clicked' && picks.length === 1);
    await page.close();
  }

  // Results read in a background tab: more results are scrolled in only when asked.
  {
    const html = '<body style="height:5000px"><script>window.__wheels=0;addEventListener("wheel",()=>window.__wheels++);</script><div class="result">Help Desk Technician</div></body>';
    const read = () => ({ items: [...document.querySelectorAll('.result')].map((e) => e.textContent), wheels: window.__wheels });
    const run = async (opts) => {
      const tab = await browser.newPage();
      await tab.route('**/*', (r) => r.fulfill({ contentType: 'text/html', body: html }));
      const ctx = { mode: 'chromium', withTab: async (fn) => fn(tab), waitOutCheck: async () => {}, saveState() {} };
      try { return await AgentBrowser.prototype.extract.call(ctx, 'https://jobs.example.com/search?q=help+desk', read, null, opts); } finally { await tab.close(); }
    };
    const plain = await run({ waitMs: 3000 });
    check('extract: the reader\'s items come back', plain.items.join() === 'Help Desk Technician');
    check('extract: no scrolling unless asked', plain.wheels === 0, plain.wheels);
    const scrolled = await run({ waitMs: 3000, scroll: true });
    check('extract: scroll: true scrolls the page to load more', scrolled.wheels >= 3, scrolled.wheels);
  }
  // 2026-11-09: a back navigation can commit before its DOM load wait expires.
  {
    const run = async ({ changed = true, kind = 'TimeoutError', snapshotError = false } = {}) => {
      let url = 'https://example.test/detail', snapshots = 0;
      const page = { url: () => url, isClosed: () => false, goBack: async () => { if (changed) url = 'https://example.test/results'; throw Object.assign(new Error(kind === 'TimeoutError' ? 'Timeout 15000ms exceeded.' : 'connection closed'), {name:kind}); } };
      const b = Object.assign(Object.create(AgentBrowser.prototype), { getPage: async () => page, waitForUser: async () => {}, settle: async () => {}, snapshot: async () => { snapshots++; if (snapshotError) throw new Error('read failed'); return 'URL: '+url+'\nTitle: Results\nMain text: verified result list'; } });
      try { return {text:await b.back(),snapshots}; } catch(e) { return {error:e.message,snapshots}; }
    };
    const arrived = await run();
    check('back: a committed timeout is verified and returned as the destination snapshot', arrived.snapshots === 1 && /reached this URL/.test(arrived.text) && /verified result list/.test(arrived.text));
    const stuck = await run({changed:false});
    check('back: unchanged-URL timeouts remain errors', /Timeout/.test(stuck.error) && stuck.snapshots === 0);
    const other = await run({kind:'Error'});
    check('back: unrelated navigation errors remain errors', other.error === 'connection closed' && other.snapshots === 0);
    const unreadable = await run({snapshotError:true});
    check('back: a failed destination read never becomes a success', unreadable.error === 'read failed');
  }
} finally {
  await browser.close();
}

console.log(failed ? `\n${failed} check(s) failed` : '\nall checks passed');
process.exit(failed ? 1 : 0);
