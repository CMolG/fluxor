// The heavy-run lease: one machine-wide lease, taken with `mkdir`, that a heavy test run
// holds while the supervisor pauses every other slot. `lease.json` is written only by the holder,
// `grant.json` only by the supervisor. Everything but the thin file I/O at the bottom is pure.
import { mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { hostname } from 'node:os';
import { join } from 'node:path';

export const HEAVY_DEFAULTS = Object.freeze({
  enabled: true,
  pause: 'always', // or 'on-saturation'
  ttlSeconds: 120,
  safePointSeconds: 120,
  saturation: Object.freeze({ cpuPercent: 90, freeMemoryGb: 2, samples: 2 }),
});

export const heavyConfig = (cfg) => ({
  ...HEAVY_DEFAULTS, ...(cfg?.heavyRun ?? {}),
  saturation: { ...HEAVY_DEFAULTS.saturation, ...(cfg?.heavyRun?.saturation ?? {}) },
});

/**
 * The phases a slot is diverted to while another slot's heavy run holds the machine: work that
 * needs no CPU and no tree, `heavyRun.divert.phases`, narrowed to the loop's own `--phases` when it has them. Empty:
 * nobody is diverted, and every other slot pauses as before.
 */
export const divertPhases = (cfg, loopPhases) => {
  const phases = cfg?.heavyRun?.divert?.phases ?? [];
  return loopPhases?.length ? phases.filter((p) => loopPhases.includes(p)) : phases;
};

/** A lease is live while its holder renewed it within its TTL. */
export const leaseLive = (lease, now) => Boolean(lease) && now - lease.renewedAt <= lease.ttlSeconds * 1000;

/** True when `sample` ({cpuPercent, freeMemoryGb}) crosses a threshold. */
export const saturated = (sample, sat) =>
  Boolean(sample) && (sample.cpuPercent >= sat.cpuPercent || sample.freeMemoryGb <= sat.freeMemoryGb);

/**
 * One poll's view of the heavy run.
 *   prev    {leaseId, streak, triggered} from the last poll, or null
 *   lease   lease.json's content, or null
 * Returns {live, expired, active, holderSlot, requestedAt, next}: `active` says the other slots pause now.
 */
export function heavyStep(prev, lease, cfg, now, sample) {
  const h = heavyConfig(cfg);
  if (!h.enabled || !lease) return { live: false, expired: false, active: false, next: null };
  if (!leaseLive(lease, now)) return { live: false, expired: true, active: false, next: null };
  let { streak = 0, triggered = false } = prev?.leaseId === lease.id ? prev : {};
  if (h.pause === 'on-saturation' && !triggered) {
    streak = saturated(sample, h.saturation) ? streak + 1 : 0;
    triggered = streak >= h.saturation.samples;
  }
  const active = h.pause === 'always' || triggered; // once triggered it stays until the lease ends: no flapping
  return {
    live: true, expired: false, active, holderSlot: lease.slot ?? null, requestedAt: lease.startedAt,
    next: { leaseId: lease.id, streak, triggered },
  };
}

/** A supervisor answers a heavy-run request while its state was written within three polls. */
export const supervisorFresh = (state, pollSeconds, now) => Boolean(state?.updatedAt) && now - state.updatedAt < pollSeconds * 3000;

/** Git's own mid-operation files: a session stopped there leaves work half done. */
export const UNSAFE_GIT_FILES = ['index.lock', 'MERGE_HEAD', 'REBASE_HEAD', 'rebase-merge', 'rebase-apply', 'CHERRY_PICK_HEAD'];

export function newLease({ slot = null, card = null, command, ttlSeconds }, now, pid = process.pid) {
  return {
    id: `${pid}-${now}`, pid, host: hostname(), slot, card, command,
    startedAt: now, renewedAt: now, ttlSeconds,
  };
}

// ---- thin I/O ------------------------------------------------------------------------------------

export const readJson = (path) => {
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    return null;
  }
};

const writeAtomic = (path, data) => {
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`);
  renameSync(tmp, path);
};

/** Takes the lease: false when another one is held (the caller waits, or clears an expired one). */
export function acquire(dir, lease) {
  mkdirSync(join(dir, '..'), { recursive: true });
  try {
    mkdirSync(dir);
  } catch (e) {
    if (e.code === 'EEXIST') return false;
    throw e;
  }
  writeAtomic(join(dir, 'lease.json'), lease);
  return true;
}

/** Renews it; false when the dir is gone (the supervisor expired it). */
export function renew(dir, lease, now) {
  if (readJson(join(dir, 'lease.json'))?.id !== lease.id) return false;
  writeAtomic(join(dir, 'lease.json'), { ...lease, renewedAt: now });
  return true;
}

export function release(dir, lease) {
  if (readJson(join(dir, 'lease.json'))?.id === lease.id) rmSync(dir, { recursive: true, force: true });
}

export const readLease = (dir) => readJson(join(dir, 'lease.json'));

/** The window between `mkdir` and the first `lease.json`: a dir with no readable lease is its holder still writing it. */
export const LEASE_WRITE_GRACE_MS = 5000;

/**
 * Whether the lease in `dir` is dead and may be cleared. A readable lease is stale once its TTL lapsed. A missing
 * or unreadable one is stale only when the dir itself is older than the write grace (an old `full-run` pid lock,
 * or a holder that died between mkdir and its first write), never while a holder may still be writing it.
 */
export function leaseStale(dir, now) {
  const lease = readLease(dir);
  if (lease) return !leaseLive(lease, now);
  try {
    return now - statSync(dir).mtimeMs > LEASE_WRITE_GRACE_MS;
  } catch {
    return false; // gone already: the next acquire finds it free
  }
}
export const readGrant = (dir) => readJson(join(dir, 'grant.json'));
export const writeGrant = (dir, lease, now) => writeAtomic(join(dir, 'grant.json'), { leaseId: lease.id, at: now });

/** An expired lease's dir is renamed aside, so a late holder finds it gone. */
export const expire = (dir, now) => {
  try {
    renameSync(dir, `${dir}.expired-${now}`);
  } catch {
    rmSync(dir, { recursive: true, force: true });
  }
};
