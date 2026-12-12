// Control branch resolution: --target, then the config, then the sprint template; a spent target
// moves to the next sprint under the template and stops the loop otherwise.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { currentRound, onSpent, resolveTarget, roundName, roundsOf, spentFrom } from '../scripts/lib/target.mjs';

test('the flag wins over the config, the config over the template', () => {
  const config = { target: 'feat/mine' };
  assert.deepEqual(resolveTarget({ flag: 'feat/flag', config, sprint: 3, projectTag: 'java' }), { branch: 'feat/flag', source: 'flag' });
  assert.deepEqual(resolveTarget({ config, sprint: 3, projectTag: 'java' }), { branch: 'feat/mine', source: 'config' });
  assert.deepEqual(resolveTarget({ config: {}, sprint: 3, projectTag: 'java' }), { branch: 'feat/cb-java-sprint-3', source: 'template' });
});

test('a custom template, and no sprint at all', () => {
  assert.equal(resolveTarget({ config: { targetTemplate: 'cb/{projectTag}/{sprint}' }, sprint: '12', projectTag: 'x' }).branch, 'cb/x/12');
  assert.match(resolveTarget({ config: {}, projectTag: 'x' }).error, /--sprint/);
});

test('spent = a merged pull request, the latest one', () => {
  assert.deepEqual(spentFrom([]), { spent: false });
  assert.deepEqual(spentFrom([{ number: 1, mergedAt: null }]), { spent: false });
  const v = spentFrom([{ number: 3, mergedAt: '2026-09-01T00:00:00Z' }, { number: 9, mergedAt: '2026-09-30T00:00:00Z' }], ['abc late']);
  assert.deepEqual(v, { spent: true, pr: 9, mergedAt: '2026-09-30T00:00:00Z', mergeCommit: null, after: ['abc late'] });
});

test('spent under the template moves on; a branch the person chose stops the loop', () => {
  assert.equal(onSpent('template').action, 'next-sprint');
  assert.equal(onSpent('flag').action, 'stop');
  assert.equal(onSpent('config').action, 'stop');
});

// card://JAVA-2004: a sprint outlives its control branch's pull request, so the template names the sprint and the round
// is found on the remote: <base> is the first, <base>-<n> the n-th.
test('rounds are the base and its numbered successors, never another sprint', () => {
  const heads = ['refs/heads/main', 'refs/heads/feat/cb-java-sprint-4', 'refs/heads/feat/cb-java-sprint-4-7',
    'refs/heads/feat/cb-java-sprint-4-2', 'refs/heads/feat/cb-java-sprint-40', 'refs/heads/feat/cb-java-sprint-4-x'];
  assert.deepEqual(roundsOf(heads, 'feat/cb-java-sprint-4'), [1, 2, 7]);
  assert.equal(roundName('feat/cb-java-sprint-4', 1), 'feat/cb-java-sprint-4');
  assert.equal(roundName('feat/cb-java-sprint-4', 8), 'feat/cb-java-sprint-4-8');
});

const remote = (heads, merged) => ({
  config: { remote: 'origin', baseBranch: 'main' },
  root: '/repo',
  git: (args) => args[0] === 'ls-remote'
    ? { status: 0, stdout: heads.map((h) => `abc\trefs/heads/${h}`).join('\n') }
    : { status: 0, stdout: '' },
  run: (cmd, args) => ({ status: 0, stdout: JSON.stringify(merged.includes(args[3]) ? [{ number: 1, mergedAt: '2026-11-03T17:58:08Z' }] : []), stderr: '' }),
});

test('the live round is the latest unspent one, and a spent latest opens the next', () => {
  const heads = ['feat/cb-java-sprint-4', 'feat/cb-java-sprint-4-6', 'feat/cb-java-sprint-4-7'];
  assert.deepEqual(currentRound(remote(heads, ['feat/cb-java-sprint-4-6']), 'feat/cb-java-sprint-4'),
    { branch: 'feat/cb-java-sprint-4-7', round: 7, opened: false });
  const next = currentRound(remote(heads, ['feat/cb-java-sprint-4-7']), 'feat/cb-java-sprint-4');
  assert.equal(next.branch, 'feat/cb-java-sprint-4-8');
  assert.equal(next.opened, true);
  assert.deepEqual(currentRound(remote([], []), 'feat/cb-java-sprint-5'), { branch: 'feat/cb-java-sprint-5', round: 1, opened: true });
});

