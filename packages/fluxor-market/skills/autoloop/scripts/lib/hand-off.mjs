// A card's work outlives the computer that started it. A stop commits the slot's changes on its
// `wt/<KEY>` branch and pushes it, so another computer of the same account resumes the card from the remote: the
// tracker hands a card left In progress to any machine of the account that ran it, and `begin` checks the branch out.
// The claim and the worktree stay, so a later start on this machine resumes the card as before.

/**
 * Every change committed on `wt/<key>` (new files too), then the branch pushed. `git(args)` runs in the worktree.
 * `{ok: true}`, or `{ok: false, reason}` with nothing pushed.
 */
export function commitAndPush(git, { key, remote, message }) {
  if (git(['branch', '--show-current']).stdout.trim() === `wt/${key}` && git(['status', '--porcelain']).stdout.trim() !== '') {
    git(['add', '-A']);
    const commit = git(['commit', '-q', '-m', message]);
    if (commit.status !== 0) return { ok: false, reason: `its changes could not be committed (${(commit.stderr || commit.stdout || '').trim()})` };
  }
  const push = git(['push', '-q', remote, `wt/${key}`]);
  return push.status === 0 ? { ok: true } : { ok: false, reason: `wt/${key} could not be pushed (${(push.stderr || '').trim()})` };
}

/**
 * The stop's hand-off of the card the worktree is on: `{key: null}` off any `wt/` branch, else `{key, ok, reason?}`.
 * A merge in progress (an `integrate`) is left as it is: committing it would record a half-done merge.
 */
export function handOff(git, { remote }) {
  const key = /^wt\/(.+)$/.exec(git(['branch', '--show-current']).stdout.trim())?.[1] ?? null;
  if (!key) return { key };
  if (git(['rev-parse', '-q', '--verify', 'MERGE_HEAD']).status === 0) return { key, ok: false, reason: 'a merge is in progress' };
  return { key, ...commitAndPush(git, { key, remote, message: `wip(${key}): handed off at a stop` }) };
}
