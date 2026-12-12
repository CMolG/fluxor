// The Run sweep button's supervisor half: a request is validated, run once, and reported on the next beat.
import { mkdtempSync } from '../../../tools/test-fixtures/temp-dir.mjs';
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { parseOrder, remoteEnv } from '../scripts/lib/remote.mjs';
import { sweepLauncher } from '../scripts/lib/sweep-launch.mjs';
import { acknowledgeReport, parseSweep, parseSweepResult, pendingReport, stepSweep, sweepEnabled, sweepLimitMinutes } from '../scripts/lib/sweep-step.mjs';

const ID = '6f1c2f0e-8b1a-4b53-9c1d-0a1b2c3d4e5f';
const idOf = (n) => `6f1c2f0e-8b1a-4b53-9c1d-0a1b2c3d4e${String(n).padStart(2, '0')}`;
const config = { remoteSwitch: { command: 'beat', sweepCommand: 'sweep-cmd' } };
const lineOf = (w) => `sweep-run --branch '${w.branch}'`;
const verdict = JSON.stringify({ branch: 'b', verdict: { domains: [] } });
const flush = () => new Promise((r) => setImmediate(r));
const acknowledgeBeat = () => {
  const report = pendingReport();
  acknowledgeReport(report);
  return report;
};

describe('a requested sweep', () => {
  test('parseSweep keeps only a UUID id and a safe branch, and parseOrder carries it', () => {
    assert.deepEqual(parseSweep({ requestId: ID, branch: 'feat/cb-1' }), { requestId: ID, branch: 'feat/cb-1' });
    for (const bad of [null, {}, { requestId: 'x', branch: 'a' }, { requestId: ID, branch: 'a; rm -rf /' }, { requestId: ID, branch: '../x' }, { requestId: ID, branch: '-x' }, { requestId: ID, branch: 'a b' }]) {
      assert.equal(parseSweep(bad), null, JSON.stringify(bad));
    }
    assert.deepEqual(parseOrder(JSON.stringify({ command: null, sweep: { requestId: ID, branch: 'b' } })).sweep, { requestId: ID, branch: 'b' });
    assert.equal('sweep' in parseOrder(JSON.stringify({ command: null, sweep: { requestId: 'x', branch: 'b' } })), false);
  });

  test('without a sweepCommand nothing runs and the env says nothing about sweeps', () => {
    const calls = [];
    assert.equal(sweepEnabled({ remoteSwitch: { command: 'beat' } }), false);
    assert.equal(stepSweep({ config: { remoteSwitch: { command: 'beat' } } }, { requestId: ID, branch: 'b' }, { log() {}, runSweep: (c) => calls.push(c) }), false);
    assert.deepEqual(calls, []);
    assert.equal('AUTOLOOP_ACCEPTS' in remoteEnv({}, false, [], { remoteSwitch: { command: 'beat' } }), false);
  });

  test('it runs once on its branch, reports running, then failed with the reason, and never twice', async () => {
    const calls = [];
    let finish;
    const deps = { log() {}, sweepLine: lineOf, runSweep: (c, env) => (calls.push([c, env]), new Promise((r) => (finish = r))) };
    const sweep = { requestId: ID, branch: 'feat/cb-1' };
    assert.equal(stepSweep({ config }, sweep, deps), true);
    assert.equal(stepSweep({ config }, sweep, deps), false);
    assert.deepEqual(calls, [["sweep-run --branch 'feat/cb-1'", { AUTOLOOP_SWEEP_REQUEST: ID }]]);
    assert.deepEqual(acknowledgeBeat(), { requestId: ID, state: 'running' });
    assert.equal(acknowledgeBeat(), null);
    finish({ error: 'exit 2: boom' });
    await flush();
    assert.deepEqual(acknowledgeBeat(), { requestId: ID, state: 'failed', reason: 'exit 2: boom' });
    assert.equal(stepSweep({ config }, sweep, deps), false, 'a request already run is not run again');
    const env = remoteEnv({}, false, [], config, { requestId: ID, state: 'running' });
    assert.equal(env.AUTOLOOP_ACCEPTS, 'systema.sweep');
    assert.equal(JSON.parse(env.AUTOLOOP_SWEEP_REPORT).state, 'running');
  });
});

