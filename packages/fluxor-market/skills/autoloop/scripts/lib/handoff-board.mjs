import { CARD_KEY } from './pick-run.mjs';

export function handoffQuery(keys) {
  if (!Array.isArray(keys) || !keys.length || keys.length > 50 || !keys.every(key => typeof key === 'string' && CARD_KEY.test(key) && !key.includes('@'))) {
    throw new Error('A handoff read needs one to fifty card keys.');
  }
  return { keys: [...new Set(keys)], view: 'handoff', limit: 50 };
}

/** Older servers may ignore new filters. An unsolicited row, partial page or duplicate invalidates the response. */
export function handoffRows(doc, keys) {
  if (doc?.view !== 'handoff' || !Array.isArray(doc.items) || doc.nextCursor) return null;
  const rows = new Map();
  for (const row of doc.items) {
    if (!row || !keys.includes(row.key) || rows.has(row.key) || !Number.isSafeInteger(row.version) || row.version < 0) return null;
    rows.set(row.key, row);
  }
  return rows;
}

/** Missing authority is indeterminate: never start a model on a guess or treat an unreadable card as finished. */
export function handoffReady(row, { checkBlocked = true } = {}) {
  if (!row || typeof row.status !== 'string' || typeof row.blocked !== 'boolean' || typeof row.capabilityBlocked !== 'boolean' ||
      typeof row.humanEditPending !== 'boolean' || !Array.isArray(row.openRequests) || typeof row.executor !== 'string') return null;
  return row.executor === 'ai' && (!checkBlocked || !row.blocked) && !row.capabilityBlocked && !row.openRequests.length &&
    !['done', 'rejected'].includes(row.status);
}
