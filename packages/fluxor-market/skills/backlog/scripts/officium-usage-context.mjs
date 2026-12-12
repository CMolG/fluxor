import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const safeId = id => typeof id === 'string' && /^[a-zA-Z0-9_-]{1,80}$/.test(id);
function read(dir, name) {
  try { return readFileSync(join(dir, name), 'utf8'); }
  catch (error) { if (error.code === 'ENOENT') return ''; throw error; }
}

// The pick alone can lose a race. Only a successful claim from this launch or a held
// claim resumed by the supervisor confirms an otherwise invisible delegated pickup.
export function confirmedCard(env) {
  const { AUTOLOOP_PICK: key, AUTOLOOP_SESSION_ID: launch, AUTOLOOP_CONTEXT_DIR: dir } = env;
  if (!env.AUTOLOOP_SLOT || env.AUTOLOOP_RUN_PROVIDER !== 'codex' || !dir || !safeId(launch) ||
      !/^[A-Za-z][A-Za-z0-9]*-[1-9]\d*$/.test(key)) return null;
  // null means no evidence. false is a veto, including when a legacy claim is present.
  if (!env.AUTOLOOP_CHECKPOINT) return null;
  if (key !== env.AUTOLOOP_CHECKPOINT) return false;
  try {
    const receipt = readFileSync(join(dir, 'claimed-' + launch + '.json'), 'utf8');
    return JSON.parse(receipt)?.key === key ? key : false;
  } catch (error) {
    if (error.code === 'ENOENT') return env.AUTOLOOP_RESUMED === key ? key : null;
    return false;
  } // A partial receipt is not evidence. Still report the tokens.
}

// Ephemeral read helpers have actual usage but no independent rollout. Project their
// native counts into the same subagent reader as a conventional nested session.
export function delegatedUsage(env, session) {
  const dir = env.AUTOLOOP_CONTEXT_DIR;
  if (!dir || !safeId(session) || env.AUTOLOOP_RUN_PROVIDER !== 'codex') return [];
  const seen = new Set(), agents = [];
  for (const line of read(dir, 'officium-agent-' + session + '.jsonl').split('\n')) {
    if (!line) continue;
    let row;
    try { row = JSON.parse(line); } catch { continue; } // a final line still being written
    if (!safeId(row?.id) || seen.has(row.id) || !Number.isFinite(Date.parse(row.at)) || !row.model) continue;
    seen.add(row.id);
    const u = row.usage;
    const valid = u && [u.input, u.cachedInput, u.output].every(n => Number.isSafeInteger(n) && n >= 0) && u.cachedInput <= u.input;
    const usage = valid ? { input_tokens: u.input - u.cachedInput, cache_read_input_tokens: u.cachedInput, output_tokens: u.output } : undefined;
    agents.push({ entries: [{ type: 'assistant', timestamp: row.at, message: { id: row.id, model: row.model, usage } }],
      meta: { agentType: 'officium-agent' }, text: line });
  }
  return agents;
}
