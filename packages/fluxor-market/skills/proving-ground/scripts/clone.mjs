// A trial's clean clone: only the base commit and its ancestors, one local bare remote, nothing from later.
import { execFileSync } from 'node:child_process';
import { mkdirSync, rmSync } from 'node:fs';

const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

/**
 * clonePath is fixed per slot so workspace trust is accepted once per path.
 * poolRepo: where the base commit lives (a path or url). Returns the bare remote path.
 */
export function cleanClone({ clonePath, poolRepo, sha, runDir, key }) {
  rmSync(clonePath, { recursive: true, force: true });
  mkdirSync(clonePath, { recursive: true });
  const bare = `${runDir}/remote.git`;
  rmSync(bare, { recursive: true, force: true });
  mkdirSync(runDir, { recursive: true });
  git(clonePath, 'init', '-q', '-b', 'main');
  git(clonePath, 'fetch', '-q', '--no-tags', poolRepo, sha);
  git(clonePath, 'checkout', '-q', '-B', 'main', 'FETCH_HEAD');
  git(runDir, 'init', '-q', '--bare', bare);
  git(clonePath, 'remote', 'add', 'origin', bare);
  git(clonePath, 'branch', `bench/${key}`, 'main');
  git(clonePath, 'push', '-q', 'origin', 'main', `bench/${key}`);
  return bare;
}
