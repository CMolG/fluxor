// jscpd's JSON report -> duplicated-block findings and per-module duplication figures (JAVA-1612).
// Pure. A block's id is a hash of its two sides' file and fragment hash, sorted, so it stays the same
// when lines shift. Each block is one finding per location; the two carry the same `block` id.
import { createHash } from 'node:crypto';

import { moduleOf } from './health.mjs';

const sha = (text) => createHash('sha1').update(text).digest('hex').slice(0, 12);
const side = (s) => ({ file: s.name, start: s.start, end: s.end });

/** `{ duplicates, statistics }` of jscpd -> one finding per location of every block. */
export function parseJscpd(text, modulePaths = []) {
  const { duplicates = [] } = JSON.parse(text);
  return duplicates.flatMap((d) => {
    const frag = sha(d.fragment ?? `${d.firstFile.name}:${d.firstFile.start}`);
    const block = sha([`${d.firstFile.name}:${frag}`, `${d.secondFile.name}:${frag}`].sort().join('|'));
    const lines = d.lines ?? d.firstFile.end - d.firstFile.start + 1;
    return [[d.firstFile, d.secondFile], [d.secondFile, d.firstFile]].map(([here, other]) => ({
      id: `duplicated-block:${block}:${here.name}`,
      kind: 'duplicated-block',
      block,
      module: moduleOf(here.name, modulePaths),
      file: here.name,
      start: here.start,
      end: here.end,
      lines,
      other: { ...side(other), module: moduleOf(other.name, modulePaths) },
    }));
  });
}

/** Lines covered by a set of `[start, end]` ranges, overlaps counted once. */
const covered = (ranges) => {
  let total = 0;
  let edge = 0;
  for (const [a, b] of [...ranges].sort((x, y) => x[0] - y[0])) {
    total += Math.max(0, b - Math.max(a, edge + 1) + 1);
    edge = Math.max(edge, b);
  }
  return total;
};

/** Per module `{ duplicatedLines, totalLines }`; `sources` is `[{ file, lines }]` of every scanned file (jscpd reports only totals). */
export function duplicationByModule(text, modulePaths = [], sources = []) {
  const perFile = {};
  for (const d of JSON.parse(text).duplicates ?? []) {
    for (const s of [d.firstFile, d.secondFile]) (perFile[s.name] ??= []).push([s.start, s.end]);
  }
  const out = {};
  for (const { file, lines } of sources) (out[moduleOf(file, modulePaths)] ??= { duplicatedLines: 0, totalLines: 0 }).totalLines += lines;
  for (const [file, ranges] of Object.entries(perFile)) {
    const row = (out[moduleOf(file, modulePaths)] ??= { duplicatedLines: 0, totalLines: 0 });
    row.duplicatedLines += covered(ranges);
  }
  for (const row of Object.values(out)) row.duplicatedLines = Math.min(row.duplicatedLines, row.totalLines);
  return out;
}
