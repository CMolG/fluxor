import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { mkdtempSync } from '../../../tools/test-fixtures/temp-dir.mjs';
import { authorNext } from '../scripts/lib/author-handoff.mjs';
import { decideAuthorHandoff, selectAuthorWindow } from '../scripts/lib/author-window.mjs';
import { promptFor } from '../scripts/lib/launch-prompt.mjs';
import { claimFirst, handOver } from '../scripts/lib/claims.mjs';
import { handoffQuery, handoffRows } from '../scripts/lib/handoff-board.mjs';
import { transition } from '../scripts/lib/slot-decisions.mjs';
import { world } from './sim/child-world.mjs';

const key = 'PX-1';
const template = readFileSync(new URL('../prompt.md', import.meta.url), 'utf8');
const policy = { fromModel: 'gpt-6.2-astra', model: 'gpt-6.1-sol', handoffCommand: 'group' };
const planner = { role: 'planner', provider: 'codex', model: policy.fromModel, effort: 'high', toolTier: 'write' };
const builder = { ...planner, role: 'builder', model: policy.model };
const unit = { checkpoint: { key, status: 'refine', version: 3, priorFailures: 0 } };
const board = { key, version: 3, status: 'refine', phase: 'refine', executor: 'ai', blocked: false,
  capabilityBlocked: false, openRequests: [], humanEditPending: false, workflowReady: true,
  runConfigAuthority: 'card', eligibleRoles: ['planner'], runConfig: planner, runConfigs: { planner } };
const todo = { ...board, version: 5, phase: 'action', status: 'todo', eligibleRoles: ['builder'],
  runConfig: builder, runConfigs: { builder }, mods: { builder: ['fast-tests'] } };
const binding = { key, expectedVersion: 5, model: policy.model, effort: 'high', tier: 'write' };

test('only an unpinned, clean refine can join a lane that also builds', () => {
  const slot = { card: key, run: planner };
  const choose = (s = slot, u = unit, row = board, phases = ['refine', 'todo']) => selectAuthorWindow(policy, s, u, phases, row);
  assert.equal(choose().model, policy.model);
  for (const change of [{ status: 'review' }, { version: 2 }, { workflowReady: false }, { runConfigAuthority: 'next-run' },
    { eligibleRoles: [] }, { humanEditPending: true }, { openRequests: [{ id: 'help' }] }, { capabilityBlocked: true }]) {
    assert.equal(choose(slot, unit, { ...board, ...change }), null);
  }
  for (const change of [{ light: true }, { keepRun: true }, { run: { ...planner, routing: {} } }])
    assert.equal(choose({ ...slot, ...change }), null);
  assert.equal(choose(slot, { ...unit, siblings: ['PX-2'] }), null);
  assert.equal(choose(slot, { checkpoint: { ...unit.checkpoint, priorFailures: 1 } }), null);
  assert.equal(choose(slot, unit, board, ['review', 'refine']), null);
});

test('a build requires the current version, writable tools, available role and a compatible run', () => {
  assert.deepEqual(decideAuthorHandoff(todo, binding), { decision: 'build', key, version: 5, role: 'builder', mods: ['fast-tests'] });
  for (const change of [{ status: 'review' }, { version: 6 }, { runConfigs: {} }, { workflowReady: false },
    { openRequests: [{ id: 'help' }] }, { runConfigAuthority: 'next-run' },
    { runConfig: { ...builder, effort: 'max' } }, { runConfig: { ...builder, provider: 'local' } },
    { runConfig: { ...builder, toolTier: 'comment' } }])
    assert.equal(decideAuthorHandoff({ ...todo, ...change }, { ...binding, tier: undefined }).decision, 'handoff');
});

test('an undeclared tier is accepted only when both answers omit it and Codex is explicit', () => {
  const aggregate = { ...builder, toolTier: null };
  const cell = { ...aggregate };
  delete cell.toolTier;
  const row = { ...todo, runConfig: aggregate, runConfigs: { builder: cell } };
  assert.equal(decideAuthorHandoff(row, { ...binding, tier: undefined }).decision, 'build');
  cell.provider = null;
  assert.equal(decideAuthorHandoff(row, { ...binding, tier: undefined }).decision, 'handoff');
});

