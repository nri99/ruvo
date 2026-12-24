import { marked } from '/vendor/marked.js';
import DOMPurify from '/vendor/purify.js';
import { helpersHtml } from '/helperlist.js';
import { modelOptionsHtml, modelHint, modelShortName, modelLabel, billingTag, billingWhy } from '/modellist.js';

// ---- helpers ----------------------------------------------------------------

const $ = (sel, el = document) => el.querySelector(sel);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const store = {
  get(k, d) { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* storage unavailable */ } },
};

let linkedAgent = new URLSearchParams(location.search).get('agent');
marked.setOptions({ gfm: true, breaks: true });
DOMPurify.addHook('afterSanitizeAttributes', (node) => {
  if (node.tagName === 'A') {
    node.setAttribute('target', '_blank');
    node.setAttribute('rel', 'noopener noreferrer');
  }
});
const md = (text) => DOMPurify.sanitize(marked.parse(text || ''));

function timeAgo(ts) {
  const s = Math.round((Date.now() - ts) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return new Date(ts).toLocaleDateString();
}

const ICONS = {
  terminal: '<path d="M4 17l6-5-6-5M12 19h8"/>',
  file: '<path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z"/><path d="M14 3v6h6"/>',
  edit: '<path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z"/>',
  folder: '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>',
  search: '<circle cx="11" cy="11" r="7"/><path d="M21 21l-4.3-4.3"/>',
  globe: '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18"/>',
  cursor: '<path d="M4 4l7 17 2.5-7.5L21 11z"/>',
  keyboard: '<rect x="2" y="6" width="20" height="12" rx="2"/><path d="M6 10h.01M10 10h.01M14 10h.01M18 10h.01M7 14h10"/>',
  list: '<path d="M9 6h11M9 12h11M9 18h11M4 6l1 1 2-2M4 12l1 1 2-2M4 18l1 1 2-2"/>',
  scroll: '<path d="M12 5v14M5 12l7 7 7-7"/>',
  back: '<path d="M19 12H5M12 19l-7-7 7-7"/>',
  eye: '<path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/>',
};
const icon = (name) => `<svg class="ic" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${ICONS[name] || ICONS.list}</svg>`;

const TOOL_META = {
  run_command: { icon: 'terminal', title: (a) => `<span class="mono">$ ${esc(a.command)}</span>` },
  read_file: { icon: 'file', title: (a) => `Read <span class="mono">${esc(a.path)}</span>` },
  write_file: { icon: 'edit', title: (a) => `Write <span class="mono">${esc(a.path)}</span>` },
  edit_file: { icon: 'edit', title: (a) => `Edit <span class="mono">${esc(a.path)}</span>` },
  list_dir: { icon: 'folder', title: (a) => `List <span class="mono">${esc(a.path || '.')}</span>` },
  search_files: { icon: 'search', title: (a) => `Search files for <span class="mono">${esc(a.query)}</span>` },
  web_search: { icon: 'search', title: (a) => `Web search: <b>${esc(a.query)}</b>` },
  fetch_url: { icon: 'globe', title: (a) => `Read <span class="mono">${esc(a.url)}</span>` },
  watch_price: { icon: 'search', title: (a) => (a.action === 'add' ? `Watch prices: <b>${esc(a.kind)}</b> ${esc(a.where || `${a.from || ''} → ${a.to || ''}`)}` : `Price watches: ${esc(a.action)}`) },
  pc_health: { icon: 'terminal', title: () => 'Run the PC health checks' },
  travel_agent: { icon: 'search', title: (a) => `Travel agent: <b>${esc(a.command || '')}</b> ${esc([a.from, a.to].filter(Boolean).join(' → '))} ${esc([a.depart, a.return].filter(Boolean).join(' → '))}` },
  records: { icon: 'list', title: (a) => (a.action === 'add' || a.action === 'update' ? `${a.action === 'add' ? 'Save' : 'Update'} record: <b>${esc(a.title || a.id || '')}</b>` : a.action === 'upcoming' ? 'Check what\'s due' : `Records: ${esc(a.action)}`) },
  transactions: { icon: 'list', title: (a) => (a.action === 'import' ? `Import statement <span class="mono">${esc(a.path || '')}</span>` : a.action === 'search' ? `Search transactions: <b>${esc(a.query || a.category || '')}</b>` : a.action === 'recurring' ? 'Find repeating charges' : 'Spending summary') },
  request_sign_in: { icon: 'globe', title: (a) => `Ask you to sign in: <b>${esc(a.site)}</b>` },
  deal_search: { icon: 'search', title: (a) => (a.kind === 'flight' ? `Find flights <b>${esc(a.from)} → ${esc(a.to)}</b> ${esc(a.depart || '')}` : a.kind === 'hotel' ? `Find hotels in <b>${esc(a.where)}</b> ${esc(a.checkin || '')} → ${esc(a.checkout || '')}` : `Find rental cars at <b>${esc(a.where)}</b> ${esc(a.pickup || '')} → ${esc(a.dropoff || '')}`) },
  download_file: { icon: 'file', title: (a) => `Download <span class="mono">${esc(a.url)}</span>` },
  browser_open: { icon: 'globe', title: (a) => `Open <span class="mono">${esc(a.url)}</span>` },
  browser_read: { icon: 'globe', title: () => 'Read the page' },
  browser_click: { icon: 'cursor', title: (a) => `Click element [${esc(a.ref)}]` },
  browser_type: { icon: 'keyboard', title: (a) => `Type “${esc(a.text)}” into [${esc(a.ref)}]${a.submit ? ' and press Enter' : ''}` },
  browser_scroll: { icon: 'scroll', title: (a) => `Scroll ${esc(a.direction)}` },
  browser_back: { icon: 'back', title: () => 'Go back' },
  browser_look: { icon: 'eye', title: () => 'Look at the page' },
  update_plan: { icon: 'list', title: () => 'Update plan' },
  for_each: { icon: 'list', title: (a) => `Go through <span class="mono">${esc(Array.isArray(a.items) ? `${a.items.length} items` : a.items)}</span>: ${esc(a.instruction)}` },
  read_document: { icon: 'file', title: (a) => `Read document <span class="mono">${esc(a.path)}</span>${a.sheet ? ` (sheet ${esc(a.sheet)})` : ''}` },
  create_document: { icon: 'edit', title: (a) => `Create <span class="mono">${esc(a.path)}</span>` },
  run_python: { icon: 'terminal', title: (a) => `Run Python <span class="muted">(${String(a.code || '').split('\n').length} lines)</span>` },
  remember: { icon: 'list', title: (a) => `Remember: ${esc(a.fact)}` },
  playbook: { icon: 'list', title: (a) => (a.name ? `Open playbook <b>${esc(a.name)}</b>` : 'List playbooks') },
  delegate: { icon: 'list', title: (a) => `Delegate to helper${a.name ? ` <b>${esc(a.name)}</b>` : ''}: ${esc(String(a.task || '').slice(0, 90))}` },
  desktop_windows: { icon: 'list', title: () => 'List open windows' },
  desktop_read: { icon: 'eye', title: (a) => `Read window <b>${esc(a.window || '(current)')}</b>` },
  desktop_click: { icon: 'cursor', title: (a) => `${a.right ? 'Right-click' : 'Click'} app control [${esc(a.ref)}]` },
  desktop_type: { icon: 'keyboard', title: (a) => `Type “${esc(String(a.text || '').slice(0, 60))}” into app control [${esc(a.ref)}]${a.submit ? ' and press Enter' : ''}` },
  desktop_keys: { icon: 'keyboard', title: (a) => `Press <span class="mono">${esc(a.keys)}</span>${a.window ? ` in ${esc(a.window)}` : ''}` },
  desktop_launch: { icon: 'terminal', title: (a) => `Start <span class="mono">${esc(a.app)}</span>` },
  desktop_look: { icon: 'eye', title: (a) => `Look at ${esc(a.window || 'the screen')}` },
  ask_user: { icon: 'list', title: (a) => `Ask you: ${esc(String(a.question || '').slice(0, 100))}` },
  search_my_files: { icon: 'search', title: (a) => `Search your files: <b>${esc(a.query)}</b>` },
  save_tool: { icon: 'edit', title: (a) => `Save new tool <b>${esc(a.name)}</b>` },
};

// Tools whose output belongs in the Terminal tab.
const TERMINAL_TOOLS = new Set(['run_command', 'run_python']);

const STATUS_LABEL = {
  idle: 'Idle', running: 'Working…', waiting: 'Needs your approval', error: 'Error',
};

const EXAMPLES = [
  { role: 'general', name: 'Set me up', task: 'Use the get-started playbook to get to know me and set Ruvo up for my life.' },
  { role: 'general', name: "What's coming up", task: 'What bills, renewals and important dates do I have coming up in the next 30 days?' },
  { role: 'general', name: 'Daily briefing', task: 'Set up a daily briefing for me every weekday at 7am that follows the daily-briefing playbook.' },
  { role: 'general', name: 'Where my money went', task: 'Import the bank statements in my Downloads folder, then tell me where my money went last month and which subscriptions I pay for.' },
  { role: 'general', name: 'Check my email', task: 'Check my email from the last week for bills, renewals, appointments and anything that needs a reply. Save the dates to my records.' },
  { role: 'general', name: 'Remind me', task: 'Remind me Friday at 5pm to call the dentist.' },
  { role: 'it', name: 'PC health check', task: 'Run the pc-health-check playbook on this computer and save the report.' },
  { role: 'researcher', name: 'Research report', task: 'Research the best high-yield savings accounts right now and write a short cited comparison to savings-report.docx.' },
];

// ---- state ------------------------------------------------------------------

const state = {
  agents: new Map(), // id -> summary
  full: new Map(), // id -> full agent (events, plan, files, shot)
  selected: store.get('selected', null),
  models: [],
  modelsOk: true,
  modelsError: '',
  workspacesDir: '',
  tab: store.get('tab', 'browser'),
  expanded: new Set(), // tool event ids the user expanded
  collapsed: new Set(), // tool event ids the user collapsed
  commands: new Map(), // agentId -> [{ name, desc, scope }]
  checkpoints: new Map(), // agentId -> [{ id, label, kind, hash, time }]
  suggestItems: [],
  suggestIdx: 0,
  suggestMode: '',
  suggestToken: '',
  suggestFilesTimer: null,
};

let ws;
// A page left open across an update reconnects by itself but keeps running the old code (2026-11-20: a phone's
// Continue with ChatGPT button still did the old thing after the fix shipped). On every (re)connect the page checks
// whether the server has newer page code and reloads itself if so.
const pageVersion = () => fetch('/app.js', { method: 'HEAD', cache: 'no-store' }).then((r) => r.headers.get('etag') || r.headers.get('last-modified') || '').catch(() => '');
const loadedVersion = pageVersion();
async function reloadIfUpdated() {
  const [was, now] = await Promise.all([loadedVersion, pageVersion()]);
  if (was && now && was !== now) location.reload();
}
let reconnectDelay = 1500;
let reconnectTimer = null;
function connect() {
  clearTimeout(reconnectTimer);
  reconnectTimer = null;
  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
  ws = new WebSocket(`${proto}//${location.host}`);
  ws.onopen = () => {
    reconnectDelay = 1500;
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
    $('#conn').classList.add('on');
    reloadIfUpdated();
  };
  ws.onclose = async () => {
    $('#conn').classList.remove('on');
    // A rejected connection may mean the session ended (password changed, signed out, expired).
    const res = await fetch('/api/session', { cache: 'no-store' }).catch(() => null);
    if (res?.status === 401) { location.replace('/login'); return; }
    clearTimeout(reconnectTimer);
    reconnectTimer = setTimeout(connect, reconnectDelay + Math.round(Math.random() * 500));
    reconnectDelay = Math.min(15000, reconnectDelay * 2);
  };
  ws.onmessage = (e) => handle(JSON.parse(e.data));
}
function reconnectNow() {
  if (!ws || (ws.readyState !== 0 && ws.readyState !== 1)) {
    reconnectDelay = 1500;
    connect();
  }
}
window.addEventListener('online', reconnectNow);
document.addEventListener('visibilitychange', () => { if (!document.hidden) reconnectNow(); });
// While the connection is down (Ruvo restarting), a click used to vanish silently (2026-11-20: a Stop pressed
// during a restart never arrived). Now the page says so; the click can be repeated once it reconnects.
const send = (msg) => {
  if (ws?.readyState === 1) { ws.send(JSON.stringify(msg)); return true; }
  toast('Not connected to Ruvo right now (it may be restarting). Try again in a few seconds.', 'error');
  return false;
};

let focusLessonsOnMemory = false;
// ---- server messages --------------------------------------------------------

function handle(msg) {
  const f = msg.agentId ? state.full.get(msg.agentId) : null;
  const isSel = msg.agentId && msg.agentId === state.selected;
  switch (msg.type) {
    case 'init':
      for (const box of document.querySelectorAll('[data-option]')) box.checked = !!msg.options?.[box.dataset.option];
      // Ruvo was updated since this page loaded: reload to get the new page (a draft in the
      // message box is kept by asking first).
      if (state.uiVersion && msg.uiVersion && msg.uiVersion !== state.uiVersion) {
        if (!$('#input').value.trim()) { location.reload(); return; }
        toast('Ruvo was updated. Reload this page to get the new version.', 'error');
      }
      state.uiVersion = msg.uiVersion;
      setTypingKey(msg.typingKey);
      $('#version').textContent = msg.version ? `v${msg.version}` : '';
      pushKey = msg.pushKey || null;
      syncPush(true, { quiet: true });
      state.agents = new Map(msg.agents.map((a) => [a.id, a]));
      state.workspacesDir = msg.workspacesDir;
      state.roles = msg.roles || [];
      setModels(msg);
      updateMoneyBadge(msg.moneyOpenCount);
      if (!state.agents.has(state.selected)) state.selected = [...state.agents.keys()][0] || null;
      select(state.selected, true);
      // Opened from a notification while no window was open: /?agent=<id>
      if (linkedAgent && state.agents.has(linkedAgent)) { openAgent(linkedAgent); linkedAgent = null; history.replaceState(history.state, '', '/'); }
      // Each tool's usual time (the live progress strip) and what changed since this browser last looked.
      send({ type: 'tool_typical' });
      send({ type: 'whats_new', since: store.get('seenHead', '') });
      break;
    case 'models':
      setModels(msg);
      break;
    case 'engine':
      state.engine = msg.engine;
      renderEngine();
      break;
    case 'memory': {
      renderMemoryNote(msg);
      $('#memory-dir').textContent = msg.memoryDir || '';
      renderImprovements(msg.improvements);
      $('#playbook-dir').textContent = msg.playbookDir;
      $('#playbook-list').innerHTML = msg.playbooks.map((p) => `<li><b>${esc(p.name)}</b>: ${esc(p.description)}</li>`).join('') || '<li>None yet.</li>';
      renderLessons(msg.lessons || []);
      renderFacts(msg.facts || []);
      renderRecords(msg.records || []);
      renderSchedules(msg.schedules || []);
      $('#tx-status').textContent = msg.transactions
        ? `Transactions: ${msg.transactions.count} imported from statements (${msg.transactions.from} to ${msg.transactions.to}; ${msg.transactions.accounts.join(', ')}). Kept on this PC in data/transactions.json.`
        : 'Transactions: none imported yet. Download a statement (CSV or OFX) from your bank and ask an agent to import it.';
      renderWatches(msg.watches || []);
      renderCustomTools(msg.tools || []);
      $('#index-status').textContent = msg.index?.files != null
        ? `Your documents: ${msg.index.files} files indexed for search_my_files${msg.index.updated ? ` (updated ${new Date(msg.index.updated).toLocaleString()})` : ''}${msg.index.running ? '; indexing now…' : ''}.`
        : msg.index?.running ? 'Your documents are being indexed for search_my_files…' : '';
      if (!$('#memory-dialog').open) $('#memory-dialog').showModal();
      if (focusLessonsOnMemory) {
        focusLessonsOnMemory = false;
        $('#lesson-list')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }
      break;
    }
    case 'lessons':
      renderLessons(msg.lessons || []);
      break;
    case 'facts':
      renderFacts(msg.facts || []);
      break;
    case 'watches':
      renderWatches(msg.watches || []);
      break;
    case 'records':
      renderRecords(msg.records || []);
      break;
    case 'improvements':
      renderImprovements(msg.improvements);
      if (msg.done !== undefined) toast(msg.done ? `Improvement run finished: ${msg.done} task${msg.done > 1 ? 's' : ''} looked at (see Memory & playbooks).` : 'Improvement run finished: nothing needed improving.');
      break;
    case 'improver':
      toast(`Self-improvement: ${msg.text}`);
      break;
    case 'memory_note':
      renderMemoryNote(msg);
      break;
    case 'memory_dir':
      $('#memory-dir-input').value = msg.dir || '';
      $('#memory-dir').textContent = msg.dir || '';
      break;
    case 'agent_browser':
      renderAgentBrowser(msg.info);
      break;
    case 'connected_sites':
      renderConnectedSites(msg.sites || []);
      break;
    case 'email_watch':
      renderEmailWatch(msg.watch);
      break;
    case 'email':
      renderEmail(msg.status);
      renderEmailWatch(msg.watch);
      if (msg.error) { $('#email-state').textContent = msg.error; toast(msg.error, 'error'); }
      else if (msg.connected) { $('#email-form').reset(); toast(`Email connected (${(msg.status || []).map((a) => a.address).join(', ')}). Agents can use it from their next step.`); }
      break;
    case 'alert':
      toast(`${msg.title}: ${msg.body}`);
      if (document.hidden) notify(msg.title, { body: msg.body, tag: msg.tag || `alert-${msg.agentId}-${Date.now()}` }, msg.agentId);
      break;
    case 'schedules':
      renderSchedules(msg.schedules || []);
      break;
    case 'push_status':
      break;
    case 'custom_tools':
      renderCustomTools(msg.tools || []);
      break;
    case 'event_remove':
      if (f) f.events = f.events.filter((e) => e.id !== msg.eventId);
      if (isSel) document.getElementById(`ev-${msg.eventId}`)?.remove();
      break;
    case 'agent_summary': {
      notifyStatusChange(state.agents.get(msg.agent.id), msg.agent);
      state.agents.set(msg.agent.id, msg.agent);
      updateTitle();
      const full = state.full.get(msg.agent.id);
      if (full) Object.assign(full, msg.agent);
      renderSidebar();
      if (msg.agent.id === state.selected) renderHeader();
      if (msg.agent.parentId && msg.agent.parentId === state.selected) renderPlan();
      break;
    }
    case 'task_timeline': {
      const box = document.querySelector(`#ev-${msg.eventId} .time-box`);
      if (box) renderTimeline(box, msg.breakdown);
      break;
    }
    case 'tool_typical':
      state.typical = msg.typical || {};
      break;
    case 'compare_ready':
      renderCompare(msg);
      break;
    case 'whats_new':
      renderWhatsNew(msg, state.forceWhatsNew);
      state.forceWhatsNew = false;
      break;
    case 'health_status':
      renderHealth(msg);
      break;
    case 'money_status':
      renderMoney(msg);
      break;
    case 'money_flip_draft': {
      const box = $('#money-draft-box');
      if (box) { box.textContent = msg.draft || ''; box.hidden = !msg.draft; }
      break;
    }
    case 'agent_created':
      openAgent(msg.id);
      // Says which model it got, so a task never starts on a model the user didn't mean (2026-11-20).
      if (msg.model) toast(`Created ${msg.name || 'the agent'} on ${modelShortName(msg.model, state.models)}${/^cloud:/.test(msg.model) ? '' : ' (this PC)'}.`, 'info');
      break;
    case 'agent_full':
      state.full.set(msg.agent.id, msg.agent);
      state.agents.set(msg.agent.id, { ...state.agents.get(msg.agent.id), ...msg.agent });
      if (msg.agent.id === state.selected) renderAgent();
      break;
    case 'agent_removed':
      state.agents.delete(msg.id);
      state.full.delete(msg.id);
      if (state.selected === msg.id) { select([...state.agents.keys()][0] || null); mobileView('list', false); }
      else renderSidebar();
      break;
    case 'event_add':
      if (msg.event.type === 'question') notifyQuestion(msg.agentId, msg.event);
      if (!f) break;
      f.events.push(msg.event);
      if (isSel) {
        appendEvent(msg.event);
        if (TERMINAL_TOOLS.has(msg.event.name)) renderTerminal();
      }
      break;
    case 'event_update': {
      if (!f) break;
      const i = f.events.findIndex((e) => e.id === msg.event.id);
      if (i >= 0) f.events[i] = msg.event;
      if (isSel) {
        replaceEvent(msg.event);
        if (TERMINAL_TOOLS.has(msg.event.name)) renderTerminal();
      }
      break;
    }
    case 'event_delta': {
      const ev = f?.events.find((e) => e.id === msg.eventId);
      if (!ev) break;
      ev[msg.field] = (ev[msg.field] || '') + msg.text;
      if (isSel) applyDelta(ev, msg.field, msg.text);
      break;
    }
    case 'plan':
      if (f) f.plan = msg.plan;
      if (isSel) { renderPlan(); markTab('plan'); }
      break;
    case 'file_change':
      if (f) f.files.push(msg.change);
      if (isSel) { renderFiles(); markTab('files'); }
      break;
    case 'screenshot':
      if (f) f.shot = msg.shot;
      if (isSel) {
        if (msg.shot) setPanelHidden(false);
        renderBrowser();
        markTab('browser');
      }
      break;
    case 'ui_updated':
      // Ruvo's page was updated: reload now, unless that would lose a draft or the user is
      // in control of a browser (then say so).
      if (msg.uiVersion && msg.uiVersion !== state.uiVersion) {
        if (!$('#input').value.trim() && !controlling) location.reload();
        else toast('Ruvo was updated. Reload this page when you\'re done to get the new version.');
      }
      break;
    case 'browser_picker':
      if (isSel && controlling) showPicker(msg.picker);
      break;
    case 'toast':
      toast(msg.message, msg.level);
      break;
    case 'options':
      // Settings on/off options (llm.js OPTIONS).
      for (const box of document.querySelectorAll('[data-option]')) box.checked = !!msg.options?.[box.dataset.option];
      break;
    case 'cloud_status':
      renderCloud(msg);
      break;
    case 'finance_status':
      renderFinance(msg);
      break;
    case 'finance_link_token':
      openPlaidLink(msg.token);
      break;
    // Sign in with ChatGPT: the sign-in page opened in the PC's browser (the link is a fallback for this PC only:
    // its answer goes to 127.0.0.1 on the PC running Ruvo).
    case 'chatgpt_signin_started':
      chatgptSigninStarted(msg.url);
      break;
    case 'cloud_refresh':
      if (msg.message) toast(msg.message, /^Signed in/.test(msg.message) ? 'info' : 'error');
      send({ type: 'cloud_status' }); send({ type: 'finance_status' });
      break;
    case 'mcp_status':
      renderMcp(msg);
      break;
    case 'maintenance_result': {
      // Settings → Maintenance: the job's output (maintenance.js).
      const out = $('#maint-output');
      out.hidden = false;
      out.textContent = msg.running ? `Running ${msg.action.replace('_', ' ')}…` : msg.text;
      if (!msg.running) toast(msg.ok ? `${msg.action.replace('_', ' ')} finished` : `${msg.action.replace('_', ' ')} failed`, msg.ok ? 'info' : 'error');
      break;
    }
    case 'gaming':
      if (msg.gaming) toast(`Gaming mode: ${msg.games.join(', ')} is running, so the AI model frees the graphics card when idle.`, 'info');
      break;
    case 'coder_commands_list': {
      const targetId = msg.agentId || state.selected;
      const cmds = [...(msg.builtin || []), ...(msg.custom || [])];
      if (targetId) state.commands.set(targetId, cmds);
      if (!msg.agentId || msg.agentId === state.selected) refreshSuggest();
      break;
    }
    case 'coder_files_list': {
      if (msg.agentId && msg.agentId !== state.selected) break;
      const val = $('#input')?.value || '';
      const at = val.match(/@([^\s]*)$/);
      if (at && Array.isArray(msg.files)) {
        renderSuggest(
          msg.files.slice(0, 20).map((fPath) => ({ name: `@${fPath}`, desc: 'workspace file', insert: `@${fPath} ` })),
          'file',
          `@${at[1] || ''}`,
        );
      }
      break;
    }
    case 'coder_checkpoints_list': {
      const targetId = msg.agentId || state.selected;
      if (targetId) state.checkpoints.set(targetId, Array.isArray(msg.checkpoints) ? msg.checkpoints : []);
      if (!msg.agentId || msg.agentId === state.selected) renderFiles();
      if (msg.created) toast(`Saved checkpoint ${msg.created.id} (${msg.created.label}).`, 'info');
      else if (msg.rewound?.ok) toast(`Rewound workspace to ${msg.rewound.checkpoint.id} (${msg.rewound.checkpoint.label}).`, 'info');
      break;
    }
    case 'coder_init_result':
      if (msg.ok) toast(`Created RUVO.md (${msg.bytes} bytes).`, 'info');
      break;
    case 'bestof_progress':
      toast(`Running Best-of-${msg.count || 2} isolated worktree attempts…`, 'info');
      break;
    case 'bestof_result':
      toast(
        msg.ok
          ? `Best-of-${msg.count || 2} merged ${msg.winner?.label || 'winner'}.`
          : (msg.error || `Best-of-${msg.count || 2}: no passing changes to merge.`),
        msg.ok ? 'info' : 'error',
      );
      break;
  }
}

function setModels(msg) {
  state.models = msg.models || [];
  state.modelsOk = msg.ok !== false;
  state.modelsError = msg.error || '';
  if (msg.engine) state.engine = msg.engine;
  renderEngine();
  if (state.selected) renderHeader();
}

// ---- selection & rendering ----------------------------------------------------

function select(id, force) {
  if (id === state.selected && !force && state.full.has(id)) return;
  state.selected = id;
  store.set('selected', id);
  hideSuggest();
  if (id) {
    if (state.full.has(id)) renderAgent();
    send({ type: 'get_agent', id });
    if (state.agents.get(id)?.role === 'coder') {
      send({ type: 'coder_checkpoints', id });
      send({ type: 'coder_commands', id });
    }
  }
  renderSidebar();
  $('#empty').hidden = !!id;
  $('#agent-view').hidden = !id;
  if (!id) renderPanels();
  else if (state.full.has(id)) scrollChatToEnd(); // now that it's shown
}

function renderSidebar() {
  const all = [...state.agents.values()];
  const byRecent = (a, b) => b.updatedAt - a.updatedAt;
  const list = all.filter((a) => !a.parentId || !state.agents.has(a.parentId)).sort(byRecent)
    .flatMap((a) => [a, ...all.filter((c) => c.parentId === a.id).sort(byRecent)]);
  $('#agent-list').innerHTML = list.length
    ? list.map((a) => `
      <button class="agent-item ${a.id === state.selected ? 'active' : ''} ${a.parentId ? 'child' : ''}" data-id="${esc(a.id)}">
        <div class="agent-item-top">
          <span class="dot ${esc(a.status)}"></span>
          <span class="agent-item-name ellipsis">${esc(a.name)}</span>
          ${a.pendingApprovals ? '<span class="pill warn">approve</span>' : ''}
          <span class="agent-item-time">${timeAgo(a.updatedAt)}</span>
        </div>
        <div class="agent-item-task ellipsis">${esc(a.lastTask || 'No tasks yet')}</div>
        <div class="agent-item-model mono">${esc(a.model)}${a.role && a.role !== 'general' ? `<span class="role-pill">${esc(roleName(a.role))}</span>` : ''}</div>
      </button>`).join('')
    : '<div class="side-empty muted">No agents yet.</div>';
}

function renderEngine() {
  const eng = state.engine || {};
  const sel = $('#engine-select');
  sel.value = eng.engine || 'ollama';
  sel.querySelector('option[value=llamacpp]').disabled = !eng.llamacppAvailable;
  const srv = eng.server || {};
  const st = $('#engine-status');
  $('#slots-wrap').hidden = eng.engine !== 'llamacpp';
  $('#slots-select').value = String(eng.slots || srv.slots || 1);
  $('#unload-wrap').hidden = eng.engine !== 'llamacpp';
  $('#unload-select').value = String(srv.unloadAfterMin ?? 30);
  if (eng.engine === 'llamacpp') {
    const busy = srv.slots > 1 ? ` · ${srv.busy}/${srv.slots} busy` : '';
    st.innerHTML = srv.loading
      ? `<span class="spin"></span> <span class="ellipsis">Loading ${esc(srv.loading)}…</span>`
      : srv.running
        ? `<span class="dot ${srv.busy ? 'running' : 'idle on'}"></span> <span class="ellipsis" title="${esc(srv.model)}"><span class="mono">${esc(srv.model)}</span> · ${Math.round(srv.ctx / 1024)}K${srv.slots > 1 ? ' each' : ''}${srv.vision ? ` · vision on ${srv.gpuVision ? 'GPU' : 'CPU'}` : ''}${busy}</span>`
        : '<span class="dot"></span> Idle (model loads on first use)';
  } else {
    st.innerHTML = '';
  }
  const el = $('#ollama-status');
  const pill = $('#engine-pill');
  if (state.modelsOk) {
    const n = state.models.filter((m) => m.tools).length;
    el.innerHTML = `${n} tool-capable model${n === 1 ? '' : 's'} <button class="btn ghost small" id="retry-models" title="Rescan models">↻</button>`;
    el.classList.remove('bad');
    if (pill) {
      const stateWord = eng.engine === 'llamacpp' ? (srv.loading ? 'Loading…' : srv.running ? 'Running' : 'Idle') : 'Ollama';
      pill.textContent = `${stateWord} · ${n} model${n === 1 ? '' : 's'}`;
    }
  } else {
    el.innerHTML = `<span class="dot error"></span> ${esc(state.modelsError)} <button class="btn ghost small" id="retry-models">Retry</button>`;
    el.classList.add('bad');
    if (pill) pill.textContent = 'Engine error';
  }
}

const roleName = (id) => state.roles?.find((r) => r.id === id)?.name || id;

function roleOptions(selected) {
  return (state.roles || []).map((r) => `<option value="${esc(r.id)}" ${r.id === selected ? 'selected' : ''}>${esc(r.name)}</option>`).join('');
}

// Grouped by where each model runs (This PC / Cloud): see modellist.js.
const modelOptions = (selected) => modelOptionsHtml(state.models, selected);

function renderHeader() {
  const a = state.full.get(state.selected) || state.agents.get(state.selected);
  if (!a) return;
  const nameEl = $('#agent-name');
  if (document.activeElement !== nameEl) nameEl.textContent = a.name;
  $('#agent-dot').className = `dot ${a.status}`;
  $('#agent-status').textContent = (a.status === 'running' && a.activity) || STATUS_LABEL[a.status] || a.status;
  $('#agent-status').className = `status-text ${a.status}`;
  $('#agent-workspace').textContent = a.workspace;
  // Rebuilt only when the list changes: status updates arrive every few seconds while an agent works, and rebuilding
  // an open picker can close it on a phone (2026-11-20).
  // An agent whose model isn't available any more (removed, signed out, cloud turned off) says so before its next task fails.
  const gone = !!(a.model && state.models.length && !state.models.some((m) => m.name === a.model));
  $('#model-gone').hidden = !gone;
  if (gone) $('#model-gone-text').textContent = `This agent's model (${modelShortName(a.model, state.models)}) isn't available any more, so its next task would fail.`;
  // The model, always visible next to the agent's name (on a phone the picker is behind Settings).
  const chip = $('#agent-model-chip');
  // Its Free / Plan / Paid tag first, with the evidence on hover (billing.js).
  const chipModel = state.models.find((m) => m.name === a.model);
  const chipTag = chipModel ? billingTag(chipModel) : '';
  // Under the message box, as in Claude Code: the model, then its thinking level ("Default" when it has levels but none is picked).
  const chipLevel = chipModel?.efforts?.length ? (chipModel.efforts.includes(a.effort) ? LEVEL[a.effort] : 'Auto') : '';
  chip.innerHTML = `${esc(`${chipTag ? `[${chipTag}] ` : ''}${modelShortName(a.model, state.models)}`)}${chipLevel ? `<span class="chip-level">${chipLevel}</span>` : ''}`;
  chip.title = chipModel ? billingWhy(chipModel) : '';
  chip.classList.toggle('cloud', /^cloud:/.test(a.model || ''));
  const modelSel = $('#agent-model');
  const modelHtml = modelOptions(a.model);
  if (modelSel.dataset.html !== modelHtml) { modelSel.innerHTML = modelHtml; modelSel.dataset.html = modelHtml; }
  $('#agent-role').innerHTML = roleOptions(a.role || 'general');
  const isCoder = a.role === 'coder';
  const modeSel = $('#agent-mode');
  if (modeSel) {
    modeSel.hidden = !isCoder;
    modeSel.value = a.permissionMode || (a.autoApprove ? 'auto' : 'ask');
  }
  const cloudOrAuto = /^(cloud|auto):/.test(a.model || '');
  $('#agent-ctx').hidden = cloudOrAuto;
  const autoOpt = $('#agent-ctx option[value="0"]');
  autoOpt.textContent = a.ctxSize && !a.numCtx ? `Auto ctx (${Math.round(a.ctxSize / 1024)}K)` : 'Auto ctx';
  $('#agent-ctx').value = String(a.numCtx || 0);
  $('#agent-think').value = a.think || 'auto';
  $('#agent-think').disabled = a.caps && !a.caps.thinking;
  $('#agent-vision-wrap').hidden = !a.caps?.vision;
  $('#agent-vision').checked = !!a.vision;
  $('#agent-auto').checked = !!a.autoApprove;
  $('#agent-selfcheck').checked = a.selfCheck !== false;
  $('#agent-budget').value = String(a.workBudget || 0);
  const ctxPill = $('#agent-ctx-pill');
  if (ctxPill) {
    const u = a.usage || {};
    const ctxMax = Number(a.ctxSize) || 0;
    const usedTok = Number(u.lastPromptTokens) || ((Number(u.promptTokens) || 0) + (Number(u.cachedTokens) || 0));
    const pct = ctxMax > 0 && usedTok > 0 ? Math.min(100, Math.round((usedTok / ctxMax) * 100)) : 0;
    const parts = [];
    if (pct > 0) parts.push(`ctx ${pct}%`);
    if (Number(u.lastTps) > 0) parts.push(`${Number(u.lastTps).toFixed(1)} tok/s`);
    if (a.savings?.isLocal && Number(a.savings.savedUsd) > 0) parts.push(`local · saved ~$${Number(a.savings.savedUsd).toFixed(4)}`);
    ctxPill.hidden = parts.length === 0;
    ctxPill.textContent = parts.join(' · ');
    ctxPill.classList.toggle('warn', pct >= 75);
  }
  const busy = a.status === 'running' || a.status === 'waiting';
  $('#stop-btn').hidden = !busy;
  $('#send-btn').textContent = busy ? 'Queue' : 'Send';
}

function renderAgent() {
  renderHeader();
  const f = state.full.get(state.selected);
  const tl = $('#timeline');
  tl.innerHTML = '';
  if (f) {
    if (!f.events.length) tl.innerHTML = `<div class="timeline-empty muted">Give <b>${esc(f.name)}</b> a task below.</div>`;
    for (const ev of f.events) tl.appendChild(eventEl(ev));
  }
  scrollChatToEnd();
  renderPanels();
}

// Opening a chat shows its newest message (2026-11-23: the scroll ran while the chat was still hidden or being laid
// out, so it stayed at the top). Again after layout and once late content (pictures, long answers) has settled.
function scrollChatToEnd() {
  const tl = $('#timeline');
  const go = () => { tl.scrollTop = tl.scrollHeight; };
  go();
  requestAnimationFrame(() => { go(); requestAnimationFrame(go); });
  setTimeout(go, 300);
}

function renderPanels() {
  renderBrowser();
  renderPlan();
  renderFiles();
  renderTerminal();
  showTab(state.tab);
}

// ---- timeline events --------------------------------------------------------

// What kind of problem a thumbs-down was (feedback.js KINDS): the improvement queue is sorted by these.
const RATE_KINDS = [['facts', 'Wrong facts'], ['place', 'Wrong place or dates'], ['slow', 'Too slow'], ['missed', 'Didn\'t do what I asked'], ['broke', 'Broke or errored']];
const secsText = (s) => (s >= 60 ? `${Math.floor(s / 60)} min ${Math.round(s % 60)} s` : `${Math.round(s)} s`);
// "Where the time went" (server: task_timeline, trace.js timeBreakdown): a bar per part, biggest first.
function renderTimeline(box, b) {
  if (!b) { box.innerHTML = '<span class="muted small">No timing for this task (it ran before timing was recorded).</span>'; return; }
  const total = Math.max(1, b.total);
  const cost = b.cost ? `<div class="small">Cost: <b>${esc(b.cost.text)}</b>${b.cost.inTokens || b.cost.outTokens ? ` <span class="muted">(${b.cost.estimated ? 'about ' : ''}${Math.round(b.cost.inTokens / 1000)}k tokens in, ${Math.round(b.cost.outTokens / 1000)}k out)</span>` : ''}</div>` : '';
  // The thinking level sent and the reasoning tokens the provider reported for it (proof the level is honored).
  const th = b.thinking;
  const lvName = (l) => ({ low: 'Low', medium: 'Medium', high: 'High', default: 'Default' })[l] || l;
  const thinking = th?.steps ? `<div class="small">Thinking: ${Object.entries(th.levels).map(([l, v]) => `<b>${lvName(l)}</b> on ${v.steps} step${v.steps === 1 ? '' : 's'}${v.reasoning != null ? `, ${v.reasoning.toLocaleString()} reasoning tokens` : ''}`).join('; ')}${th.reported ? '' : ' <span class="muted">(the provider reported no reasoning tokens)</span>'}</div>` : '';
  box.innerHTML = `<div class="small"><b>${secsText(b.total)}</b> in all on ${esc(modelShortName(b.model, state.models))}, ${b.steps} tool call${b.steps === 1 ? '' : 's'}</div>${cost}${thinking}${b.parts.map((p) => `
    <div class="time-row"><span class="time-label">${esc(p.label)}</span><span class="time-bar"><span style="width:${Math.max(2, Math.round((100 * p.secs) / total))}%"></span></span><span class="time-secs">${secsText(p.secs)}</span></div>`).join('')}`;
}
// Live progress while an agent works (2026-11-20): "Step 7 · travel_agent · 2:31 so far · usually about 4 min", with
// Stop and Wrap up now. Built from the agent's events; "usually" is the tool's median over 30 days (server: tool_typical).
const clock = (ms) => { const s = Math.max(0, Math.round(ms / 1000)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
function runStripText(events, typical = {}, now = Date.now()) {
  const start = [...events].reverse().find((e) => e.type === 'user');
  if (!start) return '';
  const since = events.slice(events.indexOf(start) + 1);
  const tools = since.filter((e) => e.type === 'tool');
  const live = [...tools].reverse().find((e) => ['pending', 'running', 'waiting'].includes(e.status));
  const parts = [`Step ${tools.length + (live ? 0 : 1)}`];
  if (live) {
    parts.push(live.status === 'waiting' ? `${live.name} (waiting for your OK)` : live.name);
    parts.push(`${clock(now - live.ts)} on this step`);
    if (typical[live.name]) parts.push(`usually about ${secsText(typical[live.name])}`);
  } else parts.push('thinking');
  parts.push(`${clock(now - start.ts)} so far`);
  return parts.join(' · ');
}
function renderRunStrip() {
  const a = state.agents.get(state.selected);
  const f = state.full.get(state.selected);
  const strip = $('#run-strip');
  const on = !!(a && f && ['running', 'waiting'].includes(a.status));
  strip.hidden = !on;
  if (on) $('#run-text').textContent = runStripText(f.events, state.typical || {});
}
setInterval(renderRunStrip, 1000);
// What's new (server: whats_new): commits since the version this browser last saw. The first visit only remembers it.
function renderWhatsNew(msg, force = false) {
  const seen = store.get('seenHead', '');
  if (!msg.head) return;
  if (!seen && !force) { store.set('seenHead', msg.head); return; }
  if (!msg.commits?.length || (!force && seen === msg.head)) { if (force) toast('Nothing new since you last looked.', 'info'); return; }
  $('#whatsnew-list').innerHTML = msg.commits.map((c) => `<li data-hash="${esc(c.hash)}" data-subject="${esc(c.subject)}"><span class="muted small">${esc(c.date)}</span> ${esc(c.subject)}
    <button type="button" class="link-btn" data-broke>This broke something</button>
    <span class="broke-form" hidden><input class="broke-note" placeholder="What broke? (optional)"><button type="button" class="btn small primary" data-broke-send>Send</button></span></li>`).join('');
  $('#whatsnew-dialog').dataset.head = msg.head;
  if (!$('#whatsnew-dialog').open) $('#whatsnew-dialog').showModal();
}
function renderCompare(msg) {
  const col = (s, side) => `<div class="small"><b>${esc(modelShortName(s.model, state.models))}</b>${s.seconds != null ? ` · ${secsText(s.seconds)}` : ''}${s.cost ? ` · ${esc(s.cost)}` : ''}</div><div class="md compare-answer">${md(s.answer || '(no answer)')}</div>`;
  $('#compare-request').textContent = `“${msg.request.slice(0, 200)}”`;
  $('#compare-a').innerHTML = col(msg.a, 'a');
  $('#compare-b').innerHTML = col(msg.b, 'b');
  // The buttons name the models (on a phone the answers stack, so "left" and "right" don't apply).
  $('#compare-dialog [data-pick="a"]').textContent = `${modelShortName(msg.a.model, state.models).replace(/ \(.*$/, '')} is better`;
  $('#compare-dialog [data-pick="b"]').textContent = `${modelShortName(msg.b.model, state.models).replace(/ \(.*$/, '')} is better`;
  $('#compare-dialog').dataset.pair = msg.pairId;
  if (!$('#compare-dialog').open) $('#compare-dialog').showModal();
}
// Settings → Cloud models: this month's cost, the cap, and each cloud model's price (dollars per million tokens).
function renderCloudCost(msg) {
  const box = $('#cloud-cost');
  if (!msg.enabled || !msg.pricedModels?.length) { box.innerHTML = ''; return; }
  const p = msg.prices || {};
  // Folded into one line (the owner: "the cost portion takes up too much space"); kept open while editing.
  const wasOpen = box.querySelector('details')?.open;
  box.innerHTML = `<details class="set-details cost-details"${wasOpen ? ' open' : ''}><summary>Cost: $${(msg.spend || 0).toFixed(2)} this month${msg.cap ? ` of your $${msg.cap.toFixed(2)} cap` : ''}</summary>
    <label class="small cost-cap">Monthly cap (cloud calls stop when reached; 0 = none) $<input id="cost-cap" type="number" min="0" step="1" value="${msg.cap || 0}"><button type="button" class="btn ghost small" id="cost-cap-save">Save</button></label>
    <div class="cost-rows">${msg.pricedModels.map((m) => `<div class="cost-row" data-model="${esc(m.name)}"><span class="small">${esc(modelShortName(m.name, state.models))}</span>
      <span class="small muted">$ in <input class="price-in" type="number" min="0" step="0.01" value="${p[m.name]?.in ?? ''}" placeholder="?"> out <input class="price-out" type="number" min="0" step="0.01" value="${p[m.name]?.out ?? ''}" placeholder="?"> per 1M tokens</span>
      <span class="set-actions"><button type="button" class="btn ghost small price-save">Save</button>${m.findable ? '<button type="button" class="btn ghost small price-find">Find prices</button>' : ''}</span></div>`).join('')}</div></details>`;
  $('#cost-cap-save').onclick = () => send({ type: 'cloud_set_cap', usd: Number($('#cost-cap').value) || 0 });
  for (const row of box.querySelectorAll('.cost-row')) {
    const model = row.dataset.model;
    row.querySelector('.price-save').onclick = () => {
      const inp = row.querySelector('.price-in').value, out = row.querySelector('.price-out').value;
      send(inp === '' && out === '' ? { type: 'cloud_set_price', model, remove: true } : { type: 'cloud_set_price', model, in: Number(inp), out: Number(out) });
    };
    const find = row.querySelector('.price-find');
    if (find) find.onclick = () => { find.disabled = true; find.textContent = 'Looking…'; send({ type: 'cloud_find_price', model }); };
  }
}
// Health's one-tap fixes (server: health_fix), kept by index for the buttons.
let healthFixList = [];
function renderHealth(h) {
  const li = (s) => `<li>${s}</li>`;
  const ap = h.autopilot || {};
  const iv = h.intelligence;
  healthFixList = h.fixes || [];
  const fixesFor = (about) => healthFixList.map((f, i) => (f.about === about ? ` <button type="button" class="btn small ghost health-fix" data-fix="${i}">${esc(f.label)}</button>` : '')).join('');
  // Errors already looked at ("Mark as seen", kept in this browser) are hidden.
  const seenAt = store.get('healthSeenAt', 0);
  const fresh = (h.errors || []).filter((e) => Date.parse(e.ts) > seenAt);
  const hidden = (h.errors || []).length - fresh.length;
  $('#health-box').innerHTML = `<ul class="health-list">
    ${li(`<b>Startup check:</b> ${h.startup ? (h.startup.ok ? '✓ all good' : `${h.startup.problems.length} problem${h.startup.problems.length > 1 ? 's' : ''}: ${h.startup.problems.map(esc).join('; ')}`) : 'not run yet'}${fixesFor('startup')}`)}
    ${li(`<b>Autopilot:</b> <span class="${ap.state === 'paused' ? 'warn' : ''}">${esc(ap.text || '')}</span>${ap.lastGood ? ` Last good version: ${esc(ap.lastGood)}.` : ''}${ap.failed?.length ? ` Failed lessons: ${ap.failed.map(esc).join(', ')}.` : ''}${fixesFor('autopilot')}`)}
    ${healthFixList.some((f) => f.about === 'cost') ? li(`<b>Cloud prices:</b> some cloud models have no price, so their tasks can't show a cost.${fixesFor('cost')}`) : ''}
    ${li(`<b>Intelligence:</b> ${iv ? `<span class="${iv.worse ? 'warn' : ''}">${esc(iv.verdict)}</span>${iv.heading ? ` (${esc(iv.heading)})` : ''}` : 'no snapshot yet'}`)}
    ${li(`<b>You flagged (14 days):</b> ${h.feedback?.length ? h.feedback.map((f) => `${esc(f.label)} ${f.n}`).join(', ') : 'nothing'}`)}
    ${li(`<b>Recent errors:</b> ${fresh.length ? `<button type="button" class="btn small ghost" id="health-seen">Mark as seen</button><ul>${fresh.map((e) => `<li><span class="muted">${esc(new Date(e.ts).toLocaleString())}</span> ${esc(e.message)}</li>`).join('')}</ul>` : `none new${hidden ? ` (${hidden} already seen)` : ''}`}`)}
  </ul>`;
  $('#health-seen')?.addEventListener('click', () => { store.set('healthSeenAt', Date.now()); renderHealth(h); });
}
$('#health-box').addEventListener('click', (e) => {
  const b = e.target.closest('[data-fix]');
  if (!b) return;
  const f = healthFixList[Number(b.dataset.fix)];
  if (!f) return;
  if (f.kind === 'switch_agents' && !window.confirm(`Switch ${f.names.join(', ')} to Best available? ${f.model} isn't available any more. Their chats are kept.`)) return;
  if (f.kind === 'delete_agents' && !window.confirm(`Delete ${f.ids.length === 1 ? 'this agent' : `these ${f.ids.length} agents`}? ${f.model} isn't available any more.\n\n${f.names.join('\n')}\n\nTheir chats are deleted too. This can't be undone.`)) return;
  if (f.kind === 'autopilot_on' && !window.confirm('Turn the autopilot on?\n\nThe next time this PC is idle (no game, no task for 10 minutes) it tests the newest code against every lesson with the local model, about 5 hours, and releases it only if nothing got worse.')) return;
  b.disabled = true;
  b.textContent = 'Working…';
  send({ type: 'health_fix', kind: f.kind, ids: f.ids, models: f.models });
});

function eventEl(ev) {
  const el = document.createElement('div');
  el.id = `ev-${ev.id}`;
  el.className = `ev ${ev.type}`;
  if (ev.type === 'user') {
    el.innerHTML = `<div class="bubble">${esc(ev.content)}</div>`;
  } else if (ev.type === 'assistant') {
    const s = ev.stats || {};
    // Best available: which model wrote this step.
    const stats = s.tokensPerSec || s.model ? `<div class="stats">${[
      s.model ? `by ${modelShortName(s.model, state.models)}` : null,
      `${s.outputTokens} tokens at ${s.tokensPerSec} tok/s`,
      s.promptTokens != null ? `read ${s.promptTokens} new${s.cachedTokens ? ` + ${s.cachedTokens} cached` : ''}${s.promptPerSec ? ` at ${s.promptPerSec} tok/s` : ''}` : null,
      s.engine === 'llamacpp' ? 'llama.cpp' : s.engine === 'ollama' ? 'Ollama' : null,
      ev.think ? 'thinking' : null,
    ].filter(Boolean).join(' · ')}</div>` : '';
    // Ratings teach the lessons system which answers (and the lessons behind them) were good.
    const rate = !ev.streaming && ev.content?.trim() ? `<div class="rate">
        <button class="rate-btn ${ev.rating === 'up' ? 'on' : ''}" data-rate="up" title="Good answer">👍</button>
        <button class="rate-btn ${ev.rating === 'down' ? 'on' : ''}" data-rate="down" title="Wrong or unhelpful answer">👎</button>
        ${ev.ratingNote ? `<span class="muted rate-note">“${esc(ev.ratingNote)}”</span>` : ''}
        <span class="rate-form" hidden>
          <span class="rate-kinds">${RATE_KINDS.map(([k, label]) => `<button type="button" class="chip" data-kind="${k}">${esc(label)}</button>`).join('')}</span>
          <input class="rate-input" placeholder="What was wrong? (optional, becomes a lesson)"><button class="btn small primary" data-rate-send>Send</button>
        </span>
        <button type="button" class="link-btn" data-timeline title="Where this task's time went and what it cost">Time and cost</button>
        <button type="button" class="link-btn" data-compare title="Run the same request on another model and see both answers side by side">Compare on another model</button>
        <span class="compare-form" hidden><select class="cmp-model">${state.models.filter((m) => m.tools && m.ready !== false && m.name !== state.agents.get(state.selected)?.model).map((m) => `<option value="${esc(m.name)}">${esc(modelShortName(m.name, state.models))}</option>`).join('')}</select><button type="button" class="btn small primary" data-compare-run>Run</button></span>
      </div>
      <div class="time-box" hidden></div>` : '';
    // The memory this task's instructions carried, each with a ✕ to remove a wrong one (server: memory_forget).
    const mem = !ev.streaming && ev.memoryUsed?.length ? `<details class="mem-used"><summary>Used from memory (${ev.memoryUsed.length})</summary><ul>${ev.memoryUsed.map((x) => `<li><span>${esc(x.text)}</span><button type="button" class="mem-x" data-forget="${esc(x.text)}" title="This is wrong: remove it from memory">✕</button></li>`).join('')}</ul></details>` : '';
    el.innerHTML = `
      ${ev.thinking ? `<details class="thinking" ${ev.streaming && !ev.content ? 'open' : ''}><summary>${ev.streaming && !ev.content ? 'Thinking…' : 'Thought process'}</summary><pre></pre></details>` : ''}
      <div class="md">${md(ev.content)}</div>
      ${ev.streaming && !ev.content && !ev.thinking ? '<div class="typing"><span></span><span></span><span></span></div>' : ''}
      ${!ev.streaming ? stats : ''}${rate}${mem}`;
    const pre = $('.thinking pre', el);
    if (pre) pre.textContent = ev.thinking;
    if (!ev.streaming && !ev.content.trim()) el.classList.add('hidden-empty');
  } else if (ev.type === 'tool') {
    renderTool(el, ev);
  } else if (ev.type === 'question' && ev.signIn) {
    // request_sign_in: "Sign in now" opens the Browser panel in Take control; Done there answers it.
    // A bot check (ev.check) uses the same card: the user passes it once in Take control.
    el.innerHTML = `<div class="question-card signin-card">
      <div class="q-label">${ev.check ? `🛡️ Bot check: ${esc(ev.signIn)}` : `🔐 Sign in needed: ${esc(ev.signIn)}`}</div>
      <div class="q-text">${esc(ev.question)}</div>
      ${ev.answered ? `<div class="q-answer">${/^skip/i.test(ev.answer) ? 'Skipped' : ev.check ? 'Passed ✓' : 'Signed in ✓'}</div>` : `
        <div class="q-options">
          <button class="btn primary small" data-signin-now>${ev.check ? 'Open it' : 'Sign in now'}</button>
          <button class="btn ghost small" data-answer="${ev.check ? 'Done: passed' : 'Done: signed in'}">${ev.check ? 'I passed it' : 'I\'m signed in'}</button>
          <button class="btn ghost small" data-answer="Skip">Skip</button>
        </div>
        <div class="q-hint">${ev.check ? 'The site keeps it for a while, so later visits usually get straight in.' : 'What you type is encrypted on this device and hidden from the agent.'}</div>`}
    </div>`;
  } else if (ev.type === 'question') {
    el.innerHTML = `<div class="question-card">
      <div class="q-label">❓ The agent has a question</div>
      <div class="q-text">${esc(ev.question)}</div>
      ${ev.answered ? `<div class="q-answer">Your answer: ${esc(ev.answer)}</div>` : `
        ${ev.options?.length ? `<div class="q-options">${ev.options.map((o) => `<button class="btn ghost small" data-answer="${esc(o)}">${esc(o)}</button>`).join('')}</div>` : ''}
        <div class="q-reply"><input class="q-input" placeholder="Type your answer…"><button class="btn primary small" data-answer-send>Answer</button></div>`}
    </div>`;
  } else if (ev.type === 'error') {
    // A failed task: try again, or switch to another model and try again (recorded for whoever improves Ruvo).
    const a = state.agents.get(state.selected);
    const others = state.models.filter((m) => m.tools && m.ready !== false && m.name !== a?.model);
    el.innerHTML = `<div class="error-card">
      <div class="err-text">${esc(ev.content)}</div>
      <div class="set-actions">
        <button type="button" class="btn small primary" data-retry>Try again</button>
        ${others.length ? `<select class="err-model" title="Another model">${others.map((m) => `<option value="${esc(m.name)}">${esc(modelShortName(m.name, state.models))}</option>`).join('')}</select><button type="button" class="btn small ghost" data-switch>Switch model and try again</button>` : ''}
      </div>
    </div>`;
  } else if (ev.type === 'hook') {
    const cls = ev.ok ? 'ok' : 'fail';
    const label = ev.blocked ? '⊘ Hook blocked' : ev.ok ? '✓ Hook' : '✗ Hook';
    const tag = ev.timedOut ? '<span class="pill">timeout</span>' : (!ev.ok && !ev.blocked ? `<span class="pill">exit ${esc(ev.exitCode ?? 1)}</span>` : '');
    const out = ev.output || ev.reason || '';
    el.innerHTML = `<div class="hook-head"><span class="hook-badge ${cls}">${label}</span><span class="muted">${esc(ev.event || '')}</span><code class="mono">${esc(ev.command || '')}</code>${tag}</div>${out ? `<pre>${esc(out)}</pre>` : ''}`;
  } else {
    el.textContent = ev.content;
    if (ev.details) el.innerHTML = `<details><summary>${esc(ev.content)}</summary><pre>${esc(ev.details)}</pre></details>`;
    // Ruvo's own account of a coder turn (what actually ran), colored by whether it all checked out.
    if (ev.receipt) el.classList.add('receipt', ev.receiptOk ? 'ok' : 'warn');
    if (ev.type === 'notice' && /^Proposed \d+ lessons? for future tasks/i.test(String(ev.content || ''))) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'link-btn notice-lessons';
      btn.dataset.openLessons = '1';
      btn.textContent = 'Review lessons →';
      el.appendChild(btn);
    }
  }
  return el;
}

function toolExpanded(ev) {
  if (state.collapsed.has(ev.id)) return false;
  if (state.expanded.has(ev.id)) return true;
  if (ev.status === 'awaiting_approval' || ev.status === 'error') return true;
  return TERMINAL_TOOLS.has(ev.name) && ev.status !== 'denied';
}

function renderTool(el, ev) {
  const meta = TOOL_META[ev.name] || (ev.name?.startsWith('my_') ? { icon: 'terminal', title: () => `Run your saved tool <b>${esc(ev.name.slice(3))}</b>` } : { icon: 'list', title: () => esc(ev.name) });
  const args = ev.args || {};
  const open = toolExpanded(ev);
  el.className = `ev tool s-${ev.status}${ev.critical ? ' critical' : ''}`;
  const statusText = {
    pending: 'queued', running: 'running', done: 'done', error: 'failed', denied: 'denied',
    awaiting_approval: 'needs approval', interrupted: 'interrupted',
  }[ev.status] || ev.status;

  let body = '';
  if (ev.name === 'write_file') body += `<div class="label">Content</div><pre class="code">${esc(args.content)}</pre>`;
  else if (ev.name === 'edit_file') body += `<div class="label">Replace</div><pre class="code del">${esc(args.old_text)}</pre><div class="label">With</div><pre class="code add">${esc(args.new_text)}</pre>`;
  else if (ev.name === 'update_plan') body += (args.steps || []).map((s) => `<div class="plan-line ${esc(s.status)}">${esc(s.step ?? s)}</div>`).join('');
  else if (ev.name === 'run_python') body += `<pre class="code">${esc(args.code)}</pre>`;
  else if (ev.name === 'create_document') body += `<div class="label">Content</div><pre class="code">${esc(args.content ?? JSON.stringify(args.sheets, null, 1))}</pre>`;
  else if (ev.name !== 'run_command' && Object.keys(args).length) body += `<div class="label">Arguments</div><pre class="code">${esc(JSON.stringify(args, null, 2))}</pre>`;
  if (TERMINAL_TOOLS.has(ev.name) && (ev.output || ev.status === 'running')) {
    const out = ev.status === 'running' ? ev.output || '' : (ev.output || '').trim() || '(no output)';
    body += `<pre class="code term out">${esc(out)}</pre>`;
  }
  else if (TERMINAL_TOOLS.has(ev.name) && ev.result) body += `<pre class="code term">${esc(ev.result)}</pre>`;
  else if (ev.image) body += `<img class="look-img" src="${esc(ev.image)}" alt="Screenshot the agent looked at">`;
  // The provenance note on files the agent wrote earlier (server/provenance.js) is for the model, not the person.
  else if (ev.result && ev.name !== 'update_plan') body += `<div class="label">Result</div><pre class="code">${esc(ev.result.replace(/\u001b\[[\d;]*m/g, '').replace(/^AGENT WORK PRODUCT \([^\n]*\n/m, ''))}</pre>`;
  if (ev.status === 'denied' && ev.note) body += `<div class="label">Your note</div><div>${esc(ev.note)}</div>`;

  const approval = ev.status === 'awaiting_approval' ? `
    <div class="approval">
      <div class="approval-reason">⚠ ${esc(ev.approvalReason || 'This action needs approval')}</div>
      <input class="approval-note" placeholder="Optional note to the agent (used if you deny)">
      <div class="approval-actions">
        <button class="btn primary" data-decision="approve">Approve</button>
        ${ev.critical ? '' : '<button class="btn ghost" data-decision="always" title="Turn on auto-approve for this agent">Always allow</button>'}
        <button class="btn ghost danger" data-decision="deny">Deny</button>
      </div>
    </div>` : '';

  el.innerHTML = `
    <div class="tool-head" data-toggle="${esc(ev.id)}">
      ${icon(meta.icon)}
      <span class="tool-title ellipsis">${meta.title(args)}</span>
      <span class="badge">${ev.status === 'running' ? '<span class="spin"></span>' : ''}${esc(statusText)}</span>
      <span class="chev">${open ? '▾' : '▸'}</span>
    </div>
    ${body ? `<div class="tool-body" ${open ? '' : 'hidden'}>${body}</div>` : ''}
    ${approval}`;
  const out = $('.out', el);
  if (out) out.scrollTop = out.scrollHeight;
}

function nearBottom() {
  const tl = $('#timeline');
  return tl.scrollHeight - tl.scrollTop - tl.clientHeight < 120;
}
function stick(wasNear) {
  if (wasNear) $('#timeline').scrollTop = $('#timeline').scrollHeight;
}

function appendEvent(ev) {
  const near = nearBottom();
  $('.timeline-empty')?.remove();
  $('#timeline').appendChild(eventEl(ev));
  stick(near || ev.type === 'user');
}

function replaceEvent(ev) {
  const old = document.getElementById(`ev-${ev.id}`);
  if (!old) return appendEvent(ev);
  const near = nearBottom();
  const details = $('details.thinking', old);
  const fresh = eventEl(ev);
  const freshDetails = $('details.thinking', fresh);
  if (details && freshDetails) freshDetails.open = details.open && !ev.content;
  old.replaceWith(fresh);
  stick(near);
}

const pendingRender = new Map();
function applyDelta(ev, field, text) {
  const el = document.getElementById(`ev-${ev.id}`);
  if (!el) return;
  const near = nearBottom();
  if (ev.type === 'assistant' && field === 'thinking') {
    let pre = $('.thinking pre', el);
    if (!pre) {
      $('.typing', el)?.remove();
      el.insertAdjacentHTML('afterbegin', '<details class="thinking" open><summary>Thinking…</summary><pre></pre></details>');
      pre = $('.thinking pre', el);
    }
    pre.append(text);
    pre.scrollTop = pre.scrollHeight;
  } else if (ev.type === 'assistant' && field === 'content') {
    $('.typing', el)?.remove();
    const det = $('details.thinking', el);
    if (det?.open) { det.open = false; $('summary', det).textContent = 'Thought process'; }
    // Re-render markdown at most once per frame.
    if (!pendingRender.has(ev.id)) {
      pendingRender.set(ev.id, requestAnimationFrame(() => {
        pendingRender.delete(ev.id);
        $('.md', el).innerHTML = md(ev.content);
        stick(nearBottom() || near);
      }));
    }
  } else if (ev.type === 'tool' && field === 'output') {
    let out = $('.out', el);
    if (!out) return replaceEvent(ev);
    out.append(text);
    out.scrollTop = out.scrollHeight;
    if (TERMINAL_TOOLS.has(ev.name)) appendTerminal(ev, text);
  }
  stick(near);
}

// ---- side panels ------------------------------------------------------------

function showTab(tab) {
  state.tab = tab;
  store.set('tab', tab);
  for (const b of document.querySelectorAll('#tabs button')) {
    b.classList.toggle('active', b.dataset.tab === tab);
    if (b.dataset.tab === tab) b.classList.remove('dot-new');
  }
  for (const t of ['browser', 'plan', 'files', 'terminal']) $(`#tab-${t}`).hidden = t !== tab;
  if (tab === 'terminal') { const t = $('#tab-terminal'); t.scrollTop = t.scrollHeight; }
}

function markTab(tab) {
  if (state.tab !== tab) document.querySelector(`#tabs button[data-tab="${tab}"]`)?.classList.add('dot-new');
  if (!document.body.classList.contains('m-panel')) $('#m-panel')?.classList.add('dot-new');
}

function renderBrowser() {
  const shot = state.full.get(state.selected)?.shot;
  const img = $('#browser-shot');
  if (shot) {
    img.src = shot.image;
    img.hidden = false;
    $('#browser-empty').hidden = true;
    $('#browser-url').textContent = shot.url;
    $('#browser-url').title = shot.title || shot.url;
  } else {
    img.hidden = true;
    img.removeAttribute('src');
    $('#browser-empty').hidden = false;
    $('#browser-url').textContent = 'No page open';
  }
}

function renderPlan() {
  const plan = state.full.get(state.selected)?.plan || [];
  const done = plan.filter((s) => s.status === 'done').length, helpers = helpersHtml(state.agents.values(), state.selected);
  $('#tab-plan').innerHTML = (plan.length
    ? `<div class="plan-progress"><div style="width:${(done / plan.length) * 100}%"></div></div>
       <div class="plan-count muted">${done} of ${plan.length} steps done</div>
       <ol class="plan">${plan.map((s) => `<li class="${esc(s.status)}"><span class="check"></span><span>${esc(s.step)}</span></li>`).join('')}</ol>`
    : helpers ? '' : '<div class="panel-empty">For multi-step tasks the agent writes a plan here and checks steps off as it goes.</div>') + helpers;
  for (const b of document.querySelectorAll('#tab-plan [data-helper]')) b.onclick = () => select(b.dataset.helper);
}

function diffHtml(diff) {
  return diff.split('\n').slice(2).map((l) => {
    const cls = l.startsWith('+') ? 'add' : l.startsWith('-') ? 'del' : l.startsWith('@@') ? 'hunk' : '';
    return `<span class="${cls}">${esc(l)}</span>`;
  }).join('\n');
}

function renderFiles() {
  const agent = state.full.get(state.selected) || state.agents.get(state.selected);
  const files = [...(state.full.get(state.selected)?.files || [])].reverse();
  const cps = state.checkpoints.get(state.selected) || [];
  const cpHtml = agent?.role === 'coder'
    ? `<div class="checkpoints-box">
        <div class="cp-head">
          <span>Checkpoints (${cps.length})</span>
          <button type="button" id="cp-save" class="btn ghost small">Save checkpoint</button>
        </div>
        ${cps.length ? `<div class="cp-list">${[...cps].reverse().slice(0, 12).map((cp) => `
          <div class="cp-row">
            <span class="cp-meta" title="${esc(`${cp.id} · ${cp.kind} · ${cp.time || ''}`)}"><span class="mono">${esc(cp.id)}</span> · ${esc(cp.label)} <span class="muted">(${esc(String(cp.hash || '').slice(0, 7))})</span></span>
            <button type="button" class="btn ghost small" data-rewind="${esc(cp.id)}">Rewind</button>
          </div>`).join('')}</div>` : '<div class="muted small">Snapshots save automatically before Coder turns.</div>'}
      </div>`
    : '';
  const filesHtml = files.length
    ? files.map((c, i) => `
      <details class="file-change" ${i === 0 ? 'open' : ''}>
        <summary>
          <span class="mono ellipsis">${esc(c.display)}</span>
          ${c.created ? '<span class="pill">new</span>' : ''}
          <span class="add-n">+${c.added}</span><span class="del-n">−${c.removed}</span>
          <span class="muted small">${timeAgo(c.ts)}</span>
        </summary>
        <pre class="code diff">${diffHtml(c.diff)}</pre>
      </details>`).join('')
    : (cpHtml ? '<div class="panel-empty">No edited files yet.</div>' : '<div class="panel-empty">Files the agent creates or edits show up here with their diffs.</div>');
  $('#tab-files').innerHTML = `${cpHtml}${filesHtml}`;
}

function renderTerminal() {
  const cmds = (state.full.get(state.selected)?.events || []).filter((e) => e.type === 'tool' && TERMINAL_TOOLS.has(e.name));
  const t = $('#tab-terminal');
  const near = t.scrollHeight - t.scrollTop - t.clientHeight < 80;
  const head = (e) => (e.name === 'run_python'
    ? `<span class="prompt">python&gt; </span><span class="cmd">${esc(String(e.args?.code || '').trim())}</span>`
    : `<span class="prompt">PS ${esc(e.args?.cwd || '')}&gt; </span><span class="cmd">${esc(e.args?.command)}</span>`);
  t.innerHTML = cmds.length
    ? `<pre class="terminal">${cmds.map((e) => `${head(e)}\n<span id="term-${esc(e.id)}">${esc(e.status === 'denied' ? '(denied)\n' : e.status === 'awaiting_approval' ? '(waiting for approval)\n' : e.status === 'running' ? e.output || '' : `${(e.output || e.result || '').trim()}\n`)}</span>\n`).join('')}</pre>`
    : '<div class="panel-empty">Commands the agent runs, and their output, appear here.</div>';
  if (near) t.scrollTop = t.scrollHeight;
}

function appendTerminal(ev, text) {
  const span = document.getElementById(`term-${ev.id}`);
  if (span) span.append(text);
  const t = $('#tab-terminal');
  t.scrollTop = t.scrollHeight;
}

// ---- notifications --------------------------------------------------------------

// The tab title shows how many agents are waiting for approval, e.g. "(2) Ruvo".
function updateTitle() {
  const waiting = [...state.agents.values()].filter((a) => a.status === 'waiting').length;
  document.title = waiting ? `(${waiting}) Ruvo` : 'Ruvo';
}

// Desktop notification when an agent needs approval, finishes or fails while the tab is hidden.
function notifyStatusChange(prev, next) {
  if (!prev || prev.status === next.status || !document.hidden) return;
  if (!('Notification' in window) || Notification.permission !== 'granted') return;
  const text = next.status === 'waiting' ? 'needs your approval'
    : next.status === 'error' ? 'stopped with an error'
      : next.status === 'idle' && (prev.status === 'running' || prev.status === 'waiting') ? 'finished' : null;
  if (!text) return;
  notify(`${next.name} ${text}`, { body: next.lastTask || '', tag: `agent-${next.id}` }, next.id);
}

// Phones only show notifications through the service worker (sw.js), which also opens the agent when
// one is tapped; desktop browsers can use either.
const swReady = 'serviceWorker' in navigator && isSecureContext
  ? navigator.serviceWorker.register('/sw.js').then(() => navigator.serviceWorker.ready).catch(() => null)
  : Promise.resolve(null);
navigator.serviceWorker?.addEventListener('message', (e) => { if (e.data?.openAgent) openAgent(e.data.openAgent); });
// Web Push (server/push.js): with notifications allowed, this device subscribes with its browser's
// push service, so reminders, questions and finished tasks arrive even when Ruvo is closed.
// The subscription is re-sent on every connect (and remade if Ruvo's key changed).
let pushKey = null;
const b64ToBytes = (s) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (s.length % 4)) % 4)), (c) => c.charCodeAt(0));
const sameKey = (buf, key) => { const a = new Uint8Array(buf || []); const b = b64ToBytes(key); return a.length === b.length && a.every((x, i) => x === b[i]); };
// quiet: the automatic attempt on page load says nothing if it fails; only clicking Notifications
// shows why (it once showed "push service error" on every load in Brave).
async function syncPush(subscribe, { quiet = false } = {}) {
  const reg = await swReady;
  const btn = $('#push-btn');
  if (!reg?.pushManager || !pushKey || !('Notification' in window)) { btn.hidden = true; return null; }
  btn.hidden = false;
  let sub = await reg.pushManager.getSubscription().catch(() => null);
  if (sub && !sameKey(sub.options?.applicationServerKey, pushKey)) { await sub.unsubscribe().catch(() => {}); sub = null; }
  if (!sub && subscribe && Notification.permission === 'granted') {
    sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64ToBytes(pushKey) }).catch(async (e) => {
      if (quiet) return null;
      // Brave turns off the push service Chromium browsers use until the user allows it.
      const brave = await navigator.brave?.isBrave?.().catch(() => false);
      toast(brave || /push service/i.test(e.message)
        ? 'Notifications couldn\'t be turned on: the browser\'s push service is off. In Brave, open brave://settings/privacy, turn on "Use Google services for push messaging", restart Brave, then try again.'
        : `Notifications couldn't be turned on: ${e.message}`, 'error');
      return null;
    });
  }
  if (sub) send({ type: 'push_subscribe', sub: sub.toJSON(), device: navigator.userAgent.match(/\(([^)]+)\)/)?.[1] || '' });
  btn.textContent = sub ? 'Notifications: on' : 'Notifications: off';
  return sub;
}
$('#push-btn').addEventListener('click', async () => {
  const reg = await swReady;
  const sub = await reg?.pushManager?.getSubscription().catch(() => null);
  if (sub) {
    send({ type: 'push_unsubscribe', endpoint: sub.endpoint });
    await sub.unsubscribe().catch(() => {});
    $('#push-btn').textContent = 'Notifications: off';
    toast('Notifications are off on this device.');
    return;
  }
  const perm = await Notification.requestPermission().catch(() => 'denied');
  if (perm !== 'granted') { toast('Notifications are blocked for this site. Allow them in the browser\'s site settings, then try again.', 'error'); return; }
  const now = await syncPush(true);
  if (now) send({ type: 'push_test', endpoint: now.endpoint });
});

