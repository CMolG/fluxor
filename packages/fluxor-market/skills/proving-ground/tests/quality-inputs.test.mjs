import test from 'node:test';
import assert from 'node:assert/strict';
import { qualityInputs } from '../scripts/quality.mjs';

const r = (cardId, arm, verdict, score = null, dimension = 'clean_code') => ({ cardId, arm, trialId: `${cardId}.${arm}.1`, dimension, verdict, score });

test('paired diffs are challenger minus control per card', () => {
  const q = qualityInputs([r('A', 'control', 'scored', 70), r('A', 'challenger', 'scored', 75), r('B', 'control', 'scored', 80), r('B', 'challenger', 'scored', 70)]);
  assert.deepEqual(q.clean_code.diffs, [5, -10]);
  assert.equal(q.clean_code.dropped.length, 0);
  assert.equal(q.clean_code.undecided, false);
});

test('an error drops the card from both arms and is listed, never counted as 0', () => {
  const q = qualityInputs([r('A', 'control', 'error'), r('A', 'challenger', 'scored', 90), r('B', 'control', 'scored', 80), r('B', 'challenger', 'scored', 80)]);
  assert.deepEqual(q.clean_code.diffs, [0]);
  assert.deepEqual(q.clean_code.dropped, [{ cardId: 'A', reason: 'judgment error or unknown' }]);
});

test('more than 20% of cards dropped makes the dimension undecided; exactly 20% does not', () => {
  const cards = ['A', 'B', 'C', 'D', 'E'];
  const mk = (dropped) => cards.flatMap((c, i) => [r(c, 'control', i < dropped ? 'error' : 'scored', 70), r(c, 'challenger', 'scored', 70)]);
  assert.equal(qualityInputs(mk(1)).clean_code.undecided, false);
  assert.equal(qualityInputs(mk(2)).clean_code.undecided, true);
});

test('a card judged in one arm only is dropped as a missing arm; dimensions stay apart', () => {
  const q = qualityInputs([r('A', 'control', 'scored', 70), r('A', 'control', 'scored', 60, 'architecture'), r('A', 'challenger', 'scored', 60, 'architecture')]);
  assert.equal(q.clean_code.dropped[0].reason, 'missing arm');
  assert.deepEqual(q.architecture.diffs, [0]);
});

test('the arm is read from the trial id when the record has none', () => {
  const q = qualityInputs([{ cardId: 'A', trialId: 'A.control.1', dimension: 'd', verdict: 'scored', score: 50 }, { cardId: 'A', trialId: 'A.challenger.1', dimension: 'd', verdict: 'scored', score: 60 }]);
  assert.deepEqual(q.d.diffs, [10]);
});
