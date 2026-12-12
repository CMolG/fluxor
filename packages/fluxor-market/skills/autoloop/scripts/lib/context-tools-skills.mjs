// The worker's compact skill catalog, built per launch from what the provider authorized (see collectSkills): a sorted
// index of every authorized name, nine short descriptions, an intent search and the original SKILL.md by a precise key.
// It never scans installed plugin caches, never lists a disabled or private skill, never disables or edits anything.
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, realpathSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join } from 'node:path';

const SKIP = new Set(['node_modules', '.git']);
const MAX_DEPTH = 3;

/** The frontmatter of a SKILL.md as flat strings: `key: value`, quoted values, and `>`/`|` blocks. */
export function parseFrontmatter(text) {
  const m = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text);
  if (!m) return {};
  const out = {};
  const lines = m[1].split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const kv = /^([A-Za-z][\w-]*):\s*(.*)$/.exec(lines[i]);
    if (!kv) continue;
    let value = kv[2].trim();
    if (/^[>|][+-]?$/.test(value)) {
      const folded = value[0] === '>';
      const block = [];
      while (i + 1 < lines.length && (/^\s+\S/.test(lines[i + 1]) || lines[i + 1] === '')) block.push(lines[++i].trim());
      value = block.join(folded ? ' ' : '\n').trim();
    } else if (/^(["']).*\1$/.test(value)) value = value.slice(1, -1);
    out[kv[1]] = value;
  }
  return out;
}

const sha = (buf) => createHash('sha256').update(buf).digest('hex');
const isDir = (p) => { try { return statSync(p).isDirectory(); } catch { return false; } };
const list = (p) => { try { return readdirSync(p).sort(); } catch { return []; } };
const real = (p) => { try { return realpathSync(p); } catch { return null; } };
const flag = (v, dflt) => (v === undefined ? dflt : !/^(false|no|0)$/i.test(v));

/** Every folder under `root` holding a SKILL.md (it stops descending where it finds one). */
function skillDirs(root, depth = 0) {
  if (depth > MAX_DEPTH || !isDir(root)) return [];
  if (existsSync(join(root, 'SKILL.md'))) return [root];
  return list(root).filter((n) => !SKIP.has(n) && !n.startsWith('.')).flatMap((n) => skillDirs(join(root, n), depth + 1));
}

const asArray = (v) => (Array.isArray(v) ? v : v == null ? [] : [v]);
const str = (v) => (typeof v === 'string' && v ? v : null);

/**
 * The authorized names of one launch, from the provider's own listing, never from scanning installs.
 *   Codex (app-server `skills/list`): `{data:[{cwd, skills:[{name, path, enabled, scope}]}]}` or `{skills:[...]}`; an item
 *     of `data` whose `cwd` is another project is ignored; `enabled: false` is dropped.
 *   Claude (system/init): `{skills:["name","plugin:name"], plugins:[{name, path?, enabled?}|"name@market"]}`; a
 *     `plugin:name` skill is authorized only when that plugin is listed and enabled.
 * Returns `{entries:[{name, path|null, plugin|null, scope|null}], plugins:Map(name → installPath|null)}`.
 */
export function normalizeManifest(doc, { cwd } = {}) {
  const entries = [];
  const plugins = new Map();
  const data = asArray(doc?.data);
  const items = data.length ? data.filter((d) => !d?.cwd || real(d.cwd) === real(cwd)).flatMap((d) => asArray(d.skills)) : asArray(doc?.skills);
  for (const it of items) {
    const o = typeof it === 'string' ? { name: it } : it;
    const name = str(o?.name);
    if (!name || o.enabled === false) continue;
    const i = name.indexOf(':');
    entries.push({ name: i > 0 ? name.slice(i + 1) : name, plugin: i > 0 ? name.slice(0, i) : null,
      path: str(o.path) && isAbsolute(o.path) ? o.path : null, scope: str(o.scope) });
  }
  for (const p of asArray(doc?.plugins)) {
    const o = typeof p === 'string' ? { name: p } : p;
    const name = str(o?.name)?.split('@')[0];
    if (name && o.enabled !== false) plugins.set(name, str(o.path) && isAbsolute(o.path) ? o.path : null);
  }
  return { entries, plugins };
}

/** The install path of ONE named plugin from Claude's registry (a direct lookup; the other plugins are never read). */
function installPathOf(home, plugin) {
  try {
    const reg = JSON.parse(readFileSync(join(home, '.claude/plugins/installed_plugins.json'), 'utf8'));
    for (const [id, installs] of Object.entries(reg.plugins ?? {})) {
      if (id.split('@')[0] !== plugin) continue;
      for (const inst of asArray(installs)) if (inst?.installPath) return inst.installPath;
    }
  } catch { /* not installed */ }
  return null;
}

/** One SKILL.md as an entry, or null when it is not genuine (unreadable, not the authorized name) or not for the model. */
function readSkill(file, { expect, scope, plugin, origin }) {
  let buf;
  try { buf = readFileSync(file); } catch { return null; }
  const fm = parseFrontmatter(buf.toString('utf8'));
  const name = fm.name || file.split(/[\\/]/).at(-2);
  if (expect && name !== expect) return null;
  if (flag(fm['disable-model-invocation'], false)) return null;
  try { if (/allow_implicit_invocation:\s*false/.test(readFileSync(join(file, '../agents/openai.yaml'), 'utf8'))) return null; } catch { /* no policy file */ }
  return { name, description: fm.description ?? '', scope, plugin: plugin ?? null, sha: sha(buf), bytes: buf.length,
    invocation: { model: true, user: flag(fm['user-invocable'], true) },
    allowedTools: fm['allowed-tools'] ? fm['allowed-tools'].split(/[,\s]+/).filter(Boolean) : [],
    access: [{ origin, scope, path: file, realPath: real(file), id: plugin ? `${plugin}:${name}` : name }] };
}

/** `name` inside ONE root: its own folder first, then a folder of this root whose frontmatter names it. */
function inRoot(root, name) {
  const direct = join(root, name, 'SKILL.md');
  if (existsSync(direct)) return direct;
  return skillDirs(root).map((d) => join(d, 'SKILL.md')).find((f) => {
    try { return parseFrontmatter(readFileSync(f, 'utf8')).name === name; } catch { return false; }
  }) ?? null;
}

/**
 * The skills THIS launch may use, one entry per distinct SKILL.md content and name+scope+plugin. Without a manifest only
 * the worktree's own project skills are authorized (`.harness/skills`, `.claude/skills`, `.agents/skills`); user and
 * plugin skills need a provider-authorized `manifest` (see `normalizeManifest`) and are then read ONLY at the path the
 * provider gave or, for a bare Claude name, by a direct lookup (project, then user, then the one listed plugin).
 * A skill disabled for model invocation, disabled by the provider or not genuine is never returned, so nothing downstream
 * (catalog, search, show) can reveal it. One skill reached twice is one entry whose `access` lists every path; a
 * same-named skill with other content stays separate and the more specific scope wins (`shadowedBy`).
 */
export function collectSkills({ cwd = process.cwd(), home = homedir(), manifest = null, client = 'claude', nativeNames = [] } = {}) {
  const projectRoots = ['.harness', '.claude', '.agents'].map((d) => ({ dir: join(cwd, d, 'skills'), origin: d.slice(1) }));
  const found = [];
  if (!manifest) {
    for (const r of projectRoots) for (const dir of skillDirs(r.dir)) found.push(readSkill(join(dir, 'SKILL.md'), { scope: 'project', origin: r.origin }));
  } else {
    const { entries, plugins } = normalizeManifest(manifest, { cwd });
    const own = client === 'codex' ? '.codex' : '.claude';
    const userRoots = [own, '.agents'].map((d) => ({ dir: join(home, d, 'skills'), origin: d.slice(1) }));
    const cwdReal = real(cwd) ?? cwd;
    for (const e of entries) {
      if (e.path) {
        const file = e.path.endsWith('SKILL.md') ? e.path : join(e.path, 'SKILL.md');
        const inside = (real(file) ?? file).startsWith(`${cwdReal}/`);
        const scope = e.plugin ? 'plugin' : inside || /^(repo|project)$/.test(e.scope ?? '') ? 'project' : 'user';
        found.push(readSkill(file, { expect: e.name, scope, plugin: e.plugin, origin: client }));
      } else if (e.plugin) {
        if (!plugins.has(e.plugin)) continue;
        const base = plugins.get(e.plugin) ?? installPathOf(home, e.plugin);
        const file = base && inRoot(join(base, 'skills'), e.name);
        if (file) found.push(readSkill(file, { expect: e.name, scope: 'plugin', plugin: e.plugin, origin: client }));
        else nativeNames.push(`${e.plugin}:${e.name}`);
      } else {
        let hasLocalFile = false;
        for (const [scope, roots] of [['project', projectRoots], ['user', userRoots]]) {
          const file = roots.map((r) => inRoot(r.dir, e.name)).find(Boolean);
          if (file) hasLocalFile = true;
          const hit = file && readSkill(file, { expect: e.name, scope, origin: client });
          if (hit) { found.push(hit); break; }
        }
        if (!hasLocalFile) nativeNames.push(e.name);
      }
    }
  }
  const merged = new Map();
  for (const sk of found.filter(Boolean)) {
    const group = `${sk.scope}\0${sk.plugin ?? ''}\0${sk.name}\0${sk.sha}`;
    const e = merged.get(group);
    if (!e) merged.set(group, sk);
    else if (!e.access.some((a) => a.realPath && a.realPath === sk.access[0].realPath && a.origin === sk.access[0].origin)) e.access.push(sk.access[0]);
  }
  const out = [...merged.values()];
  const same = (a, b) => a.name === b.name;
  const rank = { project: 0, user: 1, plugin: 2 };
  for (const e of out) {
    const dupes = out.filter((o) => same(o, e) && o.scope === e.scope && o.plugin === e.plugin);
    const label = dupes.length > 1 ? `#${e.sha.slice(0, 6)}` : '';
    e.key = `${e.scope}:${e.plugin ? `${e.plugin}:` : ''}${e.name}${label}`;
    e.ids = [...new Set(e.access.map((a) => `${a.origin}:${a.id}`))].sort();
    e.aliases = e.plugin ? [`${e.plugin}:${e.name}`] : [];
  }
  for (const e of out) {
    const winner = out.filter((o) => o !== e && same(o, e) && !e.plugin && !o.plugin && rank[o.scope] < rank[e.scope])
      .sort((a, b) => rank[a.scope] - rank[b.scope])[0];
    if (winner) e.shadowedBy = winner.key;
  }
  return out.sort((a, b) => a.key.localeCompare(b.key));
}

const tokens = (s) => String(s ?? '').toLowerCase().split(/[^a-z0-9]+/).filter((t) => t.length > 2);
const STOP = new Set(['the', 'and', 'for', 'with', 'that', 'this', 'when', 'use', 'from', 'into', 'work']);
const stem = (t) => t.replace(/(ing|ed|es|s)$/, '');
const bag = (s) => tokens(s).filter((t) => !STOP.has(t)).map(stem);

function score(entry, query) {
  const q = bag(query);
  if (!q.length) return 0;
  const name = new Set(bag(entry.name));
  const desc = new Set(bag(entry.description));
  let s = 0;
  for (const t of q) s += (name.has(t) ? 3 : 0) + (desc.has(t) ? 1 : 0);
  return s;
}

/** The skills worth a line of detail for this role and task (at most `limit`, 9 by default), and every other name. */
export function rankSkills(skills, { role = '', task = '', limit = 9 } = {}) {
  const usable = skills.filter((s) => !s.shadowedBy);
  const scored = usable.map((s) => ({ s, v: score(s, task) * 2 + score(s, role) }));
  scored.sort((a, b) => b.v - a.v || a.s.key.localeCompare(b.s.key));
  const top = scored.filter((x) => x.v > 0).slice(0, Math.min(limit, 9)).map((x) => x.s);
  const detailed = top.map((s) => ({ key: s.key, name: s.name, description: clip(s.description) }));
  const rest = usable.filter((s) => !top.includes(s)).map((s) => s.key);
  return { detailed, others: rest, shadowed: skills.filter((s) => s.shadowedBy).map((s) => s.key) };
}

/** Intent search over names and descriptions; best first, zero-score entries dropped. */
export function searchSkills(skills, query, limit = 5) {
  return skills.map((s) => ({ s, v: score(s, query) })).filter((x) => x.v > 0)
    .sort((a, b) => b.v - a.v || a.s.key.localeCompare(b.s.key)).slice(0, limit)
    .map(({ s, v }) => ({ key: s.key, name: s.name, description: clip(s.description), score: v }));
}

const clip = (s, n = 170) => { const t = s.replace(/\s+/g, ' ').trim(); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };

/** The text a worker reads: detailed lines, then every other key, then the two commands that reach the rest. */
export function compactCatalog(skills, opts = {}) {
  const { detailed, others } = rankSkills(skills, opts);
  const usable = skills.filter((s) => !s.shadowedBy);
  const lines = [`Skills authorized for this launch: ${usable.length}. Likely for this task:`];
  for (const d of detailed) lines.push(`- ${d.key}: ${clip(d.description)}`);
  if (!detailed.length) lines.push('- (none stands out)');
  lines.push(`All authorized names: ${usable.map((s) => s.key).sort().join(', ') || '(none)'}`);
  lines.push('Find one by intent: worker-context.mjs skills search "<what you need>". Read one in full: worker-context.mjs skills show <key>.');
  return lines.join('\n');
}

/** The original SKILL.md of one skill, by exact key (or a bare name or id that is unique). `stale` when it changed since collecting. */
export function showSkill(skills, key) {
  let hits = skills.filter((s) => s.key === key);
  if (!hits.length) hits = skills.filter((s) => s.name === key || s.ids.some((i) => i === key || i.split(':').slice(1).join(':') === key) || s.aliases.includes(key));
  // The same words for "not installed" and "not authorized": a disabled or foreign skill is not revealed by the refusal.
  if (!hits.length) throw new Error(`no authorized skill: ${key}`);
  if (hits.length > 1) throw new Error(`ambiguous skill ${key}: use one of ${hits.map((h) => h.key).join(', ')}`);
  const entry = hits[0];
  const buf = readFileSync(entry.access[0].path);
  return { entry, text: buf.toString('utf8'), stale: sha(buf) !== entry.sha };
}

/** Original lines for a named Markdown section, including its subsections. Ignore headings in fenced examples. */
export function skillSections(source, select) {
  const headings = [];
  let fence = '', offset = 0;
  for (const line of source.match(/[^\n]*\n|[^\n]+$/g) ?? []) {
    const ticks = line.match(/^ {0,3}(`{3,}|~{3,})/);
    if (ticks) {
      if (!fence) fence = ticks[1];
      else if (ticks[1][0] === fence[0] && ticks[1].length >= fence.length) fence = '';
    } else if (!fence) {
      const m = line.match(/^ {0,3}(#{1,6})[ \t]+(.+?)[ \t]*\r?\n?$/);
      if (m) headings.push({ title: m[2], level: m[1].length, offset });
    }
    offset += line.length;
  }
  if (!select) return headings.map(h => `${'#'.repeat(h.level)} ${h.title}`).join('\n');
  const hits = headings.filter(h => h.title === select);
  if (hits.length !== 1) throw new Error('Choose a unique, exact heading from skills sections, or open the full skill');
  const [start] = hits;
  const end = headings.find(h => h.offset > start.offset && h.level <= start.level)?.offset ?? source.length;
  return source.slice(start.offset, end);
}
