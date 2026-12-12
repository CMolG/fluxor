#!/usr/bin/env node
// Smoke run: caps -> stack up -> bearer -> seed -> clone -> overrides -> one autoloop trial -> grade -> meter -> ledger -> down.
// The network check fails the run when any session reached a host that is not loopback (production included).
//   node smoke.mjs <runDir> <poolRepo> <baseSha> <goldenCard.json> <markdown>
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { checkTrial } from './caps.mjs';
import { cleanClone } from './clone.mjs';
import { grade } from './grade.mjs';
import { mkconfig } from './mkconfig.mjs';
import { startProxy } from './proxy.mjs';
import { mcp, randomPrefix, seed } from './seed.mjs';
import { down, up } from './stack.mjs';
import { getBearer } from './token.mjs';

const [runDir, poolRepo, sha, cardFile, mdFile] = process.argv.slice(2);
const repo = process.env.PG_REPO ?? process.cwd();
const cfg = JSON.parse(readFileSync(`${repo}/.harness/config/proving-ground.json`, 'utf8'));
const card = JSON.parse(readFileSync(cardFile, 'utf8'));
const store = (cfg.runStore ?? '~/proving-ground/runs').replace(/^~/, homedir());
const gate = checkTrial({ runDir, runStore: store, kind: 'smoke', projectedUsd: cfg.caps.trialUsd, caps: cfg.caps });
if (!gate.ok) { console.error(`refused: ${gate.reason ?? JSON.stringify(gate)}`); process.exit(1); }

/** Polls the local board until no card is left in todo/doing/review, or the timeout passes. */
async function waitForDelivery({ api, token, projectId, timeoutMs }) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    const cards = await mcp({ api, token, operation: 'cards.search', params: { projectId, status: ['todo', 'doing', 'review'] } });
    if (!(cards.items ?? cards.cards ?? []).length) return;
    await new Promise((r) => setTimeout(r, 30000));
  }
}

const proxy = await startProxy();
let stack;
let result = { ok: false };
try {
  stack = await up({ runId: runDir.split('/').pop(), runDir, repo });
  const { accessToken } = await getBearer({ api: stack.apiUrl });
  const keyPrefix = randomPrefix();
  const s = await seed({ api: stack.apiUrl, token: accessToken, keyPrefix, markdown: readFileSync(mdFile, 'utf8') });
  const clone = `${homedir()}/proving-ground/clone/smoke`;
  cleanClone({ clonePath: clone, poolRepo, sha, runDir, key: card.key });
  mkconfig({ clone, key: card.key, projectId: s.projectId, keyPrefix, apiUrl: stack.apiUrl, runDir, bearer: accessToken });
  const env = { ...process.env, HTTPS_PROXY: proxy.url, HTTP_PROXY: proxy.url, ALL_PROXY: proxy.url, NO_PROXY: 'localhost,127.0.0.1' };
  const loop = (...a) => spawnSync('node', ['.harness/skills/autoloop/scripts/autoloop.mjs', ...a], { cwd: clone, env, stdio: 'inherit' });
  const trial = loop('start', '1', '--target', `bench/${card.key}`);
  await waitForDelivery({ api: stack.apiUrl, token: accessToken, projectId: s.projectId, timeoutMs: 60 * 60 * 1000 });
  loop('stop', '--reason', 'smoke run finished');
  const graded = grade({ runDir: `${runDir}`, card });
  result = { ok: proxy.forbidden().length === 0, trialStatus: trial.status, graded, forbiddenHosts: proxy.forbidden(), hostsSeen: [...new Set(proxy.seen)] };
} finally {
  proxy.stop();
  if (stack) result.teardown = down({ runDir, repo });
}
console.log(JSON.stringify(result, null, 2));
process.exit(result.ok ? 0 : 1);