async function notify(title, opts, agentId) {
  const reg = await swReady;
  if (reg) return reg.showNotification(title, { ...opts, data: { agentId } }).catch(() => {});
  try {
    const n = new Notification(title, opts);
    n.onclick = () => { window.focus(); openAgent(agentId); n.close(); };
  } catch { /* notifications unavailable */ }
}

function notifyQuestion(agentId, ev) {
  const a = state.agents.get(agentId);
  const what = ev.check ? `needs you to pass a bot check on ${ev.signIn}` : ev.signIn ? `needs you to sign in to ${ev.signIn}` : 'has a question';
  if (!document.hidden) { if (agentId !== state.selected) toast(`${a?.name || 'An agent'} ${ev.signIn ? what : 'has a question for you'}.`); return; }
  if (!('Notification' in window) || Notification.permission !== 'granted') return;
  notify(`${a?.name || 'Agent'} ${what}`, { body: ev.question, tag: `question-${ev.id}` }, agentId);
}

// ---- toasts -------------------------------------------------------------------

function toast(message, level = 'info') {
  const el = document.createElement('div');
  el.className = `toast ${level}`;
  el.textContent = message;
  $('#toasts').appendChild(el);
  setTimeout(() => el.remove(), 5000);
}

// ---- new agent dialog ---------------------------------------------------------

