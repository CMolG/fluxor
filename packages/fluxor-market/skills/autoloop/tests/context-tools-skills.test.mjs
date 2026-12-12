// The worker's compact skill catalog, built per launch from what the provider authorized: nothing is scanned out of
// installed plugin caches, a skill disabled for the model or by the provider is never named, a short ranked list plus a
// sorted index of every authorized name, intent search, and the original by key.
import { mkdtempSync } from '../../../tools/test-fixtures/temp-dir.mjs';
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { collectSkills, compactCatalog, normalizeManifest, parseFrontmatter, rankSkills, searchSkills, showSkill } from '../scripts/lib/context-tools-skills.mjs';

const skill = (dir, name, description, extra = '', body = 'Body of the skill.\n') => {
  mkdirSync(dir, { recursive: true });
  const text = `---\nname: ${name}\ndescription: ${description}\n${extra}---\n${body}`;
  writeFileSync(join(dir, 'SKILL.md'), text);
  return text;
};

function world() {
  const root = mkdtempSync(join(tmpdir(), 'ctx-skills-'));
  const home = join(root, 'home');
  const cwd = join(root, 'repo');
  mkdirSync(cwd, { recursive: true });
  return { root, home, cwd };
}

const names = (skills) => skills.map((s) => s.name).sort();

describe('frontmatter', () => {
  test('reads quoted, folded and flag values', () => {
    const fm = parseFrontmatter('---\nname: "a-b"\ndescription: >\n  folded text\n  second line\nuser-invocable: false\n---\nbody');
    assert.equal(fm.name, 'a-b');
    assert.equal(fm.description, 'folded text second line');
    assert.equal(fm['user-invocable'], 'false');
  });
  test('no frontmatter yields an empty record', () => {
    assert.deepEqual(parseFrontmatter('just text'), {});
  });
});

describe('without a manifest: the worktree only', () => {
  test('lists the worktree project skills and never the user or any plugin cache', () => {
    const { home, cwd } = world();
    skill(join(cwd, '.harness/skills/h-one'), 'h-one', 'harness skill');
    skill(join(cwd, '.claude/skills/p-one'), 'p-one', 'project skill one');
    skill(join(cwd, '.agents/skills/p-two'), 'p-two', 'project skill two');
    skill(join(home, '.claude/skills/u-one'), 'u-one', 'user skill');
    skill(join(home, '.claude/plugins/cache/mk/plug/1.0.0/skills/pl-one'), 'pl-one', 'plugin skill');
    skill(join(home, '.codex/plugins/cache/other-client/cplug/2.0.0/skills/cx-one'), 'cx-one', 'another client plugin');
    assert.deepEqual(names(collectSkills({ cwd, home })), ['h-one', 'p-one', 'p-two']);
  });

  test('a skill disabled for model invocation is dropped, so it can neither be cataloged, searched nor shown', () => {
    const { home, cwd } = world();
    skill(join(cwd, '.claude/skills/manual'), 'manual-secret-release', 'manual only', 'disable-model-invocation: true\n');
    skill(join(cwd, '.claude/skills/hidden'), 'hidden', 'model only', 'user-invocable: false\nallowed-tools: Read, Grep\n');
    skill(join(cwd, '.claude/skills/codexoff'), 'codexoff', 'policy off');
    mkdirSync(join(cwd, '.claude/skills/codexoff/agents'), { recursive: true });
    writeFileSync(join(cwd, '.claude/skills/codexoff/agents/openai.yaml'), 'policy:\n  allow_implicit_invocation: false\n');
    const skills = collectSkills({ cwd, home });
    assert.deepEqual(names(skills), ['hidden']);
    assert.equal(skills[0].invocation.user, false);
    assert.deepEqual(skills[0].allowedTools, ['Read', 'Grep']);
    assert.doesNotMatch(compactCatalog(skills, { task: 'manual release' }), /manual-secret|codexoff/);
    assert.deepEqual(searchSkills(skills, 'secret release'), []);
    assert.throws(() => showSkill(skills, 'manual-secret-release'), (e) => /no authorized skill/.test(e.message));
    assert.throws(() => showSkill(skills, 'codexoff'), /no authorized skill/);
  });

  test('same skill reached through two roots is one entry that keeps every identifier and path', () => {
    const { home, cwd } = world();
    const text = skill(join(cwd, '.agents/skills/shared'), 'shared', 'shared across clients');
    mkdirSync(join(cwd, '.claude/skills'), { recursive: true });
    symlinkSync(join(cwd, '.agents/skills/shared'), join(cwd, '.claude/skills/shared'));
    skill(join(cwd, '.harness/skills/shared'), 'shared', 'shared across clients'); // byte-identical copy
    const found = collectSkills({ cwd, home });
    assert.equal(found.length, 1);
    assert.equal(found[0].access.length, 3);
    assert.deepEqual(found[0].access.map((a) => a.origin).sort(), ['agents', 'claude', 'harness']);
    assert.equal(found[0].ids.length, 3);
    assert.equal(found[0].bytes, Buffer.byteLength(text));
  });

  test('a folder without SKILL.md, a broken link and an unreadable file are skipped, not fatal', () => {
    const { home, cwd } = world();
    mkdirSync(join(cwd, '.claude/skills/empty'), { recursive: true });
    symlinkSync('/nonexistent/target', join(cwd, '.claude/skills/broken'));
    skill(join(cwd, '.claude/skills/ok'), 'ok', 'fine');
    assert.deepEqual(names(collectSkills({ cwd, home })), ['ok']);
  });
});

