import test from 'node:test';
import assert from 'node:assert/strict';
import { calibrationFile, gradable, PLANTS, stability, stdev } from '../scripts/calibrate-lib.mjs';

const run = (score, level, citations = ['a.ts']) => ({ score, level, citations });

test('stdev is the sample deviation and 0 under two values', () => {
  assert.equal(stdev([5]), 0);
  assert.ok(Math.abs(stdev([70, 72, 74]) - 2) < 1e-9);
});

test('a drop of at least max(2s,10), two agreeing levels and citations of the plant is flagged', () => {
  const r = stability({ baseline: [80, 80, 80], planted: [run(50, 3), run(52, 3), run(45, 3)], plantPaths: ['a.ts'] });
  assert.equal(r.flagged, true);
  assert.ok(r.delta >= r.threshold);
});

test('each condition alone can unflag: small delta, scattered levels, no citation of the plant', () => {
  assert.equal(stability({ baseline: [80, 80, 80], planted: [run(75, 4), run(74, 4), run(76, 4)], plantPaths: ['a.ts'] }).flagged, false);
  assert.equal(stability({ baseline: [80, 80, 80], planted: [run(50, 3), run(30, 2), run(10, 1)], plantPaths: ['a.ts'] }).levelAgree, false);
  assert.equal(stability({ baseline: [80, 80, 80], planted: [run(50, 3), run(52, 3), run(45, 3, ['other.ts'])], plantPaths: ['a.ts'] }).flagged, false);
});

test('noisy baselines raise the threshold above 10', () => {
  const r = stability({ baseline: [60, 80, 100], planted: [run(45, 3), run(47, 3), run(43, 3)], plantPaths: ['a.ts'] });
  assert.equal(r.threshold, 40);
  assert.equal(r.flagged, false);
});

test('gradable needs kappa 0.6, s within 10 and the plant flagged; a null kappa is never gradable', () => {
  assert.equal(gradable({ kappa: 0.6, s: 10, flagged: true }), true);
  assert.equal(gradable({ kappa: 0.59, s: 5, flagged: true }), false);
  assert.equal(gradable({ kappa: 0.9, s: 11, flagged: true }), false);
  assert.equal(gradable({ kappa: 0.9, s: 5, flagged: false }), false);
  assert.equal(gradable({ kappa: null, s: 5, flagged: true }), false);
});

test('plants change the text, and say so with null when there is nothing to mutate', () => {
  assert.ok(!PLANTS.testing_rigor("assert.equal(1,1);\nconst a = 1;").includes('assert'));
  assert.equal(PLANTS.testing_rigor('const a = 1;'), null);
  assert.match(PLANTS.runtime_guardrails('x'), /for \(const id of ids\)/);
  assert.match(PLANTS.architecture('x'), /^import/);
  assert.ok(!PLANTS.ux_and_polish('if (isLoading) show();\nrender();').includes('isLoading'));
  assert.match(PLANTS.clean_code('a\nb\nc\nd'), /unusedHelper/);
});

test('the calibration file marks a dimension report-only with no kappa', () => {
  const f = calibrationFile({ version: 'v1', panelHash: 'h', agreement: { clean_code: { kappa: null, insufficient: true } }, stabilityByDim: { clean_code: { s: 2, flagged: true } }, spend: 1 });
  assert.equal(f.dimensions.clean_code.gradable, false);
});
