// What one loop session's transcript says about delivery, on top of `readSession`: the tracker writes that
// succeeded, with their time, and what the session learnt about the cards it read (a UUID's key, each card's
// category and epic). A transcript is personal data that stays on its machine: only these records leave this module.
import { bodyOf, parseLines, readSession } from './session.mjs';

const RELAUNCH = /autoloop\.mjs relaunch((?:\s+--\w+\s+[\w.-]+)+)/g;

/**
 * One transcript as `{session, writes, cards}`; null when it is no loop session.
 * `writes`: `{toReview, checkpoints, approved, sentBack}`, each a list of `[cardRef, isoTime]` (a ref is a key or a
 * UUID). `cards`: `{ids: {uuid: key}, meta: {key: {category, epic}}}`.
 */
export function extract(text, file, adapter) {
  const session = readSession(text, file, adapter);
  if (!session) return null;
  const writes = { toReview: [], checkpoints: [], approved: [], sentBack: [] };
  const calls = new Map();
  for (const record of parseLines(text)) {
    const content = record.message?.content;
    if (!Array.isArray(content)) continue;
    for (const part of content) {
      const tracker = part.type === 'tool_use' ? adapter.call(part.input) : null;
      if (tracker) calls.set(part.id, tracker);
      if (part.type !== 'tool_result' || !calls.has(part.tool_use_id)) continue;
      if (part.is_error === true || adapter.failed(bodyOf(part))) continue;
      const { op, params } = calls.get(part.tool_use_id);
      const { delivery } = adapter.classify(op, params);
      if (delivery) writes[delivery.kind].push([delivery.ref, record.timestamp]);
    }
  }
  const relaunches = [...text.matchAll(RELAUNCH)];
  const asked = relaunches.length ? Object.fromEntries([...relaunches.at(-1)[1].matchAll(/--(\w+)\s+([\w.-]+)/g)]
    .map((m) => [m[1], m[2]])) : null;
  return { session: { ...session, relaunchTo: asked }, writes, cards: adapter.cardsRead(text) };
}
