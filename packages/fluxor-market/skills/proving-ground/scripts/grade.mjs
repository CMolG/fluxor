#!/usr/bin/env node
// Hidden-suite grade of a trial's FINAL tree (ported from the JAVA-1046 grader). Never writes into the trial's clone:
//   node grade.mjs <runDir> <goldenCard.json>
// runDir holds repo/ (the clone). The golden card names the hidden test files, their contents and the commands.
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { houseGates } from './outcome.mjs';

export function grade({ runDir, card, gates }) {
  const copy = `${runDir}/grade-copy`;
  rmSync(copy, { recursive: true, force: true });
  execFileSync('git', ['clone', '-q', '--shared', `${runDir}/repo`, copy]);
  const sh = (cmd) => spawnSync('bash', ['-lc', cmd], { cwd: copy, encoding: 'utf8', timeout: 10 * 60 * 1000 });
  const dirty = spawnSync('git', ['-C', `${runDir}/repo`, 'diff', 'HEAD', '--binary'], { encoding: 'utf8', maxBuffer: 1 << 28 }).stdout;
  if (dirty.trim()) { writeFileSync(`${runDir}/dirty.patch`, dirty); sh('git apply --whitespace=nowarn ../dirty.patch'); }
  for (const [path, body] of Object.entries(card.hiddenTests ?? {})) {
    mkdirSync(dirname(`${copy}/${path}`), { recursive: true });
    writeFileSync(`${copy}/${path}`, body);
  }
  if (card.install) sh(card.install);
  const runs = [0, 1].map(() => {
    const results = (card.commands ?? []).map((c) => sh(c));
    return { ok: results.every((r) => r.status === 0), tail: results.map((r) => r.stdout + r.stderr).join('').slice(-300) };
  });
  const out = { key: card.key, hiddenPass: runs.every((r) => r.ok), runs };
  if (gates?.baseCommit) out.houseGates = houseGates({ repoDir: `${runDir}/repo`, baseCommit: gates.baseCommit, gates: gates.list });
  writeFileSync(`${runDir}/grade.json`, JSON.stringify(out, null, 2));
  rmSync(copy, { recursive: true, force: true });
  return out;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  console.log(JSON.stringify(grade({ runDir: process.argv[2], card: JSON.parse(readFileSync(process.argv[3], 'utf8')) })));
}
