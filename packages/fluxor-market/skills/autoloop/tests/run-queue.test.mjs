// the run queue holds the machine to `runQueue.size` builds or tests at once.
import { mkdtempSync } from '../../../tools/test-fixtures/temp-dir.mjs';
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { acquire, newLease } from '../scripts/lib/heavy-run.mjs';
import { cpuList, holders, recordRun, pinned, queueConfig, queueRun, queues, runCpus, takeToken, tokenDir, withToken } from '../scripts/lib/run-queue.mjs';

const fresh = () => mkdtempSync(join(tmpdir(), 'run-queue-'));
const slotEnv = { ...process.env, AUTOLOOP_SLOT: '3' };
delete slotEnv.AUTOLOOP_RUN_TOKEN;
const quiet = () => {};

const heldCommand = { slot: '3', command: 'build' };
const barrier = () => {
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  return { promise, resolve };
};

describe('run queue', () => {
  test('lock contention delays the second run until the first releases its token', async () => {
    const dir = fresh();
    const entered = barrier();
    const releaseFirst = barrier();
    const attempt = barrier();
    const retry = barrier();
    const options = { dir, lease: heldCommand };
    const first = withToken(options, async () => {
      entered.resolve();
      await releaseFirst.promise;
    });
    await entered.promise;
    let ran = false;
    const second = withToken({ ...options, log: quiet, pause: () => (attempt.resolve(), retry.promise) }, () => { ran = true; });
    await attempt.promise;
    assert.equal(ran, false);
    releaseFirst.resolve();
    await first;
    retry.resolve();
    await second;
    assert.equal(ran, true);
    assert.equal(holders(dir, 1)[0].lease, null);
  });

  test('a canceled waiter cannot start after the previous run releases its token', async () => {
    const dir = fresh();
    const options = { dir, lease: heldCommand };
    const releaseFirst = barrier();
    const first = withToken(options, () => releaseFirst.promise);
    const cancel = new AbortController();
    const attempted = barrier();
    let ran = false;
    const waiter = withToken({ ...options, signal: cancel.signal, log: () => attempted.resolve() }, () => { ran = true; });
    await attempted.promise;
    cancel.abort();
    await assert.rejects(waiter, { name: 'AbortError' });
    releaseFirst.resolve();
    await first;
    assert.equal(ran, false);
    assert.equal(holders(dir, 1)[0].lease, null);
  });

  test('configuring two tokens allows two owners and exceptions release each token', async () => {
    const dir = fresh();
    const options = { dir, cfg: { runQueue: { size: 2 } }, lease: heldCommand };
    const end = barrier();
    const first = withToken(options, () => end.promise);
    await assert.rejects(withToken(options, (env) => {
      assert.equal(holders(dir, 2).filter((h) => h.lease).length, 2);
      assert.equal(env.AUTOLOOP_RUN_SHARE, '2');
      throw new Error('test failure');
    }), /test failure/);
    assert.equal(holders(dir, 2).filter((h) => h.lease).length, 1);
    end.resolve();
    await first;
    assert.equal(holders(dir, 2).filter((h) => h.lease).length, 0);
  });

  test("a dead holder's token is taken once its lease lapses", () => {
    const dir = fresh();
    const dead = newLease({ slot: '1', command: 'x', ttlSeconds: 1 }, Date.now() - 60_000);
    assert.equal(acquire(tokenDir(dir, 0), dead), true);
    const mine = newLease({ slot: '2', command: 'y', ttlSeconds: 30 }, Date.now());
    assert.equal(takeToken(dir, 1, mine, Date.now()), 0);
    assert.equal(holders(dir, 1)[0].lease.slot, '2');
  });

  test('a live holder keeps its token', () => {
    const dir = fresh();
    acquire(tokenDir(dir, 0), newLease({ slot: '1', command: 'x', ttlSeconds: 120 }, Date.now()));
    assert.equal(takeToken(dir, 1, newLease({ slot: '2', command: 'y', ttlSeconds: 120 }, Date.now()), Date.now()), -1);
  });

  test('outside a slot, already holding a token, or with the queue off, the command runs at once', () => {
    assert.equal(queues({}, { AUTOLOOP_SLOT: '1' }), true);
    assert.equal(queues({}, {}), false, 'a person at the terminal never waits');
    assert.equal(queues({}, { AUTOLOOP_SLOT: '1', AUTOLOOP_RUN_TOKEN: 'x' }), false, 'a queued command that queues again');
    assert.equal(queues({ runQueue: { enabled: false } }, { AUTOLOOP_SLOT: '1' }), false);
  });

  test('a nested run does not wait on the token its parent holds', async () => {
    const dir = fresh();
    acquire(tokenDir(dir, 0), newLease({ slot: '3', command: 'parent', ttlSeconds: 120 }, Date.now()));
    const code = await queueRun({ dir, cfg: { runQueue: { size: 1 } }, slot: '3', command: [process.execPath, '-e', '0'],
      env: { ...slotEnv, AUTOLOOP_RUN_TOKEN: 'parent' }, log: quiet });
    assert.equal(code, 0);
  });

  test('memory pressure returns the token before waiting and retries after memory frees', async () => {
    const dir = fresh();
    let free = 1;
    const said = [];
    const cfg = { runQueue: { minFreeGb: 3, waitLogSeconds: 0 } };
    await withToken({ dir, cfg, lease: heldCommand, freeGb: () => free, log: (line) => said.push(line),
      pause: async () => {
        assert.equal(holders(dir, 1)[0].lease, null);
        free = 10;
      },
    }, () => assert.equal(holders(dir, 1)[0].lease.command, heldCommand.command));
    assert.match(said[0], /1\.0 GiB available, under 3 GiB/);
  });
});

