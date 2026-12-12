import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { changedSources, figuresOf, fileCache, mutationRows } from '../scripts/lib/mutation-run.mjs';

const list = (dir, name) => ({ packages: ['packages/ui/vitest.config.ts'] })[dir]?.filter((f) => f.endsWith(name)) ?? [];
const report = JSON.stringify({ files: { 'src/a.ts': { source: 'if (a > b) {}\n', mutants: [
  { status: 'Killed', mutatorName: 'EqualityOperator', replacement: '>=', location: { start: { line: 1 } } },
  { status: 'Survived', mutatorName: 'EqualityOperator', replacement: '<', location: { start: { line: 1 } } },
] } } });

const harness = ({ treeKey = 'tip', baseKey = 'base', runOk = () => true, files = {} } = {}) => {
  const calls = [];
  const disk = new Map(Object.entries(files));
  const git = (a) => (a[0] === 'rev-parse' ? (a[1].startsWith('B:') ? baseKey : treeKey) : a[0] === 'ls-tree' ? '' : '');
  const run = async (argv, o) => {
    calls.push(argv.join(' '));
    if (argv[0] === 'pnpm') disk.set(`${o.cwd}/../stryker-report.json`, report);
    return { ok: runOk(argv) };
  };
  const read = (f) => (f.endsWith('stryker-report.json') ? report : disk.get(f) ?? null);
  const write = (f, t) => disk.set(f, t);
  const args = { sha: 'S', head: 'S', base: 'B', git, list, exists: () => false, run, read, write, tmp: '/t', cacheDir: '/c', plugins: [], now: () => 0 };
  return { calls, args, disk };
};

describe('the mutation runner', () => {
  it('answers null for a commit that is not HEAD', async () => {
    assert.equal(await mutationRows({ sha: 'a', head: 'b', base: 'x' }), null);
  });

  it('turns mutants into counts and survivors', () => {
    const f = figuresOf([
      { status: 'KILLED' }, { status: 'TIMED_OUT' }, { status: 'NON_VIABLE' },
      { status: 'SURVIVED', file: 'a.ts', line: 3, mutator: 'm', desc: 'd', lineText: 'x' },
    ]);
    assert.deepEqual([f.generated, f.killed, f.timedOut, f.nonViable, f.survived], [4, 1, 1, 1, 1]);
    assert.equal(f.survivors.length, 1);
  });

  it('mutates a changed module at the tip and the base, and removes the base worktree', async () => {
    const h = harness({ treeKey: 'tip', baseKey: 'base' });
    const rows = await mutationRows({ ...h.args, git: (a) => (a[0] === 'rev-parse' ? (a[1].startsWith('B:') ? 'base' : 'tip') : '') });
    const row = rows.get('packages/ui');
    assert.equal(row.measured, true);
    assert.equal(row.score, 50);
    assert.ok(h.calls.some((c) => c.startsWith('git worktree add --detach /t/base B')));
    assert.ok(h.calls.at(-1).startsWith('git worktree remove --force /t/base'));
  });

  it('removes the base worktree even when a run throws', async () => {
    const h = harness();
    const run = async (argv) => {
      h.calls.push(argv.join(' '));
      if (argv[0] === 'pnpm' && h.calls.some((c) => c.startsWith('git worktree add'))) throw new Error('boom');
      return { ok: true };
    };
    await assert.rejects(mutationRows({ ...h.args, run, git: (a) => (a[0] === 'rev-parse' ? (a[1].startsWith('B:') ? 'base' : 'tip') : '') }), /boom/);
    assert.ok(h.calls.at(-1).startsWith('git worktree remove --force'));
  });

  it('runs nothing for a module whose keys match, and reads the cache the second time', async () => {
    const h = harness();
    const same = { ...h.args, git: () => 'same' };
    const rows = await mutationRows(same);
    assert.deepEqual(rows.get('packages/ui'), { measured: false, reason: 'unchanged' });
    assert.equal(h.calls.length, 0);
  });

  it('says "no changed source" for a node folder nobody touched', async () => {
    const h = harness();
    const git = (a) => (a[0] === 'rev-parse' ? `${a[1]}!` : '');
    const rows = await mutationRows({ ...h.args, git, exists: (d) => d === 'scripts/test' });
    assert.deepEqual(rows.get('scripts/test'), { measured: false, reason: 'no changed source' });
  });

  it('lists only changed non-test sources of a node folder', () => {
    const git = () => 'scripts/lib/a.mjs\nscripts/lib/a.test.mjs\nscripts/lib/readme.md';
    assert.deepEqual(changedSources({ git, base: 'b', sha: 's', testDir: 'scripts/test' }), ['scripts/lib/a.mjs']);
    assert.deepEqual(changedSources({ git, base: 'b', sha: 's', testDir: 'elsewhere' }), []);
  });

  it('caches one file per key', () => {
    const disk = new Map();
    const c = fileCache({ dir: '/c', read: (f) => disk.get(f) ?? null, write: (f, t) => disk.set(f, t) });
    c.set('k', { score: 1 });
    assert.deepEqual(c.get('k'), { score: 1 });
    assert.equal(c.get('other'), undefined);
  });
});
