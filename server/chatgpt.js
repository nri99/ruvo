// Sign in with ChatGPT (the owner, 2026-11-19: "implement a sign in with chatgpt option in agent studio where i can
// revoke openai's model at anytime"). OpenAI's official flow for open-source, locally hosted apps
// (developers.openai.com/siwc/token-sharing-open-source): the owner signs in in their own browser, approves Agent
// Studio, and its AI requests then use their ChatGPT plan through the public Responses API. No API key, no secret.
//   - Registration: client_id=dynamic_agent_client the first time (OpenAI issues an oaiapp_... client id, saved and
//     reused), a stable opaque host id per installation (urn:uuid:...), PKCE, state and nonce, and a loopback callback
//     on 127.0.0.1 that lives only during a sign-in.
//   - The ID token's signature is checked against OpenAI's published keys (JWKS), with issuer, audience, expiry and
//     nonce; ChatGPT plan use needs the chatgpt.tokens.use.direct scope in the token response.
//   - Tokens are kept in data/chatgpt-auth.dat, encrypted with Windows DPAPI for the owner's Windows account (owner-only
//     file elsewhere). Agents' tools can't read, list or change it (isSecretPath in tools.js). Never logged.
//   - Revocable at any time: Settings -> Cloud models. Unticking ChatGPT's permission blocks the very next call
//     (cloud.js checks it per call); "Sign out and revoke" revokes the refresh token at OpenAI and deletes the tokens.
//     The owner can also disconnect Ruvo in ChatGPT -> Settings -> Security and login.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import http from 'node:http';
import crypto from 'node:crypto';
import { execFileSync, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const DATA = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'data');
export const AUTH_FILE = () => process.env.AGENT_STUDIO_CHATGPT_AUTH_FILE || path.join(DATA, 'chatgpt-auth.dat');
const HOST_FILE = () => process.env.AGENT_STUDIO_CHATGPT_HOST_FILE || path.join(DATA, 'chatgpt-host.json');
export const ISSUER = 'https://auth.openai.com';
export const AUTHORIZE_URL = `${ISSUER}/api/accounts/authorize`;
export const TOKEN_URL = `${ISSUER}/api/accounts/oauth/token`;
export const RESOURCE = 'https://api.openai.com/v1';
export const SCOPES = 'openid profile email offline_access resource.invoke chatgpt.tokens.use.direct';
export const PLAN_SCOPE = 'chatgpt.tokens.use.direct';
export const APP_NAME = 'Ruvo';
export const USAGE_URL = 'https://chatgpt.com/#settings/Usage';
const CALLBACK_PATH = '/auth/callback';

const b64url = (buf) => Buffer.from(buf).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const fromB64url = (s) => Buffer.from(String(s).replace(/-/g, '+').replace(/_/g, '/'), 'base64');

// This installation's host id: opaque, stable, made once (not a credential).
export function hostId() {
  try { const h = JSON.parse(fs.readFileSync(HOST_FILE(), 'utf8')).hostId; if (/^urn:uuid:[0-9a-f-]{36}$/i.test(h)) return h; } catch { /* first run */ }
  const h = `urn:uuid:${crypto.randomUUID()}`;
  fs.mkdirSync(path.dirname(HOST_FILE()), { recursive: true });
  fs.writeFileSync(HOST_FILE(), JSON.stringify({ hostId: h }, null, 1));
  return h;
}

