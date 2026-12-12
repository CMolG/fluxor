// The launcher adapter (JAVA-2228): every verb the loop speaks to an agent CLI goes through the launcher of the
// run's provider, and a provider with no launcher fails its start instead of launching on Claude Code.
import { mkdtempSync } from '../../../tools/test-fixtures/temp-dir.mjs';
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DEFAULTS } from '../scripts/lib/context.mjs';
import { launcherFor, providerOf } from '../scripts/lib/launchers/index.mjs';
import { parseRun } from '../scripts/lib/pick-run.mjs';
import { liveDeps, launchPlan, tick } from '../scripts/lib/supervisor.mjs';

const shebang = { skip: process.platform === 'win32' && 'needs a shebang script' };

/** A fake `claude` that records each call's argv, one call per line, and prints `out`. */
function fakeClaude(out = '') {
  const dir = mkdtempSync(join(tmpdir(), 'fake-launcher-'));
  const log = join(dir, 'calls.txt');
  const command = join(dir, 'claude');
  writeFileSync(command, `#!/bin/sh\nprintf '%s\\n' "$*" >> '${log}'\n${out}\n`);
  chmodSync(command, 0o755);
  mkdirSync(join(dir, 'state'));
  mkdirSync(join(dir, 'wt'));
  const ctx = { fs: (p) => p, stateDir: join(dir, 'state'), config: { ...DEFAULTS, claude: { command, args: ['--dangerously-skip-permissions'], background: true } } };
  return { dir, ctx, calls: () => readFileSync(log, 'utf8').trim().split('\n') };
}

describe('the claude-code launcher speaks the verbs it spoke before', () => {
  test('list, stop and remove', shebang, () => {
    const { ctx, calls } = fakeClaude("echo '[]'");
    const launcher = launcherFor(ctx, 'claude-code');
    assert.deepEqual(launcher.list(), []);
    launcher.stop('abc');
    launcher.remove('abc');
    assert.deepEqual(calls(), ['agents --json', 'stop abc', 'rm abc']);
  });

  test('a launch is `--bg -n loop-N <prompt>` after the plan and the settings file', shebang, async () => {
    const { dir, ctx, calls } = fakeClaude("echo 'backgrounded · abcdef1'");
    const slot = { n: 1, worktree: join(dir, 'wt'), run: { model: 'claude-sonnet-5-5', effort: 'medium' } };
    assert.deepEqual(await liveDeps(ctx).launch(slot, 'the prompt', {}), { id: 'abcdef1' });
    assert.deepEqual(calls(), [`--dangerously-skip-permissions --model claude-sonnet-5-5 --effort medium --settings ${join(dir, 'state', 'slot-1.settings.json')} --bg -n loop-1 the prompt`]);
  });

  test('the tier flags are the launcher\'s', () => {
    const plan = launchPlan({ config: { ...DEFAULTS, tiers: { enabled: true } } }, { n: 1, run: { model: 'm', effort: 'low', toolTier: 'read' } }, {});
    const [flag, denied] = plan.args.slice(-2);
    assert.equal(flag, '--disallowedTools');
    assert.ok(denied.startsWith('Edit Write NotebookEdit PowerShell mcp__officium__'), denied);
  });
});

describe('a provider with no launcher', () => {
  test('is unknown to the registry and to the deps, and nothing is launched', shebang, async () => {
    const { dir, ctx } = fakeClaude();
    assert.equal(launcherFor(ctx, 'gemini'), null);
    assert.equal(launcherFor(ctx, 'toString'), null);
    const slot = { n: 1, worktree: join(dir, 'wt'), run: { model: 'gpt', effort: 'high', provider: 'gemini' } };
    const result = await liveDeps(ctx).launch(slot, 'the prompt', {});
    assert.match(result.error, /no launcher for provider gemini/);
    assert.throws(() => launchPlan(ctx, slot, {}), /gemini/);
    assert.equal(readFileSyncOr(join(dir, 'calls.txt')), '');
  });

  test('a stop for it asks no launcher, and the default provider is Claude Code', () => {
    assert.equal(providerOf(undefined), 'claude-code');
    assert.equal(providerOf({ provider: 'gemini' }), 'gemini');
    assert.doesNotThrow(() => liveDeps({ fs: (p) => p, config: DEFAULTS }).stop('abc', 'gemini'));
  });
});

const readFileSyncOr = (p) => {
  try {
    return readFileSync(p, 'utf8');
  } catch {
    return '';
  }
};

