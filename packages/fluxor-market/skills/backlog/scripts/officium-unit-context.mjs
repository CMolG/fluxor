#!/usr/bin/env node
// What a loop session reads before it works (JAVA-2604), for the autoloop's `unitContext.command`: it asks
// `GET /officium/v1/projects/<id>/autoloop/context?card=<AUTOLOOP_CARD>` with the account's heartbeat token and prints
// ONE JSON line, whatever happens:
//
//   {"epic": "<KEY>" | null, "pack": "<markdown>" | null, "checkpoint": {key, title, status, description, actionPlan} | null,
//    "excludedMods": ["<mod id>", ...]}
//
// The launcher puts the pack in the session's system prompt (the same bytes for every phase of one epic) and the
// checkpoint first in its user message. A failure prints nulls and exits 1 with the reason on stderr; the token never
// reaches argv or the output. Token, API and project id are read as officium-summons.mjs reads them.
import { isMainModule } from './cli-entry.mjs';
import { officiumApi, readConfig, readToken, UUID } from './officium-summons.mjs';

const NONE = { epic: null, pack: null, checkpoint: null };
const fail = (reason) => ({ ok: false, ...NONE, reason });
const text = (v) => (typeof v === 'string' && v.trim() ? v : null);

export async function unitContext({ env = process.env, fetchImpl = fetch } = {}) {
  const card = env.AUTOLOOP_CARD?.trim();
  if (!card) return fail('no AUTOLOOP_CARD');
  const token = readToken(env);
  if (!token) return fail('no heartbeat token on this machine');
  const projectId = readConfig(env)?.project?.id;
  if (!UUID.test(projectId ?? '')) return fail('no project id in the backlog config');
  let res;
  try {
    res = await fetchImpl(`${officiumApi(env)}/officium/v1/projects/${projectId}/autoloop/context?card=${encodeURIComponent(card)}`, {
      headers: { authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(20_000),
    });
  } catch {
    return fail('network error');
  }
  if (!res.ok) return fail(`server answered ${res.status}`);
  const body = await res.json().catch(() => null);
  if (!body) return fail('the server answered no JSON');
  const c = body.checkpoint;
  return {
    ok: true,
    epic: text(body.epic),
    pack: text(body.pack),
    checkpoint: c && text(c.key)
      ? {
          key: c.key, title: text(c.title), status: text(c.status), description: text(c.description), actionPlan: text(c.actionPlan),
          // card://JAVA-2613: what the supervisor reads before it spawns.
          ...(Number.isInteger(c.version) ? { version: c.version } : {}),
          ...(Number.isInteger(c.priorFailures) ? { priorFailures: c.priorFailures } : {}),
        }
      : null,
    // card://JAVA-2611: the mods the unit's phase never mounts.
    excludedMods: Array.isArray(body.excludedMods) ? body.excludedMods.filter((m) => typeof m === 'string') : [],
    // card://JAVA-2613: the epic's checkpoint keys, whose commits never make this one stale.
    siblings: Array.isArray(body.siblings) ? body.siblings.filter((k) => typeof k === 'string') : [],
    // card://JAVA-2614: a checkpoint back in work after a P0/P1 send-back is a focused remediation.
    remediation: body.remediation && /^P[01]$/.test(body.remediation.severity ?? '')
      ? { severity: body.remediation.severity, reasons: Array.isArray(body.remediation.reasons) ? body.remediation.reasons : [], findings: text(body.remediation.findings), plan: Array.isArray(body.remediation.plan) ? body.remediation.plan : [] }
      : null,
  };
}

if (isMainModule(import.meta)) {
  const { ok, epic, pack, checkpoint, excludedMods = [], siblings = [], remediation = null, reason } = await unitContext();
  console.log(JSON.stringify({ epic, pack, checkpoint, excludedMods, siblings, remediation }));
  if (!ok) {
    console.error(reason);
    process.exitCode = 1;
  }
}
