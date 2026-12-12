// The loop-metrics adapter for Officium: every tracker fact the autoloop's `metrics` command reads from a session's
// transcript. The command itself is tracker-neutral (see references/writing-an-adapter.md, "Metrics adapter").
//
// Exports: call, failed, classify, sweepKeys, cardsRead.

const CARD_BODY = /"id":\s*"([0-9a-f-]{36})",\s*"projectId":\s*"[0-9a-f-]{36}",\s*"key":\s*"([A-Z]+-\d+)"/g;
const CARD_META = /"key":\s*"([A-Z]+-\d+)",\s*"number":\s*\d+,\s*"title":.{0,600}?"category":\s*"(\w+)",\s*"order":[^,]*,\s*"estimate":[^,]*,\s*"epic":\s*(?:"([A-Z]+-\d+)"|null)/g;
const SWEEP = /"key":"([A-Z]+-\d+)"[^]*?"sweep":\{"phase":"action"/g;

/** The tracker call a tool_use input is, as `{op, params}`; null when the tool call is not a tracker call. */
export function call(input) {
  if (!input?.operation) return null;
  const params = typeof input.params === 'string' ? parse(input.params) : input.params;
  return { op: input.operation, params: params && typeof params === 'object' ? params : {} };
}

/** The error message of a tracker answer, or null when it succeeded. */
export function failed(body) {
  if (!/^\s*\{"error"/.test(body)) return null;
  return (parse(body)?.message ?? body).slice(0, 120);
}

/**
 * What a successful call means to the loop: `event` (workflow, plan, wall, checkpoint, integrated or null), its
 * `state` for a checkpoint, and the `delivery` write it is, `{kind: toReview|checkpoints|approved|sentBack, ref}`.
 */
export function classify(op, params) {
  const ref = params.key ?? params.cardId ?? params.keyOrId;
  const event = { 'cards.setWorkflow': 'workflow', 'cards.requestHuman': 'wall', 'cards.setCheckpoint': 'checkpoint',
    'cards.approve': 'integrated', 'cards.sendBack': 'integrated' }[op]
    ?? (op === 'cards.update' && params.actionPlan ? 'plan' : null);
  return { event, state: params.state, delivery: ref ? delivery(op, params, ref) : null };
}

function delivery(op, params, ref) {
  switch (op) {
    case 'cards.move':
      if (params.reviewReturn) return { kind: 'sentBack', ref };
      if (params.status === 'review') return { kind: 'toReview', ref };
      if (['deploy', 'done'].includes(params.status) && params.role) return { kind: 'approved', ref };
      return null;
    case 'cards.setCheckpoint':
      return params.state === 'completed' ? { kind: 'checkpoints', ref } : null;
    case 'cards.approve':
      return { kind: 'approved', ref };
    case 'cards.sendBack':
      return { kind: 'sentBack', ref };
    default:
      return null;
  }
}

/** Keys of the epics an answer hands out with an action sweep. */
export function sweepKeys(body) {
  return [...body.matchAll(SWEEP)].map((m) => m[1]);
}

/** What a session learnt about the cards it read: `{ids: {uuid: key}, meta: {key: {category, epic}}}`. */
export function cardsRead(text) {
  const flat = text.replaceAll('\\"', '"');
  const ids = Object.fromEntries([...flat.matchAll(CARD_BODY)].map((m) => [m[1], m[2]]));
  const meta = Object.fromEntries([...flat.matchAll(CARD_META)].map((m) => [m[1], { category: m[2], epic: m[3] ?? null }]));
  return { ids, meta };
}

function parse(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}
