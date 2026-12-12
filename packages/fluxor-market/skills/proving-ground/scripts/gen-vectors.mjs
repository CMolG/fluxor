#!/usr/bin/env node
// Generates tests/vectors/decision-v1.json from this implementation. Run once; the file is checked in and the
// Java side (JAVA-2190) must reproduce it. Rewriting it is a new rule version (R12), never a silent change.
import { writeFileSync } from 'node:fs';
import { autonomyAxis, bootstrap, costAxis, costRatio, margin, mean, mulberry32, qualityAxis, reliabilityAxis, SEED, RESAMPLES } from './stats.mjs';

const diffs = [-4, -2, 0, 1, 3, -6, 2, -1, 0, 5, -3, 4];
const t = (usd, clean) => ({ clientUsd: usd, clean });
const cards = [
  { control: [t(10, true)], challenger: [t(7, true)] },
  { control: [t(9, true)], challenger: [t(8, true)] },
  { control: [t(12, true)], challenger: [t(9, true)] },
  { control: [t(8, false)], challenger: [t(6, true)] },
  { control: [t(11, true)], challenger: [t(10, true)] },
];
const gen = mulberry32(SEED);
const vectors = {
  version: 'decision-v1', seed: SEED, resamples: RESAMPLES,
  mulberry32: { seed: SEED, first: [gen(), gen(), gen()] },
  bootstrapMean: { values: diffs, mean: mean(diffs), ...bootstrap(diffs, mean) },
  costRatio: { cards, ...costRatio(cards) },
  margin: [2, 5, 6, 7, 22].map((s) => ({ s, margin: margin(s) })),
  quality: [[-8, 5, 10], [-11, 5, 12], [-12, -3, 10], [-30, -11, 10]].map(([lo, hi, m]) => ({ lo, hi, m, verdict: qualityAxis({ lo, hi }, m) })),
  cost: [[0.62, 0.94], [0.8, 1.3], [1.05, 1.6]].map(([lo, hi]) => ({ lo, hi, verdict: costAxis({ lo, hi }) })),
  autonomy: [{ lo: -0.5, hi: 0.2, verdict: autonomyAxis({ lo: -0.5, hi: 0.2 }) }],
  reliability: [[5, 4], [5, 3]].map(([c, h]) => ({ control: c, challenger: h, verdict: reliabilityAxis(c, h) })),
};
writeFileSync(new URL('../tests/vectors/decision-v1.json', import.meta.url), `${JSON.stringify(vectors, null, 2)}\n`);
