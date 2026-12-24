// A helper's report is checked before its parent relies on it (server/handoff.js), and a failed helper gets one more try.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'handoff-'));
process.env.AGENT_STUDIO_DATA = tmp;
let failed = 0;
const check = (name, ok, info = '') => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : `: ${info}`}`); if (!ok) failed++; };
try {
  const H = await import('../server/handoff.js');
  const { Agent } = await import('../server/agent.js');
  const ws = path.join(tmp, 'ws'); fs.mkdirSync(path.join(ws, 'out'), { recursive: true });
  fs.writeFileSync(path.join(ws, 'out', 'report.md'), 'x');
  const st = (o) => H.checkHandoff({ root: ws, ...o }).state, tool = (name, status = 'done') => ({ type: 'tool', name, status });

  check('a plain finished report is done', st({ answer: 'The cheapest is $40 at Acme.', events: [tool('web_search')] }) === 'done');
  check('no report, an error or a stop is a failure', st({ answer: '(no answer)' }) === 'failed' && st({ answer: '' }) === 'failed' && st({ status: 'error', answer: 'half' }) === 'failed' && st({ answer: 'ok', aborted: true }) === 'failed');
  check('a file it says it made must be there', st({ answer: 'Saved the report to `out/report.md`.' }) === 'done' && st({ answer: 'Saved the report to `out/summary.md`.' }) === 'partial');
  check('a file named without its folder is found through what it wrote', st({ answer: 'I created report.md.', files: [{ display: 'out/report.md' }] }) === 'done' && st({ answer: 'I created report.md.' }) === 'partial');
  const none = ['Read config.json and it looks fine.', 'You should create notes.md next.', 'I did not create out.csv.', 'Saved from https://x.com/file.pdf', '```\nwrote dist/app.js\n```', 'Node.js was updated to 24.', 'I removed old.txt after it was created.'];
  check('files only read, planned, refused or linked are no claims', none.every((t) => !H.claimedFiles(t).filter((f) => f !== 'Node.js').length), JSON.stringify(none.map((t) => H.claimedFiles(t))));
  check('every tool call failing is not a finished job; one that worked is enough', st({ answer: 'Here is what I found.', events: [tool('fetch_url', 'error'), tool('web_search', 'error')] }) === 'partial' && st({ answer: 'Here is what I found.', events: [tool('fetch_url', 'error'), tool('web_search')] }) === 'done');
  check('a report that opens by giving up is partial; one that mentions a gap later is not', st({ answer: 'I couldn\'t open the site.' }) === 'partial' && st({ answer: 'The price is $40. I couldn\'t check stock.' }) === 'done');

  // What the user is told under an answer, from the record.
  fs.writeFileSync(path.join(ws, 'plan.md'), 'text');
  const wrote1 = (p) => ({ type: 'tool', name: 'write_file', args: { path: p }, status: 'done', result: 'ok' });
  const told = (answer, events) => H.turnReceipt({ answer, events, root: ws });
  check('an answer that only looked things up gets no receipt', told('It is $40.', [tool('web_search'), tool('fetch_url')]) === null && told('Hello!', []) === null);
  const saved1 = told('Saved it to plan.md.', [wrote1('plan.md')]);
  check('a saved file is confirmed', saved1?.ok && /1 file saved and there/.test(saved1.content) && /Saved: plan\.md/.test(saved1.details), JSON.stringify(saved1));
  const gone = told('Saved it to gone.md.', [wrote1('gone.md')]);
  check('a file that is not there is a warning', gone && !gone.ok && /gone\.md, but it isn't there/.test(gone.content), JSON.stringify(gone));
  const mail = told('I sent the email.', [{ type: 'tool', name: 'email', args: { action: 'send' }, status: 'done', result: 'Sent to pat@example.com' }]), noMail = told('I sent the email.', [tool('web_search')]);
  check('an email really sent is recorded, one only claimed is a warning', mail?.ok && /1 action recorded/.test(mail.content) && noMail && !noMail.ok && /nothing was sent/.test(noMail.content), JSON.stringify([mail, noMail]));
  check('an action cut off is not called fine', told('Set the reminder.', [{ type: 'tool', name: 'schedule', args: { action: 'add' }, status: 'interrupted' }])?.ok === false);

  // Through the agent itself: only this turn's events count, and the answer is the agent's, not the user's words.
  const turn = (events) => { const added = []; const a = { events, files: [], workspace: ws, addEvent(e) { added.push(e); return e; } }; Agent.prototype.addReceipt.call(a, 10); return added; };
  const sent = { id: 'e5', type: 'tool', name: 'email', args: { action: 'send' }, status: 'done', result: 'Sent' };
  const old = turn([sent, { id: 'e11', type: 'user', content: 'I sent the email yesterday.' }, { id: 'e12', type: 'assistant', content: 'Noted.' }]);
  const nowSent = turn([{ ...sent, id: 'e12' }, { id: 'e13', type: 'assistant', content: 'I sent the email.' }]);
  check('the agent adds a receipt for this turn only', old.length === 0 && nowSent.length === 1 && nowSent[0].receipt === true && nowSent[0].receiptOk === true, JSON.stringify([old, nowSent]));

  // A restart in the middle of a step: the real resume(), on a saved agent.
  const after = async (name, status) => {
    const said = [], a = { interrupted: { workedMs: 0 }, abort: null, parentId: null, events: [{ type: 'tool', name, status: 'interrupted', ...(status === 'awaiting_approval' ? { neverRan: true } : {}) }],
      messages: [{ role: 'user', content: 'x' }, { role: 'assistant', content: '', tool_calls: [{ function: { name, arguments: {} } }] }], addNote() {}, addEvent() {}, run() {} };
    Agent.prototype.resume.call(a); said.push(a.messages.find((m) => m.role === 'tool').content); return said[0];
  };
  check('a lookup cut off may simply run again', /Run it again/.test(await after('web_search', 'running')) && /Run it again/.test(await after('browser_read', 'running')));
  check('an action cut off is checked before any repeat', /Outcome unknown/.test(await after('email', 'running')) && /Sent folder/.test(await after('email', 'running')) && ['fill_form', 'browser_click', 'run_command', 'transactions', 'some_mcp_tool'].every((n) => /Outcome unknown.*Repeat it only if/.test(H.cutOffNote(n))));
  check('an action still waiting for an OK is said to be not run', /^Not run/.test(await after('email', 'awaiting_approval')));

  // What a helper really read counts for its parent; what it wrote, or read in private, does not go up.
  const page = 'fetch_url {"url":"https://nodejs.org"}\nNode.js 26 is the LTS line', shared = H.sharedEvidence([page, 'web_search {"query":"x"}\n1. Node', 'write_file {"path":"a"}\nNode 99', 'email {"action":"read"}\nprivate', 'transactions {}\n$912', 'read_file {"path":"b"}\nsecret', 'browser_read {}\naccount', 'fetch_url {"url":"y"}\nError: 404', page.replace('26', '24')], [page]);
  check('the parent gets the public pages its helper read, once, and nothing private or self-written', shared.length === 2 && /^web_search/.test(shared[0]) && /24 is/.test(shared[1]), JSON.stringify(shared));

  // The plan, what was done and what was read come back after a restart.
  const back = H.resumeNote({ plan: [{ step: 'Find prices', status: 'done' }, { step: 'Write report', status: 'in_progress' }, { step: 'Email it', status: 'pending' }], files: [{ display: 'prices.md' }], events: [{ type: 'tool', name: 'schedule', args: { action: 'add' }, status: 'done', result: 'Reminder set' }] });
  check('a resumed agent is shown its plan, its actions and its files', /\[x\] Find prices\n- \[>\] Write report\n- \[ \] Email it/.test(back) && /schedule add: done/.test(back) && /prices\.md/.test(back), back);
  check('with none of these it is still told to go on', /Continue from where you left off/.test(H.resumeNote()) && !/plan|record/i.test(H.resumeNote()));
  const again = H.evidenceFrom([{ type: 'tool', name: 'fetch_url', args: { url: 'u' }, status: 'done', result: 'Price $40' }, { type: 'tool', name: 'fetch_url', args: {}, status: 'error', result: 'no' }, { type: 'assistant', content: 'It is $99' }, { type: 'tool', name: 'read_file', args: { path: 'a' }, status: 'done', result: '12| rent 900' }]);
  check('what it read counts as evidence again, failures and its own words do not', again.length === 2 && again[0] === 'fetch_url {"url":"u"}\nPrice $40' && again[1].endsWith('\nrent 900'), JSON.stringify(again));

  // Which model a helper gets, from how it did before.
  { const log = path.join(ws, 'helper-results.json'), put = (states, role = 'coder') => { for (const state of states) H.noteHelper({ model: 'fast', role, state, seconds: 3.4 }, log); };
    put(['failed', 'failed', 'failed', 'failed', 'failed', 'failed', 'failed']);
    const few = H.betterHelper('fast', 'full', 'coder', H.helperResults(log)); put(['done']);
    const many = H.betterHelper('fast', 'full', 'coder', H.helperResults(log)), other = H.betterHelper('fast', 'full', 'researcher', H.helperResults(log)); put(['done', 'done', 'done', 'partial']);
    const mended = H.betterHelper('fast', 'full', 'coder', H.helperResults(log));
    check('the fast model is passed over only after eight checked tasks of that kind, half of them failed, and gets back in', [few, many, other, mended].join() === 'fast,full,fast,fast', [few, many, other, mended].join());
    fs.writeFileSync(log, '{broken'); check('an unreadable record changes nothing', H.betterHelper('fast', 'full', 'coder', H.helperResults(log)) === 'fast'); H.noteHelper({ model: 'm', role: 'r', state: 'done' }, path.join(ws, 'no', 'such', 'x.json')); }

  // The Plan tab: who does what, what waits, what was checked.
  { const { helpersHtml, helperState } = await import('../public/helperlist.js');
    const rows = helpersHtml([{ id: 'b', parentId: 'p', name: 'Second', lastTask: 'x', status: 'running', activity: 'Reading', checked: { state: 'done' }, createdAt: 2 }, { id: 'a', parentId: 'p', name: '<img src=x>', lastTask: 'Find prices', status: 'idle', checked: { state: 'partial', notes: ['a.md is missing'] }, createdAt: 1 }, { id: 'c', parentId: 'q', name: 'Other', status: 'idle' }, { id: 'd', name: 'Top', status: 'idle' }], 'p');
    check('only this agent\'s helpers, in order, names shown as text', /Helpers \(2\)/.test(rows) && rows.indexOf('Find prices') < rows.indexOf('Second') && !/<img|Other|Top/.test(rows), rows);
    check('one at work shows what it does now, one that finished what the check found', /class="in_progress"[\s\S]*Reading/.test(rows) && /partly done: a\.md is missing/.test(rows), rows);
    check('no result is claimed before a check', helperState({ status: 'idle' }).text === 'not checked' && helperState({ status: 'running', pendingApprovals: 1 }).text === 'waiting for you' && helpersHtml([], 'p') === ''); }

  // Told about helpers once its memory filled up from reading, and only then.
  { const ev = (o) => Object.entries(o).flatMap(([name, n]) => Array.from({ length: n }, () => ({ type: 'tool', name })));
    const tip = (o, more = {}) => H.helperTip({ role: 'general', events: ev(o), ...more });
    check('an agent that read many pages is told about helpers', /delegate/.test(tip({ web_search: 4, fetch_url: 4 })) && /answer now instead/.test(tip({ research: 6 })));
    check('not a helper, a coder, one that has used them, one filling a form, or one that read little', ![tip({ fetch_url: 9 }, { parentId: 'p' }), tip({ fetch_url: 9 }, { role: 'coder' }), tip({ fetch_url: 9, delegate: 1 }), tip({ fetch_url: 9, browser_click: 2, fill_form: 1 }), tip({ fetch_url: 5 }), tip({ fetch_url: 6, run_command: 9 })].some(Boolean));
    const notes = [], who = { role: 'general', parentId: null, toolShortlist: new Set(['web_search']), events: [{ type: 'user', content: 'old' }, ...ev({ fetch_url: 9 }), { type: 'user', content: 'compare five laptops' }, ...ev({ web_search: 3, fetch_url: 5 })], activeTools: () => [['delegate', {}]], addNote: (t) => notes.push(t), condensed: true };
    Agent.prototype.suggestHelpers.call(who); Agent.prototype.suggestHelpers.call(who);
    check('it is said once per task, and the tool is there to use', notes.length === 1 && who.toolShortlist.has('delegate') && who.condensed === false, JSON.stringify(notes.length));
    const plain = { ...who, taskMemo: null, activeTools: () => [['web_search', {}]] }; Agent.prototype.suggestHelpers.call(plain); check('nothing is said where the tool can\'t be used', notes.length === 1); }

  // The real delegate, with helpers that behave as scripted.
  const run = async (script, signal) => {
    const made = [];
    const parent = { id: 'p', name: 'Main', model: 'm', workspace: ws, role: 'general', hub: { createAgent(o) {
      const s = script[made.length] || script.at(-1), a = { name: o.name, files: s.files || [], events: s.events || [], stopped: s.stopped, messages: [], waitForIdle: async () => ({ status: s.status || 'idle', answer: s.answer }), send(t) { this.brief = t; }, stop() {} };
      made.push(a); return a; } } };
    return { res: await Agent.prototype.delegate.call(parent, { task: 'Find the cheapest one and report.' }, signal), made };
  };
  const good = await run([{ answer: 'It is $40.' }]);
  check('a good helper runs once and is reported finished', good.made.length === 1 && /finished\. Its report:\nIt is \$40/.test(good.res.text) && !good.res.failed, good.res.text);
  { const kid = { name: 'h', files: [], events: [], messages: [], evidence: [page], send() {}, waitForIdle: async () => ({ status: 'idle', answer: 'Node.js 26.' }) };
    const mum = { id: 'p', name: 'Main', model: 'm', workspace: ws, role: 'general', evidence: ['lookup {}\nold'], hub: { createAgent: () => kid } };
    await Agent.prototype.delegate.call(mum, { task: 'Find the current Node.js LTS line.' });
    check('through the real delegate as well', mum.evidence.length === 2 && mum.evidence[1] === page, JSON.stringify(mum.evidence)); }
  check('each real helper leaves its checked result on record', H.helperResults().length > 0 && H.helperResults().every((r) => r.model && /^(done|partial|failed)$/.test(r.state) && !('task' in r)), JSON.stringify(H.helperResults().slice(0, 3)));
  const second = await run([{ answer: '(no answer)' }, { answer: 'It is $40.' }]);
  check('a failed helper gets one more try, told what went wrong', second.made.length === 2 && /gave no report/.test(second.made[1].brief) && /second try/.test(second.made[1].name) && !second.res.failed && /\$40/.test(second.res.text), second.res.text);
  const { settings } = await import('../server/llm.js');
  const models = async (model, role) => {
    const before = settings.tiers; settings.tiers = { coderFast: 'small-local' };
    const made = [], hub = { createAgent(o) { made.push(o.model); return { name: o.name, files: [], events: [], messages: [], send() {}, waitForIdle: async () => ({ status: 'idle', answer: made.length > 1 ? 'It is $40.' : '(no answer)' }) }; } };
    await Agent.prototype.delegate.call({ id: 'p', name: 'Main', model, workspace: ws, role, hub }, { task: 'Find the cheapest one and report.' }); settings.tiers = before; return made;
  };
  const byRole = [await models('big-local', 'coder'), await models('cloud:x/y', 'coder'), await models('big-local', 'general')].map((m) => m.join('>'));
  check('a coder\'s failed fast helper is tried again on the full model, never on a cloud one instead of a local one', byRole.join() === 'small-local>big-local,small-local>small-local,big-local>big-local', byRole.join());
  const twice = await run([{ status: 'error', answer: '' }]);
  check('two failures are said, not hidden, and there is no third try', twice.made.length === 2 && twice.res.failed && /FAILED/.test(twice.res.text), `${twice.made.length} ${twice.res.text}`);
  const acted = await run([{ answer: '(no answer)', events: [tool('email')] }]), wrote = await run([{ answer: '(no answer)', files: [{ display: 'a.js' }] }]), looked = await run([{ answer: '(no answer)', events: [tool('web_search')] }]);
  check('a helper that acted or wrote files is never run again; one that only looked is', acted.made.length === 1 && wrote.made.length === 1 && looked.made.length === 2);
  const stop = new AbortController(); stop.abort();
  const halted = await run([{ answer: '(no answer)' }], stop.signal);
  check('a helper the user stopped is not started again', halted.made.length === 1 && halted.res.failed);
  const byHand = await run([{ answer: '(no answer)', stopped: true }]);
  check('nor is one stopped on its own in the sidebar', byHand.made.length === 1 && byHand.res.failed);
  const act = (name, action, result, status = 'done') => ({ type: 'tool', name, args: { action }, result, status });
  const did = await run([{ answer: 'All handled.', events: [act('email', 'send', 'Sent to pat@example.com\nbody'), act('email', 'search', '3 messages'), act('transactions', 'import', 'Imported $912.44 rent'), act('schedule', 'add', '', 'interrupted'), act('email', 'send', 'no', 'denied'), tool('web_search')] }]);
  check('what the helper already did is told from the record, once', /Already done by this helper[^\n]*\n- email send: done \(Sent to pat@example\.com\)\n- transactions import: done\n- schedule add: outcome unknown[^\n]*$/.test(did.res.text), did.res.text);
  check('money details stay out of it, and lookups or refused calls are no receipts', !/912|3 messages|denied/.test(did.res.text) && !/Already done/.test(good.res.text));
  const claim = async (answer, events) => (await run([{ answer, events }])).res.text;
  check('"I sent it" with nothing sent is caught', /nothing was sent/.test(await claim('I sent the email to Pat.', [act('email', 'search', 'x')])) && /nothing was sent/.test(await claim('The email has been sent.', [act('email', 'send', 'no', 'denied')])));
  check('a real send, a quote and a draft are not', (await Promise.all([claim('I sent the email to Pat.', [act('email', 'send', 'Sent')]), claim('The page says "I sent the form in May".', []), claim('I drafted the email; it is not sent.', [act('email', 'draft', 'Saved')]), claim('I have sent the message.', [tool('browser_click')])])).every((t) => !/nothing was sent/.test(t)));
  const lied = await run([{ answer: 'Saved everything to `out/summary.md`.' }]);
  check('the parent is told which part is missing', /only PART/.test(lied.res.text) && /out\/summary\.md, but it isn't there/.test(lied.res.text) && !lied.res.failed, lied.res.text);
} finally { fs.rmSync(tmp, { recursive: true, force: true }); }
if (failed) { console.log(`${failed} check(s) failed`); process.exit(1); }
console.log('all checks passed'); process.exit(0);