function defaultModel() {
  const tools = state.models.filter((m) => m.tools);
  const last = store.get('lastModel', null);
  if (tools.some((m) => m.name === last)) return last;
  // IQ4_XS measured 8% faster than Q4_K_M and frees VRAM for GPU vision.
  for (const re of [/qwen3\.5.*iq4_xs/i, /qwen3\.5/i, /^qwen3/i]) {
    const m = tools.find((x) => re.test(x.name));
    if (m) return m.name;
  }
  return tools[0]?.name || '';
}

function openNewAgent(prefill = {}) {
  const form = $('#new-agent-form');
  form.reset();
  form.role.innerHTML = roleOptions(prefill.role || store.get('lastRole', 'general'));
  form.name.value = prefill.name || '';
  form.task.value = prefill.task || '';
  form.model.innerHTML = modelOptions(defaultModel());
  form.workspace.placeholder = `${state.workspacesDir}\\<name>`;
  updateModelHint();
  updateRoleHint();
  if (!state.modelsOk) toast(state.modelsError, 'error');
  $('#new-agent-dialog').showModal();
  (prefill.task ? form.model : form.name).focus();
}

function updateModelHint() {
  const form = $('#new-agent-form');
  const m = state.models.find((x) => x.name === form.model.value);
  form.think.disabled = !m?.thinking;
  form.think.closest('label').classList.toggle('disabled', !m?.thinking);
  $('#new-vision-wrap').hidden = !m?.vision;
  $('#model-hint').textContent = modelHint(m);
}

