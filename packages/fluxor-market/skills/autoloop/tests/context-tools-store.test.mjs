// The worker's receipts: an original archived once, outside the checkout, addressed by its content; focused views, ranges
// and deltas on top of it; a retention note that never touches the original.
import { mkdtempSync } from '../../../tools/test-fixtures/temp-dir.mjs';
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openStore, slotRoot } from '../scripts/lib/context-tools-store.mjs';

const setup = () => {
  const base = mkdtempSync(join(tmpdir(), 'ctx-store-'));
  const checkout = join(base, 'checkout');
  mkdirSync(checkout, { recursive: true });
  return { base, checkout, store: openStore({ root: join(base, 'state/slot-1'), checkout }) };
};
const node = (code) => [process.execPath, '-e', code];

describe('storage location', () => {
  test('refuses a root inside the checkout', () => {
    const { checkout } = setup();
    assert.throws(() => openStore({ root: join(checkout, '.ctx'), checkout }), /inside the checkout/);
  });
  test('slotRoot is per slot and per checkout, under the state dir', () => {
    const a = slotRoot({ stateDir: '/s', slot: 1, checkout: '/c/a' });
    const b = slotRoot({ stateDir: '/s', slot: 2, checkout: '/c/a' });
    const c = slotRoot({ stateDir: '/s', slot: 1, checkout: '/c/b' });
    assert.ok(a.startsWith('/s/') && new Set([a, b, c]).size === 3);
  });
  test('the root is private to the user', () => {
    const { store } = setup();
    assert.equal(statSync(store.root).mode & 0o077, 0);
  });
});

describe('capture a command', () => {
  test('keeps the true exit code and the failure details of a failing command', () => {
    const { store } = setup();
    const r = store.capture({ argv: node('console.log("start"); console.error("AssertionError: boom at x.test.js:3"); process.exit(3)') });
    assert.equal(r.exitCode, 3);
    assert.equal(r.ok, false);
    assert.match(r.ref, /^sha256:[0-9a-f]{64}$/);
    assert.match(r.failures.join('\n'), /AssertionError: boom/);
    assert.ok(r.view.length < 2000);
  });
  test('a passing command is ok with exit 0 and no failures', () => {
    const { store } = setup();
    const r = store.capture({ argv: node('console.log("all good")') });
    assert.equal(r.exitCode, 0);
    assert.equal(r.ok, true);
    assert.deepEqual(r.failures, []);
  });
  test('a missing executable is reported as a start failure, not exit 0', () => {
    const { store } = setup();
    const r = store.capture({ argv: ['/definitely/not/here'] });
    assert.equal(r.ok, false);
    assert.equal(r.exitCode, null);
    assert.match(r.error, /ENOENT/);
  });
  test('a killed or timed out command says so', () => {
    const { store } = setup();
    const r = store.capture({ argv: node('setTimeout(()=>{}, 5000)'), timeoutMs: 200 });
    assert.equal(r.timedOut, true);
    assert.equal(r.ok, false);
  });
  test('the command is run without a shell, so metacharacters stay arguments', () => {
    const { store } = setup();
    const r = store.capture({ argv: [process.execPath, '-e', 'console.log(process.argv[1])', '$(echo hi); echo pwned'] });
    assert.match(store.read(r.ref, { stream: 'stdout' }).text, /\$\(echo hi\); echo pwned/);
  });
});

describe('capture raw JSON', () => {
  test('archives the exact bytes and reads the exit code and failures out of them', () => {
    const { store } = setup();
    const raw = '{"exitCode": 1,\n "tests":[{"name":"a","status":"pass"},{"name":"b","status":"fail","error":"expected 1 got 2"}]}';
    const r = store.capture({ json: raw, label: 'unit' });
    assert.equal(r.exitCode, 1);
    assert.equal(r.ok, false);
    assert.match(r.failures.join('\n'), /b: expected 1 got 2/);
    assert.equal(store.read(r.ref, { stream: 'original' }).text, raw, 'byte for byte');
  });
  test('JSON that is not JSON is archived as text and flagged, never dropped', () => {
    const { store } = setup();
    const r = store.capture({ json: 'not { json', label: 'x' });
    assert.equal(r.parsed, false);
    assert.equal(store.read(r.ref, { stream: 'original' }).text, 'not { json');
  });
});

describe('reading', () => {
  const lines = Array.from({ length: 50 }, (_, i) => `line ${i + 1}`).join('\\n');
  test('ranges are 1-based and inclusive, with totals, and the full text is available', () => {
    const { store } = setup();
    const r = store.capture({ argv: node(`console.log("${lines}")`) });
    const part = store.read(r.ref, { stream: 'stdout', from: 10, to: 12 });
    assert.equal(part.text, 'line 10\nline 11\nline 12');
    assert.equal(part.total, 50);
    assert.equal(store.read(r.ref, { stream: 'stdout', full: true }).text.split('\n').length, 50);
    assert.equal(store.read(r.ref, { stream: 'stdout', from: 49 }).text, 'line 49\nline 50');
  });
  test('a ref is found by a unique prefix; an unknown or ambiguous one is an error', () => {
    const { store } = setup();
    const r = store.capture({ argv: node('console.log(1)') });
    assert.equal(store.read(r.ref.slice(0, 15), { stream: 'stdout' }).total, 1);
    assert.throws(() => store.read('sha256:00', { stream: 'stdout' }), /unknown receipt/);
    assert.throws(() => store.read('zz', {}), /ref/);
  });
  test('path-like refs cannot escape the store', () => {
    const { store } = setup();
    assert.throws(() => store.read('../../etc/passwd', {}), /ref/);
  });
});

