// The simulated hang from JAVA-2233's acceptance: a stub `wsl -e /bin/true` that never returns, a fake
// clock and no real waits beyond the runner's 50 ms timeout, walks the ladder in order.
import { mkdtempSync } from '../../../tools/test-fixtures/temp-dir.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cycle, newMem } from '../scripts/lib/watcher/cycle.mjs';
import { initial } from '../scripts/lib/watcher/ladder.mjs';
import { run } from '../scripts/lib/watcher/runner.mjs';

const cfg = {
  distro: 'Ubuntu',
  repo: '/home/dev/x',
  tree: '//wsl.localhost/Ubuntu/x',
  resetTask: 'autoloop-watcher\\x-wsl-reset',
  officiumUrl: 'https://o.test',
  projectId: 'p',
  machine: 'm',
  timeouts: { resetWait: 20_000 },
};

/** Never returns for the WSL liveness probe, and for the repair that waits on it; everything else exits 0. */
function stubSpawn(exe, args, opts) {
  const hang = exe === 'wsl.exe' && args.includes('/bin/true');
  const code = hang ? 'setInterval(()=>{},1e9)' : `console.log('{"running":false}')`;
  return spawn(process.execPath, ['-e', code], opts);
}

test('a stub hang is detected after N cycles and walks the ladder in order, one toast per phase', async () => {
  const events = [];
  let t = 0;
  const posts = [];
  const exec = (cmd, ms) => run(cmd, { cfg, timeoutMs: cmd.args.includes("/bin/true") ? 150 : Math.min(ms, 5000), spawn: stubSpawn });
  const ctx = {
    cfg,
    exec,
    sleep: async () => {},
    now: () => (t += 300_000), // 5 minutes a cycle: the third failed probe is 10 minutes in
    log: (e) => events.push(e),
    snapshotPath: join(mkdtempSync(join(tmpdir(), 'cyc-')), 'snapshot.json'),
    platform: 'win32',
    token: 'T',
    fetchFn: async (url, init) => (posts.push(JSON.parse(init.body).phase), { ok: true }),
  };
  const mem = newMem(initial);
  for (let i = 0; i < 9; i++) await cycle(mem, ctx);

  const rungs = events.filter((e) => e.result).map((e) => e.rung);
  assert.deepEqual(rungs, ['stop-loop', 'wsl-shutdown', 'reset-service', 'reset-service']);
  assert.deepEqual(events.filter((e) => e.notify).map((e) => e.notify), ['open', 'gave-up']);
  assert.deepEqual(posts, ['open', 'recovering', 'recovering', 'gave-up']);
  assert.equal(events.filter((e) => e.probe).length, 9);
  assert.ok(events.filter((e) => e.probe).every((e) => typeof e.ms === 'number'), 'each cycle line carries the WSL probe latency');
});

test('a watcher that starts healthy posts board recovered once, and says nothing on the next healthy cycle', async () => {
  const posts = [];
  let t = 0;
  const exec = async (cmd) => ({ code: 0, stdout: cmd.args.includes('--json') ? '{"running":false}' : '' });
  const ctx = {
    cfg,
    exec,
    sleep: async () => {},
    now: () => (t += 60_000),
    log: () => {},
    snapshotPath: join(mkdtempSync(join(tmpdir(), 'cyc-')), 'snapshot.json'),
    platform: 'win32',
    token: 'T',
    fetchFn: async (url, init) => (posts.push(JSON.parse(init.body)), { ok: true, status: 200 }),
  };
  const mem = newMem(initial);
  await cycle(mem, ctx);
  await cycle(mem, ctx);
  assert.deepEqual(posts.map((p) => p.phase), ['recovered']);
  assert.equal(typeof posts[0].since, 'number');
});
