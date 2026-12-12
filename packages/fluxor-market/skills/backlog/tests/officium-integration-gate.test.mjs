// The pre-review integration gate: both paths into Review merge the checkpoint commit with the freshly fetched
// control branch, and a conflict or a red check on the merged tree keeps the card where it is. Real git, in
// temporary repositories; no network.
import { mkdtempSync } from '../../../tools/test-fixtures/temp-dir.mjs';
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { attestationHolds, conflictedFiles, gatedCall, runGate } from '../scripts/officium-integration-gate.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const run = (cmd, args, cwd, input) => {
  const r = spawnSync(cmd, args, { cwd, encoding: 'utf8', input });
  return { status: r.status ?? 1, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
};
const git = (args, opts) => run('git', args, opts.cwd);
const sh = (command, cwd) => run('bash', ['-c', command], cwd);

/** An origin with a control branch `ctl`, and a work clone on `wt/PROJ-1`; `theirs` changes the control side. */
function repos({ ours = 'one\ntwo\nthree\n', theirs = null, theirsFile = 'a.txt' } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'gate-test-'));
  const origin = join(dir, 'origin.git');
  const work = join(dir, 'work');
  const other = join(dir, 'other');
  run('git', ['init', '-q', '--bare', '-b', 'ctl', origin], dir);
  for (const clone of [work, other]) {
    run('git', ['clone', '-q', origin, clone], dir);
    run('git', ['config', 'user.email', 'gate@example.com'], clone);
    run('git', ['config', 'user.name', 'Gate'], clone);
  }
  writeFileSync(join(work, 'a.txt'), 'one\ntwo\nthree\n');
  writeFileSync(join(work, 'check.sh'), 'grep -q three a.txt\n');
  run('git', ['add', '.'], work);
  run('git', ['commit', '-q', '-m', 'base'], work);
  run('git', ['push', '-q', 'origin', 'HEAD:ctl'], work);
  run('git', ['checkout', '-q', '-b', 'wt/PROJ-1'], work);
  writeFileSync(join(work, 'a.txt'), ours);
  run('git', ['commit', '-q', '-am', 'checkpoint'], work);
  if (theirs !== null) {
    run('git', ['pull', '-q', 'origin', 'ctl'], other);
    writeFileSync(join(other, theirsFile), theirs);
    run('git', ['add', '.'], other);
    run('git', ['commit', '-q', '-m', 'control moved'], other);
    run('git', ['push', '-q', 'origin', 'HEAD:ctl'], other);
  }
  return { dir, work, other };
}

const worktrees = (work) => git(['worktree', 'list', '--porcelain'], { cwd: work }).stdout.split('\n').filter((l) => l.startsWith('worktree ')).length;

describe('which calls the gate holds', () => {
  test('a move to review and a completed checkpoint, through the dispatcher or a per-operation tool', () => {
    assert.deepEqual(gatedCall({ tool_name: 'mcp__officium__query', tool_input: { operation: 'cards.move', params: { cardId: 'PROJ-7', status: 'review' } } }),
      { operation: 'cards.move', key: 'PROJ-7' });
    assert.deepEqual(gatedCall({ tool_name: 'mcp__officium__cards_setCheckpoint', tool_input: { cardId: 'PROJ-8', state: 'completed' } }),
      { operation: 'cards.setCheckpoint', key: 'PROJ-8' });
    assert.equal(gatedCall({ tool_name: 'mcp__officium__query', tool_input: { operation: 'cards.move', params: { status: 'doing' } } }), null);
    assert.equal(gatedCall({ tool_name: 'mcp__officium__cards_setCheckpoint', tool_input: { state: 'in_progress' } }), null);
    assert.equal(gatedCall({ tool_name: 'Bash', tool_input: { command: 'cards.move review' } }), null);
    assert.equal(gatedCall({ tool_name: 'mcp__other__query', tool_input: { operation: 'cards.move', params: { status: 'review' } } }), null);
  });

  test('the conflicted files are the lines between the tree and the first blank line', () => {
    assert.deepEqual(conflictedFiles('abc123\na.txt\nb.txt\na.txt\n\nAuto-merging a.txt\n'), ['a.txt', 'b.txt']);
  });
});

