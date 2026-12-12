import { mkdtempSync } from '../../../tools/test-fixtures/temp-dir.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { grade } from '../scripts/grade.mjs';

const git = (cwd, ...a) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { cwd, encoding: 'utf8' }).trim();

function trialRun() {
  const runDir = mkdtempSync(join(tmpdir(), 'pg-grade-'));
  const repo = join(runDir, 'repo');
  mkdirSync(repo);
  git(repo, 'init', '-q', '-b', 'main');
  writeFileSync(join(repo, 'a.txt'), 'one\n');
  git(repo, 'add', '.');
  git(repo, 'commit', '-q', '-m', 'base');
  return { runDir, repo };
}

test('grade applies the uncommitted tree, runs the hidden commands twice and never touches the clone', () => {
  const { runDir, repo } = trialRun();
  writeFileSync(join(repo, 'a.txt'), 'two\n');
  const card = { key: 'G-1', hiddenTests: { 'hidden/check.txt': 'x' }, commands: ['grep -q two a.txt && test -f hidden/check.txt'] };
  const out = grade({ runDir, card });
  assert.equal(out.hiddenPass, true);
  assert.equal(out.runs.length, 2);
  assert.equal(existsSync(join(repo, 'hidden')), false);
  assert.equal(JSON.parse(readFileSync(join(runDir, 'grade.json'), 'utf8')).key, 'G-1');
  assert.equal(existsSync(join(runDir, 'grade-copy')), false);
});

test('grade fails when a hidden command fails', () => {
  const { runDir } = trialRun();
  assert.equal(grade({ runDir, card: { key: 'G-2', commands: ['grep -q two a.txt'] } }).hiddenPass, false);
});
