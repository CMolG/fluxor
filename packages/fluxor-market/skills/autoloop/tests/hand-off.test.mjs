// A stop leaves the card a slot is on with every change on the remote, so another computer of the
// same account resumes it; the worktree and the claim stay where they are.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { handOff } from '../scripts/lib/hand-off.mjs';

/** A fake git in a worktree on `branch`, dirty or not, `merging` or not; `fails` names the verbs that exit 1. */
function git({ branch = 'wt/PROJ-7', dirty = true, merging = false, fails = [] } = {}) {
  const calls = [];
  const run = (args) => {
    calls.push(args.join(' '));
    if (args[0] === 'rev-parse') return { status: merging ? 0 : 1, stdout: '', stderr: '' };
    if (args[0] === 'branch') return { status: 0, stdout: `${branch}\n` };
    if (args[0] === 'status') return { status: 0, stdout: dirty ? '?? new-file.ts\n M old.ts\n' : '' };
    if (fails.includes(args[0])) return { status: 1, stdout: '', stderr: `${args[0]} failed` };
    return { status: 0, stdout: '', stderr: '' };
  };
  return { run, calls };
}

test('the card branch gets every change committed and is pushed, and the worktree stays on it', () => {
  const g = git();
  assert.deepEqual(handOff(g.run, { remote: 'origin' }), { key: 'PROJ-7', ok: true });
  assert.deepEqual(g.calls.filter((c) => /^(add|commit|push|switch)/.test(c)),
    ['add -A', 'commit -q -m wip(PROJ-7): handed off at a stop', 'push -q origin wt/PROJ-7']);
});

test('a worktree on no card branch hands nothing off', () => {
  const g = git({ branch: '' });
  assert.deepEqual(handOff(g.run, { remote: 'origin' }), { key: null });
  assert.ok(!g.calls.some((c) => /^(add|commit|push)/.test(c)));
});

test('a merge in progress is left as it is: nothing is committed or pushed', () => {
  const g = git({ merging: true });
  assert.deepEqual(handOff(g.run, { remote: 'origin' }), { key: 'PROJ-7', ok: false, reason: 'a merge is in progress' });
  assert.ok(!g.calls.some((c) => /^(add|commit|push)/.test(c)));
});

test('a commit a hook refuses keeps the work here and pushes nothing', () => {
  const g = git({ fails: ['commit'] });
  const r = handOff(g.run, { remote: 'origin' });
  assert.equal(r.ok, false);
  assert.match(r.reason, /could not be committed \(commit failed\)/);
  assert.ok(!g.calls.some((c) => c.startsWith('push')));
});
