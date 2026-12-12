// The caller owns the source, acceptance checks and actual write. A proposal can supply only replacements.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { editProposal } from '../scripts/lib/edit-proposal.mjs';

const snapshot = {
  target: 'app.ts', source: 'a = 1\r\nb = 2\r\n',
  guidance: 'Keep my custom role and its required checks.', task: 'Swap values.', reference: 'Guard: preserve CRLF.',
};
const edits = [{ before: 'a = 1', after: 'a = 2' }, { before: 'b = 2', after: 'b = 1' }];
const request = () => ({ ...snapshot, digest: editProposal('prepare', snapshot).digest, proposal: { edits } });

test('prepare and check use the worker CLI without starting a model or writing to the target', () => {
  const cmd = fileURLToPath(new URL('../scripts/worker-context.mjs', import.meta.url));
  const run = (mode, input) => {
    const result = spawnSync(process.execPath, [cmd, 'proposal', mode], { input: JSON.stringify(input), encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(result.stdout);
  };
  const { prompt, digest } = run('prepare', snapshot);
  for (const value of Object.values(snapshot)) assert.ok(prompt.includes(value));
  const candidate = run('check', { ...snapshot, digest, proposal: { edits: edits.slice().reverse() } });
  assert.equal(candidate.content, 'a = 2\r\nb = 1\r\n');
  assert.equal(candidate.digest, digest);
  assert.equal(candidate.status, 'unverified');
});

test('rejects stale input, including a changed role or prior evidence even when all anchors still match', () => {
  for (const key of Object.keys(snapshot)) {
    assert.throws(() => editProposal('check', { ...request(), [key]: snapshot[key] + ' changed' }), /stale/);
  }
  assert.throws(() => editProposal('check', { ...request(), digest: undefined }), /stale/);
});

test('a candidate is all or nothing, literal, unique on the original and bounded', () => {
  const check = proposal => editProposal('check', { ...request(), proposal });
  for (const proposal of [
    null, { edits: [] }, { edits, target: 'elsewhere' }, { edits: [edits[0], edits[0]] },
    { edits: [{ before: '=', after: '?' }] }, { edits: [edits[0], { before: 'a = 2', after: 'x' }] },
    { edits: [{ ...edits[0], path: 'elsewhere' }] }, { edits: [{ before: '', after: 'x' }] },
    { edits: [edits[1], { before: '2', after: '3' }] }, { edits: Array(19).fill(edits[0]) },
    { edits: [{ before: 'a', after: 'a' }] }, { edits: [{ before: 'a', after: '\0' }] },
    { edits: [{ before: 'a', after: 'x'.repeat(131073) }] },
  ]) assert.throws(() => check(proposal));
  const repeated = { ...snapshot, source: 'aaa' };
  const { digest } = editProposal('prepare', repeated);
  assert.throws(() => editProposal('check', { ...repeated, digest, proposal: { edits: [{ before: 'aa', after: 'b' }] } }));
  assert.equal(check({ edits: [{ before: '1', after: '$&' }] }).content, 'a = $&\r\nb = 2\r\n');
});

test('the controller can protect a stable integration point without freezing its arguments', () => {
  const input = { ...snapshot, source: '<Picker options={a} />', preserve: ['<Picker '] };
  const { prompt, digest } = editProposal('prepare', input);
  assert.match(prompt, /Keep.*<Picker/);
  const check = (before, after) => editProposal('check', { ...input, digest, proposal: { edits: [{ before, after }] } });
  assert.equal(check('{a}', '{b}').content, '<Picker options={b} />');
  assert.throws(() => check('Picker', 'Select'), /preserve/);
  assert.throws(() => check('/>', '/><Picker />'), /preserve/);
  assert.throws(() => editProposal('check', { ...input, digest, preserve: [], proposal: { edits } }), /stale/);
  for (const preserve of ['<Picker', [''], ['<Missing'], ['<Picker', '<Picker'], Array(33).fill('a')])
    assert.throws(() => editProposal('prepare', { ...input, preserve }));
});
