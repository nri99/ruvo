// Ruvo server: serves the UI and drives agents over a WebSocket.
// Binds to 127.0.0.1 only and rejects cross-origin WebSocket connections, because anything that
// can talk to this server can run commands on this machine.
import { localDay } from './localday.js';
import express from 'express';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
import { Agent, cleanAgentPatch } from './agent.js';
import { createCoderWsHandlers, expandUserPromptText, normalizePermissionMode } from './coderworkspace.js';
import { runBestOfAttempts } from './bestof.js';
import { deleteFact, loadFacts } from './facts.js';
import { loadRecords, nextDue, removeRecord } from './records.js';
import { loadTransactions } from './transactions.js';
import { connectEmail, disconnectEmail, emailStatus } from './email.js';
import { serverCodeHash } from './codehash.js';
import { checkInbox, loadWatchState, resetEmailWatch, setEmailWatch, startEmailWatcher } from './emailwatch.js';
import { addSubscription, pushDevices, pushPublicKey, removeSubscription, sendPush } from './push.js';
import { loadSchedules, pauseSchedule, removeSchedule, resolveScheduledRun, startScheduler, updateSchedule } from './schedules.js';
import { stripToolStatusComments } from './toolstatus.js';
import { resumable } from './resume.js';
import { browserOpenCommand, portFree } from './startupcheck.js';

const VERSION = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;

// Records for the Memory dialog, soonest due first (undated last).
const recordsForUi = () => loadRecords().map((r) => ({ ...r, next: nextDue(r) }))
  .sort((a, b) => (a.next || '9999').localeCompare(b.next || '9999') || a.title.localeCompare(b.title));
function transactionsInfo() {
  const list = loadTransactions();
  return list.length ? { count: list.length, from: list[0].date, to: list.at(-1).date, accounts: [...new Set(list.map((t) => t.account))] } : null;
}
import { accessTokenFrom, lastRefusal, verifyAccessToken } from './cfaccess.js';
import { AgentBrowser, agentBrowserSetting, closeAllBrowsers, closeIdleBrowsers, setAgentBrowserSetting, sharedBrowserInfo, showSharedWindow } from './browser.js';
import { addWatch, loadWatches, removeWatch, startWatcher } from './watches.js';
import { addFlipItem, addLedgerEntry, checkStaleInventory, draftResaleListing, getMoneyStatus, markFlipListed, markFlipSold, removeFlipItem, removeLedgerEntry, resolveMoneyAction, runEarlyBirdJobScout, runWeeklyStaplesDigest, scanUpcomingRenewals, updateMoneyConfig } from './moneyops.js';
import { killOrphanedServers, llamaServer } from './llamacpp.js';
import { gamingStatus, startGamingMode } from './gaming.js';
import { engineStatus, listModels, optionValues, setEngine, setOption, setSlots, setUnloadAfter, settings } from './llm.js';
import { OLLAMA_URL } from './ollama.js';
import { detectEnvironment } from './environment.js';
import { listPlaybooks, PERSONAL_PLAYBOOK_DIR, PLAYBOOK_DIR, playbookPath } from './knowledge.js';
import { isPersonal } from './scope.js';
import { deleteNote, listNotes, memoryDir, migrateOldMemory, readNote, setMemoryDir, writeNote } from './memory.js';
import { improveOnce, improverRunning, loadImprovements, loadReview, removeFromReview, setImproverEnabled, startImprover, undoImprovement } from './improver.js';
import { startSelfTest } from './selftest.js';
import { connectedSites, normalizeDomain, onSiteChange, recordConnectedSite, removeConnectedSite } from './sitehealth.js';
import { deleteLesson, listLessons, reviewLesson } from './lessons.js';
import { scheduleIndexing, indexStatus } from './fileindex.js';
import { deleteCustomTool, listCustomTools } from './customtools.js';
import { readRoute } from './experts.js';
import { roleList, ROLES } from './roles.js';
import { failed, log } from './log.js';
import { createTracer } from './trace.js';
import { renameRetry, renameRetrySync, saveErrorMessage } from './savefile.js';
import {
  checkPassword, createSession, endAllSessions, endSession, ensurePassword, INITIAL_PASSWORD_FILE,
  loginBlockedFor, recordFailure, sessionCookie, setPassword, tokenFromCookie, validSession,
} from './auth.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// Port: PORT env, else "port" in data/settings.json, else 4777. "proxyPorts" lists extra ports that
// requests may be addressed to when they arrive through a port forward (e.g. a netsh portproxy
// listening on 0.0.0.0:4777 and forwarding to this server on another port).
const PORT = Number(process.env.PORT) || Number(settings.port) || 4777;
const HOST_PORTS = [...new Set([PORT, ...(settings.proxyPorts || []).map(Number).filter(Boolean)])];
// A second start (start.bat twice, Ruvo already running at logon) stops here, before anything else starts: further
// down, startup ends leftover engines, which would end the running Ruvo's model.
function portInUse(port) {
  console.error(`\n  Port ${port} is already in use: Ruvo is probably running already (open http://localhost:${port}),\n  or another app has it. To use another port, set "port" in data/settings.json or the PORT variable.\n`);
  process.exit(1);
}
if (!(await portFree(PORT))) portInUse(PORT);
const DATA_DIR = path.join(ROOT, 'data');
const DATA_FILE = path.join(DATA_DIR, 'agents.json');
const WORKSPACES = process.env.AGENT_STUDIO_WORKSPACES || path.join(ROOT, 'workspaces');
// "publicHosts" lists domain names a reverse proxy serves the app under over HTTPS (e.g. example.org
// through Caddy). Everything else stays limited to localhost, which blocks DNS-rebinding attacks.
const PUBLIC_HOSTS = (settings.publicHosts || []).map((h) => String(h).toLowerCase().trim()).filter(Boolean);
const ALLOWED_ORIGINS = new Set([...HOST_PORTS.flatMap((p) => [`http://localhost:${p}`, `http://127.0.0.1:${p}`]), ...PUBLIC_HOSTS.map((h) => `https://${h}`)]);
const ALLOWED_HOSTS = new Set([...HOST_PORTS.flatMap((p) => [`localhost:${p}`, `127.0.0.1:${p}`]), ...PUBLIC_HOSTS]);

fs.mkdirSync(DATA_DIR, { recursive: true });
fs.mkdirSync(WORKSPACES, { recursive: true });
const newPassword = ensurePassword();
if (newPassword) console.log(`\n  A login password was created: ${newPassword}\n  (also saved in ${INITIAL_PASSWORD_FILE})\n`);

// ---- hub: agents, persistence, broadcast -----------------------------------

const clients = new Set();
const agents = new Map();
let saveTimer = null;

// Easier bug-finding (2026-11-20): every task gets a trace file (trace.js) and every error the user is shown goes into
// data/logs/events.jsonl (log.js). Both read with the task_trace tool.
const tracer = createTracer({ getAgent: (id) => agents.get(id), log });
// One improvement-queue entry (feedback.js) with what's needed to find the cause: the request, the answer's start, the
// task's trace.
async function recordFeedback(a, eventId, kind, note, extra = null) {
  const { addFeedback } = await import('./feedback.js');
  const { traceFor } = await import('./trace.js');
  const ev = eventId ? a.events.find((e) => e.id === eventId) : null;
  const idx = ev ? a.events.indexOf(ev) : a.events.length;
  const request = [...a.events.slice(0, idx)].reverse().find((e) => e.type === 'user')?.content || '';
  let trace = '';
  try { trace = traceFor(a.id, ev?.ts || Date.now())?.id || ''; } catch { /* a task without a trace yet */ }
  return addFeedback({ kind, note, agentId: a.id, agentName: a.name, model: a.model, eventId, request, answer: ev?.content || '', trace, extra });
}
process.on('uncaughtExceptionMonitor', (e, origin) => log.error('crash', `${origin}: ${e?.stack || e}`));
// A promise nobody waited on that failed is logged, and the server keeps running: by default Node ends the process,
// which stops every agent's task, and started with start.sh or start.bat nothing brings it back (one Stop during an
// expert plan did this, 2026-12-02).
process.on('unhandledRejection', (e) => {
  log.error('unhandled', String(e?.stack || e));
  console.error(`Unhandled error (Ruvo kept running): ${e?.message || e}`);
});
// Compare on another model: comparison agent id -> { aId, aEventId, bId, request, startedAt } (see compare_run).
const compares = new Map();
async function finishCompare(bId) {
  const pair = compares.get(bId);
  const a = pair && agents.get(pair.aId), b = agents.get(bId);
  if (!a || !b) return;
  const t = await import('./trace.js');
  const cost = await import('./cost.js');
  const side = (agent, ev, at) => {
    const tr = t.traceFor(agent.id, at);
    const c = tr ? cost.taskCost(tr) : null;
    return { agentId: agent.id, name: agent.name, model: agent.model, answer: ev?.content || '', seconds: tr?.seconds ?? null, cost: c ? cost.costText(c) : '' };
  };
  const aEv = a.events.find((e) => e.id === pair.aEventId);
  const bEv = [...b.events].reverse().find((e) => (e.type === 'assistant' && e.content?.trim()) || e.type === 'error');
  hub.broadcast({ type: 'compare_ready', pairId: bId, request: pair.request, a: side(a, aEv, aEv?.ts), b: side(b, bEv, bEv?.ts || Date.now()) });
}
const SCOPED_WS_TYPES = new Set(['event_delta', 'screenshot']);
const hub = {
  broadcast(msg) {
    tracer.observe(msg);
    if (msg.type === 'agent_summary' && compares.has(msg.agent?.id) && /^(idle|error)$/.test(msg.agent.status)) setTimeout(() => finishCompare(msg.agent.id).catch((e) => log.error('compare', e.message)), 200);
    if (msg.type === 'toast' && msg.level === 'error') log.error('toast', msg.message);
    const scoped = !!(msg.agentId && SCOPED_WS_TYPES.has(msg.type));
    const data = JSON.stringify(msg);
    for (const ws of clients) {
      if (ws.readyState !== ws.OPEN) continue;
      if (scoped && ws.selectedAgentId && ws.selectedAgentId !== msg.agentId) continue;
      ws.send(data);
    }
  },
  save() {
    if (hub.shuttingDown) return;
    saveTimer ??= setTimeout(saveAsync, 1000);
  },
};