describe('immutability and independent access', () => {
  test('the same content is stored once; the object is read-only; verify detects tampering', () => {
    const { store } = setup();
    const a = store.capture({ json: '{"a":1}', label: 'one' });
    const b = store.capture({ json: '{"a":1}', label: 'two' });
    assert.equal(a.ref, b.ref);
    const file = store.objectPath(a.ref);
    assert.equal(statSync(file).mode & 0o222, 0, 'no write bit');
    assert.equal(store.verify(a.ref).ok, true);
    // simulate corruption by an outside actor
    store.__unsafeOverwriteForTest(a.ref, 'tampered');
    assert.equal(store.verify(a.ref).ok, false);
  });
  test('a receipt is readable by a second process that only knows the root and the ref', async () => {
    const { store, base, checkout } = setup();
    const r = store.capture({ argv: node('console.error("late failure"); process.exit(2)') });
    const { spawnSync } = await import('node:child_process');
    const cli = new URL('../scripts/worker-context.mjs', import.meta.url).pathname;
    const out = spawnSync(process.execPath, [cli, 'read', r.ref, '--stream', 'stderr', '--full'],
      { env: { ...process.env, AUTOLOOP_CONTEXT_DIR: store.root, AUTOLOOP_CHECKOUT: checkout }, cwd: base, encoding: 'utf8' });
    assert.equal(out.status, 0, out.stderr);
    assert.match(out.stdout, /late failure/);
  });
});

describe('versions and deltas', () => {
  test('re-running a label records a new version; the delta shows only what changed', () => {
    const { store } = setup();
    const v1 = store.capture({ argv: node('console.log("a\\nb\\nc"); process.exit(1)'), label: 'suite' });
    const v2 = store.capture({ argv: node('console.log("a\\nB\\nc\\nd")'), label: 'suite' });
    assert.equal(v1.version, 1);
    assert.equal(v2.version, 2);
    const d = store.delta('suite');
    assert.equal(d.from, 1);
    assert.equal(d.to, 2);
    assert.equal(d.exit.from, 1);
    assert.equal(d.exit.to, 0);
    assert.deepEqual(d.removed.stdout, ['b']);
    assert.deepEqual(d.added.stdout, ['B', 'd']);
    assert.equal(d.unchanged.stdout, 2);
  });
  test('identical re-run is reported as unchanged and costs one line', () => {
    const { store } = setup();
    store.capture({ argv: node('console.log("same")'), label: 's' });
    store.capture({ argv: node('console.log("same")'), label: 's' });
    const d = store.delta('s');
    assert.equal(d.changed, false);
    assert.equal(d.added.stdout.length, 0);
  });
  test('a delta needs two versions, and a version must exist', () => {
    const { store } = setup();
    store.capture({ argv: node('1'), label: 'solo' });
    assert.throws(() => store.delta('solo'), /needs two versions/);
    assert.throws(() => store.delta('solo', { from: 1, to: 9 }), /no version 9/);
    assert.throws(() => store.delta('ghost'), /unknown label/);
  });
  test('explicit versions can be compared in any pair', () => {
    const { store } = setup();
    ['one', 'two', 'three'].forEach((t) => store.capture({ argv: node(`console.log("${t}")`), label: 'm' }));
    const d = store.delta('m', { from: 1, to: 3 });
    assert.deepEqual(d.added.stdout, ['three']);
    assert.deepEqual(d.removed.stdout, ['one']);
  });
});

describe('retention note', () => {
  test('a note is kept apart, tells native compaction what to keep, and leaves the original untouched', () => {
    const { store } = setup();
    const r = store.capture({ argv: node('console.error("FAIL x"); process.exit(1)'), label: 'suite' });
    const before = readFileSync(store.objectPath(r.ref));
    const n = store.retain(r.ref, { mode: 'summary', note: 'x fails on empty input; fix in parser' });
    assert.equal(n.mode, 'summary');
    assert.match(n.compactHint, /x fails on empty input/);
    assert.ok(n.compactHint.includes(r.ref.slice(0, 19)), 'the hint carries the ref to re-read the original');
    assert.deepEqual(readFileSync(store.objectPath(r.ref)), before);
    assert.equal(store.verify(r.ref).ok, true);
    assert.equal(store.notes(r.ref).at(-1).note, 'x fails on empty input; fix in parser');
  });
  test('modes are pin, summary and drop; anything else is refused', () => {
    const { store } = setup();
    const r = store.capture({ json: '{"exitCode":0}', label: 'k' });
    for (const mode of ['pin', 'summary', 'drop']) assert.equal(store.retain(r.ref, { mode, note: 'n' }).mode, mode);
    assert.throws(() => store.retain(r.ref, { mode: 'delete' }), /mode/);
  });
  test('nothing in the store is ever deleted by a drop', () => {
    const { store } = setup();
    const r = store.capture({ json: '{"exitCode":0}', label: 'k' });
    store.retain(r.ref, { mode: 'drop' });
    assert.ok(existsSync(store.objectPath(r.ref)));
    assert.ok(readdirSync(store.root).length > 0);
  });
});
