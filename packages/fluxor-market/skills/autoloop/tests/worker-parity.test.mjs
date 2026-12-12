import assert from 'node:assert/strict';
import { test } from 'node:test';
import { writeFileSync, mkdirSync, rmSync, symlinkSync } from 'node:fs';
import { mkdtempSync } from '../../../tools/test-fixtures/temp-dir.mjs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { liveDeps } from '../scripts/lib/supervisor.mjs';

test('a stale, absent or external worker file blocks the slot before a model can start', t => {
  const dir = mkdtempSync(join(tmpdir(), 'worker-files-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const harness = join(dir, 'root'), worktree = join(dir, 'slot');
  mkdirSync(harness);
  mkdirSync(join(worktree, '.harness'), { recursive: true });
  const a = join(harness, 'hook.py'), b = join(worktree, '.harness/hook.py');
  const ctx = { fs: x => x, harness, stateDir: dir, config: { workerFiles: ['hook.py'] } };
  const verify = () => liveDeps(ctx).workerMismatch({ worktree });
  writeFileSync(a, 'current');
  assert.match(verify(), /hook.py/);
  writeFileSync(b, 'old');
  assert.match(verify(), /hook.py/);
  writeFileSync(b, 'current');
  assert.equal(verify(), null);
  rmSync(b);
  symlinkSync(a, b);
  assert.match(verify(), /hook.py/);
  ctx.config.workerFiles = ['../root/hook.py'];
  assert.match(verify(), /invalid/i);
});
