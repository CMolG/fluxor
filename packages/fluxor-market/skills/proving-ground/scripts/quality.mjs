// Per-dimension paired quality inputs from judge.jsonl, for JAVA-1829 (contracts/ai-judge, "A judgment error in the quality axis").
import { pairedMeanDiff } from './stats.mjs';

export const DROP_LIMIT = 0.2;
const armOf = (r) => r.arm ?? r.trialId.split('.').at(-2);
const cardOf = (r) => r.cardId ?? r.trialId.split('.')[0];

/** Mean score of an arm's records for a card, or null when there is none or any is an error or unknown (never 0). */
const armScore = (records) => (records.length === 0 || records.some((r) => r.verdict !== 'scored') ? null : records.reduce((s, r) => s + r.score, 0) / records.length);

/** { [dimension]: { diffs, dropped: [{cardId, reason}], interval, undecided } }: an error drops the card from both arms. */
export function qualityInputs(records, opts) {
  const dims = new Map();
  for (const r of records) {
    const cards = dims.get(r.dimension) ?? new Map();
    const card = cards.get(cardOf(r)) ?? { control: [], challenger: [] };
    card[armOf(r)].push(r);
    cards.set(cardOf(r), card);
    dims.set(r.dimension, cards);
  }
  const out = {};
  for (const [dim, cards] of dims) {
    const diffs = [];
    const dropped = [];
    for (const [cardId, c] of cards) {
      const [a, b] = [armScore(c.control), armScore(c.challenger)];
      if (a === null || b === null) dropped.push({ cardId, reason: c.control.length && c.challenger.length ? 'judgment error or unknown' : 'missing arm' });
      else diffs.push(b - a);
    }
    out[dim] = { diffs, dropped, interval: diffs.length ? pairedMeanDiff(diffs, opts) : null, undecided: dropped.length / cards.size > DROP_LIMIT };
  }
  return out;
}
