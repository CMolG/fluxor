// Agreement between a judge and known outcomes: kappa, sensitivity, specificity, the Rogan-Gladen correction, Spearman.
import { bootstrap } from './stats.mjs';

/** 2x2 counts of [label, prediction] booleans (true = pass). */
export const table = (pairs) => pairs.reduce((t, [y, p]) => { t[y ? (p ? 'tp' : 'fn') : (p ? 'fp' : 'tn')] += 1; return t; }, { tp: 0, tn: 0, fp: 0, fn: 0 });

/** Cohen's kappa of a 2x2 table (t = label, p/n = prediction); null (insufficient) when chance agreement is total. */
export function kappa({ tp, tn, fp, fn }) {
  const n = tp + tn + fp + fn;
  if (n === 0) return null;
  const po = (tp + tn) / n;
  const pe = ((tp + fn) * (tp + fp) + (tn + fp) * (tn + fn)) / (n * n);
  return pe === 1 ? null : (po - pe) / (1 - pe);
}

/** Sensitivity (true positives over labeled positives) and specificity; null with no case of the class. */
export const sensSpec = ({ tp, tn, fp, fn }) => ({ sens: tp + fn ? tp / (tp + fn) : null, spec: tn + fp ? tn / (tn + fp) : null });

/** Rogan-Gladen: the true rate from an observed rate and the panel's error rates, clipped to [0,1]; null when the panel is no better than chance. */
export function roganGladen(observed, { sens, spec }) {
  const j = sens + spec - 1;
  return j <= 0 ? null : Math.min(1, Math.max(0, (observed + spec - 1) / j));
}

/** Rank correlation with average ranks for ties; null under 3 points or with no variation. */
export function spearman(xs, ys) {
  if (xs.length < 3) return null;
  const rank = (v) => {
    const idx = v.map((x, i) => [x, i]).sort((a, b) => a[0] - b[0]);
    const r = Array(v.length);
    for (let i = 0; i < idx.length;) {
      let j = i;
      while (j + 1 < idx.length && idx[j + 1][0] === idx[i][0]) j++;
      for (let k = i; k <= j; k++) r[idx[k][1]] = (i + j) / 2 + 1;
      i = j + 1;
    }
    return r;
  };
  const a = rank(xs), b = rank(ys), n = a.length;
  const ma = a.reduce((s, x) => s + x, 0) / n, mb = b.reduce((s, x) => s + x, 0) / n;
  let num = 0, da = 0, db = 0;
  for (let i = 0; i < n; i++) { num += (a[i] - ma) * (b[i] - mb); da += (a[i] - ma) ** 2; db += (b[i] - mb) ** 2; }
  return da === 0 || db === 0 ? null : num / Math.sqrt(da * db);
}

export const MIN_PER_CLASS = 10;

/** Per dimension, over [{label, pass}]: kappa with a card-level bootstrap interval, sens, spec; insufficient under MIN_PER_CLASS per class. */
export function dimensionAgreement(items) {
  const positives = items.filter((i) => i.label).length;
  const negatives = items.length - positives;
  const t = table(items.map((i) => [i.label, i.pass]));
  const kappaCi = bootstrap(items, (s) => kappa(table(s.map((i) => [i.label, i.pass]))) ?? NaN);
  return { n: items.length, positives, negatives, kappa: kappa(t), kappaCi, ...sensSpec(t), insufficient: positives < MIN_PER_CLASS || negatives < MIN_PER_CLASS };
}
