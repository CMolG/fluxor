#!/usr/bin/env node
// This machine's overrides of the project's active routing lockfile (JAVA-2609), for the autoloop's
// `routingOverrides.command`: it posts the machine's inventory (AUTOLOOP_INVENTORY: providers by name, never a key,
// and local models with their measured speed) to `POST /officium/v1/projects/<id>/autoloop/routing/overrides` with the
// account's heartbeat token, and prints the overrides as ONE JSON line: {baseMatrixHash, inventoryHash, cells:
// {<role::mod>: {target, executed, override, distance, degradedQuality, blockedBecause}}, diagnostics}, or `null` when
// the project has no active lockfile. A failure prints `null` and exits 1 with the reason on stderr.
import { isMainModule } from './cli-entry.mjs';
import { officiumApi, readConfig, readToken, UUID } from './officium-summons.mjs';

export async function routingOverrides({ env = process.env, fetchImpl = fetch } = {}) {
  let inventory;
  try {
    inventory = JSON.parse(env.AUTOLOOP_INVENTORY ?? '');
  } catch {
    return { ok: false, overrides: null, reason: 'AUTOLOOP_INVENTORY is not JSON' };
  }
  const token = readToken(env);
  if (!token) return { ok: false, overrides: null, reason: 'no heartbeat token on this machine' };
  const projectId = readConfig(env)?.project?.id;
  if (!UUID.test(projectId ?? '')) return { ok: false, overrides: null, reason: 'no project id in the backlog config' };
  let res;
  try {
    res = await fetchImpl(`${officiumApi(env)}/officium/v1/projects/${projectId}/autoloop/routing/overrides`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ providers: inventory.providers ?? [], local: inventory.local ?? [] }),
      signal: AbortSignal.timeout(20_000),
    });
  } catch {
    return { ok: false, overrides: null, reason: 'network error' };
  }
  if (res.status === 204) return { ok: true, overrides: null };
  if (!res.ok) return { ok: false, overrides: null, reason: `server answered ${res.status}` };
  const overrides = await res.json().catch(() => null);
  return overrides ? { ok: true, overrides } : { ok: false, overrides: null, reason: 'the server answered no JSON' };
}

if (isMainModule(import.meta)) {
  const { ok, overrides, reason } = await routingOverrides();
  console.log(JSON.stringify(overrides));
  if (!ok) {
    console.error(reason);
    process.exitCode = 1;
  }
}
