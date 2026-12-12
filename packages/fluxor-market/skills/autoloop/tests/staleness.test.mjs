// Staleness: only an external commit on a path the plan names, never a sibling checkpoint's, against real git.
import { mkdtempSync } from '../../../tools/test-fixtures/temp-dir.mjs';
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkStaleness, planPaths, staleCommits } from '../scripts/lib/staleness.mjs';
import { preSpawnLines } from '../scripts/lib/launch-prompt.mjs';

const plan = 'Base: x\nTouches `src/a.ts`, `src/lib/` and `docs/b.md:12`. Not `a path` nor `x`.';

describe('the plan paths', () => {
  test('backticked repository paths, each once, without a line suffix', () => {
    assert.deepEqual(planPaths(plan), ['src/a.ts', 'src/lib', 'docs/b.md']);
    assert.deepEqual(planPaths(null), []);
  });

  test('a commit naming a sibling is never stale; a path under a named directory is', () => {
    const commits = [
      { sha: '1', subject: 'feat: x (PROJ-3)', files: ['src/a.ts'] },
      { sha: '2', subject: 'fix: someone else', files: ['src/lib/z.ts', 'README.md'] },
      { sha: '3', subject: 'chore: unrelated', files: ['other/c.ts'] },
    ];
    assert.deepEqual(staleCommits(commits, { paths: planPaths(plan), siblings: ['PROJ-2', 'PROJ-3'] }),
      [{ sha: '2', subject: 'fix: someone else', files: ['src/lib/z.ts'] }]);
  });
});

describe('checkStaleness against a repository', () => {
  function repo() {
    const dir = mkdtempSync(join(tmpdir(), 'stale-'));
    const git = (...args) => execFileSync('git', args, { cwd: dir, encoding: 'utf8' });
    git('init', '-q', '-b', 'ctl');
    git('config', 'user.email', 't@t');
    git('config', 'user.name', 't');
    mkdirSync(join(dir, 'src'));
    writeFileSync(join(dir, 'src/a.ts'), '1\n');
    git('add', '.');
    git('commit', '-q', '-m', 'base');
    git('update-ref', 'refs/remotes/origin/ctl', 'HEAD');
    const commit = (file, text, message) => {
      writeFileSync(join(dir, file), text);
      git('add', '.');
      git('commit', '-q', '-m', message);
      git('update-ref', 'refs/remotes/origin/ctl', 'HEAD');
    };
    const run = (args) => {
      const r = spawnSync('git', args, { cwd: dir, encoding: 'utf8' });
      return { status: r.status, stdout: r.stdout };
    };
    return { commit, run };
  }

  test('the base is recorded on first sight; a sibling commit is not stale, an interleaved external one is', () => {
    const { commit, run } = repo();
    const files = new Map();
    const unit = { checkpoint: { key: 'PROJ-2', actionPlan: 'Edit `src/a.ts`.' }, siblings: ['PROJ-2', 'PROJ-3'] };
    const check = () => checkStaleness({ unit, target: 'ctl', remote: 'origin', stateFile: 'bases', readJson: (p) => files.get(p) ?? null, writeJson: (p, v) => files.set(p, v), git: run });

    assert.deepEqual(check().stale, [], 'first sight: nothing since the base');
    commit('src/a.ts', '2\n', 'feat: the sibling edits the same file (PROJ-3)');
    assert.deepEqual(check().stale, [], 'two sibling checkpoints modifying one file');
    commit('src/a.ts', '3\n', 'fix: an external change');
    const out = check();
    assert.deepEqual(out.stale.map((s) => [s.subject, s.files]), [['fix: an external change', ['src/a.ts']]]);
    assert.equal(out.base, files.get('bases')['PROJ-2'], 'the base stays the first one');
    assert.match(preSpawnLines({ checkpoint: { key: 'PROJ-2', version: 4, priorFailures: 1 } }, out).join('\n'),
      /version 4, with 1 prior review return[\s\S]*Stale since base[\s\S]*fix: an external change/);
  });
});
