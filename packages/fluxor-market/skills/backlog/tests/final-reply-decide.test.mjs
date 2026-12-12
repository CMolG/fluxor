// The pure decisions of the final-reply poster (card://JAVA-2306): the outcome of a run and whether its reply is posted.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { CAP, decide, moveFields, outcomeOf, parseMoveBlock, strip } from '../scripts/final-reply-decide.mjs';

const done = [{ type: 'turn.started' }, { type: 'turn.completed' }];
const base = { outcome: 'completed', text: 'a review', pre: 3, now: 3 };

describe('outcomeOf', () => {
  test('a clean exit whose last turn event completed is completed', () => {
    assert.equal(outcomeOf({ events: done, exitCode: 0, killed: false }), 'completed');
  });
  test('the last turn.* event turn.failed, no turn.* event, or exit 1 is failed', () => {
    assert.equal(outcomeOf({ events: [{ type: 'turn.completed' }, { type: 'turn.failed' }], exitCode: 0, killed: false }), 'failed');
    assert.equal(outcomeOf({ events: [{ type: 'item.completed' }], exitCode: 0, killed: false }), 'failed');
    assert.equal(outcomeOf({ events: done, exitCode: 1, killed: false }), 'failed');
  });
  test('a killed run is killed, whatever its events say', () => {
    assert.equal(outcomeOf({ events: done, exitCode: 0, killed: true }), 'killed');
  });
});

describe('decide', () => {
  test('a completed turn with a reply and no comment of its own posts', () => {
    assert.deepEqual(decide(base), { post: true, reason: 'post' });
  });
  test('empty-reply: a missing or whitespace reply is not posted', () => {
    assert.equal(decide({ ...base, text: null }).reason, 'empty-reply');
    assert.equal(decide({ ...base, text: ' \n\t ' }).reason, 'empty-reply');
  });
  test('failed-turn and killed are their own outcomes', () => {
    assert.equal(decide({ ...base, outcome: 'failed' }).reason, 'failed-turn');
    assert.equal(decide({ ...base, outcome: 'killed' }).reason, 'killed');
  });
  test('over-cap: 100,001 characters are refused and exactly 100,000 are posted, never truncated', () => {
    assert.equal(CAP, 100000);
    assert.equal(decide({ ...base, text: 'x'.repeat(100001) }).reason, 'over-cap');
    assert.equal(decide({ ...base, text: 'x'.repeat(100000) }).post, true);
    assert.equal(decide({ ...base, text: `  ${'x'.repeat(100000)}  ` }).post, true);
  });
  test('model-posted: the comment count rose from 3 to 4', () => {
    assert.equal(decide({ ...base, now: 4 }).reason, 'model-posted');
  });
});

describe('the move block', () => {
  test('the last fenced move block that ends the reply is parsed; one without a status is not', () => {
    assert.deepEqual(parseMoveBlock('text\n```move\n{"status":"review"}\n```\n'), { status: 'review' });
    assert.equal(parseMoveBlock('text'), null);
    assert.equal(parseMoveBlock('```move\n{"role":"x"}\n```'), null);
    assert.equal(parseMoveBlock('```move\nnot json\n```'), null);
    assert.equal(parseMoveBlock('```move\n{"status":"review"}\n```\nand more'), null);
  });
  test('only status, role, reviewReturn and qualityScorecard pass to the move', () => {
    assert.deepEqual(moveFields({ status: 'review', role: 'r', cardId: 'X', expectedVersion: 9, position: 4, evil: 1 }), { status: 'review', role: 'r' });
  });
  test('strip removes outer whitespace only', () => {
    assert.equal(strip(' a\r\nb \n'), 'a\r\nb');
  });
});
