// The baseline of a control branch: when the loop's target is one it has not recorded, the
// supervisor itself (no session, no model) runs the project's `baseline.command`, which snapshots where the
// branch forked. Pure; the supervisor does the I/O. The command prints ONE JSON line (the `systema` skill's
// `--json`); a baseline never stops the loop, so an unreachable tracker costs `MAX_ATTEMPTS` tries, then a log line.

export const MAX_ATTEMPTS = 2;

/** The command to run for `target` now, or null: none configured, already settled, or out of attempts. */
export function baselineDue(config, last, target) {
  const command = config?.baseline?.command;
  if (!command || !target) return null;
  if (last?.target === target && (last.status === 'done' || last.status === 'skipped' || (last.attempts ?? 0) >= MAX_ATTEMPTS)) return null;
  return command;
}

/** `done` when the snapshot completed, `skipped` when this machine has no way to record, else `failed`. */
export function outcomeOf(result) {
  if (result?.error) return { status: 'failed', detail: result.error };
  const line = String(result?.stdout ?? '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean).at(-1);
  let v;
  try {
    v = JSON.parse(line);
  } catch {
    return { status: 'failed', detail: 'the command printed no JSON line' };
  }
  if (v?.skipped) return { status: 'skipped', detail: v.skipped };
  if (v?.failed) return { status: 'failed', detail: v.failed };
  return v?.snapshot?.status === 'COMPLETED'
    ? { status: 'done', snapshot: v.snapshot.id, reused: Boolean(v.reused) }
    : { status: 'failed', detail: `the snapshot is ${v?.snapshot?.status ?? 'missing'}` };
}

/** The state's `baseline` after an attempt on `target`. */
export function settle(last, target, outcome, now) {
  const attempts = (last?.target === target ? last.attempts ?? 0 : 0) + 1;
  return { target, attempts, at: now, ...outcome };
}

const flight = { running: false, result: null, target: null };

/**
 * Once a poll: settles the attempt that finished, then starts one when the target has no baseline yet. Never blocks the
 * poll; a failure or garbage is logged and decides nothing. Returns the state's `baseline`.
 */
export function stepBaseline(ctx, state, deps, now, stop) {
  let last = state.baseline ?? null;
  if (flight.result) {
    const outcome = outcomeOf(flight.result);
    last = settle(last, flight.target, outcome, now);
    flight.result = null;
    deps.log(`baseline ${flight.target}: ${outcome.status}${outcome.detail ? ` (${outcome.detail})` : ''}`);
  }
  const command = stop || flight.running ? null : baselineDue(ctx.config, last, state.target);
  if (command) {
    flight.running = true;
    flight.target = state.target;
    deps.runLiaison(command, { AUTOLOOP_TARGET: state.target }).then(
      (r) => (flight.result = r),
      (e) => (flight.result = { error: String(e) }),
    ).finally(() => (flight.running = false));
  }
  return last;
}
