// Receipts keep the whole truth: every failure line (with nested, multiline expected/actual), output of any size, the
// true exit status, masked secrets in the view only, and a retention note that can never destroy the evidence.
import { mkdtempSync } from '../../../tools/test-fixtures/temp-dir.mjs';
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openStore } from '../scripts/lib/context-tools-store.mjs';

const setup = () => {
  const base = mkdtempSync(join(tmpdir(), 'ctx-receipts-'));
  const checkout = join(base, 'checkout');
  mkdirSync(checkout, { recursive: true });
  return { store: openStore({ root: join(base, 'state/slot-1'), checkout }) };
};
const node = (code) => [process.execPath, '-e', code];

const MANY = `
const out = ['TAP version 13'];
for (let i = 1; i <= 60; i++) out.push('not ok ' + i + ' - case ' + i, '  ---', '  error: boom ' + i, '  expected: |-', '    line a ' + i, '    line b', '  actual:', '    nested:', '      deeper: ' + i, '  ...');
console.log(out.join('\\n'));
process.exit(1);`;

describe('receipts keep the whole truth', () => {
  test('every failure line is kept, with multiline and deeply nested expected/actual, while the view stays short', () => {
    const { store } = setup();
    const r = store.capture({ argv: node(MANY), label: 'many' });
    const all = store.read(r.ref, { stream: 'failures', full: true }).text;
    for (const i of [1, 30, 60]) {
      assert.match(all, new RegExp(`not ok ${i} - case ${i}`));
      assert.match(all, new RegExp(`deeper: ${i}\\b`));
    }
    assert.match(all, /expected: \|-\n\s+line a 1\n\s+line b/);
    assert.equal(r.failures.filter((l) => /^not ok/.test(l)).length, 60);
    assert.ok(r.view.split('\n').length < 60, 'the focused view is bounded');
    assert.match(r.view, /more failure lines/);
    assert.match(r.view, /--stream failures/);
  });

  test('a run that prints a failure but exits 0 is not reported ok', () => {
    const { store } = setup();
    const r = store.capture({ argv: node('console.log("not ok 1 - sneaky")'), label: 'zero' });
    assert.equal(r.exitCode, 0);
    assert.equal(r.ok, false);
  });

  test('output far past a pipe buffer is archived whole and readable', () => {
    const { store } = setup();
    const r = store.capture({ argv: node('const l = "x".repeat(99) + "\\n"; for (let i = 0; i < 300000; i++) process.stdout.write(l); console.error("FAIL: tail"); process.exit(3)'), label: 'huge' });
    assert.equal(r.exitCode, 3);
    assert.equal(r.error, null);
    assert.equal(store.read(r.ref, { stream: 'stdout', from: 300000, to: 300000 }).text, 'x'.repeat(99));
    assert.equal(store.read(r.ref, { stream: 'stdout', full: true }).total, 300000);
    assert.match(r.view, /FAIL: tail/);
    assert.equal(store.verify(r.ref).ok, true);
  });

  test('a signal-killed command is not ok and says which signal', () => {
    const { store } = setup();
    const r = store.capture({ argv: node('process.kill(process.pid, "SIGTERM")'), label: 'sig' });
    assert.equal(r.ok, false);
    assert.match(r.view, /SIGTERM/);
  });

  test('the view masks secrets; the archived original is untouched', () => {
    const { store } = setup();
    const r = store.capture({ argv: node('console.error("FAIL: auth token=abcd1234secret key sk-abcdefghijklmnopqrstuvwx"); process.exit(1)'), label: 'sec' });
    assert.doesNotMatch(r.view, /abcd1234secret|sk-abcdefghijkl/);
    assert.match(r.view, /\[redacted\]/);
    assert.match(store.read(r.ref, { stream: 'stderr' }).text, /abcd1234secret/);
  });

  test('retain drop never destroys the evidence, and refuses a receipt that does not exist', () => {
    const { store } = setup();
    const r = store.capture({ argv: node('console.error("FAIL: keep me"); process.exit(1)'), label: 'drop' });
    const before = readFileSync(store.objectPath(r.ref));
    const d = store.retain(r.ref, { mode: 'drop', note: 'noise' });
    assert.match(d.compactHint, /original stays archived/);
    assert.ok(readFileSync(store.objectPath(r.ref)).equals(before));
    assert.match(store.read(r.ref, { stream: 'stderr' }).text, /keep me/);
    assert.equal(store.verify(r.ref).ok, true);
    assert.throws(() => store.retain(`sha256:${'a'.repeat(64)}`, { mode: 'drop' }), /unknown receipt/);
  });
});

describe('test runner diagnostics', () => {
  const clean = [
    '[INFO] Tests run: 6, Failures: 0, Errors: 0, Skipped: 0, Time elapsed: 0.051 s -- in app.FailureTest',
    '[INFO] Tests run: 6, Failures: 0, Errors: 0, Skipped: 0',
    '\x1b[32m✔ shows a failed action after an error (3.4ms)\x1b[0m',
    '  ✓ 23 [chromium] › login.spec.ts:1:2 › keeps the error visible (1.3s)',
    'ℹ fail 0',
    '# fail 0',
    'run one               GREEN  {approvals=2, failures avoided=4, ticks=2}',
  ].join('\n');

  test('passing tests can name failures and report zero counts without burying evidence', () => {
    const { store } = setup();
    const r = store.capture({ argv: node('console.log(' + JSON.stringify(clean) + ')'), label: 'checks' });
    assert.equal(r.ok, true);
    assert.deepEqual(r.failures, []);
    assert.equal(store.read(r.ref, { stream: 'stdout', full: true }).text, clean);
  });

  test('lint warnings stay visible with their severity and masked secrets', () => {
    const { store } = setup();
    const win = '  7:82  warning  Error: stale state token=private-key-value\n✖ 1 problem (0 errors, 1 warning)';
    const r = store.capture({ argv: node('console.log(' + JSON.stringify(win) + ')'), label: 'lint' });
    assert.equal(r.ok, true);
    assert.match(r.view, /warning.*stale state/);
    assert.doesNotMatch(r.view, /private-key-value/);
  });

  test('an exit of zero or a later passing summary cannot hide a real diagnostic', () => {
    const { store } = setup();
    const bad = ['[INFO] Tests run: 6, Failures: 0, Errors: 1, Skipped: 0', 'ℹ fail 2',
      'ℹ cancelled 1', 'run two               RED    {ticks=2}', 'FAIL: x  GREEN  {ticks=1}',
      'run three  GREEN  {failures=1}', 'run four  GREEN  {errors=1}', '✖ 1 problem (1 error, 0 warnings)', 'FAIL: x', 'not ok 3 - broken', 'ℹ fail 0 ERROR: broken',
      '✓ still an error', '✘ 1 [chromium] › page.spec.ts:3 › broken (1s)'];
    const r = store.capture({ argv: node('console.error(' + JSON.stringify(bad.join('\n')) +
      '); console.log(' + JSON.stringify(clean) + ')'), label: 'mixed' });
    assert.equal(r.ok, false);
    assert.deepEqual(r.failures, bad);
  });
});