describe('the gate', () => {
  test('a textual conflict with the control branch is denied with the conflicting file', () => {
    const { work } = repos({ ours: 'ONE\ntwo\nthree\n', theirs: 'uno\ntwo\nthree\n' });
    const result = runGate({ root: work, control: 'ctl', git, sh });
    assert.equal(result.verdict, 'deny');
    assert.match(result.message, /conflicts in:\n {2}a\.txt/);
    assert.match(result.message, /never rebase/);
  });

  test('a clean merge that breaks a check is denied with its output, and the temporary worktree is gone', () => {
    const { work } = repos({ ours: 'one\ntwo\nthree\nfour\n', theirs: 'grep -q five a.txt\n', theirsFile: 'check.sh' });
    const before = worktrees(work);
    const result = runGate({ root: work, control: 'ctl', git, sh, checks: ['bash check.sh && echo merged-ok || { echo "check failed on {base}" >&2; exit 1; }'] });
    assert.equal(result.verdict, 'deny');
    assert.match(result.message, /check failed on origin\/ctl/);
    assert.equal(worktrees(work), before, 'the merged tree was checked out in a worktree that was removed');
  });

  test('a clean merge whose checks pass is let through with both commits and the merged tree attested', () => {
    const { work } = repos({ ours: 'one\ntwo\nthree\nfour\n', theirs: 'zero\n', theirsFile: 'b.txt' });
    const result = runGate({ root: work, control: 'ctl', git, sh, checks: ['bash check.sh', 'test -f b.txt'] });
    assert.equal(result.verdict, 'pass');
    const head = git(['rev-parse', 'HEAD'], { cwd: work }).stdout.trim();
    assert.equal(result.attestation.head, head);
    assert.equal(result.attestation.controlSha, git(['rev-parse', 'origin/ctl'], { cwd: work }).stdout.trim());
    assert.match(result.attestation.tree, /^[0-9a-f]{40}$/);
    assert.deepEqual(result.attestation.checks, ['bash check.sh', 'test -f b.txt']);
    assert.equal(attestationHolds(result.attestation, { root: work, git }), true);
  });

  test('an attestation no longer holds once the control branch moves, so integration gates again', () => {
    const { work, other } = repos({ theirs: 'zero\n', theirsFile: 'b.txt' });
    const result = runGate({ root: work, control: 'ctl', git, sh });
    assert.equal(result.verdict, 'pass');
    writeFileSync(join(other, 'c.txt'), 'later\n');
    run('git', ['add', '.'], other);
    run('git', ['commit', '-q', '-m', 'later'], other);
    run('git', ['push', '-q', 'origin', 'HEAD:ctl'], other);
    run('git', ['fetch', '-q', 'origin', 'ctl'], work);
    assert.equal(attestationHolds(result.attestation, { root: work, git }), false);
  });

  test('with no control branch, or a fetch that fails, the gate lets the call through', () => {
    const { work } = repos();
    assert.equal(runGate({ root: work, control: null, git, sh }).verdict, 'skip');
    assert.equal(runGate({ root: work, control: 'no-such-branch', git, sh }).verdict, 'skip');
  });
});

describe('officium-integration-gate.sh', () => {
  function install(work) {
    const harness = join(work, '.harness');
    mkdirSync(join(harness, 'hooks'), { recursive: true });
    mkdirSync(join(harness, 'skills/backlog/scripts'), { recursive: true });
    mkdirSync(join(harness, 'config'), { recursive: true });
    copyFileSync(join(HERE, '../../../market/hooks/officium-integration-gate.sh'), join(harness, 'hooks/officium-integration-gate.sh'));
    copyFileSync(join(HERE, '../scripts/officium-integration-gate.mjs'), join(harness, 'skills/backlog/scripts/officium-integration-gate.mjs'));
    copyFileSync(join(HERE, '../scripts/cli-entry.mjs'), join(harness, 'skills/backlog/scripts/cli-entry.mjs'));
    writeFileSync(join(harness, 'config/integration-gate.json'), JSON.stringify({ controlBranch: 'ctl' }));
    return join(harness, 'hooks/officium-integration-gate.sh');
  }
  const call = (params) => JSON.stringify({ tool_name: 'mcp__officium__query', tool_input: { operation: 'cards.move', params } });

  test('a conflicting move to review exits 2 with the files on stderr; any other call exits 0', () => {
    const { work } = repos({ ours: 'ONE\ntwo\nthree\n', theirs: 'uno\ntwo\nthree\n' });
    const hook = install(work);
    const env = { ...process.env, CLAUDE_PROJECT_DIR: work, AUTOLOOP_TARGET: '' };
    const denied = spawnSync('bash', [hook], { input: call({ cardId: 'PROJ-1', status: 'review', projectId: 'p' }), env, encoding: 'utf8' });
    assert.equal(denied.status, 2, denied.stderr);
    assert.match(denied.stderr, /does not go to review yet[\s\S]*a\.txt/);
    const other = spawnSync('bash', [hook], { input: call({ cardId: 'PROJ-1', status: 'doing' }), env, encoding: 'utf8' });
    assert.equal(other.status, 0);
    assert.ok(existsSync(join(work, 'a.txt')));
    assert.ok(readdirSync(join(work)).includes('.harness'));
  });
});
