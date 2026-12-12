import { CARD_KEY, releaseLease } from './pick-run.mjs';
import { handoffRows, handoffReady } from './handoff-board.mjs';

function inLane(data, allowed) {
  if (!allowed) return true;
  const phases = allowed.split(',');
  if (data.status === 'doing') return phases.includes('todo');
  if (['refine', 'todo', 'ready', 'review'].includes(data.status)) return phases.includes(data.status);
  if (data.phase === 'action') return phases.includes('todo') || phases.includes('ready');
  return !data.phase || phases.includes(data.phase);
}

export function readinessDecision(data, base, key) {
  if (!data || (data.key && data.key !== key) || typeof data.ready !== 'boolean') return null;
  if (!inLane(data, base.AUTOLOOP_PHASES)) return false;
  return data.ready && !['done', 'rejected'].includes(data.status) && !(base.AUTOLOOP_CARDS && data.status === 'deploy');
}

// A tracker read is distinct from a lease. An unavailable read leaves the existing worktree alone.
async function readiness(command, deps, base, key) {
  if (!command) return true;
  try {
    const result = await deps.runLiaison(command, { ...base, AUTOLOOP_CARD: key });
    return readinessDecision(JSON.parse(result?.stdout ?? 'null'), base, key);
  } catch { return null; }
}

/** A bounded batch follows only its members. An unbounded pick keeps the tracker's own ranking and leases. */
export async function readyPick(ctx, deps, slot, { base, handedOut, cooled, cards, claimed, handoffs = new Map() }, ask) {
  const command = ctx.config.pickRun.readinessCommand;
  const parked = { picked: null, claimed, parked: true, retryOnChange: true };
  const held = claimed ?? (slot.keepRun ? slot.unitKey : null);
  if (cards && held && !cards.includes(held)) return parked;
  const machine = { AUTOLOOP_MACHINE: base.AUTOLOOP_MACHINE };
  const release = key => releaseLease(deps, ctx.config, key, machine);
  const excluded = new Set([...(deps.liveClaims?.() ?? []), ...handedOut, ...cooled]);
  const refused = [];
  const groupCommand = ctx.config.contextEconomy?.authorWindow?.handoffCommand;
  const read = async key => {
    if (groupCommand && !key.includes('@')) {
      if (!handoffs.has(key)) {
        const keys = [key, ...(cards ?? []).filter(k => k !== key && !k.includes('@') && !handoffs.has(k))].slice(0, 50);
        let rows = null;
        try {
          const r = await deps.runLiaison(groupCommand, { ...base, AUTOLOOP_CARDS: keys.join(',') });
          rows = handoffRows(JSON.parse(r?.stdout ?? 'null'), keys);
        } catch { /* Older trackers can still answer the configured readiness check. */ }
        for (const k of keys) handoffs.set(k, rows ? (rows.get(k) ?? null) : undefined);
      }
      const row = handoffs.get(key);
      if (row !== undefined) {
        const schedulerOwnsUnit = row?.runConfigAuthority === 'next-run';
        // The scheduler evaluates an epic's blockers and phase from its checkpoints.
        const ready = handoffReady(row, { checkBlocked: !schedulerOwnsUnit });
        if (ready !== true) return ready;
        if (!schedulerOwnsUnit && (!inLane(row, base.AUTOLOOP_PHASES) || (cards && row.status === 'deploy'))) return false;
      }
    }
    return readiness(command, deps, base, key);
  };
  const admission = key => handoffs.get(key) ? { admission: handoffs.get(key) } : {};
  const take = async key => {
    const run = await ask(ctx, deps, { ...base, AUTOLOOP_CARD: key }, refused, release);
    if (run?.card === key) return run;
    if (run?.card) await release(run.card);
    return null;
  };
  if (held) {
    // External holds are checked every admission pass, including a model-requested relaunch.
    const ready = await read(held);
    if (ready === null) return parked;
    if (ready && !cooled.includes(held)) {
      const picked = await take(held);
      if (picked) return { picked, claimed, ...admission(held) };
    }
    excluded.add(held);
  }
  let other = null;
  if (cards) {
    for (const key of cards) {
      if (excluded.has(key) || await read(key) !== true) continue;
      other = await take(key);
      if (other) break;
    }
  } else {
    for (let attempt = 0; attempt < 20; attempt++) {
      const picked = await ask(ctx, deps, { ...base, AUTOLOOP_EXCLUDE: [...excluded].join(',') }, refused, release);
      if (!picked?.card) break;
      if (!excluded.has(picked.card) && await read(picked.card) === true) { other = picked; break; }
      await release(picked.card);
      if (excluded.has(picked.card)) break;
      excluded.add(picked.card);
    }
  }
  if (!other) return parked;
  if (claimed) {
    if (!deps.yieldClaim?.(slot, claimed)) { await release(other.card); return parked; }
    await release(claimed);
  }
  return { picked: other, claimed: null, refused, ...admission(other.card) };
}

export function cardBatch(csv) {
  if (csv === undefined) return null;
  const keys = [...new Set(csv.split(',').map(s => s.trim()))];
  if (!keys.every(k => CARD_KEY.test(k))) throw new Error('--cards takes comma-separated tracker keys');
  return keys;
}
