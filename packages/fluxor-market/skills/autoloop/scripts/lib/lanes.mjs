// Lanes: each slot takes cards only in its lane's phases, so a loop can run many slots that
// review or plan, which costs a session and little else, and few that build. A build lane takes Ready and To do; a
// review lane takes Review and Refine; `all` is the backlog's own order. Pure, so the tests and the supervisor agree.
import { PHASES } from './context.mjs';

export const LANE_PHASES = Object.freeze({
  build: Object.freeze(['ready', 'todo']),
  review: Object.freeze(['review', 'refine']),
  all: null,
});

/**
 * `build:4,review:8` (or the config's `lanes`: [{name, slots, phases?}]) -> {lanes: [{name, slots, phases}]}. A
 * lane's own `phases` wins over its name's. An unknown name with no phases, a bad count or a bad phase -> {error}.
 */
export function parseLanes(spec) {
  if (spec === undefined || spec === null || spec === '') return { lanes: null };
  const items = typeof spec === 'string'
    ? spec.split(',').map((part) => part.trim()).filter(Boolean).map((part) => {
      const [name, slots] = part.split(':');
      return { name: name?.trim().toLowerCase(), slots: Number(slots) };
    })
    : spec;
  const lanes = [];
  for (const item of items) {
    const name = String(item.name ?? '').toLowerCase();
    if (!Number.isInteger(item.slots) || item.slots < 1) return { error: `Lane ${name || '?'} needs a slot count of 1 or more.` };
    const phases = item.phases ?? (name in LANE_PHASES ? LANE_PHASES[name] : undefined);
    if (phases === undefined) return { error: `Unknown lane ${name}: use ${Object.keys(LANE_PHASES).join(', ')}, or give it phases.` };
    const unknown = (phases ?? []).filter((p) => !PHASES.includes(p));
    if (unknown.length) return { error: `Lane ${name}: unknown phase(s) ${unknown.join(', ')}.` };
    lanes.push({ name, slots: item.slots, phases: phases === null ? null : PHASES.filter((p) => phases.includes(p)) });
  }
  return { lanes };
}

export const laneSlots = (lanes) => (lanes ?? []).reduce((sum, lane) => sum + lane.slots, 0);

/** The lane of slot `n` (1-based): the lanes fill the slots in their order. Null when the loop has none. */
export function laneOf(lanes, n) {
  let first = 1;
  for (const lane of lanes ?? []) {
    if (n < first + lane.slots) return lane;
    first += lane.slots;
  }
  return null;
}

/** The phases slot `slot` picks in: its lane's (null: all), else the loop's `--phases`. */
export function slotPhases(state, slot) {
  const lane = laneOf(state?.lanes, slot.n);
  return lane ? lane.phases : (state?.phases ?? null);
}

/** Whether slot `slot` builds: a lane of all phases, or one with Ready or To do. A loop with no lanes builds anywhere. */
export function builds(state, slot) {
  const phases = slotPhases(state, slot);
  return !phases || phases.includes('todo') || phases.includes('ready');
}

/** `build:4, review:8` for the status line, or null. */
export const lanesText = (lanes) => (lanes?.length ? lanes.map((l) => `${l.name}:${l.slots}`).join(', ') : null);
