// A lost Stop and a normal Codex exit both need a final cumulative checkpoint. The tracker
// deduplicates by thread and sequence, so a concurrent Stop cannot double the totals.
import { quote } from './shell-quote.mjs';

export const UNPLANNED_ENDS = new Set(['forget', 'recycle-silent']);
const codexEnds = new Set(['recycle', 'relaunch', 'park', 'hold', 'pause', 'stop']);

export async function recoverUsage(deps, config, slot, action, env = {}) {
  const command = config?.usageRecovery?.command;
  const codex = slot.run?.provider === 'codex';
  if (!command || !(UNPLANNED_ENDS.has(action) || (codex && codexEnds.has(action)))) return false;
  const session = deps.sessionOf?.(slot) ?? (codex ? null : slot.sessionId);
  const transcript = session ? (deps.transcriptOf?.(slot) ?? null) : null;
  if (!transcript) {
    if (codex && slot.id) deps.log?.('slot ' + slot.n + ': usage unavailable, no Codex rollout');
    return false;
  }
  const context = slot.workerContext?.env ?? {};
  const extra = codex ? {
    AUTOLOOP_RUN_PROVIDER: 'codex', AUTOLOOP_PICK: slot.unitKey ?? '',
    AUTOLOOP_CHECKPOINT: context.AUTOLOOP_CHECKPOINT ?? '', AUTOLOOP_CONTEXT_DIR: context.AUTOLOOP_CONTEXT_DIR ?? '',
    AUTOLOOP_SESSION_ID: slot.launchId ?? '', AUTOLOOP_RESUMED: slot.resumes ?? '',
  } : {};
  const result = await deps.runLiaison(command + ' --transcript ' + quote(transcript) + ' --session ' + quote(session), { ...env, ...extra });
  if (result?.error) {
    deps.log?.('slot ' + slot.n + ': usage recovery failed: ' + result.error);
    return false;
  }
  return true;
}
