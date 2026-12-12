// The standalone worker CLI end to end, in a child process, the way a worker calls it.
import { mkdtempSync } from '../../../tools/test-fixtures/temp-dir.mjs';
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { skillSections } from '../scripts/lib/context-tools-skills.mjs';

const CLI = new URL('../scripts/worker-context.mjs', import.meta.url).pathname;

test('a skill section is verbatim, handles nested headings, and leaves fenced examples alone', () => {
  const block = '## Reviews\r\nText.\r\n### Evidence\r\n~~~md\r\n## Example\r\n~~~\r\n';
  const source = '# Unit\r\n' + block + '## Done\r\nClose.\r\n';
  assert.equal(skillSections(source, 'Reviews'), block);
  assert.equal(skillSections(source), '# Unit\n## Reviews\n### Evidence\n## Done');
  assert.throws(() => skillSections(source, 'Example'), /unique/);
});
const world = () => {
  const base = mkdtempSync(join(tmpdir(), 'ctx-cli-'));
  const cwd = join(base, 'repo');
  const home = join(base, 'home');
  mkdirSync(join(cwd, '.claude/skills/ledger'), { recursive: true });
  writeFileSync(join(cwd, '.claude/skills/ledger/SKILL.md'), '---\nname: ledger\ndescription: Reconcile the zebra ledger\n---\nSteps.\n');
  mkdirSync(home, { recursive: true });
  const env = { ...process.env, HOME: home, CODEX_HOME: join(home, '.codex'), AUTOLOOP_CONTEXT_DIR: join(base, 'state/slot-1'), AUTOLOOP_CHECKOUT: cwd };
  const run = (args, input) => spawnSync(process.execPath, [CLI, ...args], { cwd, env, encoding: 'utf8', input });
  return { run, base, cwd };
};

describe('worker-context CLI', () => {
  test('skills catalog, search and show', () => {
    const { run } = world();
    assert.match(run(['skills', 'catalog', '--task', 'zebra']).stdout, /ledger/);
    const s = JSON.parse(run(['skills', 'search', 'reconcile zebra', '--json']).stdout);
    assert.equal(s[0].name, 'ledger');
    const original = run(['skills', 'show', s[0].key]);
    assert.equal(original.status, 0);
    assert.match(original.stdout, /Steps\./);
    assert.notEqual(run(['skills', 'show', 'nope']).status, 0);
  });
  test('run keeps the true exit code of the wrapped command and prints a focused view', () => {
    const { run } = world();
    const r = run(['run', '--label', 't', '--', process.execPath, '-e', 'console.error("FAIL: bad"); process.exit(7)']);
    assert.equal(r.status, 7);
    assert.match(r.stdout, /exit 7/);
    assert.match(r.stdout, /FAIL: bad/);
    assert.match(r.stdout, /sha256:/);
  });
  test('capture takes raw JSON on stdin; delta compares versions', () => {
    const { run } = world();
    run(['capture', '--label', 'j'], '{"exitCode":1,"failures":["a"]}');
    const r2 = run(['capture', '--label', 'j'], '{"exitCode":0,"failures":[]}');
    assert.equal(r2.status, 0);
    const d = run(['delta', 'j']);
    assert.equal(d.status, 0, d.stderr);
    assert.match(d.stdout, /v1 → v2/);
  });
  test('retain writes a note and prints the compaction hint', () => {
    const { run } = world();
    const c = run(['capture', '--label', 'n'], '{"exitCode":0}');
    const ref = c.stdout.match(/sha256:[0-9a-f]{64}/)[0];
    const r = run(['retain', ref, '--mode', 'summary', '--note', 'keep this']);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /keep this/);
  });
  test('meter reads a transcript given by path', () => {
    const { run, base } = world();
    const file = join(base, 't.jsonl');
    writeFileSync(file, JSON.stringify({ type: 'assistant', timestamp: '2026-12-10T10:00:00Z', message: { id: 'a', role: 'assistant', usage: { input_tokens: 1, cache_read_input_tokens: 9, output_tokens: 3 } } }));
    const m = JSON.parse(run(['meter', '--client', 'claude', '--transcript', file, '--json']).stdout);
    assert.equal(m.current.input, 10);
    assert.equal(m.current.cached, 9);
  });
  test('controls prints the exact per-client spec as JSON', () => {
    const { run } = world();
    const c = JSON.parse(run(['controls', '--client', 'codex', '--budget', '3000', '--json']).stdout);
    assert.equal(c.client, 'codex');
    assert.ok(Array.isArray(c.controls));
  });
  test('no store directory inside the checkout is ever created', () => {
    const { run, cwd } = world();
    run(['capture', '--label', 'z'], '{"exitCode":0}');
    const ls = spawnSync('find', [cwd, '-name', 'objects'], { encoding: 'utf8' });
    assert.equal(ls.stdout.trim(), '');
  });
  test('an unknown command is a usage error', () => {
    assert.equal(world().run(['frobnicate']).status, 2);
  });
});