// Encrypted at rest for the owner's Windows account (DPAPI). On Linux/macOS (2026-12-04): AES-256-GCM under a master
// key kept in the system keyring (libsecret's secret-tool) or, without one, in an owner-only file outside data/
// (~/.config/agent-studio/master.key, 0600), so a copy or backup of data/ alone can't be read.
const PS = (script, input) => execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `Add-Type -AssemblyName System.Security; $in=[Console]::In.ReadToEnd(); ${script}`], { input, encoding: 'utf8', windowsHide: true, timeout: 20000, stdio: ['pipe', 'pipe', 'ignore'] }).trim();
export const MASTER_KEY_FILE = () => process.env.AGENT_STUDIO_MASTER_KEY_FILE || path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'), 'agent-studio', 'master.key');
let masterKey = null;
function secretTool(args, input) {
  return execFileSync('secret-tool', args, { input, encoding: 'utf8', timeout: 5000, stdio: [input == null ? 'ignore' : 'pipe', 'pipe', 'ignore'] }).trim();
}
function getMasterKey() {
  if (masterKey) return masterKey;
  const ok = (b64) => { const k = Buffer.from(String(b64 || ''), 'base64'); return k.length === 32 ? k : null; };
  if (!process.env.AGENT_STUDIO_MASTER_KEY_FILE) {
    try { const k = ok(secretTool(['lookup', 'service', 'agent-studio', 'key', 'master'])); if (k) return (masterKey = k); } catch { /* no keyring */ }
  }
  const file = MASTER_KEY_FILE();
  try { const k = ok(fs.readFileSync(file, 'utf8').trim()); if (k) return (masterKey = k); } catch { /* first run */ }
  const fresh = crypto.randomBytes(32).toString('base64');
  if (!process.env.AGENT_STUDIO_MASTER_KEY_FILE) {
    try {
      secretTool(['store', '--label=Ruvo master key', 'service', 'agent-studio', 'key', 'master'], fresh);
      const k = ok(secretTool(['lookup', 'service', 'agent-studio', 'key', 'master']));
      if (k) return (masterKey = k);
    } catch { /* no keyring: fall back to the owner-only file */ }
  }
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  fs.writeFileSync(file, fresh, { mode: 0o600, flag: 'wx' });
  return (masterKey = ok(fresh));
}
export function protect(text) {
  if (process.platform !== 'win32') {
    const iv = crypto.randomBytes(12);
    const c = crypto.createCipheriv('aes-256-gcm', getMasterKey(), iv);
    const body = Buffer.concat([c.update(String(text), 'utf8'), c.final()]);
    return `aesgcm:${Buffer.concat([iv, c.getAuthTag(), body]).toString('base64')}`;
  }
  return `dpapi:${PS('[Convert]::ToBase64String([Security.Cryptography.ProtectedData]::Protect([Text.Encoding]::UTF8.GetBytes($in),$null,[Security.Cryptography.DataProtectionScope]::CurrentUser))', text)}`;
}
export function unprotect(blob) {
  const s = String(blob || '').trim();
  if (s.startsWith('aesgcm:')) {
    const raw = Buffer.from(s.slice(7), 'base64');
    const d = crypto.createDecipheriv('aes-256-gcm', getMasterKey(), raw.subarray(0, 12));
    d.setAuthTag(raw.subarray(12, 28));
    return Buffer.concat([d.update(raw.subarray(28)), d.final()]).toString('utf8');
  }
  // Older non-Windows files (base64 only) still load; the next save encrypts them.
  if (s.startsWith('plain:')) return Buffer.from(s.slice(6), 'base64').toString('utf8');
  if (s.startsWith('dpapi:')) return PS('[Text.Encoding]::UTF8.GetString([Security.Cryptography.ProtectedData]::Unprotect([Convert]::FromBase64String($in),$null,[Security.Cryptography.DataProtectionScope]::CurrentUser))', s.slice(6));
  throw new Error('unreadable credential file');
}
// Decrypted once per change of the file (the model list asks often; DPAPI goes through PowerShell).
let cache = { key: '', rec: null };
export function loadAuth() {
  try {
    const st = fs.statSync(AUTH_FILE());
    const key = `${AUTH_FILE()}|${st.mtimeMs}|${st.size}`;
    if (cache.key !== key) cache = { key, rec: JSON.parse(unprotect(fs.readFileSync(AUTH_FILE(), 'utf8'))) };
    return cache.rec;
  } catch { return null; }
}
function saveAuth(rec) {
  fs.mkdirSync(path.dirname(AUTH_FILE()), { recursive: true });
  const tmp = `${AUTH_FILE()}.tmp`;
  fs.writeFileSync(tmp, protect(JSON.stringify(rec)), { mode: 0o600 });
  fs.renameSync(tmp, AUTH_FILE());
  cache = { key: '', rec: null };
}
// Signing out keeps the account/client mapping (for the next sign-in) and drops every token.
// by: 'owner' (Sign out) or 'chatgpt' (a refresh was refused: revoked or disconnected on ChatGPT's side). The second
// keeps the models listed as unavailable with "sign in again", instead of ChatGPT silently vanishing (2026-12-16).
function clearTokens(by = 'owner') {
  const rec = loadAuth();
  if (!rec) return;
  const { email, subject, client_id: clientId, models } = rec;
  saveAuth({ email, subject, client_id: clientId, models, signedOutAt: new Date().toISOString(), signedOutBy: by });
}

