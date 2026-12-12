// The watcher's ladder and runner (JAVA-2233): pure steps with an injected clock, and the allowlist.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { initial, step } from '../scripts/lib/watcher/ladder.mjs';
import { refusal, run } from '../scripts/lib/watcher/runner.mjs';

const OK = { wsl: true, docker: true, devApi: true, loopStalled: false };
const HUNG = { ...OK, wsl: false };
const MIN = 60_000;

/** Runs cycles, returning every action in order and the final state. */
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
const phases = (log, type) => log.filter((a) => a.type === type).map((a) => a.phase);

// A hang that has lasted 10 one-minute cycles opens at the 11th failed probe (`now - since >= 10 min`).
const HANG = Array(11).fill(HUNG);
const FOR = (minutes, probes = HUNG) => Array(minutes + 1).fill(probes);

describe('ladder', () => {
  test('a run of failed probes shorter than the window opens nothing, and an answer resets it', () => {
    assert.deepEqual(drive([...FOR(9), OK, ...FOR(9)]).log, []);
  });

  test('a slow probe under load (9 minutes of failures, a lease held) opens no incident', () => {
    const loaded = { ...HUNG, underLoad: true };
    assert.deepEqual(drive([...FOR(9, loaded), OK]).log, []);
  });

  test('a hung WSL walks stop-loop, shutdown, reset, restore in order', () => {
    const ok = { rung: null, ok: true };
    const { log } = drive([
      ...HANG, // opens at the 10-minute mark: stop-loop
      { ...HUNG, afterRung: { ok: true } }, // stop worked, WSL still down: shutdown
      { ...HUNG, afterRung: { ok: true } }, // shutdown returned, still down: reset
      { ...OK, afterRung: ok }, // WSL answers: restore
      OK,
    ]);
    assert.deepEqual(rungs(log), ['stop-loop', 'wsl-shutdown', 'reset-service', 'restore']);
    assert.deepEqual(phases(log, 'notify'), ['open', 'recovered']);
  });

  test('probes that never answer open exactly at the 10-minute mark', () => {
    assert.deepEqual(drive(FOR(9)).log, []);
    assert.deepEqual(rungs(drive(FOR(10)).log), ['stop-loop']);
  });

  test('a hang that starts while a lease is held waits 20 minutes, and a pause never released still opens', () => {
    const loaded = { ...HUNG, underLoad: true };
    assert.deepEqual(drive(FOR(19, loaded)).log, []);
    assert.deepEqual(rungs(drive(FOR(20, loaded)).log), ['stop-loop']);
  });

  test('a flapping probe for 30 minutes opens no incident: each answer resets the window', () => {
    const flap = Array.from({ length: 30 }, (_, i) => (i % 3 === 2 ? OK : HUNG));
    assert.deepEqual(drive(flap).log, []);
  });

  test('wslFailuresToAct still applies: two failed probes 10 minutes apart are not a hang', () => {
    let r = step(initial(), HUNG, 0);
    r = step(r.state, HUNG, 11 * MIN);
    assert.deepEqual(r.actions, []);
  });

  // a failed stop-loop is never judged (JAVA-2559), so these use the restore rung of a Docker incident
  const DOWN = { ...OK, docker: false };
  const DOWN_FAIL = { ...DOWN, afterRung: { ok: false } };

  test('a rung that fails twice latches gave-up with one notification, and stays quiet', () => {
    const { state, log } = drive([DOWN, DOWN_FAIL, DOWN_FAIL, DOWN, DOWN, DOWN, DOWN]);
    assert.equal(state.latch, true);
    assert.deepEqual(phases(log, 'notify'), ['open', 'gave-up']);
    assert.deepEqual(rungs(log), ['restore', 'restore']);
  });

  test('only a healthy cycle resets the latch', () => {
    const { state } = drive([DOWN, DOWN_FAIL, DOWN_FAIL, OK]);
    assert.equal(state.latch, false);
    assert.equal(state.incident, null);
  });

  test('a latched incident that turns healthy leaves the board: notify and board recovered (JAVA-2327)', () => {
    const { log } = drive([DOWN, DOWN_FAIL, DOWN_FAIL, OK]);
    assert.deepEqual(phases(log, 'notify'), ['open', 'gave-up', 'recovered']);
    assert.equal(log.filter((a) => a.type === 'board' && a.phase === 'recovered').length, 1);
  });

  test('the cooldown holds a new incident back', () => {
    const { log } = drive([...HANG, OK, OK, ...HANG], { cooldownMinutes: 60 });
    assert.deepEqual(phases(log, 'notify'), ['open', 'recovered']);
  });

  test('docker-down and loop-stalled take their short path, no WSL rungs', () => {
    assert.deepEqual(rungs(drive([{ ...OK, docker: false }]).log), ['restore']);
    assert.deepEqual(rungs(drive([{ ...OK, loopStalled: true }]).log), ['restore']);
  });

  test('dev-api-down acts only when the snapshot recorded a dev API', () => {
    assert.deepEqual(rungs(drive([{ ...OK, devApi: false }]).log), []);
    assert.deepEqual(rungs(drive([{ ...OK, devApi: false, devApiWanted: true }]).log), ['restore']);
  });

  test('50 failing cycles make one toast and at most two board posts per incident', () => {
    const fail = { ...HUNG, afterRung: { ok: false } };
    const { log } = drive([...HANG, ...Array(40).fill(fail)]);
    assert.equal(log.filter((a) => a.type === 'notify').length, 2);
    assert.ok(log.filter((a) => a.type === 'board' && a.phase !== 'recovering').length <= 2);
  });
});

