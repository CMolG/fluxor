// The panel: its hash, the aggregate of one dimension over its members, and the pairwise tie-break (contracts/ai-judge).
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { canonicalJson, sha256 } from './golden-lib.mjs';

export const DEFAULT_PANEL = [{ model: 'claude-sonnet-5-5', effort: 'high' }];
export const panelHash = (panel = DEFAULT_PANEL) => sha256(canonicalJson(panel));

const median = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

/** Median of the scored members; unknown when most members say unknown; error only when no member scored. */
export function aggregate(members) {
  const scored = members.filter((m) => m.verdict === 'scored');
  const unknown = members.filter((m) => m.verdict === 'unknown');
  if (unknown.length * 2 > members.length) return { verdict: 'unknown', score: null, level: null };
  if (scored.length === 0) return unknown.length ? { verdict: 'unknown', score: null, level: null } : { verdict: 'error', score: null, level: null };
  return { verdict: 'scored', score: Math.round(median(scored.map((m) => m.score))), level: Math.round(median(scored.map((m) => m.level))) };
}

/** Both orders agree on a winner, or it is a tie (a flip is a tie). Winners are control, challenger or tie. */
export const pairwise = (ab, ba) => (ab === ba ? ab : 'tie');

/** Judging needs a calibration file named for the panel's hash. Returns its content or throws. */
export function requireCalibration(dir, panel) {
  const file = join(dir, `${panelHash(panel)}.json`);
  if (!existsSync(file)) throw new Error(`panel ${panelHash(panel).slice(0, 12)} has no calibration file in ${dir}`);
  return JSON.parse(readFileSync(file, 'utf8'));
}
