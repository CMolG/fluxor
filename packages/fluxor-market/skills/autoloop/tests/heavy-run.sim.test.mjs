// A simulation of the heavy-run lease: the REAL tick/decide/transition over fake deps and a fake clock.
// Invariants are asserted after every tick, not only at the end of a scenario.
import { mkdtempSync } from '../../../tools/test-fixtures/temp-dir.mjs';
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { acquire, expire, heavyStep, leaseLive, leaseStale, newLease, supervisorFresh, readGrant, readLease, release, renew, writeGrant } from '../scripts/lib/heavy-run.mjs';
import { T0, POLL, world } from './sim/heavy-world.mjs';
import { mkdirSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

describe('heavy run: pause and resume', () => {
  test('request with all slots idle: the others stop, the grant is written, they resume the poll after the lease ends', async () => {
    const w = world();
    await w.step(); // three sessions launched
    for (const s of w.sessions.values()) s.status = 'idle';
    w.lease$(1);
    const st = await w.step();
    assert.deepEqual(w.alive(), [1]);
    assert.equal(w.grant, 'L1');
    assert.equal(st.pause.slot, 1);
    assert.deepEqual(w.onPause.sort(), [2, 3]);
    for (let i = 0; i < 4; i++) await w.step(); // a long run: still paused, holder's session kept
    assert.deepEqual(w.alive(), [1]);
    w.lease = null; // the run ended
    const after = await w.step();
    assert.deepEqual(w.alive(), [1, 2, 3]);
    assert.equal(after.pause, null);
    assert.equal(w.rm.length, 2, 'the paused sessions are removed once resumed');
  });

  test('busy slots at an unsafe point wait the safe-point bound, then stop', async () => {
    const w = world({ safePointSeconds: 60 });
    await w.step();
    w.safe = { 2: false, 3: true };
    w.lease$(1);
    await w.step(); // slot 3 is at a safe point and stops; slot 2 waits
    assert.deepEqual(w.alive(), [1, 2]);
    assert.equal(w.grant, null, 'no grant while a slot is still up');
    await w.step(); await w.step();
    assert.deepEqual(w.alive(), [1, 2]);
    await w.step(30); // past 60 s since the request: forced
    assert.deepEqual(w.alive(), [1]);
    assert.equal(w.grant, 'L1');
  });

  test('the holder is never recycled as silent while its lease is live', async () => {
    const w = world();
    await w.step();
    w.silent = new Set([1]);
    w.lease$(1);
    for (let i = 0; i < 6; i++) { w.lease.renewedAt = w.now; await w.step(); }
    assert.ok(w.alive().includes(1));
  });

  test('holder dies: the lease expires within TTL plus one poll and every slot resumes the poll after', async () => {
    const w = world();
    await w.step();
    w.lease$(1);
    await w.step();
    assert.deepEqual(w.alive(), [1]);
    const diedAt = w.now;
    let resumedAt = null;
    for (let i = 0; i < 20 && !resumedAt; i++) {
      await w.step();
      if (w.alive().length === 3) resumedAt = w.now;
    }
    assert.equal(w.expired, 1);
    assert.ok(resumedAt - diedAt <= 120_000 + 2 * POLL, `resumed ${(resumedAt - diedAt) / 1000} s after the last renewal`);
  });

  test('a lease by the person (no slot) pauses every slot', async () => {
    const w = world();
    await w.step();
    w.lease$(null);
    await w.step(120);
    assert.deepEqual(w.alive(), []);
  });

  test('a second holder takes over: its slot runs, the rest stay paused', async () => {
    const w = world();
    await w.step();
    w.lease$(1);
    await w.step();
    w.lease$(2, { startedAt: w.now });
    await w.step();
    assert.deepEqual(w.alive(), [2]);
  });

  test('stop wins over a pause: no session is launched, the lease is left alone', async () => {
    const w = world();
    await w.step();
    w.lease$(1);
    await w.step();
    w.control = { stop: true };
    await w.step();
    assert.deepEqual(w.alive(), []);
    assert.equal(w.lease.id, 'L1');
  });

  test('heavyRun.enabled false ignores the lease', async () => {
    const w = world({ enabled: false });
    await w.step();
    w.lease$(1);
    await w.step();
    assert.deepEqual(w.alive(), [1, 2, 3]);
  });
});

describe('heavy run: restarts and unsafe points', () => {
  test('a supervisor restarted mid-pause reads the live lease and keeps pausing', async () => {
    const w = world();
    await w.step();
    w.lease$(1);
    await w.step();
    assert.deepEqual(w.alive(), [1]);
    // A fresh supervisor: no remembered state (state.heavy, paused marks), only the lease on disk.
    const fresh = world();
    fresh.lease$(1, { startedAt: fresh.now - 600_000, renewedAt: fresh.now });
    await fresh.step();
    assert.deepEqual(fresh.alive(), [1], 'the other slots are not launched while the lease is live');
  });

  test('past the bound a forced stop keeps the claim, the card count and the worktree untouched', async () => {
    const w = world({ safePointSeconds: 30 });
    await w.step();
    w.safe = { 2: false, 3: false };
    w.lease$(1);
    await w.step();
    assert.deepEqual(w.alive(), [1, 2, 3]);
    const st = await w.step(45);
    assert.deepEqual(w.alive(), [1]);
    for (const s of st.slots) assert.equal(s.cards, 2);
    assert.deepEqual(w.rm, [], 'a pause never removes the conversation: the work stays resumable');
  });
});

describe('heavy run: no supervisor, and the acquire window', () => {
  test('a supervisor is answering only while its state is newer than three polls', () => {
    assert.equal(supervisorFresh({ updatedAt: T0 }, 15, T0 + 44_000), true);
    assert.equal(supervisorFresh({ updatedAt: T0 }, 15, T0 + 46_000), false);
    assert.equal(supervisorFresh(null, 15, T0), false);
    assert.equal(supervisorFresh({}, 15, T0), false);
  });

  test('a dir with no lease.json is its holder still writing: a second acquirer waits, then clears it once old', () => {
    const dir = join(mkdtempSync(join(tmpdir(), 'heavy-')), 'heavy-run');
    mkdirSync(dir);
    assert.equal(leaseStale(dir, Date.now()), false, 'fresh dir: not stale');
    const old = new Date(Date.now() - 60_000);
    utimesSync(dir, old, old);
    assert.equal(leaseStale(dir, Date.now()), true, 'an old pid-lock dir or a holder that died before writing');
    expire(dir, Date.now());
    assert.equal(acquire(dir, newLease({ slot: 2, command: 'b', ttlSeconds: 120 }, T0)), true);
  });
});

describe('heavy run: saturation mode', () => {
  test('no pause below the thresholds, a pause after consecutive hot samples, and no flapping once triggered', async () => {
    const w = world({ pause: 'on-saturation' });
    await w.step();
    w.lease$(1);
    await w.step();
    assert.deepEqual(w.alive(), [1, 2, 3], 'calm machine: nobody paused');
    assert.equal(w.grant, 'L1', 'and the holder is granted at once');
    w.sample = { cpuPercent: 97, freeMemoryGb: 30 };
    await w.step();
    assert.deepEqual(w.alive(), [1, 2, 3], 'one hot sample is not enough');
    await w.step();
    assert.deepEqual(w.alive(), [1]);
    w.sample = { cpuPercent: 5, freeMemoryGb: 30 };
    await w.step();
    assert.deepEqual(w.alive(), [1], 'stays paused until the lease ends');
    w.lease = null;
    await w.step();
    assert.deepEqual(w.alive(), [1, 2, 3]);
  });

  test('heavyStep: a streak broken by a calm sample restarts', () => {
    const cfg = { heavyRun: { pause: 'on-saturation' } };
    const lease = { id: 'a', slot: 1, startedAt: T0, renewedAt: T0, ttlSeconds: 120 };
    const hot = { cpuPercent: 99, freeMemoryGb: 9 };
    const calm = { cpuPercent: 1, freeMemoryGb: 9 };
    const one = heavyStep(null, lease, cfg, T0, hot);
    const reset = heavyStep(one.next, lease, cfg, T0, calm);
    assert.equal(heavyStep(reset.next, lease, cfg, T0, hot).active, false);
  });
});

describe('heavy run: the lease files', () => {
  test('one lease at a time, renewed, released, and a late holder finds nothing to renew', () => {
    const dir = join(mkdtempSync(join(tmpdir(), 'heavy-')), 'heavy-run');
    const a = newLease({ slot: 1, command: 'a', ttlSeconds: 120 }, T0);
    const b = { ...newLease({ slot: 2, command: 'b', ttlSeconds: 120 }, T0), id: 'other' };
    assert.equal(acquire(dir, a), true);
    assert.equal(acquire(dir, b), false);
    assert.equal(renew(dir, a, T0 + 1000), true);
    assert.equal(readLease(dir).renewedAt, T0 + 1000);
    writeGrant(dir, a, T0);
    assert.equal(readGrant(dir).leaseId, a.id);
    release(dir, b); // not the holder: nothing happens
    assert.equal(readLease(dir).id, a.id);
    release(dir, a);
    assert.equal(readLease(dir), null);
    assert.equal(renew(dir, a, T0), false);
  });
});
