// The loop's idle hook: when every slot is parked and nothing holds the machine, the project's own
// `onIdle.command` (the proof audit) is started detached, at most once per `cooldownMinutes`; any launch stops it.
// The decision is pure, the effects (`startIdle`, `stopIdle`, `idleAlive`) are the supervisor's deps.

export const DEFAULT_COOLDOWN_MINUTES = 60;

/**
 * @param {object} p
 * @param {object} p.config    the loop config
 * @param {object|null} p.prev state.onIdle: {pid, startedAt} of the last start
 * @param {Array} p.slots      the slots after this poll
 * @param {boolean} p.launched a slot launched a session this poll
 * @param {boolean} p.leaseLive a heavy-run lease is live
 * @param {boolean} p.stop     the loop is stopping
 * @param {number} p.now
 * @param {object} p.deps      startIdle(command) -> pid, stopIdle(pid), idleAlive(pid)
 * @returns {object|null} the next state.onIdle
 */
export function stepOnIdle({ config, prev, slots, launched, leaseLive, stop, now, deps }) {
  const command = config.onIdle?.command;
  if (!command || !deps.startIdle) return prev ?? null;
  const running = Boolean(prev?.pid && deps.idleAlive?.(prev.pid));
  if (launched || leaseLive) {
    if (running) deps.stopIdle(prev.pid);
    return prev ?? null;
  }
  const cooldown = (config.onIdle.cooldownMinutes ?? DEFAULT_COOLDOWN_MINUTES) * 60_000;
  const idle = slots.every((s) => !s.id);
  if (running || stop || !idle || (prev && now - prev.startedAt < cooldown)) return prev ?? null;
  return { pid: deps.startIdle(command), startedAt: now };
}