let saveWarned = 0;
let saveInFlight = false;
let savePending = false;
function reportSaveError(e) {
  console.error(`Could not save agents: ${e.message}`);
  if (Date.now() - saveWarned > 10 * 60 * 1000) {
    saveWarned = Date.now();
    hub.broadcast({ type: 'toast', level: 'error', message: saveErrorMessage(e) });
  }
}
async function saveAsync() {
  clearTimeout(saveTimer);
  saveTimer = null;
  if (hub.shuttingDown) return;
  if (saveInFlight) { savePending = true; return; }
  saveInFlight = true;
  try {
    do {
      savePending = false;
      const data = JSON.stringify([...agents.values()].map((a) => a.serialize()));
      try {
        await fs.promises.writeFile(`${DATA_FILE}.tmp`, data);
        if (hub.shuttingDown) {
          await fs.promises.rm(`${DATA_FILE}.tmp`, { force: true }).catch(() => { /* cleanup only */ });
          break;
        }
        await renameRetry(`${DATA_FILE}.tmp`, DATA_FILE);
      } catch (e) {
        // A full disk (C: had under 2% free) used to throw here and crash the server on every save. The
        // last good file stays in place; keep running, retry on the next change, and tell the user.
        await fs.promises.rm(`${DATA_FILE}.tmp`, { force: true }).catch(() => { /* cleanup only */ });
        reportSaveError(e);
      }
    } while (savePending && !hub.shuttingDown);
  } finally {
    saveInFlight = false;
  }
}
function saveNowSync() {
  clearTimeout(saveTimer);
  saveTimer = null;
  const data = JSON.stringify([...agents.values()].map((a) => a.serialize()));
  try {
    fs.writeFileSync(`${DATA_FILE}.shutdown.tmp`, data);
    renameRetrySync(`${DATA_FILE}.shutdown.tmp`, DATA_FILE);
  } catch (e) {
    try { fs.rmSync(`${DATA_FILE}.shutdown.tmp`, { force: true }); } catch { /* nothing to clean up */ }
    reportSaveError(e);
  }
}

{
  // Old lesson, practice and ask.mjs agents move to data/agents-archive.jsonl first (archive.js): kept, out of the
  // file the server rewrites on every change. The archive is written before agents.json shrinks, so nothing is lost.
  // A file that couldn't be fully loaded is copied aside before the next save can overwrite it (loadAgents).
  const { loadAgents } = await import('./archive.js');
  const loaded = loadAgents(DATA_FILE, (d) => new Agent(hub, d), { archiveFile: path.join(DATA_DIR, 'agents-archive.jsonl') });
  for (const a of loaded.agents) agents.set(a.id, a);
  if (loaded.archived) {
    console.log(`  Archived ${loaded.archived} old test-run agents to data/agents-archive.jsonl.`);
    setTimeout(() => hub.save(), 0); // rewrite agents.json without them
  }
  if (loaded.problem) log.error('startup:agents', `Saved agents: ${loaded.problem}.${loaded.copy ? ` The file was copied to ${loaded.copy}, so nothing in it is lost.` : ''}`);
}

