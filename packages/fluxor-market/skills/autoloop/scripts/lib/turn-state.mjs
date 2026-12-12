// Whether a session that ended its turn is still waiting on something. A session that ends its turn with no marker
// (no `done`, `idle`, `relaunch` or `hold`) used to keep its slot for `idleMinutes` (30) before it was recycled as
// silent. Replayed over a week of loop transcripts: every session woken more than 3 minutes after its turn ended (110
// of 110) had a background task still running, and 65 sessions that ended with none waited the full 30 minutes for
// nothing. So the transcript says which: the tasks it reports started in the background, less the ones a
// task notification reports finished. Pure: it reads the transcript's text.

/**
 * How a tool result names a task it left running: a background command, one moved there by its timeout, a monitor, a
 * background subagent (its notice names the agent id as the task). An unknown shape reads as nothing started, so a
 * new kind of task is recycled early: add its shape here, with a real line in the test.
 */
const STARTED = /(?:running in background with ID|moved to the background \(ID|Monitor started[^\n]*?task|task[_ ]id|Async agent launched[\s\S]{0,400}?agentId)[:\s]+`?([a-z0-9]{6,})/gi;
/** A task notification, with the task it is about and its status. */
const NOTICE = /<task-id>([a-z0-9]+)<\/task-id>[\s\S]*?<status>(\w+)<\/status>/g;
const FINISHED = new Set(['completed', 'failed', 'killed', 'stopped', 'error']);

/** The text a user entry carries: plain text, and every tool result's content. */
function textOf(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .map((part) => {
      if (part?.type === 'text') return part.text ?? '';
      if (part?.type === 'tool_result') return typeof part.content === 'string' ? part.content : JSON.stringify(part.content ?? '');
      return '';
    })
    .join('\n');
}

/** The background tasks a transcript (JSONL text) reports started and not yet finished. */
export function pendingTasks(jsonl) {
  const live = new Set();
  for (const line of String(jsonl ?? '').split('\n')) {
    let entry;
    try {
      entry = JSON.parse(line);
    } catch {
      continue; // a line being written, or none
    }
    if (entry?.type !== 'user') continue;
    const text = textOf(entry.message?.content);
    for (const [, id] of text.matchAll(STARTED)) live.add(id);
    for (const [, id, status] of text.matchAll(NOTICE)) if (FINISHED.has(status.toLowerCase())) live.delete(id);
  }
  return [...live];
}
