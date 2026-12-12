import assert from 'node:assert/strict';
import test from 'node:test';
import { pickFor } from '../scripts/lib/launch-pick.mjs';

const A = 'PX-1', B = 'PX-2';
const config = { pickRun: { command: 'pick', releaseCommand: 'release', readinessCommand: 'readiness' } };
function board({ group = false } = {}) {
  const settings = group ? { ...config, contextEconomy: { authorWindow: { handoffCommand: 'group' } } } : config;
  const ready = new Map([[A, false], [B, true]]);
  const calls = [];
  const deps = {
    claimOf: () => A, liveClaims: () => [A], yieldClaim: () => true, log() {},
    async runLiaison(command, env) {
      calls.push([command, env.AUTOLOOP_CARD]);
      const key = env.AUTOLOOP_CARD;
      if (command === 'readiness') return { stdout: JSON.stringify({ ready: ready.get(key), phase: 'action' }) };
      if (command === 'pick') return { stdout: JSON.stringify({ key: key || B, role: 'builder', model: 'sonnet', effort: 'high' }) };
      return { stdout: '' };
    },
  };
  const pick = (cards, slot = { n: 1 }, phases) => pickFor({ config: settings }, deps, slot, {
    base: { AUTOLOOP_MACHINE: 'host-1', AUTOLOOP_PHASES: phases?.join(',') }, handedOut: [], stalls: {}, now: 1, cards,
  });
  return { ready, calls, deps, pick };
}

test('a held external wait yields to eligible work and recovers on the next observation', async () => {
  const { pick, calls, ready } = board();
  const other = await pick([A, B]);
  assert.equal(other.picked?.card, B);
  assert.equal(other.claimed, null);
  assert.ok(calls.some(([command, key]) => command.startsWith('release') && key === A));
  ready.set(B, false);
  assert.equal((await pick([A, B])).parked, true);
  ready.set(A, true);
  assert.equal((await pick([A, B])).picked?.card, A);
});

test('a bounded run leaves another slot claim alone and never acquires work outside its list', async () => {
  const { pick, calls, deps } = board();
  deps.claimOf = () => 'PX-9';
  assert.equal((await pick([A, B])).parked, true);
  assert.deepEqual(calls, []);
});

test('unknown readiness never launches a model or shelves the current work', async () => {
  const { pick, deps } = board();
  deps.runLiaison = async () => ({ error: 'unavailable' });
  deps.yieldClaim = () => assert.fail('an unknown state is not a handoff');
  assert.equal((await pick([A, B])).parked, true);
});

test('a bounded pick releases an unsupported lease once and keeps the local claim', async () => {
  const { pick, deps, ready, calls } = board();
  ready.set(A, true);
  const original = deps.runLiaison;
  deps.runLiaison = async (command, env) => command === 'pick'
    ? { stdout: JSON.stringify({ key: A, model: 'gpt-test', effort: 'high', provider: 'codex' }) }
    : original(command, env);
  const result = await pick([A]);
  assert.equal(result.parked, true);
  assert.equal(result.claimed, A);
  assert.deepEqual(calls.filter(([command]) => command.startsWith('release')), [[`release ${A}`, A]]);
});

test('grouped readiness defers to the configured predicate on positive or old-server answers', async () => {
  const { pick, calls, deps, ready } = board({ group: true });
  const held = { key: A, version: 1, status: 'todo', phase: 'action', executor: 'ai',
    blocked: false, capabilityBlocked: false, openRequests: [], humanEditPending: false };
  const run = deps.runLiaison;
  let group = { view: 'handoff', items: [held] };
  deps.runLiaison = async (command, env) => {
    if (command === 'group') return { stdout: JSON.stringify(group) };
    return run(command, env);
  };
  assert.equal((await pick([A])).parked, true);
  assert.deepEqual(calls.splice(0), [['readiness', A]]);
  group.items = [{ ...held, blocked: true }];
  ready.set(A, true);
  assert.equal((await pick([A])).parked, true);
  assert.deepEqual(calls, []);
  group = { view: 'progress', items: [held] };
  assert.equal((await pick([A])).picked?.card, A);
  assert.deepEqual(calls.splice(0), [['readiness', A], ['pick', A]]);
  group = { view: 'handoff', items: [{ ...held, status: 'doing', blocked: true, runConfigAuthority: 'next-run' }] };
  deps.runLiaison = async (command, env) => command === 'readiness'
    ? { stdout: JSON.stringify({ key: A, ready: true, phase: 'review' }) }
    : command === 'group' ? { stdout: JSON.stringify(group) } : run(command, env);
  assert.equal((await pick([A], { n: 1 }, ['review'])).picked?.card, A);
  group.items[0].capabilityBlocked = true;
  assert.equal((await pick([A], { n: 1 }, ['review'])).parked, true);
});

test('an unbounded pick honors a scheduler-approved sweep without an extra readiness command', async () => {
  const settings = { pickRun: { command: 'pick' }, contextEconomy: { authorWindow: { handoffCommand: 'group' } } };
  const row = { key: A, version: 1, status: 'doing', executor: 'ai', blocked: true, capabilityBlocked: false,
    openRequests: [], humanEditPending: false, runConfigAuthority: 'next-run' };
  const calls = [];
  const deps = { log() {}, async runLiaison(command) {
    calls.push(command);
    if (command === 'group') return { stdout: JSON.stringify({ view: 'handoff', items: [row] }) };
    assert.equal(command, 'pick');
    return { stdout: JSON.stringify({ key: A, role: 'reviewer', model: 'sonnet', effort: 'high' }) };
  } };
  const result = await pickFor({ config: settings }, deps, { n: 1 }, {
    base: { AUTOLOOP_MACHINE: 'host-1', AUTOLOOP_PHASES: 'review' }, handedOut: [], stalls: {}, now: 1,
  });
  assert.equal(result.picked?.card, A);
  assert.deepEqual(calls, ['pick', 'group']);
});

test('an in-flight review is picked under its lease with or without a group command', async () => {
  const key = 'PX-8@review';
  for (const handoffCommand of [undefined, 'group']) {
    const calls = [];
    const settings = { ...config, contextEconomy: { authorWindow: { handoffCommand } } };
    const deps = { log() {}, async runLiaison(command, env) {
      calls.push(command);
      if (command === 'readiness') {
        assert.equal(env.AUTOLOOP_CARD, key);
        return { stdout: JSON.stringify({ key, ready: true, phase: 'review', status: 'review' }) };
      }
      if (command === 'pick') return { stdout: JSON.stringify({ key, model: 'sonnet', effort: 'high', role: 'reviewer' }) };
      assert.fail(`unexpected command ${command}`);
    } };
    const result = await pickFor({ config: settings }, deps, { n: 1 }, {
      base: { AUTOLOOP_MACHINE: 'host-1', AUTOLOOP_PHASES: 'review' }, handedOut: [], stalls: {}, now: 1,
    });
    assert.equal(result.picked?.card, key);
    assert.deepEqual(calls, ['pick', 'readiness']);
  }
});
