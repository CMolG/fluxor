import assert from 'node:assert/strict';
import test from 'node:test';
import { preserveLiteralAssertions } from '../scripts/lib/review-assertions.mjs';

const prefix = "import assert from 'node:assert/strict';\nimport { answer } from './answer.mjs';\n";
for (const statement of [
  'assert.equal(answer,\n42);',
  'assert.strictEqual(calculate(answer, 2), 42, "contract, unchanged");',
  "assert.deepEqual(answer + 1, 43); // explanation\n",
]) {
  test('preserves a complete literal expectation: ' + statement, () => {
    assert.doesNotThrow(() => preserveLiteralAssertions(prefix + statement));
  });
}
for (const statement of [
  'assert.equal(answer, expected);',
  "assert.equal(answer, expected, 'contract');",
  "const expected = 42; assert.equal(answer, expected);",
  'const equal = assert.equal; equal(answer, 42);',
  'expect(answer).toBe(42);',
  'assert.equal(answer, `42`);',
  'assert.equal(answer, calculate(42));',
  'assert.equal(answer, 42); unknownAssertion(answer);',
]) {
  test('unsupported semantics require the implementer: ' + statement, () => {
    assert.throws(() => preserveLiteralAssertions(prefix + statement), /Unsupported assertion semantics/);
  });
}
test('a replacement assertion library cannot claim the built-in equality contract', () => {
  assert.throws(() => preserveLiteralAssertions("import assert from './helper.mjs'; assert.equal(answer, 42);"), /Unsupported/);
});
