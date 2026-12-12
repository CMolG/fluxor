import { mkdtempSync } from '../../../tools/test-fixtures/temp-dir.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildRecord, checkOutput, checkRecord, levelOfScore } from '../scripts/judge-record.mjs';

const ok = { v: 1, dimension: 'clean_code', verdict: 'scored', level: 4, score: 72, citations: ['a.ts'], rationale: 'r' };

test('a valid scored and a valid unknown output pass', () => {
  assert.deepEqual(checkOutput(ok), []);
  assert.deepEqual(checkOutput({ ...ok, verdict: 'unknown', level: null, score: null, citations: [] }), []);
});

test('level out of range, a missing citation path, unknown carrying a score and extra keys are rejected', () => {
  assert.ok(checkOutput({ ...ok, level: 6 }).some((p) => p.includes('level')));
  assert.ok(checkOutput({ ...ok, citations: [] }).some((p) => p.includes('cites')));
  assert.ok(checkOutput({ ...ok, verdict: 'unknown' }).some((p) => p.includes('unknown')));
  assert.ok(checkOutput({ ...ok, extra: 1 }).some((p) => p.includes('extra key')));
  assert.ok(checkOutput({ ...ok, score: 30 }).some((p) => p.includes('band')));
  assert.ok(checkOutput({ ...ok, dimension: 'x' }, { dimension: 'clean_code' }).some((p) => p.includes('dimension')));
  assert.deepEqual(checkOutput('nope'), ['not an object']);
});

test('a judge citing a path outside the clone is invalid, one inside passes', () => {
  const clone = mkdtempSync(join(tmpdir(), 'pg-judge-'));
  mkdirSync(join(clone, 'src'));
  writeFileSync(join(clone, 'src', 'a.ts'), 'x');
  assert.deepEqual(checkOutput({ ...ok, citations: ['src/a.ts'] }, { cloneDir: clone }), []);
  assert.ok(checkOutput({ ...ok, citations: ['../etc/passwd'] }, { cloneDir: clone }).length);
  assert.ok(checkOutput({ ...ok, citations: ['/etc/passwd'] }, { cloneDir: clone }).length);
  assert.ok(checkOutput({ ...ok, citations: ['src/missing.ts'] }, { cloneDir: clone }).length);
});

test('score bands map to levels', () => {
  assert.deepEqual([1, 20, 21, 40, 61, 80, 81, 100].map(levelOfScore), [1, 1, 2, 2, 4, 4, 5, 5]);
});

test('an error record has score null and level null, never 0', () => {
  const rec = buildRecord({ runId: 'r', trialId: 'c.control.1', dimension: 'clean_code', panel: 'p', error: { kind: 'timeout', message: 'slow' } });
  assert.equal(rec.verdict, 'error');
  assert.equal(rec.score, null);
  assert.equal(rec.level, null);
  assert.deepEqual(checkRecord(rec), []);
  assert.ok(checkRecord({ ...rec, score: 0 }).length);
});

test('a scored record keeps the diff size and tokens beside the score', () => {
  const rec = buildRecord({ runId: 'r', trialId: 't', dimension: 'd', panel: 'p', output: ok, diffLines: 120, outputTokens: 5400 });
  assert.equal(rec.score, 72);
  assert.equal(rec.diffLines, 120);
  assert.equal(rec.outputTokens, 5400);
  assert.deepEqual(checkRecord(rec), []);
});
