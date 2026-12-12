// While another slot's heavy run holds the machine, a slot with nothing of its own to resume is
// diverted to tracker-only work (`heavyRun.divert.phases`) instead of pausing. Its session is "light": the lease
// never pauses it, its grant does not wait for it, and its tools refuse to run tests (`AUTOLOOP_LIGHT`).
import { divertPhases } from './heavy-run.mjs';
import { slotPhases } from './lanes.mjs';

/**
 * Whether a slot is diverted this poll instead of staying paused: a heavy run is active and not this slot's, the
 * loop runs some divert phase, the slot has no session, and it has nothing of its own to resume (no claim, and
 * `needsResume` says no), or it is already light (a relaunch of a light session). A check that cannot answer is
 * work to resume: the slot then pauses, as before.
 */
export async function divertable(ctx, state, slot, heavy, deps) {
  const no = { divert: false, probe: slot.divertProbe ?? null };
  if (!heavy.active || slot.id || String(heavy.holderSlot) === String(slot.n)) return no;
  const phases = divertPhases(ctx.config, slotPhases(state, slot));
  if (phases.length === 0) return no;
  if (slot.light) return { ...no, divert: true };
  if (!deps.needsResume || deps.needsResume(slot)) return no;
  const claimed = deps.claimOf?.(slot) ?? null;
  if (!claimed) return { ...no, divert: true };
  // A claim on a card in a divert phase is tracker-only work too: its phase is asked once per claim and lease.
  const lease = heavy.lease?.id ?? null;
  const known = slot.divertProbe?.lease === lease && slot.divertProbe?.key === claimed ? slot.divertProbe : null;
  const probe = known ?? { lease, key: claimed, phase: (await deps.unitPhase?.(slot, claimed)) ?? null };
  return { divert: phases.includes(probe.phase), probe };
}

/** The phase of a held card's unit, from the project's `doneCheck.command` (it prints `phase` beside its verdict). */
export async function unitPhaseFrom(runLiaison, command, slot, key) {
  if (!command) return null;
  const r = await runLiaison(command, { AUTOLOOP_CARD: key, AUTOLOOP_SLOT: String(slot.n) });
  try {
    const phase = JSON.parse(String(r?.stdout ?? '').trim().split(/\r?\n/).pop()).phase;
    return typeof phase === 'string' ? phase : null;
  } catch {
    return null;
  }
}

/** What `slot` reads as RESUME, short of the claim: a `wt/` branch, uncommitted changes, a merge. No answer: true. */
export function needsResume(git) {
  const branch = git(['branch', '--show-current']);
  const status = git(['status', '--porcelain', '--untracked-files=no']);
  if (branch.status !== 0 || status.status !== 0) return true;
  return /^wt\//.test(branch.stdout.trim()) || status.stdout.trim() !== '' || git(['rev-parse', '-q', '--verify', 'MERGE_HEAD']).status === 0;
}

/** The `{{LIGHT}}` line of the prompt's last section. */
export function lightNote(light, phases) {
  if (!light) return "No heavy test run diverted this session: the loop's phases above apply.";
  return `**This session is diverted: another slot's heavy test run holds the machine.** Take only a card in ${phases.join(', ')} ` +
    "(this replaces step 3's phases), write only to the tracker, and never build, run a test or a check, start a server, " +
    'or change, commit or switch anything in this worktree. Nothing free in those phases: `idle`, as step 3 says.';
}

/** The variables a light session carries. */
export const lightEnv = (light, phases) => (light ? { AUTOLOOP_LIGHT: '1', AUTOLOOP_PHASES: phases.join(',') } : {});
