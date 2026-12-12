// The launch-time half of the worker context tools: for one real provider launch it learns which skills THAT provider
// authorizes (no model turn), keeps only the enabled ones in a private per-scope file outside the worker's worktree, and
// hands the launcher the env, the optional per-process controls and the compact catalog.
//
//   const { env, args, catalog, instructions, source } = await workerContext(ctx, slot, { cwd, title, role, provider });
//
// `ctx` is the supervisor context (`ctx.stateDir`, `ctx.fs`); `slot` is the slot (`{n}` or the number). Nothing here edits a
// global or credential file, calls a tracker or a network. Any read failure degrades to the native listing plus the
// worktree's own project skills (`source: 'fallback'`), never to a failed launch.
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync, realpathSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { claudeTranscript, rolloutPath } from './context-tools-meter.mjs';
import { collectSkills, compactCatalog, normalizeManifest } from './context-tools-skills.mjs';
import { slotRoot } from './context-tools-store.mjs';
import { threadOf } from './launchers/codex.mjs';

const WORKER_CONTEXT = fileURLToPath(new URL('../worker-context.mjs', import.meta.url));
const sha = (s) => createHash('sha256').update(s).digest('hex');
const real = (p) => { try { return realpathSync(p); } catch { return resolve(p); } };

/** The context-tools client of a launcher provider: claude-code → claude; codex and local → codex. */
export const clientOf = (provider) => (provider === 'claude-code' || provider === 'claude' || !provider ? 'claude' : 'codex');

/**
 * The per-process controls for one provider: `{env, args}` to add to THAT launch only (nothing is persisted).
 *   claude: `SLASH_COMMAND_TOOL_CHAR_BUDGET` (default 300, locally measured: /context 10k → 3.2k).
 *   codex:  `--enable omit_skill_descriptions` and `-c skills.max_context_tokens=N` (default 200), each only when the
 *           installed client is known to support it: `config.features` (the text of `codex features list`) lists
 *           `omit_skill_descriptions`; `config.maxContextTokens: true` says the `-c` key is supported. Without that
 *           evidence the launch stays native, so an older client never gets a flag it would reject.
 */
export function contextControl(provider, config = {}) {
  if (clientOf(provider) === 'claude') {
    const budget = config.claudeBudget ?? 300;
    if (!Number.isInteger(budget) || budget <= 0) throw new Error('claudeBudget must be a positive integer');
    return { env: { SLASH_COMMAND_TOOL_CHAR_BUDGET: String(budget) }, args: [] };
  }
  const args = [];
  if (/\bomit_skill_descriptions\b/.test(config.features ?? '') || config.omitDescriptions === true) args.push('--enable', 'omit_skill_descriptions');
  if (config.maxContextTokens === true || Number.isInteger(config.maxContextTokens)) {
    const n = Number.isInteger(config.maxContextTokens) ? config.maxContextTokens : 200;
    if (n <= 0) throw new Error('maxContextTokens must be a positive integer');
    args.push('-c', `skills.max_context_tokens=${n}`);
  }
  return { env: {}, args };
}

