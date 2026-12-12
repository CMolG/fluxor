// The v:1 ledger line: one shape for both arms (contract § Ledger line). Append-only JSONL.
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname } from 'node:path';

const KNOWN = ['v', 'runId', 'trialId', 'cardId', 'arm', 'replicate', 'heldOut', 'stopped', 'turns', 'interventions', 'walls', 'clientUsd', 'judgeUsd', 'elapsedMs', 'graderPass', 'clean', 'at', 'extra'];

/** clean = graderPass and no interventions and no walls and stopped on done. */
export const isClean = (r) => r.graderPass === true && (r.interventions ?? 0) === 0 && (r.walls ?? 0) === 0 && r.stopped === 'done';

/** Builds a v:1 line from fields; unknown fields go into `extra`, `clean` is always derived. */
export function makeLine(fields) {
  const extra = { ...(fields.extra ?? {}) };
  for (const [k, val] of Object.entries(fields)) if (!KNOWN.includes(k)) extra[k] = val;
  const line = {
    v: 1,
    runId: fields.runId,
    trialId: fields.trialId ?? `${fields.cardId}.${fields.arm}.${fields.replicate ?? 1}`,
    cardId: fields.cardId,
    arm: fields.arm,
    replicate: fields.replicate ?? 1,
    heldOut: fields.heldOut ?? false,
    stopped: fields.stopped,
    turns: fields.turns ?? 0,
    interventions: fields.interventions ?? 0,
    walls: fields.walls ?? 0,
    clientUsd: fields.clientUsd ?? 0,
    judgeUsd: fields.judgeUsd ?? 0,
    elapsedMs: fields.elapsedMs ?? 0,
    graderPass: fields.graderPass ?? false,
    clean: false,
    at: fields.at ?? new Date().toISOString(),
    extra,
  };
  line.clean = isClean(line);
  return line;
}

/** The 1046 shape: run, key, arm A|B, cliCostUsd, outcome or stopped. */
export function from1046(r) {
  const { run, key, arm, cliCostUsd, outcome, stopped, benchKey, fw, ...rest } = r;
  return makeLine({
    ...rest,
    runId: run,
    cardId: key,
    arm: arm === 'B' ? 'challenger' : 'control',
    clientUsd: cliCostUsd,
    stopped: outcome ?? stopped,
    extra: { ...(benchKey === undefined ? {} : { benchKey }), ...(fw === undefined ? {} : { fw }), arm1046: arm },
  });
}

/** The Frontier `PFLedgerRecord`: runId, timestamp, suite, seed, modelId, finalScore, telemetry. */
export function fromFrontier(r) {
  const { runId, timestamp, telemetry = {}, ...rest } = r;
  return makeLine({
    runId,
    cardId: r.suite,
    arm: r.contextMode === 'feedback' ? 'challenger' : 'control',
    stopped: 'done',
    elapsedMs: telemetry.latencyMs ?? 0,
    at: timestamp,
    extra: { ...rest, totalTokens: telemetry.totalTokens },
  });
}

export function append(path, line) {
  mkdirSync(dirname(path), { recursive: true });
  appendFileSync(path, `${JSON.stringify(line)}\n`);
}

/** Reads a ledger; a v:1 line is returned unchanged, a 1046 line is mapped. A bad line throws naming its number. */
export function read(path) {
  if (!existsSync(path)) return [];
  return readFileSync(path, 'utf8').split('\n').flatMap((text, i) => {
    if (!text.trim()) return [];
    let r;
    try { r = JSON.parse(text); } catch (e) { throw new Error(`ledger ${path}: malformed JSON on line ${i + 1}: ${e.message}`); }
    return [r.v === 1 ? r : from1046(r)];
  });
}

/** Total spend of a ledger, trials and judging, for the caps. */
export const spend = (lines) => lines.reduce((s, l) => s + (l.clientUsd ?? 0) + (l.judgeUsd ?? 0), 0);
