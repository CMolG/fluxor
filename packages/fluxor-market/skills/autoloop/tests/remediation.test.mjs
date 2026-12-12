// A focused remediation: a checkpoint back in work after a P0/P1 send-back gets its findings and the rejected change.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { remediationBlock, REJECTED_DIFF_MAX } from '../scripts/lib/launch-prompt.mjs';
import { parseUnitContext } from '../scripts/lib/prompt-blocks.mjs';

const unit = { checkpoint: { key: 'PROJ-7' }, remediation: { severity: 'P1', reasons: ['tests-missing-or-red'], findings: 'LedgerTest is red at line 40.' } };

describe('remediation', () => {
  test('the findings and the rejected change, asked of git by the checkpoint key', () => {
    let asked;
    const block = remediationBlock(unit, (args) => { asked = args; return { status: 0, stdout: 'commit abc\n+fixed line\n' }; });
    assert.match(block, /## Remediation: P1 send-back of `PROJ-7` \(tests-missing-or-red\)/);
    assert.match(block, /### Findings\n\nLedgerTest is red at line 40\./);
    assert.match(block, /```diff\ncommit abc\n\+fixed line\n```/);
    assert.ok(asked.includes('--grep=\\bPROJ-7\\b'));
  });

  test('a long diff is cut, and without git the findings still come', () => {
    const big = remediationBlock(unit, () => ({ status: 0, stdout: 'x'.repeat(REJECTED_DIFF_MAX + 10) }));
    assert.match(big, /\[\.\.\. cut at 30000 characters\]/);
    assert.match(remediationBlock(unit, null), /### Findings/);
  });

  test('no remediation, no block; a P2 or a missing severity is never parsed as one', () => {
    assert.equal(remediationBlock({ checkpoint: { key: 'PROJ-7' } }, null), '');
    assert.equal(parseUnitContext(JSON.stringify({ remediation: { severity: 'P2' } })).remediation, null);
    assert.equal(parseUnitContext(JSON.stringify({ remediation: { severity: 'P0', reasons: [] } })).remediation.severity, 'P0');
  });

  const rows = (n) => Array.from({ length: n }, (_, i) => ({ finding: `F${i + 1}`, fix: `fix class ${i + 1}`, test: `"test ${i + 1}"`, check: `pnpm test -- c${i + 1}` }));
  const planned = (n) => ({ checkpoint: { key: 'PROJ-7' }, remediation: { severity: 'P1', reasons: ['acceptance-unmet'], findings: 'F1 is stale.', plan: rows(n) } });

  test('the plan rows are a checklist under the instruction, then the findings and the diff', () => {
    const block = remediationBlock(planned(2), () => ({ status: 0, stdout: 'commit abc\n+x\n' }));
    assert.match(block, /### Remediation plan\n\nFix exactly the plan's rows, each class not only the instance, and prove each row with its test\.\n\n- \[ \] F1: fix class 1\n  - test: "test 1"\n  - check: `pnpm test -- c1`\n- \[ \] F2: fix class 2\n  - test: "test 2"\n  - check: `pnpm test -- c2`/);
    assert.ok(!block.includes('Fix exactly what the review found'), 'the plan replaces the generic line');
    assert.ok(block.indexOf('### Remediation plan') < block.indexOf('### Findings') && block.indexOf('### Findings') < block.indexOf('### The rejected change'));
  });

  test('at most 20 rows, then a count of the rest; the rejected diff keeps its cut', () => {
    const block = remediationBlock(planned(23), () => ({ status: 0, stdout: 'x'.repeat(REJECTED_DIFF_MAX + 10) }));
    assert.equal(block.match(/- \[ \] F\d+:/g).length, 20);
    assert.ok(block.includes('F20: fix class 20') && !block.includes('F21:'));
    assert.ok(block.includes('(and 3 more rows on the card)'));
    assert.match(block, /\[\.\.\. cut at 30000 characters\]/);
    assert.ok(!remediationBlock(planned(20), null).includes('more rows'));
  });

  test('no rows, an empty plan or no plan field keep today\'s text', () => {
    const today = remediationBlock(unit, null);
    assert.match(today, /Fix exactly what the review found, prove each finding fixed with a test, and complete the checkpoint again\./);
    const { plan, ...bare } = planned(0).remediation;
    assert.equal(remediationBlock({ checkpoint: { key: 'PROJ-7' }, remediation: planned(0).remediation }, null), remediationBlock({ checkpoint: { key: 'PROJ-7' }, remediation: bare }, null));
    assert.ok(!today.includes('### Remediation plan'));
  });

  test('a card unit, not an epic checkpoint, gets the block with the card\'s key', () => {
    const cardUnit = parseUnitContext(JSON.stringify({ epic: null, pack: null, checkpoint: { key: 'PROJ-9', status: 'todo' }, remediation: { severity: 'P0', reasons: [], findings: 'F1', plan: rows(1) } }));
    assert.match(remediationBlock(cardUnit, null), /## Remediation: P0 send-back of `PROJ-9`[\s\S]*- \[ \] F1: fix class 1/);
  });

  test('resolved corrections retain both findings through parsing and the card or checkpoint checklist', () => {
    const plan = [
      { finding: 'F1', fix: 'corrected fix', test: 'corrected red then green', check: 'check corrected' },
      { finding: 'F2', fix: 'fix both', test: 'red both then green', check: 'check both' },
    ];
    for (const epic of [null, 'PROJ-1']) {
      const context = parseUnitContext(JSON.stringify({ epic, checkpoint: { key: 'PROJ-9', status: 'todo' }, remediation: { severity: 'P1', reasons: [], findings: 'F1 and F2', plan } }));
      assert.deepEqual(context.remediation.plan, plan);
      const block = remediationBlock(context, null);
      assert.match(block, /- \[ \] F1: corrected fix\n  - test: corrected red then green\n  - check: `check corrected`/);
      assert.match(block, /- \[ \] F2: fix both\n  - test: red both then green\n  - check: `check both`/);
      assert.equal(block.match(/- \[ \] F\d+:/g).length, 2);
    }
  });

  test('parseUnitContext keeps remediation.plan and drops what is not a row', () => {
    const parsed = parseUnitContext(JSON.stringify({ remediation: { severity: 'P1', plan: [...rows(1), { finding: 'F2' }, 'x', null, { finding: 'F3', fix: 'f', test: 't', check: 'c', extra: 1 }] } }));
    assert.deepEqual(parsed.remediation.plan.map((r) => r.finding), ['F1', 'F3']);
    assert.deepEqual(parsed.remediation.plan[1], { finding: 'F3', fix: 'f', test: 't', check: 'c' });
    assert.deepEqual(parseUnitContext(JSON.stringify({ remediation: { severity: 'P1' } })).remediation.plan, []);
  });
});
