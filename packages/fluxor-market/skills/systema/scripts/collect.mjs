// Collects the architecture evidence the modularity judge reads: the two measured collectors' JSON and the
// workspace's most connected packages. Prints one JSON object. Node 18, standard library.
//   node collect.mjs [--root <dir>]
import { spawnSync } from 'node:child_process';
import { parseRatchetDebt, parseTopology } from './lib/architecture.mjs';

const args = process.argv.slice(2);
const root = args.includes('--root') ? args[args.indexOf('--root') + 1] : process.cwd();
const TOP = 8;

const run = (cmd, a) => {
  const r = spawnSync(cmd, a, { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (r.status !== 0 || !r.stdout) throw new Error(`${cmd} ${a.join(' ')} failed: ${String(r.stderr).slice(0, 200)}`);
  return r.stdout;
};

const topology = parseTopology(run('python3', ['.harness/skills/topology/topology.py', 'verify', '--json']));
const ratchet = parseRatchetDebt(run('node', ['scripts/architecture.mjs', '--json']));
const hubs = [...ratchet.debt].sort((a, b) => b.count - a.count).slice(0, TOP).map((d) => d.file);

console.log(JSON.stringify({ topology, ratchet: { files: ratchet.files, debt: ratchet.debt.length }, hubs }));
