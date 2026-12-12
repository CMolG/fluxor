import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { dirname, join } from 'node:path';

const threadFile = (dir, thread) => dir && typeof thread === 'string' && /^[a-zA-Z0-9_-]{1,80}$/.test(thread)
  ? join(dir, 'officium-agent-' + thread + '.jsonl') : null;

// Ephemeral inference has no rollout for the supervisor to discover. Save its actual usage once
// per invocation, tagged with the originating session, even when a receipt is reused.
export function recordAgentUsage(original, agent, env = process.env) {
  const row = { id: randomUUID(), at: new Date().toISOString(), model: agent.model, status: agent.status, usage: agent.usage ?? null };
  const body = JSON.stringify(row) + '\n';
  writeFileSync(join(dirname(original), 'summary-' + row.id + '.json'), body, { flag: 'wx', mode: 0o400 });
  const file = threadFile(env.AUTOLOOP_CONTEXT_DIR, env.CODEX_THREAD_ID);
  if (file) appendFileSync(file, body, { mode: 0o600 });
}

export function agentUsage(dir, thread) {
  const file = threadFile(dir, thread);
  if (!file || !existsSync(file)) return null;
  const result = { attempts: 0, unmetered: 0, fresh: 0, cached: 0, output: 0, gross: 0 };
  for (const line of readFileSync(file, 'utf8').trimEnd().split('\n').filter(Boolean)) {
    const { usage } = JSON.parse(line);
    result.attempts++;
    if (!usage) { result.unmetered++; continue; }
    const cached = usage.cachedInput ?? 0;
    result.fresh += usage.input - cached;
    result.cached += cached;
    result.output += usage.output;
    result.gross += usage.input + usage.output;
  }
  return result;
}
