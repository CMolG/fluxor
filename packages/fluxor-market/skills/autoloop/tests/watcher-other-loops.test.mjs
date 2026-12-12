// JAVA-2527: the watcher guards every autoloop on the machine. On 2026-11-18 another project's supervisor died
// the second the watcher ran `wsl --shutdown` and stayed dead for six hours: the watcher only knew its own tree.
import { mkdtempSync } from '../../../tools/test-fixtures/temp-dir.mjs';
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cycle, newMem, perform } from '../scripts/lib/watcher/cycle.mjs';
import { ensure } from '../scripts/lib/watcher/install.mjs';
import { initial } from '../scripts/lib/watcher/ladder.mjs';
import { parseSupervisors } from '../scripts/lib/watcher/loops.mjs';
import { collect } from '../scripts/lib/watcher/probes.mjs';
import { DISCOVER, refusal, spawnCwd } from '../scripts/lib/watcher/runner.mjs';
import { build, load, save } from '../scripts/lib/watcher/snapshot.mjs';

const OWN = '\\\\wsl.localhost\\Ubuntu\\home\\dev\\IdeaProjects\\storefront-web';
const OTHER = '\\\\wsl.localhost\\Ubuntu\\home\\dev\\other-project';
const OTHER_CLI = `${OTHER}\\harness.local\\skills\\autoloop\\scripts\\autoloop.mjs`;
const NODE = '"C:\\Program Files\\nodejs\\node.exe"';
const cfg = { distro: 'Ubuntu', repo: '/home/dev/IdeaProjects/storefront-web', tree: OWN, officiumUrl: 'https://o.test', projectId: 'p', machine: 'm' };
const PROCESSES = [
  `${NODE} ${OWN}\\.harness\\skills\\autoloop\\scripts\\autoloop.mjs supervise --root ${OWN}`,
  `${NODE} ${OTHER_CLI} supervise --root ${OTHER}`,
  `${NODE} "\\\\wsl.localhost\\Ubuntu\\home\\dev\\Kobayashi Shin\\.harness\\skills\\autoloop\\scripts\\autoloop.mjs" supervise --root x`,
  `${NODE} \\\\wsl.localhost\\Debian\\home\\dev\\elsewhere\\.harness\\skills\\autoloop\\scripts\\autoloop.mjs supervise --root y`,
  `${NODE} \\\\wsl.localhost\\Ubuntu\\home\\dev\\..\\..\\etc\\.harness\\skills\\autoloop\\scripts\\autoloop.mjs supervise --root z`,
  `${NODE} C:\\tools\\.harness\\skills\\autoloop\\scripts\\autoloop.mjs supervise --root w`,
  `${NODE} ${OTHER_CLI} status --json`,
  `${NODE} C:\\Users\\c\\AppData\\Local\\autoloop-watcher\\x\\watch.mjs run --config c.json`,
].join('\r\n');

describe('finding the loops', () => {
  test('every supervisor of the same distro under /home, the watcher\'s own tree left out', () => {
    const found = parseSupervisors(PROCESSES, cfg);
    assert.deepEqual(found.map((f) => f.root), [OTHER, '\\\\wsl.localhost\\Ubuntu\\home\\dev\\Kobayashi Shin']);
    assert.equal(found[0].cli, OTHER_CLI);
  });

  test('the allowlist runs status, stop and start of another loop, inside its own tree, and nothing else', () => {
    for (const verb of ['status', 'stop', 'start']) assert.equal(refusal({ exe: 'node', args: [OTHER_CLI, verb] }, cfg), null);
    assert.match(refusal({ exe: 'node', args: [OTHER_CLI, 'integrate'] }, cfg), /not allowed/);
    assert.match(refusal({ exe: 'node', args: [OTHER_CLI.replace('Ubuntu', 'Debian'), 'status'] }, cfg), /not allowed/);
    assert.match(refusal({ exe: 'node', args: [`${OTHER}\\..\\x\\.harness\\skills\\autoloop\\scripts\\autoloop.mjs`, 'status'] }, cfg), /not allowed/);
    assert.match(refusal({ exe: 'node', args: ['\\\\wsl.localhost\\Ubuntu\\etc\\.harness\\skills\\autoloop\\scripts\\autoloop.mjs', 'status'] }, cfg), /not allowed/);
    assert.equal(refusal(DISCOVER, cfg), null);
    assert.match(refusal({ exe: 'powershell.exe', args: ['-NoProfile', '-NonInteractive', '-Command', 'Get-Process'] }, cfg), /not allowed/);
    assert.deepEqual(spawnCwd({ exe: 'node', args: [OTHER_CLI, 'status'] }, cfg), { cwd: OTHER });
  });
});

