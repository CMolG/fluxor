import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { extractJson, toStored, validOutput } from '../scripts/judge.mjs';
import { buildPack } from '../scripts/pack.mjs';

const scored = { v: 1, dimension: 'modularity', verdict: 'scored', level: 4, score: 78, citations: ['packages/ui/index.ts'], rationale: 'clear seams' };

test('a scored output with a citation is valid and stored with its rationale', () => {
  assert.equal(validOutput(scored), true);
  assert.deepEqual(toStored(scored).score, 78);
  assert.equal(toStored(scored).evidence, 'clear seams');
});

test('a scored output without a citation, or out of range, is never stored as a score', () => {
  assert.equal(toStored({ ...scored, citations: [] }).score, null);
  assert.equal(toStored({ ...scored, score: 101 }).score, null);
  assert.equal(toStored(null).score, null);
});

test('unknown stores a null score, never 0', () => {
  const unknown = { ...scored, verdict: 'unknown', level: null, score: null, citations: [] };
  assert.equal(validOutput(unknown), true);
  assert.equal(toStored(unknown).score, null);
});

test('the JSON is found in a fenced block or bare text', () => {
  assert.deepEqual(extractJson('here\n```json\n{"a":1}\n```'), { a: 1 });
  assert.deepEqual(extractJson('{"a":2} done'), { a: 2 });
  assert.equal(extractJson('no json'), null);
});

test('the pack carries the rubric and the evidence', () => {
  const pack = buildPack({ topology: { cycles: 1 } }, '# rubric text');
  assert.match(pack, /# rubric text/);
  assert.match(pack, /"cycles":1/);
});

test('the schema copy is the proving ground one, byte for byte', () => {
  const mine = readFileSync(new URL('../references/judge-output.schema.json', import.meta.url));
  const theirs = readFileSync(new URL('../../proving-ground/references/judge-output.schema.json', import.meta.url));
  assert.ok(mine.equals(theirs));
});
