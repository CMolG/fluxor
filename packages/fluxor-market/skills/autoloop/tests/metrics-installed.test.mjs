// The metrics command as a project pulled from the market runs it: only the autoloop and backlog skills installed
// under .harness/skills, the backlog config naming its provider, nothing else. Also: folder names from the config,
// --help, and a missing adapter.
import { mkdtempSync } from '../../../tools/test-fixtures/temp-dir.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { loopFolders } from '../scripts/lib/metrics/folders.mjs';

const skills = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const at = (minute) => new Date(Date.parse('2026-11-14T10:00:00Z') + minute * 60_000).toISOString();

function transcript() {
  const line = (record) => JSON.stringify(record);
  return [
    line({ type: 'user', timestamp: at(0), message: { content: 'runs model `m-1` with effort `medium` and' } }),
    line({ type: 'assistant', timestamp: at(1), message: { content: [
      { type: 'tool_use', id: 'a', name: 'Bash', input: { command: 'node .harness/skills/autoloop/scripts/autoloop.mjs begin PROJ-1' } }] } }),
    line({ type: 'assistant', timestamp: at(5), message: { content: [
      { type: 'tool_use', id: 'b', name: 'q', input: { operation: 'cards.move', params: { key: 'PROJ-1', status: 'review' } } }] } }),
    line({ type: 'user', timestamp: at(5), message: { content: [{ type: 'tool_result', tool_use_id: 'b', content: '{"ok":true}' }] } }),
    line({ type: 'cost-state', totalCostUSD: 2 }),
  ].join('\n');
}

function project() {
  const dir = mkdtempSync(join(tmpdir(), 'metrics-installed-'));
  spawnSync('git', ['init', '-q'], { cwd: dir });
  const installed = join(dir, '.harness', 'skills');
  for (const name of ['autoloop', 'backlog']) {
    cpSync(join(skills, name), join(installed, name), { recursive: true, filter: (src) => !/[\/]tests([\/]|$)/.test(src) });
  }
  mkdirSync(join(dir, '.harness', 'config'), { recursive: true });
  writeFileSync(join(dir, '.harness', 'config', 'backlog.json'), JSON.stringify({ provider: 'officium' }));
  const transcripts = join(dir, 'transcripts');
  mkdirSync(transcripts);
  writeFileSync(join(transcripts, 'one.jsonl'), transcript());
  return { dir, transcripts };
}

const metrics = (dir, ...args) => spawnSync('node', ['.harness/skills/autoloop/scripts/autoloop.mjs', 'metrics', ...args], { cwd: dir, encoding: 'utf8' });

test('a pulled project with only the autoloop and backlog skills gets the report sections', () => {
  const { dir, transcripts } = project();
  const run = metrics(dir, '--transcripts', transcripts, '--json');
  assert.equal(run.status, 0, run.stderr);
  const report = JSON.parse(run.stdout);
  for (const section of ['period', 'kinds', 'construction', 'quality', 'review', 'relaunches']) assert.ok(section in report, section);
  assert.equal(report.period.sessions, 1);
  assert.equal(report.construction[0].deliveries, 1);
  assert.match(metrics(dir, '--transcripts', transcripts).stdout, /Delivery speed/);
});

test('--help prints the usage and exits 0; an unknown flag exits 2', () => {
  const { dir } = project();
  const help = metrics(dir, '--help');
  assert.equal(help.status, 0);
  assert.match(help.stdout, /--transcripts/);
  assert.equal(metrics(dir, '--nope').status, 2);
});

test('without an adapter for the provider the command says so and exits 2', () => {
  const { dir, transcripts } = project();
  writeFileSync(join(dir, '.harness', 'config', 'backlog.json'), JSON.stringify({ provider: 'other' }));
  const run = metrics(dir, '--transcripts', transcripts);
  assert.equal(run.status, 2);
  assert.match(run.stderr, /No metrics adapter/);
});

test('the slots\' transcript folders come from the config\'s worktreeRoot and worktreePrefix', () => {
  const config = mkdtempSync(join(tmpdir(), 'claude-config-'));
  for (const name of ['-home-me-farm-agent-1', '-home-me-farm-agent-2', '-home-me-wt-loop-1', '-home-me-farm-other-3']) {
    mkdirSync(join(config, 'projects', name), { recursive: true });
  }
  const names = (cfg) => loopFolders(cfg, { CLAUDE_CONFIG_DIR: config }).map((d) => basename(d)).sort();
  assert.deepEqual(names({ worktreeRoot: '~/farm', worktreePrefix: 'agent-' }), ['-home-me-farm-agent-1', '-home-me-farm-agent-2']);
  assert.deepEqual(names({}), ['-home-me-wt-loop-1']);
});
