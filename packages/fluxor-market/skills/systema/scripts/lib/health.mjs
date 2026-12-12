// Code health figures for the Coverage view (JAVA-1604): ratchet debt and dead exports per module.
// Pure: it reads the text of `architecture.mjs --json` and `knip --reporter json`. Findings carry
// stable ids so "no new ratchet debt" is a set difference against the baseline's findings.

/** The module a repo-relative file belongs to: the longest module path that prefixes it, else its top folder. */
export function moduleOf(file, modulePaths) {
  const hit = modulePaths.filter((p) => file === p || file.startsWith(`${p}/`)).sort((a, b) => b.length - a.length)[0];
  return hit ?? file.split('/')[0];
}

/** `architecture.mjs --json` text -> findings `{ id, kind: 'ratchet', module, file, check }`. */
export function parseRatchet(text, modulePaths = []) {
  return JSON.parse(text).debt.map(({ file, check }) => ({
    id: `ratchet:${file}`,
    kind: 'ratchet',
    module: moduleOf(file, modulePaths),
    file,
    check,
  }));
}

/** `knip --reporter json` text (one workspace) -> findings `{ id, kind: 'dead-export', ... }`. */
export function parseKnip(text, modulePaths = []) {
  const { issues = [] } = JSON.parse(text);
  return issues.flatMap((issue) =>
    [...(issue.exports ?? []), ...(issue.types ?? [])].map(({ name }) => ({
      id: `dead-export:${issue.file}#${name}`,
      kind: 'dead-export',
      module: moduleOf(issue.file, modulePaths),
      file: issue.file,
      name,
    })),
  );
}

/** Counts per module: `{ [module]: { ratchet, deadExports } }`. */
export function countByModule(findings) {
  const out = {};
  for (const f of findings) {
    const row = (out[f.module] ??= { ratchet: 0, deadExports: 0 });
    if (f.kind === 'ratchet') row.ratchet += 1;
    else row.deadExports += 1;
  }
  return out;
}

/** Ratchet findings present now that the baseline did not have. */
export function newRatchetDebt(baseline, sweep) {
  const had = new Set(baseline.filter((f) => f.kind === 'ratchet').map((f) => f.id));
  return sweep.filter((f) => f.kind === 'ratchet' && !had.has(f.id));
}