describe('the snapshot', () => {
  const running = { running: true, pid: 77, slots: [{}, {}], target: 'feat/x', phases: null, standby: false };
  test('keeps each other loop with the arguments it runs with', () => {
    const snap = build({ status: null, scriptOutput: '', now: 1, others: [{ root: OTHER, cli: OTHER_CLI, status: running }] });
    assert.deepEqual(snap.others, [{ root: OTHER, cli: OTHER_CLI, pid: 77, slots: 2, target: 'feat/x', phases: null, standby: false }]);
  });

  test('a loop that died keeps its last arguments; one stopped on purpose drops out', () => {
    const previous = build({ status: null, scriptOutput: '', now: 1, others: [{ root: OTHER, cli: OTHER_CLI, status: running }] });
    const died = build({ status: null, scriptOutput: '', now: 2, previous, others: [{ root: OTHER, cli: OTHER_CLI, status: { running: false } }] });
    assert.equal(died.others[0].slots, 2);
    const stopped = build({ status: null, scriptOutput: '', now: 2, previous, others: [{ root: OTHER, cli: OTHER_CLI, status: { running: false, stopping: true } }] });
    assert.deepEqual(stopped.others, []);
  });
});

describe('the ladder acts on every loop', () => {
  const snapshot = {
    loop: { pid: 1, slots: 2, target: 'feat/cb', phases: null, standby: false },
    others: [{ root: OTHER, cli: OTHER_CLI, pid: 77, slots: 3, target: 'chore/x', phases: ['review'], standby: false }],
  };
  const harness = () => {
    const calls = [];
    // a stop is proven by `status --json` (JAVA-2559): here the supervisor is gone at once, and the poll is not a call under test
    const exec = async (c) => (c.args[1] === 'status' ? { code: 0, stdout: '{"running":false}' } : (calls.push([c.exe, ...c.args].join(' ')), { code: 0, stdout: '' }));
    return { calls, ctx: { cfg: { ...cfg, timeouts: { dockerWait: 0 } }, exec, sleep: async () => {}, snapshot } };
  };

  test('before wsl --shutdown, every loop is stopped', async () => {
    const h = harness();
    await perform('stop-loop', h.ctx);
    assert.equal(h.calls.filter((c) => / stop --reason/.test(c)).length, 2);
    assert.ok(h.calls.some((c) => c.startsWith(`node ${OTHER_CLI} stop`)));
  });

  test('after a WSL restart, every loop that was running starts again with its own arguments', async () => {
    const h = harness();
    assert.equal(await perform('restore', { ...h.ctx, kind: 'wsl-hung' }), true);
    assert.ok(h.calls.includes(`node ${OTHER_CLI} start 3 --target chore/x --phases review`));
    assert.ok(h.calls.some((c) => / start 2 --target feat\/cb$/.test(c) && !c.includes(OTHER_CLI)));
  });

  test('a stalled other loop is restarted alone; the watcher\'s own loop is left as it is', async () => {
    const h = harness();
    assert.equal(await perform('restore', { ...h.ctx, kind: 'loop-stalled', stalled: { own: false, others: snapshot.others } }), true);
    assert.deepEqual(h.calls, [`node ${OTHER_CLI} stop --reason watcher: loop-stalled`, `node ${OTHER_CLI} start 3 --target chore/x --phases review`]);
  });

  test('another loop whose commands fail never makes the restore fail', async () => {
    const calls = [];
    const exec = async (c) => {
      calls.push(c.args[0]);
      if (c.args[0] === OTHER_CLI) throw new Error('refused');
      return { code: 0, stdout: '' };
    };
    assert.equal(await perform('restore', { cfg: { ...cfg, timeouts: { dockerWait: 0 } }, exec, sleep: async () => {}, snapshot, kind: 'wsl-hung' }), true);
  });
});

