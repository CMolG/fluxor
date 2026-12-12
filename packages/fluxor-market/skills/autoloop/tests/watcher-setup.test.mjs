// The watcher as setup ships it (JAVA-2233, owner 2026-11-15): per user, with the WSL service reset
// optional. A hung `wsl --shutdown` goes straight to the reset where it is allowed, and gives up with a
// notice that says how to allow it where it is not; the dev API probe takes the snapshot's health URL.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { initial, step } from '../scripts/lib/watcher/ladder.mjs';
import { message } from '../scripts/lib/watcher/notify.mjs';
import { collect } from '../scripts/lib/watcher/probes.mjs';
import { sanitize } from '../scripts/lib/watcher/snapshot.mjs';

const OK = { wsl: true, docker: true, devApi: true, loopStalled: false };
const HUNG = { ...OK, wsl: false };
const MIN = 5 * 60_000; // the third failed probe is 10 minutes in: the ladder's hang window

function drive(cycles, cfg) {
  let state = initial();
  const log = [];
  cycles.forEach((probes, i) => {
    const r = step(state, probes, i * MIN, cfg);
    state = r.state;
    log.push(...r.actions);
  });
  return { state, log };
}
const rungs = (log) => log.filter((a) => a.type === 'rung').map((a) => a.rung);
const notices = (log) => log.filter((a) => a.type === 'notify').map((a) => a.phase);

describe('ladder with and without the service reset', () => {
  test('a shutdown that fails (hung, 2026-11-14) escalates at once to the reset, no retry', () => {
    const { log } = drive([HUNG, HUNG, HUNG, { ...HUNG, afterRung: { ok: true } }, { ...HUNG, afterRung: { ok: false } }], { canReset: true });
    assert.deepEqual(rungs(log), ['stop-loop', 'wsl-shutdown', 'reset-service']);
  });

  test('without the reset, a hung shutdown is retried once and then gives up', () => {
    const { log, state } = drive(
      [HUNG, HUNG, HUNG, { ...HUNG, afterRung: { ok: true } }, { ...HUNG, afterRung: { ok: false } }, { ...HUNG, afterRung: { ok: false } }],
      { canReset: false },
    );
    assert.deepEqual(rungs(log), ['stop-loop', 'wsl-shutdown', 'wsl-shutdown']);
    assert.ok(!rungs(log).includes('reset-service'));
    assert.deepEqual(notices(log), ['open', 'gave-up']);
    assert.equal(state.latch, true);
  });

  test('without the reset, a shutdown that returns but leaves WSL hung is the last rung', () => {
    const { log } = drive(
      [HUNG, HUNG, HUNG, { ...HUNG, afterRung: { ok: true } }, { ...HUNG, afterRung: { ok: true } }, { ...HUNG, afterRung: { ok: true } }],
      { canReset: false },
    );
    assert.deepEqual(rungs(log), ['stop-loop', 'wsl-shutdown', 'wsl-shutdown']);
    assert.deepEqual(notices(log), ['open', 'gave-up']);
  });

  test('without the reset, a shutdown that brings WSL back still restores and recovers', () => {
    const { log } = drive([HUNG, HUNG, HUNG, { ...HUNG, afterRung: { ok: true } }, { ...OK, afterRung: { ok: true } }, OK], { canReset: false });
    assert.deepEqual(rungs(log), ['stop-loop', 'wsl-shutdown', 'restore']);
    assert.deepEqual(notices(log), ['open', 'recovered']);
  });
});

describe('notice', () => {
  test('giving up on a hung WSL without the reset says how to allow it', () => {
    assert.match(message('gave-up', 'wsl-hung', false, { canReset: false }), /watch\.mjs elevate/);
    assert.doesNotMatch(message('gave-up', 'wsl-hung', false, { canReset: true }), /elevate/);
    assert.doesNotMatch(message('gave-up', 'docker-down', false, { canReset: false }), /elevate/);
    assert.match(message('recovered', 'wsl-hung', true, { canReset: false }), /tmux/);
  });
});

describe('dev API health URL', () => {
  const exec = async () => ({ code: 0, stdout: '{}' });
  const cfg = { distro: 'Ubuntu', tree: '/t' };
  test('the probe uses the URL the snapshot script declared', async () => {
    const asked = [];
    const fetchFn = async (u) => (asked.push(u), { status: 200 });
    const p = await collect({ cfg, exec, fetchFn, platform: 'win32', snapshot: { devApi: { dir: '/home/c/api', healthUrl: 'http://localhost:8088/q/health/ready' } } });
    assert.deepEqual(asked, ['http://localhost:8088/q/health/ready']);
    assert.equal(p.devApi, true);
  });

  test('no URL anywhere: no probe and no dev-api-down', async () => {
    const fetchFn = async () => assert.fail('must not fetch');
    const p = await collect({ cfg, exec, fetchFn, platform: 'win32', snapshot: { devApi: { dir: '/home/c/api' } } });
    assert.equal(p.devApiWanted, false);
    assert.equal(p.devApi, undefined);
  });

  test('the snapshot keeps only a local http health URL', () => {
    const keep = sanitize({ devApi: { dir: '/home/c/api', healthUrl: 'http://localhost:8088/q/health/ready' } });
    assert.equal(keep.devApi.healthUrl, 'http://localhost:8088/q/health/ready');
    for (const bad of ['https://evil.example/x', 'http://10.0.0.1:80/x', 'http://localhost:8088/x?y=1', 'file:///etc/passwd']) {
      assert.equal(sanitize({ devApi: { dir: '/home/c/api', healthUrl: bad } }).devApi.healthUrl, undefined, bad);
    }
  });
});
