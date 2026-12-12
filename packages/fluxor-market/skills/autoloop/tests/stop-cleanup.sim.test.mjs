// A stop ends each slot's detached runs once, after its session is down. The real tick over the heavy-run world.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { world } from './sim/heavy-world.mjs';

const cleaned = (w) => w.events.filter((e) => e.startsWith('onPause:'));

describe('stop cleans every slot', () => {
  test('three live sessions: each slot cleaned once, after its own stop', async () => {
    const w = world();
    await w.step();
    w.control = { stop: true };
    for (let i = 0; i < 4; i++) await w.step();
    assert.deepEqual(cleaned(w).sort(), ['onPause:1', 'onPause:2', 'onPause:3']);
    for (const n of [1, 2, 3]) assert.ok(w.events.indexOf(`stop:${n}`) < w.events.indexOf(`onPause:${n}`), `slot ${n}: stop first`);
  });

  test('a slot with no session is cleaned too', async () => {
    const w = world({}, 2, Number.MAX_SAFE_INTEGER); // both parked: no session ever starts
    await w.step();
    assert.deepEqual(w.alive(), []);
    w.control = { stop: true };
    for (let i = 0; i < 3; i++) await w.step();
    assert.deepEqual(cleaned(w).sort(), ['onPause:1', 'onPause:2']);
  });

  test('a start after a stop resets the once-per-halt flag: the next stop cleans again', async () => {
    const w = world({}, 1);
    await w.step();
    w.control = { stop: true };
    await w.step(); await w.step();
    assert.equal(cleaned(w).length, 1);
    w.control = {};
    await w.step();
    assert.equal(w.alive().length, 1);
    w.control = { stop: true };
    await w.step(); await w.step();
    assert.equal(cleaned(w).length, 2);
  });

  test('a pause still cleans the paused slots only; a stop after it cleans each slot once more', async () => {
    const w = world();
    await w.step();
    for (const s of w.sessions.values()) s.status = 'idle';
    w.lease$(1);
    await w.step();
    assert.deepEqual(w.onPause.sort(), [2, 3]);
    w.control = { stop: true };
    for (let i = 0; i < 3; i++) await w.step();
    assert.equal(cleaned(w).length, 2 + 3);
  });
});

// A stop hands each slot's card off once, after its session is down, and puts down the lease of a
// card whose branch reached the remote, so another computer of the same account can take it at once.
describe('stop hands each card off', () => {
  test('each slot once, after its stop; only a pushed card has its lease released', async () => {
    const w = world({}, 2);
    w.ctx.config = { ...w.ctx.config, pickRun: { command: 'pick', releaseCommand: 'release' } };
    const released = [];
    w.deps.runLiaison = async (command) => { if (command.startsWith('release')) released.push(command); return { stdout: '' }; };
    w.deps.handOff = (slot) => {
      w.events.push(`handOff:${slot.n}`);
      return slot.n === 1 ? { key: 'JAVA-11', ok: true } : { key: 'JAVA-12', ok: false, reason: 'a merge is in progress' };
    };
    await w.step();
    w.control = { stop: true };
    for (let i = 0; i < 3; i++) await w.step();
    for (const n of [1, 2]) {
      assert.equal(w.events.filter((e) => e === `handOff:${n}`).length, 1, `slot ${n}: once`);
      assert.ok(w.events.indexOf(`stop:${n}`) < w.events.indexOf(`handOff:${n}`), `slot ${n}: stop first`);
    }
    assert.deepEqual(released, ['release JAVA-11']);
  });
});
