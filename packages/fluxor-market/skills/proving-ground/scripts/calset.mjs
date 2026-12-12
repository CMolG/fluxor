#!/usr/bin/env node
// The calibration set: known outcomes read from board exports, never from the judge.
//   node calset.mjs <out-dir> <export.json>... [--exclude <golden-index.json>] [--repo <git dir>]
// Per (card, dimension): negative = a send-back whose ruleViolations name the dimension; positive = the card's last approval
// scored the dimension `clean` and no send-back named it; `minor_observations` is excluded. An escaped defect or a regression
// lineage is an overall `defect-shipped` label. A card whose commits cannot be found is dropped with the reason, never padded.
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { MIN_PER_CLASS } from './agreement.mjs';

export const DIMENSIONS = ['architecture', 'clean_code', 'testing_rigor', 'runtime_guardrails', 'ux_and_polish'];

/** The labels of one card: [{dimension, label: 'negative'|'positive', evidence}] plus whether it shipped a defect. */
export function labelsOf(card) {
  const outcomes = card.reviewOutcomes ?? [];
  const negative = new Set();
  for (const o of outcomes) if (o.verdict === 'sent_back') for (const v of o.ruleViolations ?? []) negative.add(String(v).split(':')[0]);
  const approvals = outcomes.filter((o) => o.verdict === 'approved');
  const last = approvals[approvals.length - 1];
  const labels = [...negative].filter((d) => DIMENSIONS.includes(d)).map((dimension) => ({ dimension, label: 'negative', evidence: 'send-back rule violation' }));
  for (const [dimension, grade] of Object.entries(last?.scorecard ?? {})) {
    if (grade === 'clean' && !negative.has(dimension) && DIMENSIONS.includes(dimension)) labels.push({ dimension, label: 'positive', evidence: 'clean approval scorecard' });
  }
  const defectShipped = (card.escapedDefects?.length ?? 0) > 0 || Boolean(card.lineage?.regression);
  return { labels, defectShipped };
}

/** Commits whose message carries the card key, oldest first; [] when none is reachable. */
export function commitsOf(repo, key) {
  try {
    return execFileSync('git', ['-C', repo, 'log', '--reverse', '--format=%H', '-E', `--grep=\\b${key}\\b`, 'origin/main'], { encoding: 'utf8', maxBuffer: 1 << 24 }).split('\n').filter(Boolean);
  } catch { return []; }
}

/** Build the set from card exports. `commitsFor(key)` is injectable. Returns {items, dropped, counts}. */
export function buildCalset(cards, { exclude = new Set(), commitsFor }) {
  const items = [], dropped = [];
  for (const card of cards) {
    const { labels, defectShipped } = labelsOf(card);
    if (!labels.length && !defectShipped) continue;
    if (exclude.has(card.key)) { dropped.push({ cardId: card.key, reason: 'golden-set source' }); continue; }
    const commits = commitsFor(card.key);
    if (!commits.length) { dropped.push({ cardId: card.key, reason: 'commits unreachable' }); continue; }
    items.push({ cardId: card.key, title: card.title, cardText: `${card.title}\n${card.excerpt ?? ''}`, commits, labels, defectShipped, touchesUi: (card.tags ?? []).includes('touches-ui') });
  }
  const counts = Object.fromEntries(DIMENSIONS.map((dimension) => {
    const ls = items.flatMap((i) => i.labels).filter((l) => l.dimension === dimension);
    const positives = ls.filter((l) => l.label === 'positive').length;
    const negatives = ls.length - positives;
    return [dimension, { positives, negatives, insufficient: positives < MIN_PER_CLASS || negatives < MIN_PER_CLASS }];
  }));
  return { items, dropped, counts };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const a = process.argv.slice(2);
  const flag = (n) => (a.includes(n) ? a[a.indexOf(n) + 1] : null);
  const files = a.filter((x, i) => !x.startsWith('--') && !['--exclude', '--repo'].includes(a[i - 1])).slice(1);
  const cards = [...new Map(files.flatMap((f) => JSON.parse(readFileSync(f, 'utf8')).items).map((c) => [c.key, c])).values()];
  const exclude = new Set(flag('--exclude') ? JSON.parse(readFileSync(flag('--exclude'), 'utf8')).cards?.map((c) => c.sourceKey) ?? [] : []);
  const repo = flag('--repo') ?? process.cwd();
  const set = buildCalset(cards, { exclude, commitsFor: (k) => commitsOf(repo, k) });
  mkdirSync(a[0], { recursive: true });
  writeFileSync(join(a[0], 'calset.json'), JSON.stringify({ v: 1, exportedCards: cards.length, ...set }, null, 2));
  console.log(JSON.stringify({ exportedCards: cards.length, items: set.items.length, dropped: set.dropped.length, counts: set.counts }));
}