// card://JAVA-2749: `runQueue.cpus` caps the CPU every build and test of the loop shares.
describe('run queue CPU cap', () => {
  test('a percentage or a count names the top cores, and anything that caps nothing is null', () => {
    assert.equal(cpuList('50%', '0-15'), '8-15');
    assert.equal(cpuList('25%', '0-15'), '12-15');
    assert.equal(cpuList(4, '0-15'), '12-15');
    assert.equal(cpuList('1%', '0-15'), '15', 'never below one core');
    assert.equal(cpuList('50%', '8-15'), '12-15');
    assert.equal(cpuList('50%', '2,5-8,12-14'), '8,12-14');
    for (const none of [null, undefined, 0, '0%', 8, '100%', 20, 'half', 2.5]) assert.equal(cpuList(none, '8-15'), null, String(none));
  });

  test('the pinned command keeps its argv, and a shell line uses the default Unix shell', () => {
    assert.deepEqual(pinned(['node', 'x.mjs', '--only', 'a b'], '8-15'), ['taskset', '-c', '8-15', 'node', 'x.mjs', '--only', 'a b']);
    assert.deepEqual(pinned(['pnpm test && echo ok'], '8-15'), ['taskset', '-c', '8-15', '/bin/sh', '-c', 'pnpm test && echo ok']);
  });

  test('it pins only on Linux, with taskset, and only when the setting is on', () => {
    const q = queueConfig({ runQueue: { cpus: '50%' } });
    const host = { platform: 'linux', affinity: () => '0-15' };
    assert.equal(runCpus(q, host), '8-15');
    assert.equal(runCpus(q, { ...host, platform: 'win32' }), null);
    assert.equal(runCpus(q, { ...host, affinity: () => null }), null);
    assert.equal(runCpus(queueConfig({}), host), null, 'unset is no cap');
  });

  const commandProbe = (out) => [process.execPath, '-e', `
    const fs = require('node:fs');
    const mask = fs.readFileSync('/proc/self/status', 'utf8').match(/^Cpus_allowed_list:\\s*(.+)$/m)[1];
    fs.writeFileSync(${JSON.stringify(out)}, JSON.stringify([mask, require('node:os').availableParallelism()]));
  `];
  const allowedCpus = process.platform === 'linux'
    ? readFileSync('/proc/self/status', 'utf8').match(/^Cpus_allowed_list:\s*(.+)$/m)[1].split(',').flatMap((range) => {
      const [first, last = first] = range.split('-').map(Number);
      return Array.from({ length: last - first + 1 }, (_, index) => first + index);
    })
    : [];
  const hasTaskset = process.platform === 'linux' && spawnSync('taskset', ['--version']).status === 0;

  test('a queued run selects the top IDs from an inherited sparse mask', { skip: !hasTaskset || allowedCpus.length < 3 }, () => {
    const dir = fresh();
    const out = join(dir, 'cores.txt');
    const inherited = [allowedCpus[0], allowedCpus[2]];
    const queueUrl = new URL('../scripts/lib/run-queue.mjs', import.meta.url).href;
    const result = spawnSync('taskset', ['-c', inherited.join(','), process.execPath, '--input-type=module', '-e', `
      import { queueRun } from ${JSON.stringify(queueUrl)};
      process.exitCode = await queueRun(${JSON.stringify({
        dir, cfg: { runQueue: { cpus: '50%' } }, slot: '3', command: commandProbe(out),
      })});
    `], { env: slotEnv, encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(JSON.parse(readFileSync(out, 'utf8')), [String(inherited[1]), 1]);
    assert.match(result.stderr, new RegExp(`pinned to CPUs ${inherited[1]}\\b`));
  });

  test('a capped run preserves inherited affinity when taskset is missing from its PATH', { skip: allowedCpus.length < 2 }, async () => {
    const dir = fresh();
    const baseline = join(dir, 'baseline.json');
    const capped = join(dir, 'capped.json');
    const env = { ...slotEnv, PATH: dir };
    const said = [];
    const run = (cfg, out) => queueRun({ dir, cfg, slot: '3', env, log: (line) => said.push(line), command: commandProbe(out) });
    assert.equal(await run({}, baseline), 0);
    assert.equal(await run({ runQueue: { cpus: 1 } }, capped), 0, said.join('\n'));
    assert.equal(readFileSync(capped, 'utf8'), readFileSync(baseline, 'utf8'));
    assert.deepEqual(said, []);
  });

  test('a capped shell line works when only taskset is on its PATH', { skip: !hasTaskset || allowedCpus.length < 2 }, async () => {
    const dir = fresh();
    const taskset = spawnSync('/bin/sh', ['-c', 'command -v taskset'], { encoding: 'utf8' });
    assert.equal(taskset.status, 0, taskset.stderr);
    symlinkSync(taskset.stdout.trim(), join(dir, 'taskset'));

    const said = [];
    const env = { ...slotEnv, PATH: dir };
    const run = (cpus) => queueRun({ dir, cfg: { runQueue: { cpus } }, slot: '3', env,
      log: (line) => said.push(line), command: ['exit 7'] });
    assert.equal(await run(0), 7);
    assert.equal(await run(1), 7, said.join('\n'));
    assert.deepEqual(said, [`run queue: pinned to CPUs ${allowedCpus.at(-1)}`]);
  });

  // card://JAVA-2850: every finished run leaves one history line, so a claimed test run can be checked later.
  describe('history', () => {
    const lines = (dir) => readFileSync(join(dir, 'history.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));

    test('a queued run appends its card, command, exit code and head', async () => {
      const dir = fresh();
      const code = await queueRun({ dir, cfg: { runQueue: { size: 1 } }, slot: '3', card: 'JAVA-7', command: [process.execPath, '-e', 'process.exit(3)'], env: slotEnv, log: quiet });
      assert.equal(code, 3);
      const [line] = lines(dir);
      assert.equal(line.card, 'JAVA-7');
      assert.equal(line.exit, 3);
      assert.equal(line.command, `${process.execPath} -e process.exit(3)`);
      assert.match(line.head, /^[0-9a-f]{40}$/);
      assert.ok(Date.parse(line.at));
    });

    test('a run outside a loop slot is recorded too, and a second run appends', async () => {
      const dir = fresh();
      const env = { ...process.env, AUTOLOOP_CARD: 'JAVA-8' };
      delete env.AUTOLOOP_SLOT;
      await queueRun({ dir, cfg: {}, command: [process.execPath, '-e', '0'], env, log: quiet });
      await queueRun({ dir, cfg: {}, command: [process.execPath, '-e', '0'], env, log: quiet });
      assert.deepEqual(lines(dir).map((l) => [l.card, l.exit]), [['JAVA-8', 0], ['JAVA-8', 0]]);
    });

    test('the card falls back to the KEY of a wt/<KEY> branch, else null', () => {
      const repo = fresh();
      spawnSync('git', ['init', '-q', '-b', 'wt/JAVA-9', repo]);
      const dir = fresh();
      recordRun({ dir, command: ['x'], exit: 0, cwd: repo, env: {} });
      spawnSync('git', ['-C', repo, 'checkout', '-q', '-b', 'other']);
      recordRun({ dir, command: ['x'], exit: 0, cwd: repo, env: {} });
      assert.deepEqual(lines(dir).map((l) => l.card), ['JAVA-9', null]);
    });

    test('a write error is ignored', () => {
      const dir = join(fresh(), 'a-file');
      writeFileSync(dir, '');
      assert.doesNotThrow(() => recordRun({ dir, command: ['x'], exit: 0, env: {} }));
      assert.equal(existsSync(join(dir, 'history.jsonl')), false);
    });
  });
});
