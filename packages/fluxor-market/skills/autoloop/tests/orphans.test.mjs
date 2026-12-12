// card://JAVA-2619: a loop started with fewer slots adopts the claims of the slots it does not start, first.
import { mkdtempSync } from '../../../tools/test-fixtures/temp-dir.mjs';
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { claimFirst, handOver, list } from '../scripts/lib/claims.mjs';
import { adopt, freeWorktree, orphans } from '../scripts/lib/orphans.mjs';

const run = (cwd, ...args) => spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8' });

/** A repository with a second worktree, the missing slot's, on `branch` (or detached). */
function repo(branch) {
  const root = mkdtempSync(join(tmpdir(), 'orphans-'));
  const main = join(root, 'main');
  mkdirSync(main);
  run(main, 'init', '-q', '-b', 'main');
  writeFileSync(join(main, 'a.txt'), 'one\n');
  run(main, 'add', 'a.txt');
  run(main, 'commit', '-q', '-m', 'base');
  const wt = join(root, 'loop-3');
  run(main, 'worktree', 'add', '-q', ...(branch ? ['-b', branch, wt] : ['--detach', wt]));
  return { root, main, wt, git: (args) => run(wt, ...args) };
}

describe('orphan claims', () => {
  test('an orphan is a claim of a slot the run does not start, oldest first', () => {
    const claims = [
      { key: 'JAVA-3', slot: '4', time: 30 },
      { key: 'JAVA-1', slot: '1', time: 10 },
      { key: 'JAVA-2', slot: '3', time: 20 },
      { key: 'JAVA-9', slot: '?', time: 5 },
    ];
    assert.deepEqual(orphans(claims, [1, 2]).map((c) => c.key), ['JAVA-2', 'JAVA-3']);
  });

  test("the missing slot's changes are committed on its wt/ branch, new files too, and its worktree is detached", () => {
    const r = repo('wt/JAVA-7');
    try {
      writeFileSync(join(r.wt, 'a.txt'), 'two\n');
      writeFileSync(join(r.wt, 'b.txt'), 'new\n');
      const freed = freeWorktree(r.git, { exists: true, key: 'JAVA-7', from: '3' });
      assert.deepEqual(freed, { ok: true, committed: true, branch: 'wt/JAVA-7' });
      assert.equal(r.git(['branch', '--show-current']).stdout.trim(), '', 'detached');
      assert.equal(run(r.main, 'log', '-1', '--format=%s', 'wt/JAVA-7').stdout.trim(), 'wip(JAVA-7): handed over from slot 3');
      assert.equal(run(r.main, 'show', 'wt/JAVA-7:b.txt').stdout, 'new\n');
      assert.equal(run(r.main, 'switch', '-q', 'wt/JAVA-7').status, 0, 'another worktree can switch to the branch now');
    } finally {
      rmSync(r.root, { recursive: true, force: true });
    }
  });

  test('a merge in progress is left with the reason; a clean, missing or branchless worktree is free', () => {
    const r = repo(null);
    try {
      assert.deepEqual(freeWorktree(r.git, { exists: false, key: 'JAVA-7', from: '3' }), { ok: true });
      assert.deepEqual(freeWorktree(r.git, { exists: true, key: 'JAVA-7', from: '3' }), { ok: true });
      // 2026-11-24: slot 4's detached worktree held 551 test-run artifacts, and JAVA-2353 stayed blocked all day. A
      // worktree on no wt/ branch holds no card branch, so the claim is handed over and the changes stay as they are.
      writeFileSync(join(r.wt, 'a.txt'), 'two\n');
      const head = r.git(['rev-parse', 'HEAD']).stdout.trim();
      assert.deepEqual(freeWorktree(r.git, { exists: true, key: 'JAVA-7', from: '3' }),
        { ok: true, left: 'its worktree, on no wt/ branch, keeps its changes untouched' });
      assert.equal(r.git(['status', '--porcelain']).stdout.trim(), 'M a.txt', 'nothing committed, nothing reverted');
      assert.equal(r.git(['rev-parse', 'HEAD']).stdout.trim(), head);
      run(r.wt, 'checkout', '-q', '--', 'a.txt');
      const gitDir = r.git(['rev-parse', '--absolute-git-dir']).stdout.trim();
      writeFileSync(join(gitDir, 'MERGE_HEAD'), `${r.git(['rev-parse', 'HEAD']).stdout.trim()}\n`);
      assert.match(freeWorktree(r.git, { exists: true, key: 'JAVA-7', from: '3' }).reason, /merge is in progress/);
    } finally {
      rmSync(r.root, { recursive: true, force: true });
    }
  });

  test('a claim is handed over only while the missing slot still holds it', () => {
    const dir = mkdtempSync(join(tmpdir(), 'claims-'));
    try {
      claimFirst(dir, ['JAVA-7'], { slot: '3', now: 1 });
      assert.equal(handOver(dir, 'JAVA-7', { from: '4', to: 1 }), false, 'not slot 4\'s');
      assert.equal(handOver(dir, 'JAVA-7', { from: '3', to: 1, now: 2 }), true);
      assert.deepEqual(list(dir, { now: 2 }).map((c) => [c.key, c.slot]), [['JAVA-7', '1']]);
      assert.equal(handOver(dir, 'JAVA-8', { from: '3', to: 1 }), false, 'no such claim');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('the adopting slot skips an orphan it cannot free and takes the next one', () => {
    const lines = [];
    const handed = [];
    const deps = {
      claims: () => [{ key: 'JAVA-2', slot: '3', time: 1 }, { key: 'JAVA-3', slot: '4', time: 2 }],
      free: (o) => (o.key === 'JAVA-2' ? { ok: false, reason: 'a merge is in progress in its worktree' } : { ok: true, committed: true, branch: 'wt/JAVA-3' }),
      handOver: (o) => handed.push(o.key) > 0,
      log: (line) => lines.push(line),
    };
    assert.equal(adopt(deps, { n: 1 }, [1, 2]), 'JAVA-3');
    assert.deepEqual(handed, ['JAVA-3']);
    assert.match(lines[0], /left JAVA-2 with slot 3.*merge is in progress/);
    assert.match(lines[1], /adopted JAVA-3 from slot 4.*committed on wt\/JAVA-3/);
    assert.equal(adopt({ ...deps, claims: () => [{ key: 'JAVA-1', slot: '1', time: 1 }] }, { n: 2 }, [1, 2]), null, 'a running slot\'s claim is no orphan');
  });
});
