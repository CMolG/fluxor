// JAVA-2667: a session started on role A whose only candidate needs role B is relaunched onto B, never idles.
// The REAL tick over the REAL child launcher (tests/sim/child-world.mjs); the pick answers are scripted.
import { afterEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { world } from './sim/child-world.mjs';

let w;
afterEach(() => w?.finish());

const pickWith = (answers) => async () => ({ stdout: JSON.stringify(answers.shift() ?? { model: null, effort: null }) });

describe('a role is part of the run (JAVA-2667)', () => {
  test('a pick that answers no card drops the previous card role, keeping model and effort', async () => {
    w = world();
    w.ctx.config.pickRun = { command: 'x' };
    w.state.slots[0].run = { model: 'm1', effort: 'high', role: 'security-reviewer' };
    w.deps.runLiaison = pickWith([]);
    await w.step();
    assert.equal(w.launches.length, 1);
    assert.deepEqual(w.launches[0].run, { model: 'm1', effort: 'high' }, 'no card, no role');
  });

  test('a session on role A relaunches onto role B: the next launch carries B and skips the pick', async () => {
    w = world();
    w.ctx.config.pickRun = { command: 'x' };
    w.deps.runLiaison = pickWith([{ model: 'm1', effort: 'high', role: 'security-reviewer', key: 'PROJ-1' }]);
    await w.step();
    assert.equal(w.launches[0].run.role, 'security-reviewer');
    const id = w.pidOf(1);
    w.relaunch.set(1, { model: 'm1', effort: 'high', role: 'code-reviewer' });
    w.exit(id);
    await w.step();
    assert.equal(w.state.slots[0].run.role, 'code-reviewer');
    await w.step();
    assert.equal(w.launches.length, 2);
    assert.equal(w.launches[1].run.role, 'code-reviewer', 'the relaunched session works as role B');
  });
});
