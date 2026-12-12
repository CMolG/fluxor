import { test } from 'node:test';
import assert from 'node:assert/strict';
import { countByModule, moduleOf, newRatchetDebt, parseKnip, parseRatchet } from '../scripts/lib/health.mjs';

const mods = ['packages/ui', 'packages/ui/canvas', 'javadaba-api'];

test('moduleOf takes the longest module prefix, else the top folder', () => {
  assert.equal(moduleOf('packages/ui/canvas/a.ts', mods), 'packages/ui/canvas');
  assert.equal(moduleOf('packages/ui/b.ts', mods), 'packages/ui');
  assert.equal(moduleOf('scripts/x.mjs', mods), 'scripts');
});

test('parseRatchet gives stable ids', () => {
  const text = JSON.stringify({ debt: [{ file: 'packages/ui/a.ts', check: 'max-lines', count: 400 }] });
  assert.deepEqual(parseRatchet(text, mods), [
    { id: 'ratchet:packages/ui/a.ts', kind: 'ratchet', module: 'packages/ui', file: 'packages/ui/a.ts', check: 'max-lines' },
  ]);
});

test('parseKnip reads exports and types', () => {
  const text = JSON.stringify({ issues: [{ file: 'packages/ui/a.ts', exports: [{ name: 'x' }], types: [{ name: 'T' }] }] });
  assert.deepEqual(parseKnip(text, mods).map((f) => f.id), ['dead-export:packages/ui/a.ts#x', 'dead-export:packages/ui/a.ts#T']);
});

test('countByModule and newRatchetDebt', () => {
  const base = parseRatchet(JSON.stringify({ debt: [{ file: 'packages/ui/a.ts', check: 'max-lines' }] }), mods);
  const now = parseRatchet(JSON.stringify({ debt: [{ file: 'packages/ui/a.ts', check: 'max-lines' }, { file: 'packages/ui/b.ts', check: 'max-lines' }] }), mods);
  assert.deepEqual(countByModule(now), { 'packages/ui': { ratchet: 2, deadExports: 0 } });
  assert.deepEqual(newRatchetDebt(base, now).map((f) => f.id), ['ratchet:packages/ui/b.ts']);
});
