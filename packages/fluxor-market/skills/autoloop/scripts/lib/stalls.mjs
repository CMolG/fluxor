// A unit no session can advance. The tracker hands a slot back its own unfinished unit before any new pick, and when
// that unit's next step waits on something outside it (a sibling's review, a person's decision), every session reads
// the same thing and ends: on 2026-11-24 two slots spent two hours that way and delivered nothing. The supervisor sees
// what the tracker cannot: the unit's `wt/` branch tip before and after each session, and how the session ended. A
// session progressed when it moved the tip or ended with a plain `done`, which the done gate allows only once the unit
// has left its phase (a refine or a review commits nothing and still moves the card). Two sessions in a row that did
// neither put the unit on a cooldown, and the pick leaves it out until the cooldown ends. Pure.

/** Sessions in a row with no new commit that put a unit on a cooldown. */
export const STALL_SESSIONS = 2;

/** How long a stalled unit stays out of the picks: long enough for a review or an answer to land. */
export const COOLDOWN_MS = 4 * 60 * 60_000;

/** Whether a session progressed: its branch tip moved (null: no branch), or it ended with a plain `done`. */
export const progressed = ({ before, after, plainDone }) => Boolean(plainDone) || (before ?? null) !== (after ?? null);

/**
 * Records a session on `key` that ended, `moved` saying whether it progressed. Returns the new map, and
 * `cooled: true` when this session put the unit on a cooldown. Expired entries are dropped.
 */
export function noteEnd(stalls, key, moved, now, { immediate = false } = {}) {
  const kept = Object.fromEntries(Object.entries(stalls ?? {}).filter(([, s]) => !s.until || s.until > now));
  if (moved) {
    delete kept[key];
    return { stalls: kept, cooled: false };
  }
  const sessions = (kept[key]?.until ? 0 : kept[key]?.sessions ?? 0) + 1;
  // A turn that ended on a question to a person (ended-on-question.mjs) reads the same again: cool at once.
  const cooled = immediate || sessions >= STALL_SESSIONS;
  kept[key] = cooled ? { sessions, until: now + COOLDOWN_MS } : { sessions };
  return { stalls: kept, cooled };
}

/** The keys on a cooldown at `now`, for the pick's exclusions. */
export function stalled(stalls, now) {
  return Object.entries(stalls ?? {}).filter(([, s]) => s.until > now).map(([key]) => key);
}
