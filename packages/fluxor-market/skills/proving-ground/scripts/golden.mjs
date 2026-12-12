#!/usr/bin/env node
// Golden set tool: verify a card's grader (red at the base twice, green at the card's own result twice),
// seal the held-out list, and check the index.
//   node golden.mjs verify <id>|--all [--dir .harness/golden/v1] [--repo <git dir>]
//   node golden.mjs seal [--check] [--dir ...] [--archive <file>]
//   node golden.mjs index [--dir ...]
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { grade } from './grade.mjs';
import { cardSeal, checkIndex, sealOf, sha256 } from './golden-lib.mjs';

const git = (cwd, ...a) => execFileSync('git', ['-c', 'user.name=golden', '-c', 'user.email=golden@local', ...a], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const readJson = (p) => JSON.parse(readFileSync(p, 'utf8'));

/** The grader of one card as `grade()` takes it: commands and install from grader.mjs, hidden files from hidden/. */
export async function loadGrader(cardDir, key) {
  const mod = await import(pathToFileURL(join(cardDir, 'grader.mjs')).href);
  const hidden = { ...(mod.hiddenTests ?? {}) };
  const walk = (rel) => {
    const dir = join(cardDir, 'hidden', rel);
    for (const name of readdirSync(dir)) {
      const r = rel ? `${rel}/${name}` : name;
      if (statSync(join(cardDir, 'hidden', r)).isDirectory()) walk(r);
      else hidden[r] = readFileSync(join(cardDir, 'hidden', r), 'utf8');
    }
  };
  if (existsSync(join(cardDir, 'hidden'))) walk('');
  return { key, install: mod.install, commands: mod.commands ?? [], hiddenTests: hidden };
}

/** Red at `baseCommit` twice, then green after the card's `resultCommits` twice. A judge-only card is skipped. */
export async function verifyCard({ cardDir, repo }) {
  const golden = readJson(join(cardDir, 'golden.json'));
  if (golden.grader === 'judge-only') return { id: golden.id, skipped: 'judge-only' };
  const card = await loadGrader(cardDir, golden.id);
  const runDir = mkdtempSync(join(tmpdir(), `golden-${golden.id}-`));
  try {
    git(runDir, 'clone', '-q', '--shared', '--no-checkout', repo, 'repo');
    const work = join(runDir, 'repo');
    git(work, 'checkout', '-q', '--detach', golden.baseCommit);
    const red = grade({ runDir, card });
    // The result is the card's last commit as it stands: a cherry-pick of the list can conflict when other cards interleave.
    const last = (golden.resultCommits ?? []).at(-1);
    if (last) git(work, 'checkout', '-q', '--detach', last);
    // The base's install must not leak into the result's: pnpm refuses to reshape a node_modules it did not just create.
    git(work, 'clean', '-fdxq');
    const green = grade({ runDir, card });
    const redOk = !red.hiddenPass && red.runs.every((r) => !r.ok);
    const greenOk = green.hiddenPass && green.runs.every((r) => r.ok);
    return { id: golden.id, red: redOk, green: greenOk, ok: redOk && greenOk, tail: greenOk ? '' : green.runs[0].tail };
  } finally {
    rmSync(runDir, { recursive: true, force: true });
  }
}

const heldOutDirs = (dir, index) => index.cards.filter((c) => c.heldOut).map((c) => join(dir, c.id));

export function sealIndex({ dir, archive }) {
  const index = readJson(join(dir, 'index.json'));
  const entries = heldOutDirs(dir, index).map(cardSeal);
  return sealOf(entries, archive ? sha256(readFileSync(archive)) : null);
}

async function main() {
  const [cmd, ...a] = process.argv.slice(2);
  const flag = (n, d) => (a.includes(n) ? a[a.indexOf(n) + 1] : d);
  const dir = flag('--dir', '.harness/golden/v1');
  if (cmd === 'index') {
    const problems = checkIndex(readJson(join(dir, 'index.json')));
    console.log(problems.length ? problems.join('\n') : 'index ok');
    process.exit(problems.length ? 1 : 0);
  } else if (cmd === 'seal') {
    const hex = sealIndex({ dir, archive: flag('--archive') });
    const stored = readJson(join(dir, 'index.json')).heldOutSeal;
    if (a.includes('--check')) { console.log(stored === `sha256:${hex}` ? 'seal ok' : `seal differs: ${hex}`); process.exit(stored === `sha256:${hex}` ? 0 : 1); }
    console.log(`sha256:${hex}`);
  } else if (cmd === 'verify') {
    const repo = flag('--repo', process.cwd());
    const ids = a[0] === '--all' ? readJson(join(dir, 'index.json')).cards.filter((c) => !c.heldOut).map((c) => c.id) : [a[0]];
    let bad = 0;
    for (const id of ids) {
      const r = await verifyCard({ cardDir: join(dir, id), repo });
      console.log(JSON.stringify(r));
      if (r.ok === false) bad += 1;
    }
    process.exit(bad ? 1 : 0);
  } else {
    console.error('usage: golden.mjs verify|seal|index ...');
    process.exit(2);
  }
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) await main();