describe('Codex manifest (app-server skills/list)', () => {
  test('lists only enabled skills at the provider paths, for this project, genuine and model-invocable', () => {
    const { home, cwd, root } = world();
    skill(join(cwd, '.agents/skills/repo-one'), 'repo-one', 'repo skill');
    skill(join(home, '.codex/skills/user-on'), 'user-on', 'user skill on');
    skill(join(home, '.codex/skills/user-off'), 'user-off', 'user skill disabled');
    skill(join(home, '.codex/skills/liar'), 'real-name', 'folder and name differ from the listing');
    skill(join(home, '.codex/skills/nomodel'), 'nomodel', 'no model', 'disable-model-invocation: true\n');
    const other = join(root, 'other-project');
    skill(join(other, '.agents/skills/foreign'), 'foreign', 'another project');
    skill(join(home, '.codex/plugins/cache/mk/blind/1.0.0/skills/cached'), 'cached', 'in a cache nobody listed');
    const at = (base, d) => join(base, d, 'SKILL.md');
    const manifest = { data: [
      { cwd, skills: [
        { name: 'repo-one', path: at(cwd, '.agents/skills/repo-one'), scope: 'repo', enabled: true },
        { name: 'user-on', path: at(home, '.codex/skills/user-on'), scope: 'user', enabled: true },
        { name: 'user-off', path: at(home, '.codex/skills/user-off'), scope: 'user', enabled: false },
        { name: 'claimed-name', path: at(home, '.codex/skills/liar'), scope: 'user', enabled: true },
        { name: 'nomodel', path: at(home, '.codex/skills/nomodel'), enabled: true },
        { name: 'relative', path: 'skills/relative/SKILL.md', enabled: true },
      ] },
      { cwd: other, skills: [{ name: 'foreign', path: at(other, '.agents/skills/foreign'), enabled: true }] },
    ] };
    const found = collectSkills({ cwd, home, manifest, client: 'codex' });
    assert.deepEqual(names(found), ['repo-one', 'user-on']);
    assert.equal(found.find((s) => s.name === 'repo-one').scope, 'project');
    assert.equal(found.find((s) => s.name === 'user-on').scope, 'user');
    assert.doesNotMatch(compactCatalog(found), /user-off|foreign|cached|nomodel|liar|real-name/);
  });
});

describe('Claude manifest (system/init)', () => {
  test('names resolve project before user, a plugin skill needs its plugin listed and enabled, caches stay unread', () => {
    const { home, cwd } = world();
    skill(join(cwd, '.claude/skills/dup'), 'dup', 'the project one');
    skill(join(home, '.claude/skills/dup'), 'dup', 'the user one');
    skill(join(home, '.claude/skills/u-one'), 'u-one', 'user skill');
    skill(join(home, '.claude/skills/u-unlisted'), 'u-unlisted', 'user skill not in init');
    const on = join(home, '.claude/plugins/cache/mk/on/1.0.0');
    const off = join(home, '.claude/plugins/cache/mk/off/1.0.0');
    const unlisted = join(home, '.claude/plugins/cache/mk/unlisted/1.0.0');
    skill(join(on, 'skills/pl-one'), 'pl-one', 'plugin skill');
    skill(join(off, 'skills/pl-off'), 'pl-off', 'plugin disabled');
    skill(join(unlisted, 'skills/pl-secret'), 'pl-secret', 'plugin the session never loaded');
    mkdirSync(join(home, '.claude/plugins'), { recursive: true });
    writeFileSync(join(home, '.claude/plugins/installed_plugins.json'), JSON.stringify({ version: 2, plugins: {
      'on@mk': [{ scope: 'user', installPath: on }], 'off@mk': [{ scope: 'user', installPath: off }], 'unlisted@mk': [{ scope: 'user', installPath: unlisted }] } }));
    const manifest = { skills: ['dup', 'u-one', 'on:pl-one', 'off:pl-off', 'unlisted:pl-secret', 'ghost'], plugins: ['on@mk', { name: 'off', enabled: false }] };
    const found = collectSkills({ cwd, home, manifest, client: 'claude' });
    assert.deepEqual(names(found), ['dup', 'pl-one', 'u-one']);
    assert.equal(found.find((s) => s.name === 'dup').scope, 'project');
    assert.equal(found.find((s) => s.name === 'dup').description, 'the project one');
    assert.deepEqual(found.find((s) => s.name === 'pl-one').aliases, ['on:pl-one']);
    assert.doesNotMatch(compactCatalog(found), /u-unlisted|pl-off|pl-secret/);
  });

  test('a plugin path given by init is used as is', () => {
    const { home, cwd, root } = world();
    const p = join(root, 'elsewhere/plug');
    skill(join(p, 'skills/inner'), 'inner', 'plugin at a path init gave');
    const found = collectSkills({ cwd, home, manifest: { skills: ['plug:inner'], plugins: [{ name: 'plug', path: p }] } });
    assert.deepEqual(names(found), ['inner']);
  });

  test('a same-named project skill with another content shadows the user one only when both are authorized by path', () => {
    const { home, cwd } = world();
    skill(join(cwd, '.claude/skills/dup'), 'dup', 'the project one');
    skill(join(home, '.claude/skills/dup'), 'dup', 'the user one');
    const manifest = { data: [{ cwd, skills: [
      { name: 'dup', path: join(cwd, '.claude/skills/dup/SKILL.md'), scope: 'repo' },
      { name: 'dup', path: join(home, '.claude/skills/dup/SKILL.md'), scope: 'user' }] }] };
    const found = collectSkills({ cwd, home, manifest, client: 'codex' });
    assert.equal(found.length, 2);
    const project = found.find((s) => s.scope === 'project');
    assert.equal(found.find((s) => s.scope === 'user').shadowedBy, project.key);
  });
});

