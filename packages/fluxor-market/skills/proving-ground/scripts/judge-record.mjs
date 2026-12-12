// The judge output check and the judge record (contracts/ai-judge). No dependency: the schema is fixed and small.
import { existsSync } from 'node:fs';
import { isAbsolute, join, normalize, sep } from 'node:path';

const KEYS = ['v', 'dimension', 'verdict', 'level', 'score', 'citations', 'rationale'];
export const BANDS = [20, 40, 60, 80, 100];
export const levelOfScore = (score) => BANDS.findIndex((top) => score <= top) + 1;
export const PASS_LEVEL = 4;

const inside = (cloneDir, p) => {
  if (isAbsolute(p)) return false;
  const root = normalize(cloneDir);
  const full = normalize(join(root, p));
  return full.startsWith(root + sep) && existsSync(full);
};

/** Returns the problems of one judge output (empty when valid). `cloneDir`, when given, checks every cited path exists inside it. */
export function checkOutput(o, { cloneDir, dimension } = {}) {
  const p = [];
  if (!o || typeof o !== 'object' || Array.isArray(o)) return ['not an object'];
  for (const k of Object.keys(o)) if (!KEYS.includes(k)) p.push(`extra key ${k}`);
  for (const k of KEYS) if (!(k in o)) p.push(`missing ${k}`);
  if (o.v !== 1) p.push('v must be 1');
  if (typeof o.dimension !== 'string' || !o.dimension) p.push('dimension must be a string');
  else if (dimension && o.dimension !== dimension) p.push(`dimension ${o.dimension} is not ${dimension}`);
  if (!['scored', 'unknown'].includes(o.verdict)) p.push('verdict must be scored or unknown');
  if (!Array.isArray(o.citations) || o.citations.some((c) => typeof c !== 'string' || !c)) p.push('citations must be an array of paths');
  if (typeof o.rationale !== 'string') p.push('rationale must be a string');
  if (o.verdict === 'unknown') {
    if (o.level !== null || o.score !== null) p.push('unknown must have level and score null');
  } else if (o.verdict === 'scored') {
    if (!Number.isInteger(o.level) || o.level < 1 || o.level > 5) p.push('level must be 1 to 5');
    if (!Number.isInteger(o.score) || o.score < 1 || o.score > 100) p.push('score must be 1 to 100');
    if (Array.isArray(o.citations) && o.citations.length === 0) p.push('a scored output cites at least one path');
    if (Number.isInteger(o.level) && Number.isInteger(o.score) && levelOfScore(o.score) !== o.level) p.push('level does not match the score band');
  }
  if (cloneDir && Array.isArray(o.citations)) {
    for (const c of o.citations) if (typeof c === 'string' && !inside(cloneDir, c)) p.push(`cited path outside the clone or missing: ${c}`);
  }
  return p;
}

/** One judge.jsonl line. `score` and `level` are null on unknown and on error, never 0. */
export function buildRecord({ runId, trialId, dimension, panel, output, error, calibrationVersion = null, judgeUsd = 0, judgeOutputTokens = 0, diffLines = 0, outputTokens = 0, elapsedMs = 0, malformedRetry = false, pair }) {
  const scored = !error && output?.verdict === 'scored';
  const rec = {
    v: 1, runId, trialId, dimension, panel,
    verdict: error ? 'error' : output.verdict,
    level: scored ? output.level : null,
    score: scored ? output.score : null,
    calibrationVersion, judgeUsd, judgeOutputTokens, diffLines, outputTokens, elapsedMs, malformedRetry,
  };
  if (error) rec.error = { kind: error.kind, message: error.message };
  if (output?.citations) rec.citations = output.citations;
  if (pair) rec.pair = pair;
  return rec;
}

/** Problems of a built record: an error never carries a score, a scored record always does. */
export function checkRecord(r) {
  const p = [];
  if (r.v !== 1) p.push('v must be 1');
  if (!['scored', 'unknown', 'error'].includes(r.verdict)) p.push('verdict');
  if (r.verdict !== 'scored' && (r.score !== null || r.level !== null)) p.push('score and level are null unless scored');
  if (r.verdict === 'scored' && !r.score) p.push('a scored record has a score');
  if (r.verdict === 'error' && !r.error) p.push('an error record carries error');
  if (r.verdict !== 'error' && r.error) p.push('error only on an error record');
  return p;
}
