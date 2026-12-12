// A loop session's start in cache order: protocol, role and epic pack in the system prompt, the checkpoint and
// this session's values in the user message; the launcher appends the system part only when the CLI can.
import { mkdtempSync } from '../../../tools/test-fixtures/temp-dir.mjs';
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkpointBlock, launchBlocks, parseUnitContext, roleBlock } from '../scripts/lib/prompt-blocks.mjs';
import { promptFor, promptText } from '../scripts/lib/launch-prompt.mjs';
import { runRole } from '../scripts/lib/pick-run.mjs';
import { cacheFlags, createChild } from '../scripts/lib/launchers/claude-code-child.mjs';

const vars = { PICK: 'Your card is `PROJ-2@review`: claim it in step 3.', MODEL: 'claude-opus-5-5', EFFORT: 'high', TIER: 'comment', SLOT: 2, SLOTS: 4, MACHINE: 'box-loop-2', WORKTREE: '/wt/loop-2', TARGET: 'feat/cb', LIGHT: 'Not light.' };

describe('launch blocks', () => {
  test('blocks 1-3 are the system part and 4-5 the user part, each in its fixed order', () => {
    const { system, user } = launchBlocks({
      protocol: 'PROTOCOL', role: 'code-reviewer', roleDefinition: 'Reviews code.', pack: 'PACK', epic: 'PROJ-2',
      checkpoint: { key: 'PROJ-3', title: 'Parser', status: 'todo', description: 'WHAT', actionPlan: 'PLAN' }, session: '- SESSION',
    });
    const order = (text, parts) => parts.map((p) => text.indexOf(p));
    assert.deepEqual(order(system, ['PROTOCOL', 'Your role: code-reviewer', 'Reviews code.', 'Epic context pack (PROJ-2)', 'PACK']).every((i, n, a) => i >= 0 && (n === 0 || i > a[n - 1])), true);
    assert.deepEqual(order(user, ['The work now', 'PROJ-3', 'WHAT', 'PLAN', 'This session', 'SESSION']).every((i, n, a) => i >= 0 && (n === 0 || i > a[n - 1])), true);
    assert.ok(!system.includes('SESSION') && !system.includes('PROJ-3'), 'nothing per session in the system part');
  });

  test('two sessions of one role and epic share the system part byte for byte', () => {
    const base = { protocol: 'P', role: 'core-implementer', roleDefinition: 'Builds.', pack: 'PACK', epic: 'PROJ-2' };
    const a = launchBlocks({ ...base, checkpoint: { key: 'PROJ-3' }, session: '- model a' });
    const b = launchBlocks({ ...base, checkpoint: { key: 'PROJ-4' }, session: '- model b' });
    assert.equal(a.system, b.system);
    assert.notEqual(a.user, b.user);
  });

  test('missing blocks are left out, and an empty user part still starts the session', () => {
    assert.equal(roleBlock(null), '');
    assert.match(roleBlock('qa', null), /Work this session as `qa`/);
    assert.equal(checkpointBlock(null), '');
    assert.equal(launchBlocks({ protocol: 'P' }).system, 'P\n');
    assert.match(launchBlocks({ protocol: 'P' }).user, /follow the protocol/);
  });

  test('the unit context is the last JSON line, and anything else is no context', () => {
    assert.deepEqual(parseUnitContext('noise\n{"epic":"PROJ-2","pack":"P","checkpoint":{"key":"PROJ-3"}}\n'),
      { epic: 'PROJ-2', pack: 'P', checkpoint: { key: 'PROJ-3' }, excludedMods: [], siblings: [], remediation: null });
    assert.equal(parseUnitContext('not json'), null);
  });
});

