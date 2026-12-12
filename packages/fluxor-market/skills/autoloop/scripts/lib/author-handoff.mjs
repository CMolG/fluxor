import { existsSync, readFileSync } from 'node:fs';
import { runAgent } from '../officium-agent.mjs';
import { decideAuthorHandoff } from './author-window.mjs';
import { handoffQuery, handoffRows } from './handoff-board.mjs';
import { list } from './claims.mjs';
import { readinessDecision } from './ready-pick.mjs';
import { writeAtomic } from './supervisor.mjs';

/** Recheck the board after the plan write. Only exact fields from the authenticated receipt can authorize a build. */
export async function authorNext(worker, key, { expectedVersion, env = process.env, read = runAgent } = {}) {
  const { ctx } = worker;
  const marker = ctx.fs(`${ctx.root}/${ctx.config.relaunchMarker}`);
  const holdsClaim = () => list(worker.claimsDir(), { ttlMs: worker.ttlMs() })
    .some(c => !c.stale && c.key === key && c.slot === worker.slotId());
  if (!ctx.config.contextEconomy?.authorWindow || !key || key !== env.AUTOLOOP_AUTHOR_WINDOW || key !== worker.pick || !holdsClaim())
    throw new Error('author-next requires this author session and its active claim on the assigned card.');
  if (!Number.isSafeInteger(expectedVersion) || expectedVersion < 0)
    throw new Error('author-next requires the card version returned by the move to To do.');
  const pending = { decision: 'handoff', reason: 'this session has already requested a relaunch' };
  if (existsSync(marker)) return pending;
  let result, original;
  try {
    const isolated = ctx.readJson?.(ctx.harness + '/config/backlog.json')?.officiumAccess === 'isolated-agent';
    const receipt = await read({ operation: 'cards.search', params: handoffQuery([key]),
      question: isolated ? 'Does this card have an actionable implementation run or an outstanding hold?' : '',
      fields: ['/items/0/status', '/items/0/blocked', '/items/0/runConfig', '/items/0/openRequests'] });
    original = receipt.original;
    const verified = receipt.status === 'read' && receipt.agent?.status === (isolated ? 'completed' : 'not-requested');
    const card = verified ? handoffRows(JSON.parse(readFileSync(original, 'utf8')), [key])?.get(key) : null;
    result = decideAuthorHandoff(card, { key, expectedVersion, model: env.AUTOLOOP_RUN_MODEL, effort: env.AUTOLOOP_RUN_EFFORT, tier: env.AUTOLOOP_TOOL_TIER });
    const command = ctx.config.pickRun?.readinessCommand;
    if (result.decision === 'build' && command) {
      const base = Object.fromEntries(['AUTOLOOP_MACHINE', 'AUTOLOOP_PHASES', 'AUTOLOOP_CARDS']
        .filter(name => env[name] !== undefined).map(name => [name, env[name]]));
      const readiness = await worker.ask(command, { ...base, AUTOLOOP_CARD: key });
      if (readinessDecision(readiness, base, key) !== true ||
          (readiness.version != null && readiness.version !== expectedVersion)) {
        result = { decision: 'handoff', reason: 'configured readiness does not confirm the planned card' };
      }
    }
  } catch {
    result = { decision: 'handoff', reason: 'authoritative card lookup unavailable' };
  }
  if (!holdsClaim()) return { decision: 'handoff', reason: 'the slot lost its claim during the board lookup' };
  if (existsSync(marker)) return pending;
  if (result.decision !== 'build') writeAtomic(marker, { reselect: key, at: new Date().toISOString() });
  return { ...result, ...(original ? { original } : {}) };
}
