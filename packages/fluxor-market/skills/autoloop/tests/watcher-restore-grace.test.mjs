// JAVA-2635: the watcher's restore started the loop, the dev API was still booting on the next probe, the
// ladder counted the ok restore as a failure, restored again, gave up, and the loop stayed stopped.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { initial, step } from '../scripts/lib/watcher/ladder.mjs';
import { perform } from '../scripts/lib/watcher/cycle.mjs';

const MIN = 60_000;
const OK = { wsl: true, docker: true, devApi: true, loopStalled: false };
const HUNG = { ...OK, wsl: false };
const BOOTING = { ...OK, devApi: false, devApiWanted: true };
const done = { afterRung: { ok: true } };

/** `[minute, probes]` pairs; a rung ran in a cycle is answered ok on the next one, unless the pair says otherwise. */
function drive(cycles) {
  let state = initial();
  const log = [];
  let afterRung;
  for (const [minute, probes] of cycles) {
    const r = step(state, { ...probes, afterRung: probes.afterRung ?? afterRung }, minute * MIN);
    state = r.state;
    log.push(...r.actions);
    afterRung = r.actions.some((a) => a.type === 'rung') ? { ok: true } : undefined;
  }
  return { state, log };
}
const rungs = (log) => log.filter((a) => a.type === 'rung').map((a) => a.rung);
const hang = [[0, HUNG], [5, HUNG], [10, HUNG]]; // opens wsl-hung at stop-loop

describe('ladder: an ok restore is not undone', () => {
  test('stop-loop ok, restore ok, dev API down one cycle, then healthy: one restore, recovered', () => {
    const { state, log } = drive([...hang, [11, OK], [12, BOOTING], [13, OK]]);
    assert.deepEqual(rungs(log), ['stop-loop', 'restore']);
    assert.equal(state.latch, false);
    assert.equal(state.incident, null);
    assert.ok(log.some((a) => a.type === 'notify' && a.phase === 'recovered'));
    assert.ok(!log.some((a) => a.phase === 'gave-up'));
  });

  test('a dev API that never comes up is waited for, then restored once more as a retry, then gave-up', () => {
    const cycles = [...hang, [11, OK]];
    for (let m = 12; m <= 30; m++) cycles.push([m, BOOTING]);
    const { state, log } = drive(cycles);
    const again = log.filter((a) => a.type === 'rung' && a.rung === 'restore');
    assert.equal(again.length, 2);
    assert.equal(again[0].retry, undefined);
    assert.equal(again[1].retry, true);
    assert.equal(state.latch, true);
  });
});

describe('ladder: gave-up after the watcher stopped the loop', () => {
  test('a latched wsl-hung incident that ends healthy starts the loop again', () => {
    const failed = { ...OK, afterRung: { ok: false } };
    const { state, log } = drive([...hang, [11, OK], [12, failed], [13, failed], [14, OK]]);
    assert.ok(log.some((a) => a.phase === 'gave-up'));
    assert.deepEqual(rungs(log), ['stop-loop', 'restore', 'restore', 'start-loop']);
    assert.equal(state.incident, null);
  });

  test('a latched incident of another kind starts nothing', () => {
    const { log } = drive([[0, { ...OK, docker: false }], [1, { ...OK, docker: false, ...done }], [2, { ...OK, docker: false, ...done }], [3, OK]]);
    assert.ok(!rungs(log).includes('start-loop'));
  });
});

describe('perform', () => {
  const snapshot = { loop: { pid: 1, slots: 6, target: 'feat/x', phases: ['action'], standby: false } };
  const harness = () => {
    const calls = [];
    const exec = async (c) => {
      const line = [c.exe, ...c.args].join(' ');
      if (/autoloop\.mjs status/.test(line)) return { code: 0, stdout: JSON.stringify({ running: false }) };
      calls.push(line);
      return { code: 0, stdout: '' };
    };
    return { calls, ctx: { cfg: { distro: 'Ubuntu', repo: '/r', tree: '/t', timeouts: { dockerWait: 0 } }, exec, sleep: async () => {}, snapshot, kind: 'wsl-hung' } };
  };
  const has = (calls, re) => calls.some((c) => re.test(c));

  test('a second restore never stops a supervisor, even when the probe could not read it', async () => {
    const h = harness();
    assert.equal(await perform('restore', { ...h.ctx, retry: true, loop: null }), true);
    assert.ok(!has(h.calls, /autoloop\.mjs stop/));
    assert.ok(has(h.calls, /autoloop\.mjs start 6/));
  });

  test('start-loop starts a loop that is not running, and leaves a running one alone', async () => {
    const down = harness();
    assert.equal(await perform('start-loop', { ...down.ctx, loop: { running: false } }), true);
    assert.ok(has(down.calls, /autoloop\.mjs start 6/));
    const up = harness();
    assert.equal(await perform('start-loop', { ...up.ctx, loop: { running: true } }), true);
    assert.deepEqual(up.calls, []);
  });
});
