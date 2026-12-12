import { mkdtempSync } from '../../../tools/test-fixtures/temp-dir.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { houseGates } from '../scripts/outcome.mjs';

const git = (cwd, ...a) => execFileSync('git', ['-C', cwd, '-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { encoding: 'utf8' }).trim();

function fixture() {
  const dir = mkdtempSync(join(tmpdir(), 'pg-gates-'));
  const repo = join(dir, 'repo');
  mkdirSync(join(repo, '.githooks'), { recursive: true });
  execFileSync('git', ['init', '-q', repo]);
  writeFileSync(join(repo, '.githooks', 'pre-commit'), '#!/bin/bash\n! git diff --cached --name-only | grep -q forbidden.txt\n');
  writeFileSync(join(repo, '.githooks', 'always-ok'), '#!/bin/bash\nexit 0\n');
  writeFileSync(join(repo, 'a.txt'), 'a');
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'base');
  return { dir, repo, base: git(repo, 'rev-parse', 'HEAD') };
}

test('a result diff that trips a gate lists it as failed, and a clean one passes', () => {
  const f = fixture();
  writeFileSync(join(f.repo, 'ok.txt'), 'x');
  git(f.repo, 'add', '-A');
  git(f.repo, 'commit', '-q', '-m', 'ok');
  assert.deepEqual(houseGates({ repoDir: f.repo, baseCommit: f.base }), { pass: true, failed: [] });
  writeFileSync(join(f.repo, 'forbidden.txt'), 'x');
  git(f.repo, 'add', '-A');
  git(f.repo, 'commit', '-q', '-m', 'bad');
  const r = houseGates({ repoDir: f.repo, baseCommit: f.base, gates: ['.githooks/pre-commit', '.githooks/always-ok'] });
  assert.deepEqual(r, { pass: false, failed: ['.githooks/pre-commit'] });
  assert.equal(existsSync(`${f.repo}.gates`), false);
});
