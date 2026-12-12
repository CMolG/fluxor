import { mkdtempSync } from '../../../tools/test-fixtures/temp-dir.mjs';
// Run on demand. A real instrument process and its descendant are stopped at the cutoff.
import assert from 'node:assert/strict';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as pause } from 'node:timers/promises';
import { snapshot } from '../scripts/lib/baseline.mjs';
import { runInstrument } from '../scripts/lib/measurement.mjs';

function running(pid) {
  try { return !/\) Z /.test(readFileSync(`/proc/${pid}/stat`, 'utf8')); }
  catch (error) { if (error.code === 'ENOENT') return false; throw error; }
}

test('a hanging instrument and its TERM-resistant descendant stop before the caller can post', {
  skip: process.platform !== 'linux',
  timeout: 8_000,
}, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'systema-instrument-'));
  const ready = join(dir, 'ready');
  let pid;
  try {
    const child = "process.on('SIGTERM', () => {}); process.send(process.pid); setInterval(() => {}, 1000)";
    const instrument = "const child = require('node:child_process').spawn(process.execPath, ['-e', "
      + JSON.stringify(child) + "], {stdio: ['ignore', 'ignore', 'ignore', 'ipc']});"
      + "child.on('message', (pid) => require('node:fs').writeFileSync(process.argv[1], String(pid)));";
    const result = await runInstrument([process.execPath, '-e', instrument, ready],
      { cutoff: Date.now() + 1_000, grouped: true });
    pid = Number(readFileSync(ready, 'utf8'));
    assert.ok(pid, 'the descendant installed its handler before the cutoff');
    assert.deepEqual(result, { ok: false, reason: 'budget' });
    assert.equal(running(pid), false);
  } finally {
    if (pid && running(pid)) process.kill(pid, 'SIGKILL');
    rmSync(dir, { recursive: true, force: true });
  }
});

// card://JAVA-2739: coverage recovery must not turn an unverified cleanup into a completed snapshot.
test('snapshot waits for verified termination when inspection fails at the cutoff', {
  skip: process.platform !== 'linux',
  timeout: 10_000,
}, async ({ signal }) => {
  const dir = mkdtempSync(join(tmpdir(), 'systema-inspector-'));
  const ready = join(dir, 'ready');
  const attempts = join(dir, 'attempts');
  const mode = join(dir, 'mode');
  writeFileSync(mode, 'partial');
  writeFileSync(join(dir, 'ps'), `#!/bin/sh
dir=\${0%/*}
mode=$(cat "$dir/mode")
printf '%s\\n' "$mode" >> "$dir/attempts"
case "$mode" in
  partial)
    printf 'ps: process inspection failed\n' >&2
    exec /bin/ps -p "$PPID" -o pid=,pgid=,stat=
    ;;
  failed) exit 1 ;;
  empty) exit 0 ;;
esac
exec /bin/ps "$@"
`, { mode: 0o700 });
  const path = process.env.PATH;
  process.env.PATH = `${dir}:${path}`;
  const posts = [];
  let pid, result, settled;
  const waitFor = async (condition) => {
    while (!condition()) await pause(20, undefined, { signal });
  };
  const descendant = `
    process.on('SIGTERM', () => {});
    const fs = require('node:fs');
    const ready = process.argv[1];
    fs.writeFileSync(ready + '.tmp', String(process.pid));
    fs.renameSync(ready + '.tmp', ready);
    setInterval(() => {}, 1_000);
  `;
  const instrument = `
    require('node:child_process').spawn(process.execPath, ['-e', ${JSON.stringify(descendant)}, process.argv[1]],
      { stdio: 'ignore' }).unref();
    setInterval(() => {}, 1_000);
  `;

  try {
    result = snapshot({
      ref: 'tip', git: () => 'abc', readAttestation: () => '{}',
      coverage: async () => {
        const outcome = await runInstrument([process.execPath, '-e', instrument, ready],
          { cutoff: Date.now() + 1_000, grouped: true });
        assert.deepEqual(outcome, { ok: false, reason: 'budget' });
        throw new Error(outcome.reason);
      },
      call: async (_method, url) => {
        if (url === '/snapshots') return { snapshot: { id: 'probe' } };
        posts.push({ url, alive: running(pid) });
        return { status: 'COMPLETED' };
      },
    });
    result.then(() => { settled = true; }, () => { settled = true; });
    await waitFor(() => existsSync(ready));
    pid = Number(readFileSync(ready, 'utf8'));
    assert.ok(running(pid), 'the descendant installed its handler and is alive');
    const inspectionCount = (kind) => existsSync(attempts)
      ? readFileSync(attempts, 'utf8').split('\n').filter((line) => line === kind).length
      : 0;
    await waitFor(() => settled || inspectionCount('partial') >= 2);
    assert.deepEqual(posts, [], 'partial output with a diagnostic must block both snapshot POSTs');

    writeFileSync(mode, 'failed');
    await waitFor(() => settled || (inspectionCount('failed') > 0 && !running(pid)));
    assert.deepEqual(posts, [], 'inspection failure must block both snapshot POSTs');
    assert.equal(running(pid), false, 'cleanup escalates while inspection is unavailable');

    writeFileSync(mode, 'empty');
    await waitFor(() => settled || inspectionCount('empty') >= 2);
    assert.deepEqual(posts, [], 'an empty process listing cannot confirm termination');
    writeFileSync(mode, 'healthy');

    assert.equal((await result).coverageNotMeasured, 'coverage failed: budget');
    assert.deepEqual(posts, [
      { url: '/snapshots/probe:submit', alive: false },
      { url: '/snapshots/probe:complete', alive: false },
    ]);
  } finally {
    writeFileSync(mode, 'healthy');
    if (!pid && existsSync(ready)) pid = Number(readFileSync(ready, 'utf8'));
    if (pid && running(pid)) process.kill(pid, 'SIGKILL');
    await result?.catch(() => {});
    process.env.PATH = path;
    rmSync(dir, { recursive: true, force: true });
  }
});