export function pkce() {
  const verifier = b64url(crypto.randomBytes(32));
  return { verifier, challenge: b64url(crypto.createHash('sha256').update(verifier).digest()) };
}

// The authorization request (each value URL-encoded). First sign-in: dynamic_agent_client + agent_name_hint.
export function authorizeUrl({ clientId, redirectUri, state, nonce, challenge, host, idTokenHint, loginHint }) {
  const p = new URLSearchParams({
    client_id: clientId || 'dynamic_agent_client',
    ...(clientId ? {} : { agent_name_hint: APP_NAME }),
    ext_agent_host_id: host,
    ...(idTokenHint ? { id_token_hint: idTokenHint } : {}),
    ...(loginHint ? { login_hint: loginHint } : {}),
    response_type: 'code', redirect_uri: redirectUri, scope: SCOPES, resource: RESOURCE,
    state, nonce, code_challenge_method: 'S256', code_challenge: challenge,
  });
  return `${AUTHORIZE_URL}?${p}`;
}

let discovery = null;
async function openidConfig(fetchImpl = fetch) {
  if (discovery && Date.now() - discovery.at < 3600000) return discovery.json;
  const res = await fetchImpl(`${ISSUER}/.well-known/openid-configuration`, { signal: AbortSignal.timeout(15000) });
  if (!res.ok) throw new Error(`OpenAI sign-in configuration: HTTP ${res.status}`);
  discovery = { at: Date.now(), json: await res.json() };
  return discovery.json;
}

// The ID token, checked: RS256 signature against OpenAI's keys, issuer, audience (the issued client id), expiry, nonce.
export async function verifyIdToken(idToken, { clientId, nonce, fetchImpl = fetch, now = Date.now(), jwks = null }) {
  const [h, p, s] = String(idToken || '').split('.');
  if (!h || !p || !s) throw new Error('The sign-in returned no valid ID token.');
  const header = JSON.parse(fromB64url(h).toString('utf8'));
  const claims = JSON.parse(fromB64url(p).toString('utf8'));
  const keys = jwks || (await (await fetchImpl((await openidConfig(fetchImpl)).jwks_uri, { signal: AbortSignal.timeout(15000) })).json());
  const jwk = (keys.keys || []).find((k) => k.kid === header.kid) || (keys.keys || []).length === 1 && keys.keys[0];
  if (!jwk || header.alg !== 'RS256') throw new Error('The ID token is signed with an unknown key.');
  const ok = crypto.verify('RSA-SHA256', Buffer.from(`${h}.${p}`), crypto.createPublicKey({ key: jwk, format: 'jwk' }), fromB64url(s));
  if (!ok) throw new Error('The ID token signature is not valid.');
  if (claims.iss !== ISSUER) throw new Error('The ID token is from another issuer.');
  const aud = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  if (!aud.includes(clientId)) throw new Error('The ID token is for another app.');
  if (!(Number(claims.exp) * 1000 > now - 60000)) throw new Error('The ID token has expired.');
  if (nonce && claims.nonce !== nonce) throw new Error('The ID token does not belong to this sign-in.');
  return claims;
}

const form = (o) => new URLSearchParams(o).toString();
async function tokenRequest(body, fetchImpl = fetch) {
  const res = await fetchImpl(TOKEN_URL, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: form(body), signal: AbortSignal.timeout(30000) });
  const text = await res.text();
  let json = {};
  try { json = JSON.parse(text); } catch { /* not JSON */ }
  if (!res.ok) throw Object.assign(new Error(`OpenAI token endpoint: HTTP ${res.status}${json.error ? ` (${json.error})` : ''}`), { code: json.error, status: res.status });
  return json;
}

// ---- Sign-in (one at a time) ----
let pending = null;
let lastError = '';

