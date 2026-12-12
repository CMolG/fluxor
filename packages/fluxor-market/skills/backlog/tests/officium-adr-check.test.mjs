// officium-adr-check.mjs (card://JAVA-2213): the next free ADR number per folder, and a duplicate number flagged.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { adrCheck } from '../scripts/officium-adr-check.mjs';

const page = (path, extra = {}) => ({ path, archivedAt: null, deletedAt: null, ...extra });
const on = { decisions: { docPrefix: 'adr/' } };

describe('adrCheck', () => {
  test('the key absent disables the check', () => {
    const r = adrCheck({ items: [page('adr/0001-a'), page('adr/0001-b')], config: {} });
    assert.equal(r.disabled, true);
    assert.equal(r.exit, 0);
  });

  test('an empty prefix has no folders and exits 0', () => {
    const r = adrCheck({ items: [page('contracts/x')], config: on });
    assert.deepEqual(r.folders, []);
    assert.deepEqual(r.duplicates, []);
    assert.equal(r.exit, 0);
  });

  test('two folders keep their own next number and width', () => {
    const r = adrCheck({
      items: [page('adr/0001-a'), page('adr/0040-z'), page('adr/javadaba-api/007-q'), page('adr/javadaba-api/001-b')],
      config: on,
    });
    assert.deepEqual(r.folders, [
      { folder: 'adr', next: '0041', width: 4 },
      { folder: 'adr/javadaba-api', next: '008', width: 3 },
    ]);
    assert.equal(r.exit, 0);
  });

  test('a duplicate number is named and exits 1', () => {
    const r = adrCheck({ items: [page('adr/0039-a'), page('adr/0039-b'), page('adr/0038-c')], config: on });
    assert.deepEqual(r.duplicates, [{ folder: 'adr', number: 39, paths: ['adr/0039-a', 'adr/0039-b'] }]);
    assert.equal(r.exit, 1);
  });

  test('an archived or deleted page still holds its number', () => {
    const r = adrCheck({
      items: [page('adr/0005-a', { archivedAt: 'x' }), page('adr/0006-b', { deletedAt: 'x' })],
      config: on,
    });
    assert.equal(r.folders[0].next, '0007');
  });

  test('a page without a leading number is ignored', () => {
    const r = adrCheck({ items: [page('adr/readme'), page('adr/0002-a')], config: on });
    assert.equal(r.folders[0].next, '0003');
    assert.equal(r.exit, 0);
  });

  test('--next prints just one folder number', () => {
    const r = adrCheck({ items: [page('adr/0002-a')], config: on, nextFolder: 'adr' });
    assert.equal(r.next, '0003');
  });

  test('--next of an unknown folder is an error', () => {
    const r = adrCheck({ items: [page('adr/0002-a')], config: on, nextFolder: 'adr/nope' });
    assert.equal(r.exit, 2);
  });
});

describe('adrCheck over REST', () => {
  test('a REST failure exits 2 without crashing', async () => {
    const { run } = await import('../scripts/officium-adr-check.mjs');
    const r = await run({ argv: [], env: {}, config: on, fetchImpl: async () => { throw new Error('down'); }, token: 't', projectId: '11111111-2222-4333-8444-555555555555' });
    assert.equal(r.exit, 2);
  });

  test('--stdin takes a docs.list JSON and needs no token', async () => {
    const { run } = await import('../scripts/officium-adr-check.mjs');
    const r = await run({ argv: ['--stdin'], env: {}, config: on, stdinText: JSON.stringify({ items: [page('adr/0001-a'), page('adr/0001-b')] }) });
    assert.equal(r.exit, 1);
  });
});
