// Per-process controls for how much skill description a client puts in its prompt. Each control is data a launcher adds
// to ONE process (env or args), never a file edit, so it reverses by not passing it. None disables a skill or a tool:
// every skill stays reachable natively and through `worker-context.mjs skills show`.
//
// STATUS IS HONEST. `verified` would mean confirmed against the installed client's own help or a measured run. This
// file was written where the clients could not be run, so every control is `unverified`; `verifyWith` says how to
// promote one (help text, then the meter's first-turn input with and without the control).

const STATUSES = ['verified', 'documented', 'unverified'];

const CLAUDE = (budget) => [
  {
    id: 'claude-env-skill-char-budget', status: 'unverified', scope: 'process',
    env: { SLASH_COMMAND_TOOL_CHAR_BUDGET: String(budget) }, args: [],
    what: 'Caps the characters of skill descriptions Claude Code lists in the prompt (its documented env override of the default budget).',
    reverse: 'Do not pass the variable: the next process uses the client default. Nothing is persisted.',
    verifyWith: ['claude -p "ok" with and without the env, then worker-context.mjs meter: the first turn\'s fresh input should drop with a small budget'],
  },
  {
    id: 'claude-settings-env-skill-char-budget', status: 'unverified', scope: 'process',
    env: {}, args: ['--settings', JSON.stringify({ env: { SLASH_COMMAND_TOOL_CHAR_BUDGET: String(budget) } })],
    what: 'The same budget through the per-process --settings JSON the launcher already merges.',
    reverse: 'Drop the two arguments.',
    verifyWith: ['claude --help (lists --settings)', 'meter comparison as above'],
  },
];

// `documented`: the two Codex controls below were found in the installed Codex by the parent session (feature list and
// config keys), not run by this tool. A launcher promotes them to `verified` after a `debug prompt-input` comparison.
// The budget is in characters for Claude; Codex counts tokens, so it gets about a quarter of it.
const CODEX = (budget) => [
  {
    id: 'codex-omit-skill-descriptions', status: 'documented', scope: 'process', env: {}, args: ['--enable', 'omit_skill_descriptions'],
    what: 'Codex lists only skill names in its prompt; descriptions are left out. Pair it with `worker-context.mjs skills catalog` so the worker still sees the few that matter. Every skill stays reachable natively.',
    reverse: 'Drop the two arguments.',
    verifyWith: ['codex features list (omit_skill_descriptions is listed)', 'codex debug prompt-input with and without the flag: the skills section loses its descriptions'],
  },
  {
    id: 'codex-skills-max-context-tokens', status: 'documented', scope: 'process', env: {}, args: ['-c', `skills.max_context_tokens=${Math.max(1, Math.floor(budget / 4))}`],
    what: 'Caps the tokens Codex spends on the skills section of its prompt (a per-process `-c` override, the channel the launcher already uses for model_reasoning_effort).',
    reverse: 'Drop the two arguments.',
    verifyWith: ['codex debug prompt-input with and without the override', 'worker-context.mjs meter: first-turn input drops with a small value'],
  },
];

/** The controls of one client for a budget in characters. */
export function clientControls(client, { budget = 4000 } = {}) {
  if (!['claude', 'codex'].includes(client)) throw new Error(`unknown client: ${client} (claude or codex)`);
  if (!Number.isInteger(budget) || budget <= 0) throw new Error('budget must be a positive integer');
  return {
    client,
    controls: client === 'claude' ? CLAUDE(budget) : CODEX(budget),
    fallback: {
      description: 'Pass nothing. The client lists its skills natively as it does today; the worker adds the compact catalog (worker-context.mjs skills catalog) to its prompt and loses nothing.',
      env: {}, args: [],
    },
  };
}

/**
 * The launch with the control added, plus how to undo it. Never mutates `base`. `mode`: 'fallback' adds nothing;
 * a control id applies that one; default applies the first control that has something to pass. Codex's two controls
 * combine: pass `mode: 'all'` to apply every one that has something to pass.
 */
export function applyControl(client, { budget, mode } = {}, base = { env: {}, args: [] }) {
  const spec = clientControls(client, { budget });
  const picked = mode === 'fallback' ? []
    : spec.controls.filter((c) => (mode && mode !== 'all' ? c.id === mode : true) && (Object.keys(c.env).length || c.args.length)).slice(0, mode === 'all' ? undefined : 1);
  const env = { ...base.env };
  const args = [...base.args];
  for (const c of picked) { Object.assign(env, c.env); args.push(...c.args); }
  return {
    env, args, applied: picked.map((c) => ({ id: c.id, status: c.status })),
    undo: { unsetEnv: picked.flatMap((c) => Object.keys(c.env)), removeArgs: picked.flatMap((c) => c.args) },
  };
}

/** Whether each flag appears in a client's help text (the parent captures the help; this never runs the client). */
export function verifyAgainstHelp(helpText, flags) {
  return flags.map((flag) => ({ flag, found: new RegExp(`(^|[\\s,])${flag.replace(/[-\\^$*+?.()|[\]{}]/g, '\\$&')}([\\s=<,]|$)`, 'm').test(helpText) }));
}

export { STATUSES };