test('the supervisor shares one bounded read, loads each unit once and launches a fresh independent reviewer', async () => {
  const w = world(2, { template });
  const reviewer = { ...builder, role: 'reviewer' };
  const rows = [board, { ...board, key: 'PX-2', phase: 'review', status: 'review', eligibleRoles: ['reviewer'], runConfig: reviewer }];
  const calls = [], launches = [];
  w.ctx.config = { ...w.ctx.config, contextEconomy: { authorWindow: policy }, promptBlocks: true, unitContext: { command: 'unit' },
    pickRun: { command: 'pick', readinessCommand: 'legacy' }, launchableProviders: ['codex'] };
  w.state.cards = rows.map(r => r.key);
  w.state.lanes = [{ name: 'build', slots: 1, phases: ['refine', 'todo'] }, { name: 'review', slots: 1, phases: ['review'] }];
  w.deps.runLiaison = async (command, env) => {
    calls.push([command, env.AUTOLOOP_CARD, env.AUTOLOOP_CARDS]);
    if (command === 'group') return { stdout: JSON.stringify({ view: 'handoff', items: rows, nextCursor: null }) };
    const row = rows.find(r => r.key === env.AUTOLOOP_CARD);
    if (command === 'legacy') return { stdout: JSON.stringify({ key: row.key, status: row.status, ready: true }) };
    if (command === 'pick') return { stdout: JSON.stringify({ key: row.key, ...row.runConfig }) };
    if (command === 'unit') return { stdout: JSON.stringify({ checkpoint: { ...unit.checkpoint, key: row.key, status: row.status } }) };
    throw new Error('Unexpected liaison ' + command);
  };
  w.deps.workerContext = async (_ctx, slot) => ({ env: { AUTOLOOP_CONTEXT_DIR: join(w.dir, 'notes-' + slot.n) }, args: [], catalog: '' });
  w.deps.launch = async (slot, prompt, env) => {
    launches.push({ run: slot.run, prompt: prompt.user, protocol: prompt.system, env });
    return { id: 'fixture-' + slot.n };
  };
  await w.step();
  assert.deepEqual(calls.filter(([cmd]) => cmd === 'group'), [['group', undefined, 'PX-1,PX-2']]);
  assert.deepEqual(calls.filter(([cmd]) => cmd === 'unit').map(c => c[1]), ['PX-1', 'PX-2']);
  assert.equal(launches.length, 2);
  assert.equal(launches[0].env.AUTOLOOP_AUTHOR_WINDOW, key);
  assert.equal(launches[0].run.model, policy.model);
  assert.match(launches[0].prompt, /author-next PX-1/);
  assert.match(launches[0].protocol, /runConfigs\[<role>\]/);
  assert.match(launches[0].protocol, /mods\[<role>\]/);
  assert.match(launches[0].protocol, /cards.setWorkflow/);
  assert.match(launches[0].protocol, /Author: your branch/);
  assert.equal(launches[1].env.AUTOLOOP_AUTHOR_WINDOW, undefined);
  assert.match(launches[1].prompt, /Review independently/);
  assert.notEqual(launches[0].env.AUTOLOOP_SESSION_ID, launches[1].env.AUTOLOOP_SESSION_ID);
});

for (const [label, controls, row, phases] of [
  ['context economy alone', true, null, ['refine', 'todo']],
  ['old server', { authorWindow: policy }, null, ['refine', 'todo']],
  ['a missing workflow', { authorWindow: policy }, { ...board, workflowReady: false, runConfigAuthority: 'next-run' }, ['refine', 'todo']],
  ['a Refine-only lane', { authorWindow: policy }, board, ['refine']],
  ['a read-only exact role under a writable aggregate', { authorWindow: policy }, { ...board,
    eligibleRoles: ['planner', 'builder'], runConfigs: { planner: { ...planner, toolTier: 'read' }, builder } }, ['refine', 'todo']],
]) {
  test(`an ordinary Refine launch preserves the planning contract with ${label}`, async () => {
    const w = world(1, { template });
    const launches = [];
    w.ctx.config = { ...w.ctx.config, contextEconomy: controls, unitContext: { command: 'unit' },
      pickRun: { command: 'pick', readinessCommand: 'ready' }, launchableProviders: ['codex'] };
    w.state.cards = [key];
    w.state.lanes = [{ name: 'work', slots: 1, phases }];
    w.deps.runLiaison = async (command) => ({ stdout: JSON.stringify({
      ready: { key, ready: true, status: 'refine' },
      group: row ? { view: 'handoff', items: [row] } : { items: [] },
      pick: { key, ...planner },
      unit,
    }[command]) });
    w.deps.workerContext = async () => ({ env: { AUTOLOOP_CONTEXT_DIR: join(w.dir, 'notes') }, args: [], catalog: '' });
    w.deps.launch = async (_slot, prompt, env) => { launches.push({ prompt, env }); return { id: 'planner' }; };
    await w.step();
    assert.equal(launches.length, 1);
    const [{ prompt, env }] = launches;
    assert.equal(env.AUTOLOOP_AUTHOR_WINDOW, undefined);
    assert.match(prompt.system, /runConfigs\[<role>\]/);
    assert.match(prompt.system, /mods\[<role>\]/);
    assert.match(prompt.system, /cards.update actionPlan/);
    assert.match(prompt.system, /cards.setWorkflow/);
    assert.doesNotMatch(prompt.system, /Author: your branch/);
    assert.doesNotMatch(prompt.user, /author-next/);
  });
}

