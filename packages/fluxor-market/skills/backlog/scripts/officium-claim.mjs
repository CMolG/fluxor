#!/usr/bin/env node
// A machine's lease on a unit of work, on the server (JAVA-2188): `claim <KEY>` asks
// `POST /officium/v1/projects/<id>/autoloop/claims {machine, card}` and `release <KEY>` sends
// `DELETE .../autoloop/claims/<KEY>?machine=`. It prints ONE JSON line, whatever happens:
//
//   {"held": true|false, "key": "<unit>"|null, "holder": "<machine>"|null}
//
// Exit 0 when the machine holds the unit (or released it), 2 when another machine's lease is live (the line names the
// holder: take another card), 1 on any failure (the reason on stderr; the lease is then unknown, so the local claim
// stands). The lease lapses 15 minutes after the machine's last heartbeat, so a dead machine frees its unit.
// Machine: --machine, else AUTOLOOP_MACHINE, else OFFICIUM_MACHINE. Token, API and project id as officium-summons.mjs.
import { isMainModule } from './cli-entry.mjs';
import { officiumApi, readConfig, readToken, UUID } from './officium-summons.mjs';

const fail = (reason) => ({ ok: false, exit: 1, line: { held: false, key: null, holder: null }, reason });
const text = (v) => (typeof v === 'string' && v.trim() ? v.trim() : null);

/** Runs once and returns {exit, line, reason}. `fetchImpl` is injectable. */
export async function claimUnit({ env = process.env, argv = [], fetchImpl = fetch } = {}) {
  const [verb, card] = argv;
  const at = argv.indexOf('--machine');
  const machine = (at >= 0 ? argv[at + 1] : env.AUTOLOOP_MACHINE || env.OFFICIUM_MACHINE)?.trim();
  if (!['claim', 'release'].includes(verb) || !card || card.startsWith('--')) return fail('usage: claim|release <KEY> [--machine <name>]');
  if (!machine) return fail('no machine (--machine, AUTOLOOP_MACHINE or OFFICIUM_MACHINE)');
  const token = readToken(env);
  if (!token) return fail('no heartbeat token on this machine');
  const config = readConfig(env);
  const projectId = config?.project?.id;
  if (!UUID.test(projectId ?? '')) return fail('no project id in the backlog config');
  const base = `${officiumApi(env, config)}/officium/v1/projects/${projectId}/autoloop/claims`;
  const headers = { authorization: `Bearer ${token}`, 'content-type': 'application/json' };
  const request = verb === 'claim'
    ? { url: base, init: { method: 'POST', headers, body: JSON.stringify({ machine, card }) } }
    : { url: `${base}/${encodeURIComponent(card)}?machine=${encodeURIComponent(machine)}`, init: { method: 'DELETE', headers } };
  let res;
  try {
    res = await fetchImpl(request.url, { ...request.init, signal: AbortSignal.timeout(20_000) });
  } catch {
    return fail('network error');
  }
  if (res.status === 204) return { exit: 0, line: { held: false, key: card, holder: null } };
  if (res.status !== 200 && res.status !== 409) return fail(`server answered ${res.status}`);
  const body = await res.json().catch(() => null);
  const held = res.status === 200;
  return { exit: held ? 0 : 2, line: { held, key: text(body?.key), holder: text(body?.holder) } };
}

if (isMainModule(import.meta)) {
  const { exit, line, reason } = await claimUnit({ argv: process.argv.slice(2) });
  console.log(JSON.stringify(line));
  if (reason) console.error(reason);
  process.exitCode = exit;
}
