// `setup` is detected from the lockfile when the config has no such key; an explicit value wins,
// and an explicit empty string turns it off.
import { mkdtempSync } from '../../../tools/test-fixtures/temp-dir.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { detectSetup, openContext } from '../scripts/lib/context.mjs';

test('detectSetup picks the first lockfile in order, null without one', () => {
  const has = (...files) => (f) => files.includes(f);
  assert.equal(detectSetup(has('pnpm-lock.yaml', 'package-lock.json')), 'pnpm install --frozen-lockfile --prefer-offline');
  assert.equal(detectSetup(has('package-lock.json')), 'npm ci --prefer-offline');
  assert.equal(detectSetup(has('yarn.lock')), 'yarn install --frozen-lockfile');
  assert.equal(detectSetup(has('bun.lock')), 'bun install --frozen-lockfile');
  assert.equal(detectSetup(has('bun.lockb')), 'bun install --frozen-lockfile');
  assert.equal(detectSetup(has()), null);
});

function project(lockfile, config) {
  const dir = mkdtempSync(join(tmpdir(), 'autoloop-setup-'));
  spawnSync('git', ['init', '-q'], { cwd: dir });
  if (lockfile) writeFileSync(join(dir, lockfile), '');
  if (config) {
    mkdirSync(join(dir, '.harness/config'), { recursive: true });
    writeFileSync(join(dir, '.harness/config/autoloop.json'), JSON.stringify(config));
  }
  return openContext({ root: dir, env: { ...process.env, HARNESS_DIR: '' } }).config.setup;
}

test('openContext detects, and an explicit value or empty string wins', () => {
  assert.equal(project('package-lock.json'), 'npm ci --prefer-offline');
  assert.equal(project(null), undefined);
  assert.equal(project('package-lock.json', { setup: 'make deps' }), 'make deps');
  assert.equal(project('package-lock.json', { setup: '' }), '');
});
