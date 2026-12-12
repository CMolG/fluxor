// Profiles: the supervisor switches between an unblocking and an implementing lane layout from its own slots.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { parseProfiles, profileText, stepProfile } from '../scripts/lib/profiles.mjs';
import { tick } from '../scripts/lib/supervisor.mjs';
import { world } from './sim/heavy-world.mjs';

const SPEC = [
  { name: 'unblock', lanes: [{ name: 'build', slots: 1 }, { name: 'review', slots: 3 }] },
  { name: 'implement', lanes: [{ name: 'build', slots: 3 }, { name: 'review', slots: 1 }] },
];
const { profiles } = parseProfiles(SPEC);
const T = 1_000_000;
const slots = (over = {}) => [1, 2, 3, 4].map((n) => ({ n, id: `s${n}`, ...(over[n] ?? {}) }));
const parked = { parkedUntil: T + 60_000, id: undefined };

describe('profiles', () => {
  test('two profiles of the same slot count; anything else is refused', () => {
    assert.equal(profiles.length, 2);
    assert.match(parseProfiles([SPEC[0]]).error, /exactly two/);
    assert.match(parseProfiles([SPEC[0], { name: 'x', lanes: [{ name: 'build', slots: 1 }] }]).error, /same number/);
    assert.match(parseProfiles([SPEC[0], { name: 'x', lanes: [{ name: 'fix', slots: 4 }] }]).error, /Unknown lane/);
  });

  test('unblocking stays while its reviewing slots have work, and switches once two are parked idle', () => {
    const state = { profiles, profile: { index: 0, since: T, busySince: null } };
    assert.equal(stepProfile(state, slots({ 2: parked }), T, {}).switched, null);
    const r = stepProfile(state, slots({ 2: parked, 3: parked }), T, {});
    assert.match(r.switched, /unblock -> implement: 2 of its 3 reviewing slots parked/);
    assert.equal(r.profile.index, 1);
    assert.deepEqual(r.lanes.map((l) => `${l.name}:${l.slots}`), ['build:3', 'review:1']);
  });

  test('implementing goes back once every reviewing slot was at work for busyMinutes', () => {
    let state = { profiles, profile: { index: 1, since: T, busySince: null } };
    const cfg = { profileSwitch: { busyMinutes: 30 } };
    let r = stepProfile(state, slots(), T, cfg);
    assert.equal(r.switched, null);
    state = { ...state, profile: r.profile };
    r = stepProfile(state, slots(), T + 29 * 60_000, cfg);
    assert.equal(r.switched, null);
    state = { ...state, profile: r.profile };
    r = stepProfile(state, slots({ 4: parked }), T + 29.5 * 60_000, cfg);
    assert.equal(r.profile.busySince, null, 'a reviewing slot that parks starts the count over');
    state = { ...state, profile: r.profile };
    r = stepProfile(state, slots(), T + 30 * 60_000, cfg);
    state = { ...state, profile: r.profile };
    r = stepProfile(state, slots(), T + 60 * 60_000, cfg);
    assert.match(r.switched, /implement -> unblock: all 1 reviewing slots at work for 30 min/);
  });

  test('a loop with no profiles keeps its lanes', () => {
    const r = stepProfile({ lanes: 'x' }, slots(), T, {});
    assert.deepEqual(r, { lanes: 'x', profile: null, switched: null });
    assert.equal(profileText({ profiles, profile: { index: 1 } }), 'profile implement');
  });

  test('the supervisor switches, logs it, and wakes a parked slot that now builds', async () => {
    const w = world({}, 4);
    const logs = [];
    w.deps.log = (l) => logs.push(l);
    const later = w.now + 3_600_000;
    let state = {
      machine: 'm', target: 't', source: 'flag', profiles, lanes: profiles[0].lanes,
      profile: { index: 0, since: w.now, busySince: null },
      slots: [1, 2, 3, 4].map((n) => ({ n, setup: 'done', cards: 2, run: { model: 'x', effort: 'y' }, ...(n > 2 ? { parkedUntil: later } : {}) })),
    };
    state = await tick(w.ctx, state, w.deps, 'p');
    assert.ok(logs.some((l) => /unblock -> implement/.test(l)), logs.join('\n'));
    assert.equal(state.profile.index, 1);
    assert.equal(state.slots.find((s) => s.n === 3).parkedUntil, null, 'slot 3 builds now: woken');
    assert.equal(state.slots.find((s) => s.n === 4).parkedUntil, later, 'slot 4 still reviews: parked as it was');
  });
});
