// Local overrides: what this machine can run, a manifest cached by two hashes, and the override applied to a run.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { applyOverrides, discover, inventoryHash, runsHere } from '../scripts/lib/routing-overrides.mjs';
import { parseRun } from '../scripts/lib/pick-run.mjs';

const routedRun = { model: 'gpt-5-codex', effort: 'high', provider: 'codex', routing: { profileVersion: 'eco@1.2.0', matrixHash: 'sha256:m', cell: 'core-implementer::*', targetModel: 'gpt-5-codex', fallbacks: [] } };

describe('inventory discovery', () => {
  test('launchable providers, providers with a key present (by name), and the local runtimes that answer', async () => {
    const fetchImpl = async (url) => {
      if (url.includes('11434/api/tags')) return { ok: true, json: async () => ({ models: [{ name: 'qwen2.5-coder:7b' }, { name: 'bad id with spaces' }] }) };
      throw new Error('not running');
    };
    const inv = await discover({ config: { launchableProviders: ['claude-code'] }, env: { OPENAI_API_KEY: 'sk-secret' }, fetchImpl });
    assert.deepEqual(inv.providers, ['claude-code', 'codex']);
    assert.deepEqual(inv.local.map((m) => [m.id, m.runtime]), [['qwen2.5-coder:7b', 'ollama']]);
    assert.ok(!JSON.stringify(inv).includes('sk-secret'), 'a key value never enters the inventory');
  });

  test('the measured speed comes from Ollama on this machine when measuring is on', async () => {
    const fetchImpl = async (url) => (url.includes('/api/tags')
      ? { ok: true, json: async () => ({ models: [{ name: 'm' }] }) }
      : url.includes('/api/generate') ? { ok: true, json: async () => ({ eval_count: 64, eval_duration: 2e9, prompt_eval_duration: 3e8 }) } : (() => { throw new Error('no'); })());
    const inv = await discover({ fetchImpl, measure: true });
    assert.equal(inv.local[0].tps, 32);
    assert.equal(inv.local[0].ttftMs, 300);
  });
});

describe('the overrides cache and the applied override', () => {
  const inventory = { providers: ['claude-code'], local: [{ id: 'qwen', runtime: 'ollama', tps: 30, ttftMs: 400 }] };

  test('the inventory hash ignores order and noise, and changes with a provider or a real speed change', () => {
    const same = { providers: ['claude-code'], local: [{ id: 'qwen', runtime: 'ollama', tps: 30.4, ttftMs: 410 }] };
    assert.equal(inventoryHash(inventory), inventoryHash(same));
    assert.notEqual(inventoryHash(inventory), inventoryHash({ ...inventory, providers: ['claude-code', 'codex'] }));
    assert.notEqual(inventoryHash(inventory), inventoryHash({ ...inventory, local: [{ ...inventory.local[0], tps: 60 }] }));
  });

  test('a run whose provider runs here is untouched and asks nothing', async () => {
    let asked = 0;
    const run = { ...routedRun, provider: 'claude-code', model: 'claude-sonnet-5-5' };
    assert.equal(runsHere(run, inventory), true);
    assert.deepEqual(await applyOverrides(run, { inventory, cache: null, saveCache: () => {}, fetchOverrides: async () => { asked++; } }), run);
    assert.equal(asked, 0);
  });

  test('a run routed elsewhere takes the manifest override, asked once per (matrix, inventory) pair', async () => {
    let asked = 0;
    let cache = null;
    const deps = {
      inventory,
      get cache() { return cache; },
      saveCache: (c) => { cache = c; },
      fetchOverrides: async () => { asked++; return { cells: { 'core-implementer::*': { executed: 'qwen', degradedQuality: true } } }; },
    };
    const first = await applyOverrides(routedRun, deps);
    const second = await applyOverrides(routedRun, deps);
    assert.deepEqual([first.model, first.provider, first.override, first.degradedQuality], ['qwen', 'local', true, true]);
    assert.equal(first.routing.targetModel, 'gpt-5-codex', 'the trace keeps the lockfile target');
    assert.deepEqual(second, first);
    assert.equal(asked, 1, 'the cache answers the second time');
    await applyOverrides({ ...routedRun, routing: { ...routedRun.routing, matrixHash: 'sha256:new' } }, deps);
    assert.equal(asked, 2, 'a new lockfile invalidates the cache');
  });

  test('a blocked cell is reported, never launched on a guess', async () => {
    const out = await applyOverrides(routedRun, { inventory, cache: null, saveCache: () => {}, fetchOverrides: async () => ({ cells: { 'core-implementer::*': { blockedBecause: 'configure codex' } } }) });
    assert.equal(out.blocked, 'configure codex');
  });

  test('the supervisor step overrides a routed run for this machine, caches it, and drops a blocked one', async () => {
    const { overrideForMachine } = await import('../scripts/lib/routing-overrides.mjs');
    const files = new Map();
    const asked = [];
    const deps = {
      discoverInventory: async () => inventory,
      readJson: (p) => files.get(p) ?? null,
      writeJson: (p, v) => files.set(p, v),
      runLiaison: async (command, env) => {
        asked.push([command, JSON.parse(env.AUTOLOOP_INVENTORY).providers]);
        return { stdout: JSON.stringify({ cells: { 'core-implementer::*': { executed: 'qwen' } } }) };
      },
      log: () => {},
    };
    const ctx = { fs: (p) => p, stateDir: '/state', config: { routingOverrides: { command: 'overrides' } } };
    const out = await overrideForMachine(ctx, deps, routedRun);
    assert.deepEqual([out.model, out.override], ['qwen', true]);
    assert.deepEqual(asked, [['overrides', ['claude-code']]]);
    assert.ok(files.has('/state/routing-overrides.json'));
    assert.equal(await overrideForMachine({ ...ctx, config: {} }, deps, routedRun), routedRun, 'off without a command');
    const blocking = { ...deps, readJson: () => null, runLiaison: async () => ({ stdout: '{"cells":{"core-implementer::*":{"blockedBecause":"no"}}}' }) };
    assert.equal(await overrideForMachine(ctx, blocking, routedRun), null);
  });

  test('parseRun keeps the routing fields whole or not at all', () => {
    assert.deepEqual(parseRun(JSON.stringify(routedRun)).routing, routedRun.routing);
    assert.equal(parseRun(JSON.stringify({ ...routedRun, routing: { cell: 'x' } })).routing, undefined);
  });
});