describe('the provider travels with the run', () => {
  const line = (o) => JSON.stringify({ model: 'm', effort: 'low', ...o });

  test('parseRun keeps a valid provider and refuses a malformed one', () => {
    assert.equal(parseRun(line({ provider: 'codex' })).provider, 'codex');
    assert.equal(parseRun(line({})).provider, undefined);
    assert.equal(parseRun(line({ provider: 'Codex!' })), null);
    assert.equal(parseRun(line({ provider: '' })), null);
  });

  test('a relaunch marker keeps the provider, and the slot\'s own when it names none', () => {
    const dir = mkdtempSync(join(tmpdir(), 'launcher-marker-'));
    mkdirSync(join(dir, '.claude'));
    const ctx = { config: { ...DEFAULTS, relaunchMarker: '.claude/m' }, fs: (p) => p };
    const marker = (o) => writeFileSync(join(dir, '.claude/m'), JSON.stringify({ model: 'm', effort: 'low', ...o }));
    const slot = { n: 1, worktree: dir, run: { model: 'x', effort: 'low', provider: 'codex' } };
    marker({ provider: 'other' });
    assert.equal(liveDeps(ctx).relaunchMarker(slot).provider, 'other');
    marker({});
    assert.equal(liveDeps(ctx).relaunchMarker(slot).provider, 'codex');
    marker({ provider: 'Bad!' });
    assert.equal(liveDeps(ctx).relaunchMarker(slot), null);
  });

  test('a stop and a remove carry the slot\'s provider', async () => {
    const seen = [];
    const deps = {
      readControl: () => ({ stop: true }), agents: () => [{ id: 'abc', status: 'busy' }], now: () => 1, log() {},
      marker: () => false, relaunchMarker: () => null, idleMarker: () => false, activity: () => null, refreshClaims() {}, writeState() {},
      stop: (...a) => seen.push(['stop', ...a]),
    };
    const ctx = { config: { ...DEFAULTS, pollSeconds: 0 } };
    await tick(ctx, { target: 't', machine: 'm', slots: [{ n: 1, id: 'abc', run: { model: 'm', effort: 'low', provider: 'codex' } }] }, deps, 'p');
    assert.deepEqual(seen, [['stop', 'abc', 'codex']]);
  });
});

describe('the codex and local launchers', () => {
  const ctx = { fs: (p) => p, stateDir: '/s', config: DEFAULTS };
  const slot = (run) => ({ n: 1, worktree: '/w', run });

  test('a codex plan carries model, effort and the no-sandbox flag', () => {
    const plan = launchPlan(ctx, slot({ provider: 'codex', model: 'gpt-x', effort: 'medium', toolTier: 'write' }), { A: '1' });
    assert.deepEqual(plan.args, ['-m', 'gpt-x', '-c', 'model_reasoning_effort=medium', '--dangerously-bypass-approvals-and-sandbox']);
    assert.deepEqual(plan.env, { A: '1' });
  });

  test('an effort Codex does not take is refused, naming the efforts', () => {
    assert.throws(() => launchPlan(ctx, slot({ provider: 'codex', model: 'm', effort: 'xhigh' }), {}), /takes low, medium, high/);
  });

  test('a tier below write is refused, with tiers on', () => {
    const on = { ...ctx, config: { ...DEFAULTS, tiers: { enabled: true } } };
    assert.throws(() => launchPlan(on, slot({ provider: 'codex', model: 'm', effort: 'low', toolTier: 'read' }), {}), /cannot hold the read tool tier/);
    assert.doesNotThrow(() => launchPlan(on, slot({ provider: 'codex', model: 'm', effort: 'low', toolTier: 'write' }), {}));
  });

  test('the refusal is a failed start, not a throw out of the supervisor', async () => {
    const on = { ...ctx, config: { ...DEFAULTS, tiers: { enabled: true } } };
    const result = await liveDeps(on).launch(slot({ provider: 'codex', model: 'm', effort: 'low', toolTier: 'comment' }), 'p', {});
    assert.match(result.error, /cannot hold the comment tool tier/);
  });

  test('local takes its own arguments, no effort, and posts its final reply', () => {
    const own = { ...ctx, config: { ...DEFAULTS, codex: { ...DEFAULTS.codex, local: { args: ['--oss'] } } } };
    const plan = launchPlan(own, slot({ provider: 'local', model: 'qwen', effort: 'high' }), {});
    assert.deepEqual(plan.args, ['--oss', '-m', 'qwen', '--dangerously-bypass-approvals-and-sandbox']);
    assert.equal(launcherFor(own, 'local').postsFinalReply, true);
    assert.equal(launcherFor(own, 'codex').postsFinalReply, false);
  });
});
