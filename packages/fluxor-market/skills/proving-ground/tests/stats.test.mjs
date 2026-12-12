import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { autonomyAxis, bootstrap, costAxis, costRatio, margin, mean, mulberry32, qualityAxis, reliabilityAxis, SEED } from '../scripts/stats.mjs';

const v = JSON.parse(readFileSync(new URL('./vectors/decision-v1.json', import.meta.url), 'utf8'));

test('mulberry32 reproduces the pinned sequence', () => {
  const g = mulberry32(v.mulberry32.seed);
  assert.deepEqual([g(), g(), g()], v.mulberry32.first);
  assert.equal(SEED, 1841);
});

test('bootstrap and cost ratio reproduce the pinned intervals', () => {
  const b = bootstrap(v.bootstrapMean.values, mean);
  assert.deepEqual([mean(v.bootstrapMean.values), b.lo, b.hi], [v.bootstrapMean.mean, v.bootstrapMean.lo, v.bootstrapMean.hi]);
  const c = costRatio(v.costRatio.cards);
  assert.deepEqual([c.ratio, c.lo, c.hi], [v.costRatio.ratio, v.costRatio.lo, v.costRatio.hi]);
});

test('the contract table: margins and axes', () => {
  assert.deepEqual(v.margin.map((m) => m.margin), [10, 10, 12, 14, null]);
  for (const m of v.margin) assert.equal(margin(m.s), m.margin);
  assert.deepEqual(v.quality.map((q) => qualityAxis(q, q.m)), ['PASS', 'PASS', 'UNDECIDED', 'FAIL']);
  assert.deepEqual(v.cost.map(costAxis), ['PASS', 'UNDECIDED', 'FAIL']);
  assert.equal(autonomyAxis({ lo: -0.5, hi: 0.2 }), 'PASS');
  assert.deepEqual([reliabilityAxis(5, 4), reliabilityAxis(5, 3)], ['PASS', 'FAIL']);
});

test('a challenger with no clean delivery has an infinite cost', () => {
  const r = costRatio([{ control: [{ clientUsd: 5, clean: true }], challenger: [{ clientUsd: 5, clean: false }] }]);
  assert.equal(r.ratio, Infinity);
});