const cfg = {
  distro: 'Ubuntu',
  repo: '/home/dev/wt/loop-6',
  tree: '//wsl.localhost/Ubuntu/home/dev/wt/loop-6',
  resetTask: 'autoloop-watcher\\x-wsl-reset',
  dockerDesktop: 'C:\\Program Files\\Docker\\Docker\\Docker Desktop.exe',
  productionHost: 'prod.example.test',
  pidCheck: (pid) => pid === 4242,
};

describe('runner allowlist', () => {
  const allowed = [
    ['wsl.exe', ['-d', 'Ubuntu', '-e', '/bin/true']],
    ['wsl.exe', ['--shutdown']],
    ['wsl.exe', ['-d', 'Ubuntu', '-u', 'root', '--', 'bash', '/home/dev/wt/loop-6/ops/local-dev/after-wsl-restart.sh', 'restore', '--dry-run']],
    ['schtasks.exe', ['/Run', '/TN', cfg.resetTask]],
    ['claude', ['agents', '--json']],
    ['docker', ['info']],
    ['node', [`${cfg.tree}/.harness/skills/autoloop/scripts/autoloop.mjs`, 'stop', '--reason', 'watcher: wsl-hung']],
    ['taskkill.exe', ['/PID', '4242']],
    ['taskkill.exe', ['/PID', '4242', '/F']],
    [cfg.dockerDesktop, []],
  ];
  for (const [exe, args] of allowed) {
    test(`allows ${exe} ${args.join(' ')}`.slice(0, 90), () => assert.equal(refusal({ exe, args }, cfg), null));
  }

  const refused = [
    ['ssh', ['root@prod.example.test']],
    ['scp.exe', ['a', 'b']],
    ['rsync', ['-a']],
    ['nc', ['host', '22']],
    ['tmux', ['send-keys']],
    ['shutdown.exe', ['/r']],
    ['powershell.exe', ['-Command', 'Restart-Computer']],
    ['wsl.exe', ['--unregister', 'Ubuntu']],
    ['wsl.exe', ['-e', 'bash', '-c', 'rm -rf /']],
    ['taskkill.exe', ['/PID', '9999']],
    ['taskkill.exe', ['/PID', '9999', '/F']],
    ['taskkill.exe', ['/PID', '4242', '/T']],
    ['taskkill.exe', ['/PID', '4242', '/F', '/T']],
    ['taskkill.exe', ['/IM', 'node.exe']],
    ['node', ['evil.mjs']],
    ['docker', ['run', '--privileged', 'x']],
    ['curl', ['http://prod.example.test']],
  ];
  for (const [exe, args] of refused) {
    test(`refuses ${exe} ${args.join(' ')}`.slice(0, 90), () => assert.ok(refusal({ exe, args }, cfg)));
  }

  test('refuses a shell string and an argument naming the production host', () => {
    assert.ok(refusal({ exe: 'docker info', args: [] }, cfg));
    assert.ok(refusal({ exe: 'node', args: [`${cfg.tree}/.harness/skills/autoloop/scripts/autoloop.mjs`, 'stop', 'prod.example.test'] }, cfg));
    assert.throws(() => run({ exe: 'ssh', args: [] }, { cfg, timeoutMs: 100 }), /refused/);
  });

  test('the timeout kills a stub that never returns, and its tree', async () => {
    const stub = { exe: 'node', args: [`${cfg.tree}/.harness/skills/autoloop/scripts/autoloop.mjs`, 'stop'] };
    const { spawn } = await import('node:child_process');
    // the fixture's tree does not exist here, so the stub runs where the test runs
    const never = (_exe, _args, { cwd: _tree, ...opts }) => spawn(process.execPath, ['-e', 'setInterval(()=>{},1e9)'], opts);
    const r = await run(stub, { cfg, timeoutMs: 300, spawn: never });
    assert.equal(r.timedOut, true);
    assert.ok(r.ms < 3000);
  });
});
