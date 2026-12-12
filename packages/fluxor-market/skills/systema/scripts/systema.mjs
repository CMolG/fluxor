#!/usr/bin/env node
// systema open [--branch <b>] [--base <ref>] [--json] | systema snapshot <ref> [--json]
//   | systema sweep [--branch <b>] [--tip <sha>] [--base <ref>] [--json] | systema close <branch> --merge-commit <sha> [--json]
// Standard-library Node 18. Exit 0 and one line when Officium cannot be reached: a baseline never fails a loop.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { availableParallelism, homedir, hostname } from 'node:os';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { coverageWithSidecar } from './lib/coverage-run.mjs';
import { mergeQuality, quality, sourceLines } from './lib/quality-run.mjs';
import { measureSweep, measurementCutoff, runInstrument } from './lib/measurement.mjs';
import { mutationRows } from './lib/mutation-run.mjs';

import { open, snapshot } from './lib/baseline.mjs';
import { architectureDomain, countDeadExports, parseRatchetDebt, readTopology } from './lib/architecture.mjs';
import { collectGraph } from './lib/graph.mjs';
import { close, describe, sweep } from './lib/sweep.mjs';
import { credential, systemaClient } from './lib/client.mjs';

const args = process.argv.slice(2);
const command = args.shift();
const flag = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
const json = args.includes('--json');
const root = process.cwd();
const cacheRoot = join(process.env.XDG_CACHE_HOME ?? join(homedir(), '.cache'), 'systema');
const deadline = Number(process.env.SYSTEMA_SWEEP_DEADLINE_MS) || undefined;
const cutoff = deadline === undefined ? Number(process.env.SYSTEMA_DEADLINE_MS) || undefined : measurementCutoff({ deadline });
const git = (a) => execFileSync('git', a, { cwd: root, encoding: 'utf8', maxBuffer: 1 << 28 }).trim();

function config() {
  try {
    return JSON.parse(readFileSync(join(root, '.harness', 'config', 'systema.json'), 'utf8'));
  } catch {
    return {};
  }
}

/** Stryker's vitest runner as this checkout resolves it; none installed means the TypeScript side reports "red". */
function strykerPlugins() {
  try {
    return [createRequire(join(root, 'package.json')).resolve('@stryker-mutator/vitest-runner')];
  } catch {
    return [];
  }
}

/** A command's stdout even when it exits 1 (a topology with violations still prints its JSON). */
async function run(cmd, args, until = cutoff) {
  const result = await runInstrument([cmd, ...args], { cwd: root, cutoff: until, capture: true });
  if (!result.stdout) throw new Error(result.reason ?? `${cmd} printed nothing`);
  return result.stdout;
}

/** The modularity judge's last output (`.harness/config/systema-judge-architecture.json`), or null. */
function readJudge() {
  try {
    return JSON.parse(readFileSync(join(root, '.harness', 'config', 'systema-judge-architecture.json'), 'utf8'));
  } catch {
    return null;
  }
}

let ratchetOutput;
let qualityCounts = null;
/** `architecture.mjs --json`, run once for the ratchet findings and the architecture domain. */
const ratchetJson = () => (ratchetOutput ??= run('node', ['scripts/architecture.mjs', '--json']));

const say = (value, line) => console.log(json ? JSON.stringify(value) : line);

/** The coverage-report with duplication, complexity and debt merged in (JAVA-1612). */
async function withQuality(report, tools) {
  let ratchetText = null;
  try { ratchetText = await ratchetJson(); } catch { /* the instrument is then reported as not measured */ }
  const q = await quality({
    modulePaths: report.modules.map((m) => m.path),
    javaModules: report.modules.filter((m) => m.path.startsWith('javadaba-api/')).map((m) => m.path),
    ratchetText, run: tools.run, read: tools.read, write: tools.write, root, tmp: tools.tmp, config: config(),
    sources: () => sourceLines({ files: git(['ls-files']).split('\n'), read: tools.read }),
  });
  const count = (kind) => q.findings.filter((f) => f.kind === kind).length + (q.truncated[kind] ?? 0);
  const ran = (k) => q.instruments[k]?.measured === true;
  qualityCounts = ran('duplication') && ran('complexity-ts') && ran('complexity-java')
    ? { complexFunctions: count('complex-function'), duplicatedBlocks: Math.ceil(count('duplicated-block') / 2) }
    : null;
  return mergeQuality(report, q);
}

