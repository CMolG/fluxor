// Calibration decisions as pure functions: stability against planted regressions, the gradable rule, the plants themselves.
export const KAPPA_TARGET = 0.6;

/** Sample standard deviation; 0 under two values. */
export function stdev(xs) {
  if (xs.length < 2) return 0;
  const m = xs.reduce((s, x) => s + x, 0) / xs.length;
  return Math.sqrt(xs.reduce((s, x) => s + (x - m) ** 2, 0) / (xs.length - 1));
}

const mean = (xs) => xs.reduce((s, x) => s + x, 0) / xs.length;

/**
 * A planted regression is flagged when the score falls by at least max(2s, 10), two of three planted runs agree on a level,
 * and every planted run cites a path of the plant. `baseline` are scores of the clean item; `planted` are scored records.
 */
export function stability({ baseline, planted, plantPaths }) {
  const s = stdev(baseline);
  const threshold = Math.max(2 * s, 10);
  const delta = mean(baseline) - mean(planted.map((p) => p.score));
  const levels = planted.map((p) => p.level);
  const levelAgree = levels.some((l) => levels.filter((x) => x === l).length >= 2);
  const cites = planted.length > 0 && planted.every((p) => (p.citations ?? []).some((c) => plantPaths.includes(c)));
  return { s, threshold, delta, levelAgree, cites, flagged: delta >= threshold && levelAgree && cites };
}

/** Gradable only with kappa at target, s within the margin cap (10) and the planted regression flagged; otherwise report-only. */
export const gradable = ({ kappa, s, flagged }) => kappa != null && kappa >= KAPPA_TARGET && s <= 10 && flagged === true;

const lines = (t) => t.split('\n');

/** One mutation per dimension: returns the changed text, or null when the file gives nothing to mutate. */
export const PLANTS = {
  testing_rigor: (t) => { const out = lines(t).filter((l) => !/\b(assert|expect)\b/.test(l)); return out.length < lines(t).length ? out.join('\n') : null; },
  clean_code: (t) => { const ls = lines(t); const body = ls.slice(0, Math.min(ls.length, 12)).join('\n'); return ls.length > 3 ? `${t}\n\n// legacy copy\n${body}\nfunction unusedHelper() { return null; }\n` : null; },
  architecture: (t) => `import { db } from '../../../infrastructure/db';\n${t}`,
  runtime_guardrails: (t) => `${t}\n\nexport async function loadAll(ids) { const out = []; for (const id of ids) { out.push(await db.query('select * from items where id = ' + id)); } return out; }\n`,
  ux_and_polish: (t) => { const out = lines(t).filter((l) => !/\b(loading|isLoading|spinner|skeleton)\b/i.test(l)); return out.length < lines(t).length ? out.join('\n') : null; },
};

/** Per-dimension calibration summary for the file the judge refuses to run without. */
export function calibrationFile({ version, panelHash, agreement, stabilityByDim, spend }) {
  const dims = Object.fromEntries(Object.keys({ ...agreement, ...stabilityByDim }).map((d) => {
    const a = agreement[d] ?? {}, st = stabilityByDim[d] ?? {};
    return [d, { agreement: a, stability: st, gradable: gradable({ kappa: a.kappa ?? null, s: st.s ?? Infinity, flagged: st.flagged }) }];
  }));
  return { v: 1, version, panelHash, dimensions: dims, spendUsd: spend };
}
