// Profiles: two lane layouts the supervisor switches between, read from its own slots, never from the tracker. The
// first (an unblocking one: many slots that review and plan) runs while there is review and planning to do; once
// `profileSwitch.idleSlots` of its non-building slots are parked with nothing to take, the second (an implementing
// one: many slots that build) takes over. When every non-building slot of the second has been at work for
// `profileSwitch.busyMinutes`, review and planning are piling up, and the first comes back. In the Officium flow lab
// (FlowSimLanesTest), on a board of 6 Review, 100 To do and 33 Refine cards, twelve slots switching between 4+8 and 8+4
// delivered 14% more approvals an hour than six slots on every phase with two tokens, and 51% more with three, and
// switched once a run; a switch read from the board's counts instead flapped about fifty times.
import { builds, laneSlots, parseLanes } from './lanes.mjs';

export const SWITCH_DEFAULTS = Object.freeze({ idleSlots: 2, busyMinutes: 30 });

/** The config's `profiles` ([{name, lanes}], two of them, the same slot count) -> {profiles} or {error}. */
export function parseProfiles(spec) {
  if (!spec) return { profiles: null };
  if (!Array.isArray(spec) || spec.length !== 2) return { error: 'profiles: give exactly two, the unblocking one first.' };
  const profiles = [];
  for (const p of spec) {
    const { lanes, error } = parseLanes(p.lanes);
    if (error) return { error: `profile ${p.name}: ${error}` };
    if (!lanes) return { error: `profile ${p.name} has no lanes.` };
    profiles.push({ name: String(p.name), lanes });
  }
  if (laneSlots(profiles[0].lanes) !== laneSlots(profiles[1].lanes)) return { error: 'profiles: both must hold the same number of slots.' };
  return { profiles };
}

/**
 * One poll of the switch. `state.profiles` and `state.profile` ({index, since, busySince}) are the loop's; `slots`
 * are this poll's. Returns {lanes, profile, switched}: `switched` is the log line of a switch, or null.
 */
export function stepProfile(state, slots, now, cfg) {
  if (!state.profiles?.length) return { lanes: state.lanes ?? null, profile: state.profile ?? null, switched: null };
  const sw = { ...SWITCH_DEFAULTS, ...(cfg?.profileSwitch ?? {}) };
  const at = state.profile ?? { index: 0, since: now, busySince: null };
  const current = state.profiles[at.index];
  const view = { lanes: current.lanes };
  const reviewers = slots.filter((s) => !builds(view, s) && !s.disabled);
  const to = (index, why) => ({
    lanes: state.profiles[index].lanes,
    profile: { index, since: now, busySince: null },
    switched: `profile ${current.name} -> ${state.profiles[index].name}: ${why}`,
  });
  if (at.index === 0) {
    const parked = reviewers.filter((s) => !s.id && s.parkedUntil > now).length;
    if (parked >= sw.idleSlots) return to(1, `${parked} of its ${reviewers.length} reviewing slots parked with nothing to take`);
    return { lanes: current.lanes, profile: at, switched: null };
  }
  const allBusy = reviewers.length > 0 && reviewers.every((s) => Boolean(s.id));
  const busySince = allBusy ? (at.busySince ?? now) : null;
  if (busySince !== null && now - busySince >= sw.busyMinutes * 60_000) {
    return to(0, `all ${reviewers.length} reviewing slots at work for ${sw.busyMinutes} min`);
  }
  return { lanes: current.lanes, profile: { ...at, busySince }, switched: null };
}

/** `profile unblock` for the status line. */
export const profileText = (state) => {
  const p = state.profiles?.[state.profile?.index ?? 0];
  return p ? `profile ${p.name}` : null;
};
