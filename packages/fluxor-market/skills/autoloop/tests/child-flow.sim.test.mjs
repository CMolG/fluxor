// The slot lifecycle with child sessions: the REAL tick over the REAL child launcher (tests/sim/child-world.mjs).
import { afterEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { world } from './sim/child-world.mjs';

let w;
afterEach(() => w?.finish());

describe('child sessions through tick', () => {
  test('a card ends with its marker and an exit: the slot is recycled and the next session starts', async () => {
    w = world();
    await w.step();
    assert.equal(w.launches.length, 1);
    const first = w.launches[0].id;
    assert.ok(existsSync(`${w.ctx.stateDir}/slot-1.child.json`));
    await w.step();
    assert.equal(w.launches.length, 1, 'busy: nothing to do');
    w.markers.add(1);
    w.exit(first);
    await w.step();
    assert.deepEqual(w.rm, [first], 'recycled: stopped and removed');
    assert.equal(w.markers.has(1), false, 'the done marker is cleared');
    assert.equal(existsSync(`${w.ctx.stateDir}/slot-1.child.json`), false);
    await w.step();
    assert.equal(w.launches.length, 2, 'a new session starts');
  });

  test('a stalled session (busy, silent transcript) is recycled as silent', async () => {
    w = world();
    await w.step();
    const id = w.launches[0].id;
    w.silent.add(1);
    await w.step(31 * 60);
    assert.deepEqual(w.stopped, [id]);
    assert.ok(w.killed.includes(Number(id.slice(2))), 'its process tree is killed');
    assert.deepEqual(w.rm, [id]);
  });

  test('a supervisor killed and restarted re-adopts the live child: nothing is launched or stopped', async () => {
    w = world();
    await w.step();
    const id = w.launches[0].id;
    w.restart();
    for (let i = 0; i < 4; i++) await w.step();
    assert.equal(w.launches.length, 1);
    assert.deepEqual(w.stopped, []);
    assert.equal(w.pidOf(1), id);
    w.markers.add(1);
    w.exit(id);
    await w.step();
    assert.deepEqual(w.rm, [id], 'the done marker is still honored by the new supervisor');
  });

  test('a model change: the relaunch marker stops, removes and starts on the new run', async () => {
    w = world();
    await w.step();
    const id = w.launches[0].id;
    w.relaunch.set(1, { model: 'm2', effort: 'e2' });
    w.exit(id);
    await w.step();
    assert.deepEqual(w.rm, [id]);
    assert.equal(w.relaunch.has(1), false);
    assert.deepEqual(w.state.slots[0].run, { model: 'm2', effort: 'e2' });
    await w.step();
    assert.equal(w.launches.length, 2);
    assert.deepEqual(w.launches[1].run, { model: 'm2', effort: 'e2' });
  });

  test('the idle marker parks the slot once its session exits', async () => {
    w = world();
    await w.step();
    const id = w.launches[0].id;
    w.idleMarks.add(1);
    w.exit(id);
    const st = await w.step();
    assert.deepEqual(w.rm, [id]);
    assert.equal(w.idleMarks.has(1), false);
    assert.ok(st.slots[0].parkedUntil, 'the slot waits before looking again');
    await w.step();
    assert.equal(w.launches.length, 1, 'no new session while parked');
  });

  test('two slots at once keep separate children, and one ending leaves the other alone', async () => {
    w = world(2);
    await w.step();
    assert.equal(w.launches.length, 2);
    const [a, b] = w.launches.map((l) => l.id);
    assert.notEqual(a, b);
    w.markers.add(1);
    w.exit(a);
    await w.step();
    assert.deepEqual(w.rm, [a]);
    assert.equal(w.pidOf(2), b);
  });

  test('a pid reused by another process (no transcript past the grace) reads as ended', async () => {
    w = world(1, { transcript: false });
    await w.step();
    const id = w.launches[0].id;
    const file = `${w.ctx.stateDir}/slot-1.child.json`;
    const c = JSON.parse(readFileSync(file, 'utf8'));
    writeFileSync(file, JSON.stringify({ ...c, startedAt: Date.now() - 120_000 }));
    w.markers.add(1);
    await w.step();
    assert.deepEqual(w.rm, [id], 'idle, so the marker recycles it');
  });
});
