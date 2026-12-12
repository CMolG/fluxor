// JAVA-2233 send-back: one test per finding, on a fake machine (injected exec, fetch, clock and files).
import { mkdtempSync } from '../../../tools/test-fixtures/temp-dir.mjs';
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cycle, newMem } from '../scripts/lib/watcher/cycle.mjs';
import { initial } from '../scripts/lib/watcher/ladder.mjs';
import { refusal } from '../scripts/lib/watcher/runner.mjs';
import { load, save } from '../scripts/lib/watcher/snapshot.mjs';

const CLI = '.harness/skills/autoloop/scripts/autoloop.mjs';
const cfg = {
  distro: 'Ubuntu',
  repo: '/home/dev/wt/loop-6',
  tree: '//wsl.localhost/Ubuntu/home/dev/wt/loop-6',
  resetTask: 'autoloop-watcher\\x-wsl-reset',
  dockerDesktop: 'C:\\Program Files\\Docker\\Docker\\Docker Desktop.exe',
  officiumUrl: 'https://o.test',
  projectId: 'p',
  machine: 'm',
  devApiUrl: 'http://localhost:8088/q/health/ready',
};
const ok = (stdout = '') => ({ code: 0, stdout, stderr: '', timedOut: false, ms: 1 });
const bad = () => ({ code: 1, stdout: '', stderr: 'x', timedOut: false, ms: 1 });
const SNAPSHOT_JSON = '{"containers":["pg-dev"],"devApi":null,"binfmt":false}';
const isStatus = (c) => c.exe === 'node' && c.args.includes('status');
const isDockerInfo = (c) => c.args.join(' ').endsWith('docker info');

/** A machine whose answers come from `world`; every command is recorded. */
function machine(world, dir = mkdtempSync(join(tmpdir(), 'fnd-'))) {
  const cmds = [];
  const posts = [];
  let t = 1_000_000_000;
  const exec = async (cmd) => {
    cmds.push(cmd);
    if (isStatus(cmd)) return ok(JSON.stringify(world.status(t)));
    if (isDockerInfo(cmd)) return world.docker() ? ok() : bad();
    if (cmd.args.includes('snapshot')) return ok(SNAPSHOT_JSON);
    return ok();
  };
  const ctx = {
    cfg,
    exec,
    sleep: async () => {},
    now: () => (t += 60_000),
    log: () => {},
    snapshotPath: join(dir, 'snapshot.json'),
    platform: 'win32',
    token: 'T',
    fetchFn: async (url, init) => (posts.push(JSON.parse(init.body).phase), { ok: true, status: 200 }),
  };
  return { ctx, cmds, posts, mem: newMem(initial) };
}
const run = async (m, n) => {
  for (let i = 0; i < n; i++) await cycle(m.mem, m.ctx);
};

describe('finding 1: Docker lives in WSL', () => {
  const wslDocker = (...args) => ({ exe: 'wsl.exe', args: ['-d', 'Ubuntu', '-e', ...args] });
  test('the allowlist takes `docker info` inside the distro and nothing else of docker', () => {
    assert.equal(refusal(wslDocker('docker', 'info'), cfg), null);
    for (const args of [['docker', 'run', 'x'], ['docker', 'rm', '-f', 'pg'], ['docker', 'info', '--format', 'x'], ['docker']]) {
      assert.ok(refusal(wslDocker(...args), cfg), args.join(' '));
    }
  });

  test('the docker-up script mode is allowed (as root), an unknown mode is not', () => {
    const script = (mode) => ({ exe: 'wsl.exe', args: ['-d', 'Ubuntu', '-u', 'root', '--', 'bash', `${cfg.repo}/ops/local-dev/after-wsl-restart.sh`, mode] });
    assert.equal(refusal(script('docker-up'), cfg), null);
    assert.ok(refusal(script('bash -c rm'), cfg));
  });

  test('a healthy WSL with Docker answering through WSL is no incident, even when Windows has no docker', async () => {
    const m = machine({ docker: () => true, status: (t) => ({ running: true, updatedAt: t, slots: [{}] }) });
    await run(m, 5);
    assert.ok(m.cmds.some(isDockerInfo));
    assert.ok(!m.cmds.some((c) => c.exe === 'docker'), 'the Windows docker CLI is never asked');
    assert.deepEqual(m.posts, ["recovered"]);
  });

  test('Docker down: the repair starts the service in WSL as root, and never Docker Desktop', async () => {
    let up = false;
    const m = machine({ docker: () => up, status: (t) => ({ running: true, updatedAt: t, slots: [{}] }) });
    const exec = m.ctx.exec;
    m.ctx.exec = async (c) => (c.args.includes('docker-up') && (up = true), exec(c));
    await run(m, 6);
    const dockerUp = m.cmds.filter((c) => c.args.includes('docker-up'));
    assert.equal(dockerUp.length, 1);
    assert.deepEqual(dockerUp[0].args.slice(0, 4), ['-d', 'Ubuntu', '-u', 'root']);
    assert.ok(!m.cmds.some((c) => c.exe === cfg.dockerDesktop));
    assert.ok(!m.cmds.some((c) => c.args.includes('--shutdown')), 'a Docker fault does not restart WSL');
  });
});