describe('the launch prompt', () => {
  const ctx = (config) => ({ fs: (p) => p, config });

  test('without promptBlocks it is the rendered prompt, as before', async () => {
    assert.equal(await promptFor(ctx({}), {}, { n: 2 }, 'RENDERED', vars), 'RENDERED');
  });

  test('with promptBlocks it reads the role definition and asks the unit context for the picked card', async () => {
    const asked = [];
    const deps = {
      readText: (path) => (path === '/wt/loop-2/.harness/market/roles/code-reviewer.md' ? 'Reviews code.' : null),
      runLiaison: async (command, env) => {
        asked.push([command, env.AUTOLOOP_CARD]);
        return { stdout: '{"epic":"PROJ-2","pack":"PACK","checkpoint":{"key":"PROJ-3","title":"Parser"}}' };
      },
    };
    const slot = { n: 2, worktree: '/wt/loop-2', card: 'PROJ-2@review', run: { role: 'code-reviewer' } };
    const prompt = await promptFor(ctx({ promptBlocks: true, unitContext: { command: 'ctx' } }), deps, slot, 'RENDERED', vars);
    assert.deepEqual(asked, [['ctx', 'PROJ-2@review']]);
    assert.match(prompt.system, /^RENDERED[\s\S]*Your role: code-reviewer[\s\S]*Reviews code\.[\s\S]*PACK/);
    assert.match(prompt.user, /PROJ-3[\s\S]*This session[\s\S]*claude-opus-5-5[\s\S]*box-loop-2/);
    assert.equal(promptText(prompt), `${prompt.system}\n${prompt.user}`);
    assert.doesNotMatch(prompt.user, /checkpoint of epic|wt\/PROJ-2/, 'a card keeps its plain pick');
  });

  test('a sweep names the epic as the unit, its checkpoint, and the branch the commits go on', async () => {
    const written = [];
    const deps = {
      writeSession: (_slot, v) => written.push(v.PICK),
      readText: () => null,
      runLiaison: async () => ({ stdout: '{"epic":"PROJ-2","pack":"PACK","checkpoint":{"key":"PROJ-3","title":"Parser","status":"doing","actionPlan":"Steps (work branch wt/PROJ-3)"}}' }),
    };
    const slot = { n: 2, worktree: '/wt/loop-2', card: 'PROJ-2', run: { role: 'core-implementer' } };
    const { user } = await promptFor(ctx({ promptBlocks: true, unitContext: { command: 'ctx' } }), deps, slot, 'RENDERED', { ...vars, PICK: 'Your card is `PROJ-2`: claim it in step 3.' });
    assert.match(user, /`PROJ-3`: Parser \(doing\), checkpoint of epic `PROJ-2` \(your unit\)/);
    assert.match(user, /Your unit is epic `PROJ-2`; its checkpoint in progress is `PROJ-3`/);
    assert.match(user, /commits on `wt\/PROJ-2`, whatever branch its plan names/);
    assert.match(user, /never too large[\s\S]*cards\.requestHuman/);
    assert.doesNotMatch(user, /Your card is `PROJ-2`/);
  });
});