// Role sets the description and the vision default (off for every role: it costs context and
// agents read pages as text).
function updateRoleHint() {
  const form = $('#new-agent-form');
  const r = state.roles?.find((x) => x.id === form.role.value);
  $('#role-hint').textContent = r?.description || '';
  form.vision.checked = !!r?.vision;
  form.name.placeholder = r && r.id !== 'general' ? `e.g. ${r.name}` : 'e.g. Researcher';
}

function renderLessons(list) {
  const sorted = [...list].sort((a, b) => String(b.date).localeCompare(String(a.date)));
  $('#lesson-list').innerHTML = sorted.map((l) => `<li><span>${esc(l.text)}</span> <small class="muted">${esc(l.date)}${l.uses ? ` · used ${l.uses}×` : ''}${l.tags?.length ? ` · ${esc(l.tags.join(', '))}` : ''}</small> <button type="button" class="btn ghost small danger" data-lesson="${esc(l.id)}" title="Delete this lesson">Delete</button></li>`).join('') || '<li>None yet. Agents add lessons after tasks with several steps.</li>';
}

function renderWatches(list) {
  $('#watch-list').innerHTML = list.map((w) => `<li><b>${esc(w.title)}</b> <small class="muted">· cheapest so far ${w.best ? `$${esc(w.best.price)}` : 'unknown'} · every ${esc(w.everyHours)} h${w.below ? ` · target $${esc(w.below)}` : ''}${w.history?.length > 1 ? ` · ${w.history.length} checks` : ''}</small> <button type="button" class="btn ghost small danger" data-watch="${esc(w.id)}" title="Stop watching">Stop</button></li>`).join('') || '<li>None. Ask an agent to watch a car, flight or hotel price.</li>';
}

function renderSchedules(list) {
  const sorted = [...list].sort((a, b) => (a.next || '').localeCompare(b.next || ''));
  $('#schedule-list').innerHTML = sorted.map((s) => `<li><b>${esc(s.title)}</b> <small class="muted">(${s.kind === 'task' ? 'task' : 'reminder'}, ${esc(s.spec?.label || s.when)})</small> <small class="muted">· ${s.paused ? '<b>paused</b>' : `next ${s.next ? esc(new Date(s.next).toLocaleString()) : 'none'}`}${s.text ? ` · ${esc(s.text.slice(0, 140))}` : ''}</small> <button type="button" class="btn ghost small" data-pause="${esc(s.id)}" data-paused="${s.paused ? '' : '1'}" title="${s.paused ? 'Run this schedule again from its next time' : 'Keep this schedule but stop running it'}">${s.paused ? 'Resume' : 'Pause'}</button> <button type="button" class="btn ghost small danger" data-schedule="${esc(s.id)}" title="Delete this schedule">Delete</button></li>`).join('')
    || '<li>None yet. Ask an agent: "remind me Friday at 5pm to call the dentist" or "every weekday at 7am give me a briefing".</li>';
}

function renderRecords(list) {
  const today = new Date().toISOString().slice(0, 10);
  const soon = new Date(Date.now() + 14 * 86400000).toISOString().slice(0, 10);
  $('#record-list').innerHTML = list.map((r) => {
    const when = r.next ? `${r.every === 'once' ? '' : 'next '}${r.next}` : 'no date';
    const flag = r.next && r.next >= today && r.next <= soon ? ' class="due-soon"' : '';
    return `<li${flag}><b>${esc(r.title)}</b> <small class="muted">(${esc(r.kind)}${r.provider ? `, ${esc(r.provider)}` : ''})</small>${r.amount != null ? ` $${esc(r.amount)}` : ''}${r.every !== 'once' ? ` <small class="muted">${esc(r.every)}</small>` : ''} <small class="muted">· ${esc(when)}${r.notes ? ` · ${esc(r.notes)}` : ''}</small> <button type="button" class="btn ghost small danger" data-record="${esc(r.id)}" title="Delete this record">Delete</button></li>`;
  }).join('') || '<li>None yet. Tell an agent about a bill, subscription, policy or birthday and it is saved here.</li>';
}

function renderFacts(list) {
  const sorted = [...list].sort((a, b) => a.subject.localeCompare(b.subject) || a.topic.localeCompare(b.topic));
  $('#fact-list').innerHTML = sorted.map((f) => `<li><b>${esc(f.subject)}</b> <small class="muted">(${esc(f.topic)})</small>: ${esc(f.fact)} <small class="muted">· <a href="${esc(f.source)}" target="_blank" rel="noopener noreferrer">source</a> · checked ${esc(f.checked)}</small> <button type="button" class="btn ghost small danger" data-fact-subject="${esc(f.subject)}" data-fact-topic="${esc(f.topic)}" title="Delete this fact">Delete</button></li>`).join('') || '<li>None yet. Agents add facts after web research.</li>';
}

function renderCustomTools(list) {
  $('#tool-list').innerHTML = list.map((t) => `<li><b>my_${esc(t.name)}</b> <small class="muted">(${esc(t.language)}, by ${esc(t.by || 'an agent')}, ${esc(t.created || '')}${t.uses ? `, used ${t.uses}×` : ''})</small>: ${esc(t.description)} <button type="button" class="btn ghost small danger" data-tool="${esc(t.name)}" title="Delete this tool">Delete</button></li>`).join('') || '<li>None yet.</li>';
}

// ---- wiring -------------------------------------------------------------------

$('#examples').innerHTML = EXAMPLES.map((e, i) => `
  <button class="example" data-i="${i}"><b>${esc(e.name)}</b><span>${esc(e.task)}</span></button>`).join('');
$('#examples').addEventListener('click', (e) => {
  const b = e.target.closest('.example');
  if (b) openNewAgent(EXAMPLES[b.dataset.i]);
});

