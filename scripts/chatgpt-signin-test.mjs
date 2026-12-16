// Sign in with ChatGPT (server/chatgpt.js), against a stand-in OpenAI with real RSA-signed ID tokens: the official
// open-source registration flow, checks that refuse a forged or mismatched sign-in, encrypted token storage, refresh,
// revocation on sign-out, the Responses request/stream format, the per-call permission gate, and agents kept out of
// the token file. No real OpenAI call.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'chatgpt-'));
process.env.AGENT_STUDIO_CLOUD_KEYS_FILE = path.join(os.tmpdir(), `cloud-keys-test-${process.pid}.dat`); // never the owner's real keys
process.env.AGENT_STUDIO_CHATGPT_AUTH_FILE = path.join(tmp, 'chatgpt-auth.dat');
process.env.AGENT_STUDIO_MASTER_KEY_FILE = path.join(tmp, 'master.key'); // Linux/macOS: never the real one
process.env.AGENT_STUDIO_CHATGPT_HOST_FILE = path.join(tmp, 'chatgpt-host.json');
process.env.AGENT_STUDIO_SETTINGS_FILE = path.join(tmp, 'settings.json');
process.env.AGENT_STUDIO_CLOUD_CONSENT_FILE = path.join(tmp, 'cloud-consent.json');
const g = await import('../server/chatgpt.js');
const cloud = await import('../server/cloud.js');
const { isSecretPath } = await import('../server/tools.js');
let failed = 0;
const check = (name, ok, info = '') => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : ' ' + info}`); if (!ok) failed++; };
const b64url = (b) => Buffer.from(b).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

// A signing key and ID tokens like OpenAI's.
const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const jwk = { ...publicKey.export({ format: 'jwk' }), kid: 'k1', alg: 'RS256', use: 'sig' };
const idToken = (claims, key = privateKey) => {
  const h = b64url(JSON.stringify({ alg: 'RS256', kid: 'k1', typ: 'JWT' })), p = b64url(JSON.stringify(claims));
  return `${h}.${p}.${b64url(crypto.sign('RSA-SHA256', Buffer.from(`${h}.${p}`), key))}`;
};
const NOW = Date.now();
const base = { iss: 'https://auth.openai.com', aud: 'oaiapp_test1', exp: Math.floor(NOW / 1000) + 3600, sub: 'user-sub-1', email: 'owner@example.test', nonce: 'n1' };
const jwks = { keys: [jwk] };

// Pure parts.
const p = g.pkce();
check('PKCE challenge is the base64url SHA-256 of the verifier', p.challenge === b64url(crypto.createHash('sha256').update(p.verifier).digest()));
const first = new URL(g.authorizeUrl({ redirectUri: 'http://127.0.0.1:1455/auth/callback', state: 's', nonce: 'n', challenge: 'c', host: 'urn:uuid:x' }));
check('first sign-in: dynamic_agent_client, app name, host id, plan scopes, resource, S256', first.origin + first.pathname === 'https://auth.openai.com/api/accounts/authorize' && first.searchParams.get('client_id') === 'dynamic_agent_client' && first.searchParams.get('agent_name_hint') === 'Ruvo' && first.searchParams.get('ext_agent_host_id') === 'urn:uuid:x' && first.searchParams.get('scope') === 'openid profile email offline_access resource.invoke chatgpt.tokens.use.direct' && first.searchParams.get('resource') === 'https://api.openai.com/v1' && first.searchParams.get('code_challenge_method') === 'S256' && first.searchParams.get('response_type') === 'code');
const again = new URL(g.authorizeUrl({ clientId: 'oaiapp_test1', redirectUri: 'http://127.0.0.1:1455/auth/callback', state: 's', nonce: 'n', challenge: 'c', host: 'urn:uuid:x', idTokenHint: 'IDT', loginHint: 'owner@example.test' }));
check('returning sign-in: the issued client id, no app name, hints', again.searchParams.get('client_id') === 'oaiapp_test1' && !again.searchParams.has('agent_name_hint') && again.searchParams.get('id_token_hint') === 'IDT' && again.searchParams.get('login_hint') === 'owner@example.test');
check('host id is an opaque urn:uuid, stable', /^urn:uuid:[0-9a-f-]{36}$/.test(g.hostId()) && g.hostId() === g.hostId());

const verify = (claims, opts = {}) => g.verifyIdToken(idToken(claims, opts.key), { clientId: 'oaiapp_test1', nonce: 'n1', jwks, now: NOW }).then(() => 'ok', (e) => e.message);
check('a valid ID token passes', (await verify(base)) === 'ok');
check('another app\'s token is refused', /another app/.test(await verify({ ...base, aud: 'oaiapp_other' })));
check('a token from another sign-in (nonce) is refused', /does not belong/.test(await verify({ ...base, nonce: 'n2' })));
check('a forged signature is refused', /signature is not valid/.test(await verify(base, { key: crypto.generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey })));
check('an expired token is refused', /expired/.test(await verify({ ...base, exp: Math.floor(NOW / 1000) - 3600 })));
check('another issuer is refused', /another issuer/.test(await verify({ ...base, iss: 'https://evil.example' })));

// The whole sign-in against a stand-in OpenAI.
const calls = [];
let tokenReply = null;
const fakeFetch = async (url, init = {}) => {
  const u = String(url);
  calls.push({ url: u, body: String(init.body || '') });
  const json = (o, status = 200) => ({ ok: status < 300, status, json: async () => o, text: async () => JSON.stringify(o) });
  if (u.endsWith('/.well-known/openid-configuration')) return json({ jwks_uri: 'https://auth.openai.com/jwks', revocation_endpoint: 'https://auth.openai.com/oauth/revoke' });
  if (u === 'https://auth.openai.com/jwks') return json(jwks);
  if (u === 'https://auth.openai.com/api/accounts/oauth/token') return tokenReply(new URLSearchParams(String(init.body)));
  if (u === 'https://auth.openai.com/oauth/revoke') return { ok: true, status: 200, json: async () => ({}), text: async () => '' };
  if (u === 'https://api.openai.com/v1/models') return json({ models: [{ slug: 'gpt-6.1-sol', display_name: 'GPT-6.1 Sol', visibility: 'list' }, { slug: 'hidden', visibility: 'hide' }] });
  return json({ error: 'unexpected ' + u }, 404);
};
let nonceSeen = '';
tokenReply = (form) => ({ ok: true, status: 200, json: async () => ({}), text: async () => JSON.stringify({ access_token: 'AT-1-secret', refresh_token: 'RT-1-secret', id_token: idToken({ ...base, nonce: nonceSeen }), token_type: 'Bearer', expires_in: 3600, scope: 'chatgpt.tokens.use.direct email offline_access openid profile resource.invoke', _form: Object.fromEntries(form) }) });
let done = null;
const finished = new Promise((r) => { done = r; });
const { url } = await g.startSignIn({ openBrowser: false, port: 0, fetchImpl: fakeFetch, onDone: (e) => done(e) });
const au = new URL(url);
nonceSeen = au.searchParams.get('nonce');
const redirect = au.searchParams.get('redirect_uri');
check('the callback listens on 127.0.0.1 only, at /auth/callback', /^http:\/\/127\.0\.0\.1:\d+\/auth\/callback$/.test(redirect), redirect);
const bad = await fetch(`${redirect}?code=c1&state=WRONG&client_id=oaiapp_test1`).then((r) => r.text());
check('a callback with the wrong state is refused and nothing is saved', /did not match/.test(bad) && !g.status().signedIn, bad.slice(0, 200));
// The wrong state ended that attempt; start again and complete it.
const finished2 = new Promise((r) => { done = r; });
const { url: url2 } = await g.startSignIn({ openBrowser: false, port: 0, fetchImpl: fakeFetch, onDone: (e) => done(e) });
const au2 = new URL(url2);
nonceSeen = au2.searchParams.get('nonce');
await fetch(`${au2.searchParams.get('redirect_uri')}?code=c2&state=${au2.searchParams.get('state')}&client_id=oaiapp_test1&scope=chatgpt.tokens.use.direct`).then((r) => r.text());
const err = await finished2;
check('sign-in completes', err === null && g.status().signedIn && g.status().planEnabled && g.status().email === 'owner@example.test', String(err?.message));
const exch = calls.find((c) => c.url.endsWith('/oauth/token'));
const ef = new URLSearchParams(exch.body);
check('the code exchange uses the issued client id, the PKCE verifier, the same redirect and the resource; no secret', ef.get('grant_type') === 'authorization_code' && ef.get('client_id') === 'oaiapp_test1' && ef.get('code') === 'c2' && ef.get('code_verifier')?.length === 43 && ef.get('redirect_uri') === au2.searchParams.get('redirect_uri') && ef.get('resource') === 'https://api.openai.com/v1' && !ef.has('client_secret'));
const onDisk = fs.readFileSync(process.env.AGENT_STUDIO_CHATGPT_AUTH_FILE, 'utf8');
check('tokens are stored encrypted (no token text in the file)', !onDisk.includes('AT-1-secret') && !onDisk.includes('RT-1-secret') && (process.platform === 'win32' ? /^dpapi:/ : /^aesgcm:/).test(onDisk));
check('the status Settings shows has no token', !JSON.stringify(g.status()).includes('secret'));
await finished; // the first attempt's onDone already fired

// Models and the per-call gate.
const models = await g.listModels({ fetchImpl: fakeFetch });
check('the account\'s model catalog (listed ones only)', models.length === 1 && models[0].slug === 'gpt-6.1-sol');
cloud.setChatGPTStatusForTests(g.status);
check('cloud off: blocked', /turned off/.test(cloud.cloudBlock('cloud:chatgpt/gpt-6.1-sol')));
cloud.setCloudEnabled(true);
check('cloud on but no permission: blocked, nothing sent', /permission/.test(cloud.cloudBlock('cloud:chatgpt/gpt-6.1-sol')));
cloud.setConsent('chatgpt', true);
check('permission + plan sign-in: usable, and listed as a model', cloud.cloudBlock('cloud:chatgpt/gpt-6.1-sol') === '' && cloud.cloudModels().some((m) => m.name === 'cloud:chatgpt/gpt-6.1-sol' && m.ready));
cloud.setConsent('chatgpt', false);
check('revoking the permission blocks the very next call', /permission/.test(cloud.cloudBlock('cloud:chatgpt/gpt-6.1-sol')));
cloud.setConsent('chatgpt', true);
check('"chatgpt" can\'t be added as a key-based provider', await Promise.resolve().then(() => cloud.setProvider('chatgpt', { baseUrl: 'https://x.example', keyEnv: 'X' })).then(() => false, (e) => /built-in/.test(e.message)));

// Responses request and stream.
const req = g.toResponsesRequest('gpt-6.1-sol', [
  { role: 'system', content: 'You are an agent.' }, { role: 'user', content: 'Weather?' },
  { role: 'assistant', content: '', tool_calls: [{ id: 'call_1_0', type: 'function', function: { name: 'weather', arguments: '{"location":"Springfield"}' } }] },
  { role: 'tool', tool_call_id: 'call_1_0', content: '68F' },
], [{ type: 'function', function: { name: 'weather', description: 'Weather now', parameters: { type: 'object', properties: { location: { type: 'string' } } } } }]);
check('request: store false, stream true, system text as instructions (no system item)', req.store === false && req.stream === true && req.instructions === 'You are an agent.' && !req.input.some((i) => i.role === 'system'));
check('request: no unsupported fields', !['temperature', 'max_output_tokens', 'previous_response_id', 'metadata', 'user', 'top_p'].some((k) => k in req));
check('request: history as input items (user, function_call, function_call_output)', req.input[0].content[0].text === 'Weather?' && req.input[1].type === 'function_call' && req.input[1].call_id === 'call_1_0' && req.input[2].type === 'function_call_output' && req.input[2].output === '68F');
check('request: tools grouped in a namespace', req.tools[0].type === 'namespace' && req.tools[0].tools[0].name === 'weather' && req.tools[0].tools[0].type === 'function');
const sse = [
  { type: 'response.reasoning_summary_text.delta', delta: 'Checking. ' },
  { type: 'response.output_text.delta', delta: 'It is ' }, { type: 'response.output_text.delta', delta: '68F.' },
  { type: 'response.output_item.done', item: { type: 'function_call', call_id: 'c9', name: 'weather', namespace: 'agent_studio', arguments: '{"location":"Tokyo"}' } },
  { type: 'response.completed', response: { usage: { input_tokens: 120, output_tokens: 9, input_tokens_details: { cached_tokens: 100 } } } },
].map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join('');
const out = await g.readResponsesStream([new TextEncoder().encode(sse)]);
check('stream: text, reasoning, tool call and usage in Ruvo\'s reply shape', out.content === 'It is 68F.' && out.thinking === 'Checking. ' && out.tool_calls[0].function.name === 'weather' && out.tool_calls[0].function.arguments.location === 'Tokyo' && out.stats.promptTokens === 120 && out.stats.cachedTokens === 100);
const failing = await g.readResponsesStream([new TextEncoder().encode(`data: ${JSON.stringify({ type: 'response.failed', response: { error: { code: 'subscription_sharing_usage_limit_exceeded', message: 'limit' } } })}\n\n`)]).then(() => '', (e) => e.message);
check('stream: a failed response is an error with OpenAI\'s code', /subscription_sharing_usage_limit_exceeded/.test(failing), failing);

// Refresh near expiry, then a terminal refresh error.
tokenReply = (form) => ({ ok: true, status: 200, json: async () => ({}), text: async () => JSON.stringify({ access_token: 'AT-2-secret', refresh_token: 'RT-2-secret', expires_in: 3600, _grant: form.get('grant_type'), _rt: form.get('refresh_token') }) });
const soon = NOW + 3590 * 1000; // within the 90 s window
check('an access token about to expire is refreshed (and the refresh token rotates)', (await g.accessToken({ fetchImpl: fakeFetch, now: soon })) === 'AT-2-secret');
const rf = new URLSearchParams(calls.filter((c) => c.url.endsWith('/oauth/token')).at(-1).body);
check('...using the issued client id, the saved refresh token and the resource', rf.get('grant_type') === 'refresh_token' && rf.get('client_id') === 'oaiapp_test1' && rf.get('refresh_token') === 'RT-1-secret' && rf.get('resource') === 'https://api.openai.com/v1');

// Sign out: revoke at OpenAI, delete the tokens, keep the registration for next time.
const so = await g.signOut({ fetchImpl: fakeFetch });
const rv = new URLSearchParams(calls.find((c) => c.url.endsWith('/oauth/revoke')).body);
check('sign-out revokes the refresh token at OpenAI', so.revoked && rv.get('token') === 'RT-2-secret' && rv.get('token_type_hint') === 'refresh_token' && rv.get('client_id') === 'oaiapp_test1');
check('...and deletes the tokens (signed out), keeping the client id for the next sign-in', !g.status().signedIn && g.loadAuth()?.client_id === 'oaiapp_test1' && !g.loadAuth()?.refresh_token);
check('signed out: ChatGPT models are blocked', /Not signed in/.test(cloud.cloudBlock('cloud:chatgpt/gpt-6.1-sol')));
check('after the owner\'s own sign-out, ChatGPT models are not listed', !g.status().showSavedModels && !cloud.cloudModels().some((m) => /^cloud:chatgpt\//.test(m.name)));

// ChatGPT ends the sign-in (a refresh is refused): the models stay listed, unavailable, saying to sign in again
// (2026-12-16: they silently vanished from the model picker).
tokenReply = (form) => ({ ok: true, status: 200, json: async () => ({}), text: async () => JSON.stringify({ access_token: 'AT-3-secret', refresh_token: 'RT-3-secret', id_token: idToken({ ...base, nonce: nonceSeen }), token_type: 'Bearer', expires_in: 3600, scope: 'chatgpt.tokens.use.direct email offline_access openid profile resource.invoke' }) });
const finished3 = new Promise((r) => { done = r; });
const { url: url3 } = await g.startSignIn({ openBrowser: false, port: 0, fetchImpl: fakeFetch, onDone: (e) => done(e) });
const au3 = new URL(url3);
nonceSeen = au3.searchParams.get('nonce');
await fetch(`${au3.searchParams.get('redirect_uri')}?code=c3&state=${au3.searchParams.get('state')}&client_id=oaiapp_test1&scope=chatgpt.tokens.use.direct`).then((r) => r.text());
check('signing in again works', (await finished3) === null && g.status().signedIn);
await g.listModels({ fetchImpl: fakeFetch });
tokenReply = () => ({ ok: false, status: 400, json: async () => ({ error: 'invalid_grant' }), text: async () => JSON.stringify({ error: 'invalid_grant' }) });
const ended = await g.accessToken({ fetchImpl: fakeFetch, now: Date.now() + 7200 * 1000 }).then(() => '', (e) => e.message);
check('a refused refresh ends the sign-in', /sign in again/.test(ended) && !g.status().signedIn && g.status().endedByChatGPT, ended);
const listed = cloud.cloudModels().find((m) => m.name === 'cloud:chatgpt/gpt-6.1-sol');
check('...and its models stay listed as unavailable, saying to sign in again', !!listed && !listed.ready && /sign in again/.test(listed.blocked) && /sign in again/.test(cloud.cloudBlock('cloud:chatgpt/gpt-6.1-sol')), JSON.stringify(listed));
check('...with no token left to use', !g.loadAuth()?.access_token && !g.loadAuth()?.refresh_token);

// Agents can't touch the token file.
const data = path.resolve(new URL('../data', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));
check('the token file is a secret to every agent tool', isSecretPath(path.join(data, 'chatgpt-auth.dat')) && isSecretPath(path.join(data, 'chatgpt-auth.dat.tmp')) && !isSecretPath(path.join(data, 'settings.json')));
fs.rmSync(tmp, { recursive: true, force: true });
console.log(failed ? `\n${failed} check(s) failed` : '\nall checks passed');
process.exitCode = failed ? 1 : 0;
