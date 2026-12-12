// The control branch: where every slot's reviewed work is integrated, and what a person merges
// into the main branch by hand, never the loop. Chosen by the person (`--target`, then the config),
// else derived from the active sprint (`targetTemplate`). Its pull request merged = spent: the
// loop never integrates into a spent branch.

/** {branch, source} from the flag, the config or the sprint template, in that order; else {error}. */
export function resolveTarget({ flag, config = {}, sprint, projectTag }) {
  if (flag) return { branch: flag, source: 'flag' };
  if (config.target) return { branch: config.target, source: 'config' };
  if (sprint === undefined || sprint === null || sprint === '') {
    return { error: 'No control branch: pass --target <branch>, set "target" in the config, or pass --sprint <n> (the active sprint).' };
  }
  const template = config.targetTemplate ?? 'feat/cb-{projectTag}-sprint-{sprint}';
  return { branch: template.replaceAll('{projectTag}', projectTag).replaceAll('{sprint}', String(sprint)), source: 'template' };
}

/**
 * Whether a branch is spent, from `gh pr list --head <branch> --state merged --json number,mergedAt`
 * output. `after` is the list of commits on the branch made after that merge: work that reached the
 * branch too late and has to be carried to the next one.
 */
export function spentFrom(prs, after = []) {
  const merged = (prs ?? []).filter((p) => p.mergedAt).sort((a, b) => b.mergedAt.localeCompare(a.mergedAt))[0];
  if (!merged) return { spent: false };
  return { spent: true, pr: merged.number, mergedAt: merged.mergedAt, mergeCommit: merged.mergeCommit?.oid ?? null, after };
}

/** What the loop does once its target is spent: move on with the template, stop otherwise. */
export function onSpent(source) {
  return source === 'template'
    ? { action: 'next-sprint', say: "The control branch's pull request merged. Resolve the active sprint and run `target --sprint <n>`: it moves to that sprint's next round." }
    : { action: 'stop', say: 'The control branch the person chose is spent (its pull request merged). The loop stops: ask the person for the next one.' };
}

/**
 * A sprint's control branch in rounds (2026-11-03): `<base>` is its first, `<base>-<n>` its n-th. A sprint
 * outlives the pull request of its control branch (one sprint had seven, each named by hand, and a config left
 * pointing at a spent one refused to start), so the template names the sprint and the round is found on the
 * remote: its latest, or the next one once the latest has merged.
 */
