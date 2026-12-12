// The review fixes of JAVA-2233: stop-loop is best effort, a failed restore is never "recovered", and
// the restore rung repairs only what its incident kind names. Pure steps and a fake exec; no waits.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { initial, step } from '../scripts/lib/watcher/ladder.mjs';
import { perform } from '../scripts/lib/watcher/cycle.mjs';

const OK = { wsl: true, docker: true, devApi: true, loopStalled: false };
const HUNG = { ...OK, wsl: false };
const MIN = 5 * 60_000; // the third failed probe is 10 minutes in: the ladder's hang window

function drive(cycles) {
  let state = initial();
  const log = [];
  cycles.forEach((probes, i) => {
    const r = step(state, probes, i * MIN);
    state = r.state;
    log.push(...r.actions);
  });
  return { state, log };
}
const rungs = (log) => log.filter((a) => a.type === 'rung').map((a) => a.rung);
const phases = (log) => log.filter((a) => a.type === 'notify' || a.type === 'board').map((a) => `${a.type}:${a.phase}`);

describe('ladder: restore results', () => {
  test('a restore that fails once is retried, and a second failure latches gave-up with one notice', () => {
    const { state, log } = drive([
      HUNG, HUNG, HUNG, // opens at stop-loop
      { ...OK, afterRung: { ok: true } }, // stop-loop done, WSL answers: restore
      { ...OK, afterRung: { ok: false } }, // restore failed: retry
      { ...OK, afterRung: { ok: false } }, // failed again: give up
    ]);
    assert.deepEqual(rungs(log), ['stop-loop', 'restore', 'restore']);
    assert.equal(state.latch, true);
    assert.equal(phases(log).filter((p) => p === 'notify:gave-up').length, 1);
    assert.ok(!phases(log).includes('notify:recovered'));
  });

  test('a restore that works on the retry closes as recovered, keeping the outage start', () => {
    const { log } = drive([
      HUNG, HUNG, HUNG,
      { ...OK, afterRung: { ok: true } },
      { ...OK, afterRung: { ok: false } },
      { ...OK, afterRung: { ok: true } },
    ]);
    const recovered = log.find((a) => a.type === 'board' && a.phase === 'recovered');
    assert.equal(recovered.since, 2 * MIN);
    assert.ok(phases(log).includes('notify:recovered'));
  });

  test('every rung action carries the incident kind', () => {
    const { log } = drive([{ ...OK, docker: false }]);
    assert.deepEqual(log.filter((a) => a.type === 'rung'), [{ type: 'rung', rung: 'restore', kind: 'docker-down' }]);
  });
});