$('#new-agent-btn').addEventListener('click', () => openNewAgent());
$('#new-agent-cancel').addEventListener('click', () => $('#new-agent-dialog').close());
$('#new-agent-form').model.addEventListener('change', updateModelHint);
$('#new-agent-form').role.addEventListener('change', updateRoleHint);
$('#new-agent-form').addEventListener('submit', (e) => {
  e.preventDefault();
  const form = e.target;
  if (!form.model.value) return toast('Pick a model first.', 'error');
  store.set('lastModel', form.model.value);
  store.set('lastRole', form.role.value);
  send({
    type: 'create_agent',
    role: form.role.value,
    name: form.name.value || (form.role.value !== 'general' ? roleName(form.role.value) : ''),
    model: form.model.value,
    workspace: form.workspace.value,
    task: form.task.value,
    think: form.think.value,
    vision: form.vision.checked,
    autoApprove: form.autoApprove.checked,
    numCtx: Number(form.numCtx.value),
  });
  $('#new-agent-dialog').close();
});

$('#agent-list').addEventListener('click', (e) => {
  const b = e.target.closest('.agent-item');
  if (b) openAgent(b.dataset.id);
});

// Phone navigation (see the max-width: 700px styles): the agent list, a conversation, or its
// browser/plan/files/terminal panel fills the screen. The phone's back gesture steps back through them.
const phone = matchMedia('(max-width: 700px)');
if (phone.matches) $('#input').placeholder = 'Message the agent…';
function mobileView(view, push = true) {
  document.body.classList.toggle('m-agent', view !== 'list');
  document.body.classList.toggle('m-panel', view === 'panel');
  if (push && phone.matches && history.state?.m !== view) history.pushState({ m: view }, '');
}
function openAgent(id) {
  select(id);
  mobileView('agent');
  if (state.full.has(id)) scrollChatToEnd(); // on a phone the chat only becomes visible here
}
window.addEventListener('popstate', (e) => mobileView(e.state?.m || 'list', false));
const stepBack = (to) => (history.state?.m ? history.back() : mobileView(to, false));
$('#m-back').addEventListener('click', () => stepBack('list'));
$('#m-panel-back').addEventListener('click', () => stepBack('agent'));
$('#m-panel').addEventListener('click', () => { $('#m-panel').classList.remove('dot-new'); mobileView('panel'); });
$('#m-settings').addEventListener('click', () => {
  const on = $('#agent-header').classList.toggle('show-controls');
  $('#m-settings').classList.toggle('on', on);
});

function setPanelHidden(on) {
  const hidden = !!on;
  document.body.classList.toggle('panel-hidden', hidden);
  store.set('panelHidden', hidden);
  const btn = $('#panel-toggle');
  if (btn) btn.textContent = hidden ? 'Show panel' : 'Hide panel';
}
setPanelHidden(store.get('panelHidden', false));
$('#panel-toggle')?.addEventListener('click', () => setPanelHidden(!document.body.classList.contains('panel-hidden')));

function setEngineCollapsed(on) {
  const collapsed = !!on;
  $('#engine-box')?.classList.toggle('collapsed', collapsed);
  $('#engine-toggle')?.setAttribute('aria-expanded', String(!collapsed));
  store.set('engineCollapsed', collapsed);
}
setEngineCollapsed(store.get('engineCollapsed', false));
$('#engine-toggle')?.addEventListener('click', () => setEngineCollapsed(!$('#engine-box').classList.contains('collapsed')));

$('#ollama-status').addEventListener('click', (e) => {
  if (e.target.id === 'retry-models') send({ type: 'models' });
});

const update = (patch) => send({ type: 'update_agent', id: state.selected, patch });
$('#agent-model').addEventListener('change', (e) => update({ model: e.target.value }));
$('#agent-role').addEventListener('change', (e) => update({ role: e.target.value }));
$('#memory-btn').addEventListener('click', () => send({ type: 'get_memory' }));
$('#tool-list').addEventListener('click', (e) => {
  const name = e.target.closest('[data-tool]')?.dataset.tool;
  if (name) send({ type: 'delete_custom_tool', name });
});
$('#schedule-list').addEventListener('click', (e) => {
  const pause = e.target.closest('[data-pause]');
  if (pause) { send({ type: 'pause_schedule', id: pause.dataset.pause, paused: !!pause.dataset.paused }); return; }
  const id = e.target.closest('[data-schedule]')?.dataset.schedule;
  if (id) send({ type: 'delete_schedule', id });
});
$('#record-list').addEventListener('click', (e) => {
  const id = e.target.closest('[data-record]')?.dataset.record;
  if (id) send({ type: 'delete_record', id });
});
$('#watch-list').addEventListener('click', (e) => {
  const id = e.target.closest('[data-watch]')?.dataset.watch;
  if (id) send({ type: 'remove_watch', id });
});
$('#fact-list').addEventListener('click', (e) => {
  const b = e.target.closest('[data-fact-subject]');
  if (b) send({ type: 'delete_fact', subject: b.dataset.factSubject, topic: b.dataset.factTopic });
});
$('#lesson-list').addEventListener('click', (e) => {
  const id = e.target.closest('[data-lesson]')?.dataset.lesson;
  if (id) send({ type: 'delete_lesson', id });
});
$('#memory-cancel').addEventListener('click', () => $('#memory-dialog').close());
// Self-improvement log: what was tried, whether it was kept, Undo for kept changes.
function renderImprovements(imp) {
  if (!imp) return;
  $('#improver-enabled').checked = imp.enabled !== false;
  $('#improvement-list').innerHTML = (imp.log || []).map((e) => `<li><b>${esc(e.type ? `${e.type}${e.name ? ` ${e.name}` : ''}` : 'case')}</b> <small class="muted">${esc(new Date(e.at).toLocaleString())} · "${esc(e.request)}" · ${esc(e.outcome || '')}</small>${e.text && e.kept ? `<br><small>${esc(e.text.slice(0, 240))}</small>` : ''}${e.kept ? ` <button type="button" class="btn ghost small danger" data-improvement="${esc(e.id)}">Undo</button>` : ''}</li>`).join('')
    || '<li>Nothing yet. Rate an answer thumbs-down (with a note on what was wrong) and it gets worked on.</li>';
}
$('#improver-enabled').addEventListener('change', (e) => send({ type: 'improver_enabled', enabled: e.target.checked }));
$('#improve-now').addEventListener('click', () => send({ type: 'improve_now' }));
$('#improvement-list').addEventListener('click', (e) => {
  const id = e.target.closest('[data-improvement]')?.dataset.improvement;
  if (id) send({ type: 'improvement_undo', id });
});

// Memory notes: pick a note to edit, add a note, delete one (About me can't be deleted).
let currentNote = 'About me';
function renderMemoryNote(msg) {
  currentNote = msg.note || 'About me';
  const notes = msg.notes?.length ? msg.notes : [currentNote];
  $('#memory-note').innerHTML = notes.map((n) => `<option value="${esc(n)}"${n === currentNote ? ' selected' : ''}>${esc(n)}</option>`).join('');
  $('#memory-form').text.value = msg.text || '';
  $('#memory-delete').disabled = currentNote === 'About me';
}
$('#memory-note').addEventListener('change', (e) => send({ type: 'memory_note', name: e.target.value }));
$('#memory-new').addEventListener('click', () => {
  const name = prompt('Name for the new note (a person, thing or subject, e.g. "Car" or "Alex"):');
  if (name?.trim()) send({ type: 'save_memory', name: name.trim(), text: `# ${name.trim()}\n\n` });
});
$('#memory-delete').addEventListener('click', (e) => {
  const b = e.currentTarget;
  if (b.dataset.armed) { delete b.dataset.armed; b.textContent = 'Delete'; send({ type: 'delete_memory_note', name: currentNote }); return; }
  b.dataset.armed = '1';
  b.textContent = `Delete "${currentNote}"?`;
  setTimeout(() => { delete b.dataset.armed; b.textContent = 'Delete'; }, 4000);
});
$('#memory-form').addEventListener('submit', (e) => {
  e.preventDefault();
  send({ type: 'save_memory', name: currentNote, text: e.target.text.value });
  $('#memory-dialog').close();
});
$('#memory-dir-save').addEventListener('click', () => send({ type: 'set_memory_dir', dir: $('#memory-dir-input').value }));
$('#agent-ctx').addEventListener('change', (e) => update({ numCtx: Number(e.target.value) }));
$('#agent-think').addEventListener('change', (e) => update({ think: e.target.value }));
$('#agent-vision').addEventListener('change', (e) => update({ vision: e.target.checked }));
$('#engine-select').addEventListener('change', (e) => send({ type: 'set_engine', engine: e.target.value }));
$('#slots-select').addEventListener('change', (e) => send({ type: 'set_slots', slots: Number(e.target.value) }));
$('#unload-select').addEventListener('change', (e) => send({ type: 'set_unload', minutes: Number(e.target.value) }));
for (const box of document.querySelectorAll('[data-option]')) box.addEventListener('change', () => send({ type: 'set_option', name: box.dataset.option, value: box.checked }));

// Settings → Cloud models (server/cloud.js). Off by default; each provider needs the owner's explicit permission,
// given here with a confirmation that says what is sent. Keys are never shown or stored: only their variable name.
function renderCloud(msg) {
  $('#cloud-enabled').checked = !!msg.enabled;
  renderChatGPT(msg.chatgpt, msg.enabled);
  renderCloudCost(msg);
  $('#cloud-note').textContent = msg.enabled
    ? 'On: cloud models are listed. A provider receives your data only after you allow it below, and only in tasks that use one of its models.'
    : 'Off: Ruvo uses only the models on this PC, and nothing you do leaves it.';
  // One-click providers (Google AI Studio): only the address and the key variable's name; the key stays in the environment.
  $('#cloud-presets').innerHTML = msg.presets?.length ? `<div class="small muted">Add a provider in one click:</div><div class="preset-grid">${msg.presets.map((p) => `<button class="btn ghost small cloud-preset" type="button" data-preset="${esc(p.id)}">+ ${esc(p.name)}</button>`).join('')}</div><div class="set-inline" id="preset-account" hidden><input id="preset-account-id" type="text" spellcheck="false" autocomplete="off" placeholder="Cloudflare account ID (Workers AI page of the dashboard)"><button id="preset-account-add" class="btn primary small" type="button">Add</button></div>` : '';
  // A preset whose address needs the owner's account ID (Cloudflare) asks for it first.
  for (const b of document.querySelectorAll('.cloud-preset')) b.addEventListener('click', () => {
    const p = msg.presets.find((x) => x.id === b.dataset.preset);
    if (p?.needs !== 'accountId') return send({ type: 'cloud_add_preset', id: b.dataset.preset });
    $('#preset-account').hidden = false;
    $('#preset-account').dataset.preset = p.id;
    $('#preset-account-id').focus();
  });
  $('#preset-account-add')?.addEventListener('click', () => send({ type: 'cloud_add_preset', id: $('#preset-account').dataset.preset, accountId: $('#preset-account-id').value.trim() }));
  $('#cloud-providers').innerHTML = (msg.providers || []).map((p) => {
    // The key is pasted here and stored encrypted on the PC (keystore.js); the page never gets it back.
    const keyWhere = p.keySaved ? 'Key saved, encrypted on this PC' : p.keySet ? `Key found in ${p.keyEnv}` : '';
    const keyRow = `
      <div class="cloud-keyrow">
        ${keyWhere ? `<span class="small">✓ ${esc(keyWhere)}</span>` : ''}
        <div class="set-inline cloud-keyform"${keyWhere ? ' hidden' : ''}><input type="password" class="cloud-key-input" autocomplete="off" spellcheck="false" placeholder="Paste your ${esc(p.name)} API key"><button class="btn primary small cloud-key-save" type="button">Save key</button></div>
        ${keyWhere ? `<div class="set-actions"><button class="btn ghost small cloud-key-replace" type="button">Replace key</button>${p.keySaved ? '<button class="btn ghost small danger cloud-key-delete" type="button">Delete key</button>' : ''}</div>` : ''}
      </div>`;
    const steps = p.keyUrl ? `
      <ol class="small muted cloud-steps">
        <li>${p.keySet ? '✓ API key saved.' : `<a href="${esc(p.keyUrl)}" target="_blank" rel="noopener">Get an API key</a> and paste it below.`}</li>
        <li>${p.consent?.granted ? '✓ Allowed to receive your data.' : 'Tick "Allow" below.'}</li>
        <li>${p.models?.length ? `✓ ${p.models.length} models listed.` : 'Click "Refresh models".'}</li>
      </ol>` : '';
    return `
    <div class="settings-row cloud-provider" data-provider="${esc(p.id)}" data-note="${esc(p.privacyNote || '')}">
      <strong>${esc(p.name)}</strong>
      <span class="small muted">${esc((p.models || []).slice(0, 8).join(', ') || 'no models listed')}${(p.models || []).length > 8 ? ` +${p.models.length - 8} more` : ''} · ${p.keySet ? 'key saved' : 'no key yet'}</span>
      ${steps}
      ${keyRow}
      <label class="small"><input type="checkbox" class="cloud-consent" ${p.consent?.granted ? 'checked' : ''}> Allow ${esc(p.name)} to receive my data${p.consent?.granted && p.consent.at ? ` (since ${esc(new Date(p.consent.at).toLocaleString())})` : ''}</label>
      ${p.privacyNote ? `<span class="small muted">${esc(p.privacyNote)}${p.termsUrl ? ` <a href="${esc(p.termsUrl)}" target="_blank" rel="noopener">Terms</a>` : ''}</span>` : ''}
      <div class="set-actions"><button class="btn ghost small cloud-refresh" type="button">Refresh models</button><button class="btn ghost small cloud-remove" type="button">Remove</button></div>
    </div>`;
  }).join('');
  for (const row of document.querySelectorAll('.cloud-provider')) {
    const id = row.dataset.provider, name = row.querySelector('strong').textContent, note = row.dataset.note;
    row.querySelector('.cloud-consent').addEventListener('change', (e) => {
      if (e.target.checked && !window.confirm(`Allow ${name} to receive your data?\n\nIn any task that uses one of its models, ${name} receives everything that task's model sees: your messages, your notes and memory used in that task, and the pages and files it reads. Your local models are not affected.${note ? `\n\n${note}` : ''}\n\nYou can take this back here at any time.`)) { e.target.checked = false; return; }
      send({ type: 'cloud_consent', provider: id, granted: e.target.checked });
    });
    row.querySelector('.cloud-refresh').addEventListener('click', () => send({ type: 'cloud_refresh_models', id }));
    row.querySelector('.cloud-remove').addEventListener('click', () => send({ type: 'cloud_set_provider', id, remove: true }));
    const keyInput = row.querySelector('.cloud-key-input');
    const saveKey = async () => {
      const key = keyInput.value.trim();
      if (!key) return toast('Paste the API key first.', 'error');
      const enc = await encryptForServer(key);
      if (!enc) return;
      send({ type: 'cloud_save_key', id, enc });
      keyInput.value = '';
    };
    row.querySelector('.cloud-key-save').addEventListener('click', saveKey);
    keyInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); saveKey(); } });
    row.querySelector('.cloud-key-replace')?.addEventListener('click', () => { row.querySelector('.cloud-keyform').hidden = false; keyInput.focus(); });
    row.querySelector('.cloud-key-delete')?.addEventListener('click', () => { if (window.confirm(`Delete the saved ${name} API key from this PC? Its models stop working until you paste a key again.`)) send({ type: 'cloud_delete_key', id }); });
  }
}
$('#cloud-enabled').addEventListener('change', (e) => send({ type: 'cloud_set_enabled', enabled: e.target.checked }));

// Sign in with ChatGPT (server/chatgpt.js): the sign-in opens in the PC's browser; this page never sees a token.
function renderChatGPT(g, cloudOn) {
  if (!g) return;
  const state = $('#chatgpt-state');
  state.textContent = g.pending ? (g.lastError ? `Waiting: ${g.lastError}` : 'Waiting for the sign-in in your browser…') : g.signedIn ? `Signed in as ${g.email || 'your ChatGPT account'}${g.planEnabled ? '' : ' (plan use not allowed)'}` : g.lastError ? `Not signed in: ${g.lastError}` : 'Not signed in';
  state.classList.toggle('on', !!(g.signedIn && g.planEnabled));
  $('#chatgpt-signin').textContent = g.signedIn ? (g.planEnabled ? 'Sign in again' : 'Sign in and allow plan use') : 'Continue with ChatGPT';
  for (const id of ['#chatgpt-models', '#chatgpt-usage', '#chatgpt-signout', '#chatgpt-consent-row']) $(id).hidden = !g.signedIn;
  $('#chatgpt-paste-row').hidden = !(g.pending && !atThePc());
  if (g.pendingUrl) $('#chatgpt-link').href = g.pendingUrl;
  $('#chatgpt-consent').checked = !!g.consent?.granted;
  $('#chatgpt-models-list').textContent = g.signedIn
    ? `${g.models?.length ? `Models: ${g.models.map((m) => m.name).join(', ')}.` : 'No models listed yet (Refresh models).'}${cloudOn ? '' : ' Turn on "Allow cloud models" above to use them.'}${g.consent?.granted ? '' : ' Tick the permission above to use them.'}`
    : '';
}
// At the PC, the sign-in opens in the PC's browser and returns there by itself. From another device (Ruvo's
// own website), it opens in this browser, which can't reach the PC's 127.0.0.1 at the end: the owner pastes that
// address. The window is opened right on the click (later, browsers block it as a popup) and pointed at the sign-in.
const atThePc = () => ['localhost', '127.0.0.1', '[::1]', '::1'].includes(location.hostname);
let chatgptWin = null;
$('#chatgpt-signin').addEventListener('click', () => {
  chatgptWin = atThePc() ? null : window.open('', '_blank');
  send({ type: 'chatgpt_signin', openOnPc: atThePc() });
});
function chatgptSigninStarted(url) {
  $('#chatgpt-link').href = url;
  if (atThePc()) { toast('A ChatGPT sign-in page opened in this PC\'s browser. Finish it there.', 'info'); return; }
  if (chatgptWin && !chatgptWin.closed) { try { chatgptWin.location.href = url; } catch { chatgptWin = null; } }
  if (!chatgptWin) window.open(url, '_blank');
  $('#chatgpt-paste-row').hidden = false;
  toast('Sign in on the ChatGPT page, then paste the address it ends on into Settings → Cloud models.', 'info');
}
$('#chatgpt-finish').addEventListener('click', () => {
  const url = $('#chatgpt-paste').value.trim();
  if (!url) { toast('Paste the address your browser ended on (it starts with http://127.0.0.1).', 'error'); return; }
  send({ type: 'chatgpt_finish', url });
  $('#chatgpt-paste').value = '';
});
$('#chatgpt-models').addEventListener('click', () => send({ type: 'chatgpt_models' }));
$('#chatgpt-signout').addEventListener('click', () => {
  if (!window.confirm('Sign out of ChatGPT and revoke Ruvo\'s access?\n\nRuvo stops using your ChatGPT plan right away, revokes its sign-in at OpenAI and deletes the saved tokens. Agents using a ChatGPT model will need another model.')) return;
  send({ type: 'chatgpt_signout' });
});
$('#chatgpt-consent').addEventListener('change', (e) => {
  if (e.target.checked && !window.confirm('Allow ChatGPT (OpenAI) to receive your data?\n\nIn any task that uses a ChatGPT model, OpenAI receives everything that task\'s model sees: your messages, your notes and memory used in that task, and the pages and files it reads. It uses your ChatGPT plan\'s allowance. Your local models are not affected.\n\nYou can take this back here at any time.')) { e.target.checked = false; return; }
  send({ type: 'cloud_consent', provider: 'chatgpt', granted: e.target.checked });
});

