// `sweep` and `close`: compare a control branch's tip with the current merge-base, and close a merged branch.
import { snapshot } from './baseline.mjs';

const VERDICTS = new Set(['REGRESSED', 'IMPROVED', 'UNCHANGED', 'NOT_MEASURED']);

const displayableFinding = (finding) => typeof finding?.title === 'string';

const short = (sha) => String(sha).slice(0, 9);

/** The coverage report's module paths that the diff touched. */
export function changedModules(diff, modules) {
  const files = diff.split('\n').filter(Boolean);
  return modules.filter((m) => files.some((f) => f.startsWith(`${m}/`)));
}

/** Snapshots the tip and its merge-base (both reuse by tree), records the sweep and returns Officium's verdict. */
export async function sweep({ branch, tip: given, requestId, baseRef, git, call, readAttestation, machine, now, graph, coverage, architecture, gate }) {
  const tip = given ?? git(['rev-parse', branch]);
  const base = git(['merge-base', baseRef, tip]);
  const deps = { git, call, readAttestation, machine, now, graph, coverage, architecture };
  const baseline = await snapshot({ ref: base, ...deps });
  const swept = await snapshot({ ref: tip, base, ...deps });
  const changed = changedModules(git(['diff', '--name-only', `${base}..${tip}`]) ?? '', swept.coverageModules ?? []);
  const mutation = (swept.mutation ?? []).filter((m) => changed.includes(m.path));
  const newFindings = newQualityFindings(baseline.findings, swept.findings);
  const verdict = await call('GET', `/snapshots:compare?baseline=${baseline.snapshot.id}&sweep=${swept.snapshot.id}`);
  if (!Array.isArray(verdict?.domains) || !verdict.domains.every((domain) =>
    typeof domain?.domain === 'string' && domain.domain.length > 0 && VERDICTS.has(domain.verdict) &&
    (domain.verdict !== 'REGRESSED' ||
      (Array.isArray(domain.newFindings) && domain.newFindings.every(displayableFinding))))) {
    throw new Error('the sweep comparison returned an invalid verdict');
  }
  const recorded = await call('POST', '/branches:recordSweep', {
    ...(requestId ? { requestId } : {}),
    name: branch, sweepId: swept.snapshot.id, baseRef: base, baseSnapshotId: baseline.snapshot.id,
    changedModules: changed,
    ...(gate?.coverageDropPoints === undefined ? {} : { coverageDropPoints: gate.coverageDropPoints }),
    ...(gate?.mutationScore === undefined ? {} : { mutationScore: gate.mutationScore }),
    ...(gate?.noNewDuplicatedBlock === undefined ? {} : { noNewDuplicatedBlock: gate.noNewDuplicatedBlock }),
    ...(gate?.noNewComplexFunction === undefined ? {} : { noNewComplexFunction: gate.noNewComplexFunction }),
  });
  const opened = recorded?.baseRef;
  const baseMoved = Boolean(opened) && opened !== base;
  return { branch, tip, baseRef: base, baseMoved, openedBaseRef: opened ?? null, baseline: baseline.snapshot, sweep: swept.snapshot, verdict, mutation,
    ...(swept.coverageNotMeasured ? { coverageNotMeasured: swept.coverageNotMeasured } : {}),
    newFindings };
}

/** Duplicated blocks and complex functions the sweep has that the baseline did not; none when the baseline was not re-measured. */
export function newQualityFindings(before, after) {
  if (!before || !after) return [];
  const known = new Set(before.map((f) => f.id));
  return after.filter((f) => (f.kind === 'duplicated-block' || f.kind === 'complex-function') && !known.has(f.id));
}

/** One line per regressed domain, its new findings, and the baseline used. */
export function describe(r) {
  const regressed = r.verdict.domains.filter((d) => d.verdict === 'REGRESSED');
  const moved = r.baseMoved ? ` (the branch merged main since it opened at ${short(r.openedBaseRef)})` : '';
  const lines = [`Sweep of ${r.branch} compared with merge-base ${short(r.baseRef)}${moved}: ${regressed.length ? `${regressed.length} regressed` : 'no regression'}.`];
  for (const d of regressed) {
    lines.push(`  ${d.domain}: ${d.baselineScore} -> ${d.sweepScore}`);
    for (const f of d.newFindings) lines.push(`    new: ${f.title} (${f.evidence})`);
  }
  for (const m of r.mutation ?? []) {
    const fresh = m.survivors.filter((s) => s.new).length;
    lines.push(`  mutation ${m.path}: ${m.baseline ? `${m.baseline.score} -> ` : ''}${m.score}, ${fresh} new survivors`);
  }
  for (const f of r.newFindings ?? []) {
    lines.push(f.kind === 'duplicated-block'
      ? `  new duplicated block: ${f.file}:${f.start}-${f.end} and ${f.other.file}:${f.other.start}-${f.other.end} (${f.lines} lines)`
      : `  new complex function: ${f.function} in ${f.file}:${f.line} (score ${f.score}, threshold ${f.threshold})`);
  }
  return lines.join('\n');
}

/** Closes a merged branch with the commit it landed as and that commit's tree. */
export async function close({ branch, mergeCommit, git, call }) {
  const mergeTree = git(['rev-parse', `${mergeCommit}^{tree}`]);
  return call('POST', '/branches:close', { name: branch, status: 'merged', mergeCommit, mergeTree });
}