describe('a cycle on a machine with two loops', () => {
  const NOW = 1_000_000_000;
  function machine(otherStatus) {
    const dir = mkdtempSync(join(tmpdir(), 'oth-'));
    const posts = [];
    const cmds = [];
    let t = NOW;
    const exec = async (c) => {
      cmds.push([c.exe, ...c.args].join(' '));
      if (c.exe === 'powershell.exe' && c.args[3] === DISCOVER.args[3]) return { code: 0, stdout: PROCESSES };
      if (c.exe === 'node' && c.args[1] === 'status') {
        const s = c.args[0] === OTHER_CLI ? otherStatus(t) : { running: true, pid: 1, slots: [{}], target: 'feat/cb', updatedAt: t };
        return { code: 0, stdout: JSON.stringify(s) };
      }
      if (c.args.includes('snapshot')) return { code: 0, stdout: '{"containers":[],"devApi":null,"binfmt":false}' };
      return { code: 0, stdout: '' };
    };
    const ctx = {
      cfg,
      exec,
      sleep: async () => {},
      now: () => (t += 60_000),
      log: () => {},
      snapshotPath: join(dir, 's.json'),
      platform: 'win32',
      token: 'T',
      fetchFn: async (_u, init) => (posts.push(JSON.parse(init.body).phase), { ok: true, status: 200 }),
    };
    return { ctx, cmds, posts, mem: newMem(initial) };
  }

  test('the snapshot finds the other loop in the process list and remembers it', async () => {
    const m = machine((t) => ({ running: true, pid: 77, slots: [{}, {}], target: 'chore/x', updatedAt: t }));
    await cycle(m.mem, m.ctx);
    // both other supervisors in the process list (the quoted path with a space included), each with its own arguments
    assert.deepEqual(load(m.ctx.snapshotPath).others.map((o) => [o.root, o.slots, o.target]), [
      [OTHER, 2, 'chore/x'],
      ['\\\\wsl.localhost\\Ubuntu\\home\\dev\\Kobayashi Shin', 1, 'feat/cb'],
    ]);
  });

  test('another loop that died is restarted with its arguments, and its fault never reaches this project\'s board', async () => {
    let dead = false;
    const m = machine((t) => (dead ? { running: false, pid: 77, slots: [], target: 'chore/x', updatedAt: NOW } : { running: true, pid: 77, slots: [{}, {}], target: 'chore/x', updatedAt: t }));
    await cycle(m.mem, m.ctx); // healthy: the snapshot remembers both loops
    dead = true;
    for (let i = 0; i < 13; i++) await cycle(m.mem, m.ctx); // its state goes stale past loopStaleMinutes
    assert.ok(m.cmds.includes(`node ${OTHER_CLI} start 2 --target chore/x`));
    assert.ok(!m.cmds.some((c) => / start /.test(c) && !c.includes(OTHER_CLI)), 'the watcher\'s own loop was not touched');
    assert.deepEqual(m.posts, ["recovered"]);
  });

  test('collect reads every remembered loop and names the one that stalled', async () => {
    const snapshot = { loop: { slots: 1, target: 'feat/cb' }, others: [{ root: OTHER, cli: OTHER_CLI, slots: 2, target: 'chore/x' }] };
    const exec = async (c) => {
      if (c.exe === 'node') return { code: 0, stdout: JSON.stringify(c.args[0] === OTHER_CLI ? { running: true, updatedAt: 0 } : { running: true, updatedAt: NOW }) };
      return { code: 0, stdout: '' };
    };
    const p = await collect({ cfg, exec, now: NOW, platform: 'win32', snapshot });
    assert.equal(p.loopStalled, true);
    assert.equal(p.stalled.own, false);
    assert.deepEqual(p.stalled.others.map((o) => o.root), [OTHER]);
  });
});

test('ensure installs no second watcher when another project\'s already guards the machine', () => {
  const calls = [];
  const schtasks = (a) => {
    calls.push(a[0]);
    if (a[0] === '/Query' && a[1] === '/FO') return { ok: true, out: '"\\autoloop-watcher-other-project","N/A","Running"\r\n"\\FlightScanner","N/A","Ready"' };
    return { ok: false, out: '' };
  };
  const out = ensure({ sourceDir: join(import.meta.dirname, '..', 'scripts'), dataRoot: mkdtempSync(join(tmpdir(), 'ens-')), slug: 'storefront-web', config: cfg, node: 'node.exe', schtasks });
  assert.equal(out.guardedBy, 'autoloop-watcher-other-project');
  assert.ok(!calls.includes('/Create'));
});

test('a save keeps the other loops for the next cycle', () => {
  const path = join(mkdtempSync(join(tmpdir(), 'sv-')), 's.json');
  save(path, { at: 1, loop: null, others: [{ root: OTHER, cli: OTHER_CLI, slots: 1, target: 't' }] });
  assert.equal(load(path).others[0].cli, OTHER_CLI);
});
