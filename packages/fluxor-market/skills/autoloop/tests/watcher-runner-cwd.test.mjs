// The loop's CLI finds its project from its working directory: the watcher spawned it from
// its own folder, every `status` answered "not a git repository", and after a WSL repair the loop was
// never started again. Here the spawn options are recorded, and a real child proves where it ran.
import { mkdtempSync } from '../../../tools/test-fixtures/temp-dir.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loopCliPath, run } from '../scripts/lib/watcher/runner.mjs';

const cfg = { distro: 'Ubuntu', repo: '/home/u/p', tree: '//wsl.localhost/Ubuntu/home/u/p' };

function recording() {
  const seen = [];
  const fake = (exe, args, opts) => {
    seen.push({ exe, opts });
    return spawn(process.execPath, ['-e', 'console.log("{}")'], { windowsHide: true });
  };
  return { seen, fake };
}

test('the loop CLI is spawned inside the tree; every other command keeps the watcher directory', async () => {
  const { seen, fake } = recording();
  await run({ exe: 'node', args: [loopCliPath(cfg), 'status', '--json'] }, { cfg, timeoutMs: 5000, spawn: fake });
  await run({ exe: 'wsl.exe', args: ['-d', 'Ubuntu', '-e', '/bin/true'] }, { cfg, timeoutMs: 5000, spawn: fake });
  assert.equal(seen[0].opts.cwd, cfg.tree);
  assert.equal(seen[1].opts.cwd, undefined);
});

test('a real loop CLI run by the watcher sees the tree as its working directory', async () => {
  const tree = realpathSync(mkdtempSync(join(tmpdir(), 'tree-')));
  const cli = join(tree, '.harness', 'skills', 'autoloop', 'scripts');
  mkdirSync(cli, { recursive: true });
  writeFileSync(join(cli, 'autoloop.mjs'), 'console.log(JSON.stringify({ cwd: process.cwd() }));\n');
  const local = { ...cfg, tree };
  const r = await run({ exe: 'node', args: [loopCliPath(local), 'status', '--json'] }, { cfg: local, timeoutMs: 10_000 });
  assert.equal(r.code, 0, r.stderr);
  assert.equal(realpathSync(JSON.parse(r.stdout).cwd), tree);
});
