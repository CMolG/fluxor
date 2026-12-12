import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { collectMutation, compare, mergeMutation, moduleMutation, planMutation, survivorId } from '../scripts/lib/mutation.mjs';

const memory = (seed = {}) => {
  const store = new Map(Object.entries(seed));
  return { get: (k) => store.get(k), set: (k, v) => store.set(k, v), store };
};
const counts = (over = {}) => ({ generated: 10, killed: 7, survived: 2, noCoverage: 1, timedOut: 0, survivors: [], ...over });
const mod = (path, over = {}) => ({ path, language: 'ts', contentKey: `${path}-tip`, baseKey: `${path}-base`, size: 1, ...over });

describe('the mutation score', () => {
  it('counts killed and timed out over the judgeable mutants, to one decimal', () => {
    const m = moduleMutation(counts({ generated: 13, killed: 6, timedOut: 1, survived: 3, noCoverage: 1, nonViable: 1, runError: 1 }));
    assert.equal(m.score, 63.6);
    assert.equal(m.measured, true);
  });

  it('says "no mutants" instead of 0 when nothing could be judged', () => {
    assert.deepEqual(moduleMutation(counts({ generated: 2, nonViable: 2 })), { measured: false, reason: 'no mutants' });
  });

  it('caps the survivors at 200 and says how many it left out', () => {
    const survivors = Array.from({ length: 205 }, (_, i) => ({ id: String(i), file: 'a.ts', line: i, mutator: 'x' }));
    const m = moduleMutation(counts({ survivors }));
    assert.equal(m.survivors.length, 200);
    assert.equal(m.survivorsTruncated, 5);
  });

  it('does not call a survivor new because the base list was capped', () => {
    const all = Array.from({ length: 205 }, (_, i) => ({ id: String(i) }));
    const row = compare(moduleMutation(counts({ survivors: all })), moduleMutation(counts({ survivors: all })));
    assert.equal(row.survivors.filter((s) => s.new).length, 0);
  });

  it('keeps a survivor id when its line shifts, and changes it when the line changes', () => {
    const at = { file: 'a.ts', mutator: 'EqualityOperator', desc: '>=' };
    assert.equal(survivorId({ ...at, lineText: '  if (a > b) {' }), survivorId({ ...at, lineText: 'if (a > b) {' }));
    assert.notEqual(survivorId({ ...at, lineText: 'if (a > b) {' }), survivorId({ ...at, lineText: 'if (a > c) {' }));
  });
});

describe('the base side', () => {
  const tip = moduleMutation(counts({ killed: 5, survived: 4, survivors: [{ id: 'old' }, { id: 'fresh' }] }));
  const base = moduleMutation(counts({ killed: 8, survived: 1, survivors: [{ id: 'old' }] }));

  it('flags the survivors the base side did not have and carries its figures', () => {
    const row = compare(tip, base);
    assert.equal(row.baseline.score, 80);
    assert.deepEqual(row.survivors.map((s) => !!s.new), [false, true]);
  });

  it('has no baseline and flags nothing when the base was not measured', () => {
    const row = compare(tip, null);
    assert.equal(row.baseline, null);
    assert.ok(row.survivors.every((s) => s.new === undefined));
  });

  it('passes a not-measured tip through untouched', () => {
    const none = { measured: false, reason: 'budget' };
    assert.equal(compare(none, base), none);
  });
});

describe('planning and the budget', () => {
  it('runs only changed modules, smallest first, and settles the rest', () => {
    const modules = [mod('big', { size: 90 }), mod('same', { contentKey: 'k', baseKey: 'k' }), mod('small', { size: 3 })];
    const { run, settled } = planMutation({ modules, cache: memory() });
    assert.deepEqual(run.map((m) => m.path), ['small', 'big']);
    assert.deepEqual(settled, [{ path: 'same', mutation: { measured: false, reason: 'unchanged' } }]);
  });

  it('reuses a cached result for an unchanged module', () => {
    const cached = moduleMutation(counts());
    const { settled } = planMutation({ modules: [mod('same', { contentKey: 'k', baseKey: 'k' })], cache: memory({ k: cached }) });
    assert.equal(settled[0].mutation, cached);
  });

  it('does not start a module once the budget is spent, and says which', async () => {
    let t = 0;
    const runOne = async () => ((t += 1000), { figures: counts() });
    const rows = await collectMutation({ modules: [mod('a'), mod('b', { size: 2 })], cache: memory(), budgetMs: 1500, runOne, now: () => t });
    assert.equal(rows.get('a').measured, true);
    assert.deepEqual(rows.get('b'), { measured: false, reason: 'budget' });
  });

  it('marks a red run, and never caches it', async () => {
    const cache = memory();
    const rows = await collectMutation({ modules: [mod('a')], cache, budgetMs: 1e9, runOne: async () => ({ failed: true }), now: () => 0 });
    assert.deepEqual(rows.get('a'), { measured: false, reason: 'red' });
    assert.equal(cache.store.size, 0);
  });

  it('runs the base side once: the second sweep of the same trees runs nothing', async () => {
    const cache = memory();
    const calls = [];
    const runOne = async (m, side) => (calls.push(side), { figures: counts({ killed: side === 'base' ? 9 : 6, survived: side === 'base' ? 1 : 4 }) });
    const first = await collectMutation({ modules: [mod('a')], cache, budgetMs: 1e9, runOne, now: () => 0 });
    assert.deepEqual(calls, ['tip', 'base']);
    assert.ok(first.get('a').baseline.score > first.get('a').score);
    await collectMutation({ modules: [mod('a')], cache, budgetMs: 1e9, runOne, now: () => 0 });
    assert.deepEqual(calls, ['tip', 'base']);
  });

  it('skips the base run when the tip has no mutants, and when the budget is gone', async () => {
    let t = 0;
    const calls = [];
    const runOne = async (m, side) => (calls.push(side), (t += 1000), { figures: counts() });
    await collectMutation({ modules: [mod('a')], cache: memory(), budgetMs: 500, runOne, now: () => t });
    assert.deepEqual(calls, ['tip']);
  });
});

describe('merging into the coverage report', () => {
  it('adds the mutation field to the modules that have one and leaves the others alone', () => {
    const report = { version: 1, modules: [{ path: 'a' }, { path: 'b' }] };
    const merged = mergeMutation(report, new Map([['a', { measured: false, reason: 'unchanged' }]]));
    assert.deepEqual(merged.modules[0].mutation, { measured: false, reason: 'unchanged' });
    assert.equal('mutation' in merged.modules[1], false);
  });
});
