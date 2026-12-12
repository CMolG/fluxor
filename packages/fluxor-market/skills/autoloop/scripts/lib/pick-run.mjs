// The run a slot's next session starts on: the supervisor itself (no model, no session) runs the
// project's `pickRun.command` before each launch, and starts the session on the model and effort it prints. The
// skill stays tracker-agnostic: the command is the project's (the backlog skill's `officium-next-run.mjs` on
// Officium). Pure; the supervisor does the I/O.
import { TIERS } from './tiers.mjs';

/** The provider a run names when it names none. */
export const DEFAULT_PROVIDER = 'claude-code';

/** A provider id as the board writes it: lower-case words joined by hyphens, never empty. */
export const validProvider = (p) => typeof p === 'string' && /^[a-z][a-z0-9-]*$/.test(p);

/** The providers this machine's loop launches: `launchableProviders` in its config, Claude Code alone by default. */
export const launchable = (config) => config?.launchableProviders ?? [DEFAULT_PROVIDER];

/** The efforts a session runs with: `relaunch` and `pickRun` accept these and no others. */
export const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];

/**
 * A tracker's unit key, as the session is told it: a card, `PROJ-123`, or an epic's in-flight review, `PROJ-123@review`
 * (the suffix used to be dropped, so the slot was told it had no card while the server leased the unit to it).
 */
export const CARD_KEY = /^[A-Za-z][A-Za-z0-9]*-\d+(@review)?$/;

/**
 * A launch that failed puts the unit's server lease down at once (`pickRun.releaseCommand <KEY>`),
 * instead of holding it until its TTL lapses while no session works it. Returns whether a release was asked for.
 */
export async function releaseLease(deps, config, key, env = {}) {
  const command = config?.pickRun?.releaseCommand;
  if (!command || typeof key !== 'string' || !CARD_KEY.test(key)) return false;
  await deps.runLiaison(`${command} ${key}`, { ...env, AUTOLOOP_CARD: key });
  return true;
}

/** A role id as the board writes it. */
const ROLE = /^[a-z0-9]+(-[a-z0-9]+)*$/;

/** Whether `role` is a role id as the board writes it. */
export const isRole = (role) => typeof role === 'string' && ROLE.test(role);

/** The role a slot's run is for, or null: the one rule the prompt and the session's variables both read. */
export function runRole(slot) {
  const role = slot?.run?.role;
  return isRole(role) ? role : null;
}

/**
 * The command's stdout: ONE JSON line `{"model", "effort"}`, and optionally `"toolTier"`, `"key"`, the unit the run
 * is for (the session is told it, so it takes that card instead of ranking the backlog again), and `"role"`, the
 * eligible role the run is for. Anything else, a null field, or a tier that is not one of the
 * tiers, is no run: null. A key that is no unit key, or a role that is no role id, is left out.
 */
export function parseRun(stdout) {
  const lines = String(stdout ?? '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (lines.length !== 1) return null;
  let v;
  try {
    v = JSON.parse(lines[0]);
  } catch {
    return null;
  }
  const model = typeof v?.model === 'string' ? v.model.trim() : '';
  if (!model || !EFFORTS.includes(v.effort)) return null;
  if (v.toolTier !== undefined && !TIERS.includes(v.toolTier)) return null;
  // the provider the card's cell names; absent reads as Claude Code, and is left out of the run.
  if (v.provider !== undefined && !validProvider(v.provider)) return null;
  const provider = v.provider ?? DEFAULT_PROVIDER;
  const card = typeof v.key === 'string' && CARD_KEY.test(v.key.trim()) ? { card: v.key.trim() } : {};
  const role = typeof v.role === 'string' && ROLE.test(v.role.trim()) ? { role: v.role.trim() } : {};
  // The routing lockfile's trace fields, when the tracker routed the run: kept whole or not at all.
  const r = v.routing;
  const routed = r && ['profileVersion', 'matrixHash', 'cell', 'targetModel'].every((f) => typeof r[f] === 'string' && r[f])
    ? { routing: { profileVersion: r.profileVersion, matrixHash: r.matrixHash, cell: r.cell, targetModel: r.targetModel, fallbacks: Array.isArray(r.fallbacks) ? r.fallbacks.filter((f) => typeof f === 'string') : [] } }
    : {};
  return { model, effort: v.effort, ...(provider === DEFAULT_PROVIDER ? {} : { provider }), ...(v.toolTier === undefined ? {} : { toolTier: v.toolTier }), ...role, ...routed, ...card };
}