function slug(s) {
  return String(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'agent';
}

function createAgent({ name, model, workspace, role, think, effort, vision, autoApprove, permissionMode, numCtx, parentId, sandbox, testRun, pinModel, autoVerify }) {
  if (!model) throw new Error('Pick a model first.');
  name = String(name || '').trim() || `Agent ${agents.size + 1}`;
  const validRole = ROLES[role] ? role : 'general';
  let ws = String(workspace || '').trim();
  if (!ws) {
    ws = path.join(WORKSPACES, slug(name));
    for (let i = 2; fs.existsSync(ws) && [...agents.values()].some((a) => a.workspace === ws); i++) ws = path.join(WORKSPACES, `${slug(name)}-${i}`);
  }
  ws = path.resolve(ws);
  fs.mkdirSync(ws, { recursive: true });
  const resolvedMode = permissionMode
    ? normalizePermissionMode(permissionMode, autoApprove ? 'auto' : 'ask')
    : (autoApprove ? 'auto' : (validRole === 'coder' && !parentId ? 'ask' : 'accept-edits'));
  const agent = new Agent(hub, {
    name, model, workspace: ws, autoApprove: autoApprove || resolvedMode === 'auto', permissionMode: resolvedMode,
    role: validRole,
    think: ['auto', 'on', 'off'].includes(think) ? think : 'auto',
    effort: cleanAgentPatch({ effort }).effort, // thinking level kept from creation (2026-11-23: it was dropped)
    vision: typeof vision === 'boolean' ? vision : undefined, // undefined: the role's default
    parentId: parentId || null,
    sandbox: !!sandbox,
    testRun: !!testRun,
    pinModel: !!pinModel,
    autoVerify: typeof autoVerify === 'boolean' ? autoVerify : undefined,
    numCtx: Number(numCtx) || 0,
  });
  agents.set(agent.id, agent);
  hub.save();
  return agent;
}

// Lets an agent create helper agents (delegate tool); they show up in the sidebar like any other.
hub.createAgent = (opts) => {
  const a = createAgent(opts);
  hub.broadcast({ type: 'agent_summary', agent: a.summary() });
  return a;
};

// Notifications (push.js): hub.push reaches subscribed phones and desktops even when no Ruvo
// page is open (the service worker skips it when a page is in front, which shows its own). hub.notify
// is for alerts: a toast in open pages plus a push.
hub.push = (msg) => { sendPush(msg).catch((e) => console.error(`Push failed: ${e.message}`)); };
hub.notify = (msg) => {
  hub.broadcast({ type: 'alert', ...msg });
  hub.push(msg);
};

// ---- HTTP ------------------------------------------------------------------

const app = express();
app.disable('x-powered-by');
// Block DNS-rebinding and cross-origin state-changing requests.
app.use((req, res, next) => (ALLOWED_HOSTS.has(req.headers.host) ? next() : res.status(403).send('Forbidden host')));
app.use((req, res, next) => (/^(GET|HEAD|OPTIONS)$/i.test(req.method) || !req.headers.origin || ALLOWED_ORIGINS.has(req.headers.origin) ? next() : res.status(403).send('Forbidden origin')));

// ---- login (everything below requires a session) ----
const CSP = "default-src 'self'; script-src 'self' https://cdn.plaid.com; style-src 'self' 'unsafe-inline' https://cdn.plaid.com; img-src 'self' data: blob: https://*.plaid.com; connect-src 'self' ws: wss: https://*.plaid.com; frame-src https://cdn.plaid.com https://*.plaid.com; object-src 'none'; base-uri 'self'; frame-ancestors 'none'";
app.use((req, res, next) => {
  res.set('X-Frame-Options', 'DENY');
  res.set('X-Content-Type-Options', 'nosniff');
  res.set('Referrer-Policy', 'no-referrer');
  res.set('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=(), usb=()');
  res.set('Cross-Origin-Opener-Policy', 'same-origin-allow-popups');
  res.set('Content-Security-Policy', CSP);
  if (req.secure || req.headers['x-forwarded-proto'] === 'https') res.set('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  next();
});
// Signed in through Cloudflare Access (see cfaccess.js): only for requests addressed to a public host
// (example.org) and only with a valid Access token for an allowed email. Starts a normal session.
// The VPS's Caddy forwards with Host "localhost:4777" and the real name in X-Forwarded-Host, so both
// count; the host only decides whether to look for a token, the signed token is what grants access.
async function accessSignIn(req, res) {
  const cfg = settings.cloudflareAccess;
  const hosts = [req.headers.host, req.headers['x-forwarded-host']].map((h) => String(h || '').toLowerCase().split(',')[0].trim());
  if (!cfg || !hosts.some((h) => PUBLIC_HOSTS.includes(h))) return false;
  const email = await verifyAccessToken(accessTokenFrom(req), cfg).catch(() => null);
  if (!email) {
    // Logged at most every 30 s: why, plus the names (not values) of Cloudflare headers/cookies seen.
    if (Date.now() - (accessSignIn.loggedAt || 0) > 30000) {
      accessSignIn.loggedAt = Date.now();
      const cf = Object.keys(req.headers).filter((h) => /^cf-|cloudflare/i.test(h));
      const cookies = (req.headers.cookie || '').split(';').map((c) => c.split('=')[0].trim()).filter(Boolean);
      console.log(`  Cloudflare sign-in skipped for ${req.method} ${req.path}: ${lastRefusal} | cf headers: ${cf.join(', ') || 'none'} | cookies: ${cookies.join(', ') || 'none'}`);
    }
    return false;
  }
  res.set('Set-Cookie', sessionCookie(createSession()));
  return true;
}
app.get(['/login', '/login.html'], async (req, res) => {
  if (await accessSignIn(req, res)) return res.redirect('/');
  res.sendFile(path.join(ROOT, 'public', 'login.html'));
});
// The notification service worker, the web-app manifest and its icon hold nothing private, and
// browsers may fetch them without the session cookie.
for (const f of ['sw.js', 'manifest.webmanifest', 'icon.svg', 'theme.js', 'login.js']) app.get(`/${f}`, (_req, res) => res.sendFile(path.join(ROOT, 'public', f)));
app.post('/api/login', express.json({ limit: '4kb' }), (req, res) => {
  const wait = loginBlockedFor();
  if (wait) return res.status(429).json({ error: `Too many failed attempts. Try again in ${wait} minute${wait > 1 ? 's' : ''}.` });
  if (!checkPassword(req.body?.password)) {
    recordFailure();
    return setTimeout(() => res.status(401).json({ error: 'Wrong password.' }), 600);
  }
  res.set('Set-Cookie', sessionCookie(createSession())).json({ ok: true });
});
app.use(async (req, res, next) => {
  if (validSession(tokenFromCookie(req.headers.cookie))) return next();
  if (await accessSignIn(req, res)) return next();
  if (req.method === 'GET' && (req.headers.accept || '').includes('text/html')) return res.redirect('/login');
  res.status(401).json({ error: 'Sign in required' });
});
app.get('/api/session', (_req, res) => res.json({ ok: true }));
// Whether a game is running (gaming.js); lesson runs wait while it is.
app.get('/api/gaming', (_req, res) => res.json(gamingStatus()));
app.post('/api/logout', (req, res) => {
  endSession(tokenFromCookie(req.headers.cookie));
  res.set('Set-Cookie', sessionCookie('', { clear: true })).json({ ok: true });
});
app.post('/api/password', express.json({ limit: '4kb' }), (req, res) => {
  const wait = loginBlockedFor();
  if (wait) return res.status(429).json({ error: `Too many failed attempts. Try again in ${wait} minute${wait > 1 ? 's' : ''}.` });
  const { current, next: pw } = req.body || {};
  if (!checkPassword(current)) {
    recordFailure();
    return res.status(401).json({ error: 'Current password is wrong.' });
  }
  try { setPassword(pw); } catch (e) { return res.status(400).json({ error: e.message }); }
  const token = tokenFromCookie(req.headers.cookie);
  endAllSessions(token); // sign out every other device
  for (const c of clients) if (!validSession(c.sessionToken)) c.close();
  fs.rmSync(INITIAL_PASSWORD_FILE, { force: true });
  res.json({ ok: true });
});

// The page asks for its stylesheet and script by version (style.css?v=<page files fingerprint>), so a
// browser or Cloudflare can never pair a new page with an old cached stylesheet (it once showed the
// hidden typing box as a visible one).
app.get(['/', '/index.html'], (_req, res) => {
  const html = fs.readFileSync(path.join(ROOT, 'public', 'index.html'), 'utf8')
    .replace('href="/style.css"', `href="/style.css?v=${UI_VERSION}"`)
    .replace('src="/app.js"', `src="/app.js?v=${UI_VERSION}"`);
  res.setHeader('Cache-Control', 'no-cache');
  res.type('html').send(html);
});
// no-cache: browsers (and Cloudflare) check for a newer copy every time, so an update shows on reload.
// Live expert use of the big MoE model (see experts.js; public/experts.html polls this).
app.get('/api/experts', (_req, res) => res.json(readRoute() || { off: true }));
app.use(express.static(path.join(ROOT, 'public'), { setHeaders: (res) => res.setHeader('Cache-Control', 'no-cache') }));
app.get('/vendor/marked.js', (_req, res) => res.sendFile(path.join(ROOT, 'node_modules/marked/lib/marked.esm.js')));
app.get('/vendor/purify.js', (_req, res) => res.sendFile(path.join(ROOT, 'node_modules/dompurify/dist/purify.es.mjs')));

const server = http.createServer(app);

// ---- WebSocket API ---------------------------------------------------------

const wss = new WebSocketServer({
  server,
  maxPayload: 10 * 1024 * 1024,
  perMessageDeflate: { threshold: 1024 },
  verifyClient: ({ origin, req }) => ALLOWED_ORIGINS.has(origin) && ALLOWED_HOSTS.has(req.headers.host)
    && validSession(tokenFromCookie(req.headers.cookie)),
});

async function modelsPayload(refresh = false) {
  try {
    return { ok: true, models: await listModels({ refresh }), engine: engineStatus() };
  } catch (e) {
    const error = settings.engine === 'ollama'
      ? `Can't reach Ollama at ${OLLAMA_URL} (${e.cause?.code || e.message}). Is it running?`
      : `Couldn't list models: ${e.message}`;
    return { ok: false, error, models: [], engine: engineStatus() };
  }
}

llamaServer.onStatus((server) => hub.broadcast({ type: 'engine', engine: { ...engineStatus(), server } }));

// A fingerprint of the app's page files: an open page that reconnects after an update sees a new one
// and reloads itself (an old page once kept typing unencrypted, which the server refuses).
// The server code this process started with (codehash.js): the release check compares it with the
// files on disk.
const SERVER_CODE = serverCodeHash();
const uiFingerprint = () => crypto.createHash('sha256')
  .update(['index.html', 'app.js', 'style.css', 'theme.js'].map((f) => { try { return fs.readFileSync(path.join(ROOT, 'public', f), 'utf8'); } catch { return ''; } }).join('\0'))
  .digest('hex').slice(0, 12);
let UI_VERSION = uiFingerprint();
// Page files changed while running (a UI fix): open pages are told, and reload themselves. Before, a
// page kept its old code until the user reloaded, and a fixed button "still didn't work" (2026-10-19).
let uiWatchTimer = null;
try {
  fs.watch(path.join(ROOT, 'public'), () => {
    clearTimeout(uiWatchTimer);
    uiWatchTimer = setTimeout(() => {
      const next = uiFingerprint();
      if (next === UI_VERSION) return;
      UI_VERSION = next;
      hub.broadcast({ type: 'ui_updated', uiVersion: next });
    }, 1500);
  });
} catch { /* no file watching: pages update at the next restart */ }

// "Take control" typing is encrypted in the browser with this key's public half (RSA-OAEP, made new
// at every start and never written to disk), so only this process can read it: not Cloudflare, which
// ends HTTPS for example.org, nor the VPS or anything else on the way.
const TYPING_KEY = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const TYPING_PUBLIC = TYPING_KEY.publicKey.export({ format: 'jwk' });
function decryptTyping(chunks) {
  if (!Array.isArray(chunks) || !chunks.length || chunks.length > 8) throw new Error('bad input');
  return chunks.map((c) => crypto.privateDecrypt({ key: TYPING_KEY.privateKey, padding: crypto.constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' }, Buffer.from(String(c), 'base64')).toString('utf8')).join('');
}
function decryptSecret(enc, label) {
  if (!enc) throw new Error(`This page is an old version of Ruvo: reload it, then save your ${label} again.`);
  try { return decryptTyping(enc); } catch { throw new Error(`Could not decrypt the ${label} (Ruvo restarted since this page loaded). Reload the page and try again.`); }
}

const coderHandlers = createCoderWsHandlers({
  agents,
  hub,
  createAgent,
  deleteAgent: (ws, msg) => handlers.delete_agent(ws, msg),
  runBestOfAttempts,
});

const handlers = {
  // Settings → Maintenance (maintenance.js): model scout, backup, versions, engine setup.
  async maintenance(ws, { action, version }) {
    const { runMaintenance } = await import('./maintenance.js');
    ws.send(JSON.stringify({ type: 'maintenance_result', action, running: true }));
    const r = await runMaintenance(action, { version });
    ws.send(JSON.stringify({ type: 'maintenance_result', action, ...r }));
  },
  async models(ws) {
    ws.send(JSON.stringify({ type: 'models', ...(await modelsPayload(true)) }));
  },
  set_slots(_ws, { slots }) {
    setSlots(slots);
    hub.broadcast({ type: 'engine', engine: engineStatus() });
  },
  set_option(_ws, { name, value }) {
    setOption(name, value);
    hub.broadcast({ type: 'options', options: optionValues() });
  },
  set_unload(_ws, { minutes }) {
    setUnloadAfter(minutes);
    hub.broadcast({ type: 'engine', engine: engineStatus() });
  },
  // Cloud models (cloud.js): only the owner's signed-in Settings screen reaches these; agents have no tool for them.
  async cloud_status(ws) {
    const c = await import('./cloud.js');
    const ks = await import('./keystore.js');
    const cfg = c.cloudConfig();
    const providers = Object.entries(cfg.providers).map(([id, p]) => ({ id, name: p.name || id, baseUrl: p.baseUrl || '', keyEnv: p.keyEnv || '', keySet: !!c.providerKey(id), keySaved: ks.hasKey(id), models: Array.isArray(p.models) ? p.models : [], consent: c.consents()[id] || null, keyUrl: c.PRESETS[id]?.keyUrl || '', termsUrl: c.PRESETS[id]?.termsUrl || '', privacyNote: c.PRESETS[id]?.privacyNote || '' }));
    const presets = Object.entries(c.PRESETS).filter(([id]) => !cfg.providers[id]).map(([id, p]) => ({ id, name: p.name, ...(p.needs ? { needs: p.needs } : {}) }));
    const chatgpt = (await import('./chatgpt.js')).status();
    const cost = await import('./cost.js');
    ws.send(JSON.stringify({ type: 'cloud_status', enabled: cfg.enabled, providers: providers.filter((p) => p.id !== 'chatgpt'), presets, chatgpt: { ...chatgpt, consent: c.consents().chatgpt || null }, prices: cost.cloudPrices(), spend: cost.monthSpend(), cap: cost.monthlyCap(), pricedModels: c.cloudModels().filter((m) => !/^cloud:chatgpt\//.test(m.name)).map((m) => ({ name: m.name, findable: !!c.PRESETS[c.parseCloudModel(m.name)?.provider]?.pricingUrl })) }));
  },
  // Sign in with ChatGPT (chatgpt.js): the owner signs in in the PC's browser; tokens never reach the page.
  async chatgpt_signin(ws, { openOnPc } = {}) {
    const g = await import('./chatgpt.js');
    const done = async (err) => {
      if (!err) await g.listModels().catch(failed('chatgpt:models'));
      hub.broadcast({ type: 'cloud_refresh', message: err ? err.message : 'Signed in with ChatGPT.' });
      hub.broadcast({ type: 'models', ...(await modelsPayload(true)) });
    };
    const { url } = await g.startSignIn({ onDone: done, openBrowser: openOnPc === true });
    ws.send(JSON.stringify({ type: 'chatgpt_signin_started', url }));
    await handlers.cloud_status(ws);
  },
  // The address the owner's browser was sent to after approving, pasted in Settings when that browser isn't on this PC.
  async chatgpt_finish(ws, { url } = {}) {
    const r = await (await import('./chatgpt.js')).finishSignIn(String(url || ''));
    if (!r.ok) ws.send(JSON.stringify({ type: 'toast', level: 'error', message: r.message }));
    await handlers.cloud_status(ws);
  },
  async chatgpt_signout(ws) {
    const g = await import('./chatgpt.js');
    const c = await import('./cloud.js');
    const r = await g.signOut();
    c.setConsent('chatgpt', false);
    ws.send(JSON.stringify({ type: 'toast', level: r.revoked || !r.hadSession ? 'info' : 'error', message: r.revoked || !r.hadSession ? 'Signed out of ChatGPT and revoked Ruvo\'s access.' : 'Signed out locally, but OpenAI did not confirm the revocation: disconnect Ruvo in ChatGPT Settings → Security and login.' }));
    await handlers.cloud_status(ws);
    hub.broadcast({ type: 'models', ...(await modelsPayload(true)) });
  },
  async chatgpt_models(ws) {
    const g = await import('./chatgpt.js');
    try { await g.listModels(); } catch (e) { ws.send(JSON.stringify({ type: 'toast', level: 'error', message: e.message })); }
    await handlers.cloud_status(ws);
    hub.broadcast({ type: 'models', ...(await modelsPayload(true)) });
  },
  async cloud_set_enabled(ws, { enabled }) {
    const c = await import('./cloud.js');
    c.setCloudEnabled(enabled === true);
    await handlers.cloud_status(ws);
    hub.broadcast({ type: 'models', ...(await modelsPayload(true)) });
  },
  async cloud_consent(ws, { provider, granted }) {
    const c = await import('./cloud.js');
    c.setConsent(String(provider || ''), granted === true);
    await handlers.cloud_status(ws);
    hub.broadcast({ type: 'models', ...(await modelsPayload(true)) });
  },
  // One-click providers (cloud.js PRESETS, e.g. Google AI Studio) and reading a provider's models (after permission).
  async cloud_add_preset(ws, { id, accountId }) {
    const c = await import('./cloud.js');
    c.addPreset(String(id || ''), { accountId });
    await handlers.cloud_status(ws);
    hub.broadcast({ type: 'models', ...(await modelsPayload(true)) });
  },
  async cloud_refresh_models(ws, { id }) {
    const c = await import('./cloud.js');
    try {
      const models = await c.refreshProviderModels(String(id || ''));
      checkBilling().catch((e) => log.warn('cloud:billing-check', e.message)); // tags for the new models
      ws.send(JSON.stringify({ type: 'toast', level: 'info', message: `Found ${models.length} models: ${models.slice(0, 4).join(', ')}${models.length > 4 ? '…' : ''}` }));
    } catch (e) { ws.send(JSON.stringify({ type: 'toast', level: 'error', message: e.message })); }
    await handlers.cloud_status(ws);
    hub.broadcast({ type: 'models', ...(await modelsPayload(true)) });
  },
  // A pasted API key (keystore.js): encrypted on this PC, never sent back to any page. Errors never repeat it.
  // Finances (finance.js): seen only by local models; Plaid only with the owner's keys and permission, set here.
  async finance_status(ws) {
    const fin = await import('./finance.js');
    ws.send(JSON.stringify({ type: 'finance_status', ...fin.financeStatus() }));
  },
  async finance_import(ws, { name, text }) {
    const { importFile } = await import('./transactions.js');
    const body = String(text || '');
    if (!body || body.length > 8e6) throw new Error('Pick a CSV, OFX or QFX statement file (up to 8 MB).');
    const ext = (String(name || '').match(/\.(csv|ofx|qfx)$/i)?.[1] || 'csv').toLowerCase();
    const tmp = path.join(os.tmpdir(), `statement-${Date.now()}.${ext}`);
    fs.writeFileSync(tmp, body);
    try {
      const r = importFile(tmp, String(name || '').replace(/\.\w+$/, ''));
      ws.send(JSON.stringify({ type: 'toast', level: 'info', message: `Imported ${r.found} transactions (${r.from} to ${r.to}): ${r.added} new.` }));
    } finally { fs.rmSync(tmp, { force: true }); }
    await handlers.finance_status(ws);
  },
  async finance_save_plaid(ws, { clientIdEnc, secretEnc, env }) {
    const clientId = decryptSecret(clientIdEnc, 'Plaid client ID');
    const secret = decryptSecret(secretEnc, 'Plaid secret');
    (await import('./finance.js')).setPlaidKeys({ clientId, secret, env });
    await handlers.finance_status(ws);
  },
  async finance_consent(ws, { granted }) {
    (await import('./finance.js')).setPlaidConsent(granted);
    await handlers.finance_status(ws);
  },
  async finance_link_token(ws) {
    ws.send(JSON.stringify({ type: 'finance_link_token', token: await (await import('./finance.js')).linkToken() }));
  },
  async finance_link_done(ws, { publicTokenEnc, institution }) {
    const publicToken = decryptSecret(publicTokenEnc, 'Plaid bank token');
    const added = await (await import('./finance.js')).finishLink(publicToken, institution);
    ws.send(JSON.stringify({ type: 'toast', level: 'info', message: `Bank linked: ${added} transactions saved on this PC.` }));
    await handlers.finance_status(ws);
  },
  async finance_sync(ws) {
    const added = await (await import('./finance.js')).sync();
    ws.send(JSON.stringify({ type: 'toast', level: 'info', message: `Synced: ${added} new transactions.` }));
    await handlers.finance_status(ws);
  },
  async finance_unlink(ws, { id }) {
    await (await import('./finance.js')).unlink(String(id || ''));
    await handlers.finance_status(ws);
  },
  async finance_forget_keys(ws) {
    (await import('./finance.js')).forgetPlaidKeys();
    await handlers.finance_status(ws);
  },
  async cloud_save_key(ws, { id, enc }) {
    const ks = await import('./keystore.js');
    const c = await import('./cloud.js');
    if (!c.cloudConfig().providers[String(id || '')]) throw new Error('Add the provider first.');
    const key = decryptSecret(enc, 'API key');
    ks.saveKey(String(id), key);
    ws.send(JSON.stringify({ type: 'toast', level: 'info', message: 'Key saved, encrypted on this PC. Ruvo never shows it again.' }));
    await handlers.cloud_status(ws);
    hub.broadcast({ type: 'models', ...(await modelsPayload(true)) });
  },
  async cloud_delete_key(ws, { id }) {
    const ks = await import('./keystore.js');
    ks.deleteKey(String(id || ''));
    await handlers.cloud_status(ws);
    hub.broadcast({ type: 'models', ...(await modelsPayload(true)) });
  },
  async cloud_set_provider(ws, { id, name, baseUrl, keyEnv, models, remove, enc, key }) {
    const c = await import('./cloud.js');
    const ks = await import('./keystore.js');
    let secret = '';
    if (!remove && (enc || key)) {
      secret = decryptSecret(enc, 'API key');
      ks.checkKey(secret); // a bad paste fails before anything is saved
    }
    c.setProvider(String(id || ''), { name, baseUrl, keyEnv, models, remove: remove === true });
    if (remove) ks.deleteKey(String(id || '')); // removing a provider deletes its saved key too
    else if (secret) ks.saveKey(String(id), secret);
    await handlers.cloud_status(ws);
    hub.broadcast({ type: 'models', ...(await modelsPayload(true)) });
  },
  // MCP (mcp.js): only the owner's signed-in Settings screen reaches these; agents can't change MCP settings.
  async mcp_status(ws) {
    const m = await import('./mcp.js');
    const c = m.mcpConfig();
    const servers = Object.entries(c.servers).map(([id, x]) => ({ id, name: x.name || id, command: x.command, args: x.args || [], env: x.env || [], allowed: !!x.allowed, allowedAt: x.allowedAt || null, autoApprove: !!x.autoApprove }));
    const toolScript = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts', 'tool.mjs');
    const connectors = (await import('./connectors.js')).catalog(c.servers);
    ws.send(JSON.stringify({ type: 'mcp_status', serve: c.serve, exposable: m.EXPOSABLE, servers, connectors, connect: `claude mcp add agent-studio -- node "${toolScript}" --mcp` }));
  },
  // Connectors (connectors.js): a ready-made MCP server, added NOT allowed; the owner allows it like any server.
  async connector_add(ws, { id, url }) {
    const m = await import('./mcp.js');
    const cfg = (await import('./connectors.js')).connectorServer(String(id || ''), { url });
    m.setServer(cfg.id, { name: cfg.name, command: cfg.command, args: cfg.args, env: cfg.env });
    await handlers.mcp_status(ws);
  },
  async mcp_serve(ws, { enabled, tools }) {
    const m = await import('./mcp.js');
    m.setServe({ enabled: enabled === undefined ? undefined : enabled === true, tools: Array.isArray(tools) ? tools.map(String) : undefined });
    await handlers.mcp_status(ws);
  },
  async mcp_server(ws, { id, name, command, args, env, allowed, autoApprove, remove }) {
    const m = await import('./mcp.js');
    m.setServer(String(id || ''), { name, command, args, env, allowed: allowed === undefined ? undefined : allowed === true, autoApprove: autoApprove === undefined ? undefined : autoApprove === true, remove: remove === true });
    await handlers.mcp_status(ws);
  },
  async set_engine(_ws, { engine }) {
    setEngine(engine);
    hub.broadcast({ type: 'models', ...(await modelsPayload(true)) });
    for (const a of agents.values()) a.refreshCaps();
  },
  get_agent(ws, { id }) {
    const a = agents.get(id);
    if (ws) ws.selectedAgentId = id || null;
    if (a) ws.send(JSON.stringify({ type: 'agent_full', agent: a.full() }));
  },
  create_agent(ws, msg) {
    const a = createAgent(msg);
    if (ws) ws.selectedAgentId = a.id;
    hub.broadcast({ type: 'agent_summary', agent: a.summary() });
    ws.send(JSON.stringify({ type: 'agent_created', id: a.id, name: a.name, model: a.model, permissionMode: a.permissionMode }));
    if (msg.task) a.send(expandUserPromptText(msg.task, a));
  },
  send(ws, { id, text }) {
    if (ws && id && !ws.selectedAgentId) ws.selectedAgentId = id;
    const a = agents.get(id);
    if (a) a.send(expandUserPromptText(text, a));
  },
  async compact_agent(ws, { id, focus }) {
    await coderHandlers.compact_agent(ws, { id, focus });
  },
  coder_init_ruvo_md(ws, { id, workspace, force }) {
    coderHandlers.coder_init_ruvo_md(ws, { id, workspace, force });
  },
  coder_commands(ws, { id, workspace }) {
    coderHandlers.coder_commands(ws, { id, workspace });
  },
  coder_files(ws, { id, workspace, query }) {
    coderHandlers.coder_files(ws, { id, workspace, query });
  },
  coder_checkpoint(ws, { id, label }) {
    coderHandlers.coder_checkpoint(ws, { id, label });
  },
  coder_checkpoints(ws, { id }) {
    coderHandlers.coder_checkpoints(ws, { id });
  },
  coder_rewind(ws, { id, targetId }) {
    coderHandlers.coder_rewind(ws, { id, targetId });
  },
  coder_latest_session(ws, { workspace }) {
    coderHandlers.coder_latest_session(ws, { workspace });
  },
  async coder_bestof(ws, { id, prompt, count }) {
    await coderHandlers.coder_bestof(ws, { id, prompt, count });
  },
  stop(ws, { id }) {
    const agent=agents.get(id);
    if(agent)ws.send(JSON.stringify({type:'agent_stop_checked',agentId:id,answer:agent.stop()||''}));
  },
  finish(_ws, { id }) {
    agents.get(id)?.finishNow();
  },
  approve(_ws, { id, eventId, decision, note }) {
    if (!['approve', 'deny', 'always'].includes(decision)) return;
    agents.get(id)?.resolveApproval(eventId, decision, note);
  },
  update_agent(_ws, { id, patch = {} }) {
    agents.get(id)?.update(cleanAgentPatch(patch)); // agent.js: only known settings, checked (tested by thinking-level-test)
  },
  async get_memory(ws) {
    migrateOldMemory();
    ws.send(JSON.stringify({ type: 'memory', notes: listNotes().map((n) => n.name), note: 'About me', text: readNote('About me'), memoryDir: memoryDir(), playbooks: await listPlaybooks(), playbookDir: PLAYBOOK_DIR, lessons: await listLessons(), facts: loadFacts(), watches: loadWatches(), records: recordsForUi(), transactions: transactionsInfo(), schedules: loadSchedules(), improvements: improverUi(), pushDevices: pushDevices().length, tools: listCustomTools().map(({ code, ...t }) => t), index: indexStatus() }));
  },
  // Memory notes (memory.js): open, save, create and delete one note; change the folder.
  memory_note(ws, { name }) {
    ws.send(JSON.stringify({ type: 'memory_note', note: String(name), text: readNote(String(name)), notes: listNotes().map((n) => n.name) }));
  },
  async save_memory(ws, { name, text }) {
    writeNote(String(name || 'About me'), String(text ?? ''));
    ws.send(JSON.stringify({ type: 'memory_note', note: String(name || 'About me'), text: readNote(String(name || 'About me')), notes: listNotes().map((n) => n.name) }));
    ws.send(JSON.stringify({ type: 'toast', level: 'info', message: 'Memory note saved. Agents use it from their next task.' }));
  },
  // Self-improvement (improver.js): run now, turn the nightly run on/off, undo a kept change.
  improve_now(ws) {
    improveOnce(improverOpts).then((made) => hub.broadcast({ type: 'improvements', improvements: improverUi(), done: made.length })).catch((e) => ws.send(JSON.stringify({ type: 'toast', level: 'error', message: e.message })));
    ws.send(JSON.stringify({ type: 'toast', level: 'info', message: 'Improvement run started: it re-runs tasks that went wrong as practice runs, so it takes a few minutes per task.' }));
  },
  improver_enabled(ws, { enabled }) {
    setImproverEnabled(enabled);
    ws.send(JSON.stringify({ type: 'improvements', improvements: improverUi() }));
  },
  async improvement_undo(ws, { id }) {
    await undoImprovement(String(id));
    ws.send(JSON.stringify({ type: 'improvements', improvements: improverUi() }));
  },
  // Review (scripts/review.mjs): candidate lessons and queued playbook changes, approved (optionally
  // corrected) or rejected. Nothing in the queue is used until approved.
  async review_list(ws) {
    const lessons = (await listLessons()).filter((l) => l.status === 'candidate');
    ws.send(JSON.stringify({ type: 'review', lessons, queue: loadReview() }));
  },
  async review_decide(ws, { kind, id, decision, text }) {
    try {
      if (kind === 'lesson') await reviewLesson(String(id), decision === 'approve' ? 'approve' : 'reject', text);
      else {
        const item = loadReview().find((x) => x.id === id);
        if (!item) throw new Error(`No queued item ${id}`);
        if (decision === 'approve' && item.type === 'recipe') {
          // A learned site recipe joins the shipped recipes (knowledge/site-recipes.json), checked weekly.
          const file = path.join(ROOT, 'knowledge', 'site-recipes.json');
          const list = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : [];
          list.push({ id: item.id, kind: item.kind, host: item.host, site: item.site, template: item.template, text: String(text || item.text).trim(), added: new Date().toISOString().slice(0, 10), checked: item.check?.at || null });
          fs.writeFileSync(file, `${JSON.stringify(list, null, 1)}
`);
        } else if (decision === 'approve') {
          const file = await playbookPath(item.name) || path.join(isPersonal(text || item.text) ? PERSONAL_PLAYBOOK_DIR : PLAYBOOK_DIR, `${item.name}.md`);
          fs.mkdirSync(path.dirname(file), { recursive: true });
          const body = String(text || item.text).trim();
          const prev = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null;
          fs.writeFileSync(file, prev ? `${prev.trimEnd()}\n\n## Learned ${new Date().toISOString().slice(0, 10)} (reviewed)\n${body.split('\n').filter((l) => !/^#\s|^when:/i.test(l.trim())).join('\n').trim()}\n` : `${body}\n\n<!-- proposed by the improver, reviewed ${new Date().toISOString().slice(0, 10)} -->\n`);
        }
        removeFromReview(id);
      }
      ws.send(JSON.stringify({ type: 'review_done', kind, id, decision }));
    } catch (e) { ws.send(JSON.stringify({ type: 'review_done', kind, id, error: e.message })); }
  },
  delete_memory_note(ws, { name }) {
    if (String(name) !== 'About me') deleteNote(String(name));
    ws.send(JSON.stringify({ type: 'memory_note', note: 'About me', text: readNote('About me'), notes: listNotes().map((n) => n.name) }));
  },
  set_memory_dir(ws, { dir }) {
    try {
      const r = setMemoryDir(dir);
      ws.send(JSON.stringify({ type: 'memory_dir', dir: r.dir }));
      ws.send(JSON.stringify({ type: 'toast', level: 'info', message: `Memory is now in ${r.dir} (${r.notes} notes${r.copied ? `, ${r.copied} copied from the old folder, which was left as it was` : ''}).` }));
    } catch (e) {
      ws.send(JSON.stringify({ type: 'toast', level: 'error', message: e.message }));
    }
  },
  get_memory_dir(ws) {
    ws.send(JSON.stringify({ type: 'memory_dir', dir: memoryDir() }));
  },
  remove_watch(ws, { id }) {
    removeWatch(String(id));
    ws.send(JSON.stringify({ type: 'watches', watches: loadWatches() }));
    ws.send(JSON.stringify({ type: 'money_status', ...getMoneyStatus(), watches: loadWatches() }));
  },
  money_status(ws) {
    ws.send(JSON.stringify({ type: 'money_status', ...getMoneyStatus(), watches: loadWatches() }));
  },
  money_update_config(_ws, msg) {
    updateMoneyConfig(msg.patch || msg);
    hub.broadcast({ type: 'money_status', ...getMoneyStatus(), watches: loadWatches() });
  },
  money_action_resolve(_ws, { id, status, realizedDollars, note }) {
    resolveMoneyAction(String(id), { status, realizedDollars, note });
    hub.broadcast({ type: 'money_status', ...getMoneyStatus(), watches: loadWatches() });
  },
  money_ledger_add(_ws, { kind, category, title, amount, note }) {
    addLedgerEntry({ kind, category, title, amount, note });
    hub.broadcast({ type: 'money_status', ...getMoneyStatus(), watches: loadWatches() });
  },
  money_ledger_remove(_ws, { id }) {
    removeLedgerEntry(String(id));
    hub.broadcast({ type: 'money_status', ...getMoneyStatus(), watches: loadWatches() });
  },
  money_flip_add(_ws, { title, buyPrice, buyTax, buyShip, estSellPrice, platform }) {
    addFlipItem({ title, buyPrice, buyTax, buyShip, estSellPrice, platform });
    hub.broadcast({ type: 'money_status', ...getMoneyStatus(), watches: loadWatches() });
  },
  money_flip_list(_ws, { id, listingPrice, platform, listingUrl }) {
    markFlipListed(String(id), { listingPrice, platform, listingUrl });
    hub.broadcast({ type: 'money_status', ...getMoneyStatus(), watches: loadWatches() });
  },
  money_flip_sold(_ws, { id, soldPrice, fees, sellShip }) {
    markFlipSold(String(id), { soldPrice, fees, sellShip });
    hub.broadcast({ type: 'money_status', ...getMoneyStatus(), watches: loadWatches() });
  },
  money_flip_remove(_ws, { id }) {
    removeFlipItem(String(id));
    hub.broadcast({ type: 'money_status', ...getMoneyStatus(), watches: loadWatches() });
  },
  money_flip_draft(ws, { id }) {
    const it = getMoneyStatus().inventory.find((x) => x.id === String(id));
    if (!it) return;
    ws.send(JSON.stringify({ type: 'money_flip_draft', id: it.id, draft: draftResaleListing(it) }));
  },
  money_watch_add(_ws, msg) {
    const kind = msg.kind === 'product' ? 'product' : 'listing';
    const query = String(msg.query || '').trim();
    if (!query) throw new Error('Watch needs an item query.');
    const args = kind === 'listing'
      ? { query, source: String(msg.source || 'both').toLowerCase(), ...(msg.city ? { city: String(msg.city).trim() } : {}), ...(Number(msg.maxPrice) > 0 ? { max_price: Number(msg.maxPrice) } : {}) }
      : { query };
    const flip = Number(msg.sellPrice) > 0
      ? { sell_price: Number(msg.sellPrice), min_profit: Math.max(0, Number(msg.minProfit) || 0), platform: msg.platform || 'ebay', buy_tax_percent: Number(msg.buyTaxPct) || 0, sell_shipping: Number(msg.sellShip) || 0 }
      : null;
    addWatch({ agentId: 'money-ui', kind, args, everyHours: Number(msg.everyHours) || (kind === 'listing' ? 0.5 : 12), below: Number(msg.below) > 0 ? Number(msg.below) : null, flip, best: null, autoComps: !!msg.autoComps });
    hub.broadcast({ type: 'money_status', ...getMoneyStatus(), watches: loadWatches() });
  },
  async money_run_staples(ws) {
    const { summary } = await runWeeklyStaplesDigest(watcherBrowser, getMoneyStatus().config);
    hub.broadcast({ type: 'money_status', ...getMoneyStatus(), watches: loadWatches() });
    ws.send(JSON.stringify({ type: 'toast', level: 'info', message: summary ? 'Weekly staples & gas digest added to Action Queue.' : 'Staples scan finished with no local ad matches.' }));
  },
  async money_run_jobs(ws) {
    const res = await runEarlyBirdJobScout(getMoneyStatus().config);
    hub.broadcast({ type: 'money_status', ...getMoneyStatus(), watches: loadWatches() });
    ws.send(JSON.stringify({ type: 'toast', level: 'info', message: `Job Scout: ${res.added} new lead(s) queued (${res.found} matching fresh roles scanned).` }));
  },
  // Phone/desktop notifications: the page subscribes with the browser's push service (push.js).
  push_subscribe(ws, { sub, device }) {
    const n = addSubscription(sub, device);
    ws.send(JSON.stringify({ type: 'push_status', subscribed: true, devices: n }));
  },
  push_unsubscribe(ws, { endpoint }) {
    removeSubscription(String(endpoint || ''));
    ws.send(JSON.stringify({ type: 'push_status', subscribed: false, devices: pushDevices().length }));
  },
  async push_test(ws, { endpoint }) {
    const sent = await sendPush({ title: 'Ruvo', body: 'Notifications work on this device.', tag: 'push-test' }, { endpointFilter: (e) => !endpoint || e === endpoint });
    ws.send(JSON.stringify({ type: 'toast', level: sent ? 'info' : 'error', message: sent ? 'Test notification sent.' : 'The test notification could not be sent. Turn notifications off and on again.' }));
  },
  pause_schedule(ws, { id, paused }) {
    try { pauseSchedule(String(id), !!paused); } catch (e) { ws.send(JSON.stringify({ type: 'toast', level: 'error', message: e.message })); }
    ws.send(JSON.stringify({ type: 'schedules', schedules: loadSchedules() }));
  },
  delete_schedule(ws, { id }) {
    removeSchedule(String(id));
    ws.send(JSON.stringify({ type: 'schedules', schedules: loadSchedules() }));
  },
  delete_record(ws, { id }) {
    removeRecord(String(id));
    ws.send(JSON.stringify({ type: 'records', records: recordsForUi() }));
  },
  delete_fact(ws, { subject, topic }) {
    deleteFact(String(subject), String(topic));
    ws.send(JSON.stringify({ type: 'facts', facts: loadFacts() }));
  },
  async delete_lesson(ws, { id }) {
    await deleteLesson(String(id));
    ws.send(JSON.stringify({ type: 'lessons', lessons: await listLessons() }));
  },
  async delete_custom_tool(ws, { name }) {
    await deleteCustomTool(String(name));
    ws.send(JSON.stringify({ type: 'custom_tools', tools: listCustomTools().map(({ code, ...t }) => t) }));
  },
  answer_question(_ws, { id, eventId, text }) {
    agents.get(id)?.answerQuestion(String(eventId), String(text ?? '').slice(0, 4000));
  },
  async rate(ws, { id, eventId, rating, note, kind }) {
    const a = agents.get(id);
    await a?.rate(String(eventId), rating, String(note ?? ''));
    // A thumbs-down with what kind of problem goes to the improvement queue (feedback.js) with the task's trace.
    if (a && rating === 'down') await recordFeedback(a, String(eventId), kind || 'other', String(note ?? ''));
  },
  // "Used from memory" ✕: the owner says a memory line is wrong. It is removed from the notes and recorded.
  async memory_forget(ws, { id, eventId, fact }) {
    const m = await import('./memory.js');
    const r = m.forgetFact(String(fact || ''));
    const a = agents.get(id);
    const ev = a?.events.find((e) => e.id === eventId);
    if (ev?.memoryUsed) a.updateEvent(ev, { memoryUsed: ev.memoryUsed.filter((x) => x.text !== fact) });
    if (a) await recordFeedback(a, String(eventId || ''), 'memory', '', { fact: String(fact).slice(0, 300), removed: r.removed });
    ws.send(JSON.stringify({ type: 'toast', level: r.removed ? 'info' : 'error', message: r.removed ? `Removed from your memory (${r.notes.join(', ')}). Agents won't use it again.` : 'That line wasn\'t found in your memory notes (it may already be gone).' }));
  },
  // "Details" under an answer: where the task's time went (trace.js timeBreakdown).
  async task_timeline(ws, { id, eventId }) {
    const t = await import('./trace.js');
    const a = agents.get(id);
    const ev = a?.events.find((e) => e.id === eventId);
    const tr = a && t.traceFor(a.id, ev?.ts);
    const cost = tr ? (await import('./cost.js')) : null;
    const c = tr ? cost.taskCost(tr) : null;
    ws.send(JSON.stringify({ type: 'task_timeline', agentId: id, eventId, breakdown: tr ? { ...t.timeBreakdown(tr), trace: tr.id, model: tr.model, steps: tr.toolCalls, cost: { ...c, text: cost.costText(c) }, thinking: t.thinkingSummary(tr) } : null }));
  },
  // The live progress strip's "usually about": each tool's median time over the last 30 days of traces.
  async tool_typical(ws) {
    ws.send(JSON.stringify({ type: 'tool_typical', typical: (await import('./trace.js')).toolTypical() }));
  },
  // Cloud cost (cost.js): a model's price, the monthly cap, and reading a price off the provider's pricing page.
  async cloud_set_price(ws, { model, in: inp, out, remove }) {
    (await import('./cost.js')).setPrice(String(model || ''), remove ? null : { in: inp, out });
    await handlers.cloud_status(ws);
  },
  async cloud_set_cap(ws, { usd }) {
    (await import('./cost.js')).setMonthlyCap(usd);
    await handlers.cloud_status(ws);
  },
  async cloud_find_price(ws, { model }) {
    const c = await import('./cloud.js');
    const cost = await import('./cost.js');
    const p = c.parseCloudModel(String(model || ''));
    const url = p && c.PRESETS[p.provider]?.pricingUrl;
    if (!url) throw new Error('No pricing page known for this provider: type the price from its website (dollars per million tokens).');
    const { createTools } = await import('./tools.js');
    const browser = new AgentBrowser({ isolated: true, id: 'price-lookup' });
    try {
      const tools = createTools({ id: 'price-lookup', name: 'price-lookup', role: 'general', workspace: WORKSPACES, browser, messages: [], extraTools: [], currentRequest: () => '', recordFileChange: () => {}, setActivity: () => {}, askUser: async () => '', hub: { broadcast: () => {} } });
      const name = cost.modelHeading(p.model);
      const out = String(await tools.fetch_url.run({ url, find: name }, {}));
      const lead = out.split('Best matching passage with neighboring text')[1]?.split('Other selected passages')[0] || out;
      const found = await cost.pricesFromPage(lead, name);
      if (!found) throw new Error(`Couldn't find ${name}'s prices on ${new URL(url).hostname}: type them from the page (dollars per million tokens).`);
      cost.setPrice(String(model), found);
      ws.send(JSON.stringify({ type: 'toast', level: 'info', message: `${name}: $${found.in} input, $${found.out} output per million tokens (read from ${new URL(url).hostname}). Check it and edit if needed.` }));
    } finally { await browser.close?.().catch(() => {}); } // closing only: the price is already saved
    await handlers.cloud_status(ws);
  },
  // Compare on another model: the same request as a separate agent (auto-approve off, so anything it would do asks
  // first); when it finishes, both answers go to the page side by side (finishCompare), and the owner's pick is recorded.
  async compare_run(ws, { id, eventId, model }) {
    const a = agents.get(id);
    const ev = a?.events.find((e) => e.id === eventId);
    if (!a || !ev || typeof model !== 'string' || !model) throw new Error('Pick an answer and a model to compare with.');
    const idx = a.events.indexOf(ev);
    const request = [...a.events.slice(0, idx)].reverse().find((e) => e.type === 'user')?.content || '';
    if (!request) throw new Error('No request found for that answer.');
    const { modelShortName } = await import('../public/modellist.js');
    const b = createAgent({ name: `${a.name} vs ${modelShortName(model).replace(/ \(.*$/, '')}`.slice(0, 60), model, role: a.role, think: a.think, autoApprove: false, workspace: path.join(a.workspace, 'compare') });
    compares.set(b.id, { aId: a.id, aEventId: eventId, bId: b.id, request, startedAt: Date.now() });
    hub.broadcast({ type: 'agent_summary', agent: b.summary() });
    b.send(request);
    ws.send(JSON.stringify({ type: 'toast', level: 'info', message: `Running the same request on ${modelShortName(model)} as "${b.name}". Both answers appear side by side when it finishes.` }));
  },
  async compare_pick(ws, { pairId, winner, note }) {
    const pair = compares.get(String(pairId || ''));
    const a = pair && agents.get(pair.aId);
    if (!pair || !a) return;
    const b = agents.get(pair.bId);
    await recordFeedback(a, pair.aEventId, 'compare', String(note || ''), { aModel: a.model, bModel: b?.model || '', winner: ['a', 'b', 'tie'].includes(winner) ? winner : 'tie' });
    compares.delete(pair.bId);
    ws.send(JSON.stringify({ type: 'toast', level: 'info', message: 'Thanks: recorded which model did better.' }));
  },
  // What's new after an update: the commits since the version this page last saw (health.js whatsNew).
  async whats_new(ws, { since }) {
    ws.send(JSON.stringify({ type: 'whats_new', ...(await (await import('./health.js')).whatsNew({ since: String(since || '') })) }));
  },
  async report_regression(ws, { hash, subject, note }) {
    (await import('./feedback.js')).addFeedback({ kind: 'regression', note: String(note || ''), extra: { commit: String(hash || '').slice(0, 40), subject: String(subject || '').slice(0, 200) } });
    ws.send(JSON.stringify({ type: 'toast', level: 'info', message: 'Thanks: recorded with the change it came from.' }));
  },
  // The error card's buttons: try again, or switch model and try again (recorded: which model replaced which after what error).
  retry(_ws, { id }) {
    agents.get(id)?.send('Try again.');
  },
  async switch_model_retry(_ws, { id, model }) {
    const a = agents.get(id);
    if (!a || typeof model !== 'string' || !model) return;
    const from = a.model;
    const error = [...a.events].reverse().find((e) => e.type === 'error')?.content || '';
    a.update({ model });
    await recordFeedback(a, '', 'model_switch', '', { from, to: model, error: String(error).slice(0, 300) });
    a.send('Try again.');
  },
  // Settings → Health's one-tap fixes (health.js healthFixes). Each is re-checked here before it's done.
  async health_fix(ws, { kind, ids, models }) {
    const say = (message, level = 'info') => ws.send(JSON.stringify({ type: 'toast', level, message }));
    if (kind === 'delete_agents') {
      // Only agents that still exist, aren't working, and are on a model that is gone.
      const available = new Set((await listModels().catch(() => [])).map((m) => m.name));
      const gone = (Array.isArray(ids) ? ids : []).map((id) => agents.get(String(id))).filter((a) => a && a.status !== 'running' && a.model && available.size && !available.has(a.model));
      for (const a of gone) await handlers.delete_agent(ws, { id: a.id });
      say(gone.length ? `Deleted ${gone.length} agent${gone.length > 1 ? 's' : ''} left on models that are gone.` : 'Nothing to delete: those agents are gone, working, or their model is back.');
      await (await import('./startupcheck.js')).runStartupCheck({ agents: agents.values(), log });
    } else if (kind === 'switch_agents') {
      // The owner's agents on a model that's gone: Best available when a cloud model can run, else the local model.
      const list = await listModels().catch(() => []);
      const available = new Set(list.map((m) => m.name));
      const to = available.has('auto:best') ? 'auto:best' : settings.tiers?.everyday || list.find((m) => m.tools && !/^(cloud|auto):/.test(m.name))?.name;
      const moved = (Array.isArray(ids) ? ids : []).map((id) => agents.get(String(id))).filter((a) => a && a.model && available.size && !available.has(a.model));
      if (to) for (const a of moved) a.update({ model: to });
      say(moved.length && to ? `Switched ${moved.map((a) => a.name).join(', ')} to ${to === 'auto:best' ? 'Best available' : to}.` : 'Nothing to switch: their model is back, or no other model can run.');
      await (await import('./startupcheck.js')).runStartupCheck({ agents: agents.values(), log });
    } else if (kind === 'autopilot_on') {
      setOption('autopilot', true);
      say('Autopilot on: the next time this PC is idle (no game, no task for 10 minutes) it tests the newest code against every lesson (about 5 hours) and releases it only if nothing got worse.');
    } else if (kind === 'find_prices') {
      for (const model of (Array.isArray(models) ? models : []).slice(0, 12)) {
        try { await handlers.cloud_find_price(ws, { model: String(model) }); } catch (e) { say(e.message, 'error'); }
      }
    }
    await handlers.health_status(ws);
  },
  // Settings → Health: the startup check, recent errors, the autopilot, the latest intelligence snapshot, feedback counts.
  async health_status(ws) {
    ws.send(JSON.stringify({ type: 'health_status', ...(await (await import('./health.js')).healthStatus()) }));
  },
  clear_agent(_ws, { id }) {
    agents.get(id)?.clear();
  },
  async delete_agent(_ws, { id }) {
    const a = agents.get(id);
    if (!a) return;
    agents.delete(id);
    for (const c of clients) if (c.selectedAgentId === id) c.selectedAgentId = null;
    hub.broadcast({ type: 'agent_removed', id });
    hub.save();
    for (const w of loadWatches().filter((x) => x.agentId === id)) removeWatch(w.id); // its price watches go too
    for (const sc of loadSchedules().filter((x) => x.kind === 'task' && x.agentId === id)) removeSchedule(sc.id); // and a scheduled task it runs
    await a.dispose();
  },
  // Browser panel "Sign out": forget every site sign-in this agent's browser saved.
  async browser_sign_out(ws, { id }) {
    const a = agents.get(id);
    if (!a) return;
    const shared = agentBrowserSetting() === 'shared';
    await a.browser.signOut();
    // In the shared Agent profile every agent's page closed with it.
    for (const x of shared ? agents.values() : [a]) { x.shot = null; hub.broadcast({ type: 'screenshot', agentId: x.id, shot: null }); }
    a.addEvent({ type: 'notice', content: shared
      ? 'Signed out: the Agent profile was deleted, so every agent is signed out of every site.'
      : 'Signed out: every site sign-in saved in this agent\'s browser was deleted.' });
    ws.send(JSON.stringify({ type: 'toast', level: 'info', message: shared ? 'Agent profile: every agent signed out of every site.' : `${a.name}: signed out of every site.` }));
  },
  // Settings → Agent browser: the shared Agent profile (Brave, else Chromium) or a browser per agent.
  async agent_browser(ws, { value, show }) {
    if (value) setAgentBrowserSetting(value);
    if (show !== undefined) {
      try { await showSharedWindow(!!show); } catch (e) { ws.send(JSON.stringify({ type: 'toast', level: 'error', message: `Couldn't ${show ? 'show' : 'hide'} the Agent browser: ${e.message}` })); }
    }
    ws.send(JSON.stringify({ type: 'agent_browser', info: await sharedBrowserInfo() }));
  },
  // Settings → Connected sites: domains the user signed into in the shared browser profile.
  async connected_sites(ws, { action, domain } = {}) {
    if (action === 'add' && domain) {
      const d = normalizeDomain(domain);
      if (!d || !d.includes('.')) {
        ws.send(JSON.stringify({ type: 'toast', level: 'error', message: 'Give a valid domain such as nytimes.com or x.com.' }));
      } else {
        recordConnectedSite(d, { note: 'added in Settings' });
        try { await showSharedWindow(true, `https://${d}`); } catch { /* browser window optional if offline/headless */ }
        ws.send(JSON.stringify({ type: 'toast', level: 'info', message: `Added ${d} to Connected sites and opened it in the Agent browser so you can sign in once.` }));
      }
    } else if (action === 'remove' && domain) {
      removeConnectedSite(domain);
    }
    ws.send(JSON.stringify({ type: 'connected_sites', sites: connectedSites() }));
  },
  async browser_refresh(_ws, { id }) {
    await agents.get(id)?.browser.screenshot();
  },
  // "Take control" in the Browser panel: the signed-in user acts on the agent's page directly.
  // Email (email.js): the app password arrives encrypted with TYPING_KEY, like Take control typing.
  email_status(ws) {
    ws.send(JSON.stringify({ type: 'email', status: emailStatus(), watch: loadWatchState() }));
  },
  // Inbox watcher on/off (emailwatch.js); turning it on checks right away.
  email_watch(ws, { enabled }) {
    setEmailWatch({ enabled: !!enabled });
    if (enabled) checkInbox(emailWatchOpts);
    ws.send(JSON.stringify({ type: 'email', status: emailStatus(), watch: loadWatchState() }));
  },
  async email_connect(ws, { address, enc }) {
    let password;
    if (!enc) throw new Error('This page is an old version of Ruvo: reload it, then connect email again.');
    try { password = decryptTyping(enc); } catch { throw new Error('Could not decrypt the app password (Ruvo restarted since this page loaded). Reload the page and try again.'); }
    try {
      // A new account starts at its inbox's current end on its first check; the others keep their place.
      const status = await connectEmail(address, password);
      checkInbox(emailWatchOpts);
      ws.send(JSON.stringify({ type: 'email', status, connected: true, watch: loadWatchState() }));
    } catch (e) {
      ws.send(JSON.stringify({ type: 'email', status: emailStatus(), error: e.message }));
    }
  },
  // One account (address), or all of them.
  email_disconnect(ws, { address } = {}) {
    disconnectEmail(address);
    if (!address || !emailStatus()) resetEmailWatch();
    ws.send(JSON.stringify({ type: 'email', status: emailStatus(), watch: loadWatchState() }));
  },
  async browser_input(_ws, { id, input }) {
    const a = agents.get(id);
    if (!a || !input || typeof input !== 'object') return;
    const { action, x, y, key, dx, dy, url, path: dragPath, index } = input;
    let text;
    if (action === 'type') {
      // Typed text arrives encrypted (see TYPING_KEY); plain text is refused so it can't be sent
      // through Cloudflare and the VPS in the clear by an old page.
      if (!input.enc) throw new Error('This page is an old version of Ruvo, so typing was refused (nothing was sent to the page). Reload the page, then press Take control and Send keys again.');
      try { text = decryptTyping(input.enc); } catch { throw new Error('Could not decrypt the typed text (Ruvo restarted since this page loaded). Reload the page and try again.'); }
    }
    if (action === 'take') await a.reopenSignIn();
    await a.browser.userInput({ action, x, y, key, dx, dy, text, url, path: dragPath, index });
    if (action === 'release') a.signInDone(); // a request_sign_in waiting on this "Done"
  },
};

wss.on('connection', async (ws, req) => {
  ws.sessionToken = tokenFromCookie(req.headers.cookie);
  ws.isAlive = true;
  ws.on('pong', () => { ws.isAlive = true; });
  clients.add(ws);
  ws.on('close', () => clients.delete(ws));
  // Error toasts sent to this page alone (a refused paste, a failed model list...) are logged with the request that
  // caused them. Checked by prefix so big messages (screenshots) aren't parsed.
  const sendRaw = ws.send.bind(ws);
  ws.send = (data, ...rest) => {
    if (typeof data === 'string' && data.startsWith('{"type":"toast","level":"error"')) { try { log.error(`page:${ws.lastRequest || '?'}`, JSON.parse(data).message); } catch { /* not JSON */ } }
    return sendRaw(data, ...rest);
  };
  ws.on('message', async (raw) => {
    let msg;
    try { msg = JSON.parse(raw); } catch { return; }
    // "null" parses too, and msg.type then threw outside the try below; only the handlers' own names count, not
    // inherited ones ("constructor", "toString").
    if (!msg || typeof msg !== 'object' || typeof msg.type !== 'string' || !Object.hasOwn(handlers, msg.type)) return;
    const h = handlers[msg.type];
    ws.lastRequest = msg.type;
    try {
      await h(ws, msg);
    } catch (e) {
      log.error(`handler:${msg.type}`, e.message, { stack: String(e.stack || '').split('\n').slice(1, 4).join(' | ') });
      sendRaw(JSON.stringify({ type: 'toast', level: 'error', message: e.message }));
    }
  });
  ws.send(JSON.stringify({
    type: 'init',
    uiVersion: UI_VERSION,
    serverCode: SERVER_CODE,
    improving: improverRunning(),
    version: VERSION,
    pushKey: pushPublicKey(),
    typingKey: TYPING_PUBLIC,
    options: optionValues(),
    moneyOpenCount: getMoneyStatus().openCount,
    agents: [...agents.values()].map((a) => a.summary()),
    workspacesDir: WORKSPACES,
    roles: roleList(),
    ...(await modelsPayload()),
  }));
});

// Keepalive pings prevent Cloudflare (~100 s) and WireGuard from dropping idle sockets and reap dead clients.
setInterval(() => {
  for (const ws of clients) {
    if (!ws.isAlive) { clients.delete(ws); ws.terminate(); continue; }
    ws.isAlive = false;
    try { ws.ping(); } catch { clients.delete(ws); ws.terminate(); }
  }
}, 25000).unref();

// Memory watchdog. A benchmark run was once stopped because the PC ran out of memory (the engine held
// 7+ GB and up to three browsers were open). When free RAM drops below 3 GB, browsers idle for a
// minute are closed right away; below 1.5 GB the user is warned once every 10 minutes.
let memWarned = 0;
setInterval(async () => {
  const free = os.freemem() / 1024 ** 3;
  if (free >= 3) return;
  const closed = await closeIdleBrowsers(60 * 1000);
  if (closed) console.log(`  Low memory (${free.toFixed(1)} GB free): closed ${closed} idle browser(s).`);
  if (free < 1.5) {
    const localBusy = [...agents.values()].some((a) => (a.status === 'running' || a.status === 'waiting') && !String(a.model || '').startsWith('cloud:'));
    const st = llamaServer.status();
    if (!localBusy && st.running && !st.busy && !st.queued && !llamaServer.switching) {
      await llamaServer.stop();
      llamaServer.emit({ unloaded: true });
      console.log(`  Low memory (${free.toFixed(1)} GB free): unloaded idle local model (${st.model}).`);
      hub.broadcast({ type: 'toast', level: 'info', message: `Low memory (${free.toFixed(1)} GB free): unloaded idle local model (${st.model}) to free RAM.` });
      return;
    }
    if (Date.now() - memWarned > 10 * 60 * 1000) {
      memWarned = Date.now();
      hub.broadcast({ type: 'toast', level: 'error', message: `This PC is low on memory (${free.toFixed(1)} GB free). Close some programs so agents don't fail.` });
    }
  }
}, 20 * 1000).unref();

// Price watches (watches.js): searches re-run on a schedule in their own browser, without the model.
const watcherBrowser = new AgentBrowser({ id: 'price-watcher', onScreenshot() {}, busy: () => false, isolated: true });
startWatcher({
  browser: watcherBrowser,
  alert(w, message, important) {
    agents.get(w.agentId)?.addEvent({ type: 'notice', content: message });
    hub.notify({ agentId: w.agentId, title: important ? 'Price drop' : 'Price watch', body: message, tag: `watch-${w.id}` });
    hub.broadcast({ type: 'money_status', ...getMoneyStatus(), watches: loadWatches() });
  },
});

// Zero-GPU passive savings & active income autopilots (renewals, stale flip nudges, weekly staples, daily job scout).
let moneyTickRunning = false;
async function runMoneyAutopilotTick() {
  if (moneyTickRunning) return;
  moneyTickRunning = true;
  try {
    const now = new Date();
    const todayIso = localDay(now);
    const renewals = scanUpcomingRenewals(loadRecords());
    const stale = checkStaleInventory();
    for (const a of [...renewals, ...stale].slice(0, 3)) {
      hub.notify({ title: a.title, body: a.detail || a.title, tag: `money-${a.id}` });
    }
    const cfg = getMoneyStatus().config;
    if (cfg.weeklyStaples?.enabled && /^\d{5}$/.test(cfg.weeklyStaples.zip || '') && now.getDay() === (cfg.weeklyStaples.dayOfWeek ?? 3) && cfg.weeklyStaples.lastRun !== todayIso) {
      try {
        const { action } = await runWeeklyStaplesDigest(watcherBrowser, cfg);
        if (action) hub.notify({ title: action.title, body: action.detail, tag: `money-${action.id}` });
      } catch (e) { log.warn('money:staples', e.message); }
    }
    if (cfg.dailyJobScout?.enabled && cfg.dailyJobScout.query && cfg.dailyJobScout.lastRun !== todayIso) {
      try {
        const res = await runEarlyBirdJobScout(cfg);
        if (res.added > 0) hub.notify({ title: `Job Scout: ${res.added} fresh lead(s)`, body: res.items.map((x) => x.title).join('; ').slice(0, 200), tag: `money-jobs-${todayIso}` });
      } catch (e) { log.warn('money:jobscout', e.message); }
    }
    if (renewals.length || stale.length) hub.broadcast({ type: 'money_status', ...getMoneyStatus(), watches: loadWatches() });
  } catch (e) { log.warn('money:autopilot', e.message); } finally { moneyTickRunning = false; }
}
setTimeout(runMoneyAutopilotTick, 90 * 1000).unref();
setInterval(runMoneyAutopilotTick, 60 * 60 * 1000).unref();

detectEnvironment().catch(() => {}); // warm the machine profile so the first task doesn't wait
// Reminders and scheduled tasks (schedules.js). A reminder is only a notification. A task runs in its
// own agent, cleared first so each run starts fresh; its end is pushed like any finished task.
hub.broadcastSchedules = () => hub.broadcast({ type: 'schedules', schedules: loadSchedules() });
startScheduler({
  remind(s, late) {
    const missed = late > 2 * 60 * 1000 ? ` (due ${new Date(Date.now() - late).toLocaleString()}, while Ruvo was off)` : '';
    agents.get(s.agentId)?.addEvent({ type: 'notice', content: `⏰ Reminder: ${s.title}${s.text ? `: ${s.text}` : ''}${missed}` });
    hub.notify({ agentId: s.agentId || undefined, title: `Reminder: ${s.title}`, body: `${s.text || s.title}${missed}`, tag: `schedule-${s.id}` });
    hub.broadcastSchedules();
  },
  async runTask(s) {
    let a = agents.get(s.agentId);
    const { cloudBlock } = await import('./cloud.js');
    const fallbackModel = [...agents.values()].at(-1)?.model || '';
    const models = a ? [] : await listModels().catch(failed('schedule:models', []));
    const plan = resolveScheduledRun({ schedule: s, agentModel: a?.model || '', fallbackModel, cloudBlock, models, tiers: settings.tiers });
    if (!plan.ok) {
      log.warn('schedule', plan.error);
      if (a) {
        a.addEvent({ type: 'error', content: plan.error });
        a.setStatus('error');
      }
      hub.notify({ agentId: a?.id, title: `${s.title} failed`, body: plan.error.slice(0, 240), tag: a ? `agent-${a.id}` : `schedule-${s.id}` });
      hub.broadcastSchedules();
      return;
    }
    if (!a) {
      a = hub.createAgent({ name: s.title, model: plan.model, role: s.role || 'general' });
      updateSchedule(s.id, { agentId: a.id });
    }
    // The final answer is what reaches the user's phone: a test run once ended on where it saved a file.
    const text = `[Scheduled task "${s.title}", ${new Date().toLocaleString()}. The user isn't watching: your final answer is sent to their phone, so put the result itself in it, short. Save files only if the instructions ask.]\n${s.text}`;
    if (a.status === 'running' || a.status === 'waiting') { a.send(text); return; } // still busy: runs next
    a.clear();
    a.waitForIdle().then(({ status, answer, error }) => {
      const summary = status === 'error' && error ? error : answer;
      hub.broadcast({ type: 'alert', agentId: a.id, title: `${s.title}${status === 'error' ? ' failed' : ''}`, body: stripToolStatusComments(summary).replace(/[#*_`>|]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 240), tag: `agent-${a.id}` });
    });
    a.send(text);
    hub.broadcastSchedules();
  },
});
// Inbox watcher (emailwatch.js): new mail checked every few minutes, read-only; bills and dates go to
// records and urgent mail is pushed to the user. Uses the most recently created agent's model.
const emailWatchOpts = {
  model: () => [...agents.values()].filter((a) => !a.parentId).at(-1)?.model,
  notify: (msg) => hub.notify(msg),
  onChange: () => hub.broadcast({ type: 'email_watch', watch: loadWatchState() }),
};
startEmailWatcher(emailWatchOpts);

// Self-improvement (improver.js): nightly at 03:00 when idle, or "Improve now" in Memory & playbooks.
hub.deleteAgent = (id) => handlers.delete_agent(null, { id });
function improverUi() {
  const s = loadImprovements();
  return { enabled: s.enabled, log: s.log.slice(0, 30).map(({ undo, ...e }) => e) };
}
const improverOpts = { hub, agents, onEvent: (text) => hub.broadcast({ type: 'improver', text }) };
startImprover(improverOpts);
// Gaming mode (gaming.js): while a game runs, the model unloads when idle and Google Drive is paused.
startGamingMode({
  engine: llamaServer,
  userMinutes: () => settings.unloadAfterMinutes ?? 30,
  onChange: (status) => hub.broadcast({ type: 'gaming', ...status }),
  log: (text) => { console.log(`  ${text}`); hub.broadcast({ type: 'toast', level: 'info', message: text }); },
});
// Autopilot (maintenance.js): when the PC is idle, the newest code is tested and released if nothing regressed.
{
  const { loadCurrent } = await import('../scripts/release-lib.mjs');
  const { startAutopilot } = await import('./maintenance.js');
  startAutopilot({
    agents, devDir: loadCurrent()?.dev, settings: () => settings, runningVersion: () => loadCurrent()?.version || '',
    log: (text) => { console.log(`  ${text}`); hub.broadcast({ type: 'toast', level: 'info', message: text }); },
  });
}
// Weekly self-test (selftest.js): the graded lessons, Sundays from 04:00 when idle; regressions are pushed.
startSelfTest({ hub, agents, onEvent: (text) => hub.broadcast({ type: 'toast', level: 'info', message: text }) });
// A travel site agents rely on that stops working (or starts working again) is worth knowing about.
onSiteChange((id, state, e) => hub.push({ title: state === 'broken' ? `Ruvo: ${id} stopped working` : `Ruvo: ${id} works again`, body: state === 'broken' ? `Agents' searches on ${id} failed twice in a row (${e.note}). They use the other sites until it works again.` : `${id} shows results again, so agents use it again.`, tag: `site-${id}` }));

scheduleIndexing(); // search_my_files: index the user's documents in the background
const orphans = await killOrphanedServers();
if (orphans) console.log(`  Stopped ${orphans} leftover llama-server process(es) from a previous run.`);

// Taken in the moment since the check at the top: the same message, not a stack trace.
server.on('error', (e) => { if (e.code === 'EADDRINUSE') portInUse(PORT); else throw e; });
server.listen(PORT, '127.0.0.1', () => {
  const engine = settings.engine === 'llamacpp' ? 'llama.cpp (Vulkan)' : `Ollama at ${OLLAMA_URL}`;
  console.log(`\n  Ruvo running at http://localhost:${PORT}\n  Engine: ${engine}\n  Workspaces: ${WORKSPACES}\n`);
  // start.bat / start.sh ask for the browser here, once the server listens and on the port it really uses (the
  // launchers used to open a fixed port after a fixed wait: the owner's 4778 in start.bat, while new installs use 4777).
  if (process.env.AGENT_STUDIO_OPEN_BROWSER === '1') {
    const [cmd, args] = browserOpenCommand(`http://localhost:${PORT}`);
    import('node:child_process').then(({ spawn }) => spawn(cmd, args, { detached: true, stdio: 'ignore', windowsHide: true })
      // No xdg-open (a server or minimal Linux, seen on a fresh Debian): say where to go instead of "spawn xdg-open ENOENT".
      .on('error', () => console.log(`  Open http://localhost:${PORT} in your browser.`)).unref()).catch(failed('open-browser'));
  }
  // Tasks a crash, restart or reboot interrupted pick up where they left off, except runs whose runner
  // script is gone (lessons, scripts/ask.mjs): see resume.js.
  setTimeout(() => {
    const resumed = [...agents.values()].filter((a) => resumable(a) && a.resume());
    if (resumed.length) console.log(`  Resumed ${resumed.length} interrupted task(s): ${resumed.map((a) => a.name).join(', ')}`);
  }, 5000);
  // Zero-data-retention providers (OpenRouter) keep their model list current by themselves: at start and every 6 hours
  // the free ZDR models are re-read (cloud.js refreshProviderModels; only with cloud on, permission and a key).
  const refreshZdr = async () => {
    const c = await import('./cloud.js');
    for (const [id, p] of Object.entries(c.cloudConfig().providers)) {
      if (!p.zdrOnly || c.providerBlock(id)) continue;
      const prev = JSON.stringify(p.models || []);
      try {
        const next = await c.refreshProviderModels(id, { quietIfAlreadyEmpty: true });
        if (JSON.stringify(next) !== prev) hub.broadcast({ type: 'models', ...(await modelsPayload(true)) });
      } catch (e) { log.warn('cloud:zdr-refresh', e.message); }
    }
  };
  setTimeout(() => refreshZdr().catch((e) => log.warn('cloud:zdr-refresh', e.message)), 15000);
setTimeout(() => checkBilling().catch((e) => log.warn('cloud:billing-check', e.message)), 25000);
setInterval(() => checkBilling().catch((e) => log.warn('cloud:billing-check', e.message)), 24 * 3600 * 1000).unref?.();
  setInterval(() => refreshZdr().catch((e) => log.warn('cloud:zdr-refresh', e.message)), 6 * 3600000).unref();
  // What a restart can quietly break (tools, ChatGPT models, agents' models): logged, see startupcheck.js.
  setTimeout(() => { import('./startupcheck.js').then((m) => m.runStartupCheck({ agents: agents.values(), log })).catch((e) => log.error('startup', `Startup check didn't run: ${e.message}`)); }, 8000);
});

async function shutdown() {
  // Save first, while running tasks are still marked active (they resume on the next start), then
  // stop them without saving the "stopped" state over it.
  hub.shuttingDown = true;
  saveNowSync();
  for (const a of agents.values()) a.stop();
  await Promise.all([closeAllBrowsers(), llamaServer.stop()]);
  process.exit(0);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

// Free / Plan / Paid evidence (billing.js): the providers' public price lists and pricing pages, read once a day for the
// models in the list (public pages only: nothing of the owner's is sent). Top level (2026-11-26, found by lint-test): it
// was inside the startup block, so "Refresh models" threw "checkBilling is not defined" after a refresh that worked.
async function checkBilling() {
  const c = await import('./cloud.js');
  const names = c.cloudModels().map((m) => m.name);
  if (!names.length) return;
  const r = await (await import('./billing.js')).checkBilling(names);
  for (const err of r.errors) log.warn('cloud:billing-check', err);
  hub.broadcast({ type: 'models', ...(await modelsPayload(true)) });
}