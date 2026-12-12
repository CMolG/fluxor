// Builds the modularity judge's prompt from the rubric and the collected evidence. Pure; node 18.
//   node pack.mjs [--evidence <file>]   (evidence JSON from collect.mjs; stdin when omitted)
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const REF = join(here, '..', 'references');

/** The prompt for one judgment of `modularity`. */
export function buildPack(evidence, rubric = readFileSync(join(REF, 'rubric-architecture.md'), 'utf8')) {
  return [
    'You are a software architect. Judge ONE dimension, "modularity", of the repository in your working directory.',
    'Open it with Read, Grep and Glob; cite relative paths that exist.',
    'If the evidence does not settle it, answer "unknown" with null level and score: that is never a low score.',
    '', '## Rubric', rubric, '', '## Evidence', JSON.stringify(evidence), '',
    'Answer with ONE JSON object and nothing else: {"v":1,"dimension":"modularity","verdict":"scored|unknown","level":1-5|null,"score":1-100|null,"citations":["path"],"rationale":"..."}',
  ].join('\n');
}

if (import.meta.url === `file://${process.argv[1]}` || process.argv[1]?.endsWith('pack.mjs')) {
  const i = process.argv.indexOf('--evidence');
  const text = i > 0 ? readFileSync(process.argv[i + 1], 'utf8') : readFileSync(0, 'utf8');
  process.stdout.write(buildPack(JSON.parse(text)));
}