// Settings → MCP (server/mcp.js). Both directions are off by default and changed only here.
// Settings → Connectors (server/connectors.js): ready-made MCP servers. Add fills one in, NOT allowed; it is allowed
// under MCP like any server. Composio is a cloud service and says so.
function renderConnectors(list = []) {
  $('#connectors-list').innerHTML = list.map((c) => `
    <div class="settings-row connector" data-id="${esc(c.id)}">
      <strong>${esc(c.name)}</strong>
      <span class="small muted">${c.kind === 'cloud' ? '<b>Cloud service.</b> ' : ''}${esc(c.needs)} <a href="${esc(c.docs)}" target="_blank" rel="noopener">Setup guide</a></span>
      ${c.added ? `<span class="pill">${c.allowed ? 'added, allowed' : 'added: allow it under MCP below'}</span>`
        : `${c.needsUrl ? '<input type="text" class="connector-url" placeholder="Your MCP server URL (https://...)" spellcheck="false">' : ''}<button class="btn ghost small connector-add" type="button">Add</button>`}
    </div>`).join('');
  for (const row of document.querySelectorAll('.connector')) {
    row.querySelector('.connector-add')?.addEventListener('click', () => {
      const id = row.dataset.id, url = row.querySelector('.connector-url')?.value.trim() || '';
      if (id === 'composio' && !window.confirm('Add Composio?\n\nComposio is a cloud company: it holds the app sign-ins you connect there, and the data your agents send or read through it passes through Composio. Nothing runs until you allow it under MCP.')) return;
      send({ type: 'connector_add', id, url });
    });
  }
}
function renderMcp(msg) {
  renderConnectors(msg.connectors);
  $('#mcp-serve-enabled').checked = !!msg.serve?.enabled;
  $('#mcp-serve-tools').innerHTML = (msg.exposable || []).map((t) => `<label class="small"><input type="checkbox" class="mcp-tool" value="${esc(t)}" ${msg.serve?.tools?.includes(t) ? 'checked' : ''}> ${esc(t)}</label>`).join(' ');
  $('#mcp-connect').textContent = msg.serve?.enabled ? `To connect Claude Code, run: ${msg.connect}` : '';
  for (const box of document.querySelectorAll('.mcp-tool')) box.addEventListener('change', () => send({ type: 'mcp_serve', tools: [...document.querySelectorAll('.mcp-tool:checked')].map((b) => b.value) }));
  $('#mcp-servers').innerHTML = (msg.servers || []).map((x) => `
    <div class="settings-row mcp-server" data-id="${esc(x.id)}">
      <strong>${esc(x.name)}</strong>
      <span class="small muted">${esc([x.command, ...x.args].join(' '))}${x.env.length ? ` · sees ${esc(x.env.join(', '))}` : ''}</span>
      <label class="small"><input type="checkbox" class="mcp-allow" ${x.allowed ? 'checked' : ''}> Allow agents to use it</label>
      <label class="small" title="Off: every call asks you first"><input type="checkbox" class="mcp-auto" ${x.autoApprove ? 'checked' : ''} ${x.allowed ? '' : 'disabled'}> Run without asking</label>
      <button class="btn ghost small mcp-remove" type="button">Remove</button>
    </div>`).join('');
  for (const row of document.querySelectorAll('.mcp-server')) {
    const id = row.dataset.id, name = row.querySelector('strong').textContent, cmd = row.querySelector('span').textContent;
    row.querySelector('.mcp-allow').addEventListener('change', (e) => {
      if (e.target.checked && !window.confirm(`Allow agents to use ${name}?\n\nThis runs on your PC: ${cmd}\n\nAgents can send it whatever their task involves, and each call asks you first unless you turn on "Run without asking".`)) { e.target.checked = false; return; }
      send({ type: 'mcp_server', id, allowed: e.target.checked });
    });
    row.querySelector('.mcp-auto').addEventListener('change', (e) => {
      if (e.target.checked && !window.confirm(`Let agents use ${name} without asking each time?`)) { e.target.checked = false; return; }
      send({ type: 'mcp_server', id, autoApprove: e.target.checked });
    });
    row.querySelector('.mcp-remove').addEventListener('click', () => send({ type: 'mcp_server', id, remove: true }));
  }
}
$('#mcp-serve-enabled').addEventListener('change', (e) => {
  if (e.target.checked && !window.confirm('Let other AI apps on this PC use the ticked Ruvo tools?\n\nWhat those tools return goes to the app that called them, and from a cloud app (like Claude) to its provider. Only public lookups can be offered: never your email, files, memory, browser or commands.')) { e.target.checked = false; return; }
  send({ type: 'mcp_serve', enabled: e.target.checked });
});
$('#mcp-save').addEventListener('click', () => send({ type: 'mcp_server', id: $('#mcp-id').value.trim(), name: $('#mcp-name').value.trim(), command: $('#mcp-command').value.trim(), args: $('#mcp-args').value, env: $('#mcp-env').value }));
$('#settings-btn').addEventListener('click', () => send({ type: 'health_status' }));
$('#model-gone-pick').addEventListener('click', () => $('#agent-model-chip').click());
$('#run-stop').addEventListener('click', () => send({ type: 'stop', id: state.selected }));
$('#run-finish').addEventListener('click', () => { send({ type: 'finish', id: state.selected }); toast('Wrapping up: the agent writes its answer from what it has.', 'info'); });
$('#compare-close').addEventListener('click', () => $('#compare-dialog').close());
// The dialogs aren't inside the timeline, so their buttons have their own listeners.
$('#compare-dialog').addEventListener('click', (e) => {
  const pick = e.target.closest('[data-pick]');
  if (!pick) return;
  send({ type: 'compare_pick', pairId: $('#compare-dialog').dataset.pair, winner: pick.dataset.pick });
  $('#compare-dialog').close();
});
$('#whatsnew-list').addEventListener('click', (e) => {
  const broke = e.target.closest('[data-broke]');
  if (broke) { broke.nextElementSibling.hidden = false; broke.nextElementSibling.querySelector('input').focus(); return; }
  const brokeSend = e.target.closest('[data-broke-send]');
  if (!brokeSend) return;
  const li = brokeSend.closest('li');
  send({ type: 'report_regression', hash: li.dataset.hash, subject: li.dataset.subject, note: li.querySelector('.broke-note').value });
  brokeSend.closest('.broke-form').innerHTML = '<span class="small muted">Recorded.</span>';
});
$('#whatsnew-ok').addEventListener('click', () => { if ($('#whatsnew-dialog').dataset.head) store.set('seenHead', $('#whatsnew-dialog').dataset.head); $('#whatsnew-dialog').close(); });
$('#whatsnew-open').addEventListener('click', () => { state.forceWhatsNew = true; send({ type: 'whats_new', since: '' }); });
$('#health-refresh').addEventListener('click', () => send({ type: 'health_status' }));
// The header's model chip: on a phone it opens the agent's settings (where the picker is), elsewhere it opens the picker.
// The model menu (2026-11-23, owner: "like Antigravity"): every usable model with its Free / Plan / Paid tag; a model
// with thinking levels has a › that opens Low / Medium / High. Picking a level picks that model too.
const LEVEL = { low: 'Low', medium: 'Medium', high: 'High' };
function modelMenuHtml(a) {
  const row = (m) => {
    const on = m.name === a.model;
    const lv = on && a.effort && m.efforts?.includes(a.effort) ? LEVEL[a.effort] : '';
    const more = m.efforts?.length ? `<button type="button" class="mm-more" data-levels="${esc(m.name)}" aria-label="Thinking level for ${esc(modelShortName(m.name, state.models))}">›</button>` : '';
    const levels = m.efforts?.length ? `<div class="mm-levels" data-for="${esc(m.name)}" hidden><button type="button" class="mm-level" data-model="${esc(m.name)}" data-effort="" title="Medium on every step: the same level throughout keeps the provider&#39;s prompt cache working, so it uses far less of your plan">Auto${on && !a.effort ? ' <span class="mm-check">✓</span>' : ''}</button>${m.efforts.map((e) => `<button type="button" class="mm-level" data-model="${esc(m.name)}" data-effort="${e}">${LEVEL[e]}${on && a.effort === e ? ' <span class="mm-check">✓</span>' : ''}</button>`).join('')}</div>` : '';
    return `<div class="mm-item"><div class="mm-row${on ? ' on' : ''}${m.blocked ? ' blocked' : ''}" data-model="${esc(m.name)}" title="${esc(billingWhy(m))}"><span class="mm-name">${esc(modelLabel(m))}</span>${lv ? `<span class="mm-lv">${lv}</span>` : ''}${on ? '<span class="mm-check">✓</span>' : ''}${more}</div>${levels}</div>`;
  };
  const usable = state.models.filter((m) => m.tools);
  const groups = [['Automatic', usable.filter((m) => /^auto:/.test(m.name))], ['This PC', usable.filter((m) => !/^(auto|cloud):/.test(m.name))], ['Cloud', usable.filter((m) => /^cloud:/.test(m.name))]];
  return groups.filter(([, l]) => l.length).map(([g, l]) => `<div class="mm-group">${g}</div>${l.map(row).join('')}`).join('');
}
function closeModelMenu() { $('#model-menu')?.remove(); }
$('#agent-model-chip').addEventListener('click', (ev) => {
  ev.stopPropagation();
  if ($('#model-menu')) return closeModelMenu();
  const a = state.agents.get(state.selected);
  if (!a) return;
  const menu = document.createElement('div');
  menu.id = 'model-menu';
  menu.className = 'model-menu';
  menu.innerHTML = `<div class="mm-title">Model</div>${modelMenuHtml(a)}`;
  document.body.appendChild(menu);
  const r = ev.currentTarget.getBoundingClientRect();
  // Opens upward when there's no room below (the chip sits under the message box).
  const below = innerHeight - r.bottom - 12;
  if (below < Math.min(menu.offsetHeight, 300) && r.top > below) {
    // Anchored by its bottom edge: when the levels open inside it, it grows upward, not off the screen.
    menu.style.maxHeight = `${Math.round(Math.min(r.top - 16, 560))}px`;
    menu.style.bottom = `${Math.round(innerHeight - r.top + 6)}px`;
  } else {
    menu.style.top = `${Math.round(r.bottom + 6)}px`;
    menu.style.maxHeight = `${Math.round(Math.min(innerHeight - r.bottom - 16, 560))}px`;
  }
  menu.style.left = `${Math.round(Math.max(8, Math.min(r.left, innerWidth - menu.offsetWidth - 8)))}px`;
  menu.querySelector('.mm-row.on')?.scrollIntoView({ block: 'nearest' });
  menu.addEventListener('click', (e) => {
    e.stopPropagation();
    const more = e.target.closest('[data-levels]');
    if (more) {
      for (const l of menu.querySelectorAll('.mm-levels')) if (l.dataset.for !== more.dataset.levels) l.hidden = true;
      const lv = [...menu.querySelectorAll('.mm-levels')].find((l) => l.dataset.for === more.dataset.levels);
      lv.hidden = !lv.hidden;
      // Wide screens: a flyout beside the menu, as in Antigravity (fixed, so the menu's scrolling doesn't clip it); phones: below the row.
      lv.classList.toggle('flyout', innerWidth >= 700);
      if (!lv.hidden && innerWidth >= 700) {
        const row = more.closest('.mm-row').getBoundingClientRect();
        const box = menu.getBoundingClientRect();
        lv.style.top = `${Math.round(Math.min(row.top, innerHeight - 140))}px`;
        lv.style.left = `${Math.round(Math.min(box.right + 6, innerWidth - 170))}px`;
      } else if (!lv.hidden) lv.scrollIntoView({ block: 'nearest' }); // phones: the levels open below the row, inside the menu
      return;
    }
    const level = e.target.closest('.mm-level');
    if (level) { update({ model: level.dataset.model, effort: level.dataset.effort }); return closeModelMenu(); }
    const pick = e.target.closest('.mm-row');
    if (pick) { update({ model: pick.dataset.model, ...(pick.dataset.model !== a.model ? { effort: '' } : {}) }); closeModelMenu(); }
  });
});
document.addEventListener('click', (e) => { if (!e.target.closest('#model-menu')) closeModelMenu(); });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeModelMenu(); });
$('#cloud-save').addEventListener('click', async () => {
  const rawKey = $('#cloud-key').value.trim();
  let enc;
  if (rawKey) {
    enc = await encryptForServer(rawKey);
    if (!enc) return;
  }
  send({ type: 'cloud_set_provider', id: $('#cloud-id').value.trim(), name: $('#cloud-name').value.trim(), baseUrl: $('#cloud-url').value.trim(), keyEnv: $('#cloud-key-env').value.trim(), ...(enc ? { enc } : {}), models: $('#cloud-models').value });
  $('#cloud-key').value = ''; // the key goes to the PC once and is never shown again
});
$('#agent-mode')?.addEventListener('change', (e) => update({ permissionMode: e.target.value }));
$('#agent-auto').addEventListener('change', (e) => update({ autoApprove: e.target.checked }));
$('#agent-selfcheck').addEventListener('change', (e) => update({ selfCheck: e.target.checked }));
$('#agent-budget').addEventListener('change', (e) => update({ workBudget: Number(e.target.value) }));
$('#signout-btn').addEventListener('click', async () => {
  await fetch('/api/logout', { method: 'POST' }).catch(() => {});
  location.replace('/login');
});
// Email (Settings): the app password is encrypted here like Take control typing.
// The inbox watcher's switch and what it found recently.
function renderEmailWatch(w) {
  if (!w) return;
  $('#email-watch').checked = w.enabled !== false;
  $('#email-watch-status').textContent = w.lastError ? `Last check failed: ${w.lastError}`
    : w.lastCheck ? `Last checked ${new Date(w.lastCheck).toLocaleString()}; checks every ${w.minutes || 5} minutes.` : 'Not checked yet.';
  $('#email-watch-list').innerHTML = (w.recent || []).filter((r) => r.saved?.length || r.alert).slice(0, 8)
    .map((r) => `<li><b>${esc(r.subject || '(no subject)')}</b> <small class="muted">${esc(r.from)}</small>${r.alert ? `<br>🔔 ${esc(r.alert)}` : ''}${r.saved?.length ? `<br><small class="muted">Saved to records: ${esc(r.saved.join(', '))}</small>` : ''}</li>`).join('');
}
$('#email-watch').addEventListener('change', (e) => send({ type: 'email_watch', enabled: e.target.checked }));

// Connected accounts (several: personal and school, for example), each with Remove; the form below
// adds another (or reconnects one, with the same address).
function renderEmail(status) {
  const list = Array.isArray(status) ? status : status ? [status] : [];
  $('#email-state').textContent = list.length ? `${list.length} account${list.length > 1 ? 's' : ''} connected.` : 'Not connected.';
  const ul = $('#email-accounts');
  ul.innerHTML = '';
  for (const a of list) {
    const li = document.createElement('li');
    const name = document.createElement('span');
    name.textContent = `${list.length > 1 ? `${a.n}. ` : ''}${a.address}${a.imap ? ` (${a.imap})` : ''}`;
    const rm = document.createElement('button');
    rm.type = 'button';
    rm.className = 'btn ghost small danger';
    rm.textContent = 'Remove';
    rm.title = `Disconnect ${a.address} from Ruvo (also remove its app password in that account to cut access)`;
    rm.addEventListener('click', () => {
      if (rm.dataset.armed) { send({ type: 'email_disconnect', address: a.address }); return; }
      rm.dataset.armed = '1'; rm.textContent = 'Remove?';
      setTimeout(() => { delete rm.dataset.armed; rm.textContent = 'Remove'; }, 4000);
    });
    li.append(name, ' ', rm);
    ul.append(li);
  }
  $('#email-add-title').textContent = list.length ? 'Add another account' : 'Connect an account';
  $('#email-connect').textContent = list.length ? 'Add' : 'Connect';
  $('#email-connect').disabled = false;
}
$('#email-btn').addEventListener('click', () => { $('#email-form').reset(); renderEmail(null); $('#email-state').textContent = 'Checking…'; send({ type: 'email_status' }); $('#email-dialog').showModal(); });
$('#email-cancel').addEventListener('click', () => $('#email-dialog').close());
$('#email-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const f = e.currentTarget;
  const enc = await encryptForServer(f.password.value);
  if (!enc) return;
  f.password.value = '';
  $('#email-connect').disabled = true;
  $('#email-state').textContent = 'Signing in to check the app password…';
  send({ type: 'email_connect', address: f.address.value, enc });
});
// Settings menu (sidebar): Email, Notifications, Change password, Sign out. Opening Email or Change
// password closes the menu first.
$('#settings-btn').addEventListener('click', () => { send({ type: 'agent_browser' }); send({ type: 'connected_sites' }); send({ type: 'get_memory_dir' }); send({ type: 'cloud_status' }); send({ type: 'finance_status' }); send({ type: 'mcp_status' }); $('#settings-dialog').showModal(); });
$('#agent-browser-select').addEventListener('change', (e) => send({ type: 'agent_browser', value: e.target.value }));
$('#agent-browser-show').addEventListener('click', () => { send({ type: 'agent_browser', show: true }); toast('The Agent browser window is now on this PC\'s screen. Press Hide when you\'re done.'); });
$('#agent-browser-hide').addEventListener('click', () => send({ type: 'agent_browser', show: false }));
$('#connected-site-add').addEventListener('click', () => {
  const input = $('#connected-site-input');
  const domain = input.value.trim();
  if (!domain) return;
  input.value = '';
  send({ type: 'connected_sites', action: 'add', domain });
});
function renderConnectedSites(sites) {
  const ul = $('#connected-sites-list');
  const count = $('#connected-sites-count');
  if (!ul || !count) return;
  count.textContent = `${sites.length} saved`;
  ul.innerHTML = '';
  for (const s of sites) {
    const li = document.createElement('li');
    li.style.display = 'flex';
    li.style.alignItems = 'center';
    li.style.justifyContent = 'space-between';
    li.style.gap = '8px';
    li.style.marginTop = '4px';
    const label = document.createElement('span');
    label.textContent = `${s.domain}${s.note ? ` — ${s.note}` : ''}`;
    const rm = document.createElement('button');
    rm.type = 'button';
    rm.className = 'btn ghost small danger';
    rm.textContent = 'Remove';
    rm.addEventListener('click', () => send({ type: 'connected_sites', action: 'remove', domain: s.domain }));
    li.append(label, rm);
    ul.append(li);
  }
}
function renderAgentBrowser(info) {
  if (!info) return;
  $('#agent-browser-select').value = info.setting;
  $('#agent-browser-window').hidden = info.setting !== 'shared';
  $('#agent-browser-note').textContent = info.setting === 'shared'
    ? `Uses ${info.browser}${info.browser === 'Chromium' ? ' (Brave is not installed)' : ''}, with its own profile: sign in to the sites you want agents to use once, with Take control. Sign out clears it for every agent.`
    : 'Each agent has its own browser and its own sign-ins.';
}
$('#settings-close').addEventListener('click', () => $('#settings-dialog').close());
// Settings → Maintenance buttons (server maintenance.js).
document.querySelectorAll('[data-maint]').forEach((b) => b.addEventListener('click', () => send({ type: 'maintenance', action: b.dataset.maint })));
$('#maint-use-version').addEventListener('click', () => {
  const version = $('#maint-version').value.trim();
  if (version && confirm(`Switch Ruvo to ${version}? It restarts, and running tasks pick up after.`)) send({ type: 'maintenance', action: 'use_version', version });
});
// Theme: saved per device (light unless changed); applied at once and before the page draws next time.
function applyTheme(t) {
  document.documentElement.dataset.theme = t;
  const dark = t === 'dark' || (t === 'auto' && matchMedia('(prefers-color-scheme: dark)').matches);
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', dark ? '#0f1115' : '#f6f7f9');
}
$('#theme-select').value = document.documentElement.dataset.theme || 'light';
applyTheme($('#theme-select').value);
$('#theme-select').addEventListener('change', (e) => {
  try { localStorage.setItem('as-theme', e.target.value); } catch { /* private mode: this visit only */ }
  applyTheme(e.target.value);
});
$('#settings-dialog').addEventListener('click', (e) => {
  if (e.target === e.currentTarget || e.target.closest('#email-btn, #password-btn')) $('#settings-dialog').close();
});
$('#password-btn').addEventListener('click', () => { $('#password-form').reset(); $('#password-dialog').showModal(); });
$('#password-cancel').addEventListener('click', () => $('#password-dialog').close());
$('#password-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const f = e.target;
  if (f.next.value !== f.repeat.value) return toast('The new passwords do not match.', 'error');
  const res = await fetch('/api/password', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ current: f.current.value, next: f.next.value }) }).catch(() => null);
  const body = await res?.json().catch(() => ({}));
  if (!res?.ok) return toast(body?.error || 'Could not change the password.', 'error');
  $('#password-dialog').close();
  toast('Password changed. Other devices were signed out.');
});
// Ask for notification permission on the first click (browsers require a user gesture).
document.addEventListener('click', () => {
  if ('Notification' in window && Notification.permission === 'default') Notification.requestPermission().then((p) => { if (p === 'granted') syncPush(true, { quiet: true }); }).catch(() => {});
}, { once: true });
$('#agent-compact')?.addEventListener('click', () => {
  if (state.selected) send({ type: 'compact_agent', id: state.selected });
});
$('#agent-clear').addEventListener('click', () => send({ type: 'clear_agent', id: state.selected }));
$('#agent-delete').addEventListener('click', (e) => {
  const b = e.currentTarget;
  if (b.dataset.armed) return send({ type: 'delete_agent', id: state.selected });
  b.dataset.armed = '1';
  b.textContent = 'Click again to delete';
  setTimeout(() => { delete b.dataset.armed; b.textContent = 'Delete'; }, 3000);
});

