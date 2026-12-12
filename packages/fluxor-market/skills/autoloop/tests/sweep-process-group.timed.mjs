// Run on demand. On Windows set AUTOLOOP_TEST_WSL_DISTRO to the distro under test.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { setTimeout as pause } from 'node:timers/promises';
import test from 'node:test';
import { branch, request, sweepFixture } from './sweep-fixture.mjs';
import { quote } from '../scripts/lib/shell-quote.mjs';
import { sweepLauncher } from '../scripts/lib/sweep-launch.mjs';
import { holders } from '../scripts/lib/run-queue.mjs';

const windows = process.platform === 'win32';
const readyChild = String.raw`
  process.on('SIGTERM', () => {});
  process.on('SIGHUP', () => {});
  const fs = require('node:fs');
  const ready = require('node:path').resolve('..', 'ready');
  fs.writeFileSync(ready + '.tmp', JSON.stringify({
    pid: process.pid,
    token: process.env.AUTOLOOP_RUN_TOKEN,
    cpus: fs.readFileSync('/proc/self/status', 'utf8').match(/^Cpus_allowed_list:\s*(.+)$/m)[1],
  }));
  fs.renameSync(ready + '.tmp', ready);
  setInterval(() => {}, 1000);
`;

test('a live TERM-resistant descendant holds the lease and checkout until the native or WSL runner drains it', {
  timeout: 25_000,
  skip: process.platform !== 'linux' && !(windows && process.env.AUTOLOOP_TEST_WSL_DISTRO),
}, () => checkDrain());

test('a failing process inspection holds both leases until a later inspection confirms cleanup', {
  timeout: 25_000,
  skip: process.platform !== 'linux',
}, () => checkDrain({ fault: 'exit' }));

// card://JAVA-2739: an incomplete row can hide the last live process in the sweep session.
test('a successful listing missing the last live descendant state keeps both leases through deadline cleanup', {
  timeout: 25_000,
  skip: process.platform !== 'linux',
}, () => checkDrain({ fault: 'missing-state' }));

test('a successful listing with a diagnostic and an omitted live descendant keeps both leases until recovery', {
  timeout: 25_000,
  skip: process.platform !== 'linux',
}, () => checkDrain({ fault: 'missing-row' }));