// Starts a sign-in: a loopback listener on 127.0.0.1 and the authorize URL (opened in the PC's browser unless
// openBrowser is false). onDone(error|null) runs when it finishes. Returns { url }.
export async function startSignIn({ openBrowser = true, onDone = () => {}, fetchImpl = fetch, port = 1455 } = {}) {
  if (pending) { pending.close(); pending = null; }
  const saved = loadAuth();
  const host = hostId();
  const { verifier, challenge } = pkce();
  const state = b64url(crypto.randomBytes(24)), nonce = b64url(crypto.randomBytes(24));
  const server = http.createServer();
  await new Promise((resolve, reject) => {
    server.once('error', (e) => (e.code === 'EADDRINUSE' && port ? server.listen(0, '127.0.0.1', resolve) : reject(e)));
    server.listen(port, '127.0.0.1', resolve);
  });
  const redirectUri = `http://127.0.0.1:${server.address().port}${CALLBACK_PATH}`;
  const clientId = saved?.client_id || '';
  const url = authorizeUrl({ clientId, redirectUri, state, nonce, challenge, host, idTokenHint: saved?.id_token, loginHint: saved?.email });
  const close = () => { clearTimeout(timer); server.close(); };
  const finish = (err) => { close(); if (pending?.server === server) pending = null; lastError = err ? err.message : ''; onDone(err || null); };
  const timer = setTimeout(() => finish(new Error('The ChatGPT sign-in timed out (10 minutes). Start it again in Settings.')), 10 * 60000);
  timer.unref?.();
  // One completion for both ways back: the browser on this PC reaching the listener, or the owner pasting the address
  // their (remote) browser couldn't load into Settings (2026-11-20: Ruvo used through its own website from
  // another device; OpenAI only redirects to 127.0.0.1, which on that device leads nowhere).
  let completing = null;
  const complete = (u) => (completing ??= (async () => {
    try {
      if (u.searchParams.get('state') !== state) throw new Error('The sign-in response did not match this request (state).');
      if (u.searchParams.get('error')) throw new Error(u.searchParams.get('error') === 'access_denied' ? 'You declined the ChatGPT sign-in; nothing was saved.' : `ChatGPT sign-in error: ${u.searchParams.get('error')}`);
      const issued = u.searchParams.get('client_id') || '';
      if (clientId && issued && issued !== clientId) throw new Error('The sign-in returned a different app registration; nothing was saved.');
      const useClient = clientId || issued;
      if (!useClient || useClient === 'dynamic_agent_client') throw new Error('The registration did not complete (no client id returned).');
      const code = u.searchParams.get('code');
      if (!code) throw new Error('The sign-in returned no authorization code.');
      const tok = await tokenRequest({ grant_type: 'authorization_code', client_id: useClient, code, code_verifier: verifier, redirect_uri: redirectUri, resource: RESOURCE }, fetchImpl);
      const claims = await verifyIdToken(tok.id_token, { clientId: useClient, nonce, fetchImpl });
      if (saved?.subject && saved.client_id === useClient && claims.sub !== saved.subject) throw new Error('A different ChatGPT account signed in than the one this registration belongs to; nothing was saved.');
      const scopes = String(tok.scope || '').split(/\s+/).filter(Boolean);
      saveAuth({ email: claims.email || '', subject: claims.sub, client_id: useClient, id_token: tok.id_token, access_token: tok.access_token, refresh_token: tok.refresh_token, token_type: tok.token_type || 'Bearer', expires_at: Date.now() + (Number(tok.expires_in) || 3600) * 1000, scopes, models: saved?.models || [], saved_at: new Date().toISOString() });
      const msg = scopes.includes(PLAN_SCOPE) ? 'Signed in with ChatGPT.' : 'Signed in with ChatGPT, but using your ChatGPT plan was not allowed. Sign in again and allow it to use ChatGPT models.';
      finish(null);
      return { ok: true, message: msg };
    } catch (e) {
      finish(e);
      return { ok: false, message: e.message };
    }
  })());
  pending = { server, close, complete, url };
  server.on('request', async (req, res) => {
    const u = new URL(req.url, 'http://127.0.0.1');
    if (u.pathname !== CALLBACK_PATH) { res.writeHead(404).end(); return; }
    const r = await complete(u);
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(`<!doctype html><meta charset="utf-8"><title>Ruvo</title><body style="font:16px system-ui;padding:40px">${r.ok ? r.message : `Sign-in failed: ${String(r.message).replace(/[<>&]/g, '')}`}<p>You can close this tab and return to Ruvo.</p>`);
  });
  if (openBrowser) openInBrowser(url);
  return { url };
}

