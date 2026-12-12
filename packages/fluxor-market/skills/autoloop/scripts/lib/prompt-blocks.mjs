// A loop session's start, in the order a prompt cache can reuse it (`promptBlocks: true`):
//   system  1. the protocol (the rendered worker prompt: harness rules, tools, how to work a card)
//           2. the role the run was resolved for, with its definition
//           3. the unit's epic context pack: the same bytes for every phase and session of one epic
//   user    4. the checkpoint (or card) the session builds now, with its plan
//           5. what changes every session: the pick, the run, the tier, the slot
// The system part goes to the CLI as an appended system prompt, which it caches with its own; it changes only when
// the slot's role or epic does. The user part is what differs from one session to the next. Pure.

const section = (title, body) => (body ? `## ${title}\n\n${String(body).trim()}\n` : '');

/** The role block: its definition when the harness has one, else the role's name alone. */
export function roleBlock(role, definition) {
  if (!role) return '';
  return section(`Your role: ${role}`, definition?.trim() || `Work this session as \`${role}\`; read its atom before you start.`);
}

/** The checkpoint block, from the tracker's unit context. */
export function checkpointBlock(checkpoint, sweepEpic = null) {
  if (!checkpoint?.key) return '';
  const ofEpic = sweepEpic && sweepEpic !== checkpoint.key ? `, checkpoint of epic \`${sweepEpic}\` (your unit)` : '';
  const parts = [`\`${checkpoint.key}\`${checkpoint.title ? `: ${checkpoint.title}` : ''}${checkpoint.status ? ` (${checkpoint.status})` : ''}${ofEpic}`];
  if (checkpoint.description) parts.push(`### What\n\n${checkpoint.description.trim()}`);
  if (checkpoint.actionPlan) parts.push(`### Plan\n\n${checkpoint.actionPlan.trim()}`);
  return section('The work now', parts.join('\n\n'));
}

/** `{system, user}`: blocks 1-3 and 4-5, each in its fixed order, empty blocks left out. */
export function launchBlocks({ protocol, role = null, roleDefinition = null, pack = null, epic = null, checkpoint = null, session = '', sweepEpic = null }) {
  const system = [String(protocol ?? '').trim(), roleBlock(role, roleDefinition), section(`Epic context pack${epic ? ` (${epic})` : ''}`, pack)]
    .filter(Boolean).join('\n\n');
  const user = [checkpointBlock(checkpoint, sweepEpic), section('This session', session)].filter(Boolean).join('\n\n')
    || 'Start: follow the protocol in your system prompt.';
  return { system: `${system}\n`, user: `${user}\n` };
}

/** The rows of a remediation plan the server sent: `{finding, fix, test, check}`, each a non-blank string; anything else is dropped. */
function planRows(plan) {
  if (!Array.isArray(plan)) return [];
  const text = (v) => (typeof v === 'string' ? v.trim() : '');
  return plan.map((r) => (r && typeof r === 'object' ? { finding: text(r.finding), fix: text(r.fix), test: text(r.test), check: text(r.check) } : null))
    .filter((r) => r && r.finding && r.fix && r.test && r.check);
}

/** The unit context a project's `unitContext.command` prints for a card: `{epic, pack, checkpoint}`, or null. */
export function parseUnitContext(stdout) {
  try {
    const v = JSON.parse(String(stdout ?? '').trim().split(/\r?\n/).pop());
    if (!v || typeof v !== 'object') return null;
    const excludedMods = Array.isArray(v.excludedMods) ? v.excludedMods.filter((m) => typeof m === 'string' && /^[a-z0-9]+(-[a-z0-9]+)*$/.test(m)) : [];
    const siblings = Array.isArray(v.siblings) ? v.siblings.filter((k) => typeof k === 'string') : [];
    const remediation = v.remediation && typeof v.remediation === 'object' && /^P[01]$/.test(v.remediation.severity ?? '') ? { ...v.remediation, plan: planRows(v.remediation.plan) } : null;
    return { epic: typeof v.epic === 'string' ? v.epic : null, pack: typeof v.pack === 'string' ? v.pack : null, checkpoint: v.checkpoint && typeof v.checkpoint === 'object' ? v.checkpoint : null, excludedMods, siblings, remediation };
  } catch {
    return null;
  }
}
