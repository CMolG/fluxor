// Technical debt in minutes (SonarQube's model, JAVA-1612). Each finding carries its own
// `debtMinutes`; a module's debt is always the sum of the findings listed under it.

export const DEFAULT_DEBT = {
  ratchet: 30,
  'duplicated-block': 10,
  'complex-function': { base: 5, perPoint: 1 },
  'dead-export': 5,
};

const minutes = (f, table) => {
  const rule = table[f.kind];
  if (rule === undefined) return 0;
  if (typeof rule === 'number') return rule;
  return rule.base + rule.perPoint * Math.max(0, (f.score ?? 0) - (f.threshold ?? 0));
};

/** Findings with `debtMinutes`; a duplicated block's debt is split evenly across its locations. */
export function withDebt(findings, table = DEFAULT_DEBT) {
  const sides = {};
  for (const f of findings) if (f.kind === 'duplicated-block') sides[f.block] = (sides[f.block] ?? 0) + 1;
  return findings.map((f) => {
    const total = minutes(f, { ...DEFAULT_DEBT, ...table });
    return { ...f, debtMinutes: f.kind === 'duplicated-block' ? total / sides[f.block] : total };
  });
}

/** `{ [module]: { smells, debtMinutes } }`, the sum of what is listed under each module. */
export function debtByModule(findings) {
  const out = {};
  for (const f of findings) {
    const row = (out[f.module] ??= { smells: 0, debtMinutes: 0 });
    row.smells += 1;
    row.debtMinutes += f.debtMinutes ?? 0;
  }
  return out;
}