describe('normalizeManifest', () => {
  test('tolerates nothing, strings and junk', () => {
    assert.deepEqual(normalizeManifest(null).entries, []);
    assert.deepEqual(normalizeManifest({ skills: [null, 3, '', { name: 7 }] }).entries, []);
  });
});

describe('ranking, search and original', () => {
  const many = () => {
    const { home, cwd } = world();
    const list = ['flaky-tests', 'db-migration', 'rare-ledger-audit', 'css-grid', 'git-rebase', 'docker-build', 'k8s-deploy',
      'api-docs', 'ui-review', 'perf-profile', 'sql-tuning', 'release-notes'];
    for (const n of list) skill(join(cwd, `.claude/skills/${n}`), n, `Helps with ${n.replace(/-/g, ' ')} work`);
    skill(join(cwd, '.claude/skills/rare-ledger-audit'), 'rare-ledger-audit', 'Reconciles the zebra ledger against quarterly invoices');
    skill(join(cwd, '.claude/skills/wordy'), 'wordy', `Helps with migration ${'very long description '.repeat(40)}`);
    return collectSkills({ cwd, home });
  };

  test('at most nine are detailed, none longer than 170 characters, and every name stays reachable', () => {
    const skills = many();
    const r = rankSkills(skills, { role: 'core-implementer', task: 'fix flaky tests in the database migration' });
    assert.ok(r.detailed.length <= 9);
    assert.equal(r.detailed[0].name, 'flaky-tests');
    assert.equal(r.detailed.length + r.others.length, skills.length);
    assert.ok(r.detailed.every((d) => d.description && d.description.length <= 170));
    assert.ok(searchSkills(skills, 'migration very long description').every((h) => h.description.length <= 170));
  });

  test('the catalog carries the detailed lines, a sorted index of every authorized name and how to look more up', () => {
    const skills = many();
    const text = compactCatalog(skills, { task: 'database migration' });
    assert.match(text, /db-migration/);
    const index = /All authorized names: (.*)/.exec(text)[1].split(', ');
    assert.equal(index.length, skills.length);
    assert.deepEqual(index, [...index].sort());
    assert.match(text, /skills search/);
    assert.match(text, /skills show/);
    assert.ok(text.split('\n').filter((l) => l.startsWith('- ')).length <= 9);
  });

  test('a rare skill that ranks nowhere is found by intent and read in full by key', () => {
    const skills = many();
    const hits = searchSkills(skills, 'reconcile invoices zebra');
    assert.equal(hits[0].name, 'rare-ledger-audit');
    const { text, entry } = showSkill(skills, hits[0].key);
    assert.match(text, /^---\nname: rare-ledger-audit/);
    assert.match(text, /Body of the skill\./);
    assert.equal(entry.name, 'rare-ledger-audit');
  });

  test('show returns the original bytes, refuses an ambiguous name naming the keys, and an unknown one names nothing', () => {
    const { home, cwd } = world();
    const a = skill(join(cwd, '.claude/skills/dup'), 'dup', 'project', '', 'A body\n');
    skill(join(cwd, '.harness/skills/dup'), 'dup', 'harness', '', 'B body\n');
    const skills = collectSkills({ cwd, home });
    const first = skills.find((s) => s.description === 'project');
    assert.equal(skills.length, 2);
    assert.equal(showSkill(skills, first.key).text, a);
    assert.throws(() => showSkill(skills, 'dup'), (e) => /ambiguous/.test(e.message) && e.message.includes(first.key));
    assert.throws(() => showSkill(skills, 'nope'), (e) => /no authorized skill: nope$/.test(e.message));  });

  test('show detects a skill that changed on disk since the catalog was built', () => {
    const { home, cwd } = world();
    skill(join(cwd, '.claude/skills/x'), 'x', 'first');
    const skills = collectSkills({ cwd, home });
    skill(join(cwd, '.claude/skills/x'), 'x', 'second');
    const { stale, text } = showSkill(skills, skills[0].key);
    assert.equal(stale, true);
    assert.match(text, /second/);
  });
});