async function checkDrain({ fault } = {}) {
  const partialListing = fault === 'missing-state' || fault === 'missing-row';
  const firstId = request(1);
  const secondId = request(2);
  const program = `
    if (process.env.AUTOLOOP_SWEEP_REQUEST === ${JSON.stringify(firstId)}) {
      require('node:child_process').spawn(process.execPath, ['-e', ${JSON.stringify(readyChild)}], { stdio: 'ignore' }).unref();
      ${fault === 'exit' ? '' : 'setInterval(() => {}, 1000);'}
    }
  `;
  const f = sweepFixture({ setup: `node -e ${quote(program)}`, size: 2 });
  const firstAbort = new AbortController();
  const secondAbort = new AbortController();
  let first, second, child;
  const attempts = `${f.scratch}/inspection-attempts`;
  const inspect = `${f.scratch}/inspection-available`;
  if (fault === 'exit') {
    writeFileSync(`${f.scratch}/ps`, `#!/bin/bash
if [[ ! -f ${quote(inspect)} ]]; then
  printf x >> ${quote(attempts)}
  exit 1
fi
exec /bin/ps "$@"
`, { mode: 0o700 });
  } else if (partialListing) {
    // Hide the last evidence of a live workload process.
    writeFileSync(`${f.scratch}/ps`, `#!/bin/bash
if [[ -f ${quote(inspect)} ]]; then
  exec /bin/ps "$@"
fi
set -eo pipefail
target=$(node -p 'JSON.parse(require("node:fs").readFileSync(process.argv[1])).pid' ${quote(f.scratch + '/ready')})
/bin/ps "$@" | awk -v pid="$target" -v attempts=${quote(attempts)} -v fault=${quote(fault)} '
  { rows[NR] = $0 }
  $4 !~ /^Z/ { liveGroup[$2]++; liveSession[$3]++ }
  $1 == pid && $4 !~ /^Z/ { target = NR; group = $2; session = $3; short = $1 " " $2 " " $3 }
  END {
    if (target && liveGroup[group] == 1 && liveSession[session] == 1) {
      if (fault == "missing-row") {
        delete rows[target]
        print "ps: process inspection failed" > "/dev/stderr"
      } else {
        rows[target] = short
      }
      printf "x" >> attempts
    }
    for (i = 1; i <= NR; i++) if (i in rows) print rows[i]
  }
'
`, { mode: 0o700 });
  }
  const launch = (file, args, options) => {
    if (fault) options.env.PATH = `${f.scratch}:${options.env.PATH}`;
    const p = spawn(file, args, options);
    child ??= p;
    return p;
  };
  const host = sweepLauncher(f.ctx, { launch });
  const command = (id) => `${f.ctx.config.cli} sweep-run --branch ${quote(branch)} --request ${quote(id)}`;
  const queue = (name = 'run-queue') => holders(f.fs(`${f.ctx.stateDir}/${name}`), 2).flatMap(({ lease }) => lease ? [lease.card] : []);
  const running = (pid) => {
    try {
      const file = `/proc/${pid}/stat`;
      const stat = windows
        ? execFileSync('wsl.exe', ['-d', f.ctx.distro, '--', 'cat', file], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
        : readFileSync(file, 'utf8');
      return !/\) Z /.test(stat);
    } catch (error) {
      if (error.code === 'ENOENT' || (windows && error.status === 1)) return false;
      throw error;
    }
  };
  let pid, settled;
  try {
    first = host.runSweep(command(firstId), { AUTOLOOP_SWEEP_REQUEST: firstId },
      { signal: firstAbort.signal, deadline: Date.now() + (partialListing ? 5_000 : 15_000) });
    first.then(() => { settled = true; }, () => { settled = true; });
    const ready = f.fs(`${f.scratch}/ready`);
    const until = Date.now() + 10_000;
    while (!existsSync(ready) && Date.now() < until) await pause(25);
    assert.ok(existsSync(ready), 'the descendant installed its signal handlers');
    const info = JSON.parse(readFileSync(ready, 'utf8'));
    pid = info.pid;
    assert.ok(info.token && running(pid));
    if (spawnHasTaskset(f.ctx.distro)) assert.match(info.cpus, /^\d+$/);
    if (fault) {
      while (!settled && Date.now() < until &&
          (!existsSync(attempts) || readFileSync(attempts, 'utf8').length < 2)) await pause(25);
      assert.ok(existsSync(attempts), 'the owner encountered the failing inspector');
      assert.deepEqual({ queue: queue(), checkout: queue('sweep-checkout') }, {
        queue: [firstId], checkout: [firstId],
      }, 'an untrustworthy listing must keep both leases');
      assert.ok(readFileSync(attempts, 'utf8').length >= 2, 'the owner retried inspection during the fault');
      assert.ok(running(pid), 'the resistant descendant is still alive during the fault');
    }
    assert.deepEqual(queue(), [firstId]);
    if (windows) child.kill('SIGKILL');
    else if (!partialListing) firstAbort.abort();
    second = host.runSweep(command(secondId), { AUTOLOOP_SWEEP_REQUEST: secondId },
      { signal: secondAbort.signal, deadline: Date.now() + 15_000 });
    assert.ok(running(pid));
    assert.deepEqual(queue(), [firstId], 'cleanup keeps the first token and excludes the second request');
    if (fault) writeFileSync(inspect, '');
    assert.match((await first).error, /canceled/);
    assert.equal(running(pid), false, 'the runner resolves after the resistant Linux descendant stops');
    assert.deepEqual(JSON.parse((await second).stdout), { verdict: { domains: [] } });
    assert.deepEqual(queue(), []);
    assert.deepEqual(queue('sweep-checkout'), []);
  } finally {
    if (fault) writeFileSync(inspect, '');
    firstAbort.abort();
    secondAbort.abort();
    if (pid && running(pid)) {
      if (windows) execFileSync('wsl.exe', ['-d', f.ctx.distro, '--', 'kill', '-KILL', String(pid)]);
      else process.kill(pid, 'SIGKILL');
    }
    await Promise.allSettled([first, second]);
    rmSync(f.fs(f.scratch), { recursive: true, force: true });
  }
}

function spawnHasTaskset(distro) {
  try {
    if (distro) execFileSync('wsl.exe', ['-d', distro, '--', 'taskset', '--version']);
    else execFileSync('taskset', ['--version']);
    return true;
  } catch {
    return false;
  }
}
