// The simulated world of the heavy-run lease: the REAL tick/decide/transition over fake deps and a fake clock.
// Shared by heavy-run.sim.test.mjs and heavy-run-divert.sim.test.mjs. Invariants are asserted after every tick.
import assert from 'node:assert/strict';
import { DEFAULTS } from '../../scripts/lib/context.mjs';
import { leaseLive } from '../../scripts/lib/heavy-run.mjs';
import { tick } from '../../scripts/lib/supervisor.mjs';
export const T0 = 1_000_000_000;
export const POLL = 15_000;

export function world(heavyRun = {}, slotCount = 3, parkedUntil = null) {
  const w = { now: T0, lease: null, grant: null, sessions: new Map(), rm: [], expired: 0, onPause: [], sample: { cpuPercent: 10, freeMemoryGb: 30 }, safe: {}, control: {}, n: 0, ticks: [], claims: {}, dirty: new Set(), relaunch: new Set(), launches: [], events: [] };
  const ctx = { config: { ...DEFAULTS, pollSeconds: 15, startTimeoutSeconds: 120, idleMinutes: 30, maxFailedStarts: 3, heavyRun: { ttlSeconds: 120, safePointSeconds: 120, ...heavyRun } } };
  const deps = {
    agents: () => [...w.sessions.values()].map((s) => ({ id: s.id, kind: 'background', status: s.status, sessionId: s.id })),
    now: () => w.now,
    readControl: () => w.control,
    marker: () => false, idleMarker: () => false, heldMarker: () => false,
    relaunchMarker: (slot) => (w.relaunch.has(slot.n) ? { model: 'x', effort: 'y' } : null),
    clearRelaunch: (slot) => w.relaunch.delete(slot.n), clearIdle: () => {},
    activity: (slot) => (w.silent?.has(slot.n) ? T0 - 3_600_000 : w.now),
    launch: async (slot, _prompt, env) => {
      const id = `s${++w.n}`;
      w.sessions.set(id, { id, status: 'busy', slot: slot.n });
      w.launches.push({ slot: slot.n, light: env?.AUTOLOOP_LIGHT === '1', phases: env?.AUTOLOOP_PHASES ?? null });
      return { id };
    },
    claimOf: (slot) => w.claims[slot.n] ?? null,
    unitPhase: async (_slot, key) => { w.asked = (w.asked ?? 0) + 1; return w.phaseOf?.[key] ?? null; },
    needsResume: (slot) => w.dirty.has(slot.n),
    stop: (id) => { w.events.push(`stop:${w.sessions.get(id)?.slot ?? id}`); w.sessions.delete(id); }, rm: (id) => w.rm.push(id),
    writeState: () => {}, refreshClaims: () => {}, log: () => {},
    readLease: () => w.lease, expireLease: () => { w.lease = null; w.expired++; },
    writeGrant: (l) => { w.grant = l.id; }, sample: () => w.sample,
    safePoint: (slot) => w.safe[slot.n] !== false, onPause: (slot) => { w.onPause.push(slot.n); w.events.push(`onPause:${slot.n}`); },
  };
  let state = { machine: 'm', target: 't', source: 'flag', slots: Array.from({ length: slotCount }, (_, i) => ({ n: i + 1, setup: 'done', cards: 2, run: { model: 'x', effort: 'y' }, parkedUntil })) };
  w.ctx = ctx; w.deps = deps;
  const holders = (l) => (l ? String(l.slot) : null);
  w.step = async (seconds = 15) => {
    w.now += seconds * 1000;
    state = await tick(ctx, w.phases ? { ...state, phases: w.phases } : state, deps, 'p');
    const live = w.lease && leaseLive(w.lease, w.now);
    // H1: while a pause is active and granted, no non-holder slot has a session, except a diverted (light) one.
    if (state.pause && w.grant === w.lease?.id) for (const s of state.slots) if (String(s.n) !== holders(w.lease)) assert.ok(!s.id || s.light, `H1: slot ${s.n} busy under a grant`);
    // D1: a light session never holds build work: it was launched with no claim and a clean worktree, or it is a light relaunch.
    for (const l of w.launches) if (l.light) assert.ok(l.phases, 'D1: a light session is held to the divert phases');
    // H2: a pause never touches a slot's card count or run.
    for (const s of state.slots) { assert.equal(s.cards, 2); assert.deepEqual(s.run, { model: 'x', effort: 'y' }); }
    // H4 holds by construction: one lease object. H3 is checked per scenario.
    return state;
  };
  w.lease$ = (slot, extra = {}) => { w.lease = { id: `L${slot}`, pid: 1, host: 'h', slot, card: 'JAVA-1', command: 'x', startedAt: w.now, renewedAt: w.now, ttlSeconds: 120, ...extra }; };
  w.alive = () => [...w.sessions.values()].map((s) => s.slot).sort();
  return w;
}
