import { mkdtempSync } from '../../../tools/test-fixtures/temp-dir.mjs';
import { after } from 'node:test';
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { quote } from '../scripts/lib/shell-quote.mjs';

export const branch = 'feat/remote-only';
export const request = (n) => `6f1c2f0e-8b1a-4b53-9c1d-0a1b2c3d4e${String(n).padStart(2, '0')}`;

export function sweepFixture({
  setup = '', sweep = `node -e "console.log(JSON.stringify({verdict:{domains:[]}}))" --`, cpus = 1, size = 1,
} = {}) {
  const distro = process.platform === 'win32' ? process.env.AUTOLOOP_TEST_WSL_DISTRO : null;
  const wsl = (...args) => execFileSync('wsl.exe', ['-d', distro, '--', ...args], { encoding: 'utf8' }).trim();
  const scratch = distro ? wsl('mktemp', '-d', '/tmp/autoloop-sweep-test.XXXXXXXX') : mkdtempSync(join(tmpdir(), 'autoloop-sweep-test-'));
  if (distro) after(() => wsl('rm', '-rf', '--', scratch));
  const fs = (p) => distro ? `\\\\wsl.localhost\\${distro}${p.replaceAll('/', '\\')}` : p;
  const git = (...args) => distro
    ? wsl('git', ...args)
    : execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const root = `${scratch}/root`;
  const source = `${scratch}/source`;
  git('init', '-q', '-b', 'main', source);
  git('-C', source, '-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-qm', 'base', '--allow-empty');
  git('clone', '-q', '--single-branch', '--branch', 'main', source, root);
  git('-C', source, 'switch', '-qc', branch);
  git('-C', source, '-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-qm', 'topic', '--allow-empty');
  const tip = git('-C', source, 'rev-parse', 'HEAD');
  const harness = `${root}/.harness/config`;
  const config = {
    setup, worktreeRoot: scratch, worktreePrefix: 'loop-', remoteSwitch: { sweepCommand: sweep },
    runQueue: { cpus, size },
  };
  mkdirSync(fs(harness), { recursive: true });
  writeFileSync(fs(`${harness}/autoloop.json`), JSON.stringify(config));
  const file = new URL('../scripts/autoloop.mjs', import.meta.url);
  const script = distro ? '/' + file.pathname.split('/').slice(2).join('/') : fileURLToPath(file);
  const cli = `node ${quote(decodeURIComponent(script))}`;
  return { ctx: { config: { ...config, cli }, root, stateDir: `${root}/.git/autoloop`, fs, distro }, config, fs, git, scratch, tip };
}
