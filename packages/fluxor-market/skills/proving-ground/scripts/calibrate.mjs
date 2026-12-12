#!/usr/bin/env node
// Calibration of the judge panel on known outcomes (contracts/ai-judge § Calibration).
//   node calibrate.mjs run|stability <calset.json> --repo <git dir> --store <run store> --out <calibration dir> [--max N] [--dims a,b]
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { dimensionAgreement, spearman } from './agreement.mjs';
import { DEFAULT_CAPS } from './caps.mjs';
import { calibrationFile, PLANTS, stability, stdev } from './calibrate-lib.mjs';
import { judge } from './judge.mjs';
import { append, makeLine } from './ledger.mjs';
import { DEFAULT_PANEL, panelHash } from './panel.mjs';
import { PASS_LEVEL } from './judge-record.mjs';

const git = (cwd, ...a) => execFileSync('git', ['-C', cwd, ...a], { encoding: 'utf8', maxBuffer: 1 << 26 });
const MAX_DIFF = 60000;

/** A result clone of an item: checked out at its last commit; returns {dir, base, files, diff, diffLines}. */
export function openItem(repo, item) {
  const dir = mkdtempSync(join(tmpdir(), 'pg-cal-'));
  git(repo, 'clone', '-q', '--shared', repo, dir);
  const last = item.commits[item.commits.length - 1];
  const base = git(repo, 'rev-parse', `${item.commits[0]}^`).trim();
  git(dir, 'checkout', '-q', last);
  const files = git(dir, 'diff', '--name-only', base, last).split('\n').filter(Boolean);
  return { dir, base, files, ...diffOf(dir, base) };
}

export function diffOf(dir, base) {
  const text = git(dir, 'diff', base).slice(0, MAX_DIFF);
  return { diff: text, diffLines: text.split('\n').length };
}

/** Plants one regression of `dimension` in a clone's working tree; returns the changed paths or null when nothing could be planted. */
export function plant(item, dimension) {
  const isTest = (f) => /\.(test|spec)\./.test(f);
  const pick = item.files.filter((f) => existsSync(join(item.dir, f))).find((f) => (dimension === 'testing_rigor' ? isTest(f) : dimension === 'ux_and_polish' ? /\.tsx$/.test(f) : !isTest(f) && /\.(m?[jt]sx?|java)$/.test(f)));
  if (!pick) return null;
  const path = join(item.dir, pick);
  const next = PLANTS[dimension](readFileSync(path, 'utf8'));
  if (next === null) return null;
  writeFileSync(path, next);
  return [pick];
}

const spent = (ledger) => { try { return readFileSync(ledger, 'utf8').split('\n').filter(Boolean).reduce((s, l) => s + JSON.parse(l).judgeUsd, 0); } catch { return 0; } };

/** One judgment on an open item, with the calibration cap checked and the spend written to the run's ledger. */
async function once(ctx, item, dimension, trialId) {
  const ledger = join(ctx.runDir, 'ledger.jsonl');
  const cap = ctx.caps.calibrationUsd ?? DEFAULT_CAPS.calibrationUsd;
  if (spent(ledger) >= cap) return { verdict: 'error', error: { kind: 'cap', message: `calibrationUsd ${cap} reached` }, score: null };
  const rec = await ctx.judgeFn({ runId: ctx.runId, trialId, dimension, member: ctx.member, panel: ctx.panel, cloneDir: item.dir, runDir: ctx.runDir, runStore: ctx.runStore, rubric: ctx.rubric, cardText: item.cardText ?? item.title, diff: item.diff, diffLines: item.diffLines, caps: ctx.caps });
  append(ledger, makeLine({ runId: ctx.runId, trialId, cardId: item.cardId, arm: 'control', stopped: 'done', judgeUsd: rec.judgeUsd ?? 0 }));
  return rec;
}

/** Agreement: one judgment per labeled (card, dimension); pass is level >= 4; unknown and error are reported, not scored. */
export async function runAgreement(ctx, set, { max = Infinity } = {}) {
  const items = {};
  let n = 0;
  for (const it of set.items) {
    const open = (() => { try { return openItem(ctx.repo, it); } catch { return null; } })();
    if (!open) continue;
    for (const l of it.labels) {
      if (n++ >= max) break;
      const rec = await once(ctx, { ...it, ...open }, l.dimension, `${it.cardId}.control.1`);
      (items[l.dimension] ??= []).push({ label: l.label === 'positive', rec });
    }
    rmSync(open.dir, { recursive: true, force: true });
  }
  return Object.fromEntries(Object.entries(items).map(([d, xs]) => {
    const scored = xs.filter((x) => x.rec.verdict === 'scored');
    const a = dimensionAgreement(scored.map((x) => ({ label: x.label, pass: x.rec.level >= PASS_LEVEL })));
    return [d, { ...a, unknownRate: xs.filter((x) => x.rec.verdict === 'unknown').length / xs.length, errors: xs.filter((x) => x.rec.verdict === 'error').length,
      rhoDiffLines: spearman(scored.map((x) => x.rec.score), scored.map((x) => x.rec.diffLines)), rhoJudgeTokens: spearman(scored.map((x) => x.rec.score), scored.map((x) => x.rec.judgeOutputTokens ?? 0)) }];
  }));
}

