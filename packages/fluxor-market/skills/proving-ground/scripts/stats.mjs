// Statistics of the proving ground (contract: decision-v1). Pure functions, no I/O.
// The generator is mulberry32 and the interval is a card-level percentile bootstrap (R9).

export const SEED = 1841;
export const RESAMPLES = 10000;

export function mulberry32(seed) {
  let a = seed | 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export const mean = (xs) => (xs.length ? xs.reduce((s, x) => s + x, 0) / xs.length : NaN);

/** Percentile interval of `statistic` over card-level resamples of `items`. */
export function bootstrap(items, statistic, { seed = SEED, resamples = RESAMPLES } = {}) {
  if (items.length < 2) return { lo: NaN, hi: NaN };
  const rnd = mulberry32(seed);
  const stats = [];
  for (let i = 0; i < resamples; i++) {
    stats.push(statistic(items.map(() => items[Math.floor(rnd() * items.length)])));
  }
  stats.sort((a, b) => a - b);
  return { lo: stats[Math.floor(0.025 * stats.length)], hi: stats[Math.floor(0.975 * stats.length)] };
}

/** Paired bootstrap of the mean of per-card differences (challenger minus control). */
export function pairedMeanDiff(diffs, opts) {
  return { mean: mean(diffs), ...bootstrap(diffs, mean, opts) };
}

/** R6: total client spend over clean deliveries; failed spend stays in the numerator. */
export function costPerClean(trials) {
  const usd = trials.reduce((s, t) => s + (t.clientUsd ?? 0), 0);
  const clean = trials.filter((t) => t.clean).length;
  return clean === 0 ? Infinity : usd / clean;
}

/** R6 ratio, challenger over control, with a card-level bootstrap. Cards: [{control: [trials], challenger: [trials]}]. */
export function costRatio(cards, opts) {
  const ratio = (cs) => costPerClean(cs.flatMap((c) => c.challenger)) / costPerClean(cs.flatMap((c) => c.control));
  return { ratio: ratio(cards), ...bootstrap(cards, ratio, opts) };
}

/** pass^k: cards where every replicate is clean. */
export const passK = (cards, arm) => cards.filter((c) => c[arm].length > 0 && c[arm].every((t) => t.clean)).length;

/** R3: M = max(10, 2s); a dimension with s > 10 is report-only (null). */
export const margin = (s) => (s > 10 ? null : Math.max(10, 2 * s));

const rule = (pass, fail) => (pass ? 'PASS' : fail ? 'FAIL' : 'UNDECIDED');

/** R4 for one dimension: the interval of challenger minus control against -M. */
export const qualityAxis = ({ lo, hi }, m) => rule(lo >= -m, hi < -m);

/** R5: interventions + walls, the difference against +0.25. */
export const autonomyAxis = ({ lo, hi }) => rule(hi <= 0.25, lo > 0.25);

/** R6: the ratio interval against 1. */
export const costAxis = ({ lo, hi }) => rule(hi < 1, lo >= 1);

/** R7: exact count, one card of tolerance. */
export const reliabilityAxis = (control, challenger) => (challenger >= control - 1 ? 'PASS' : 'FAIL');