const nameEl = $('#agent-name');
nameEl.addEventListener('click', () => { nameEl.contentEditable = 'true'; nameEl.focus(); });
nameEl.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); nameEl.blur(); } });
nameEl.addEventListener('blur', () => {
  nameEl.contentEditable = 'false';
  const name = nameEl.textContent.trim();
  if (name && name !== state.agents.get(state.selected)?.name) update({ name });
  else renderHeader();
});

$('#tab-files')?.addEventListener('click', (e) => {
  if (!state.selected) return;
  if (e.target.closest('#cp-save')) {
    send({ type: 'coder_checkpoint', id: state.selected, label: 'manual' });
    return;
  }
  const rew = e.target.closest('[data-rewind]');
  if (rew) {
    const id = rew.dataset.rewind;
    if (rew.dataset.armed) {
      delete rew.dataset.armed;
      send({ type: 'coder_rewind', id: state.selected, targetId: id });
    } else {
      rew.dataset.armed = '1';
      rew.textContent = 'Confirm?';
      setTimeout(() => { delete rew.dataset.armed; if (rew.isConnected) rew.textContent = 'Rewind'; }, 3500);
    }
  }
});

function hideSuggest() {
  state.suggestItems = [];
  state.suggestMode = '';
  state.suggestToken = '';
  const box = $('#composer-suggest');
  if (box) { box.hidden = true; box.innerHTML = ''; }
}

function renderSuggest(items, mode, token) {
  const box = $('#composer-suggest');
  if (!box || !items.length) return hideSuggest();
  state.suggestItems = items;
  state.suggestMode = mode;
  state.suggestToken = token;
  state.suggestIdx = 0;
  box.innerHTML = items.map((it, idx) => `
    <button type="button" class="suggest-item${idx === 0 ? ' active' : ''}" data-sidx="${idx}">
      <span class="suggest-name">${esc(it.name)}</span>
      <span class="suggest-desc">${esc(it.desc || '')}</span>
    </button>`).join('');
  box.hidden = false;
}

function acceptSuggest(idx = state.suggestIdx) {
  const item = state.suggestItems[idx];
  const inp = $('#input');
  if (!item || !inp) return hideSuggest();
  const val = inp.value;
  if (state.suggestMode === 'cmd') {
    inp.value = `${item.name} `;
  } else if (state.suggestMode === 'file') {
    inp.value = val.replace(/@[^\s]*$/, item.insert || `${item.name} `);
  }
  hideSuggest();
  inp.focus();
}

function refreshSuggest() {
  const a = state.agents.get(state.selected);
  const inp = $('#input');
  if (!a || a.role !== 'coder' || !inp) return hideSuggest();
  const val = inp.value;
  if (val.startsWith('/') && !/\s/.test(val)) {
    const list = state.commands.get(state.selected) || [];
    if (!list.length) send({ type: 'coder_commands', id: state.selected });
    const low = val.toLowerCase();
    const hits = list.filter((c) => c.name.startsWith(low)).slice(0, 12);
    renderSuggest(hits, 'cmd', val);
    return;
  }
  const at = val.match(/@([^\s]*)$/);
  if (at) {
    clearTimeout(state.suggestFilesTimer);
    const q = at[1] || '';
    state.suggestFilesTimer = setTimeout(() => {
      if (state.selected) send({ type: 'coder_files', id: state.selected, query: q });
    }, 80);
    return;
  }
  hideSuggest();
}

function dispatchCoderSlash(text) {
  const a = state.agents.get(state.selected);
  if (!a || a.role !== 'coder' || !text.startsWith('/')) return false;
  const sp = text.search(/\s/);
  const cmd = (sp < 0 ? text.slice(1) : text.slice(1, sp)).toLowerCase();
  const arg = sp < 0 ? '' : text.slice(sp + 1).trim();
  if (cmd === 'init') {
    send({ type: 'coder_init_ruvo_md', id: state.selected, force: /\b--force\b/i.test(arg) });
    return true;
  }
  if (cmd === 'compact') {
    send({ type: 'compact_agent', id: state.selected, focus: arg });
    return true;
  }
  if (cmd === 'mode') {
    const v = arg.toLowerCase().replace(/_/g, '-');
    if (['ask', 'accept-edits', 'plan', 'auto'].includes(v)) update({ permissionMode: v });
    else toast('Usage: /mode ask | accept-edits | plan | auto', 'info');
    return true;
  }
  if (cmd === 'checkpoint') {
    send({ type: 'coder_checkpoint', id: state.selected, label: arg || 'manual' });
    return true;
  }
  if (cmd === 'rewind') {
    if (arg && arg !== 'list') send({ type: 'coder_rewind', id: state.selected, targetId: arg });
    else {
      send({ type: 'coder_checkpoints', id: state.selected });
      setPanelHidden(false);
      showTab('files');
    }
    return true;
  }
  if (cmd === 'bestof') {
    const mBest = arg.match(/^([23])\s+([\s\S]+)$/);
    if (!mBest) toast('Usage: /bestof <2|3> <prompt>', 'info');
    else send({ type: 'coder_bestof', id: state.selected, count: Number(mBest[1]), prompt: mBest[2].trim() });
    return true;
  }
  return false;
}

$('#composer-suggest')?.addEventListener('click', (e) => {
  const row = e.target.closest('[data-sidx]');
  if (row) acceptSuggest(Number(row.dataset.sidx));
});
$('#input').addEventListener('input', refreshSuggest);

$('#composer').addEventListener('submit', (e) => {
  e.preventDefault();
  hideSuggest();
  const text = $('#input').value.trim();
  if (!text || !state.selected) return;
  if (!dispatchCoderSlash(text)) send({ type: 'send', id: state.selected, text });
  $('#input').value = '';
});
$('#input').addEventListener('keydown', (e) => {
  if (state.suggestItems.length) {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const dir = e.key === 'ArrowDown' ? 1 : -1;
      state.suggestIdx = (state.suggestIdx + dir + state.suggestItems.length) % state.suggestItems.length;
      document.querySelectorAll('#composer-suggest .suggest-item').forEach((b, i) => b.classList.toggle('active', i === state.suggestIdx));
      return;
    }
    if (e.key === 'Tab') { e.preventDefault(); acceptSuggest(); return; }
    if (e.key === 'Escape') { e.preventDefault(); hideSuggest(); return; }
  }
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
    e.preventDefault();
    $('#composer').requestSubmit();
  }
});
$('#stop-btn').addEventListener('click', () => send({ type: 'stop', id: state.selected }));

function answerQuestion(evEl, text) {
  text = String(text || '').trim();
  if (!text) return;
  evEl.querySelectorAll('button, input').forEach((b) => (b.disabled = true));
  send({ type: 'answer_question', id: state.selected, eventId: evEl.id.slice(3), text });
}

$('#timeline').addEventListener('keydown', (e) => {
  if (e.key !== 'Enter') return;
  if (e.target.matches('.q-input')) answerQuestion(e.target.closest('.ev'), e.target.value);
  if (e.target.matches('.rate-input')) e.target.closest('.rate').querySelector('[data-rate-send]').click();
});

$('#timeline').addEventListener('click', (e) => {
  const ans = e.target.closest('[data-answer], [data-answer-send]');
  if (ans) {
    const evEl = ans.closest('.ev');
    answerQuestion(evEl, ans.dataset.answer ?? $('.q-input', evEl)?.value);
    // Answering a sign-in card ends Take control too, so the agent can use its browser again.
    if (evEl.querySelector('.signin-card') && controlling && controlTarget === state.selected) $('#browser-control').click();
    return;
  }
  if (e.target.closest('[data-open-lessons]')) {
    focusLessonsOnMemory = true;
    send({ type: 'get_memory' });
    return;
  }
  if (e.target.closest('[data-signin-now]')) {
    setPanelHidden(false);
    showTab('browser');
    mobileView('panel');
    if (!controlling) $('#browser-control').click();
    return;
  }
  const kindBtn = e.target.closest('[data-kind]');
  if (kindBtn) {
    for (const b of kindBtn.parentElement.querySelectorAll('[data-kind]')) b.classList.toggle('on', b === kindBtn && !b.classList.contains('on'));
    return;
  }
  const evOf = (el) => ({ evEl: el.closest('.ev'), eventId: el.closest('.ev').id.slice(3) });
  const forget = e.target.closest('[data-forget]');
  if (forget) {
    const { eventId } = evOf(forget);
    if (window.confirm(`Remove this from your memory? Agents won't use it again.\n\n"${forget.dataset.forget}"`)) send({ type: 'memory_forget', id: state.selected, eventId, fact: forget.dataset.forget });
    return;
  }
  const timeBtn = e.target.closest('[data-timeline]');
  if (timeBtn) {
    const { evEl, eventId } = evOf(timeBtn);
    const box = $('.time-box', evEl);
    if (!box.hidden) { box.hidden = true; return; }
    box.hidden = false;
    box.innerHTML = '<span class="muted small">Loading…</span>';
    send({ type: 'task_timeline', id: state.selected, eventId });
    return;
  }
  if (e.target.closest('[data-retry]')) { send({ type: 'retry', id: state.selected }); return; }
  const cmp = e.target.closest('[data-compare]');
  if (cmp) { const f = cmp.parentElement.querySelector('.compare-form'); f.hidden = !f.hidden; return; }
  const cmpRun = e.target.closest('[data-compare-run]');
  if (cmpRun) {
    const { eventId } = evOf(cmpRun);
    const model = cmpRun.parentElement.querySelector('.cmp-model').value;
    if (model) send({ type: 'compare_run', id: state.selected, eventId, model });
    cmpRun.parentElement.hidden = true;
    return;
  }
  const switchBtn = e.target.closest('[data-switch]');
  if (switchBtn) {
    const model = switchBtn.closest('.error-card').querySelector('.err-model').value;
    send({ type: 'switch_model_retry', id: state.selected, model });
    toast(`Switched to ${modelShortName(model, state.models)}; trying again.`, 'info');
    return;
  }
  const rateBtn = e.target.closest('[data-rate], [data-rate-send]');
  if (rateBtn) {
    const evEl = rateBtn.closest('.ev');
    const eventId = evEl.id.slice(3);
    if (rateBtn.dataset.rate === 'down') { $('.rate-form', evEl).hidden = false; $('.rate-input', evEl).focus(); return; }
    const rating = rateBtn.dataset.rate || 'down';
    const note = rateBtn.dataset.rate ? '' : $('.rate-input', evEl).value;
    const kind = rateBtn.dataset.rate ? '' : $('.rate-kinds .on', evEl)?.dataset.kind || 'other';
    send({ type: 'rate', id: state.selected, eventId, rating, note, kind });
    toast(rating === 'up' ? 'Thanks. Lessons behind this answer are now trusted more.' : 'Thanks. Lessons from this answer were retired' + (note ? ' and your correction will become a lesson.' : '.'));
    return;
  }
  const btn = e.target.closest('[data-decision]');
  if (btn) {
    const evEl = btn.closest('.ev');
    const note = $('.approval-note', evEl)?.value || '';
    evEl.querySelectorAll('[data-decision]').forEach((b) => (b.disabled = true));
    send({ type: 'approve', id: state.selected, eventId: evEl.id.slice(3), decision: btn.dataset.decision, note });
    return;
  }
  const head = e.target.closest('[data-toggle]');
  if (head) {
    const id = head.dataset.toggle;
    const ev = state.full.get(state.selected)?.events.find((x) => x.id === id);
    if (!ev) return;
    if (toolExpanded(ev)) { state.collapsed.add(id); state.expanded.delete(id); } else { state.expanded.add(id); state.collapsed.delete(id); }
    replaceEvent(ev);
  }
});

$('#tabs').addEventListener('click', (e) => {
  const b = e.target.closest('button[data-tab]');
  if (b) showTab(b.dataset.tab);
});
$('#browser-refresh').addEventListener('click', () => send({ type: 'browser_refresh', id: state.selected }));
// Sign out asks for a second click, like Delete, so it isn't hit by accident.
$('#browser-signout').addEventListener('click', (e) => {
  const b = e.currentTarget;
  if (b.dataset.armed) { delete b.dataset.armed; b.textContent = 'Sign out'; send({ type: 'browser_sign_out', id: state.selected }); return; }
  b.dataset.armed = '1';
  b.textContent = 'Sign out of all sites?';
  setTimeout(() => { delete b.dataset.armed; b.textContent = 'Sign out'; }, 4000);
});
// Take control: clicks on the screenshot and the keys below go to the agent's real page, so you can
// get past a human check or sign in for it (from a phone too).
let controlling = false;
let controlTarget = null;
const browserInput = (input) => send({ type: 'browser_input', id: controlling && controlTarget ? controlTarget : state.selected, input });
// Typed text is encrypted here with Ruvo's public key (sent at sign-in, made new at every
// start), so Cloudflare and the VPS on the way to this PC only see ciphertext. RSA-OAEP takes up to
// 190 bytes per block, so longer text goes in several blocks.
let typingKey = null;
async function setTypingKey(jwk) {
  typingKey = null;
  if (!jwk || !globalThis.crypto?.subtle) return;
  typingKey = await crypto.subtle.importKey('jwk', { kty: jwk.kty, n: jwk.n, e: jwk.e }, { name: 'RSA-OAEP', hash: 'SHA-256' }, false, ['encrypt']).catch(() => null);
}
// Encrypts text for Ruvo only (see above); null when this page couldn't set up encryption.
async function encryptForServer(text) {
  if (!typingKey) { toast('This page could not set up encryption. Reload and try again.', 'error'); return null; }
  const blocks = [];
  let cur = '';
  for (const ch of text.slice(0, 1200)) {
    if (new TextEncoder().encode(cur + ch).length > 180) { blocks.push(cur); cur = ''; }
    cur += ch;
  }
  if (cur) blocks.push(cur);
  return Promise.all(blocks.map(async (b) => btoa(String.fromCharCode(...new Uint8Array(await crypto.subtle.encrypt({ name: 'RSA-OAEP' }, typingKey, new TextEncoder().encode(b)))))));
}
async function typeSecretly(text) {
  const enc = await encryptForServer(text);
  if (enc) browserInput({ action: 'type', enc });
}
// Pop out (the user, 2026-10-19: "pop out the browser from any agent to make my view bigger and more
// interactive when I press take control, and it goes back to normal when I press done"): the agent's
// browser fills the whole Ruvo window, in control; Done puts it back. A separate pop-up
// window did nothing in the user's browser, so it is this same window: it works in any browser, an
// installed app window and on a phone (F11 makes it full screen).
let expanded = false;
function setExpanded(on) {
  expanded = on;
  document.body.classList.toggle('popout', on);
  $('#browser-popout').hidden = on;
  if (on) showTab('browser');
}
$('#browser-popout').addEventListener('click', () => {
  if (!state.selected) return;
  setExpanded(true);
  if (!controlling) $('#browser-control').click();
});
$('#browser-control').addEventListener('click', async () => {
  // Done: send anything still being typed first, then hand the browser back.
  if (controlling) { await flushText(); cap.blur(); hidePicker(); }
  controlling = !controlling;
  $('#browser-control').classList.toggle('on', controlling);
  $('#browser-control').textContent = controlling ? 'Done' : 'Take control';
  $('#control-bar').hidden = !controlling;
  document.querySelector('.shot-wrap').classList.toggle('control', controlling);
  if (!controlling && expanded) setExpanded(false);
  // The agent can't use its browser while you are in control (until Done); Done releases the same
  // agent even if another one is selected by then.
  if (controlling) {
    setPanelHidden(false);
    controlTarget = state.selected;
  }
  send({ type: 'browser_input', id: controlling ? state.selected : controlTarget, input: { action: controlling ? 'take' : 'release' } });
  if (controlling) { send({ type: 'browser_refresh', id: state.selected }); toast('You\'re in control: click the page and type, like a normal browser.'); }
  else { $('#control-text').value = ''; $('#control-text').type = 'password'; }
});
$('#control-show').addEventListener('click', () => {
  const t = $('#control-text');
  t.type = t.type === 'password' ? 'text' : 'password';
  $('#control-show').textContent = t.type === 'password' ? 'Show' : 'Hide';
});
// ---- Take control: the live page works like a normal browser ----
// Clicks, double-clicks, the mouse wheel and touch swipes on the page go to the real page; after a
// click, an invisible text box (#control-capture) takes the keyboard (and brings up a phone's
// keyboard), and what you type is sent encrypted as you type. The box always holds two filler
// characters, so a phone keyboard's backspace (which sends no key name) shows up as a shorter value.
const cap = $('#control-capture');
const FILL = '  ';
const pagePoint = (e, el) => { const r = el.getBoundingClientRect(); return { x: (e.clientX - r.left) / r.width, y: (e.clientY - r.top) / r.height }; };
let pendingText = '';
let flushTimer = null;
async function flushText() {
  clearTimeout(flushTimer);
  const t = pendingText;
  pendingText = '';
  if (!t) return;
  const enc = await encryptForServer(t);
  if (enc) browserInput({ action: 'type', enc });
}
function queueText(t) {
  pendingText += t;
  clearTimeout(flushTimer);
  flushTimer = setTimeout(flushText, pendingText.length > 150 ? 0 : 120);
}
async function sendKey(key) {
  await flushText(); // keep the order: text typed before Enter arrives before Enter
  browserInput({ action: 'key', key });
}
function resetCap() {
  cap.value = FILL;
  try { cap.setSelectionRange(FILL.length, FILL.length); } catch { /* not focused */ }
}
function focusCap() {
  resetCap();
  cap.focus({ preventScroll: true });
  document.querySelector('.shot-wrap').classList.add('typing');
}
cap.addEventListener('blur', () => document.querySelector('.shot-wrap')?.classList.remove('typing'));
let composing = false;
cap.addEventListener('compositionstart', () => { composing = true; });
cap.addEventListener('compositionend', () => { composing = false; cap.dispatchEvent(new Event('input')); });
cap.addEventListener('input', () => {
  if (!controlling || composing) return;
  const v = cap.value;
  if (v.length < FILL.length) {
    for (let i = v.length; i < FILL.length; i++) sendKey('Backspace');
  } else {
    const typed = v.startsWith(FILL) ? v.slice(FILL.length) : v.replace(/^ {0,2}/, '');
    for (const part of typed.split(/(\n)/)) {
      if (part === '\n') sendKey('Enter');
      else if (part) queueText(part);
    }
  }
  resetCap();
});
const KEY_NAMES = new Set(['Enter', 'Tab', 'Escape', 'Backspace', 'Delete', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End', 'PageUp', 'PageDown']);
cap.addEventListener('keydown', (e) => {
  if (!controlling) return;
  const mods = `${e.ctrlKey ? 'Control+' : ''}${e.metaKey ? 'Meta+' : ''}${e.altKey ? 'Alt+' : ''}`;
  if (KEY_NAMES.has(e.key)) {
    e.preventDefault();
    sendKey(`${mods}${e.shiftKey ? 'Shift+' : ''}${e.key}`);
  } else if ((e.ctrlKey || e.metaKey) && /^[azxcy]$/i.test(e.key)) {
    // Select all, undo, cut, copy, redo on the page. Paste (Ctrl+V) arrives as typed text.
    e.preventDefault();
    sendKey(`${mods}${e.shiftKey ? 'Shift+' : ''}${e.key.toLowerCase()}`);
  }
});
// A dropdown on the page: Chrome draws its list as a separate window the live view doesn't show, so
// its choices are listed here, over the page, and the pick is selected on the page.
function showPicker(p) {
  hidePicker();
  const wrap = $('#browser-shot').parentElement;
  const box = document.createElement('div');
  box.id = 'control-picker';
  box.className = 'control-picker';
  box.setAttribute('role', 'listbox');
  box.style.left = `${Math.min(70, Math.max(0, (p.x || 0) * 100))}%`;
  box.style.top = `${Math.min(85, Math.max(0, (p.y || 0) * 100))}%`;
  p.options.forEach((o, i) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = `control-pick${i === p.selected ? ' on' : ''}`;
    b.textContent = o.text;
    b.disabled = !!o.disabled;
    b.addEventListener('click', (e) => { e.stopPropagation(); hidePicker(); browserInput({ action: 'pick', index: i }); focusCap(); });
    box.append(b);
  });
  wrap.append(box);
  box.querySelector('.on, .control-pick:not([disabled])')?.focus();
  setTimeout(() => document.addEventListener('pointerdown', outsidePicker, true), 0);
}
function outsidePicker(e) { if (!e.target.closest?.('#control-picker')) hidePicker(); }
function hidePicker() { $('#control-picker')?.remove(); document.removeEventListener('pointerdown', outsidePicker, true); }
// Dragging with the mouse (a slider, a "drag the piece into place" check, a map): the path the user's
// pointer took is replayed on the page as press, move, release. A plain click only clicked, so the
// user couldn't drag a puzzle piece on a job application's human check (2026-10-19).
let dragging = null;
let dragJustSent = false;
$('#browser-shot').addEventListener('dragstart', (e) => { if (controlling) e.preventDefault(); });
$('#browser-shot').addEventListener('pointerdown', (e) => {
  if (!controlling || e.pointerType !== 'mouse' || e.button !== 0) return;
  dragging = { el: e.currentTarget, path: [pagePoint(e, e.currentTarget)], sx: e.clientX, sy: e.clientY, last: Date.now(), moved: false };
  e.currentTarget.setPointerCapture?.(e.pointerId);
});
$('#browser-shot').addEventListener('pointermove', (e) => {
  if (!dragging) return;
  if (Math.hypot(e.clientX - dragging.sx, e.clientY - dragging.sy) > 6) dragging.moved = true;
  if (dragging.moved && Date.now() - dragging.last > 25 && dragging.path.length < 80) { dragging.path.push(pagePoint(e, dragging.el)); dragging.last = Date.now(); }
});
$('#browser-shot').addEventListener('pointerup', (e) => {
  const d = dragging;
  dragging = null;
  if (!d || !d.moved) return;
  d.path.push(pagePoint(e, d.el));
  flushText();
  browserInput({ action: 'drag', path: d.path.map((p) => [Number(p.x.toFixed(4)), Number(p.y.toFixed(4))]) });
  dragJustSent = true; // the click that follows a drag isn't a click
  setTimeout(() => { dragJustSent = false; }, 300);
  focusCap();
});
$('#browser-shot').addEventListener('click', (e) => {
  const shot = state.full.get(state.selected)?.shot;
  if (!shot) return;
  if (!controlling) { window.open(shot.url, '_blank', 'noopener'); return; }
  if (dragJustSent) { dragJustSent = false; return; }
  const hold = $('#control-hold').checked;
  $('#control-hold').checked = false;
  flushText();
  browserInput({ action: hold ? 'hold' : 'click', ...pagePoint(e, e.currentTarget) });
  if (hold) toast('Holding for 12 seconds…');
  focusCap();
});
$('#browser-shot').addEventListener('dblclick', (e) => {
  if (controlling) browserInput({ action: 'dblclick', ...pagePoint(e, e.currentTarget) });
});
// Mouse wheel and touch swipes scroll the page (batched, a few times a second).
let wheel = { dx: 0, dy: 0, x: 0.5, y: 0.5, timer: null };
function queueWheel(dx, dy, at) {
  wheel.dx += dx; wheel.dy += dy; wheel.x = at.x; wheel.y = at.y;
  wheel.timer ||= setTimeout(() => {
    browserInput({ action: 'wheel', x: wheel.x, y: wheel.y, dx: Math.round(wheel.dx), dy: Math.round(wheel.dy) });
    wheel = { dx: 0, dy: 0, x: wheel.x, y: wheel.y, timer: null };
  }, 120);
}
$('#browser-shot').addEventListener('wheel', (e) => {
  if (!controlling) return;
  e.preventDefault();
  const scale = 800 / e.currentTarget.getBoundingClientRect().height; // page pixels per screen pixel
  queueWheel(e.deltaX * scale, e.deltaY * scale, pagePoint(e, e.currentTarget));
}, { passive: false });
let touch = null;
$('#browser-shot').addEventListener('touchstart', (e) => { if (controlling && e.touches.length === 1) touch = { x: e.touches[0].clientX, y: e.touches[0].clientY, moved: false }; }, { passive: true });
$('#browser-shot').addEventListener('touchmove', (e) => {
  if (!controlling || !touch || e.touches.length !== 1) return;
  e.preventDefault();
  const t = e.touches[0];
  const scale = 800 / e.currentTarget.getBoundingClientRect().height;
  if (Math.abs(t.clientY - touch.y) + Math.abs(t.clientX - touch.x) > 4) touch.moved = true;
  queueWheel((touch.x - t.clientX) * scale, (touch.y - t.clientY) * scale, pagePoint(t, e.currentTarget));
  touch.x = t.clientX; touch.y = t.clientY;
}, { passive: false });
$('#browser-shot').addEventListener('touchend', (e) => { if (touch?.moved) e.preventDefault(); touch = null; });
$('#control-bar').addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (!b) return;
  if (b.dataset.key) browserInput({ action: 'key', key: b.dataset.key });
  else if (b.dataset.scroll) browserInput({ action: 'scroll', dy: Number(b.dataset.scroll) });
  else if (['back', 'forward', 'reload'].includes(b.dataset.input)) browserInput({ action: b.dataset.input });
  else if (b.dataset.input === 'type') {
    const t = $('#control-text');
    if (t.value) typeSecretly(t.value);
    t.value = '';
  }
});
// Open address: send the agent's browser anywhere while you're in control.
function openAddress() {
  const u = $('#control-url').value.trim();
  if (!u) return;
  browserInput({ action: 'goto', url: u });
  $('#control-url').value = '';
}
$('#control-go').addEventListener('click', openAddress);
$('#control-url').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); openAddress(); } });
$('#control-text').addEventListener('keydown', (e) => {
  if (e.key !== 'Enter') return;
  e.preventDefault();
  const t = e.currentTarget;
  if (t.value) typeSecretly(t.value);
  t.value = '';
});

