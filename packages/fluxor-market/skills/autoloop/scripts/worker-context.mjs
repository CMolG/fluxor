#!/usr/bin/env node
// worker-context: the small local tool a loop worker calls to keep its context short without losing anything.
//   skills catalog [--task T] [--role R] [--refresh]   compact catalog, up to 9 detailed, every authorized name
//   skills search <intent> [--json]        find an authorized skill by what it is for
//   skills sections <key> | skills show <key> [--section "heading"]   original headings, section or complete SKILL.md
//     skills take --manifest FILE (or AUTOLOOP_SKILLS_MANIFEST) and --client claude|codex (or AUTOLOOP_CLIENT): the
//     provider-authorized list of this launch. An assigned worker can obtain or refresh it from the native client.
//     Standalone use without a manifest lists only the worktree's project skills.
//   run [--label L] [--timeout S] -- <argv...>   run a command, archive the original, print a focused view, exit with ITS code
//   proposal prepare|check                format or validate one proposed change from JSON on stdin, without writing it
//   capture [--label L]                    archive raw JSON read from stdin
//   read <ref> [--stream S] [--from N --to M | --full]
//   delta <label> [--from V --to V]        what changed between two versions
//   retain <ref> --mode pin|summary|drop [--note T]   a working note for native compaction; the original stays
//   meter [--client claude|codex] [--session-id ID | --session-file F | --transcript FILE] [--json]   this instance only
//   controls --client claude|codex [--budget N] [--json]
// Environment: AUTOLOOP_CONTEXT_DIR (slot-private store, outside the checkout), AUTOLOOP_CHECKOUT (default cwd),
// AUTOLOOP_TRANSCRIPT, AUTOLOOP_CLIENT, CODEX_THREAD_ID. Receipts stay in the local store outside the checkout.
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { constants as osConstants, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { loadManifest, meterTranscript, readClaudeManifest, readCodexManifest, sanitizeManifest, storeManifest } from './lib/context-launch.mjs';
import { applyControl, clientControls } from './lib/context-tools-controls.mjs';
import { claudeTranscript, meterFromFile, renderMeter } from './lib/context-tools-meter.mjs';
import { agentUsage } from './lib/officium-agent-usage.mjs';
import { collectSkills, compactCatalog, searchSkills, showSkill, skillSections } from './lib/context-tools-skills.mjs';
import { editProposal } from './lib/edit-proposal.mjs';
import { openStore } from './lib/context-tools-store.mjs';

const usage = () => {
  process.stderr.write(readFileSync(new URL(import.meta.url), 'utf8').split('\n').filter((l) => l.startsWith('//')).map((l) => l.slice(3)).join('\n') + '\n');
  process.exit(2);
};

function parse(argv) {
  const dash = argv.indexOf('--');
  const head = dash < 0 ? argv : argv.slice(0, dash);
  const rest = dash < 0 ? [] : argv.slice(dash + 1);
  const flags = {};
  const pos = [];
  for (let i = 0; i < head.length; i++) {
    if (!head[i].startsWith('--')) { pos.push(head[i]); continue; }
    const k = head[i].slice(2);
    if (['json', 'full', 'refresh'].includes(k)) flags[k] = true;
    else flags[k] = head[++i];
  }
  return { flags, pos, rest };
}

const num = (v) => (v === undefined ? undefined : Number(v));
const out = (s) => { process.stdout.write(`${s}\n`); return 0; };
const checkout = resolve(process.env.AUTOLOOP_CHECKOUT || process.cwd());
const store = () => openStore({
  root: process.env.AUTOLOOP_CONTEXT_DIR
    || join(tmpdir(), 'autoloop-context', createHash('sha1').update(checkout).digest('hex').slice(0, 10)),
  checkout,
});

function skillManifest(file, client, refresh) {
  const key = process.env.AUTOLOOP_PICK;
  const scope = { checkout: realpathSync(checkout), client, role: process.env.AUTOLOOP_RUN_ROLE ?? '', unit: key };
  if (file) {
    const record = JSON.parse(readFileSync(file, 'utf8'));
    if (!record.manifest || record.v !== 1) return record;
    if (!key || (record.unit !== key && !record.unit.startsWith(`${key} `))) throw new Error('Skill manifest belongs to another assignment');
    scope.unit = record.unit;
    const saved = loadManifest(file, scope);
    if (!refresh) return saved;
  }
  if (!key || !process.env.AUTOLOOP_CONTEXT_DIR) return null;
  const cached = file || join(process.env.AUTOLOOP_CONTEXT_DIR, 'available-skills.json');
  if (!refresh && existsSync(cached)) return loadManifest(cached, scope);
  try {
    const raw = client === 'codex' ? readCodexManifest({ cwd: checkout }) : readClaudeManifest({ cwd: checkout });
    const manifest = sanitizeManifest(raw, { cwd: checkout });
    storeManifest(cached, scope, manifest);
    return manifest;
  } catch { return null; }
}

function main(argv) {
  const [cmd, ...tail] = argv;
  const { flags, pos, rest } = parse(tail);
  switch (cmd) {
    case 'skills': {
      const client = flags.client || process.env.AUTOLOOP_CLIENT || 'claude';
      const manifestFile = flags.manifest || process.env.AUTOLOOP_SKILLS_MANIFEST;
      const manifest = skillManifest(manifestFile, client, flags.refresh);
      const native = [];
      const skills = collectSkills({ cwd: checkout, client, manifest, nativeNames: native });
      const [sub, arg] = pos;
      if (sub === 'catalog') {
        const catalog = compactCatalog(skills, { task: flags.task, role: flags.role });
        return out(native.length ? `${catalog}\nAlso listed natively (check invocation policy): ${native.join(', ')}` : catalog);
      }
      if (sub === 'search') {
        const hits = searchSkills(skills, pos.slice(1).join(' '));
        return out(flags.json ? JSON.stringify(hits) : hits.map((h) => `${h.key}: ${h.description}`).join('\n') || 'no skill matches');
      }
      if (sub === 'show' || sub === 'sections') {
        const r = showSkill(skills, arg);
        if (r.stale) process.stderr.write('note: this skill changed on disk since it was cataloged; showing the current text\n');
        process.stdout.write(sub === 'sections' ? skillSections(r.text) + '\n' : flags.section ? skillSections(r.text, flags.section) : r.text);
        return 0;
      }
      return usage();
    }
    case 'run': {
      if (!rest.length) return usage();
      const r = store().capture({ argv: rest, label: flags.label, timeoutMs: flags.timeout ? num(flags.timeout) * 1000 : undefined });
      out(r.view);
      return r.timedOut ? 124 : (r.exitCode ?? (r.signal ? 128 + (osConstants.signals[r.signal] ?? 0) : 1));
    }
    case 'proposal': {
      if (tail.length !== 1 || !['prepare', 'check'].includes(tail[0])) return usage();
      return out(JSON.stringify(editProposal(tail[0], JSON.parse(readFileSync(0, 'utf8')))));
    }
    case 'capture': {
      const r = store().capture({ json: readFileSync(0, 'utf8'), label: flags.label });
      return out(r.view);
    }
    case 'read': {
      const r = store().read(pos[0], { stream: flags.stream, from: num(flags.from), to: num(flags.to), full: flags.full });
      process.stdout.write(`${r.text}${r.text.endsWith('\n') ? '' : '\n'}`);
      if (r.truncated) process.stderr.write(`[lines ${r.from}-${r.to} of ${r.total}; use --from/--to or --full]\n`);
      return 0;
    }
    case 'delta': {
      const d = store().delta(pos[0], { from: num(flags.from), to: num(flags.to) });
      if (flags.json) return out(JSON.stringify(d));
      out(`${d.label} v${d.from} → v${d.to}: exit ${d.exit.from} → ${d.exit.to}${d.changed ? '' : ' (unchanged)'}`);
      for (const n of Object.keys(d.added)) {
        d.removed[n].forEach((l) => out(`- ${l}`));
        d.added[n].forEach((l) => out(`+ ${l}`));
        if (d.unchanged[n]) out(`  (${d.unchanged[n]} ${n} lines unchanged)`);
      }
      return 0;
    }
    case 'retain': {
      const r = store().retain(pos[0], { mode: flags.mode, note: flags.note });
      return out(r.compactHint);
    }
    case 'meter': {
      const client = flags.client || process.env.AUTOLOOP_CLIENT || 'claude';
      const file = flags.transcript || process.env.AUTOLOOP_TRANSCRIPT
        || (flags['session-id'] && client === 'claude' ? claudeTranscript({ cwd: checkout, sessionId: flags['session-id'] }) : null)
        || meterTranscript({ client, checkout, env: process.env, sessionFile: flags['session-file'] || process.env.AUTOLOOP_SESSION_FILE });
      if (!file) throw new Error('no transcript for this instance: pass --session-id (or AUTOLOOP_SESSION_ID / --session-file) or --transcript; older sessions are never guessed');
      const m = meterFromFile(file, { client, now: Date.now() });
      const helpers = client === 'codex' ? agentUsage(process.env.AUTOLOOP_CONTEXT_DIR, m.threadId) : null;
      if (helpers) {
        m.officiumAgents = helpers;
        if (m.total) m.grossIncludingMeteredOfficiumAgents = m.total.gross + helpers.gross;
      }
      if (flags.json) return out(JSON.stringify(m));
      return out(renderMeter(m) + (helpers ? `\nOfficium agents: ${helpers.gross} gross, ${helpers.unmetered} attempts with unknown usage.` : ''));
    }
    case 'controls': {
      const budget = flags.budget ? num(flags.budget) : undefined;
      const spec = { ...clientControls(flags.client, { budget }), launch: applyControl(flags.client, { budget }) };
      return out(JSON.stringify(spec, null, flags.json ? 0 : 2));
    }
    default:
      return usage();
  }
}

try {
  process.exitCode = main(process.argv.slice(2)) ?? 0;
} catch (e) {
  process.stderr.write(`worker-context: ${e.message}\n`);
  process.exitCode = 1;
}
