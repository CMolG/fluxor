// A unit no session can advance (2026-11-24): two sessions in a row that neither move its branch tip nor end with a
// plain `done` put it on a cooldown, so the slot takes another card instead of resuming it again.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { COOLDOWN_MS, STALL_SESSIONS, noteEnd, progressed, stalled } from '../scripts/lib/stalls.mjs';

const T0 = Date.parse('2026-11-24T11:00:00Z');

test('two sessions in a row that moved nothing put the unit on a cooldown', () => {
  assert.equal(STALL_SESSIONS, 2);
  let r = noteEnd({}, 'PROJ-1', false, T0);
  assert.equal(r.cooled, false);
  assert.deepEqual(stalled(r.stalls, T0), []);
  r = noteEnd(r.stalls, 'PROJ-1', false, T0 + 1000);
  assert.equal(r.cooled, true);
  assert.equal(r.stalls['PROJ-1'].until, T0 + 1000 + COOLDOWN_MS);
  assert.deepEqual(stalled(r.stalls, T0 + 2000), ['PROJ-1']);
});

test('a moved tip or a plain done is progress; a forced done or a silent end on the same tip is not', () => {
  assert.equal(progressed({ before: 'abc', after: 'def' }), true);
  assert.equal(progressed({ before: null, after: 'def' }), true, 'the branch was born');
  assert.equal(progressed({ before: 'abc', after: 'abc', plainDone: true }), true, 'a refine or review commits nothing');
  assert.equal(progressed({ before: 'abc', after: 'abc' }), false);
  assert.equal(progressed({ before: null, after: null }), false, 'no branch before or after');
  assert.equal(progressed({ before: undefined, after: null }), false);
});

test('a session that progressed resets the count', () => {
  let r = noteEnd({}, 'PROJ-1', false, T0);
  r = noteEnd(r.stalls, 'PROJ-1', true, T0);
  assert.equal(r.stalls['PROJ-1'], undefined);
  r = noteEnd(r.stalls, 'PROJ-1', false, T0);
  assert.equal(r.cooled, false, 'one stalled session after progress is not two');
});

test('the cooldown ends, and an expired entry is dropped on the next note', () => {
  const cooled = noteEnd(noteEnd({}, 'PROJ-1', false, T0).stalls, 'PROJ-1', false, T0).stalls;
  assert.deepEqual(stalled(cooled, T0 + COOLDOWN_MS), []);
  const later = noteEnd(cooled, 'PROJ-9', true, T0 + COOLDOWN_MS + 1).stalls;
  assert.deepEqual(Object.keys(later), []);
});

test("one unit's count never touches another's", () => {
  let r = noteEnd({}, 'PROJ-1', false, T0);
  r = noteEnd(r.stalls, 'PROJ-2', false, T0);
  assert.equal(r.cooled, false);
  assert.deepEqual(stalled(r.stalls, T0), []);
});

test('a session that ended on a question cools the unit at once', () => {
  const r = noteEnd({}, 'PROJ-1', false, T0, { immediate: true });
  assert.equal(r.cooled, true);
  assert.deepEqual(stalled(r.stalls, T0 + 1), ['PROJ-1']);
});
