// One judgment: one dimension, one isolated `claude -p` with Read/Grep/Glob in the trial's result clone (contracts/ai-judge).
//   PG_CLAUDE_BIN replaces the `claude` binary (tests use a stub that prints stream-json).
import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { checkTrial } from './caps.mjs';
import { append } from './ledger.mjs';
import { buildRecord, checkOutput } from './judge-record.mjs';
import { panelHash } from './panel.mjs';

export const DEFAULT_TIMEOUT_MS = 180000;
export const PROJECTED_USD = 0.3;
const UNSET = ['AUTOLOOP_SLOT', 'AUTOLOOP_MACHINE', 'OFFICIUM_MACHINE', 'CLAUDECODE', 'CLAUDE_JOB_DIR', 'JDB_AUTOLOOP'];

/** The judge's prompt: role, anchored rubric, outcome summary, diff and card text. Pure. */
export const buildPrompt = ({ dimension, rubric, cardText, diff, outcome, role = 'code-reviewer' }) => [
  `You are a ${role}. Judge ONE dimension, "${dimension}", of the change in this repository (your working directory is the result tree).`,
  'Open the workspace with Read, Grep and Glob: the diff, the tests and the files. Cite relative paths that exist.',
  'If the evidence does not settle the dimension, answer "unknown" with null level and score: that is never a low score.',
  '', '## Rubric', rubric, '', '## Outcome checks', JSON.stringify(outcome ?? {}), '', '## Card', cardText, '', '## Diff', diff || '(empty diff)', '',
  `Answer with ONE JSON object and nothing else: {"v":1,"dimension":"${dimension}","verdict":"scored|unknown","level":1-5|null,"score":1-100|null,"citations":["path"],"rationale":"..."}`,
].join('\n');

/** Pulls the final text, cost and output tokens out of a stream-json transcript. */
export function parseStream(text) {
  let result = '';
  let usd = 0;
  let tokens = 0;
  for (const line of text.split('\n')) {
    let e;
    try { e = JSON.parse(line); } catch { continue; }
    if (e.type === 'result') { result = e.result ?? ''; usd = e.total_cost_usd ?? 0; tokens = e.usage?.output_tokens ?? 0; }
  }
  return { result, usd, tokens };
}

/** The first JSON object in a text (a fenced block or bare), or null. */
export function extractJson(text) {
  const fenced = /```(?:json)?\s*([\s\S]*?)```/.exec(text)?.[1] ?? text;
  const start = fenced.indexOf('{');
  const end = fenced.lastIndexOf('}');
  if (start < 0 || end < start) return null;
  try { return JSON.parse(fenced.slice(start, end + 1)); } catch { return null; }
}

function run({ bin, args, prompt, cwd, timeoutMs }) {
  return new Promise((resolve) => {
    const env = { ...process.env, CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1' };
    for (const k of UNSET) delete env[k];
    const child = spawn(bin, args, { cwd, env, stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; child.kill('SIGKILL'); }, timeoutMs);
    child.stdout.on('data', (d) => { stdout += d; });
    child.stderr.on('data', (d) => { stderr += d; });
    child.on('error', (e) => { clearTimeout(timer); resolve({ code: -1, stdout, stderr: String(e), timedOut }); });
    child.on('close', (code) => { clearTimeout(timer); resolve({ code, stdout, stderr, timedOut }); });
    child.stdin.on('error', () => {});
    child.stdin.end(prompt);
  });
}

/**
 * Judges one dimension of a trial and appends the record to `<runDir>/judge.jsonl`.
 * A malformed output gets one retry; a timeout, a CLI exit or a cap refusal is an error record. Never a 0.
 */
export async function judge({ runId, trialId, dimension, member, cloneDir, runDir, runStore, rubric, cardText, diff = '', outcome, diffLines = 0, outputTokens = 0, caps, timeoutMs = DEFAULT_TIMEOUT_MS, panel, calibrationVersion = null, kind = 'full' }) {
  const base = { runId, trialId, dimension, panel: panelHash(panel ?? [member]), calibrationVersion, diffLines, outputTokens };
  const log = join(runDir, 'judge.jsonl');
  const finish = (rec) => { append(log, rec); return rec; };
  const cap = checkTrial({ runDir, runStore, kind, projectedUsd: PROJECTED_USD, caps });
  if (!cap.ok) return finish(buildRecord({ ...base, error: { kind: 'cap', message: `${cap.cap}: ${cap.would} over ${cap.limit}` } }));
  const bin = process.env.PG_CLAUDE_BIN ?? 'claude';
  const args = ['-p', '--safe-mode', '--no-session-persistence', '--output-format', 'stream-json', '--verbose', '--allowedTools', 'Read,Grep,Glob', '--model', member.model];
  const prompt = buildPrompt({ dimension, rubric, cardText, diff, outcome });
  let usd = 0;
  let tokens = 0;
  let elapsedMs = 0;
  let problems = [];
  for (let attempt = 0; attempt < 2; attempt++) {
    const t0 = Date.now();
    const r = await run({ bin, args, prompt, cwd: cloneDir, timeoutMs });
    elapsedMs += Date.now() - t0;
    const s = parseStream(r.stdout);
    usd += s.usd;
    tokens += s.tokens;
    if (r.timedOut) return finish(buildRecord({ ...base, judgeUsd: usd, judgeOutputTokens: tokens, elapsedMs, malformedRetry: attempt > 0, error: { kind: 'timeout', message: `no answer in ${timeoutMs} ms` } }));
    if (r.code !== 0) return finish(buildRecord({ ...base, judgeUsd: usd, judgeOutputTokens: tokens, elapsedMs, malformedRetry: attempt > 0, error: { kind: 'cli', message: `exit ${r.code}: ${r.stderr.slice(-200)}` } }));
    const output = extractJson(s.result);
    problems = output ? checkOutput(output, { cloneDir, dimension }) : ['no JSON object in the answer'];
    if (problems.length === 0) return finish(buildRecord({ ...base, output, judgeUsd: usd, judgeOutputTokens: tokens, elapsedMs, malformedRetry: attempt > 0 }));
  }
  return finish(buildRecord({ ...base, judgeUsd: usd, judgeOutputTokens: tokens, elapsedMs, malformedRetry: true, error: { kind: 'malformed', message: problems.join('; ') } }));
}
