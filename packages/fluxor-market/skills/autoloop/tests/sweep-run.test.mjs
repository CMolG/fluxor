// `autoloop sweep-run`: the sweep in its own worktree at the branch tip, holding a run-queue token.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { must, sweepRun, sweepWorktree } from '../scripts/lib/sweep-run.mjs';

const config = { remote: 'origin', worktreeRoot: '/wt', worktreePrefix: 'loop-', setup: 'pnpm install', remoteSwitch: { sweepCommand: 'node systema.mjs sweep', sweepTimeoutMinutes: 50 } };
const verdict = JSON.stringify({ verdict: { domains: [] } });

/** Fakes that log every step in order; `held` says whether the token is held at each step. */
function fakes({ exists = false, sweepOut = `${verdict}\n`, gitFail = null } = {}) {
  const log = [];
  const step = (name, extra) => log.push({ name, ...extra });
  const deps = {
    exists: () => exists,
    git: (args, o = {}) => {
      step(`git ${args[0]}`, { args, cwd: o.cwd });
      if (gitFail === args[0]) return { status: 1, stdout: '', stderr: `fatal: ${args[0]} broke` };
      return { status: 0, stdout: args[0] === 'rev-parse' ? 'abc123\n' : '', stderr: '' };
    },
    copyHarness: (from, to) => step('copy', { from, to }),
    sh: async (command, o) => { step('sh', { command, cwd: o.cwd, env: o.env }); return command.includes('systema') ? { status: 0, stdout: sweepOut, stderr: '' } : { status: 0, stdout: '', stderr: '' }; },
  };
  return { deps, log };
}
const run = (f, extra = {}) => sweepRun({ config, root: '/root', branch: 'feat/b', requestId: 'req-1', deadline: 121_000, env: { AUTOLOOP_RUN_TOKEN: 't' }, deps: f.deps, ...extra });

describe('sweepRun', () => {
  test('the worktree is the configured one or <worktreeRoot>/<prefix>sweep', () => {
    assert.equal(sweepWorktree(config), '/wt/loop-sweep');
    assert.equal(sweepWorktree({ ...config, remoteSwitch: { ...config.remoteSwitch, sweepWorktree: '/x/sw' } }), '/x/sw');
  });

  test('it fetches a remote-only branch, isolates its SHA, and runs setup and Systema', async () => {
    const f = fakes();
    const r = await run(f);
    assert.equal(r.stdout.trim(), verdict);
    const names = f.log.map((l) => l.name);
    assert.deepEqual(names, ['git fetch', 'git rev-parse', 'git worktree', 'git switch', 'git clean', 'copy', 'sh', 'sh']);
    const [setup, sweep] = f.log.filter((l) => l.name === 'sh');
    assert.equal(setup.command, 'pnpm install');
    assert.equal(setup.cwd, '/wt/loop-sweep');
    assert.equal(sweep.cwd, '/wt/loop-sweep');
    assert.match(sweep.command, /^node systema\.mjs sweep --branch 'feat\/b' --tip abc123 --json$/);
    assert.equal(sweep.env.SYSTEMA_SWEEP_DEADLINE_MS, '121000');
    assert.equal(sweep.env.AUTOLOOP_RUN_TOKEN, 't', 'children carry the token');
    assert.ok(!f.log.some((l) => String(l.command ?? '').includes('$')), 'no shell dollar: wsl.exe expands it');
    assert.deepEqual(f.log.find((l) => l.name === 'git fetch').args, ['fetch', 'origin', '+refs/heads/feat/b:refs/remotes/origin/feat/b']);
    assert.deepEqual(f.log.find((l) => l.name === 'git switch').args, ['switch', '--detach', '--force', 'abc123']);
  });

  test('a ~ in the worktree path is expanded on the git side before git or the shell see it', async () => {
    const f = fakes();
    f.deps.expand = (p) => p.replace(/^~/, '/home/u');
    await run(f, { config: { ...config, worktreeRoot: '~/wt' } });
    assert.equal(f.log.find((l) => l.name === 'git worktree').args[3], '/home/u/wt/loop-sweep');
    assert.equal(f.log.find((l) => l.name === 'copy').to, '/home/u/wt/loop-sweep/.harness');
  });

  test('an existing worktree is not added again', async () => {
    const f = fakes({ exists: true });
    await run(f);
    assert.ok(!f.log.some((l) => l.name === 'git worktree'));
  });

  test('a failing git step ends the sweep with git\'s message', async () => {
    const f = fakes({ gitFail: 'fetch' });
    await assert.rejects(run(f), /fetch broke/);
    assert.ok(!f.log.some((l) => l.name === 'sh'), 'nothing builds on a checkout that failed');
  });

  test('a failing setup ends the sweep', async () => {
    const f = fakes();
    const sh = f.deps.sh;
    f.deps.sh = async (c, o) => (c === 'pnpm install' ? { status: 1, stdout: '', stderr: 'ERR_PNPM' } : sh(c, o));
    await assert.rejects(run(f), /setup failed.*ERR_PNPM/);
  });

  test('a failed step keeps the tail of stderr and of stdout, not the head of stdout', () => {
    const noise = `${'progress\n'.repeat(200)}`;
    assert.throws(
      () => must({ status: 1, stdout: `${noise}cause: stdout tail`, stderr: `${noise}cause: stderr tail` }, 'git fetch'),
      (e) => /^git fetch: .*cause: stderr tail.*cause: stdout tail$/s.test(e.message) && e.message.length < 700);
    assert.throws(() => must({ status: 2, stdout: '', stderr: '' }, 'git clean'), /git clean: exit 2/);
  });
});
