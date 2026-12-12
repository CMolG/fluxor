import assert from 'node:assert/strict';
import { test } from 'node:test';
import { availableMemoryGiB } from '../scripts/lib/host-memory.mjs';

const GiB = 2 ** 30;
const rawFree = () => GiB / 4;
const sample = (pageSize, freePages, cachedPages, pressure) =>
  [pageSize, freePages, cachedPages, pressure].join('\n') + '\n';
const mac = (counters, raw = rawFree) =>
  availableMemoryGiB({ platform: 'darwin', rawFree: raw, readMac: () => counters });

test('a normal Mac counts unused and file-backed pages exactly once at its build and queue floors', () => {
  for (const pageSize of [4096, 16384]) {
    const freePages = GiB / 4 / pageSize;
    for (const floor of [3, 6]) {
      const cachedPages = floor * GiB / pageSize - freePages;
      assert.equal(mac(sample(pageSize, freePages, cachedPages, 1)), floor);
      assert.ok(mac(sample(pageSize, freePages, cachedPages - 1, 1)) < floor);
    }
  }
});

test('warning and critical pressure prevent new work even with a large file cache', () => {
  for (const pressure of [2, 4]) {
    assert.equal(mac(sample(16384, 524288, 393216, pressure), () => 8 * GiB), 0);
  }
});

test('an unavailable or malformed Mac probe falls back to the original raw reading', () => {
  for (const result of ['', '16384\n\n1', '16384\n-1\n10\n1', '16384\n2\nerror\n1', '0\n1\n1\n1']) {
    assert.equal(mac(result), 0.25);
  }
  assert.equal(availableMemoryGiB({ platform: 'darwin', rawFree, readMac() { throw new Error('sysctl unavailable'); } }), 0.25);
});

test('other hosts use the native free reading without invoking the Mac probe', () => {
  for (const platform of ['linux', 'win32']) {
    assert.equal(availableMemoryGiB({ platform, rawFree, readMac: () => assert.fail('unexpected probe') }), 0.25);
  }
});
