// The environments the preflight found down, as the pick is told them. No process starts: `run` is a double.
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { envDown, parseEnvDown } from '../scripts/lib/env-down.mjs';
import { renderPrompt, slotVars } from '../scripts/lib/supervisor.mjs';

const MIN = 60_000;
const config = { preflight: { command: 'node scripts/local-tests.mjs --preflight' } };
const down = '{"blocked":[{"suite":"api-e2e","reasons":["environment: nothing listens on :5432"]}],"devApi":false}';

describe('parseEnvDown', () => {
  test('names each blocked suite, and dev-api when the dev API is not up', () => {
    assert.deepEqual(parseEnvDown(down), ['api-e2e', 'dev-api']);
    assert.deepEqual(parseEnvDown('{"blocked":[],"devApi":true}'), []);
    assert.deepEqual(parseEnvDown('{"blocked":[{"suite":"a"},{"suite":"a"}]}'), ['a'], 'an answer with no devApi names no dev-api');
  });
  test('anything else names nothing', () => {
    for (const out of ['', 'not json', '[]', 'null', undefined]) assert.deepEqual(parseEnvDown(out), []);
  });
  test('the last line is the answer, so a banner before it does not matter', () => {
    assert.deepEqual(parseEnvDown(`warming up\n${down}\n`), ['api-e2e', 'dev-api']);
  });
});

describe('envDown', () => {
  const recorder = (answer) => {
    const commands = [];
    return { commands, run: async (command) => (commands.push(command), typeof answer === 'function' ? answer() : answer) };
  };

  test('runs the preflight with --json and answers its names', async () => {
    const { commands, run } = recorder({ stdout: down });
    assert.deepEqual(await envDown({}, { config, now: 0, run }), ['api-e2e', 'dev-api']);
    assert.deepEqual(commands, ['node scripts/local-tests.mjs --preflight --json']);
  });

  test('a command that already says --json is run as it is', async () => {
    const { commands, run } = recorder({ stdout: down });
    await envDown({}, { config: { preflight: { command: 'x --json' } }, now: 0, run });
    assert.deepEqual(commands, ['x --json']);
  });

  test('the answer is cached for envCheckMinutes (10 by default), then asked again', async () => {
    const { commands, run } = recorder({ stdout: down });
    const cache = {};
    await envDown(cache, { config, now: 0, run });
    await envDown(cache, { config, now: 9 * MIN, run });
    assert.equal(commands.length, 1);
    await envDown(cache, { config, now: 10 * MIN, run });
    assert.equal(commands.length, 2);
    await envDown(cache, { config: { ...config, envCheckMinutes: 30 }, now: 39 * MIN, run });
    assert.equal(commands.length, 2, 'the configured interval wins');
    await envDown(cache, { config: { ...config, envCheckMinutes: 30 }, now: 40 * MIN, run });
    assert.equal(commands.length, 3, 'the cache refreshes at the configured interval');
  });

  test('an environment that comes back is seen at the next check', async () => {
    let answer = { stdout: down };
    const { run } = recorder(() => answer);
    const cache = {};
    assert.equal((await envDown(cache, { config, now: 0, run })).length, 2);
    answer = { stdout: '{"blocked":[],"devApi":true}' };
    assert.deepEqual(await envDown(cache, { config, now: 10 * MIN, run }), []);
  });

  test('a failing, throwing or garbled preflight passes nothing, and is not asked again within the interval', async () => {
    for (const answer of [{ error: 'exit 2' }, { stdout: 'garbage' }, () => { throw new Error('spawn'); }]) {
      const { commands, run } = recorder(answer);
      const cache = {};
      assert.deepEqual(await envDown(cache, { config, now: 0, run }), []);
      assert.deepEqual(await envDown(cache, { config, now: MIN, run }), []);
      assert.equal(commands.length, 1);
    }
  });

  test('a synchronous error is cached and the next check can recover', async () => {
    const cache = {};
    assert.deepEqual(await envDown(cache, { config, now: 0, run() { throw new Error('spawn'); } }), []);
    assert.deepEqual(await envDown(cache, { config, now: 10 * MIN, run: () => ({ stdout: down }) }), ['api-e2e', 'dev-api']);
  });

  test('a check still running is awaited, never started twice', async () => {
    let calls = 0;
    const run = async () => (calls++, { stdout: down });
    const cache = {};
    const [a, b] = await Promise.all([envDown(cache, { config, now: 0, run }), envDown(cache, { config, now: 0, run })]);
    assert.equal(calls, 1);
    assert.deepEqual(a, b);
  });

  test('no preflight command, nothing to ask', async () => {
    assert.deepEqual(await envDown({}, { config: {}, now: 0, run: async () => assert.fail('asked') }), []);
  });
});

describe('the session learns what is down', () => {
  const slot = { n: 1, worktree: '/w' };
  const state = { machine: 'box', target: 't', slots: [slot] };
  const template = 'down: [{{ENV_DOWN}}]';

  test('{{ENV_DOWN}} is the list the pick was given, and empty when nothing is down', () => {
    const ctx = { config: { portOffsetStep: 100 } };
    assert.equal(renderPrompt(template, slotVars(ctx, slot, state)), 'down: []');
    ctx.envDown = ['api-e2e', 'dev-api'];
    assert.equal(renderPrompt(template, slotVars(ctx, slot, state)), 'down: [api-e2e,dev-api]');
  });

  test('the shipped prompt names the variable at the cards.next ask', async () => {
    const { readFileSync } = await import('node:fs');
    const prompt = readFileSync(new URL('../prompt.md', import.meta.url), 'utf8');
    assert.match(prompt, /`envDown` set to it/);
    assert.match(prompt, /\{\{ENV_DOWN\}\}/);
  });
});
