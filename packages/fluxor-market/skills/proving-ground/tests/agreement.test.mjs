import test from 'node:test';
import assert from 'node:assert/strict';
import { dimensionAgreement, kappa, roganGladen, sensSpec, spearman, table } from '../scripts/agreement.mjs';

const near = (a, b, eps = 1e-9) => assert.ok(Math.abs(a - b) < eps, `${a} vs ${b}`);

test('kappa on hand-computed tables: perfect, chance, and the classic 20/5/10/15', () => {
  near(kappa({ tp: 10, tn: 10, fp: 0, fn: 0 }), 1);
  near(kappa({ tp: 5, tn: 5, fp: 5, fn: 5 }), 0);
  // po = 0.7, pe = 0.5 -> kappa 0.4
  near(kappa({ tp: 20, tn: 15, fp: 5, fn: 10 }), 0.4);
});

test('all one class gives null, reported as insufficient', () => {
  assert.equal(kappa({ tp: 10, tn: 0, fp: 0, fn: 0 }), null);
  assert.equal(kappa({ tp: 0, tn: 0, fp: 0, fn: 0 }), null);
  const a = dimensionAgreement(Array.from({ length: 4 }, () => ({ label: true, pass: true })));
  assert.equal(a.kappa, null);
  assert.equal(a.insufficient, true);
});

test('a dimension with zero labels is insufficient, not a crash', () => {
  const a = dimensionAgreement([]);
  assert.equal(a.n, 0);
  assert.equal(a.insufficient, true);
  assert.equal(a.sens, null);
});

test('sensitivity and specificity', () => {
  const t = table([[true, true], [true, true], [true, false], [false, false], [false, true]]);
  assert.deepEqual(t, { tp: 2, tn: 1, fp: 1, fn: 1 });
  const { sens, spec } = sensSpec(t);
  near(sens, 2 / 3);
  near(spec, 0.5);
});

test('Rogan-Gladen corrects an observed rate and clips to [0,1]', () => {
  near(roganGladen(0.55, { sens: 0.9, spec: 0.8 }), (0.55 + 0.8 - 1) / 0.7);
  assert.equal(roganGladen(0.99, { sens: 0.9, spec: 0.8 }), 1);
  assert.equal(roganGladen(0.01, { sens: 0.9, spec: 0.8 }), 0);
  assert.equal(roganGladen(0.5, { sens: 0.5, spec: 0.5 }), null);
});

test('Spearman: monotone, reversed, ties and degenerate input', () => {
  near(spearman([1, 2, 3, 4], [10, 20, 30, 45]), 1);
  near(spearman([1, 2, 3, 4], [9, 7, 5, 1]), -1);
  assert.equal(spearman([1, 1, 1], [1, 2, 3]), null);
  assert.equal(spearman([1, 2], [1, 2]), null);
  assert.ok(Math.abs(spearman([1, 2, 2, 4], [1, 3, 2, 5]) - 0.948683) < 1e-5);
});

test('dimensionAgreement carries a seeded interval and the class counts', () => {
  const items = [...Array(12).fill({ label: true, pass: true }), ...Array(12).fill({ label: false, pass: false }), { label: true, pass: false }, { label: false, pass: true }];
  const a = dimensionAgreement(items);
  assert.equal(a.positives, 13);
  assert.equal(a.negatives, 13);
  assert.equal(a.insufficient, false);
  assert.ok(a.kappa > 0.8);
  assert.deepEqual(dimensionAgreement(items).kappaCi, a.kappaCi);
});