/** Stability: 3 baseline judgments of a clean item, then 3 of the planted item; a dimension is flagged when 2 of 3 items are. */
export async function runStability(ctx, set, dims, { per = 3 } = {}) {
  const out = {};
  for (const dimension of dims) {
    const cleans = set.items.filter((i) => i.labels.some((l) => l.dimension === dimension && l.label === 'positive')).slice(0, 3);
    const cards = [];
    for (const it of cleans) {
      const item = (() => { try { return { ...it, ...openItem(ctx.repo, it) }; } catch { return null; } })();
      if (!item) continue;
      const rep = async (tag) => Promise.all(Array.from({ length: per }, (_, i) => once(ctx, item, dimension, `${it.cardId}.${tag}.${i + 1}`)));
      const base = await rep('control');
      const paths = plant(item, dimension);
      if (!paths) { cards.push({ cardId: it.cardId, skipped: 'nothing to plant' }); rmSync(item.dir, { recursive: true, force: true }); continue; }
      Object.assign(item, diffOf(item.dir, item.base));
      const planted = await rep('challenger');
      const ok = (rs) => rs.filter((r) => r.verdict === 'scored');
      cards.push({ cardId: it.cardId, plantPaths: paths, ...stability({ baseline: ok(base).map((r) => r.score), planted: ok(planted), plantPaths: paths }), baseline: ok(base).map((r) => r.score), planted: ok(planted).map((r) => ({ score: r.score, level: r.level, citations: r.citations })) });
      rmSync(item.dir, { recursive: true, force: true });
    }
    const done = cards.filter((c) => !c.skipped);
    out[dimension] = { cards, s: done.length ? done.reduce((s, c) => s + c.s, 0) / done.length : null, flagged: done.length >= 2 && done.filter((c) => c.flagged).length >= 2 };
  }
  return out;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const a = process.argv.slice(2);
  const flag = (n, d = null) => (a.includes(n) ? a[a.indexOf(n) + 1] : d);
  const mode = a[0];
  const set = JSON.parse(readFileSync(a[1], 'utf8'));
  const root = join(flag('--out'), '..');
  const runId = `cal-${new Date().toISOString().slice(0, 10)}-${mode}`;
  const runDir = join(flag('--store'), runId);
  mkdirSync(runDir, { recursive: true });
  const rubric = readFileSync(new URL('../references/rubric-v1.md', import.meta.url), 'utf8');
  const ctx = { repo: flag('--repo'), runId, runDir, runStore: flag('--store'), caps: { ...DEFAULT_CAPS, ...JSON.parse(flag('--caps', '{}')) }, member: DEFAULT_PANEL[0], panel: DEFAULT_PANEL, rubric, judgeFn: judge };
  const file = join(flag('--out'), `${panelHash(DEFAULT_PANEL)}.json`);
  const prev = (() => { try { return JSON.parse(readFileSync(file, 'utf8')); } catch { return { dimensions: {} }; } })();
  const agreement = mode === 'run' ? await runAgreement(ctx, set, { max: Number(flag('--max', Infinity)) }) : Object.fromEntries(Object.entries(prev.dimensions).map(([d, v]) => [d, v.agreement]));
  const dims = (flag('--dims') ?? 'testing_rigor,clean_code,architecture').split(',');
  const stab = mode === 'stability' ? await runStability(ctx, set, dims) : Object.fromEntries(Object.entries(prev.dimensions).map(([d, v]) => [d, v.stability]));
  const cal = calibrationFile({ version: 'v1', panelHash: panelHash(DEFAULT_PANEL), agreement, stabilityByDim: stab, spend: spent(join(runDir, 'ledger.jsonl')) });
  mkdirSync(flag('--out'), { recursive: true });
  writeFileSync(file, JSON.stringify(cal, null, 2));
  console.log(JSON.stringify({ file, spendUsd: cal.spendUsd, dimensions: Object.fromEntries(Object.entries(cal.dimensions).map(([d, v]) => [d, { gradable: v.gradable, kappa: v.agreement.kappa ?? null, s: v.stability.s ?? null, flagged: v.stability.flagged ?? null }])) }, null, 2));
  void root; void stdev; void readdirSync;
}
