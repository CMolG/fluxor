// Judges the architecture's modularity with one isolated `claude -p` and stores the answer where `systema sweep`
// reads it (`.harness/config/systema-judge-architecture.json`). Never writes a 0: an invalid or unknown answer
// stores a null score, which Systema shows as "not measured". SYSTEMA_CLAUDE_BIN replaces the binary (tests).
//   node judge.mjs [--root <dir>] [--timeout <ms>]
import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildPack } from './pack.mjs';

/** The first JSON object in a text (fenced or bare), or null. */
export function extractJson(text) {
  const body = /```(?:json)?\s*([\s\S]*?)```/.exec(text)?.[1] ?? text;
  const a = body.indexOf('{');
  const b = body.lastIndexOf('}');
  if (a < 0 || b < a) return null;
  try { return JSON.parse(body.slice(a, b + 1)); } catch { return null; }
}

/** The judge-output.v1 contract, checked by hand (references/judge-output.schema.json is the source). */
export function validOutput(o) {
  if (o?.v !== 1 || o.dimension !== 'modularity' || typeof o.rationale !== 'string') return false;
  if (!Array.isArray(o.citations) || o.citations.some((c) => typeof c !== 'string' || c === '')) return false;
  if (o.verdict === 'unknown') return o.level === null && o.score === null;
  return o.verdict === 'scored' && Number.isInteger(o.level) && o.level >= 1 && o.level <= 5
    && Number.isInteger(o.score) && o.score >= 1 && o.score <= 100 && o.citations.length > 0;
}

/** What `systema sweep` reads: `{ score, evidence }`, score null unless the output is valid and scored. */
export function toStored(output) {
  const ok = validOutput(output) && output.verdict === 'scored';
  return { score: ok ? output.score : null, evidence: ok ? output.rationale.slice(0, 500) : 'no valid judge output', output: output ?? null };
}

function main() {
  const args = process.argv.slice(2);
  const arg = (k, d) => (args.includes(k) ? args[args.indexOf(k) + 1] : d);
  const root = arg('--root', process.cwd());
  const bin = process.env.SYSTEMA_CLAUDE_BIN ?? 'claude';
  const here = new URL('.', import.meta.url).pathname;
  const evidence = spawnSync('node', [join(here, 'collect.mjs'), '--root', root], { encoding: 'utf8' });
  if (evidence.status !== 0) { console.log(`judge skipped: ${evidence.stderr.trim().split('\n')[0]}`); return 0; }
  const r = spawnSync(bin, ['-p', '--allowedTools', 'Read,Grep,Glob'], {
    cwd: root, input: buildPack(JSON.parse(evidence.stdout)), encoding: 'utf8', timeout: Number(arg('--timeout', 180000)),
  });
  const stored = toStored(extractJson(r.stdout ?? ''));
  const dir = join(root, '.harness', 'config');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'systema-judge-architecture.json'), `${JSON.stringify(stored, null, 2)}\n`);
  console.log(stored.score === null ? 'modularity: not measured' : `modularity: ${stored.score}`);
  return 0;
}

if (process.argv[1]?.endsWith('judge.mjs')) process.exit(main());
