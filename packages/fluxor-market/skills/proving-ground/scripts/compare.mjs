// Pairs a ledger's control and challenger trials by card and reports the numbers (no verdict: JAVA-1829 decides).
import { existsSync, readFileSync } from 'node:fs';
import { costRatio, pairedMeanDiff, passK } from './stats.mjs';
import { qualityInputs } from './quality.mjs';
import { read } from './ledger.mjs';

/** Cards present in both arms: [{ cardId, control: [lines], challenger: [lines] }]; dropped cards are listed. */
export function pair(lines) {
  const by = new Map();
  for (const l of lines) {
    const c = by.get(l.cardId) ?? { cardId: l.cardId, control: [], challenger: [] };
    c[l.arm].push(l);
    by.set(l.cardId, c);
  }
  const all = [...by.values()];
  return { cards: all.filter((c) => c.control.length && c.challenger.length), dropped: all.filter((c) => !c.control.length || !c.challenger.length).map((c) => c.cardId) };
}

export function compare(lines, opts) {
  const { cards, dropped } = pair(lines);
  const burden = (ts) => ts.reduce((s, t) => s + t.interventions + t.walls, 0) / ts.length;
  return {
    cards: cards.length,
    dropped,
    cost: cards.length ? costRatio(cards, opts) : null,
    autonomy: cards.length ? pairedMeanDiff(cards.map((c) => burden(c.challenger) - burden(c.control)), opts) : null,
    passK: { control: passK(cards, 'control'), challenger: passK(cards, 'challenger') },
  };
}

/** The quality axis from `<runDir>/judge.jsonl`: per dimension, paired diffs, the dropped cards and whether over 20% dropped (UNDECIDED). */
export function qualityOf(judgePath, opts) {
  const lines = existsSync(judgePath) ? readFileSync(judgePath, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [];
  return qualityInputs(lines, opts);
}

if (process.argv[1]?.endsWith('compare.mjs') && process.argv[2]) {
  const ledger = process.argv[2];
  console.log(JSON.stringify({ ...compare(read(ledger)), quality: qualityOf(ledger.replace(/ledger\.jsonl$/, 'judge.jsonl')) }, null, 2));
}
