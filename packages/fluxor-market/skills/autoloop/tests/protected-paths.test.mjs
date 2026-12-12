// The protected paths gate of `integrate <KEY> merge`, on a scratch repository: the paths it hands the
// command are the branch's own changes, a held answer is held, and a command that cannot answer is an error.
import { mkdtempSync } from '../../../tools/test-fixtures/temp-dir.mjs';
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runner } from '../scripts/lib/context.mjs';
import { EXIT } from '../scripts/lib/integrate.mjs';
import { changedPaths, gate, verdict } from '../scripts/lib/protected-paths.mjs';

const scratch = mkdtempSync(join(tmpdir(), 'autoloop-paths-'));
const gitconfig = join(scratch, 'gitconfig');
writeFileSync(gitconfig, '[user]\n\tname = Loop Test\n\temail = loop@example.com\n[init]\n\tdefaultBranch = main\n');
const env = { ...process.env, GIT_CONFIG_GLOBAL: gitconfig, GIT_CONFIG_NOSYSTEM: '1' };
const run = runner(null);

/** A repository whose `origin/main` is a branch of its own and whose `wt/K-1` changed two files. */
function branchChangingTwoFiles() {
  const dir = mkdtempSync(join(scratch, 'r-'));
  const git = (args) => run('git', args, { cwd: dir, env });
  const must = (args) => assert.equal(git(args).status, 0, `git ${args.join(' ')}`);
  must(['init', '-q']);
  mkdirSync(join(dir, 'ops/prod'), { recursive: true });
  writeFileSync(join(dir, 'a.txt'), 'one\n');
  must(['add', '.']);
  must(['commit', '-q', '-m', 'Start']);
  must(['update-ref', 'refs/remotes/origin/main', 'HEAD']);
  must(['switch', '-q', '-c', 'wt/K-1']);
  writeFileSync(join(dir, 'ops/prod/deploy.sh'), 'echo\n');
  writeFileSync(join(dir, 'b.txt'), 'two\n');
  must(['add', '.']);
  must(['commit', '-q', '-m', 'Change ops (K-1)']);
  return { dir, git };
}

const base = { remote: 'origin', target: 'main', source: 'wt/K-1' };

describe('protected paths gate', () => {
  test('the paths handed over are the branch own changes, nothing else', () => {
    const { git } = branchChangingTwoFiles();

    const changed = changedPaths(git, base);

    assert.deepEqual(changed.paths.sort(), ['b.txt', 'ops/prod/deploy.sh']);
    assert.equal(changed.truncated, false);
  });

  test('a held answer holds, with the paths in a file and the card in the environment', () => {
    const { git } = branchChangingTwoFiles();
    let seen;
    const answer = gate({
      git, ...base, key: 'K-1', command: 'check', sha: 'abc1234',
      ask: (command, vars) => {
        seen = { command, vars, paths: readFileSync(vars.AUTOLOOP_CHANGED_PATHS_FILE, 'utf8') };
        return { held: true, request: 'ops/prod/deploy.sh: Production scripts' };
      },
      writePaths: (paths) => {
        const file = join(scratch, 'paths.txt');
        writeFileSync(file, paths.join('\n'));
        return file;
      },
    });

    assert.equal(answer.held, true);
    assert.equal(answer.request, 'ops/prod/deploy.sh: Production scripts');
    assert.equal(seen.vars.AUTOLOOP_CARD, 'K-1');
    assert.equal(seen.vars.AUTOLOOP_CHANGED_HEAD, 'abc1234');
    assert.deepEqual(seen.paths.split('\n').sort(), ['b.txt', 'ops/prod/deploy.sh']);
  });

  test('a command that cannot answer is an error, never a pass', () => {
    const { git } = branchChangingTwoFiles();

    const answer = gate({ git, ...base, key: 'K-1', command: 'check', ask: () => null, writePaths: () => 'x' });

    assert.match(answer.error, /printed no/);
    assert.equal(answer.held, undefined);
  });

  test('only a boolean held is a verdict, and held has its own exit code', () => {
    assert.equal(verdict({ held: 'yes' }), null);
    assert.deepEqual(verdict({ held: false }), { held: false, request: null });
    assert.equal(EXIT.held, 5);
  });
});
