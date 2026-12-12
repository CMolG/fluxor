// The launchers by provider. A run names its provider; one that names none is Claude Code.
import { create as claudeCode, PROVIDER as CLAUDE_CODE } from './claude-code.mjs';
import { create as codex, LOCAL, PROVIDER as CODEX } from './codex.mjs';

/** The launcher factories this build ships, by provider id. */
export const LAUNCHERS = { [CLAUDE_CODE]: claudeCode, [CODEX]: codex(CODEX), [LOCAL]: codex(LOCAL) };

/** The provider a run names; a run with no provider is Claude Code, so every stored `{model, effort}` launches as before. */
export const providerOf = (run) => run?.provider ?? CLAUDE_CODE;

/** The launcher for `provider`, or null when this build has none: the caller refuses, never substitutes another. */
export function launcherFor(ctx, provider = CLAUDE_CODE) {
  return Object.hasOwn(LAUNCHERS, provider) ? LAUNCHERS[provider](ctx) : null;
}
