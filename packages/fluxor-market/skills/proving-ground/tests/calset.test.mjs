import test from 'node:test';
import assert from 'node:assert/strict';
import { buildCalset, labelsOf } from '../scripts/calset.mjs';

const sent = (...v) => ({ verdict: 'sent_back', ruleViolations: v, scorecard: {} });
const appr = (scorecard) => ({ verdict: 'approved', ruleViolations: [], scorecard });

test('a send-back names a negative dimension; a clean approval is a positive; minor observations are excluded', () => {
  const { labels } = labelsOf({ key: 'A', reviewOutcomes: [sent('testing_rigor:missing-edge-cases'), appr({ architecture: 'clean', clean_code: 'minor_observations', testing_rigor: 'clean' })] });
  assert.deepEqual(labels.map((l) => `${l.dimension}:${l.label}`).sort(), ['architecture:positive', 'testing_rigor:negative']);
});

test('an escaped defect or a regression lineage is an overall defect-shipped label, not a dimension', () => {
  assert.equal(labelsOf({ key: 'A', escapedDefects: [{}] }).defectShipped, true);
  assert.equal(labelsOf({ key: 'A', lineage: { regression: true } }).defectShipped, true);
  assert.equal(labelsOf({ key: 'A' }).defectShipped, false);
});

test('golden sources are excluded, unreachable commits are listed, a dimension with too few labels is insufficient', () => {
  const cards = [
    { key: 'G', reviewOutcomes: [sent('clean_code:dry-violation')] },
    { key: 'U', reviewOutcomes: [sent('clean_code:dry-violation')] },
    { key: 'K', reviewOutcomes: [sent('clean_code:dry-violation')] },
    { key: 'N', reviewOutcomes: [] },
  ];
  const set = buildCalset(cards, { exclude: new Set(['G']), commitsFor: (k) => (k === 'U' ? [] : ['abc']) });
  assert.deepEqual(set.items.map((i) => i.cardId), ['K']);
  assert.deepEqual(set.dropped, [{ cardId: 'G', reason: 'golden-set source' }, { cardId: 'U', reason: 'commits unreachable' }]);
  assert.equal(set.counts.clean_code.negatives, 1);
  assert.equal(set.counts.clean_code.insufficient, true);
  assert.equal(set.counts.architecture.insufficient, true);
});