setInterval(renderSidebar, 30000);
showTab(state.tab);
connect();

// ---- Finances (Settings): statement import and Plaid; the data itself is only for local models (server/finance.js).
function renderFinance(msg) {
  $('#finance-summary').textContent = msg.count ? `${msg.count} transactions saved on this PC (${msg.from} to ${msg.to}). Only agents on a local model can see them.` : 'No transactions yet. Only agents on a local model will be able to see them.';
  $('#plaid-env').value = msg.env || 'sandbox';
  $('#plaid-consent').checked = !!msg.consent;
  $('#plaid-forget').hidden = !msg.keysSaved;
  $('#plaid-client').placeholder = msg.keysSaved ? 'Plaid client ID (saved)' : 'Plaid client ID';
  $('#plaid-secret').placeholder = msg.keysSaved ? 'Plaid secret (saved)' : 'Plaid secret';
  $('#plaid-link').disabled = !(msg.keysSaved && msg.consent);
  $('#plaid-sync').hidden = !msg.items?.length;
  $('#plaid-items').innerHTML = (msg.items || []).map((i) => `<div class="set-row"><span>${esc(i.institution)}<small class="muted"> · ${i.added || 0} transactions${i.lastSync ? ` · synced ${esc(new Date(i.lastSync).toLocaleString())}` : ''}</small></span><button type="button" class="btn ghost small danger" data-unlink="${esc(i.id)}">Unlink</button></div>`).join('');
}
// Plaid Link is Plaid's own sign-in window, loaded from Plaid when the owner taps Link a bank.
function openPlaidLink(token) {
  const go = () => window.Plaid.create({
    token,
    onSuccess: async (publicToken, meta) => {
      const publicTokenEnc = await encryptForServer(publicToken);
      if (publicTokenEnc) send({ type: 'finance_link_done', publicTokenEnc, institution: meta?.institution?.name || '' });
    },
  }).open();
  if (window.Plaid) return go();
  const sc = document.createElement('script');
  sc.src = 'https://cdn.plaid.com/link/v2/stable/link-initialize.js';
  sc.onload = go;
  sc.onerror = () => toast('Couldn\'t load Plaid\'s sign-in window. Check the connection and try again.', 'error');
  document.head.appendChild(sc);
}
$('#finance-file').addEventListener('change', async (e) => {
  const file = e.target.files?.[0];
  e.target.value = '';
  if (!file) return;
  if (file.size > 8e6) return toast('That file is over 8 MB.', 'error');
  send({ type: 'finance_import', name: file.name, text: await file.text() });
});
$('#plaid-save').addEventListener('click', async () => {
  const clientId = $('#plaid-client').value.trim();
  const secret = $('#plaid-secret').value.trim();
  if (!clientId || !secret) return toast('Enter both your Plaid client ID and secret.', 'error');
  const [clientIdEnc, secretEnc] = await Promise.all([encryptForServer(clientId), encryptForServer(secret)]);
  if (!clientIdEnc || !secretEnc) return;
  send({ type: 'finance_save_plaid', clientIdEnc, secretEnc, env: $('#plaid-env').value });
  $('#plaid-client').value = ''; $('#plaid-secret').value = '';
});
$('#plaid-forget').addEventListener('click', () => send({ type: 'finance_forget_keys' }));
$('#plaid-consent').addEventListener('change', (e) => send({ type: 'finance_consent', granted: e.target.checked }));
$('#plaid-link').addEventListener('click', () => send({ type: 'finance_link_token' }));
$('#plaid-sync').addEventListener('click', () => send({ type: 'finance_sync' }));
$('#plaid-items').addEventListener('click', (e) => { const id = e.target.closest('[data-unlink]')?.dataset.unlink; if (id) send({ type: 'finance_unlink', id }); });

// ---- Money & Deals (passive savings autopilots + flip sniper + ROI ledger) ----
function updateMoneyBadge(count) {
  const b = $('#money-badge');
  if (!b) return;
  const n = Number(count) || 0;
  b.textContent = n > 0 ? String(n) : '';
  b.hidden = n <= 0;
}
function renderMoney(msg = {}) {
  const s = msg.summary || {};
  const cfg = msg.config || {};
  const open = (msg.actions || []).filter((a) => a.status === 'open');
  updateMoneyBadge(msg.openCount ?? open.length);
  $('#mkpi-saved').textContent = `$${(s.totalSaved || 0).toFixed(2)}`;
  $('#mkpi-earned').textContent = `$${(s.totalEarned || 0).toFixed(2)}`;
  $('#mkpi-open').textContent = `${open.length} ($${(msg.openDollars || 0).toFixed(0)})`;
  $('#mkpi-watches').textContent = String((msg.watches || []).length);

  $('#mcfg-post').checked = cfg.postPurchaseWatch !== false;
  $('#mcfg-creep').checked = cfg.billCreepAlerts !== false;
  $('#mcfg-staples-on').checked = !!cfg.weeklyStaples?.enabled;
  if (!$('#mcfg-staples-zip').matches(':focus')) $('#mcfg-staples-zip').value = cfg.weeklyStaples?.zip || '';
  if (!$('#mcfg-staples-items').matches(':focus')) $('#mcfg-staples-items').value = (cfg.weeklyStaples?.items || []).join(', ');
  $('#mcfg-jobs-on').checked = !!cfg.dailyJobScout?.enabled;
  if (!$('#mcfg-jobs-query').matches(':focus')) $('#mcfg-jobs-query').value = cfg.dailyJobScout?.query || '';
  if (!$('#mcfg-jobs-loc').matches(':focus')) $('#mcfg-jobs-loc').value = cfg.dailyJobScout?.location || '';
  if (!$('#mcfg-jobs-pay').matches(':focus')) $('#mcfg-jobs-pay').value = cfg.dailyJobScout?.minPay || '';
  $('#mcfg-jobs-remote').checked = !!cfg.dailyJobScout?.remoteOnly;

  $('#money-actions').innerHTML = open.slice(0, 20).map((a) => `
    <div class="money-item">
      <div class="money-item-head">
        <strong>${esc(a.title)}</strong>
        <span class="muted small">${a.estDollars > 0 ? `+$${Number(a.estDollars).toFixed(2)}` : ''} · ${esc(a.kind)}</span>
      </div>
      ${a.detail ? `<p class="small muted">${esc(a.detail)}</p>` : ''}
      ${a.draft ? `<pre class="money-draft small">${esc(a.draft)}</pre>` : ''}
      <div class="set-actions">
        ${a.url ? `<a class="btn ghost small" href="${esc(a.url)}" target="_blank" rel="noopener noreferrer">Open link</a>` : ''}
        ${a.draft ? `<button type="button" class="btn ghost small" data-mcopy="${esc(a.id)}">Copy script</button>` : ''}
        <button type="button" class="btn primary small" data-mdone="${esc(a.id)}" data-mest="${Number(a.estDollars) || 0}">Mark done</button>
        <button type="button" class="btn ghost small danger" data-mdismiss="${esc(a.id)}">Dismiss</button>
      </div>
    </div>`).join('') || '<div class="muted small">No open money actions yet. Turn on email watch or add a flip watch below.</div>';

  $('#money-watches').innerHTML = (msg.watches || []).map((w) => `
    <div class="settings-row">
      <span><strong>${esc(w.title || w.kind)}</strong> · ${w.best ? `$${Number(w.best.price).toFixed(2)}` : 'pending scan'}${w.flip ? ` · target +$${Number(w.flip.min_profit || 0).toFixed(0)} at $${Number(w.flip.sell_price || 0).toFixed(0)}` : ''}${w.expiresAt ? ` · ends ${esc(w.expiresAt)}` : ''}</span>
      <button type="button" class="btn ghost small danger" data-mwatch-rm="${esc(w.id)}">Stop</button>
    </div>`).join('') || '<div class="muted small">No active watches.</div>';

  $('#money-inventory').innerHTML = (msg.inventory || []).slice(0, 15).map((it) => `
    <div class="settings-row">
      <span><strong>${esc(it.title)}</strong> (${esc(it.status)}) · buy $${Number(it.buyPrice || 0).toFixed(2)}${it.status === 'sold' ? ` → sold $${Number(it.soldPrice || 0).toFixed(2)} (net $${Number(it.netProfit || 0).toFixed(2)})` : it.estSellPrice ? ` → est. $${Number(it.estSellPrice).toFixed(2)}` : ''}</span>
      ${it.status !== 'sold' ? `<button type="button" class="btn ghost small" data-mflip-draft="${esc(it.id)}">Draft listing</button><button type="button" class="btn primary small" data-mflip-sold="${esc(it.id)}" data-msell="${Number(it.estSellPrice) || Number(it.buyPrice) || 0}">Mark sold</button>` : ''}
      <button type="button" class="btn ghost small danger" data-mflip-rm="${esc(it.id)}">Remove</button>
    </div>`).join('') || '<div class="muted small">No inventory tracked yet.</div>';

  $('#money-ledger').innerHTML = (msg.ledger || []).slice(0, 15).map((e) => `
    <div class="settings-row">
      <span><strong>${e.kind === 'earned' ? 'Earned' : 'Saved'} $${Number(e.amount || 0).toFixed(2)}</strong> · ${esc(e.title)} <small class="muted">(${esc(String(e.at || '').slice(0, 10))})</small></span>
      <button type="button" class="btn ghost small danger" data-mledger-rm="${esc(e.id)}">Delete</button>
    </div>`).join('') || '<div class="muted small">No ledger entries yet.</div>';
}

$('#money-btn').addEventListener('click', () => { send({ type: 'money_status' }); if (!$('#money-dialog').open) $('#money-dialog').showModal(); });
$('#money-close').addEventListener('click', () => $('#money-dialog').close());
$('#mcfg-post').addEventListener('change', (e) => send({ type: 'money_update_config', postPurchaseWatch: e.target.checked }));
$('#mcfg-creep').addEventListener('change', (e) => send({ type: 'money_update_config', billCreepAlerts: e.target.checked }));
$('#mcfg-staples-save').addEventListener('click', () => send({ type: 'money_update_config', weeklyStaples: { enabled: $('#mcfg-staples-on').checked, zip: $('#mcfg-staples-zip').value.trim(), items: $('#mcfg-staples-items').value } }));
$('#mcfg-staples-run').addEventListener('click', () => {
  send({ type: 'money_update_config', weeklyStaples: { enabled: $('#mcfg-staples-on').checked, zip: $('#mcfg-staples-zip').value.trim(), items: $('#mcfg-staples-items').value } });
  send({ type: 'money_run_staples' });
});
$('#mcfg-jobs-save').addEventListener('click', () => send({ type: 'money_update_config', dailyJobScout: { enabled: $('#mcfg-jobs-on').checked, query: $('#mcfg-jobs-query').value.trim(), location: $('#mcfg-jobs-loc').value.trim(), minPay: Number($('#mcfg-jobs-pay').value) || 0, remoteOnly: $('#mcfg-jobs-remote').checked } }));
$('#mcfg-jobs-run').addEventListener('click', () => {
  send({ type: 'money_update_config', dailyJobScout: { enabled: $('#mcfg-jobs-on').checked, query: $('#mcfg-jobs-query').value.trim(), location: $('#mcfg-jobs-loc').value.trim(), minPay: Number($('#mcfg-jobs-pay').value) || 0, remoteOnly: $('#mcfg-jobs-remote').checked } });
  send({ type: 'money_run_jobs' });
});
$('#mwatch-add').addEventListener('click', () => {
  const query = $('#mwatch-query').value.trim();
  if (!query) return toast('Enter an item name to watch.', 'error');
  send({ type: 'money_watch_add', kind: 'listing', query, city: $('#mwatch-city').value.trim(), source: $('#mwatch-source').value, platform: $('#mwatch-platform').value, sellPrice: Number($('#mwatch-sell').value) || 0, minProfit: Number($('#mwatch-profit').value) || 0, autoComps: $('#mwatch-autocomps').checked });
  $('#mwatch-query').value = '';
});
$('#mflip-add').addEventListener('click', () => {
  const title = $('#mflip-title').value.trim();
  const buyPrice = Number($('#mflip-buy').value);
  if (!title || !(buyPrice >= 0)) return toast('Enter item title and buy price.', 'error');
  send({ type: 'money_flip_add', title, buyPrice, estSellPrice: Number($('#mflip-sell').value) || 0, platform: $('#mflip-platform').value });
  $('#mflip-title').value = ''; $('#mflip-buy').value = ''; $('#mflip-sell').value = '';
});
$('#mledger-add').addEventListener('click', () => {
  const title = $('#mledger-title').value.trim();
  const amount = Number($('#mledger-amount').value);
  if (!title || !(amount > 0)) return toast('Enter a title and positive dollar amount.', 'error');
  send({ type: 'money_ledger_add', kind: $('#mledger-kind').value, category: 'manual', title, amount });
  $('#mledger-title').value = ''; $('#mledger-amount').value = '';
});
$('#money-actions').addEventListener('click', async (e) => {
  const copyBtn = e.target.closest('[data-mcopy]');
  if (copyBtn) {
    const txt = copyBtn.closest('.money-item')?.querySelector('.money-draft')?.textContent || '';
    if (txt && navigator.clipboard?.writeText) { await navigator.clipboard.writeText(txt).catch(() => {}); toast('Copied script.', 'info'); }
    return;
  }
  const doneBtn = e.target.closest('[data-mdone]');
  if (doneBtn) { send({ type: 'money_action_resolve', id: doneBtn.dataset.mdone, status: 'done', realizedDollars: Number(doneBtn.dataset.mest) || 0 }); return; }
  const disBtn = e.target.closest('[data-mdismiss]');
  if (disBtn) send({ type: 'money_action_resolve', id: disBtn.dataset.mdismiss, status: 'dismissed' });
});
$('#money-watches').addEventListener('click', (e) => {
  const id = e.target.closest('[data-mwatch-rm]')?.dataset.mwatchRm;
  if (id) send({ type: 'remove_watch', id });
});
$('#money-inventory').addEventListener('click', (e) => {
  const draftId = e.target.closest('[data-mflip-draft]')?.dataset.mflipDraft;
  if (draftId) { send({ type: 'money_flip_draft', id: draftId }); return; }
  const soldBtn = e.target.closest('[data-mflip-sold]');
  if (soldBtn) {
    const val = prompt('Final sold price ($):', soldBtn.dataset.msell || '');
    if (val !== null && Number(val) > 0) send({ type: 'money_flip_sold', id: soldBtn.dataset.mflipSold, soldPrice: Number(val) });
    return;
  }
  const rmId = e.target.closest('[data-mflip-rm]')?.dataset.mflipRm;
  if (rmId) send({ type: 'money_flip_remove', id: rmId });
});
$('#money-ledger').addEventListener('click', (e) => {
  const id = e.target.closest('[data-mledger-rm]')?.dataset.mledgerRm;
  if (id) send({ type: 'money_ledger_remove', id });
});