test('author-next hands a mixed-tier implementation and a newly held external gate back to the scheduler', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'author-next-gates-'));
  const original = join(dir, 'original.json');
  const env = { AUTOLOOP_AUTHOR_WINDOW: key, AUTOLOOP_RUN_MODEL: binding.model, AUTOLOOP_RUN_EFFORT: binding.effort,
    AUTOLOOP_MACHINE: 'host-1', AUTOLOOP_CARDS: key };
  const qa = { ...builder, role: 'qa', toolTier: 'read' };
  const mixed = { ...todo, eligibleRoles: ['qa', 'builder'], runConfig: { ...qa, toolTier: 'write' }, runConfigs: { qa, builder } };
  const claimDir = join(dir, 'claims');
  claimFirst(claimDir, [key], { slot: '1' });
  for (const [name, row, ready, version] of [
    ['mixed', mixed, true, 5], ['held', todo, false, 5], ['stale', todo, true, 4], ['available', todo, true, 5],
  ]) {
    const worker = { ctx: { root: dir, fs: p => p, config: { relaunchMarker: name,
      contextEconomy: { authorWindow: policy }, pickRun: { readinessCommand: 'external' } } },
      pick: key, slotId: () => '1', claimsDir: () => claimDir, ttlMs: () => 60000,
      ask(command, request) {
        assert.equal(command, 'external');
        assert.equal(request.AUTOLOOP_CARD, key);
        assert.equal(request.AUTOLOOP_MACHINE, 'host-1');
        return { key, ready, version, status: 'todo' };
      } };
    writeFileSync(original, JSON.stringify({ view: 'handoff', items: [row] }));
    const answer = await authorNext(worker, key, { env, expectedVersion: 5, read: async () => ({
      status: 'read', original, agent: { status: 'not-requested' },
    }) });
    assert.equal(answer.decision, name === 'available' ? 'build' : 'handoff', name);
    assert.equal(existsSync(join(dir, name)), name !== 'available');
  }
});

test('a failed reader hands back the active claim only once; ownership lost during a lookup never marks its successor', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'author-next-'));
  const worker = { ctx: { root: dir, fs: p => p, config: { relaunchMarker: 'relaunch', contextEconomy: { authorWindow: policy } } },
    pick: key, slotId: () => '1', claimsDir: () => join(dir, 'claims'), ttlMs: () => 60000 };
  claimFirst(worker.claimsDir(), [key], { slot: '1' });
  const original = join(dir, 'original.json'), marker = join(dir, 'relaunch');
  writeFileSync(original, JSON.stringify({ view: 'handoff', items: [todo] }));
  const env = { AUTOLOOP_AUTHOR_WINDOW: key, AUTOLOOP_RUN_MODEL: binding.model, AUTOLOOP_RUN_EFFORT: binding.effort };
  const receipt = { status: 'read', original, agent: { status: 'not-requested' } };
  const get = read => authorNext(worker, key, { env, expectedVersion: 5, read });
  assert.equal((await get(async request => { assert.deepEqual(request.params, handoffQuery([key])); assert.ok(!request.question); return receipt; })).decision, 'build');
  worker.ctx.readJson = () => ({ officiumAccess: 'isolated-agent' });
  assert.equal((await get(async request => {
    assert.ok(request.question);
    return { ...receipt, agent: { status: 'completed' } };
  })).decision, 'build');
  assert.equal(existsSync(marker), false);
  assert.equal((await get(async () => { handOver(worker.claimsDir(), key, { from: '1', to: '2' }); return receipt; })).decision, 'handoff');
  assert.equal(existsSync(marker), false);
  handOver(worker.claimsDir(), key, { from: '2', to: '1' });
  assert.equal((await get(async () => ({ ...receipt, agent: { status: 'failed' } }))).decision, 'handoff');
  assert.equal(JSON.parse(readFileSync(marker)).reselect, key);
  assert.equal((await get(() => assert.fail('would charge a duplicate read'))).decision, 'handoff');
  const next = transition({ unitKey: key, run: planner }, 'relaunch', { run: { reselect: key } }, {}, 0);
  assert.deepEqual([next.unitKey, next.skipAuthorFor, next.run, next.keepRun], [key, key, null, false]);
});

