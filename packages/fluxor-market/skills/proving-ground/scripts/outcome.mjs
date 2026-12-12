// House gates over a trial's result: the project's own pre-commit hook run on the result diff, staged by a soft reset to the base.
import { execFileSync, spawnSync } from 'node:child_process';
import { rmSync } from 'node:fs';

export const DEFAULT_GATES = ['.githooks/pre-commit'];

/** Run each gate (a script path in the repo) over the diff `baseCommit..HEAD` staged in a throwaway shared clone. Returns {pass, failed[]}. */
export function houseGates({ repoDir, baseCommit, gates = DEFAULT_GATES, workDir }) {
  const copy = workDir ?? `${repoDir}.gates`;
  rmSync(copy, { recursive: true, force: true });
  try {
    execFileSync('git', ['clone', '-q', '--shared', repoDir, copy]);
    execFileSync('git', ['-C', copy, 'reset', '--soft', baseCommit]);
    const failed = gates.filter((g) => spawnSync('bash', [g], { cwd: copy, encoding: 'utf8', timeout: 5 * 60 * 1000 }).status !== 0);
    return { pass: failed.length === 0, failed };
  } finally {
    rmSync(copy, { recursive: true, force: true });
  }
}