// Finishes the pending sign-in from the address the owner's browser was sent to (http://127.0.0.1:.../auth/callback?
// code=...&state=...), pasted into Settings when that browser isn't on this PC. Returns { ok, message }.
// Phones copy the address in different shapes (2026-11-20: a pasted address was turned away on an iPhone): without
// "http://" (Safari shows "127.0.0.1:1455/auth/callback?..."), percent-encoded, with spaces or line breaks, or only the
// "?code=...&state=..." part. Any of them is read as the callback; what counts is that state matches this sign-in.
export function readPastedCallback(pasted) {
  let s = String(pasted || '').replace(/\s+/g, '').trim();
  if (/%3A%2F%2F|%3F|%26/i.test(s) && !/[?&]code=/.test(s)) { try { s = decodeURIComponent(s); } catch { /* as is */ } }
  if (/^[?&]?(code|state|error)=/i.test(s)) s = `http://127.0.0.1${CALLBACK_PATH}?${s.replace(/^[?&]/, '')}`;
  else if (!/^https?:\/\//i.test(s)) s = `http://${s}`;
  let u;
  try { u = new URL(s); } catch { return null; }
  return u.searchParams.get('state') ? u : null;
}
let lastPasteError = '';
export async function finishSignIn(pasted) {
  const fail = (message) => { lastPasteError = message; console.error(`[chatgpt] finish sign-in: ${message}`); return { ok: false, message }; };
  if (!pending?.complete) return fail('No ChatGPT sign-in is waiting (it may have been cancelled by a restart): click Continue with ChatGPT again, then paste the new address within 10 minutes.');
  const u = readPastedCallback(pasted);
  if (!u) return fail(`That doesn't look like the sign-in address (got "${String(pasted || '').trim().slice(0, 40)}${String(pasted || '').trim().length > 40 ? '…' : ''}"). After approving in ChatGPT, copy the whole address of the page that couldn't load: it contains "code=" and "state=".`);
  if (u.pathname !== CALLBACK_PATH && !u.searchParams.get('code') && !u.searchParams.get('error')) return fail('That address has no sign-in code in it: copy the address of the page that couldn\'t load, after approving in ChatGPT.');
  lastPasteError = '';
  const r = await pending.complete(u);
  if (!r.ok) { lastPasteError = r.message; console.error(`[chatgpt] finish sign-in: ${r.message}`); }
  return r;
}
// The PC's default browser, without a shell (the URL has & in it).
export function openInBrowser(url) {
  if (process.platform === 'win32') spawn('rundll32.exe', ['url.dll,FileProtocolHandler', url], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
  else spawn(process.platform === 'darwin' ? 'open' : 'xdg-open', [url], { detached: true, stdio: 'ignore' }).unref();
}

// ---- Tokens in use ----
let refreshing = null;
// A valid access token, refreshed shortly before expiry (one refresh at a time; the refresh token rotates).
export async function accessToken({ fetchImpl = fetch, now = Date.now() } = {}) {
  const rec = loadAuth();
  if (!rec?.access_token) throw new Error('Not signed in with ChatGPT (Settings → Cloud models → Continue with ChatGPT).');
  if (rec.expires_at - now > 90000) return rec.access_token;
  if (!rec.refresh_token) throw new Error('The ChatGPT sign-in has expired: sign in again in Settings → Cloud models.');
  refreshing ??= (async () => {
    try {
      const tok = await tokenRequest({ grant_type: 'refresh_token', client_id: rec.client_id, refresh_token: rec.refresh_token, resource: RESOURCE }, fetchImpl);
      const next = { ...rec, access_token: tok.access_token, refresh_token: tok.refresh_token || rec.refresh_token, expires_at: Date.now() + (Number(tok.expires_in) || 3600) * 1000, ...(tok.scope ? { scopes: String(tok.scope).split(/\s+/).filter(Boolean) } : {}), ...(tok.id_token ? { id_token: tok.id_token } : {}) };
      saveAuth(next);
      return next.access_token;
    } catch (e) {
      // A terminal refresh error (revoked, disconnected in ChatGPT): stop using these tokens; a network error keeps them.
      if (e.code === 'invalid_grant' || e.status === 400 || e.status === 401) { clearTokens('chatgpt'); throw new Error('ChatGPT disconnected Ruvo or the sign-in was revoked: sign in again in Settings → Cloud models to use ChatGPT models.'); }
      throw e;
    } finally { refreshing = null; }
  })();
  return refreshing;
}

// Signs out: revokes the refresh token at OpenAI (empty 200 = done) and deletes the tokens either way.
export async function signOut({ fetchImpl = fetch } = {}) {
  const rec = loadAuth();
  let revoked = false;
  if (rec?.refresh_token) {
    try {
      const endpoint = (await openidConfig(fetchImpl)).revocation_endpoint;
      for (let i = 0; i < 3 && !revoked; i++) {
        const res = await fetchImpl(endpoint, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: form({ token: rec.refresh_token, token_type_hint: 'refresh_token', client_id: rec.client_id }), signal: AbortSignal.timeout(15000) }).catch(() => null); // retried below; `revoked` reports the outcome
        if (res?.ok) revoked = true;
        else if (res && res.status < 500) break;
        else await new Promise((r) => setTimeout(r, 1000 * (i + 1)));
      }
    } catch { /* not confirmed */ }
  }
  clearTokens();
  return { revoked, hadSession: !!rec?.refresh_token };
}

// What Settings shows (never a token).
export function status() {
  const rec = loadAuth();
  const signedIn = !!rec?.access_token;
  return { signedIn, endedByChatGPT: !signedIn && rec?.signedOutBy === 'chatgpt',
    // Saved models stay in the list (unavailable) unless the owner signed out on purpose; older records don't say who.
    showSavedModels: !signedIn && !!rec && rec.signedOutBy !== 'owner', email: rec?.email || '', planEnabled: signedIn && (rec.scopes || []).includes(PLAN_SCOPE), models: rec?.models || [], pending: !!pending, pendingUrl: pending?.url || '', lastError: lastError || lastPasteError, usageUrl: USAGE_URL };
}

// The account's model catalog (shown in the model picker), saved with the sign-in.
export async function listModels({ fetchImpl = fetch } = {}) {
  const token = await accessToken({ fetchImpl });
  const res = await fetchImpl(`${RESOURCE}/models`, { headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(20000) });
  if (!res.ok) throw new Error(`ChatGPT models: HTTP ${res.status}`);
  const json = await res.json();
  const models = (json.models || json.data || []).filter((m) => !m.visibility || m.visibility === 'list').map((m) => ({ slug: m.slug || m.id, name: m.display_name || m.slug || m.id })).filter((m) => m.slug).slice(0, 40);
  const rec = loadAuth();
  if (rec) saveAuth({ ...rec, models });
  return models;
}

// ---- Inference (Responses API) ----
export const TOOL_NAMESPACE = 'agent_studio';
// OpenAI chat messages (llamacpp.js toOpenAI) and chat-style tools -> one Responses request, as the preview requires:
// store false, stream true, system text as instructions, history in input, function tools grouped in a namespace.
export function toResponsesRequest(model, messages, tools = [], { effort = '', cacheKey = '' } = {}) {
  const instructions = messages.filter((m) => m.role === 'system').map((m) => (typeof m.content === 'string' ? m.content : '')).join('\n\n');
  const text = (c) => (typeof c === 'string' ? c : (c || []).filter((p) => p.type === 'text').map((p) => p.text).join('\n'));
  const images = (c) => (Array.isArray(c) ? c.filter((p) => p.type === 'image_url').map((p) => ({ type: 'input_image', image_url: p.image_url?.url })) : []);
  const input = [];
  for (const m of messages) {
    if (m.role === 'system') continue;
    if (m.role === 'user') input.push({ role: 'user', content: [{ type: 'input_text', text: text(m.content) }, ...images(m.content)] });
    else if (m.role === 'assistant') {
      if (text(m.content)) input.push({ role: 'assistant', content: [{ type: 'output_text', text: text(m.content) }] });
      for (const c of m.tool_calls || []) input.push({ type: 'function_call', call_id: c.id, name: c.function?.name, namespace: TOOL_NAMESPACE, arguments: typeof c.function?.arguments === 'string' ? c.function.arguments : JSON.stringify(c.function?.arguments ?? {}) });
    } else if (m.role === 'tool') {
      const imgs = images(m.content);
      const t = text(m.content);
      const output = imgs.length ? [...(t ? [{ type: 'input_text', text: t }] : []), ...imgs] : t;
      input.push({ type: 'function_call_output', call_id: m.tool_call_id, output });
    }
  }
  // Descriptions over 1,024 characters (email, money) come back as a bare "400 Bad Request" (2026-11-23, a job agent
  // failed every step once those tools were in its list): cut to fit at a word boundary.
  const fit = (d) => (d.length <= 1024 ? d : `${d.slice(0, 1020).replace(/\s+\S*$/, '')} …`);
  const fns = (tools || []).map((t) => t.function || t).filter((f) => f?.name).map((f) => ({ type: 'function', name: f.name, description: fit(String(f.description || '')), parameters: f.parameters || { type: 'object', properties: {} } }));
  return { model, ...(instructions ? { instructions } : {}), input, ...(fns.length ? { tools: [{ type: 'namespace', name: TOOL_NAMESPACE, description: 'Ruvo tools', tools: fns }] } : {}), ...(effort ? { reasoning: { effort } } : {}), ...(cacheKey ? { prompt_cache_key: cacheKey } : {}), store: false, stream: true };
}

// A Responses event stream -> Ruvo's reply shape ({ content, thinking, tool_calls, stats }).
export async function readResponsesStream(body, { onThinking, onContent, onActivity } = {}) {
  let content = '', thinking = '', usage = null, buf = '';
  const calls = [];
  const decoder = new TextDecoder();
  const started = Date.now();
  const handle = (line) => {
    if (!line.startsWith('data:')) return;
    const data = line.slice(5).trim();
    if (!data || data === '[DONE]') return;
    const ev = JSON.parse(data);
    onActivity?.();
    if (ev.type === 'response.output_text.delta' && ev.delta) { content += ev.delta; onContent?.(ev.delta); }
    else if (/^response\.reasoning(_summary)?_text\.delta$/.test(ev.type) && ev.delta) { thinking += ev.delta; onThinking?.(ev.delta); }
    else if (ev.type === 'response.output_item.done' && ev.item?.type === 'function_call') calls.push(ev.item);
    else if (ev.type === 'response.completed') usage = ev.response?.usage || null;
    else if (ev.type === 'response.failed' || ev.type === 'error') {
      const e = ev.response?.error || ev.error || ev;
      throw Object.assign(new Error(`ChatGPT: ${e.message || e.code || 'request failed'}${e.code ? ` (${e.code})` : ''}`), { code: e.code });
    }
  };
  for await (const part of body) {
    buf += decoder.decode(part, { stream: true });
    let nl;
    while ((nl = buf.indexOf('\n')) >= 0) { handle(buf.slice(0, nl).trim()); buf = buf.slice(nl + 1); }
  }
  handle(buf.trim());
  const tool_calls = calls.map((c) => { let args = {}; try { args = c.arguments ? JSON.parse(c.arguments) : {}; } catch { args = { _raw: c.arguments }; } return { function: { name: c.name, arguments: args } }; });
  const secs = (Date.now() - started) / 1000;
  return {
    content, thinking, tool_calls,
    stats: usage && { promptTokens: usage.input_tokens, cachedTokens: usage.input_tokens_details?.cached_tokens || 0, outputTokens: usage.output_tokens, ...(usage.output_tokens_details?.reasoning_tokens != null ? { reasoningTokens: usage.output_tokens_details.reasoning_tokens } : {}), tokensPerSec: secs ? +((usage.output_tokens || 0) / secs).toFixed(1) : null, promptPerSec: null },
  };
}

// One streamed turn on the owner's ChatGPT plan. Errors keep OpenAI's code; nothing switches to another billing path.
export async function chatChatGPT({ model, messages, tools, signal, onThinking, onContent, onActivity, effort = '', cacheKey = '' }, { fetchImpl = fetch } = {}) {
  const token = await accessToken({ fetchImpl });
  const res = await fetchImpl(`${RESOURCE}/responses`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: JSON.stringify(toResponsesRequest(model, messages, tools, { effort, cacheKey })), signal });
  if (!res.ok) {
    const text = await res.text();
    let j = {};
    try { j = JSON.parse(text); } catch { /* plain text */ }
    const code = j.error?.code || '';
    const why = code === 'subscription_sharing_usage_limit_exceeded' ? `Your ChatGPT plan limit for Ruvo is reached: see ${USAGE_URL}`
      : code === 'subscription_sharing_user_not_eligible' ? 'Your ChatGPT plan or workspace does not allow use in other apps.'
        : res.status === 401 ? 'ChatGPT did not accept the sign-in: sign in again in Settings → Cloud models.'
          : `ChatGPT error ${res.status}: ${String(j.error?.message || j.detail || text).slice(0, 300)}`;
    throw Object.assign(new Error(`${why}${code ? ` [${code}]` : ''}`), { code, status: res.status });
  }
  return readResponsesStream(res.body, { onThinking, onContent, onActivity });
}
