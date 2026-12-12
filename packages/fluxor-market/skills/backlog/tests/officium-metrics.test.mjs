import test from 'node:test';
import assert from 'node:assert/strict';
import { call, cardsRead, classify, failed, sweepKeys } from '../scripts/officium-metrics.mjs';

test('call: only tracker calls, string params parsed', () => {
  assert.equal(call({ command: 'ls' }), null);
  assert.deepEqual(call({ operation: 'cards.get', params: '{"key":"PROJ-1"}' }), { op: 'cards.get', params: { key: 'PROJ-1' } });
  assert.deepEqual(call({ operation: 'cards.next', params: 'nope' }), { op: 'cards.next', params: {} });
});

test('failed: an error body gives its message, a success gives null', () => {
  assert.equal(failed('{"error":"x","message":"stale"}'), 'stale');
  assert.equal(failed('{"ok":true}'), null);
});

test('classify: events and deliveries', () => {
  assert.equal(classify('cards.setWorkflow', {}).event, 'workflow');
  assert.equal(classify('cards.update', { key: 'PROJ-1', actionPlan: 'p' }).event, 'plan');
  assert.equal(classify('cards.update', { key: 'PROJ-1' }).event, null);
  assert.deepEqual(classify('cards.setCheckpoint', { cardId: 'PROJ-2', state: 'completed' }).delivery, { kind: 'checkpoints', ref: 'PROJ-2' });
  assert.equal(classify('cards.setCheckpoint', { cardId: 'PROJ-2', state: 'running' }).delivery, null);
  assert.deepEqual(classify('cards.move', { key: 'PROJ-3', status: 'review' }).delivery, { kind: 'toReview', ref: 'PROJ-3' });
  assert.deepEqual(classify('cards.move', { key: 'PROJ-3', status: 'done', role: 'r' }).delivery, { kind: 'approved', ref: 'PROJ-3' });
  assert.equal(classify('cards.move', { key: 'PROJ-3', status: 'done' }).delivery, null);
  assert.deepEqual(classify('cards.sendBack', { key: 'PROJ-4' }), { event: 'integrated', state: undefined, delivery: { kind: 'sentBack', ref: 'PROJ-4' } });
});

test('sweepKeys and cardsRead read the answers', () => {
  assert.deepEqual(sweepKeys('{"key":"PROJ-9","x":1,"sweep":{"phase":"action","next":"PROJ-10"}}'), ['PROJ-9']);
  const id = '11111111-1111-4111-8111-111111111111';
  const body = `{"id":"${id}","projectId":"${id}","key":"PROJ-5","number":5,"title":"t","category":"bug","order":1,"estimate":0,"epic":"PROJ-1"}`;
  assert.deepEqual(cardsRead(body), { ids: { [id]: 'PROJ-5' }, meta: { 'PROJ-5': { category: 'bug', epic: 'PROJ-1' } } });
});