test('unrelated, duplicate and paginated rows cannot authorize a build', () => {
  for (const doc of [{ view: 'progress', items: [board] }, { view: 'handoff', items: [board, board] },
    { view: 'handoff', items: [{ ...board, key: 'PX-2' }] }, { view: 'handoff', items: [board], nextCursor: 'more' }])
    assert.equal(handoffRows(doc, [key]), null);
});

test('native and isolated board access follow the backlog policy in every phase with and without author windows', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'window-access-'));
  const deps = { workerContext: async () => ({ env: { AUTOLOOP_CONTEXT_DIR: folder }, args: [] }), readText: () => null };
  for (const access of ['native', 'isolated-agent', undefined]) {
    for (const enabled of [true, false]) {
      for (const status of ['refine', 'todo', 'doing', 'ready', 'review']) {
        const ctx = { harness: '.harness', fs: path => path, config: { contextEconomy: enabled ? { authorWindow: policy } : true },
          readJson: path => {
            assert.equal(path, '.harness/config/backlog.json');
            return { provider: 'officium', officiumAccess: access };
          } };
        const run = { ...planner, role: status === 'review' ? 'reviewer' : 'planner',
          authorWindow: enabled && status === 'refine' ? { key, sourceModel: policy.fromModel } : undefined };
        const slot = { card: key, run, worktree: folder };
        const prompt = await promptFor(ctx, deps, slot, template, { CLI: 'loop' },
          { checkpoint: { ...unit.checkpoint, status } });
        const isolated = access === 'isolated-agent';
        assert.equal(prompt.user.includes('one fresh low-cost agent'), isolated, [access, enabled, status].join('/'));
        assert.equal(prompt.user.includes('your native Officium connector'), !isolated);
        assert.match(prompt.system, /runConfigs\[<role>\]/);
        assert.match(prompt.system, /mods\[<role>\]/);
        assert.match(prompt.system, /tool tier/);
        if (status === 'review') assert.match(prompt.user, /Review independently/);
      }
    }
  }
});

test('delivery is limited to a verified single Codex checkpoint and preserves the profile and project protocol', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'window-delivery-'));
  const deps = { workerContext: async () => ({ env: { AUTOLOOP_CONTEXT_DIR: folder }, args: [], catalog: '' }),
    readText: () => 'Custom profile and required constraints.' };
  for (const [delivery, provider, c, siblings, active] of [
    [true, 'codex', unit.checkpoint, [], true], [false, 'codex', unit.checkpoint, [], false],
    [true, 'claude-code', unit.checkpoint, [], false], [true, 'codex', unit.checkpoint, ['PX-2'], false],
    [true, 'codex', { ...unit.checkpoint, key: 'PX-2' }, [], false],
    [true, 'codex', { ...unit.checkpoint, status: 'unknown' }, [], false],
  ]) {
    const ctx = { fs: path => path, config: { contextEconomy: { delivery } } };
    const slot = { card: key, run: { ...planner, provider }, worktree: folder };
    const prompt = await promptFor(ctx, deps, slot, template + '\nProject instruction', { CLI: 'loop' },
      { checkpoint: c, siblings, excludedMods: ['sensitive'] });
    assert.equal(slot.workerContext.env.AUTOLOOP_DELIVERY, active ? '1' : undefined);
    if (active) assert.equal(slot.workerContext.env.AUTOLOOP_CHECKPOINT, key);
    assert.deepEqual(slot.excludedMods, ['sensitive']);
    assert.match(prompt.system, /Custom profile and required constraints/);
    assert.match(prompt.system, /Project instruction/);
    assert.equal(prompt.user.includes('Guard:'), active);
  }
});

test('a context renewal resumes the owned card without a readiness command', async () => {
  const w = world(1, { template });
  w.ctx.config = { ...w.ctx.config, contextEconomy: true, promptBlocks: true, unitContext: { command: 'unit' },
    pickRun: { command: 'pick' }, launchableProviders: ['codex'] };
  Object.assign(w.state.slots[0], { keepRun: true, unitKey: key, run: builder,
    contextNote: { key, role: builder.role, provider: 'codex', note: 'saved milestone' } });
  w.deps.claimOf = () => key;
  w.deps.runLiaison = async command => ({ stdout: JSON.stringify(command === 'pick' ? { key, ...builder }
    : { checkpoint: { ...unit.checkpoint, status: 'doing' } }) });
  let launch;
  w.deps.launch = async (_slot, prompt, env) => { launch = { prompt, env }; return { id: 'renewed' }; };
  await w.step();
  assert.equal(launch.env.AUTOLOOP_RESUMED, key);
  assert.equal(launch.env.AUTOLOOP_PICK, key);
  assert.match(launch.prompt.user, /saved milestone/);
});
