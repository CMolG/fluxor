// The thin runner behind the mutation collector (JAVA-1611): keys each module at the tip and at the
// merge-base, mutates the ones that changed and hands `collectMutation` the figures. Git, the
// filesystem and the process runner are injected. Nothing is written into the tree: reports, the
// sandbox and the base worktree live under `tmp`, and results are cached outside it.
import { createHash } from 'node:crypto';

import { collectMutation, survivorId } from './mutation.mjs';
import { contentKey, discover } from './coverage-run.mjs';
import { parsePitRows, parseStrykerMutants, pitArgv, strykerConfig } from './mutation-tools.mjs';

const UNKILLED = new Set(['SURVIVED', 'NO_COVERAGE']);
const NODE_SOURCES = { 'scripts/test': 'scripts/lib', 'packages/fluxor-market/skills/systema/tests': 'packages/fluxor-market/skills/systema/scripts' };

/** One result file per key under `dir`: a second sweep of the same trees reads instead of mutating. */
export function fileCache({ dir, read, write }) {
  const file = (key) => `${dir}/${createHash('sha256').update(key).digest('hex')}.json`;
  return {
    get: (key) => { const text = read(file(key)); return text ? JSON.parse(text) : undefined; },
    set: (key, value) => write(file(key), JSON.stringify(value)),
  };
}

/** Mutants into `moduleMutation`'s input; the unkilled ones become survivors with a shift-proof id. */
export function figuresOf(mutants) {
  const count = (s) => mutants.filter((m) => m.status === s).length;
  const survivors = mutants.filter((m) => UNKILLED.has(m.status)).map((m) => ({ id: survivorId(m), file: m.file, line: m.line, mutator: m.mutator, desc: m.desc }));
  return {
    generated: mutants.filter((m) => m.status !== 'IGNORED').length,
    killed: count('KILLED'), survived: count('SURVIVED'), noCoverage: count('NO_COVERAGE'), timedOut: count('TIMED_OUT'),
    nonViable: count('NON_VIABLE'), runError: count('RUN_ERROR') + count('MEMORY_ERROR'), survivors,
  };
}

const commonPackage = (files, root) => {
  const parts = files.map((f) => f.slice(root.length + 1).replace(/\.java$/, '').split('/').slice(0, -1));
  const first = parts[0] ?? [];
  const shared = first.filter((seg, i) => parts.every((p) => p[i] === seg));
  return `${shared.join('.')}.*`;
};

async function mutateJava({ m, dir, out, run, read, threads, list }) {
  const root = `${m.path}/src/main/java`;
  const targetClasses = [commonPackage(list(root, '.java'), root)];
  const r = await run(['./mvnw', ...pitArgv({ module: m.path, targetClasses }, { threads }), `-DreportsDirectory=${out}`], { cwd: `${dir}/javadaba-api` });
  if (r.reason) return { reason: r.reason };
  const csv = read(`${out}/mutations.csv`);
  const mutants = csv ? parsePitRows(csv).map((x) => {
    const file = `${root}/${x.klass.split('$')[0].replaceAll('.', '/')}.java`;
    return { ...x, file, lineText: (read(`${dir}/${file}`) ?? '').split('\n')[x.line - 1] ?? '' };
  }) : null;
  return { failed: !r.ok, figures: mutants && figuresOf(mutants) };
}

async function mutateStryker({ m, dir, out, run, read, write, plugins, cache, command }) {
  const cfg = `${out}/stryker.json`;
  write(cfg, JSON.stringify(strykerConfig({ mutate: m.mutate, out, plugins, incrementalFile: `${cache}/stryker/${m.path.replace(/\//g, '_')}.json`, command })));
  const r = await run(['pnpm', 'exec', 'stryker', 'run', cfg], { cwd: `${dir}/${command ? '.' : m.path}` });
  if (r.reason) return { reason: r.reason };
  const report = read(`${out}/stryker-report.json`);
  return { failed: !r.ok, figures: report ? figuresOf(parseStrykerMutants(JSON.parse(report))) : null };
}

/** The changed non-test source files a `node --test` folder covers, between `base` and `sha`. */
export function changedSources({ git, base, sha, testDir }) {
  const root = NODE_SOURCES[testDir];
  if (!root) return [];
  return git(['diff', '--name-only', base, sha, '--', root]).split('\n').filter((f) => /\.mjs$/.test(f) && !/\.test\./.test(f));
}

const sizeOf = (git, sha, path) => git(['ls-tree', '-r', '-l', sha, path]).split('\n').filter(Boolean).reduce((n, row) => n + (Number(row.split(/\s+/)[3]) || 0), 0);

/** The mutation rows by module path, or null when `sha` is not what the tree holds. */
export async function mutationRows({ sha, base, head, git, list, exists, run, read, write, tmp, cacheDir, plugins, threads = 1, budgetMinutes = 30, now, cleanup = run }) {
  if (sha !== head || !base) return null;
  const modules = discover({ list, exists }).map((m) => ({
    ...m, contentKey: contentKey({ git, sha, path: m.path }), baseKey: contentKey({ git, sha: base, path: m.path }), size: sizeOf(git, sha, m.path),
  }));
  const cache = fileCache({ dir: cacheDir, read, write });
  const worktree = `${tmp}/base`;
  let added = false;
  const sideDir = async (side) => {
    if (side === 'tip') return { dir: '.' };
    if (added) return { dir: worktree };
    const result = await run(['git', 'worktree', 'add', '--detach', worktree, base]);
    added = result.ok;
    return result.ok ? { dir: worktree } : { reason: result.reason ?? 'base checkout failed' };
  };
  const runOne = async (m, side) => {
    const { dir, reason } = await sideDir(side);
    if (reason) return { reason };
    const out = `${tmp}/${side}/${m.path.replace(/\//g, '_')}`;
    if (m.language === 'java') return mutateJava({ m, dir, out, run, read, threads, list });
    if (m.language === 'ts') return mutateStryker({ m: { ...m, mutate: ['src/**/*.{ts,tsx}', '!src/**/*.{test,spec}.{ts,tsx}'] }, dir, out, run, read, write, plugins, cache: cacheDir });
    const sources = changedSources({ git, base, sha, testDir: m.path });
    if (!sources.length) return { reason: 'no changed source' };
    return mutateStryker({ m: { ...m, mutate: sources }, dir, out, run, read, write, plugins, cache: cacheDir, command: `node --test ${m.path}` });
  };
  try {
    return await collectMutation({ modules, cache, budgetMs: budgetMinutes * 60_000, runOne, now });
  } finally {
    if (added) await cleanup(['git', 'worktree', 'remove', '--force', worktree]);
  }
}
