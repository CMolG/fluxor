// Micro-sweeps: an implementer session sweeping an epic closes on its own after `checkpoints` completed checkpoints, or
// once its context grew `tokens` past where it started, always at a checkpoint boundary, and the supervisor relaunches
// it on the same claim with a fresh context. Every checkpoint ends in a commit and a tracker write, so the next session
// resumes from the tracker, not from memory. Pure: the transcript's text in, numbers out.

export const DEFAULT_LIMITS = { checkpoints: 3, tokens: 60_000 };
export const DEFAULT_ROLES = ['core-implementer'];

/** Whether a tool call completes a checkpoint: the dispatcher's `cards.setCheckpoint` or its per-operation tool. */
export function completesCheckpoint(name, input) {
  if (typeof name !== 'string' || !input || typeof input !== 'object') return false;
  if (/(^|__)query$/.test(name) && input.operation === 'cards.setCheckpoint') return input.params?.state === 'completed';
  return /cards_setCheckpoint$/.test(name) && input.state === 'completed';
}

const contextOf = (usage) => (usage ? (usage.input_tokens ?? 0) + (usage.cache_read_input_tokens ?? 0) + (usage.cache_creation_input_tokens ?? 0) : null);

/**
 * The session so far: checkpoints it completed (a failed call does not count; `currentId`, the call a hook runs
 * after, counts even before the transcript holds it) and how far its context grew from its first turn.
 */
export function sweepProgress(transcript, currentId = null) {
  const done = new Set();
  const failed = new Set();
  const contexts = [];
  for (const line of String(transcript ?? '').split('\n')) {
    let entry;
    try {
      entry = JSON.parse(line);
    } catch {
      continue;
    }
    const message = entry?.message;
    if (!message) continue;
    if (message.role === 'assistant') {
      const c = contextOf(message.usage);
      if (c !== null) contexts.push(c);
    }
    for (const block of Array.isArray(message.content) ? message.content : []) {
      if (block?.type === 'tool_use' && completesCheckpoint(block.name, block.input)) done.add(block.id);
      if (block?.type === 'tool_result' && block.is_error) failed.add(block.tool_use_id);
    }
  }
  if (currentId) done.add(currentId);
  const completed = [...done].filter((id) => !failed.has(id)).length;
  const growth = contexts.length > 1 ? Math.max(0, contexts.at(-1) - contexts[0]) : 0;
  return { completed, growth };
}

/** Why the session should close now, or null: 'checkpoints' or 'tokens' (the latter only once one checkpoint is built). */
export function microSweepDue({ completed, growth }, limits = DEFAULT_LIMITS) {
  if (completed >= (limits.checkpoints ?? DEFAULT_LIMITS.checkpoints)) return 'checkpoints';
  if (completed >= 1 && growth >= (limits.tokens ?? DEFAULT_LIMITS.tokens)) return 'tokens';
  return null;
}

/**
 * The environment a launch passes so the session's hook can close it: set only when `microSweep` is configured, the
 * run's role is one it applies to, and the unit is a sweep (it has sibling checkpoints).
 */
export function microSweepEnv(config, run, unit) {
  const ms = config?.microSweep;
  if (!ms || !run?.role || !(ms.roles ?? DEFAULT_ROLES).includes(run.role) || !unit?.siblings?.length) return {};
  const limits = { checkpoints: ms.checkpoints ?? DEFAULT_LIMITS.checkpoints, tokens: ms.tokens ?? DEFAULT_LIMITS.tokens };
  return { AUTOLOOP_MICRO_SWEEP: JSON.stringify(limits), AUTOLOOP_RELAUNCH_MARKER: config.relaunchMarker ?? '.claude/autoloop.relaunch' };
}
