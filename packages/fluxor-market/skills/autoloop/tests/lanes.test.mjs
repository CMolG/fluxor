// lanes give each slot its phases, and memory admission holds launches back under the floor.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { builds, laneOf, laneSlots, lanesText, parseLanes, slotPhases } from '../scripts/lib/lanes.mjs';
import { shortOfMemory, slotVars } from '../scripts/lib/supervisor.mjs';
import { DEFAULTS } from '../scripts/lib/context.mjs';
import { world } from './sim/heavy-world.mjs';

describe('lanes', () => {
  test('a spec names each lane and its slots; build takes Ready and To do, review takes Review and Refine', () => {
    const { lanes } = parseLanes('build:4,review:8');
    assert.deepEqual(lanes, [
      { name: 'build', slots: 4, phases: ['ready', 'todo'] },
      { name: 'review', slots: 8, phases: ['review', 'refine'] },
    ]);
    assert.equal(laneSlots(lanes), 12);
    assert.equal(lanesText(lanes), 'build:4, review:8');
  });

  test("the config's lanes may name their own phases, and all is the backlog's order", () => {
    const { lanes } = parseLanes([{ name: 'plan', slots: 2, phases: ['refine'] }, { name: 'all', slots: 1 }]);
    assert.deepEqual(lanes.map((l) => l.phases), [['refine'], null]);
  });

  test('a bad lane is refused with a reason', () => {
    assert.match(parseLanes('build:0').error, /slot count/);
    assert.match(parseLanes('fix:2').error, /Unknown lane fix/);
    assert.match(parseLanes([{ name: 'x', slots: 1, phases: ['deploy'] }]).error, /unknown phase/);
    assert.equal(parseLanes(undefined).lanes, null);
  });

  test('the lanes fill the slots in their order, and a slot outside every lane keeps the loop phases', () => {
    const { lanes } = parseLanes('build:2,review:3');
    const state = { lanes, phases: null };
    assert.deepEqual([1, 2, 3, 5].map((n) => laneOf(lanes, n).name), ['build', 'build', 'review', 'review']);
    assert.equal(laneOf(lanes, 6), null);
    assert.deepEqual(slotPhases(state, { n: 4 }), ['review', 'refine']);
    assert.deepEqual(slotPhases({ phases: ['review'] }, { n: 1 }), ['review']);
    assert.equal(builds(state, { n: 1 }), true);
    assert.equal(builds(state, { n: 3 }), false);
    assert.equal(builds({ phases: null }, { n: 9 }), true, 'a loop with no lanes builds anywhere');
  });

  test("each slot's prompt names its own lane's phases", () => {
    const { lanes } = parseLanes('build:1,review:1');
    const ctx = { config: { ...DEFAULTS } };
    const state = { machine: 'm', target: 't', source: 'flag', lanes, slots: [{ n: 1 }, { n: 2 }] };
    assert.equal(slotVars(ctx, { n: 1, worktree: 'w1' }, state).PHASES, 'ready, todo');
    assert.equal(slotVars(ctx, { n: 2, worktree: 'w2' }, state).PHASES, 'review, refine');
  });
});

describe('memory admission', () => {
  const cfg = { admission: { minFreeGb: 4, buildFreeGb: 8 } };
  const { lanes } = parseLanes('build:1,review:1');
  const state = { lanes };

  test('under the floor no session starts; a building slot needs its own floor', () => {
    assert.match(shortOfMemory(cfg, state, { n: 2 }, 3), /3\.0 GiB available, under the 4 GiB floor$/);
    assert.equal(shortOfMemory(cfg, state, { n: 2 }, 5), null, 'a review slot starts on 5 GB');
    assert.match(shortOfMemory(cfg, state, { n: 1 }, 5), /under the 8 GiB floor of a building slot/);
    assert.equal(shortOfMemory(cfg, state, { n: 1 }, 9), null);
  });

  test('no floor, or no reading, holds nothing back', () => {
    assert.equal(shortOfMemory({}, state, { n: 1 }, 0.1), null);
    assert.equal(shortOfMemory(cfg, state, { n: 1 }, undefined), null);
  });

  test('the supervisor launches a held-back slot once memory is back, and the others meanwhile', async () => {
    const w = world({}, 2);
    w.ctx.config.admission = { minFreeGb: 4, buildFreeGb: 8 };
    let free = 6;
    w.deps.freeGb = () => free;
    const st = await w.step();
    // No lanes in this world: both slots build, so both need 8 GB and neither starts on 6.
    assert.deepEqual(w.alive(), []);
    assert.ok(st.slots.every((s) => s.heldBack));
    free = 9;
    await w.step();
    assert.deepEqual(w.alive(), [1, 2]);
  });
});
