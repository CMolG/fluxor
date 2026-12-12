#!/usr/bin/env node
// Project a successful native Claude MCP read before it enters the model context.
// The original is saved within this worker's evidence store. Explicit projections and writes pass through.
import { readFileSync, realpathSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { indexOf, operationsOf, planView, reviewView } from './lib/context-board.mjs';
import { openStore } from './lib/context-tools-store.mjs';

function document(response) {
  if (!response || response.isError) return null;
  if (typeof response === 'string') return JSON.parse(response);
  const blocks = Array.isArray(response) ? response : response.content;
  if (blocks) {
    if (blocks.length !== 1 || blocks[0].type !== 'text') return null;
    return JSON.parse(blocks[0].text);
  }
  return response.structuredContent ?? response;
}

export function projectRead(event, env) {
  if (env.AUTOLOOP_CLIENT !== 'claude' || !env.AUTOLOOP_CONTEXT_DIR || !env.AUTOLOOP_CHECKOUT
      || !event.cwd || realpathSync(event.cwd) !== realpathSync(env.AUTOLOOP_CHECKOUT)) return null;
  const { tool_name: name, tool_input: input, tool_response: response } = event;
  const discover = name === 'mcp__officium__discover' && Object.keys(input ?? {}).length === 0;
  const card = name === 'mcp__officium__query' && input?.operation === 'cards.get'
    && !input.params?.view && !input.params?.cursor;
  if (!discover && !card) return null;
  const doc = document(response);
  if (!doc || doc.error || doc.isError) return null;
  let view;
  if (discover && operationsOf(doc).length) view = indexOf(doc);
  else if (card && doc.key && doc.version !== undefined) {
    view = planView(doc);
    if (doc.reviewRework || doc.status === 'review' || doc.reviewReturns?.length) {
      view.review = reviewView(doc);
      if (!Array.isArray(doc.comments) || !Array.isArray(doc.reviewReturns))
        view.review.source = 'Open cards.get with view full for the original thread and linked findings.';
    }
    view.more = 'Use native cards.get with view full for the complete current card.';
  } else return null;
  const raw = typeof response === 'string' ? response : JSON.stringify(response);
  const hint = { ...view, original: '' };
  if (JSON.stringify(hint).length + 135 >= raw.length) return null;
  const store = openStore({ root: env.AUTOLOOP_CONTEXT_DIR, checkout: env.AUTOLOOP_CHECKOUT });
  const { ref } = store.capture({ json: raw, label: discover ? 'officium-discover' : `officium-${doc.key}` });
  hint.original = `node .harness/skills/autoloop/scripts/worker-context.mjs read ${ref} --full`;
  return { hookSpecificOutput: { hookEventName: 'PostToolUse', updatedMCPToolOutput: [{ type: 'text', text: JSON.stringify(hint) }] } };
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  try {
    const projection = projectRead(JSON.parse(readFileSync(0, 'utf8')), process.env);
    if (projection) process.stdout.write(JSON.stringify(projection));
  } catch {
    // Unknown MCP shapes and unreadable stores must leave Claude's own response intact.
  }
}