// card://JAVA-2134: a merged round's branch is deleted by hand, so rounds also come from the forge's pull requests.
const B = 'feat/cb-java-sprint-5';
const pr = (number, head, state = 'MERGED') => ({ number, headRefName: head, state, mergedAt: state === 'MERGED' ? '2026-11-08T00:00:00Z' : null });
const withForge = (heads, prs, { forgeDown = false } = {}) => ({
  config: { remote: 'origin', baseBranch: 'main' },
  root: '/repo',
  git: (args) => args[0] === 'ls-remote'
    ? { status: 0, stdout: heads.map((h) => `abc\trefs/heads/${h}`).join('\n') }
    : { status: 0, stdout: '' },
  run: (cmd, args) => {
    if (forgeDown) return { status: 1, stdout: '', stderr: 'gh down' };
    const head = args.includes('--head') ? args[args.indexOf('--head') + 1] : null;
    const list = head ? prs.filter((p) => p.headRefName === head && p.mergedAt) : prs;
    return { status: 0, stdout: JSON.stringify(list), stderr: '' };
  },
});

test('2026-11-10: the latest round merged and its branch was deleted: the next round, never a reused one', () => {
  const ctx = withForge([B], [pr(148, B), pr(149, `${B}-2`)]);
  const r = currentRound(ctx, B);
  assert.equal(r.branch, `${B}-3`);
  assert.equal(r.opened, true);
});

test('2026-11-14: a stale round recreated after later rounds merged: one past the highest pull request', () => {
  const ctx = withForge([B, `${B}-2`], [pr(148, B), pr(149, `${B}-2`), pr(156, `${B}-3`)]);
  assert.equal(currentRound(ctx, B).branch, `${B}-4`);
});

test('a live round with an open pull request is kept; a closed unmerged round whose branch is gone is not reused', () => {
  const live = withForge([B, `${B}-4`], [pr(148, B), pr(160, `${B}-4`, 'OPEN')]);
  assert.deepEqual(currentRound(live, B), { branch: `${B}-4`, round: 4, opened: false });
  const closed = withForge([B], [pr(148, B), pr(150, `${B}-2`, 'CLOSED')]);
  assert.equal(currentRound(closed, B).branch, `${B}-3`);
});

test('no heads and no pull requests opens the first round', () => {
  assert.deepEqual(currentRound(withForge([], []), B), { branch: B, round: 1, opened: true });
});

test('forge unreadable: heads alone with the reason; no heads: nothing opened on a guess, the error names --target', () => {
  const r = currentRound(withForge([B, `${B}-2`], [], { forgeDown: true }), B);
  assert.equal(r.round, 2);
  assert.equal(r.unknown, 'gh down');
  assert.throws(() => currentRound(withForge([], [], { forgeDown: true }), B), /--target/);
});

import { closeSpent } from '../scripts/lib/target.mjs';

test('a spent branch runs closeCommand once with its branch and merge commit; a failure blocks nothing', () => {
  const runs = [];
  const ctx = { root: '/r', config: { baseline: { closeCommand: 'close-it' } }, run: (c, a, o) => (runs.push({ a, env: o.env }), { status: 1, stdout: '', stderr: 'down' }) };
  const v = { spent: true, mergeCommit: 'abc123' };
  closeSpent(ctx, 'feat/cb-x', v);
  closeSpent(ctx, 'feat/cb-x', v);
  assert.equal(runs.length, 1);
  assert.deepEqual(runs[0].a, ['-c', 'close-it']);
  assert.equal(runs[0].env.AUTOLOOP_SPENT_BRANCH, 'feat/cb-x');
  assert.equal(runs[0].env.AUTOLOOP_MERGE_COMMIT, 'abc123');
  closeSpent({ ...ctx, config: {} }, 'feat/other', v);
  assert.equal(runs.length, 1);
});

test('spentFrom carries the merge commit', () => {
  assert.equal(spentFrom([{ number: 1, mergedAt: '2026-01-01', mergeCommit: { oid: 'dead' } }]).mergeCommit, 'dead');
});