async function main() {
  if (!['open', 'snapshot', 'sweep', 'close'].includes(command)) {
    console.log('usage: systema open|sweep [--branch <b>] [--base <ref>] [--json] | systema snapshot <ref> [--json] | systema close <branch> --merge-commit <sha>');
    return command === '--help' || command === undefined ? 0 : 2;
  }
  const cred = credential({ root });
  if (cred.reason) {
    say({ skipped: cred.reason }, `Systema skipped: ${cred.reason}.`);
    return 0;
  }
  const deps = {
    git,
    call: systemaClient(cred, undefined, deadline),
    machine: hostname(),
    readAttestation: () => readFileSync(join(root, '.ci', 'local-tests.json'), 'utf8'),
    coverage: args.includes('--no-coverage') ? undefined : async (sha, { base } = {}) => {
      const tools = {
        sha,
        root,
        head: git(['rev-parse', 'HEAD']),
        git,
        list: (dir, name) => git(['ls-files', dir]).split('\n').filter((f) => f.endsWith(`/${name}`) || f.endsWith(name)),
        exists: (d) => existsSync(join(root, d)),
        run: (argv, o = {}) => runInstrument(argv, { ...o, cwd: resolve(root, o.cwd ?? '.') }),
        read: (f) => { try { return readFileSync(isAbsolute(f) ? f : join(root, f), 'utf8'); } catch { return null; } },
        write: (f, text) => { mkdirSync(dirname(f), { recursive: true }); writeFileSync(f, text); },
        tmp: (mkdirSync(join(cacheRoot, 'work'), { recursive: true }), mkdtempSync(join(cacheRoot, 'work', 'run-'))),
      };
      try {
        const onTip = sha === tools.head;
        const withMutation = command === 'sweep' && base && !args.includes('--no-mutation');
        return await measureSweep({
          tools, env: process.env, config: config(), cutoff, onTip, cores: availableParallelism(),
          coverage: (phase, budgetMinutes) => coverageWithSidecar({ ...phase, cacheDir: join(cacheRoot, 'coverage'), budgetMinutes }),
          quality: !args.includes('--no-quality') && (deadline === undefined || onTip) ? withQuality : undefined,
          mutation: withMutation ? (phase, budgetMinutes, threads) => mutationRows({
            ...phase, base, threads, budgetMinutes, cacheDir: join(cacheRoot, 'mutation'), plugins: strykerPlugins(),
            cleanup: (argv) => tools.run(argv, { cutoff: deadline }),
          }).catch(() => null) : undefined,
        });
      } finally {
        rmSync(tools.tmp, { recursive: true, force: true });
      }
    },
    architecture: args.includes('--no-architecture') ? undefined : async () => {
      const topology = await run('python3', ['.harness/skills/topology/topology.py', 'verify', '--json']);
      return architectureDomain({
        topology: readTopology(() => topology),
        ratchet: parseRatchetDebt(await ratchetJson()),
        deadExports: countDeadExports(null),
        judge: readJudge(),
        quality: qualityCounts,
      });
    },
    graph: async (sha) => collectGraph({
      topology: JSON.parse(await run('python3', ['.harness/skills/topology/topology.py', 'graph'])),
      fs: { list: (d) => readdirSync(join(root, d)), read: (f) => readFileSync(join(root, f), 'utf8') },
      composeFiles: config().composeFiles ?? [],
      git,
      sha,
    }),
  };
  try {
    if (command === 'snapshot') {
      const ref = args.find((a) => !a.startsWith('--'));
      if (!ref) return (console.error('snapshot needs a ref'), 2);
      const r = await snapshot({ ref, ...deps });
      say(r, `Snapshot ${r.snapshot.id} ${r.reused ? 'reused' : 'taken'}: ${r.snapshot.status}.`);
      return 0;
    }
    if (command === 'close') {
      const name = args.find((a) => !a.startsWith('--'));
      const mergeCommit = flag('--merge-commit');
      if (!name || !mergeCommit) return (console.error('close needs a branch and --merge-commit'), 2);
      const r = await close({ branch: name, mergeCommit, ...deps });
      say(r, `Branch ${name} closed as merged at ${mergeCommit.slice(0, 9)}.`);
      return 0;
    }
    const branch = flag('--branch') ?? git(['rev-parse', '--abbrev-ref', 'HEAD']);
    if (command === 'sweep') {
      const r = await sweep({
        branch, tip: flag('--tip'), requestId: process.env.AUTOLOOP_SWEEP_REQUEST,
        baseRef: flag('--base') ?? config().baseRef ?? 'origin/main', ...deps, gate: config().gate,
      });
      say(r, describe(r));
      return 0;
    }
    const r = await open({ branch, baseRef: flag('--base') ?? config().baseRef ?? 'origin/main', ...deps });
    say(r, `Branch ${branch} opened; baseline ${r.snapshot.id} ${r.reused ? 'reused' : 'taken'}: ${r.snapshot.status}.`);
    return 0;
  } catch (err) {
    say({ failed: String(err.message ?? err) }, `Systema failed: ${err.message ?? err}`);
    return 0;
  }
}

process.exitCode = await main();
