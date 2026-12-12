#!/usr/bin/env node
// Creates and saves this machine's Officium heartbeat token in one step (JAVA-2150), for a server
// where nobody pastes a setup command: Officium Local. It asks `POST /officium/v1/heartbeat/setup`
// for a one-time code, trades it at `/heartbeat/tokens/redeem` and writes the token to
// OFFICIUM_HEARTBEAT_TOKEN_FILE (default ~/.config/officium/heartbeat-token, mode 0600). Nothing
// is done when the saved token still works. The token never reaches argv or the output.
//
// Machine: --machine, else OFFICIUM_MACHINE, else the host name. API: as officium-summons.mjs.
// OFFICIUM_LOCAL_TOKEN, when set, is sent as the bearer the Local server asks of every route.
// Prints one line and exits 0 when a token is in place, 1 otherwise.
import { isMainModule } from './cli-entry.mjs';
import { chmodSync, mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { homedir, hostname } from 'node:os';
import { dirname, join } from 'node:path';
import { officiumApi, readToken } from './officium-summons.mjs';

/** The one-time code inside the setup command the server returns, or null. */
export const codeOf = (command) => /\bcode\\*"\s*:\s*\\*"([A-Za-z0-9_-]{8,})/.exec(command ?? '')?.[1] ?? null;

const json = (extra = {}) => ({ 'content-type': 'application/json', accept: 'application/json', ...extra });

/** Runs once; `fetchImpl` is injectable. Answers {ok, message}. */
export async function setup({ env = process.env, argv = [], fetchImpl = fetch } = {}) {
  const at = argv.indexOf('--machine');
  const machine = ((at >= 0 ? argv[at + 1] : env.OFFICIUM_MACHINE) || hostname()).replace(/["\\]/g, '').trim() || 'unnamed';
  const file = env.OFFICIUM_HEARTBEAT_TOKEN_FILE || join(homedir(), '.config', 'officium', 'heartbeat-token');
  const api = officiumApi(env);
  const bearer = env.OFFICIUM_LOCAL_TOKEN ? { authorization: `Bearer ${env.OFFICIUM_LOCAL_TOKEN.trim()}` } : {};
  const post = (path, body, headers) =>
    fetchImpl(`${api}/officium/v1/heartbeat${path}`, { method: 'POST', headers, body: body && JSON.stringify(body), signal: AbortSignal.timeout(20_000) });

  const kept = readToken({ ...env, OFFICIUM_HEARTBEAT_TOKEN_FILE: file });
  if (kept) {
    try {
      const res = await post('', { machine }, json({ authorization: `Bearer ${kept}` }));
      if (res.ok) return { ok: true, message: `kept the valid token already in ${file}` };
    } catch {
      return { ok: false, message: `cannot reach ${api}` };
    }
  }
  try {
    const made = await post('/setup', null, json(bearer));
    if (made.status === 401) return { ok: false, message: 'setup refused (401): set OFFICIUM_LOCAL_TOKEN to the server\'s token' };
    if (!made.ok) return { ok: false, message: `setup answered ${made.status}` };
    const code = codeOf((await made.json())?.command);
    if (!code) return { ok: false, message: 'the setup answer carried no code' };
    const redeemed = await post('/tokens/redeem', { code, machine }, json());
    if (!redeemed.ok) return { ok: false, message: `the code was refused (${redeemed.status}); codes work once, for 10 minutes` };
    const token = (await redeemed.json())?.token;
    if (typeof token !== 'string' || !token) return { ok: false, message: 'the redeem answer carried no token' };
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(`${file}.tmp`, `${token}\n`, { mode: 0o600 });
    renameSync(`${file}.tmp`, file);
    chmodSync(file, 0o600);
    return { ok: true, message: `token for ${machine} saved to ${file}` };
  } catch {
    return { ok: false, message: `cannot reach ${api}` };
  }
}

if (isMainModule(import.meta)) {
  const { ok, message } = await setup({ argv: process.argv.slice(2) });
  (ok ? console.log : console.error)(`Officium heartbeat: ${message}`);
  process.exitCode = ok ? 0 : 1;
}
