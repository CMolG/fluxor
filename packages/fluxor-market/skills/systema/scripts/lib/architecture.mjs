// The `architecture` domain (JAVA-1605, rubric v3): pattern-layer and complexity and code-health are
// MEASURED from the real tooling's JSON, modularity is JUDGED (null until a judge's output is given).
// Pure: it reads the text the collectors print, so every figure is testable over fixtures. Officium
// recomputes the score and prices the modifiers; this only reports counts.

const clamp = (n) => Math.max(0, Math.min(100, Math.round(n)));
const EVIDENCE_ROWS = 5;

/** `topology.py verify --json` text -> `{ packages, cycles, violations: [text] }`. */
export function parseTopology(text) {
  const t = JSON.parse(text);
  return { packages: t.packages ?? 0, cycles: t.cycles ?? 0, violations: t.violations ?? [] };
}

/** Runs the topology reader; a failing command or non-JSON output is `{ failed }` (pattern-layer not measured), never a throw. */
export function readTopology(run) {
  try {
    return parseTopology(run());
  } catch (e) {
    return { failed: String(e?.message ?? e).slice(0, 200) };
  }
}

/** `architecture.mjs --json` text -> `{ files, debt: [{ file, check, count }] }`. */
export function parseRatchetDebt(text) {
  const t = JSON.parse(text);
  return { files: t.files ?? 0, debt: t.debt ?? [] };
}

/** Dead exports and types in a `knip --reporter json` text; null (not measured) when knip did not run. */
export function countDeadExports(text) {
  if (text == null) return null;
  return JSON.parse(text).issues?.reduce((n, i) => n + (i.exports?.length ?? 0) + (i.types?.length ?? 0), 0) ?? 0;
}

/** A judge's output `{ score, evidence }` for modularity, or null when none was given. */
export function judgedModularity(judge) {
  if (judge == null || !Number.isFinite(judge.score)) return null;
  return { id: 'modularity', value: clamp(judge.score), source: 'judged', evidence: String(judge.evidence ?? '').slice(0, 500) };
}

const CYCLE = /^CYCLE between workspace packages: (.+)$/;

/** A finding per package cycle the topology names, so a sweep says which cycle a branch added (`architecture:cycle:<chain>`). */
export function cycleFindings(violations) {
  return violations.flatMap((v) => {
    const chain = CYCLE.exec(String(v).split('\n')[0])?.[1];
    if (!chain) return [];
    const first = chain.split(' -> ')[0].replace(/^@[^/]+\//, '');
    return [{ id: `architecture:cycle:${chain.replace(/ /g, '')}`, title: `Package cycle: ${chain}`, path: `packages/${first}/package.json`, evidence: String(v).slice(0, 500) }];
  });
}

/** The architecture domain submission from the parsed collectors. `archunitGreen` is true, false or undefined (not run). */
export function architectureDomain({ topology, ratchet, deadExports = null, judge = null, archunitGreen, quality = null }) {
  const topo = topology.failed === undefined ? topology : { packages: 0, cycles: 0, violations: [] };
  const pattern = topology.failed === undefined ? clamp(100 - 20 * topo.violations.length) : null;
  // `quality` is `{ complexFunctions, duplicatedBlocks }` of the same run, or null when its instruments did not run (JAVA-1612, formula 4).
  const complexFns = quality?.complexFunctions ?? 0;
  const blocks = quality?.duplicatedBlocks ?? 0;
  const complexity = ratchet.files === 0 ? null : clamp(100 * (1 - (ratchet.debt.length + complexFns) / ratchet.files));
  const health = ratchet.files === 0 ? null : clamp(100 * (1 - Math.min(1, (ratchet.debt.length + (deadExports ?? 0) + blocks) / ratchet.files)));
  const measured = (id, value, evidence) => ({ id, value, source: 'measured', evidence });
  const modularity = judgedModularity(judge) ?? { id: 'modularity', value: null, source: 'judged', evidence: 'no judge output' };
  const top = [...ratchet.debt].sort((a, b) => b.count - a.count).slice(0, EVIDENCE_ROWS);
  return {
    domain: 'architecture',
    subMetrics: [
      measured('pattern-layer', pattern, topology.failed === undefined ? `${topo.violations.length} topology violation(s) over ${topo.packages} packages` : `not measured: topology.py verify --json failed (${topology.failed})`),
      modularity,
      measured('complexity', complexity, `${ratchet.debt.length} of ${ratchet.files} files over a ratchet bar + ${quality ? complexFns : 'unmeasured'} functions over the cognitive-complexity threshold`),
      measured('code-health', health, `${ratchet.debt.length} ratchet debt + ${deadExports ?? 'unmeasured'} dead exports + ${quality ? blocks : 'unmeasured'} duplicated blocks over ${ratchet.files} files`),
    ],
    modifiers: [
      ...(topo.cycles > 0 ? [{ id: 'package-cycle', count: topo.cycles }] : []),
      ...(archunitGreen === true ? [{ id: 'archunit-green', count: 1 }] : []),
    ],
    highlights: topology.failed === undefined ? [{ id: 'architecture:packages', title: `${topo.packages} packages, ${topo.cycles} cycle(s)`, evidence: 'topology.py verify --json' }] : [],
    insights: [
      ...topo.violations.slice(0, EVIDENCE_ROWS).map((v, i) => ({ id: `architecture:violation:${i}`, title: String(v).split('\n')[0].slice(0, 200), evidence: String(v).slice(0, 500) })),
      ...top.map((d) => ({ id: `architecture:ratchet:${d.file}`, title: `${d.file} is over ${d.check}`, path: d.file, evidence: `${d.check}: ${d.count}` })),
    ],
    findings: cycleFindings(topo.violations),
  };
}
