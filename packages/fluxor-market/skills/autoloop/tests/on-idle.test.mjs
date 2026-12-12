import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { stepOnIdle } from '../scripts/lib/on-idle.mjs';

const MIN = 60_000;
const config = { onIdle: { command: 'audit', cooldownMinutes: 60 } };
const parked = [{ n: 1, id: null }, { n: 2, id: null }];

function deps(alive = []) {
  const d = { started: [], stopped: [], alive: new Set(alive) };
  d.startIdle = (c) => (d.started.push(c), 7);
  d.idleAlive = (pid) => d.alive.has(pid);
  d.stopIdle = (pid) => d.stopped.push(pid);
  return d;
}
const step = (o, d) => stepOnIdle({ config, prev: null, slots: parked, launched: false, leaseLive: false, stop: false, now: 100 * MIN, deps: d, ...o });

describe('stepOnIdle', () => {
  it('starts the command once every slot is parked, and records it', () => {
    const d = deps();
    assert.deepEqual(step({}, d), { pid: 7, startedAt: 100 * MIN });
    assert.deepEqual(d.started, ['audit']);
  });

  it('does nothing without a configured command or while a slot has a session', () => {
    const d = deps();
    assert.equal(step({ config: {} }, d), null);
    assert.equal(step({ slots: [{ n: 1, id: 'x' }] }, d), null);
    assert.deepEqual(d.started, []);
  });

  it('waits out the cooldown and does not start a second copy', () => {
    const prev = { pid: 7, startedAt: 70 * MIN };
    const d = deps();
    assert.equal(step({ prev }, d), prev);
    assert.deepEqual(step({ prev, now: 131 * MIN }, d), { pid: 7, startedAt: 131 * MIN });
    const busy = deps([7]);
    assert.equal(step({ prev, now: 200 * MIN }, busy), prev);
    assert.deepEqual(busy.started, []);
  });

  it('a launch or a live lease stops the running command, even one that never exits', () => {
    const prev = { pid: 7, startedAt: 99 * MIN };
    for (const o of [{ launched: true }, { leaseLive: true }]) {
      const d = deps([7]);
      step({ prev, ...o }, d);
      assert.deepEqual(d.stopped, [7]);
    }
  });

  it('a stopping loop starts nothing', () => {
    const d = deps();
    step({ stop: true }, d);
    assert.deepEqual(d.started, []);
  });
});
