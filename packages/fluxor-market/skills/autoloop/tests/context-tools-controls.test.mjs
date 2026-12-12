// Per-process controls for how much skill description a client puts in the prompt: exact, reversible, never disabling.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { applyControl, clientControls, verifyAgainstHelp } from '../scripts/lib/context-tools-controls.mjs';

describe('control specs', () => {
  for (const client of ['claude', 'codex']) {
    test(`${client}: every control is per process, reversible and says whether it was verified`, () => {
      const c = clientControls(client, { budget: 4000 });
      assert.ok(c.controls.length >= 1);
      for (const x of c.controls) {
        assert.ok(['verified', 'documented', 'unverified'].includes(x.status), x.id);
        assert.equal(x.scope, 'process');
        assert.ok(x.reverse, `${x.id} has a way back`);
        assert.ok(x.verifyWith.length >= 1, `${x.id} says how to confirm it`);
      }
      assert.ok(c.fallback.description.length > 10);
    });
    test(`${client}: no control disables skills or tools`, () => {
      const flat = JSON.stringify(clientControls(client, { budget: 4000 }).controls.map((x) => [x.env, x.args, x.config]));
      assert.doesNotMatch(flat, /disable-slash-commands|enabled\s*=\s*false|"off"|disallowedTools|--tools/);
    });
  }
  test('an unknown client is an error', () => {
    assert.throws(() => clientControls('gemini'), /client/);
  });
  test('the budget must be a positive integer', () => {
    assert.throws(() => clientControls('claude', { budget: 0 }), /budget/);
    assert.throws(() => clientControls('claude', { budget: 'a' }), /budget/);
  });
});

describe('applyControl', () => {
  test('returns env and args to add to a launch without touching the input, and the exact undo', () => {
    const base = { env: { PATH: '/bin' }, args: ['--x'] };
    const r = applyControl('claude', { budget: 3000 }, base);
    assert.deepEqual(base, { env: { PATH: '/bin' }, args: ['--x'] });
    assert.equal(r.env.PATH, '/bin');
    assert.ok(Object.keys(r.env).length + r.args.length > 2);
    assert.ok(r.undo.unsetEnv.every((k) => k in r.env));
  });
  test('unverified controls are applied only on request; the safe fallback adds nothing', () => {
    const base = { env: {}, args: [] };
    const safe = applyControl('codex', { budget: 3000, mode: 'fallback' }, base);
    assert.deepEqual(safe.env, {});
    assert.deepEqual(safe.args, []);
    assert.equal(safe.applied.length, 0);
  });
});

describe('codex controls', () => {
  test('omit descriptions and cap the skills tokens are exact per-process args, combinable, and never disable a skill', () => {
    const one = applyControl('codex', { budget: 800 });
    assert.deepEqual(one.args, ['--enable', 'omit_skill_descriptions']);
    const all = applyControl('codex', { budget: 800, mode: 'all' }, { env: {}, args: ['-c', 'x=1'] });
    assert.deepEqual(all.args, ['-c', 'x=1', '--enable', 'omit_skill_descriptions', '-c', 'skills.max_context_tokens=200']);
    assert.deepEqual(all.undo.removeArgs, ['--enable', 'omit_skill_descriptions', '-c', 'skills.max_context_tokens=200']);
    assert.deepEqual(clientControls('codex', { budget: 800 }).controls.map((c) => c.status), ['documented', 'documented']);
  });
});

describe('verifyAgainstHelp', () => {
  test('confirms a flag that the client help text lists, and rejects one it does not', () => {
    const help = 'Options:\n  --settings <file-or-json>  Load settings\n  --model <m>\n';
    assert.equal(verifyAgainstHelp(help, ['--settings']).every((r) => r.found), true);
    assert.equal(verifyAgainstHelp(help, ['--skill-budget'])[0].found, false);
  });
});
