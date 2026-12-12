// Spend caps, checked before each trial (contract § Budget caps). API-equivalent USD.
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { read, spend } from './ledger.mjs';

export const DEFAULT_CAPS = { trialUsd: 15, smokeUsd: 150, runUsd: 800, weekUsd: 1000, calibrationUsd: 60 };

const isoWeek = (d) => {
  const t = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  t.setUTCDate(t.getUTCDate() + 4 - (t.getUTCDay() || 7));
  const y = t.getUTCFullYear();
  return `${y}-W${Math.ceil(((t - Date.UTC(y, 0, 1)) / 86400000 + 1) / 7)}`;
};

/** Spend of every run in the store whose ledger lines fall in the ISO week of `now`. */
export function weekSpend(runStore, now) {
  if (!existsSync(runStore)) return 0;
  const week = isoWeek(now);
  return readdirSync(runStore).reduce((sum, id) => {
    const lines = read(join(runStore, id, 'ledger.jsonl')).filter((l) => isoWeek(new Date(l.at)) === week);
    return sum + spend(lines);
  }, 0);
}

/**
 * Returns { ok: true } or { ok: false, cap, would, limit } for the first cap the trial would cross.
 * kind: 'smoke' | 'full'. projectedUsd: the trial's own cap (spent so far + this must fit).
 */
export function checkTrial({ runDir, runStore, kind, projectedUsd, caps = DEFAULT_CAPS, now = new Date() }) {
  const c = { ...DEFAULT_CAPS, ...caps };
  const spentRun = spend(read(join(runDir, 'ledger.jsonl')));
  const checks = [
    ['trialUsd', projectedUsd, c.trialUsd],
    [kind === 'smoke' ? 'smokeUsd' : 'runUsd', spentRun + projectedUsd, kind === 'smoke' ? c.smokeUsd : c.runUsd],
    ['weekUsd', weekSpend(runStore, now) + projectedUsd, c.weekUsd],
  ];
  for (const [cap, would, limit] of checks) if (would > limit) return { ok: false, cap, would, limit };
  return { ok: true };
}
