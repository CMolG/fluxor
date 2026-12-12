// While a heavy run holds the machine, a slot with nothing of its own to resume is diverted to
// tracker-only work (heavyRun.divert.phases) instead of pausing. The REAL tick over the simulated world.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { world } from './sim/heavy-world.mjs';

const DIVERT = { divert: { phases: ['refine'] } };
const lightLaunches = (w, slot) => w.launches.filter((l) => l.slot === slot && l.light);

/** Three slots up, then slot 1 takes the lease and the other two (idle, no claim) go down. */
async function leased(w) {
  await w.step();
  for (const s of w.sessions.values()) s.status = 'idle';
  w.lease$(1);
  await w.step();
  return w;
}

describe('heavy run: diverting free slots', () => {
  test('a slot with no claim and a clean worktree runs a light session held to the divert phases', async () => {
    const w = await leased(world(DIVERT));
    await w.step();
    assert.deepEqual(w.alive(), [1, 2, 3]);
    for (const slot of [2, 3]) assert.deepEqual(lightLaunches(w, slot).map((l) => l.phases), ['refine']);
    assert.equal(w.grant, 'L1', 'light sessions do not hold back the grant');
  });

  test('a slot that holds a claim is paused as before, and so is one with work to resume in its tree', async () => {
    const w = world(DIVERT);
    w.claims = { 2: 'JAVA-9' };
    w.dirty.add(3);
    await leased(w);
    for (let i = 0; i < 3; i++) await w.step();
    assert.deepEqual(w.alive(), [1]);
    assert.equal(lightLaunches(w, 2).length + lightLaunches(w, 3).length, 0);
  });

  test('a slot whose claim is a refine card is diverted; a review claim stays paused; each asked once per lease', async () => {
    const w = world(DIVERT);
    w.claims = { 2: 'JAVA-7', 3: 'JAVA-8' };
    w.phaseOf = { 'JAVA-7': 'refine', 'JAVA-8': 'review' };
    await leased(w);
    for (let i = 0; i < 4; i++) await w.step();
    assert.deepEqual(w.alive(), [1, 2]);
    assert.equal(lightLaunches(w, 2).length, 1);
    assert.equal(lightLaunches(w, 3).length, 0);
    assert.ok(w.asked <= 2, `the tracker is asked once per claim and lease, not every poll (${w.asked})`);
  });

  test('a phase the tracker cannot answer keeps the slot paused', async () => {
    const w = world(DIVERT);
    w.claims = { 2: 'JAVA-7', 3: 'JAVA-8' };
    await leased(w);
    for (let i = 0; i < 3; i++) await w.step();
    assert.deepEqual(w.alive(), [1]);
  });

  test('a busy light session is never paused by the lease it was launched under', async () => {
    const w = await leased(world(DIVERT));
    await w.step();
    w.safe = { 2: false, 3: false };
    for (let i = 0; i < 12; i++) { w.lease.renewedAt = w.now; await w.step(60); }
    assert.deepEqual(w.alive(), [1, 2, 3]);
    assert.equal(lightLaunches(w, 2).length, 1, 'one light session, kept');
  });

  test('a light session that relaunches for its card stays light, its refine claim held', async () => {
    const w = await leased(world(DIVERT));
    await w.step();
    w.claims = { 2: 'JAVA-5' }; // the light session claimed a refine card
    const s2 = [...w.sessions.values()].find((s) => s.slot === 2);
    s2.status = 'idle';
    w.relaunch.add(2);
    await w.step(); // relaunch: the session goes
    await w.step(); // and comes back light
    assert.equal(lightLaunches(w, 2).length, 2);
    assert.ok(w.alive().includes(2));
  });

  test('when the lease ends a light session works on, and the slot launches normally after it', async () => {
    const w = await leased(world(DIVERT));
    await w.step();
    w.lease = null;
    await w.step();
    assert.deepEqual(w.alive(), [1, 2, 3], 'light sessions are not stopped at the end of the lease');
    const s3 = [...w.sessions.values()].find((s) => s.slot === 3);
    w.sessions.delete(s3.id); // its session ends on its own
    await w.step(200); // forget
    await w.step(); // the next session
    const last = w.launches.filter((l) => l.slot === 3).at(-1);
    assert.equal(last.light, false, 'no lease: a normal launch');
  });

  test('a loop restricted to phases without refine diverts nobody', async () => {
    const w = world(DIVERT);
    w.phases = ['review'];
    await leased(w);
    await w.step();
    assert.deepEqual(w.alive(), [1]);
  });

  test('no divert in the config: every other slot stays paused, as before', async () => {
    const w = await leased(world());
    for (let i = 0; i < 3; i++) await w.step();
    assert.deepEqual(w.alive(), [1]);
    assert.equal(w.launches.filter((l) => l.light).length, 0);
  });
});
