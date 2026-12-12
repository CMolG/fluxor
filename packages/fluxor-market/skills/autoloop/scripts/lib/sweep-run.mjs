// `autoloop sweep-run`: one Run sweep, run by the supervisor inside the distro. It holds a run-queue token from before
// the setup until systema exits, in a worktree of its own checked out at the branch tip (the coverage runner measures
// the working tree only, and the project root's HEAD is neither the merge-base nor the tip). One worktree serves every
// sweep: `stepSweep` runs one at a time, and a fresh one would pay a cold install and build out of the sweep's limit.
import { quote } from './shell-quote.mjs';
const TAIL = 300;

/** Where the sweeps run: `remoteSwitch.sweepWorktree`, else `<worktreeRoot>/<worktreePrefix>sweep`. */
export const sweepWorktree = (config) => config.remoteSwitch?.sweepWorktree ?? `${config.worktreeRoot}/${config.worktreePrefix}sweep`;

/** What a failed step said: the tail of stderr and of stdout, where a tool prints its cause. */
const said = (r) => [r.stderr, r.stdout].map((s) => String(s ?? '').trim().slice(-TAIL)).filter(Boolean).join(' | ') || `exit ${r.status}`;

export const must = (r, what) => {
  if (r.status !== 0) throw new Error(`${what}: ${said(r)}`);
  return r.stdout;
};

/**
 * Runs in the session already admitted by the lease owner.
 */
export async function sweepRun({ config, root, branch, requestId, deadline, env, deps }) {
  const worktree = (deps.expand ?? ((p) => p))(sweepWorktree(config));
  const remote = config.remote ?? 'origin';
  const ref = `refs/remotes/${remote}/${branch}`;
  // Fetch before the first use of the ref. A freshly published branch need not be known locally.
  must(deps.git(['fetch', remote, `+refs/heads/${branch}:${ref}`], { cwd: root }), 'git fetch');
  const tip = must(deps.git(['rev-parse', '--verify', ref], { cwd: root }), 'git rev-parse').trim();
  if (!deps.exists(worktree)) must(deps.git(['worktree', 'add', '--detach', worktree, tip], { cwd: root }), 'git worktree add');
  must(deps.git(['switch', '--detach', '--force', tip], { cwd: worktree }), 'git switch');
  must(deps.git(['clean', '-fdq', '-e', '.harness'], { cwd: worktree }), 'git clean');
  // Git does not track the harness, and systema reads its config and topology from it.
  deps.copyHarness(`${root}/.harness`, `${worktree}/.harness`);
  const sweepEnv = { ...env, AUTOLOOP_SWEEP_REQUEST: requestId, SYSTEMA_SWEEP_DEADLINE_MS: String(deadline) };
  if (config.setup) must(await deps.sh(config.setup, { cwd: worktree, env: sweepEnv }), 'setup failed');
  const sweep = await deps.sh(`${config.remoteSwitch.sweepCommand} --branch ${quote(branch)} --tip ${tip} --json`, { cwd: worktree, env: sweepEnv });
  return { stdout: must(sweep, 'the sweep command failed') };
}
