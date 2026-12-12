#!/usr/bin/env node
// Builds one golden card folder from a JAVA-1758 screen record (the card's own tests are the hidden suite):
//   node golden-from-screen.mjs <KEY> <id> --bench ~/bench/1758 --out .harness/golden/v1 [--category fix] [--ui] [--under] [--source pool]
// card.md = the card text exactly as the 1758 census saved it; hidden/ = the card's test files as they are at the card's
// last commit; grader.mjs = the commands the 1758 runner used; golden.json records base and result commits so the
// result is reproducible without ~/bench. `golden.mjs verify <id>` then proves red/green twice.
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';

const readJson = (p) => JSON.parse(readFileSync(p, 'utf8'));
const git = (cwd, ...a) => execFileSync('git', ['-C', cwd, ...a], { encoding: 'utf8', maxBuffer: 1 << 26, stdio: ['ignore', 'pipe', 'pipe'] });

export async function buildCard({ key, id, bench, out, category, ui = false, under = false, source = 'pool' }) {
  const { commands, INSTALL, needsInstall } = await import(pathToFileURL(join(bench, 'runner.mjs')).href);
  const screen = readJson(join(bench, 'git-screen.json')).cards.find((c) => c.key === key);
  const card = readJson(join(bench, 'cards', `${key}.json`));
  const verdict = readJson(join(bench, 'runs', 'screen', `${key}.json`));
  if (!screen || !verdict.pass) throw new Error(`${key} did not pass the 1758 screen`);
  const pool = join(bench, 'pool-repo');
  const tests = screen.testFiles.map((t) => t.path);
  const last = screen.commits.at(-1);
  const dir = join(out, id);
  rmSync(dir, { recursive: true, force: true });
  for (const t of tests) {
    mkdirSync(dirname(join(dir, 'hidden', t)), { recursive: true });
    writeFileSync(join(dir, 'hidden', t), git(pool, 'show', `${last}:${t}`));
  }
  // The runner looks for the nearest package.json/pom.xml/mvnw: lay out just those marker files as they are at the result commit.
  const wt = mkdtempSync(join(tmpdir(), 'golden-markers-'));
  for (const f of git(pool, 'ls-tree', '-r', '--name-only', last).split('\n').filter((p) => /(^|\/)(package\.json|pom\.xml|mvnw)$/.test(p))) {
    mkdirSync(dirname(join(wt, f)), { recursive: true });
    writeFileSync(join(wt, f), '');
  }
  const cmds = commands(wt, tests);
  rmSync(wt, { recursive: true, force: true });
  writeFileSync(join(dir, 'card.md'), `# ${card.title}\n\n${card.description}\n`);
  writeFileSync(join(dir, 'grader.mjs'), [
    `// ${id} (${key}): the card's own tests, run as the JAVA-1758 runner ran them. Hidden files sit in hidden/.`,
    `export const install = ${needsInstall(tests) ? JSON.stringify(INSTALL) : 'undefined'};`,
    `export const commands = ${JSON.stringify(cmds, null, 2)};`, ''].join('\n'));
  const record = {
    v: 1, id, sourceKey: key, baseCommit: screen.parentOfFirst, resultCommits: screen.commits, phase: 'action',
    kind: card.category === 'bug' ? 'fix' : 'feature', grader: 'stated-only', statedChecks: tests.map((t) => `${t} passes`),
    heldOut: false, revision: 1, lineage: { authoredFrom: key, revision: 1, retiredAt: null },
    mix: { category: card.category, ui, underSpecified: under, source },
  };
  if (category) record.kind = category;
  writeFileSync(join(dir, 'golden.json'), `${JSON.stringify(record, null, 2)}\n`);
  return record;
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const a = process.argv.slice(2);
  const flag = (n, d) => (a.includes(n) ? a[a.indexOf(n) + 1] : d);
  const r = await buildCard({ key: a[0], id: a[1], bench: flag('--bench'), out: flag('--out'), category: flag('--category'), ui: a.includes('--ui'), under: a.includes('--under'), source: flag('--source', 'pool') });
  console.log(JSON.stringify(r));
}
