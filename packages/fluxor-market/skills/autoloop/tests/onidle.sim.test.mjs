// The idle hook over the heavy-run simulated world: the REAL tick, fake deps and clock.
// Launch decisions are the same with the hook off, on, or on with a command that never exits.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { world, POLL, T0 } from './sim/heavy-world.mjs';

const onIdle = { command: 'audit', cooldownMinutes: 60 };

// Slots start parked until WAKE, so the audit starts while they sleep and a slot wakes under it.
const WAKE = T0 + 3 * POLL + 1;

async function run({ hook, claims = {}, neverExits = false }) {
  const w = world({}, 2, WAKE);
  const fx = { started: [], stopped: [], alive: new Set() };
  w.ctx.config.onIdle = hook ? onIdle : undefined;
  w.deps.startIdle = (c) => (fx.started.push(c), fx.alive.add(100 + fx.started.length), 100 + fx.started.length);
  w.deps.idleAlive = (pid) => fx.alive.has(pid);
  w.deps.stopIdle = (pid) => (fx.stopped.push(pid), fx.alive.delete(pid));
  w.claims = claims;
  const trace = [];
  for (let i = 0; i < 6; i++) {
    const state = await w.step(POLL / 1000);
    trace.push(state.slots.map((s) => Boolean(s.id)));
    fx.trace = [...(fx.trace ?? []), { started: fx.started.length, stopped: fx.stopped.length }];
    if (!neverExits) fx.alive.clear();
  }
  return { w, fx, trace };
}

describe('onIdle', () => {
  it('never changes which slots launch', async () => {
    const off = await run({ hook: false });
    const on = await run({ hook: true });
    const stuck = await run({ hook: true, neverExits: true });
    assert.deepEqual(on.trace, off.trace);
    assert.deepEqual(stuck.trace, off.trace);
    assert.deepEqual(on.w.launches, off.w.launches);
    assert.deepEqual(stuck.w.launches, off.w.launches);
  });

  it('starts the audit while every slot is parked and stops it on the tick a slot launches', async () => {
    const { fx } = await run({ hook: true, neverExits: true });
    assert.ok(fx.trace[0].started >= 1, 'the audit starts while the slots are parked');
    assert.equal(fx.started.length, 1, 'one copy, never a second');
    assert.deepEqual(fx.stopped, [101]);
    assert.ok(fx.trace.findIndex((t) => t.stopped > 0) > 0, 'the stop comes after the start');
  });

  it('starts nothing when it is not configured', async () => {
    assert.deepEqual((await run({ hook: false })).fx.started, []);
  });
});
