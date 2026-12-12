// The pure decisions of the final-reply poster (card://JAVA-2306, from JAVA-2305's contract). No I/O here.

/** The longest reply the poster posts, in characters after `strip`. The board has no cap below 4,000,000; this one is ours. */
export const CAP = 100_000;

/** The board's own normalization of a comment: leading and trailing whitespace only; CRLF inside is kept. */
export const strip = (s) => s.replace(/^\s+|\s+$/g, '');

/** `completed`, `killed` or `failed`: from the stream's last `turn.*` event, the exit code and whether the run was killed. */
export function outcomeOf({ events, exitCode, killed }) {
  if (killed) return 'killed';
  if (exitCode !== 0) return 'failed';
  const last = events.filter((e) => typeof e?.type === 'string' && e.type.startsWith('turn.')).at(-1);
  return last?.type === 'turn.completed' ? 'completed' : 'failed';
}

/** `{post, reason}`: whether to post the reply, and the outcome word when not. A reply is never truncated. */
export function decide({ outcome, text, pre, now, cap = CAP }) {
  if (outcome === 'killed') return { post: false, reason: 'killed' };
  if (outcome !== 'completed') return { post: false, reason: 'failed-turn' };
  if (text == null || strip(text).length === 0) return { post: false, reason: 'empty-reply' };
  if (strip(text).length > cap) return { post: false, reason: 'over-cap' };
  if (now > pre) return { post: false, reason: 'model-posted' };
  return { post: true, reason: 'post' };
}

/** The last fenced `move` block when it ends the reply: its JSON when it has a string `status`, else null. */
export function parseMoveBlock(text) {
  const block = [...text.matchAll(/```move\s*\n([\s\S]*?)\n```\s*$/g)].at(-1);
  if (!block) return null;
  try {
    const move = JSON.parse(block[1]);
    return typeof move?.status === 'string' ? move : null;
  } catch {
    return null;
  }
}

/** What a move block may pass to `cards.move`: the reply is model output, data, so only these fields go through. */
export const moveFields = (move) =>
  Object.fromEntries(['status', 'role', 'reviewReturn', 'qualityScorecard'].filter((k) => move[k] !== undefined).map((k) => [k, move[k]]));
