import { CARD_KEY, DEFAULT_PROVIDER, EFFORTS, isRole } from './pick-run.mjs';
import { handoffReady } from './handoff-board.mjs';

// The scheduler's aggregate tool tier can come from a different role.
function sameRun(a, b) {
  return a && b && a.model === b.model && a.effort === b.effort &&
    (a.provider ?? DEFAULT_PROVIDER) === (b.provider ?? DEFAULT_PROVIDER) &&
    (a.toolTier ?? null) === (b.toolTier ?? null);
}

/** A local substitute for an unpinned planning run. The server still owns the claim, transitions and roles. */
export function selectAuthorWindow(policy, slot, unit, phases, admission) {
  const c = unit?.checkpoint, run = slot.run, key = slot.card ?? slot.resumes;
  if (!policy || slot.light || slot.keepRun || !run || run.provider !== 'codex' || run.routing || run.override ||
      run.model !== policy.fromModel || typeof policy.model !== 'string' || !policy.model.trim() ||
      policy.model === run.model || !isRole(run.role) || !EFFORTS.includes(run.effort) ||
      (run.toolTier && run.toolTier !== 'write') || !CARD_KEY.test(key ?? '') || key.endsWith('@review') ||
      unit?.siblings?.length || unit?.remediation || !c || c.key !== key || c.status !== 'refine' ||
      !Number.isSafeInteger(c.version) || c.version < 0 || c.priorFailures !== 0 ||
      (phases && !(phases.includes('refine') && phases.includes('todo')))) return null;
  if (run.role === 'workflow-author' || run.role === 'workflow' || handoffReady(admission) !== true ||
      admission.key !== key || admission.version !== c.version || admission.status !== 'refine' ||
      admission.humanEditPending || admission.workflowReady !== true || admission.runConfigAuthority !== 'card' ||
      !Array.isArray(admission.eligibleRoles) || !admission.eligibleRoles.includes(run.role) ||
      admission.runConfig?.role !== run.role || !sameRun(admission.runConfig, run) ||
      !sameRun(admission.runConfigs?.[run.role], run)) return null;
  return { ...run, model: policy.model, authorWindow: { key, sourceModel: run.model, sourceEffort: run.effort, sourceRole: run.role } };
}

export function authorInstructions(run, cli) {
  const w = run?.authorWindow;
  if (!w) return '';
  return [
    'Plan this card in the author window. Claim it first and verify requirements, failure modes, acceptance tests and the workflow before changing code.',
    `The original planning run is \`${w.sourceModel}\` with effort \`${w.sourceEffort}\` under \`${w.sourceRole}\`. Verify its role cell and load its mods in step 4.`,
    'Write the plan under the assigned planning role, use the board’s current version, check the plan against the source, then move the card to To do. A missing workflow, new human edit or unresolved dependency follows the normal board protocol.',
    `Before editing, run \`${cli} author-next ${w.key} <version>\` with the version returned by the move to To do. Continue only on its build decision. Read the returned implementation role and its required mods, adopt that role and record it on the board with the checked version. Follow the regular branch, tests and publish steps. A handoff ends this window.`,
    `If the plan has an unresolved design or safety decision, reproduce it, save the question and evidence on the card and use \`${cli} relaunch --provider codex --model ${w.sourceModel} --effort ${w.sourceEffort} --role ${w.sourceRole}\` before implementation. Stop after publishing to Review. The next session reviews independently.`,
  ].join('\n');
}

export const independentReviewInstructions = 'Review independently in this fresh session. Read the original diff against its base, acceptance criteria, test evidence and previous findings. Use the compact board receipt as an index, open original evidence when needed, and return unresolved findings with their severity and proof.';

/** Decide using the current, validated card. The next session handles any missing or changed authority. */
export function decideAuthorHandoff(card, { key, model, effort, tier, expectedVersion }) {
  const stop = reason => ({ decision: 'handoff', reason });
  if (!card || card.key !== key || !Number.isSafeInteger(card.version) || card.version < 0 ||
      (expectedVersion !== undefined && expectedVersion !== card.version)) return stop('missing or mismatched board evidence');
  if (handoffReady(card) !== true || card.humanEditPending !== false || card.workflowReady !== true) return stop('board gate, workflow or human action');
  if (card.status !== 'todo' || card.phase !== 'action') return stop('card is outside the author handoff');
  const run = card.runConfig, role = run?.role;
  const cell = card.runConfigs?.[role];
  if (card.runConfigAuthority !== 'card' || !isRole(role) || !Array.isArray(card.eligibleRoles) ||
      !card.eligibleRoles.includes(role) || !sameRun(cell, run)) return stop('implementation role or binding needs the scheduler');
  if (cell.provider !== 'codex' || cell.model !== model || !EFFORTS.includes(cell.effort) || !EFFORTS.includes(effort) ||
      EFFORTS.indexOf(cell.effort) > EFFORTS.indexOf(effort) || (cell.toolTier != null && cell.toolTier !== 'write') ||
      (tier && tier !== 'off' && cell.toolTier !== tier))
    return stop('implementation needs a different run or tool tier');
  const mods = card.mods?.[role] ?? [];
  if (!Array.isArray(mods) || !mods.every(isRole)) return stop('unreadable implementation mods');
  return { decision: 'build', key, version: card.version, role, mods };
}
