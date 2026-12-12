#!/usr/bin/env node
// The micro-sweep hook's body (postTool): after a completed checkpoint, in a loop session launched with
// AUTOLOOP_MICRO_SWEEP, it reads the session's transcript and, once a limit is reached, writes the relaunch marker for
// the SAME run with `reason: "micro-sweep"` and answers `{"continue": false}`, so the session stops at this checkpoint
// boundary and the supervisor relaunches it on its claim with a fresh context. Anything it cannot read leaves the
// session working (exit 0, no output).
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { completesCheckpoint, microSweepDue, sweepProgress } from './lib/micro-sweep.mjs';

export function microSweepHook(payload, env = process.env, fs = { readFileSync, writeFileSync, mkdirSync }) {
  if (!env.AUTOLOOP_MICRO_SWEEP || !env.AUTOLOOP_RUN_MODEL || !env.AUTOLOOP_RUN_EFFORT) return null;
  if (!completesCheckpoint(payload?.tool_name, payload?.tool_input)) return null;
  let limits;
  let transcript;
  try {
    limits = JSON.parse(env.AUTOLOOP_MICRO_SWEEP);
    transcript = fs.readFileSync(payload.transcript_path, 'utf8');
  } catch {
    return null;
  }
  const progress = sweepProgress(transcript, payload.tool_use_id ?? null);
  const reason = microSweepDue(progress, limits);
  if (!reason) return null;
  const marker = join(payload.cwd ?? process.cwd(), env.AUTOLOOP_RELAUNCH_MARKER ?? '.claude/autoloop.relaunch');
  fs.mkdirSync(dirname(marker), { recursive: true });
  fs.writeFileSync(marker, `${JSON.stringify({ model: env.AUTOLOOP_RUN_MODEL, effort: env.AUTOLOOP_RUN_EFFORT, reason: 'micro-sweep', limit: reason, ...progress })}\n`);
  const why = reason === 'checkpoints' ? `${progress.completed} checkpoints built` : `context grew ${progress.growth} tokens`;
  return {
    continue: false,
    stopReason: `micro-sweep: ${why}. This session ends at this checkpoint; the supervisor restarts the sweep on the same claim in a fresh session.`,
  };
}

// The autoloop skill installs independently of backlog and supports Node versions without import.meta.main.
const entry = process.argv[1];
if (import.meta.main ?? (entry && existsSync(entry) && realpathSync(entry) === realpathSync(fileURLToPath(import.meta.url)))) {
  let payload = null;
  try {
    payload = JSON.parse(readFileSync(0, 'utf8'));
  } catch {
    process.exit(0);
  }
  const out = microSweepHook(payload);
  if (out) console.log(JSON.stringify(out));
}