describe('finding 2: a snapshot at first start, healthy or not', () => {
  test('Docker is down at the very first cycle and the snapshot is written anyway', async () => {
    const m = machine({ docker: () => false, status: (t) => ({ running: true, updatedAt: t, slots: [{}, {}], target: 'feat/cb' }) });
    await run(m, 1);
    const snap = load(m.ctx.snapshotPath);
    assert.deepEqual(snap.containers, ['pg-dev']);
    assert.equal(snap.loop.slots, 2);
  });

  test('an unhealthy machine does not overwrite the snapshot it already has', async () => {
    const m = machine({ docker: () => false, status: (t) => ({ running: true, updatedAt: t }) });
    save(m.ctx.snapshotPath, { at: 1, loop: { slots: 3, target: 'feat/cb' }, containers: [], devApi: null, binfmt: false });
    await run(m, 2);
    assert.equal(load(m.ctx.snapshotPath).at, 1);
  });
});

describe('finding 4 and the dead supervisor', () => {
  test('dead pid and a stale log: loop-stalled, then ONE start with the snapshot slots and target', async () => {
    let started = false;
    const m = machine({ docker: () => true, status: (t) => (started ? { running: true, updatedAt: t, slots: [{}] } : { running: false, pid: 999, updatedAt: 1 }) });
    const exec = m.ctx.exec;
    m.ctx.exec = async (c) => (c.args.includes('start') && (started = true), exec(c));
    save(m.ctx.snapshotPath, { at: 1, loop: { slots: 6, target: 'feat/cb-java-sprint-5-4', phases: null, standby: false }, containers: [], devApi: null, binfmt: false });
    await run(m, 8);
    const starts = m.cmds.filter((c) => c.exe === 'node' && c.args.includes('start'));
    assert.equal(starts.length, 1);
    assert.deepEqual(starts[0].args, [`${cfg.tree}/${CLI}`, 'start', '6', '--target', 'feat/cb-java-sprint-5-4']);
    assert.ok(!m.cmds.some((c) => c.args.includes('--shutdown')), 'a dead supervisor does not restart WSL');
    assert.equal(m.posts[0], 'open');
  });

  test('a loop stopped on purpose (no slots in the snapshot) is never started', async () => {
    const m = machine({ docker: () => true, status: () => ({ running: false, updatedAt: 1 }) });
    await run(m, 8);
    assert.ok(!m.cmds.some((c) => c.args.includes('start')));
    assert.deepEqual(m.posts, ["recovered"]);
  });

  test('every loop command uses the loop CLI path of the tree, not scripts/autoloop.mjs', async () => {
    const m = machine({ docker: () => true, status: () => ({ running: false, updatedAt: 1 }) });
    await run(m, 1);
    assert.equal(m.cmds.find(isStatus).args[0], `${cfg.tree}/${CLI}`);
  });
});

describe('finding 5: a healthy fake machine', () => {
  test('`once`-style cycles open no incident, post only the one startup recovered and run no repair', async () => {
    const m = machine({ docker: () => true, status: (t) => ({ running: true, updatedAt: t, slots: [{}, {}], target: 'feat/cb' }) });
    const events = [];
    m.ctx.log = (e) => events.push(e);
    await run(m, 6);
    assert.equal(m.mem.ladder.incident, null);
    assert.deepEqual(m.posts, ["recovered"]);
    assert.deepEqual(events.filter((e) => e.rung || e.notify || e.board), []);
    assert.equal(m.cmds.filter((c) => c.args.includes('--shutdown') || c.args.includes('stop') || c.args.includes('start')).length, 0);
    assert.ok(existsSync(m.ctx.snapshotPath));
  });
});