const defaultRun = (cmd, args, { cwd, timeout = 30_000, env } = {}) => {
  const r = spawnSync(cmd, args, { cwd, env: env ?? process.env, encoding: 'utf8', timeout, maxBuffer: 16 * 1024 * 1024, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '', error: r.error ?? null };
};

/** From Claude's stream-json: ONLY the skills and plugins of the `system/init` row (nothing else is kept or reported). */
export function claudeInitManifest(stdout) {
  for (const line of String(stdout).split('\n')) {
    let row;
    try { row = JSON.parse(line); } catch { continue; }
    if (row?.type === 'system' && row.subtype === 'init') {
      const plugins = (Array.isArray(row.plugins) ? row.plugins : []).map((p) => (typeof p === 'string' ? p : { name: p?.name, path: p?.path, enabled: p?.enabled }));
      return { skills: Array.isArray(row.skills) ? row.skills.filter((s) => typeof s === 'string') : [], plugins };
    }
  }
  throw new Error('claude init row not found');
}

let claudeHelpMemo = null;
/**
 * Claude's own list for this checkout, with no model turn: `/context` as a slash command in print mode makes the
 * client emit its `system/init` row first. Hooks, auth and skills are left as they are; `--no-session-persistence` is
 * added only when the installed client lists it.
 */
export function readClaudeManifest({ cwd, run = defaultRun, bin = 'claude' }) {
  claudeHelpMemo ??= new Map();
  if (!claudeHelpMemo.has(bin) || run !== defaultRun) claudeHelpMemo.set(bin, /--no-session-persistence/.test(run(bin, ['--help'], { cwd, timeout: 15_000 }).stdout));
  const args = ['-p', '--verbose', '--output-format', 'stream-json', ...(claudeHelpMemo.get(bin) ? ['--no-session-persistence'] : []), '/context'];
  const r = run(bin, args, { cwd });
  if (r.error || (r.status !== 0 && !/"subtype":"init"/.test(r.stdout))) throw new Error('claude /context read failed');
  return claudeInitManifest(r.stdout);
}

/** Codex's own list for this checkout through the sibling `context-board.mjs --cwd <path> skills` (JSON on stdout). */
export function readCodexManifest({ cwd, run = defaultRun, contextBoard = fileURLToPath(new URL('../context-board.mjs', import.meta.url)) }) {
  const r = run(process.execPath, [contextBoard, '--cwd', cwd, 'skills'], { cwd });
  if (r.error || r.status !== 0) throw new Error('codex skills read failed');
  return JSON.parse(r.stdout);
}

/** The enabled skills and plugins only, as a plain manifest `collectSkills` reads back. */
export function sanitizeManifest(doc, { cwd }) {
  const { entries, plugins } = normalizeManifest(doc, { cwd });
  return {
    skills: entries.map((e) => ({ name: e.plugin ? `${e.plugin}:${e.name}` : e.name, ...(e.path ? { path: e.path } : {}), ...(e.scope ? { scope: e.scope } : {}) })),
    plugins: [...plugins].map(([name, path]) => ({ name, ...(path ? { path } : {}) })),
  };
}

/** The content id of a manifest: the same skills and plugins give the same id whatever order the provider listed them. */
export function manifestId(m) {
  const skills = [...m.skills].sort((a, b) => a.name.localeCompare(b.name));
  const plugins = [...m.plugins].sort((a, b) => a.name.localeCompare(b.name));
  return sha(JSON.stringify({ skills, plugins })).slice(0, 16);
}

/** Git's common dir for a worktree (shared by every worktree of the checkout, outside each one), or null. */
export function gitCommonDir(cwd, run = defaultRun) {
  const r = run('git', ['rev-parse', '--git-common-dir'], { cwd, timeout: 10_000 });
  const out = r.status === 0 ? r.stdout.trim() : '';
  return out ? real(isAbsolute(out) ? out : join(cwd, out)) : null;
}

/** Where scoped manifests live: git common dir (else the supervisor's state dir), per checkout, client, role and unit. */
export function manifestFile({ root, checkout, client, role = '', unit = '' }) {
  return join(root, 'autoloop-context', sha(real(checkout)).slice(0, 8), 'manifests', client, `${sha(role).slice(0, 8)}-${sha(unit).slice(0, 8)}.json`);
}

/** Writes one scoped manifest, owner-only, atomically. Returns `{file, id}`. */
export function storeManifest(file, scope, manifest) {
  const dir = dirname(file);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  chmodSync(dir, 0o700);
  const id = manifestId(manifest);
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify({ v: 1, ...scope, id, manifest }), { mode: 0o600 });
  renameSync(tmp, file);
  return { file, id };
}

/** Reads one scoped manifest back and refuses another scope's (checkout, client, role or unit) or an altered one. */
export function loadManifest(file, scope) {
  const rec = JSON.parse(readFileSync(file, 'utf8'));
  for (const k of ['checkout', 'client', 'role', 'unit']) {
    if (rec[k] !== scope[k]) throw new Error(`manifest scope mismatch: ${k}`);
  }
  if (!rec.manifest || rec.id !== manifestId(rec.manifest)) throw new Error('manifest content id mismatch');
  return rec.manifest;
}