describe('perform', () => {
  const snapshot = { loop: { pid: 4242, slots: 6, target: 'feat/x', phases: ['action'], standby: false } };
  // `state` is what `status --json` answers: by default the supervisor is gone, so a stop is proven
  const harness = (fail = () => false, pidCheck = () => false, state = () => ({ running: false })) => {
    const calls = [];
    const exec = async (c) => {
      const line = [c.exe, ...c.args].join(' ');
      if (/autoloop\.mjs status/.test(line)) return { code: 0, stdout: JSON.stringify(state()) };
      calls.push(line);
      return { code: fail(line) ? 1 : 0, stdout: '' };
    };
    const cfg = { distro: 'Ubuntu', repo: '/home/c/r', tree: '/t', resetTask: 'x', pidCheck, timeouts: { dockerWait: 0 } };
    return { calls, ctx: { cfg, exec, sleep: async () => {}, snapshot } };
  };
  const has = (calls, re) => calls.some((c) => re.test(c));

  const alive = { running: true, stopping: false };
  const stopFails = (l) => /autoloop\.mjs stop/.test(l);

  test('a stop that exits 0 while the supervisor keeps running is not a stop (JAVA-2559)', async () => {
    const h = harness(() => false, () => false, () => alive);
    assert.equal(await perform('stop-loop', h.ctx), false);
    assert.ok(!has(h.calls, /taskkill/));
  });

  test('a supervisor that acknowledges the stop on a later poll counts, with no kill', async () => {
    let polls = 0;
    const h = harness(() => false, () => true, () => (++polls < 2 ? alive : { running: true, stopping: true }));
    assert.equal(await perform('stop-loop', h.ctx), true);
    assert.ok(!has(h.calls, /taskkill/));
  });

  test('a stop that fails is forced with /F on the checked pid, and counts once the pid is gone', async () => {
    let dead = false;
    const h = harness(stopFails, () => !dead, () => alive);
    const exec = h.ctx.exec;
    h.ctx.exec = async (c) => {
      if (c.exe === 'taskkill.exe') dead = true;
      return exec(c);
    };
    assert.equal(await perform('stop-loop', h.ctx), true);
    assert.ok(has(h.calls, /^taskkill\.exe \/PID 4242 \/F$/));
  });

  test('a failed stop whose pid cannot be checked is reported failed, with no taskkill', async () => {
    const h = harness(stopFails, () => false, () => alive);
    assert.equal(await perform('stop-loop', h.ctx), false);
    assert.ok(!has(h.calls, /taskkill/));
  });

  test('a kill that leaves the pid alive is reported failed', async () => {
    const h = harness(stopFails, (p) => p === 4242, () => alive);
    assert.equal(await perform('stop-loop', h.ctx), false);
    assert.ok(has(h.calls, /taskkill\.exe \/PID 4242 \/F/));
  });

  test('docker-down repairs only Docker: no script, no loop start', async () => {
    const h = harness();
    assert.equal(await perform('restore', { ...h.ctx, kind: 'docker-down' }), true);
    assert.deepEqual(h.calls, ['docker info']);
  });

  test('dev-api-down runs only the restore script', async () => {
    const h = harness();
    assert.equal(await perform('restore', { ...h.ctx, kind: 'dev-api-down' }), true);
    assert.equal(h.calls.length, 1);
    assert.match(h.calls[0], /after-wsl-restart\.sh restore/);
  });

  test('loop-stalled stops the loop, then starts it, and nothing else', async () => {
    const h = harness();
    assert.equal(await perform('restore', { ...h.ctx, kind: 'loop-stalled' }), true);
    assert.match(h.calls[0], /autoloop\.mjs stop/);
    assert.match(h.calls[1], /autoloop\.mjs start 6 --target feat\/x --phases action/);
    assert.equal(h.calls.length, 2);
  });

  test('wsl-hung restore: docker, script, a stop for a leftover supervisor, then start; a script failure ends it', async () => {
    const h = harness();
    assert.equal(await perform('restore', { ...h.ctx, kind: 'wsl-hung' }), true);
    assert.deepEqual(h.calls.map((c) => c.split(' ')[0] + ' ' + (c.match(/info|stop|start 6|restore$/) ?? [''])[0]), ['docker info', 'wsl.exe restore', 'node stop', 'node start 6']);
  });

  test('a failed restore script still restarts the loop, and the rung still counts as failed (JAVA-2327)', async () => {
    const bad = harness((l) => /after-wsl-restart/.test(l));
    assert.equal(await perform('restore', { ...bad.ctx, kind: 'wsl-hung' }), false);
    assert.ok(has(bad.calls, /autoloop\.mjs stop/));
    assert.ok(has(bad.calls, /autoloop\.mjs start 6/));
  });

  test('a retry leaves alone a loop the first attempt already brought back, and a stalled one is restarted', async () => {
    const bad = harness((l) => /after-wsl-restart/.test(l));
    const alive = { running: true };
    assert.equal(await perform('restore', { ...bad.ctx, kind: 'wsl-hung', loop: alive, stalled: { own: false, others: [] } }), false);
    assert.ok(!has(bad.calls, /autoloop\.mjs (stop|start)/));
    const stalled = harness();
    await perform('restore', { ...stalled.ctx, kind: 'wsl-hung', loop: alive, stalled: { own: true, others: [] } });
    assert.ok(has(stalled.calls, /autoloop\.mjs start 6/));
  });
});

describe("ladder: a rung that returns ok but does not take", () => {
  const OKR = { afterRung: { ok: true } };
  test("dev-api-down: restore ok while the API stays down gives two restores, then one gave-up", () => {
    const down = { ...OK, devApi: false, devApiWanted: true };
    const { state, log } = drive([down, { ...down, ...OKR }, { ...down, ...OKR }, { ...down, ...OKR }, { ...down, ...OKR }]);
    assert.deepEqual(rungs(log), ["restore", "restore"]);
    assert.equal(state.latch, true);
    assert.equal(phases(log).filter((p) => p === "notify:gave-up").length, 1);
  });

  test("loop-stalled: stop and start ok while the log stays stale latches gave-up", () => {
    const stalled = { ...OK, loopStalled: true };
    const { state, log } = drive([stalled, { ...stalled, ...OKR }, { ...stalled, ...OKR }, { ...stalled, ...OKR }]);
    assert.deepEqual(rungs(log), ["restore", "restore"]);
    assert.equal(state.latch, true);
  });

  test("reset-service ok with WSL still hung latches gave-up instead of repeating", () => {
    const { state, log } = drive([HUNG, HUNG, HUNG, { ...HUNG, ...OKR }, { ...HUNG, ...OKR }, { ...HUNG, ...OKR }, { ...HUNG, ...OKR }, { ...HUNG, ...OKR }]);
    assert.deepEqual(rungs(log), ["stop-loop", "wsl-shutdown", "reset-service", "reset-service"]);
    assert.equal(state.latch, true);
    assert.equal(phases(log).filter((p) => p === "notify:gave-up").length, 1);
  });
});

describe('ladder: a failed stop-loop never latches (JAVA-2559)', () => {
  const failed = { afterRung: { ok: false } };
  const done = { afterRung: { ok: true } };
  test('a hang whose stop-loop failed still walks stop-loop, shutdown, reset, restore', () => {
    const { state, log } = drive([HUNG, HUNG, HUNG, { ...HUNG, ...failed }, { ...HUNG, ...done }, { ...OK, ...done }]);
    assert.deepEqual(rungs(log), ['stop-loop', 'wsl-shutdown', 'reset-service', 'restore']);
    assert.equal(state.latch, false);
  });

  test('a failed stop-loop with WSL answering goes straight to restore', () => {
    const { log } = drive([HUNG, HUNG, HUNG, { ...OK, ...failed }]);
    assert.deepEqual(rungs(log), ['stop-loop', 'restore']);
  });
});
