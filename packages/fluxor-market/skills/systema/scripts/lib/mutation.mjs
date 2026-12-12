// Mutation score per module (JAVA-1611, ADR 0045: mutation is observed, never a target, and runs in
// Systema sweeps only). Pure: the runner that mutates is injected, so everything here is testable
// over fixture figures. A module the budget did not reach, one nobody changed and one with no
// mutants is "not measured" with its reason, never 0.
import { createHash } from 'node:crypto';

const SURVIVOR_CAP = 200;
const round1 = (n) => Math.round(n * 10) / 10;
const notMeasured = (reason) => ({ measured: false, reason });

/** Stable across a shifted line: the file, the mutator, what it did and the trimmed source line. */
export function survivorId({ file, mutator, desc, lineText }) {
  return createHash('sha1').update([file, mutator, desc ?? '', String(lineText ?? '').trim()].join('\n')).digest('hex').slice(0, 12);
}

/** One module's figures: score = (killed + timed out) over the mutants that could be judged. */
export function moduleMutation({ generated, killed, survived, noCoverage, timedOut, nonViable = 0, runError = 0, survivors = [] }) {
  const eligible = generated - nonViable - runError;
  if (!(eligible > 0)) return notMeasured('no mutants');
  const listed = survivors.slice(0, SURVIVOR_CAP);
  return {
    measured: true,
    score: round1((100 * (killed + timedOut)) / eligible),
    killed, survived, noCoverage, timedOut, generated,
    survivors: listed,
    survivorIds: survivors.map((s) => s.id),
    ...(survivors.length > listed.length ? { survivorsTruncated: survivors.length - listed.length } : {}),
  };
}

const figures = ({ score, killed, survived, noCoverage, timedOut }) => ({ score, killed, survived, noCoverage, timedOut });

/** The tip's row with the base side's figures and each survivor flagged `new` when the base lacks its id. */
export function compare(tip, base) {
  if (!tip?.measured) return tip;
  if (!base?.measured) return { ...tip, baseline: null };
  // the base side's full id list: its listed survivors are capped, and an id past the cap would read as new
  const known = new Set(base.survivorIds ?? base.survivors.map((s) => s.id));
  return { ...tip, baseline: figures(base), survivors: tip.survivors.map((s) => (known.has(s.id) ? s : { ...s, new: true })) };
}

/**
 * Which modules run. `modules` carry `contentKey` (the tip's) and `baseKey` (the merge-base's):
 * a module whose keys differ is changed and runs, smallest source first so the budget reaches as many
 * as possible; one that did not change reuses a cached result or says `unchanged`.
 */
export function planMutation({ modules, cache }) {
  const settled = [];
  const run = [];
  for (const m of modules) {
    if (m.contentKey === m.baseKey) settled.push({ path: m.path, mutation: cache.get(m.contentKey) ?? notMeasured('unchanged') });
    else run.push(m);
  }
  run.sort((a, b) => (a.size ?? 0) - (b.size ?? 0));
  return { settled, run };
}

/**
 * `runOne(module, side)` -> `{ figures, failed }` (`figures` is `moduleMutation`'s input, `side` is
 * `tip` or `base`). A module not started inside the budget is `budget`, a red run is `red`; the base
 * side is reused from the cache by its key, so a second sweep of the same tree runs nothing.
 */
export async function collectMutation({ modules, cache, budgetMs, runOne, now = Date.now }) {
  const { settled, run } = planMutation({ modules, cache });
  const started = now();
  const spent = () => now() - started >= budgetMs;
  const rows = new Map(settled.map((s) => [s.path, s.mutation]));
  for (const m of run) {
    const cached = cache.get(m.contentKey);
    if (cached) { rows.set(m.path, compare(cached, cache.get(m.baseKey))); continue; }
    if (spent()) { rows.set(m.path, notMeasured('budget')); continue; }
    const tipRun = await runOne(m, 'tip');
    if (tipRun.reason) { rows.set(m.path, notMeasured(tipRun.reason)); continue; }
    if (tipRun.failed) { rows.set(m.path, notMeasured('red')); continue; }
    const tip = tipRun.figures ? moduleMutation(tipRun.figures) : notMeasured('no report');
    cache.set(m.contentKey, tip);
    let base = cache.get(m.baseKey);
    if (!base && tip.measured && !spent()) {
      const baseRun = await runOne(m, 'base');
      base = baseRun.failed || !baseRun.figures ? null : moduleMutation(baseRun.figures);
      if (base) cache.set(m.baseKey, base);
    }
    rows.set(m.path, compare(tip, base));
  }
  return rows;
}

/** The coverage-report module rows with each module's `mutation` merged in (a module with none keeps no field). */
export function mergeMutation(report, rows) {
  return { ...report, modules: report.modules.map((m) => (rows.has(m.path) ? { ...m, mutation: rows.get(m.path) } : m)) };
}