/**
 * Everything one real launch needs. `opts`: `cwd`, `title` (the unit, also ranks the catalog), `role` (only ranks and
 * scopes), `provider`; seams: `readManifest({client, cwd})` (default: the provider's own reader), `run`, `contextBoard`
 * (path of context-board.mjs for Codex), `controls` (the `contextControl` config), `home`, `ttlMs` (reuse a stored
 * manifest of the same scope for this long; default 0 = always re-read).
 * Returns `{env, args, catalog, instructions, source: 'provider'|'cached'|'fallback', manifestId|null, manifestFile|null}`.
 */
export async function workerContext(ctx, slot, opts) {
  const { cwd, title = '', role = '', provider } = opts;
  const client = clientOf(provider);
  const n = slot?.n ?? slot;
  const checkout = resolve(cwd);
  const run = opts.run ?? defaultRun;
  const scope = { checkout: real(checkout), client, role, unit: title };
  const root = gitCommonDir(checkout, run) ?? resolve(ctx.stateDir);
  const file = manifestFile({ root, checkout, client, role, unit: title });

  let manifest = null;
  let source = 'fallback';
  if (opts.ttlMs > 0 && existsSync(file) && Date.now() - statSync(file).mtimeMs < opts.ttlMs) {
    try { manifest = loadManifest(file, scope); source = 'cached'; } catch { manifest = null; }
  }
  if (!manifest) {
    try {
      const raw = await (opts.readManifest
        ? opts.readManifest({ client, cwd: checkout })
        : client === 'claude' ? readClaudeManifest({ cwd: checkout, run }) : readCodexManifest({ cwd: checkout, run, contextBoard: opts.contextBoard }));
      const clean = sanitizeManifest(raw, { cwd: checkout });
      storeManifest(file, scope, clean);
      manifest = clean;
      source = 'provider';
    } catch { manifest = null; }
  }

  const native = [];
  const skills = collectSkills({ cwd: checkout, client, home: opts.home ?? homedir(), manifest, nativeNames: native });
  let catalog = compactCatalog(skills, { task: title, role });
  if (native.length) catalog += `\nAlso listed natively (use the provider by name when invocation is permitted): ${native.join(', ')}`;
  if (!manifest) catalog += '\n(The provider list could not be read: only this worktree\'s project skills are cataloged; every other skill stays available natively.)';

  const control = contextControl(provider, opts.controls ?? {});
  const env = {
    ...control.env,
    AUTOLOOP_CHECKOUT: checkout,
    AUTOLOOP_CONTEXT_DIR: join(slotRoot({ stateDir: ctx.stateDir, slot: n, checkout }), createHash('sha256').update(JSON.stringify(scope)).digest('hex').slice(0, 20)),
    AUTOLOOP_CLIENT: client,
    AUTOLOOP_SESSION_FILE: ctx.fs(`${ctx.stateDir}/slot-${n}.child.json`),
    ...(manifest ? { AUTOLOOP_SKILLS_MANIFEST: file } : {}),
  };
  const instructions = `Context tools: node ${WORKER_CONTEXT} skills search|show, run, read, meter. Skills stay available natively; the tool only shortens what you read.`;
  return { env, args: control.args, catalog, instructions, source, manifestId: manifest ? manifestId(manifest) : null, manifestFile: manifest ? file : null };
}

/**
 * The transcript of THIS instance for the meter, from what the launcher recorded in `slot-N.child.json` (`sessionFile`):
 *   codex:  `CODEX_THREAD_ID` when set, else the thread of the child's current `streamFile` (`threadOf`);
 *   claude: the child file's current `sessionId` before `AUTOLOOP_SESSION_ID` (which may be an unrelated supervisor uuid).
 * Returns the transcript path or null; an older session is never guessed.
 */
export function meterTranscript({ client, env = process.env, checkout, sessionFile, home, configDir } = {}) {
  let child = {};
  try { child = JSON.parse(readFileSync(sessionFile, 'utf8')) ?? {}; } catch { /* no child record yet */ }
  if (client === 'codex') {
    const thread = env.CODEX_THREAD_ID || threadOf(child.streamFile);
    return thread ? rolloutPath(thread, home) : null;
  }
  const sessionId = child.sessionId || env.AUTOLOOP_SESSION_ID;
  return claudeTranscript({ cwd: checkout, sessionId, ...(configDir ? { configDir } : {}) });
}
