// The tools a session gets from the tool tier its role declares. A tier is a launch
// property, not a prompt rule: `toolSurface` gives the flags and the environment the agent CLI is started
// with, and the project's guard hook reads AUTOLOOP_TOOL_TIER to hold the shell. Pure; the supervisor
// does the launch. The flags that hold a tier belong to the provider's launcher: Claude Code's are the default.
import { tierArgs as claudeTierArgs } from './launchers/claude-code.mjs';
import { readFileSync } from 'node:fs';

/**
 * Officium's write operations, generated off the registry's modes and checked in:
 * `tiers.test.mjs` fails when the registry and this list drift. Under the per-operation tool surface each one
 * is a tool named `mcp__officium__<key with . as _>`, so a session below `write` is denied it by name.
 */
const WRITE_OPERATIONS = JSON.parse(readFileSync(new URL('./officium-write-operations.json', import.meta.url), 'utf8'));

/** What a `comment` session may still write: comments (card and page). Every other write operation is denied. */
const COMMENT_ALLOWED = new Set(['cards.comment', 'docs.comments.add']);

/** The per-operation Officium tool a write operation becomes. */
export const officiumToolName = (key) => `mcp__officium__${key.replaceAll('.', '_')}`;

/** The Officium write tools a tier is denied by name; none for `write`. */
export function deniedOfficiumTools(tier) {
  if (tier === 'write') return [];
  return WRITE_OPERATIONS.filter((k) => tier !== 'comment' || !COMMENT_ALLOWED.has(k)).map(officiumToolName);
}

/** What a session may do with its tools, narrowest first. */
export const TIERS = ['read', 'comment', 'write'];

/**
 * The launch arguments and environment that hold a session to its tier. A `write` session, a run with no tier
 * and tiers switched off (`config.enabled` false) launch exactly as they did before the tiers. An unknown tier
 * throws: a session never starts on a tier it cannot read.
 */
export function toolSurface(tier, config, tierArgs = claudeTierArgs) {
  if (!config?.enabled || !tier || tier === 'write') return { args: [], env: {} };
  if (!TIERS.includes(tier)) throw new Error(`a tool tier is one of ${TIERS.join(', ')}, not: ${tier}`);
  return { args: tierArgs(tier, deniedOfficiumTools(tier)), env: { AUTOLOOP_TOOL_TIER: tier } };
}
