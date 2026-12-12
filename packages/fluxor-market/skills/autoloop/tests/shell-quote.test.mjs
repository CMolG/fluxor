// One shell quote for every line the supervisor builds (JAVA-2739): a name holding a quote stays one word.
import { mkdtempSync } from '../../../tools/test-fixtures/temp-dir.mjs';
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DEFAULTS } from '../scripts/lib/context.mjs';
import { liveDeps } from '../scripts/lib/supervisor.mjs';
import { quote } from '../scripts/lib/shell-quote.mjs';

const posix = { skip: process.platform === 'win32' && 'needs sh' };
const words = (line) => spawnSync('sh', ['-c', line], { encoding: 'utf8' }).stdout.split('\n').slice(0, -1);

describe('quote', () => {
  test('wraps a plain value in single quotes and escapes a quote as \'\\\'\'', () => {
    assert.equal(quote('feat/cb-1'), "'feat/cb-1'");
    assert.equal(quote("a'b"), "'a'\\''b'");
  });

  test('a value with a quote, a space or a command substitution reaches the shell as one word, never as code', posix, () => {
    const hostile = "x'; touch pwned; echo '$(touch pwned2) `touch pwned3` a b";
    assert.deepEqual(words(`printf '%s\\n' ${quote(hostile)}`), [hostile]);
  });
});

describe('the supervisor\'s sweep line', () => {
  test('quotes the branch and the request id: a quote in the branch cannot start a second command', posix, () => {
    const dir = mkdtempSync(join(tmpdir(), 'sweep-line-'));
    const ctx = { config: { ...DEFAULTS, cli: `cd '${dir}' && printf '%s\\n'` }, root: dir, fs: (p) => p };
    const branch = "feat/x'; touch injected; echo '";
    const line = liveDeps(ctx).sweepLine({ branch, requestId: "r'1" });
    assert.deepEqual(words(line), ['sweep-run', '--branch', branch, '--request', "r'1"]);
    assert.equal(existsSync(join(dir, 'injected')), false, 'the branch name ran as a command');
  });
});
