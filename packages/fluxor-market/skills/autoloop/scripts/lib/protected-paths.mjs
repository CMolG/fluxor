// The protected paths gate of `integrate <KEY> merge`. The tracker holds a per-project list of paths
// a card may not change without a person (off by default); the loop asks it, with the config's `protectedPaths.command`,
// whether the branch about to be integrated touches one. No command configured means no check.

const MAX_PATHS = 5000;

/**
 * The repository-relative paths the card's branch changed against the control branch: `git diff --name-only
 * <control>...<source>`, the branch's own changes since it forked. Past `MAX_PATHS` the list is cut and `truncated` is
 * true, which the tracker treats as held (a list nobody could read in full vouches for nothing).
 */
export function changedPaths(git, { remote, target, source }) {
  const diff = git(['diff', '--name-only', '-z', `${remote}/${target}...${source}`]);
  if (diff.status !== 0) return { error: (diff.stderr || diff.stdout).trim() || 'git diff failed' };
  const all = diff.stdout.split('\0').filter(Boolean);
  return { paths: all.slice(0, MAX_PATHS), truncated: all.length > MAX_PATHS };
}

/** The command's answer, `{"held": boolean, "request"?: string}`: anything else cannot be told apart from no answer. */
export function verdict(answer) {
  if (!answer || typeof answer.held !== 'boolean') return null;
  return { held: answer.held, request: typeof answer.request === 'string' ? answer.request.slice(0, 500) : null };
}

/**
 * Runs the gate after a clean merge. `ask(command, env)` is the loop's one-line-of-JSON runner; the paths travel in a
 * file (an environment cannot carry a big list on every platform). Returns `{ held }` or `{ error }`.
 */
export function gate({ git, command, key, remote, target, source, sha, ask, writePaths }) {
  const changed = changedPaths(git, { remote, target, source });
  if (changed.error) return { error: changed.error };
  const file = writePaths(changed.paths);
  const answer = verdict(ask(command, {
    AUTOLOOP_CARD: key,
    AUTOLOOP_CHANGED_PATHS_FILE: file,
    AUTOLOOP_CHANGED_PATHS_TRUNCATED: changed.truncated ? '1' : '0',
    AUTOLOOP_CHANGED_HEAD: sha ?? '',
  }));
  if (!answer) return { error: 'the protectedPaths command printed no {"held": boolean} line, or failed' };
  return { held: answer.held, request: answer.request, count: changed.paths.length };
}
