// The meter reads THIS instance's transcript (by session id), and the CLI takes the provider manifest and the client.
import { mkdtempSync } from '../../../tools/test-fixtures/temp-dir.mjs';
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { projectDirName } from '../scripts/lib/launchers/claude-code.mjs';
import { claudeTranscript, sessionIdFromFile } from '../scripts/lib/context-tools-meter.mjs';

const CLI = new URL('../scripts/worker-context.mjs', import.meta.url).pathname;
const usage = (input, cached) => JSON.stringify({ type: 'assistant', timestamp: '2026-12-10T10:00:00Z', message: { id: `m${input}`, role: 'assistant', usage: { input_tokens: input, cache_read_input_tokens: cached, output_tokens: 1 } } });

function world() {
  const base = mkdtempSync(join(tmpdir(), 'ctx-session-'));
  const cwd = join(base, 'repo');
  const home = join(base, 'home');
  mkdirSync(cwd, { recursive: true });
  mkdirSync(home, { recursive: true });
  const configDir = join(base, 'cfg');
  const dir = join(configDir, 'projects', projectDirName(realpathSync(cwd)));
  mkdirSync(dir, { recursive: true });
  const env = { ...process.env, HOME: home, CODEX_HOME: join(home, '.codex'), CLAUDE_CONFIG_DIR: configDir,
    AUTOLOOP_CONTEXT_DIR: join(base, 'state/slot-1'), AUTOLOOP_CHECKOUT: cwd };
  for (const k of ['AUTOLOOP_SESSION_ID', 'AUTOLOOP_SESSION_FILE', 'AUTOLOOP_TRANSCRIPT', 'AUTOLOOP_SKILLS_MANIFEST', 'AUTOLOOP_CLIENT', 'CODEX_THREAD_ID']) delete env[k];
  const run = (args, extra = {}) => spawnSync(process.execPath, [CLI, ...args], { cwd, env: { ...env, ...extra }, encoding: 'utf8' });
  return { base, cwd, home, dir, configDir, run };
}

describe('this instance\'s Claude transcript', () => {
  test('only the named session of the checkout project is read; others are never picked up or summed', () => {
    const { cwd, dir, configDir, base } = world();
    writeFileSync(join(dir, 'mine.jsonl'), '{}');
    writeFileSync(join(dir, 'old.jsonl'), '{}');
    assert.equal(claudeTranscript({ cwd, sessionId: 'mine', configDir }), join(dir, 'mine.jsonl'));
    assert.equal(claudeTranscript({ cwd, sessionId: 'not-written-yet', configDir }), null);
    assert.equal(claudeTranscript({ cwd, sessionId: undefined, configDir }), null);
    assert.equal(claudeTranscript({ cwd, sessionId: '../old', configDir }), null);
    assert.equal(claudeTranscript({ cwd: join(base, 'other'), sessionId: 'mine', configDir }), null);
  });
  test('the id can come from a launcher-written JSON file', () => {
    const { base } = world();
    const f = join(base, 's.json');
    writeFileSync(f, '{"sessionId":"abc"}');
    assert.equal(sessionIdFromFile(f), 'abc');
    assert.equal(sessionIdFromFile('/nope'), null);
  });
  test('the CLI meters its own session by --session-id, by env and by file, and refuses to guess without one', () => {
    const { dir, base, run } = world();
    writeFileSync(join(dir, 'mine.jsonl'), usage(1, 9));
    writeFileSync(join(dir, 'old.jsonl'), usage(500, 0));
    assert.equal(JSON.parse(run(['meter', '--session-id', 'mine', '--json']).stdout).current.input, 10);
    assert.equal(JSON.parse(run(['meter', '--json'], { AUTOLOOP_SESSION_ID: 'mine' }).stdout).current.input, 10);
    const f = join(base, 'session.json');
    writeFileSync(f, '{"sessionId":"mine"}');
    assert.equal(JSON.parse(run(['meter', '--session-file', f, '--json']).stdout).current.input, 10);
    const none = run(['meter', '--json']);
    assert.notEqual(none.status, 0);
    assert.match(none.stderr, /never guessed/);
  });
});

describe('CLI skills with a provider manifest', () => {
  const skill = (dir, name, description, extra = '') => {
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'SKILL.md'), `---\nname: ${name}\ndescription: ${description}\n${extra}---\nBody.\n`);
  };

  test('--manifest and --client authorize user and plugin skills; env does the same; disabled ones stay invisible', () => {
    const { cwd, home, base, run } = world();
    skill(join(cwd, '.claude/skills/proj'), 'proj', 'project skill');
    skill(join(home, '.claude/skills/usr'), 'usr', 'user skill');
    skill(join(home, '.claude/skills/usr-off'), 'usr-off', 'user skill off', 'disable-model-invocation: true\n');
    skill(join(home, '.claude/skills/unlisted'), 'unlisted', 'not in init');
    const manifest = join(base, 'init.json');
    writeFileSync(manifest, JSON.stringify({ skills: ['proj', 'usr', 'usr-off'] }));
    const viaFlag = run(['skills', 'catalog', '--client', 'claude', '--manifest', manifest]).stdout;
    const viaEnv = run(['skills', 'catalog'], { AUTOLOOP_SKILLS_MANIFEST: manifest, AUTOLOOP_CLIENT: 'claude' }).stdout;
    assert.equal(viaFlag, viaEnv);
    assert.match(viaFlag, /All authorized names: project:proj, user:usr$/m);
    assert.doesNotMatch(viaFlag, /usr-off|unlisted/);
    assert.notEqual(run(['skills', 'show', 'usr-off', '--manifest', manifest]).status, 0);
    assert.match(run(['skills', 'show', 'usr', '--manifest', manifest]).stdout, /Body\./);
    const plain = run(['skills', 'catalog']).stdout;
    assert.match(plain, /All authorized names: project:proj$/m, 'no manifest: the worktree only');
  });
});
