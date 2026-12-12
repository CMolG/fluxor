// What the supervisor decides about one slot, and how the slot changes once it has done it. Both
// are pure: everything they need is in their arguments, so a test needs no session and no clock.

/**
 * What to do with one slot now.
 *   slot  {id, launchedAt, seen, disabled, setup, run, parkedUntil}
 *   obs   {session (from `claude agents`, or null), marker, relaunch ({model, effort} or null),
 *          idle, held, activity (ms, or null), pending (background tasks still running, or null), stop}
 */
export function decide(slot, obs, cfg, now) {
  if (obs.stop) return slot.id ? 'stop' : 'none';
  if (slot.disabled) return 'none';
  // A heavy run holds the machine: every slot but the holder's goes down, and none starts. Except a diverted
  // slot: one with nothing of its own to resume launches a light session held to tracker-only
  // phases (`obs.divert`), and a light session works on under the usual rules below.
  const heavy = obs.heavy;
  const holder = heavy && heavy.holderSlot !== null && String(heavy.holderSlot) === String(slot.n);
  if (heavy && !holder) {
    if (!slot.id) {
      if (!obs.divert) return 'none';
    } else if (!slot.light) {
      const waited = now - heavy.requestedAt >= (cfg.heavyRun?.safePointSeconds ?? 120) * 1000;
      return obs.session?.status === 'idle' || obs.safePoint || waited ? 'pause' : 'none';
    }
  }
  if (slot.setup === 'pending') return 'setup';
  if (slot.setup === 'running') return 'none';
  // A parked slot found nothing to claim: a new session before the retry would find nothing too.
  if (!slot.id) return slot.parkedUntil && now < slot.parkedUntil ? 'none' : 'launch';
  const age = now - slot.launchedAt;
  const starting = age < cfg.startTimeoutSeconds * 1000;
  if (!obs.session) {
    if (!slot.seen) return starting ? 'none' : 'failed-start';
    // Gone on its own. Right after starting, that is a start that failed (an auth error, a bad
    // flag); later, it is a session that ended: start the next one, which resumes its card.
    return starting ? 'failed-start' : 'forget';
  }
  // Every marker waits for an idle session: one still writing its last message is not stopped. A
  // finished card wins over the others, since its slot is about to start clean anyway; nothing
  // left to claim wins over a model to claim it with.
  if (obs.marker && obs.session.status === 'idle') return 'recycle';
  // A spend cap stopped the run: its card asks its person, so the slot is freed, the card kept.
  if (obs.held && obs.session.status === 'idle') return 'hold';
  if (obs.idle && obs.session.status === 'idle') return 'park';
  if (obs.relaunch && obs.session.status === 'idle') return 'relaunch';
  // The marker alone is not "finished": a Stop hook may send the session back to work, and then
  // it is busy again, and that writes to the transcript. A finished session that stays busy with
  // a silent transcript is one holding something armed (a Monitor on `tail -F`): `done` already
  // released its claims and parked the worktree, so nothing it does later can land on the card.
  if (obs.marker && now - (obs.activity ?? slot.launchedAt) >= cfg.doneGraceSeconds * 1000) return 'recycle';
  // A turn that ended with no marker and no background task left running waits on nothing that could wake it: its
  // slot is freed after a short grace (a Stop hook may still send it back), not after idleMinutes. A count it could
  // not read (null) keeps the old wait.
  const silentFor = now - (obs.activity ?? slot.launchedAt);
  if (!holder && obs.session.status === 'idle' && obs.pending === 0 && silentFor >= (cfg.endedTurnSeconds ?? 180) * 1000) {
    return 'recycle-silent';
  }
  // Silence is: no transcript write for idleMinutes means nobody is working.
  // The holder waits on its run in the background and writes nothing for a long time: not silence.
  if (!holder && now - (obs.activity ?? slot.launchedAt) >= cfg.idleMinutes * 60_000) return 'recycle-silent';
  return 'none';
}

/** The slot after `action` ran, given the result of running it. Pure. */
export function transition(slot, action, result, cfg, now) {
  switch (action) {
    case 'launch':
      return result.id
        ? { ...slot, id: result.id, launchedAt: now, seen: false, parkedUntil: null, keepRun: false, blocked: null, ...(slot.contextNote ? { contextNote: undefined } : {}) }
        : failedStart(slot, cfg, result.error ?? 'claude --bg printed no session id');
    case 'park':
      // No card was finished, and none is held: the next session starts once the retry is due.
      return { ...slot, id: null, failedStarts: 0, parkedUntil: now + cfg.idleRetryMinutes * 60_000 };
    case 'failed-start':
      return failedStart({ ...slot, id: null }, cfg, 'the session ended before it started working');
    case 'forget':
    case 'hold':
      // Neither a finished card nor a failed start: a raise resumes the card in a later session.
      return { ...slot, id: null, failedStarts: 0 };
    case 'recycle':
      return { ...slot, id: null, failedStarts: 0, cards: (slot.cards ?? 0) + 1 };
    case 'relaunch':
      if (result.run.reselect) return { ...slot, id: null, failedStarts: 0, keepRun: false, skipAuthorFor: result.run.reselect, run: null };
      // Same card, other model: no card was finished, and `run` stays for every later session.
      return { ...slot, id: null, failedStarts: 0, keepRun: true, ...(result.run.contextNote ? { contextNote: result.run.contextNote } : {}),
        run: { model: result.run.model, effort: result.run.effort, ...(result.run.role ? { role: result.run.role } : {}), ...(result.run.toolTier ? { toolTier: result.run.toolTier } : {}), ...(result.run.provider ? { provider: result.run.provider } : {}) } };
    case 'pause':
      // Claim, worktree, conversation, `cards` and `run` stay: only the session goes.
      return { ...slot, id: null, paused: { since: now }, pausedSession: slot.id };
    case 'recycle-silent':
    case 'stop':
      return { ...slot, id: null };
    case 'setup':
      return { ...slot, setup: result.ok === false ? 'failed' : 'running', ...(result.ok === false ? { disabled: true, reason: result.error } : {}) };
    default:
      return slot;
  }
}

function failedStart(slot, cfg, why) {
  const failedStarts = (slot.failedStarts ?? 0) + 1;
  const disabled = failedStarts >= cfg.maxFailedStarts;
  return { ...slot, id: null, failedStarts, disabled, reason: disabled ? `${failedStarts} failed starts in a row: ${why}` : why };
}