describe('a sweep that outlives the liaison cut', () => {
  test('it keeps going past 30 s and its result is reported', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    let finish;
    const deps = { log() {}, sweepLine: lineOf, runSweep: () => new Promise((r) => (finish = r)) };
    stepSweep({ config }, { requestId: idOf(1), branch: 'b' }, deps);
    acknowledgeBeat();
    t.mock.timers.tick(31_000);
    finish({ stdout: `noise\n${JSON.stringify({ failed: 'boom' })}\n` });
    await flush();
    assert.deepEqual(acknowledgeBeat(), { requestId: idOf(1), state: 'failed', reason: 'boom' });
  });

  test('a verdict on the last line reports nothing: the server completes the request', async () => {
    const deps = { log() {}, sweepLine: lineOf, runSweep: async () => ({ stdout: `${verdict}\n` }) };
    stepSweep({ config }, { requestId: idOf(2), branch: 'b' }, deps);
    acknowledgeBeat();
    await flush();
    assert.equal(acknowledgeBeat(), null);
  });

  test('past its own limit it reports failed, naming the limit and its key, and aborts the run', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    let signal;
    let cleaned;
    const deps = {
      log() {},
      sweepLine: lineOf,
      runSweep: (c, e, o) => ((signal = o.signal), new Promise((resolve) => { cleaned = resolve; })),
      sweepQueueWaitSeconds: (requestId) => {
        assert.equal(requestId, idOf(3));
        assert.equal(signal.aborted, false, 'read the lease before abort releases it');
        return 17;
      },
    };
    const cfg = { remoteSwitch: { sweepCommand: 'x', sweepTimeoutMinutes: 2 } };
    stepSweep({ config: cfg }, { requestId: idOf(3), branch: 'b' }, deps);
    acknowledgeBeat();
    t.mock.timers.tick(119_000);
    assert.equal(signal.aborted, false);
    t.mock.timers.tick(1_000);
    await flush();
    assert.equal(signal.aborted, true);
    const r = pendingReport();
    assert.equal(r.state, 'failed');
    assert.match(r.reason, /2-minute limit \(remoteSwitch\.sweepTimeoutMinutes\)/);
    assert.match(r.reason, /17 s waiting for a run-queue token/);
    const next = { requestId: idOf(6), branch: 'b' };
    assert.equal(stepSweep({ config: cfg }, next, deps), false, 'cleanup still owns the checkout');
    cleaned({ stdout: verdict });
    await flush();
    assert.equal(pendingReport(), r, 'late completion cannot replace failure');
    assert.equal(stepSweep({ config: cfg }, next, deps), false, 'admission waits for the failure acknowledgment');
    assert.equal(acknowledgeBeat(), r);
    assert.equal(pendingReport(), null, 'the successful beat acknowledges the failure');
    assert.equal(stepSweep({ config: cfg }, next, deps), true);
    acknowledgeBeat();
    cleaned({ stdout: verdict });
    await flush();

  });

  test('the limit defaults to 50 minutes and never passes 55', () => {
    assert.equal(sweepLimitMinutes({ remoteSwitch: {} }), 50);
    assert.equal(sweepLimitMinutes({ remoteSwitch: { sweepTimeoutMinutes: 90 } }), 55);
    assert.equal(sweepLimitMinutes({ remoteSwitch: { sweepTimeoutMinutes: 0 } }), 1);
  });

  test('a cancel marker I/O error still reports the deadline and waits for the owner', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const root = mkdtempSync(join(tmpdir(), 'sweep-cancel-'));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const cfg = { remoteSwitch: { sweepCommand: 'x', sweepTimeoutMinutes: 1 } };
    const requestId = idOf(8);
    let job, run;
    const launcher = sweepLauncher({ config: cfg, root, stateDir: root, fs: (path) => path }, {
      launch(_file, _args, { env }) {
        job = env.AUTOLOOP_SWEEP_JOB;
        writeFileSync(join(job, 'claim'), 'owner');
        mkdirSync(join(job, 'cancel'));
        return Object.assign(new EventEmitter(), {
          stdout: new PassThrough(), stderr: new PassThrough(),
          kill: () => assert.fail('the launcher must leave the lease owner alive'),
        });
      },
    });
    const deps = {
      ...launcher, log() {}, sweepLine: lineOf,
      runSweep: (...args) => (run = launcher.runSweep(...args)),
    };
    const next = { requestId: idOf(9), branch: 'b' };
    try {
      assert.equal(stepSweep({ config: cfg }, { requestId, branch: 'b' }, deps), true);
      acknowledgeBeat();
      t.mock.timers.tick(60_000);
      await flush();
      const report = acknowledgeBeat();
      assert.equal(report?.state, 'failed');
      assert.equal(report.requestId, requestId);
      assert.match(report.reason, /1-minute limit/);
      assert.ok(existsSync(job), 'the owner still has its job directory');
      assert.equal(stepSweep({ config: cfg }, next, deps), false);
    } finally {
      if (run) {
        writeFileSync(join(job, 'result'), JSON.stringify({ error: 'the sweep was canceled' }));
        t.mock.timers.tick(50);
        await run;
        await flush();
      }
    }
    assert.equal(pendingReport(), null, 'the owner result must not produce another failure report');
    assert.equal(existsSync(job), false);
  });
});

describe('a sweep that exits 0 is a success only with a verdict', () => {
  test('{failed}, {skipped}, garbage and nothing are each a failure', () => {
    assert.deepEqual(parseSweepResult(JSON.stringify({ failed: 'x' })), { error: 'x' });
    assert.deepEqual(parseSweepResult(JSON.stringify({ skipped: 'no credential' })), { error: 'skipped: no credential' });
    for (const bad of ['', '   \n', 'not json', '[]', '{}', 'null', '{"verdict":{"domains":[{}]}}']) assert.match(parseSweepResult(bad).error, /printed no result/, JSON.stringify(bad));
    assert.deepEqual(parseSweepResult(`log line\n${verdict}\n`), { ok: true });
  });

  test('stepSweep reports failed for skipped, empty output, or an invalid verdict', async () => {
    for (const [n, stdout, want] of [[4, JSON.stringify({ skipped: 'no credential' }), 'skipped: no credential'], [5, '', 'the sweep printed no result'], [7, '{"verdict":{}}', 'the sweep printed no result']]) {
      const deps = { log() {}, sweepLine: lineOf, runSweep: async () => ({ stdout }) };
      stepSweep({ config }, { requestId: idOf(n), branch: 'b' }, deps);
      acknowledgeBeat();
      await flush();
      assert.equal(acknowledgeBeat().reason, want);
    }
  });
});