export function roundsOf(heads, base) {
  const rounds = [];
  for (const head of heads) {
    const name = head.replace(/^refs\/heads\//, '');
    if (name === base) rounds.push(1);
    else if (name.startsWith(`${base}-`) && /^\d+$/.test(name.slice(base.length + 1))) rounds.push(Number(name.slice(base.length + 1)));
  }
  return rounds.sort((a, b) => a - b);
}

export const roundName = (base, round) => (round <= 1 ? base : `${base}-${round}`);

/**
 * The rounds the forge knows: every pull request's head branch that is a round of `base`, merged or not, so a
 * round whose branch was deleted is still counted. {rounds: [{round, merged}], unknown}; `unknown` is the
 * reason when the forge could not be read.
 */
export function forgeRounds(ctx, base) {
  const r = ctx.run('gh', ['pr', 'list', '--state', 'all', '--json', 'number,headRefName,state,mergedAt', '--limit', '200'], { cwd: ctx.root });
  if (r.status !== 0) return { rounds: [], unknown: r.stderr?.trim() || 'gh failed' };
  const rounds = JSON.parse(r.stdout || '[]').flatMap((pr) => roundsOf([pr.headRefName ?? ''], base).map((round) => ({ round, merged: Boolean(pr.mergedAt) })));
  return { rounds };
}

/**
 * {branch, round, opened, unknown?}: the sprint's live round. A round number is never reused: the latest is the
 * highest among the remote's heads and the forge's pull requests, and the next one opens when that round merged
 * or its branch is gone. With the forge unreadable only the heads count (`unknown` says why); with no heads
 * either, nothing is opened on a guess.
 */
export function currentRound(ctx, base) {
  const heads = ctx.git(['ls-remote', '--heads', ctx.config.remote]);
  if (heads.status !== 0) throw new Error(`cannot reach ${ctx.config.remote}: ${heads.stderr.trim()}`);
  const onRemote = roundsOf(heads.stdout.split('\n').map((line) => line.split('\t')[1]).filter(Boolean), base);
  const forge = forgeRounds(ctx, base);
  const known = [...onRemote, ...forge.rounds.map((f) => f.round)].sort((a, b) => a - b);
  if (!known.length) {
    if (forge.unknown) throw new Error(`cannot read the forge (${forge.unknown}) and ${base} has no round on the remote: pass --target <branch>`);
    return { branch: base, round: 1, opened: true };
  }
  const latest = known.at(-1);
  const next = (extra) => ({ branch: roundName(base, latest + 1), round: latest + 1, opened: true, ...extra, ...(forge.unknown ? { unknown: forge.unknown } : {}) });
  if (!onRemote.includes(latest)) return next({});
  const spent = checkSpent(ctx, roundName(base, latest));
  return spent.spent
    ? next({ after: spent.after ?? [] })
    : { branch: roundName(base, latest), round: latest, opened: false, ...(forge.unknown ? { unknown: forge.unknown } : {}) };
}

export function checkSpent(ctx, branch) {
  const r = ctx.run('gh', ['pr', 'list', '--head', branch, '--state', 'merged', '--json', 'number,mergedAt,mergeCommit', '--limit', '5'], { cwd: ctx.root });
  if (r.status !== 0) return { spent: false, unknown: r.stderr.trim() || 'gh failed' };
  const verdict = spentFrom(JSON.parse(r.stdout || '[]'));
  if (verdict.spent) {
    const { remote, baseBranch } = ctx.config;
    ctx.git(['fetch', '-q', remote, baseBranch, branch]);
    const log = ctx.git(['log', '--format=%h %s', `--since=${verdict.mergedAt}`, `${remote}/${baseBranch}..${remote}/${branch}`]);
    verdict.after = log.stdout.split('\n').filter(Boolean);
  }
  return verdict;
}

const closed = new Set();

/**
 * Tells the tracker a spent branch merged (`baseline.closeCommand`, Systema's `close`): once per branch and process,
 * with AUTOLOOP_SPENT_BRANCH and AUTOLOOP_MERGE_COMMIT. A failure is logged to stderr and never blocks the move.
 */
export function closeSpent(ctx, branch, verdict) {
  const command = ctx.config?.baseline?.closeCommand;
  if (!command || !verdict.mergeCommit || closed.has(branch)) return;
  closed.add(branch);
  const env = { ...process.env, AUTOLOOP_SPENT_BRANCH: branch, AUTOLOOP_MERGE_COMMIT: verdict.mergeCommit };
  const r = ctx.run('sh', ['-c', command], { cwd: ctx.root, env, names: ['AUTOLOOP_SPENT_BRANCH', 'AUTOLOOP_MERGE_COMMIT'] });
  if (r.status !== 0) console.error(`close ${branch}: ${(r.stderr || r.stdout).trim().slice(0, 200)}`);
}

/** Makes sure the control branch exists on the remote: created from the base branch, never tracking it. */
export function ensureRemoteBranch(ctx, branch) {
  const { remote, baseBranch } = ctx.config;
  const heads = ctx.git(['ls-remote', '--heads', remote, branch]);
  if (heads.status !== 0) throw new Error(`cannot reach ${remote}: ${heads.stderr.trim()}`);
  if (heads.stdout.trim()) {
    ctx.git(['fetch', '-q', remote, branch]);
    return { created: false };
  }
  const fetch = ctx.git(['fetch', '-q', remote, baseBranch]);
  if (fetch.status !== 0) throw new Error(fetch.stderr.trim());
  // A remote ref straight from the base branch's remote ref: no local branch, so nothing can be
  // left tracking the base branch (an IDE pushes to a branch's upstream).
  const push = ctx.git(['push', remote, `refs/remotes/${remote}/${baseBranch}:refs/heads/${branch}`]);
  if (push.status !== 0) throw new Error(push.stderr.trim());
  ctx.git(['fetch', '-q', remote, branch]);
  return { created: true };
}
