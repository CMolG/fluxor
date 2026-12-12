// An OAuth bearer for scripts on the LOCAL API: dev login, dynamic client registration, PKCE, consent, token.
// A port of packages/apps/officium/e2e-api/mcp-helper.ts. `api` is the local API base URL; never production.
import { createHash, randomBytes } from 'node:crypto';

const b64 = (n) => randomBytes(n).toString('base64url');

async function must(res, step) {
  if (!res.ok) throw new Error(`${step} failed: ${res.status} ${await res.text()}`);
  return res;
}

/** Returns { accessToken, refreshToken, session }. `doFetch` is injectable for tests. */
export async function getBearer({ api, email = 'proving-ground@javadaba.dev', scopes = ['officium:read', 'officium:write'], doFetch = fetch }) {
  const resource = `${api}/officium/mcp`;
  const login = await must(await doFetch(`${api}/account/v1/auth/dev-login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email }) }), 'dev login');
  const session = /jdb_session=([^;]+)/.exec(login.headers.get('set-cookie') ?? '')?.[1];
  if (!session) throw new Error('dev login set no jdb_session cookie');
  const cookie = { cookie: `jdb_session=${session}` };
  const redirectUri = `http://127.0.0.1:${51000 + Math.floor(Math.random() * 4000)}/callback`;
  const reg = await must(await doFetch(`${api}/oauth/v1/register`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ client_name: 'proving-ground', redirect_uris: [redirectUri] }) }), 'register');
  const { client_id: clientId } = await reg.json();
  const verifier = b64(32);
  const q = new URLSearchParams({ client_id: clientId, redirect_uri: redirectUri, response_type: 'code', state: `state-${b64(8)}`, code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256', resource, scope: scopes.join(' ') });
  const auth = await doFetch(`${api}/oauth/v1/authorize?${q}`, { headers: cookie, redirect: 'manual' });
  if (auth.status !== 302) throw new Error(`authorize expected 302, got ${auth.status}`);
  const requestId = new URL(auth.headers.get('location'), 'http://placeholder.invalid').searchParams.get('request');
  if (!requestId) throw new Error('authorize redirect carried no request id');
  const decision = await must(await doFetch(`${api}/oauth/v1/authorization-requests/${requestId}/decision`, { method: 'POST', headers: { ...cookie, 'content-type': 'application/json' }, body: JSON.stringify({ approve: true }) }), 'consent decision');
  const code = new URL((await decision.json()).redirectTo).searchParams.get('code');
  if (!code) throw new Error('decision carried no code');
  const form = new URLSearchParams({ grant_type: 'authorization_code', client_id: clientId, code, code_verifier: verifier, redirect_uri: redirectUri, resource });
  const tok = await must(await doFetch(`${api}/oauth/v1/token`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: form }), 'token');
  const body = await tok.json();
  return { accessToken: body.access_token, refreshToken: body.refresh_token, session };
}
