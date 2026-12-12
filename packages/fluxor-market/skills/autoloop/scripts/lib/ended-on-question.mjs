// A turn that ends on a question to a person reaches nobody: the supervisor only sees `recycle-silent` and relaunches
// the same unit. This reads a Claude transcript (JSONL) and says whether the session's last assistant
// message asked a person with no `done`, `idle`, `requestHuman` or tracker write behind it. Pure.

const MARKERS = /autoloop\.mjs['"\s]+(done|idle)\b|cards\.requestHuman|requestHuman/;
const ASKS = /\?\s*$|\b(tell me which|let me know|confirm (that|which|whether)|your call|which (do you|would you)|should I (proceed|continue))\b/i;

const lines = (jsonl) => String(jsonl ?? '').split(/\r?\n/).filter(Boolean).map((l) => {
  try {
    return JSON.parse(l);
  } catch {
    return null;
  }
}).filter(Boolean);

const textOf = (entry) => {
  const c = entry?.message?.content;
  if (typeof c === 'string') return c;
  return Array.isArray(c) ? c.filter((p) => p?.type === 'text').map((p) => p.text).join('\n') : '';
};

/** `{asked: boolean, text}`: true when the last assistant text ends asking a person and the session raised no wall. */
export function endedOnQuestion(jsonl) {
  const entries = lines(jsonl);
  const assistant = entries.filter((e) => e.type === 'assistant');
  const last = assistant.at(-1);
  if (!last) return { asked: false, text: '' };
  const toolUses = (e) => (Array.isArray(e.message?.content) ? e.message.content.filter((p) => p?.type === 'tool_use') : []);
  // A tool call after the last text means the turn did not end on that text.
  const text = textOf(last).trim();
  if (!text || toolUses(last).length > 0) return { asked: false, text };
  const raised = assistant.some((e) => toolUses(e).some((t) => MARKERS.test(JSON.stringify(t.input ?? {}))));
  return { asked: !raised && ASKS.test(text), text };
}
