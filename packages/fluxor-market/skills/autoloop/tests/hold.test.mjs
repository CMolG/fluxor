// A spend cap stops a session (JAVA-2157): the slot is held once the session is idle, never counted as a
// finished card or a failed start, and a busy session is left to end its turn first.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { decide, transition } from '../scripts/lib/slot-decisions.mjs';

const cfg = { startTimeoutSeconds: 120, doneGraceSeconds: 120, idleMinutes: 30, maxFailedStarts: 3, idleRetryMinutes: 30 };
const slot = { id: 'abc', launchedAt: 0, seen: true, cards: 2, failedStarts: 1 };
const at = 10 * 60_000;
const obs = (status, extra = {}) => ({ session: { status }, activity: at, ...extra });

describe('hold at a spend cap', () => {
  test('an idle session with the held marker is held', () => {
    assert.equal(decide(slot, obs('idle', { held: true }), cfg, at), 'hold');
  });
  test('a busy session is left to end its turn', () => {
    assert.equal(decide(slot, obs('busy', { held: true }), cfg, at), 'none');
  });
  test('a finished card wins over a hold', () => {
    assert.equal(decide(slot, obs('idle', { held: true, marker: true }), cfg, at), 'recycle');
  });
  test('the slot is freed with no card counted and no failed start', () => {
    const next = transition(slot, 'hold', {}, cfg, at);
    assert.equal(next.id, null);
    assert.equal(next.cards, 2);
    assert.equal(next.failedStarts, 0);
  });
});
