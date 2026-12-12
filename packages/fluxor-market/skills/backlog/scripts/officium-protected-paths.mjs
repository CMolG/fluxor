#!/usr/bin/env node
// The autoloop's protected paths reader on Officium (card://JAVA-2159), for its `protectedPaths.command`: it reports the
// paths a card's branch changed (`AUTOLOOP_CHANGED_PATHS_FILE`, one per line) to the tracker, which judges them against
// the project's list, and prints ONE JSON line:
//
//   {"held": true | false, "request": "<what the person is asked>"}
//
// A failure prints nothing parseable and exits 1 with the reason on stderr, so the gate fails closed (the integration
// stops). The heartbeat token never reaches argv or the output; token, API and project id are read as
// officium-summons.mjs reads them.
import { isMainModule } from './cli-entry.mjs';
import { readFileSync } from 'node:fs';
import { officiumApi, readConfig, readToken, UUID } from './officium-summons.mjs';

const fail = (reason) => ({ ok: false, reason });

/** Runs once and returns `{ok, held, request}` or `{ok: false, reason}`. `fetchImpl` is injectable. */
export async function reportPaths({ env = process.env, fetchImpl = fetch } = {}) {
  const key = (env.AUTOLOOP_CARD ?? '').split(',')[0].trim();
  if (!key) return fail('no card: AUTOLOOP_CARD is empty');
  const token = readToken(env);
  if (!token) return fail("no heartbeat token on this machine (run the backlog's heartbeat.setup once)");
  const projectId = readConfig(env)?.project?.id;
  if (!UUID.test(projectId ?? '')) return fail('no project id in the backlog config');
  let paths;
  try {
    paths = readFileSync(env.AUTOLOOP_CHANGED_PATHS_FILE ?? '', 'utf8').split('\n').filter(Boolean);
  } catch {
    return fail('the changed paths file cannot be read');
  }
  let res;
  try {
    res = await fetchImpl(`${officiumApi(env)}/officium/v1/projects/${projectId}/cards/${encodeURIComponent(key)}/changed-paths`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        paths,
        truncated: env.AUTOLOOP_CHANGED_PATHS_TRUNCATED === '1',
        head: env.AUTOLOOP_CHANGED_HEAD || null,
      }),
      signal: AbortSignal.timeout(20_000),
    });
  } catch {
    return fail('network error');
  }
  if (res.status === 401 || res.status === 403) return fail(`refused (${res.status}): check the heartbeat token`);
  if (!res.ok) return fail(`server answered ${res.status}`);
  let body;
  try {
    body = await res.json();
  } catch {
    return fail('the server answered no JSON');
  }
  if (typeof body?.held !== 'boolean') return fail('the server answered no verdict');
  return { ok: true, held: body.held, request: body.request ?? null };
}

if (isMainModule(import.meta)) {
  const result = await reportPaths();
  if (result.ok) {
    console.log(JSON.stringify({ held: result.held, ...(result.request ? { request: result.request } : {}) }));
  } else {
    console.error(result.reason);
    process.exitCode = 1;
  }
}
