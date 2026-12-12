// Duplication, cognitive complexity and debt parsers (JAVA-1612).
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { anonymousName, parsePmd, parseSonarjs } from '../scripts/lib/complexity.mjs';
import { debtByModule, withDebt } from '../scripts/lib/debt.mjs';
import { duplicationByModule, parseJscpd } from '../scripts/lib/duplication.mjs';

const MODULES = ['packages/a', 'packages/b'];
const jscpd = (shift = 0) => JSON.stringify({
  duplicates: [{
    lines: 40, fragment: 'same text',
    firstFile: { name: 'packages/a/src/x.ts', start: 10 + shift, end: 49 + shift },
    secondFile: { name: 'packages/b/src/y.ts', start: 3, end: 42 },
  }],
  statistics: { formats: { typescript: { sources: { 'packages/a/src/x.ts': { lines: 200, duplicatedLines: 40 }, 'packages/b/src/y.ts': { lines: 100, duplicatedLines: 40 } } } } },
});

test('a duplicated block is one finding per location, both naming the other path', () => {
  const [a, b] = parseJscpd(jscpd(), MODULES);
  assert.equal(a.block, b.block);
  assert.equal(a.module, 'packages/a');
  assert.deepEqual(a.other, { file: 'packages/b/src/y.ts', start: 3, end: 42, module: 'packages/b' });
  assert.equal(b.other.file, 'packages/a/src/x.ts');
});

test('the block id is stable when lines shift', () => {
  assert.equal(parseJscpd(jscpd(0), MODULES)[0].block, parseJscpd(jscpd(7), MODULES)[0].block);
});

test('duplication per module sums the statistics', () => {
  assert.deepEqual(duplicationByModule(jscpd(), MODULES, [{ file: 'packages/a/src/x.ts', lines: 200 }, { file: 'packages/b/src/y.ts', lines: 100 }]), {
    'packages/a': { duplicatedLines: 40, totalLines: 200 },
    'packages/b': { duplicatedLines: 40, totalLines: 100 },
  });
});

test('sonarjs messages become complex functions with their score; others are ignored', () => {
  const results = [{ file: 'packages/a/src/x.ts', messages: [
    { message: 'Refactor this function to reduce its Cognitive Complexity from 18 to the 15 allowed.', line: 4, name: 'run' },
    { message: 'Refactor this function to reduce its Cognitive Complexity from 21 to the 15 allowed.', line: 30, enclosing: 'handler' },
    { message: 'unused variable', line: 1 },
  ] }];
  const found = parseSonarjs(results, MODULES);
  assert.deepEqual(found.map((f) => [f.id, f.score, f.threshold]), [
    ['complexity:packages/a/src/x.ts#run', 18, 15],
    ['complexity:packages/a/src/x.ts#<anonymous>@handler', 21, 15],
  ]);
  assert.equal(anonymousName(undefined, 9), '<anonymous>@9');
});

test('PMD XML violations become complex functions with repo-relative paths', () => {
  const xml = '<pmd><file name="/r/javadaba-api/m/src/A.java"><violation beginline="12" method="go">The method \'go()\' has a cognitive complexity of 19, current threshold is 16</violation><violation beginline="2">other rule</violation></file></pmd>';
  const [f] = parsePmd(xml, ['javadaba-api/m'], '/r');
  assert.deepEqual([f.file, f.function, f.score, f.threshold, f.module], ['javadaba-api/m/src/A.java', 'go', 19, 15, 'javadaba-api/m']);
});

test('debt: a block splits across its two locations and a module sums its findings', () => {
  const dup = parseJscpd(jscpd(), MODULES);
  const fn = parseSonarjs([{ file: 'packages/a/src/x.ts', messages: [{ message: 'from 18 to the 15 allowed', line: 4, name: 'run' }] }], MODULES);
  const all = withDebt([...dup, ...fn, { id: 'ratchet:packages/b/z.ts', kind: 'ratchet', module: 'packages/b', file: 'packages/b/z.ts' }]);
  assert.deepEqual(all.map((f) => f.debtMinutes), [5, 5, 8, 30]);
  const rows = debtByModule(all);
  assert.deepEqual(rows['packages/a'], { smells: 2, debtMinutes: 13 });
  assert.deepEqual(rows['packages/b'], { smells: 2, debtMinutes: 35 });
  assert.equal(Object.values(rows).reduce((n, r) => n + r.debtMinutes, 0), all.reduce((n, f) => n + f.debtMinutes, 0));
});

test('the sweep names only the blocks and functions the baseline did not have', async () => {
  const { describe, newQualityFindings } = await import('../scripts/lib/sweep.mjs');
  const before = parseSonarjs([{ file: 'packages/a/src/x.ts', messages: [{ message: 'from 18 to the 15 allowed', line: 4, name: 'run' }] }], MODULES);
  const after = [...before, ...parseSonarjs([{ file: 'packages/a/src/x.ts', messages: [{ message: 'from 30 to the 15 allowed', line: 40, name: 'big' }] }], MODULES), ...parseJscpd(jscpd(), MODULES)];
  const fresh = newQualityFindings(before, after);
  assert.deepEqual(fresh.map((f) => f.kind), ['complex-function', 'duplicated-block', 'duplicated-block']);
  assert.deepEqual(newQualityFindings(null, after), []);
  const text = describe({ branch: 'b', baseRef: 'abcdef1234', verdict: { domains: [] }, newFindings: fresh });
  assert.match(text, /new complex function: big in packages\/a\/src\/x.ts:40 \(score 30, threshold 15\)/);
  assert.match(text, /new duplicated block: packages\/a\/src\/x.ts:10-49 and packages\/b\/src\/y.ts:3-42 \(40 lines\)/);
});
