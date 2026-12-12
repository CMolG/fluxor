// card://JAVA-2134: `target --check --sprint <n>` reports the round and writes nothing.
import { mkdtempSync } from '../../../tools/test-fixtures/temp-dir.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync, existsSync, chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const CLI = join(dirname(fileURLToPath(import.meta.url)), '..', 'scripts', 'autoloop.mjs');
const env = { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' };
const git = (cwd, ...a) => spawnSync('git', a, { cwd, env, encoding: 'utf8' });

test('--check --sprint pushes no branch and writes no control.json', () => {
  const dir = mkdtempSync(join(tmpdir(), 'jv2134-'));
  const bare = join(dir, 'bare.git');
  const work = join(dir, 'work');
  git(dir, 'init', '-q', '--bare', '-b', 'main', bare);
  git(dir, 'clone', '-q', bare, work);
  writeFileSync(join(work, 'a'), 'a');
  git(work, 'add', 'a');
  git(work, 'commit', '-qm', 'init');
  git(work, 'push', '-q', 'origin', 'HEAD:main');
  const bin = join(dir, 'bin');
  mkdirSync(bin);
  const gh = join(bin, 'gh');
  writeFileSync(gh, '#!/usr/bin/env node\nconsole.log("[]");\n');
  chmodSync(gh, 0o755);
  const before = git(work, 'ls-remote', '--heads', 'origin').stdout;
  const r = spawnSync(process.execPath, [CLI, 'target', '--check', '--sprint', '5'], {
    cwd: work, encoding: 'utf8', env: { ...env, PATH: `${bin}:${process.env.PATH}`, AUTOLOOP_SLOT: '1' },
  });
  assert.equal(git(work, 'ls-remote', '--heads', 'origin').stdout, before);
  assert.ok(!existsSync(join(work, '.claude', 'autoloop', 'control.json')));
  assert.match(`${r.stdout}${r.stderr}`, /would open/);
});