describe('a resumed claim reads its unit context', () => {
  const ctx = { fs: (p) => p, config: { promptBlocks: true, unitContext: { command: 'ctx' } } };
  const asking = (asked) => ({
    readText: () => null,
    runLiaison: async (command, env) => {
      asked.push(env.AUTOLOOP_CARD);
      return { stdout: JSON.stringify({ checkpoint: { key: 'PROJ-5', status: 'todo' }, remediation: { severity: 'P1', reasons: [], findings: 'F1 is stale.', plan: [{ finding: 'F1', fix: 'fix it', test: 't', check: 'c' }] } }) };
    },
  });

  test('a slot with no picked card but a claim asks for the claim, and gets the same block', async () => {
    const asked = [];
    const prompt = await promptFor(ctx, asking(asked), { n: 1, worktree: '/wt/loop-1', card: null, resumes: 'PROJ-5', run: {} }, 'P', vars);
    assert.deepEqual(asked, ['PROJ-5']);
    assert.match(prompt.user, /## Remediation: P1 send-back of `PROJ-5`[\s\S]*- \[ \] F1: fix it/);
  });

  test('a picked card wins over the claim, and a slot with neither asks nothing', async () => {
    const asked = [];
    await promptFor(ctx, asking(asked), { n: 1, worktree: '/wt/loop-1', card: 'PROJ-6', resumes: 'PROJ-5', run: {} }, 'P', vars);
    await promptFor(ctx, asking(asked), { n: 1, worktree: '/wt/loop-1', card: null, resumes: null, run: {} }, 'P', vars);
    assert.deepEqual(asked, ['PROJ-6']);
  });
});

describe('a launch with no card carries no role (JAVA-2667)', () => {
  const ctx = { fs: (p) => p, config: { promptBlocks: true } };
  const deps = { readText: () => 'ROLE BODY' };
  const slotOf = (card) => ({ n: 1, worktree: '/wt/loop-1', card, run: { model: 'm', effort: 'high', role: 'security-reviewer' } });

  test('a slot the supervisor left with no role renders no role block, and one with a role renders it', async () => {
    for (const card of ['PROJ-1', null]) {
      const slot = card ? slotOf(card) : { ...slotOf(null), run: { model: 'm', effort: 'high' } }; // the supervisor drops the role of a no-card launch
      const prompt = await promptFor(ctx, deps, slot, 'P', { MODEL: 'm', EFFORT: 'high', TIER: 'off', SLOT: 1, SLOTS: 2, MACHINE: 'x', WORKTREE: '/wt/loop-1', TARGET: 't', PICK: 'p' });
      assert.equal(/Your role:/.test(prompt.system), card !== null);
      assert.equal(/resolved for the role/.test(prompt.user), card !== null);
    }
  });

  test('runRole is the one gate on a run role', () => {
    assert.equal(runRole({ run: { role: 'code-reviewer' } }), 'code-reviewer');
    assert.equal(runRole({ run: { role: 'Bad Role' } }), null);
    assert.equal(runRole({ run: {} }), null);
  });
});

describe('the child launcher and the cache flags', () => {
  test('the flags are read from the CLI help', () => {
    assert.deepEqual(cacheFlags('  --append-system-prompt-file <f>\n  --exclude-dynamic-system-prompt-sections'), { systemFile: true, excludeDynamic: true });
    assert.deepEqual(cacheFlags('--append-system-prompt <p>'), { systemFile: false, excludeDynamic: false });
    // Claude Code 2.1.331 folds the variant into one entry; missing it sent the whole prompt through argv.
    assert.deepEqual(cacheFlags('  --system-prompt[-file],\n  --append-system-prompt[-file], --add-dir\n  --exclude-dynamic-system-prompt-sections'), { systemFile: true, excludeDynamic: true });
  });

  function fakeClaude(dir) {
    const argv = join(dir, 'argv.txt');
    const stdin = join(dir, 'stdin.txt');
    const bin = join(dir, 'claude');
    writeFileSync(bin, `#!/usr/bin/env bash\nprintf '%s\\n' "$@" > ${JSON.stringify(argv)}\ncat > ${JSON.stringify(stdin)}\nsleep 2\n`);
    chmodSync(bin, 0o755);
    return { bin, argv, stdin };
  }

  test('the user part goes in on stdin, so a prompt longer than any command line still launches', { skip: process.platform === 'win32' && 'POSIX fake CLI' }, async () => {
    const dir = mkdtempSync(join(tmpdir(), 'child-blocks-'));
    mkdirSync(join(dir, 'wt'));
    const { bin, argv, stdin } = fakeClaude(dir);
    const ctx = { fs: (p) => p, stateDir: join(dir, 'state'), config: {} };
    const launcher = createChild(ctx, { command: bin, transcriptMtime: () => null, help: () => '--append-system-prompt[-file]' });
    const user = `UNIT\n${'x'.repeat(100_000)}\n`;
    const result = await launcher.launch({ args: [], env: {} }, { n: 2, worktree: join(dir, 'wt') }, { system: 'S\n', user });
    assert.ok(result.id, JSON.stringify(result));
    assert.equal(readFileSync(stdin, 'utf8'), user);
    assert.ok(readFileSync(argv, 'utf8').length < 2_000, 'argv carries flags and paths only');
    launcher.stop(result.id);
  });

  test('blocks go out as an appended system prompt file and the dynamic sections flag, the user part as the prompt', { skip: process.platform === 'win32' && 'POSIX fake CLI' }, async () => {
    const dir = mkdtempSync(join(tmpdir(), 'child-blocks-'));
    mkdirSync(join(dir, 'wt'));
    const { bin, argv, stdin } = fakeClaude(dir);
    const ctx = { fs: (p) => p, stateDir: join(dir, 'state'), config: {} };
    const launcher = createChild(ctx, { command: bin, transcriptMtime: () => null, help: () => '--append-system-prompt-file --exclude-dynamic-system-prompt-sections' });
    const result = await launcher.launch({ args: ['--model', 'm'], env: {} }, { n: 3, worktree: join(dir, 'wt') }, { system: 'SYSTEM PART\n', user: 'USER PART\n' });
    assert.ok(result.id, JSON.stringify(result));
    const args = readFileSync(argv, 'utf8').split('\n');
    const at = args.indexOf('--append-system-prompt-file');
    assert.ok(at > 0);
    assert.equal(readFileSync(args[at + 1], 'utf8'), 'SYSTEM PART\n');
    assert.ok(args.includes('--exclude-dynamic-system-prompt-sections'));
    assert.equal(readFileSync(stdin, 'utf8'), 'USER PART\n');
    assert.ok(!args.some((a) => a.includes('SYSTEM PART') || a.includes('USER PART')), 'no prompt part rides in argv');
    launcher.stop(result.id);
  });

  test('a CLI without the file flag gets one prompt, system part first', { skip: process.platform === 'win32' && 'POSIX fake CLI' }, async () => {
    const dir = mkdtempSync(join(tmpdir(), 'child-blocks-'));
    mkdirSync(join(dir, 'wt'));
    const { bin, argv, stdin } = fakeClaude(dir);
    const ctx = { fs: (p) => p, stateDir: join(dir, 'state'), config: {} };
    const launcher = createChild(ctx, { command: bin, transcriptMtime: () => null, help: () => '' });
    const result = await launcher.launch({ args: [], env: {} }, { n: 1, worktree: join(dir, 'wt') }, { system: 'S\n', user: 'U\n' });
    const args = readFileSync(argv, 'utf8');
    assert.ok(!args.includes('--append-system-prompt-file'));
    assert.equal(readFileSync(stdin, 'utf8'), 'S\n\nU\n');
    launcher.stop(result.id);
  });
});
