// The unit's excluded mods reach the session's environment, so its own mod picker drops them last too.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { promptFor } from '../scripts/lib/launch-prompt.mjs';
import { parseUnitContext } from '../scripts/lib/prompt-blocks.mjs';
import { slotEnv } from '../scripts/lib/supervisor.mjs';

const vars = { PICK: 'p', MODEL: 'm', EFFORT: 'e', TIER: 'write', SLOT: 1, SLOTS: 1, MACHINE: 'M', WORKTREE: '/w', TARGET: 't', PORT_OFFSET: 0 };
const unitLine = JSON.stringify({ epic: 'K-1', pack: null, checkpoint: null, excludedMods: ['self-review', 'Not An Id'] });

describe('phase exclusions on the launch', () => {
  test('parseUnitContext keeps only mod ids', () => {
    assert.deepEqual(parseUnitContext(unitLine).excludedMods, ['self-review']);
    assert.deepEqual(parseUnitContext('{"epic":null}').excludedMods, []);
  });

  test('the unit is read for its exclusions even without prompt blocks, and slotEnv passes them on', async () => {
    const slot = { n: 1, card: 'K-2', worktree: '/w' };
    const ctx = { config: { unitContext: { command: 'ctx' } }, fs: (p) => p };
    const deps = { runLiaison: async () => ({ stdout: unitLine }) };
    assert.equal(await promptFor(ctx, deps, slot, 'rendered', vars), 'rendered');
    const env = slotEnv(ctx, slot, { slots: [slot], target: 't' }, vars);
    assert.equal(env.AUTOLOOP_EXCLUDED_MODS, 'self-review');
  });

  test('no unit context, no exclusions in the environment', async () => {
    const slot = { n: 1, card: 'K-2', worktree: '/w' };
    const ctx = { config: {}, fs: (p) => p };
    await promptFor(ctx, { runLiaison: async () => ({}) }, slot, 'rendered', vars);
    assert.equal(slotEnv(ctx, slot, { slots: [slot], target: 't' }, vars).AUTOLOOP_EXCLUDED_MODS, undefined);
  });
});
