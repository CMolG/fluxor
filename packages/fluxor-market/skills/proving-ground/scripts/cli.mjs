#!/usr/bin/env node
// proving-ground CLI: caps | up | down | clone | mkconfig (see SKILL.md).
import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { homedir } from 'node:os';
import { dirname } from 'node:path';
import { checkTrial } from './caps.mjs';
import { cleanClone } from './clone.mjs';
import { mkconfig } from './mkconfig.mjs';
import { down, up } from './stack.mjs';
import { getBearer } from './token.mjs';

const [cmd, ...a] = process.argv.slice(2);
const cfgPath = '.harness/config/proving-ground.json';
const cfg = existsSync(cfgPath) ? JSON.parse(readFileSync(cfgPath, 'utf8')) : {};
const flag = (n) => (a.includes(n) ? a[a.indexOf(n) + 1] : undefined);
const repo = process.env.PG_REPO ?? process.cwd();
const out = (o) => console.log(JSON.stringify(o, null, 2));

if (cmd === 'caps') {
  const [runDir, kind] = a;
  const store = (cfg.runStore ?? '~/proving-ground/runs').replace(/^~/, homedir());
  const usd = Number(flag('--usd') ?? cfg.caps?.trialUsd ?? 15);
  const r = checkTrial({ runDir, runStore: store ?? dirname(runDir), kind, projectedUsd: usd, caps: cfg.caps });
  out(r);
  process.exit(r.ok ? 0 : 1);
} else if (cmd === 'up') {
  const runDir = a[0];
  out(await up({ runId: runDir.split('/').pop(), runDir, repo }));
} else if (cmd === 'down') {
  out(down({ runDir: a[0], repo }));
} else if (cmd === 'token') {
  out(await getBearer({ api: a[0] }));
} else if (cmd === 'clone') {
  const [slot, poolRepo, sha, runDir, key] = a;
  out({ bare: cleanClone({ clonePath: `${homedir()}/proving-ground/clone/${slot}`, poolRepo, sha, runDir, key }) });
} else if (cmd === 'mkconfig') {
  const [clone, key, projectId, runDir, apiUrl, keyPrefix, bearer] = a;
  out(mkconfig({ clone, key, projectId, runDir, apiUrl, keyPrefix, bearer }));
} else if (cmd === 'calibrate') {
  // calibrate run|stability <calset.json> --repo <dir> --store <dir> --out <dir> [--max N] [--dims a,b]
  const r = spawnSync('node', [fileURLToPath(new URL('./calibrate.mjs', import.meta.url)), ...a], { stdio: 'inherit' });
  process.exit(r.status ?? 1);
} else if (cmd === 'judge') {
  // judge <runDir> <trialId> <dimension> <cloneDir> <cardText file>: one judgment, appended to <runDir>/judge.jsonl
  const [runDir, trialId, dimension, cloneDir, cardFile] = a;
  const { judge } = await import('./judge.mjs');
  const { DEFAULT_PANEL, requireCalibration } = await import('./panel.mjs');
  const panel = cfg.judge?.panel ?? DEFAULT_PANEL;
  const store = (cfg.runStore ?? '~/proving-ground/runs').replace(/^~/, homedir());
  const cal = requireCalibration(fileURLToPath(new URL('../calibration/', import.meta.url)), panel);
  const rubric = readFileSync(new URL('../references/rubric-v1.md', import.meta.url), 'utf8');
  const base = execFileSync('git', ['-C', cloneDir, 'rev-parse', 'HEAD~1'], { encoding: 'utf8' }).trim();
  const diff = execFileSync('git', ['-C', cloneDir, 'diff', base], { encoding: 'utf8', maxBuffer: 1 << 26 }).slice(0, 60000);
  out(await judge({ runId: runDir.split('/').pop(), trialId, dimension, member: panel[0], panel, cloneDir, runDir, runStore: store, rubric, cardText: readFileSync(cardFile, 'utf8'), diff, diffLines: diff.split('\n').length, caps: cfg.caps, timeoutMs: cfg.judge?.timeoutMs, calibrationVersion: cal.version }));
} else {
  const help = cmd === '--help' || cmd === '-h';
  (help ? console.log : console.error)('usage: cli.mjs caps|up|down|token|clone|mkconfig|judge|calibrate ...');
  process.exit(help ? 0 : 2);
}
