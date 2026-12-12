// A stalled unit leaves its slot only with every change on the remote and its branch free for another slot.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { shelve } from '../scripts/lib/launch-pick.mjs';

/** A fake git in a worktree on `branch`, dirty or not; `fails` names the verbs that exit 1. */
function git({ branch = 'wt/PROJ-7', dirty = true, fails = [] } = {}) {
  const calls = [];
  const run = (args) => {
    calls.push(args.join(' '));
    const verb = args[0] === 'rev-parse' ? 'rev-parse' : args[0];
    if (verb === 'rev-parse') return { status: 1, stdout: '', stderr: '' }; // no merge in progress
    if (verb === 'branch') return { status: 0, stdout: `${branch}\n` };
    if (verb === 'status') return { status: 0, stdout: dirty ? '?? new-file.ts\n M old.ts\n' : '' };
    if (verb === 'commit' && fails.includes('commit')) {
      dirty = true;
      return { status: 1, stdout: '', stderr: 'pre-commit refused it' };
    }
    if (verb === 'commit') dirty = false;
    if (fails.includes(verb)) return { status: 1, stdout: '', stderr: `${verb} failed` };
    return { status: 0, stdout: '', stderr: '' };
  };
  return { run, calls };
}

test('new files too are committed, then the branch is pushed, then the worktree is detached', () => {
  const g = git();
  assert.deepEqual(shelve(g.run, { key: 'PROJ-7', remote: 'origin', from: 1 }), { ok: true });
  const verbs = g.calls.map((c) => c.split(' ').slice(0, 2).join(' '));
  assert.deepEqual(verbs.filter((v) => /^(add|commit|push|switch)/.test(v)), ['add -A', 'commit -q', 'push -q', 'switch -q']);
});

test('a commit a hook refuses keeps the unit: nothing is pushed or detached', () => {
  const g = git({ fails: ['commit'] });
  const r = shelve(g.run, { key: 'PROJ-7', remote: 'origin', from: 1 });
  assert.equal(r.ok, false);
  assert.match(r.reason, /could not be committed \(pre-commit refused it\)/);
  assert.ok(!g.calls.some((c) => c.startsWith('push') || c.startsWith('switch')));
});

test('a push that fails keeps the unit and the worktree on its branch', () => {
  const g = git({ dirty: false, fails: ['push'] });
  const r = shelve(g.run, { key: 'PROJ-7', remote: 'origin', from: 1 });
  assert.equal(r.ok, false);
  assert.match(r.reason, /wt\/PROJ-7 could not be pushed/);
  assert.ok(!g.calls.some((c) => c.startsWith('switch')));
});

test('a clean worktree commits nothing and is still pushed and detached', () => {
  const g = git({ dirty: false });
  assert.deepEqual(shelve(g.run, { key: 'PROJ-7', remote: 'origin', from: 1 }), { ok: true });
  assert.ok(!g.calls.some((c) => c.startsWith('commit') || c.startsWith('add')));
  assert.ok(g.calls.includes('push -q origin wt/PROJ-7'));
});
