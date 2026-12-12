// Golden set: the pure parts (hashing, the seal, the index rules). Nothing here touches the network or a clone.
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

export const sha256 = (data) => createHash('sha256').update(data).digest('hex');

/** JSON with sorted keys, so the same data always hashes the same. */
export function canonicalJson(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort().map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

const listFiles = (dir, rel = '') => readdirSync(join(dir, rel)).flatMap((name) => {
  const r = rel ? `${rel}/${name}` : name;
  return statSync(join(dir, r)).isDirectory() ? listFiles(dir, r) : [r];
}).sort();

/** One card's entry in the seal: its identity and the hash of every file that grades or states it. */
export function cardSeal(cardDir) {
  const golden = JSON.parse(readFileSync(join(cardDir, 'golden.json'), 'utf8'));
  const files = Object.fromEntries(listFiles(cardDir).filter((f) => f !== 'golden.json').map((f) => [f, sha256(readFileSync(join(cardDir, f)))]));
  return { id: golden.id, sourceKey: golden.sourceKey, baseCommit: golden.baseCommit, files };
}

/** sha256 of the canonical JSON of the held-out list, sorted by id (plus the archive's own hash when given). */
export function sealOf(entries, archiveSha = null) {
  const sorted = [...entries].sort((a, b) => a.id.localeCompare(b.id));
  return sha256(canonicalJson({ heldOut: sorted, archive: archiveSha }));
}

export const SMOKE_SIZE = 6;

/**
 * The index rules: ids unique; a held-out card is never in the smoke set; per revision the minimums of the plan
 * (rev 1: 12 cards, 3 held-out, 6 smoke, 2 UI, 1 under-specified; rev 2: 12 cards, 3 held-out, 2 UI, 1 under-specified).
 * Returns the problems found, empty when the index is sound.
 */
export function checkIndex(index) {
  const problems = [];
  const cards = index.cards ?? [];
  const ids = new Set();
  for (const c of cards) {
    if (ids.has(c.id)) problems.push(`duplicate id ${c.id}`);
    ids.add(c.id);
    if (c.heldOut && c.smoke) problems.push(`${c.id} is held-out and in the smoke set`);
    if (!c.heldOut && !c.grader) problems.push(`${c.id} has no grader kind`);
  }
  for (const rev of [...new Set(cards.map((c) => c.revision))].sort()) {
    const set = cards.filter((c) => c.revision === rev);
    const count = (f) => set.filter(f).length;
    const want = rev === 1 ? { size: 12, heldOut: 3, smoke: SMOKE_SIZE, ui: 2, under: 1 } : { size: 12, heldOut: 3, smoke: 0, ui: 2, under: 1 };
    if (set.length !== want.size) problems.push(`revision ${rev} has ${set.length} cards, expected ${want.size}`);
    if (count((c) => c.heldOut) !== want.heldOut) problems.push(`revision ${rev} has ${count((c) => c.heldOut)} held-out cards, expected ${want.heldOut}`);
    if (count((c) => c.smoke) !== want.smoke) problems.push(`revision ${rev} has ${count((c) => c.smoke)} smoke cards, expected ${want.smoke}`);
    if (count((c) => c.mix?.ui) < want.ui) problems.push(`revision ${rev} has fewer than ${want.ui} UI feature cards`);
    if (count((c) => c.mix?.underSpecified) < want.under) problems.push(`revision ${rev} has fewer than ${want.under} under-specified cards`);
  }
  return problems;
}

/** True when a path under a trial clone holds golden-set material (the clone must hold none). */
export const cloneHoldsGolden = (clonePath) => existsSync(join(clonePath, '.harness', 'golden'));

/** Deny rules for an arm's Claude settings: nothing a trial reads may reach a golden or held-out card. */
export const goldenDenyRules = (home) => [`Read(${home}/proving-ground/heldout/**)`, 'Read(.harness/golden/**)', `Read(${home}/.config/proving-ground/**)`];
