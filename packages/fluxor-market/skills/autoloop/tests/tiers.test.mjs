// JAVA-1445: the tools a session gets from the tool tier its role declares.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { TIERS, toolSurface, deniedOfficiumTools, officiumToolName } from '../scripts/lib/tiers.mjs';
import { parseRun } from '../scripts/lib/pick-run.mjs';

const on = { enabled: true };
const files = 'Edit Write NotebookEdit PowerShell';
const argsOf = (tier) => ['--disallowedTools', [files, ...deniedOfficiumTools(tier)].join(' ')];

describe('toolSurface', () => {
  test('a read or comment session loses the file-writing tools and carries its tier to the guard', () => {
    assert.deepEqual(toolSurface('read', on), { args: argsOf('read'), env: { AUTOLOOP_TOOL_TIER: 'read' } });
    assert.deepEqual(toolSurface('comment', on), { args: argsOf('comment'), env: { AUTOLOOP_TOOL_TIER: 'comment' } });
  });

  test('a write session, a role with no tier and tiers switched off launch exactly as today', () => {
    assert.deepEqual(toolSurface('write', on), { args: [], env: {} });
    assert.deepEqual(toolSurface(undefined, on), { args: [], env: {} });
    assert.deepEqual(toolSurface('read', { enabled: false }), { args: [], env: {} });
    assert.deepEqual(toolSurface('read', undefined), { args: [], env: {} });
  });

  test('an unknown tier is refused, never launched as write', () => {
    assert.throws(() => toolSurface('admin', on), /read, comment, write/);
  });

  test('the tiers are listed narrowest first', () => {
    assert.deepEqual(TIERS, ['read', 'comment', 'write']);
  });
});

describe('Officium write tools by name (JAVA-1850)', () => {
  test('a read session is denied cards_move and every other write tool; a comment session keeps its comments', () => {
    const read = deniedOfficiumTools('read');
    assert.ok(read.includes('mcp__officium__cards_move'));
    assert.ok(read.includes('mcp__officium__cards_comment'));
    const comment = deniedOfficiumTools('comment');
    assert.ok(comment.includes('mcp__officium__cards_move'));
    assert.ok(!comment.includes('mcp__officium__cards_comment'));
    assert.deepEqual(deniedOfficiumTools('write'), []);
  });

  test('no read operation is on the list, and the list matches the registry sources', (t) => {
    const dir = new URL('../../../../../javadaba-api/contexts/officium/officium-application/src/main/java/com/javadaba/contexts/officium/application/mcp/', import.meta.url);
    if (!existsSync(dir)) return t.skip('the API sources are not beside this market copy');
    const writes = new Set();
    const rx = /(?:new McpOperation<>|\bop)\(\s*"([a-zA-Z.]+)"[\s\S]*?(?:McpOperation\.)?\b(READ|WRITE)\b/g;
    for (const f of readdirSync(dir).filter((n) => n.endsWith('.java'))) {
      for (const m of readFileSync(new URL(f, dir), 'utf8').matchAll(rx)) if (m[2] === 'WRITE') writes.add(m[1]);
    }
    const listed = new Set(deniedOfficiumTools('read'));
    assert.deepEqual([...listed].sort(), [...writes].map(officiumToolName).sort());
  });
});

describe('parseRun with a tier', () => {
  test('a run may name its tier; the tier is kept when it is a known one', () => {
    assert.deepEqual(parseRun('{"model":"claude-haiku-5-5","effort":"medium","toolTier":"comment"}'),
      { model: 'claude-haiku-5-5', effort: 'medium', toolTier: 'comment' });
  });

  test('a run without a tier is still a run, with no tier', () => {
    assert.deepEqual(parseRun('{"model":"claude-haiku-5-5","effort":"medium"}'), { model: 'claude-haiku-5-5', effort: 'medium' });
  });

  test('an unknown tier makes the run no run at all: a session never starts on a tier it cannot read', () => {
    assert.equal(parseRun('{"model":"claude-haiku-5-5","effort":"medium","toolTier":"admin"}'), null);
  });

  test('the card the run is for is kept as `card` when it is a card key, and left out otherwise (JAVA-1808)', () => {
    assert.deepEqual(parseRun('{"model":"claude-haiku-5-5","effort":"medium","toolTier":"write","key":"JAVA-1808"}'),
      { model: 'claude-haiku-5-5', effort: 'medium', toolTier: 'write', card: 'JAVA-1808' });
    assert.deepEqual(parseRun('{"model":"claude-haiku-5-5","effort":"medium","key":"rm -rf"}'), { model: 'claude-haiku-5-5', effort: 'medium' });
    assert.deepEqual(parseRun('{"model":"claude-haiku-5-5","effort":"medium","key":null}'), { model: 'claude-haiku-5-5', effort: 'medium' });
  });

  // card://JAVA-2601: the slot used to be told it had no card while the server leased it the review unit.
  test("an epic's in-flight review unit is kept as the card, and a key with any other suffix is not", () => {
    assert.deepEqual(parseRun('{"model":"claude-opus-5-5","effort":"high","key":"JAVA-1896@review"}'),
      { model: 'claude-opus-5-5', effort: 'high', card: 'JAVA-1896@review' });
    assert.deepEqual(parseRun('{"model":"claude-opus-5-5","effort":"high","key":"JAVA-1896@deploy"}'),
      { model: 'claude-opus-5-5', effort: 'high' });
  });

  test('the role the run is for is kept when it is a role id (JAVA-2601)', () => {
    assert.deepEqual(parseRun('{"model":"claude-opus-5-5","effort":"high","key":"JAVA-7","role":"code-reviewer"}'),
      { model: 'claude-opus-5-5', effort: 'high', role: 'code-reviewer', card: 'JAVA-7' });
    assert.deepEqual(parseRun('{"model":"claude-opus-5-5","effort":"high","role":"Not A Role"}'),
      { model: 'claude-opus-5-5', effort: 'high' });
  });
});
