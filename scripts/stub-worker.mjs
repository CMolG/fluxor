#!/usr/bin/env node
// What one stub session does (JAVA-2150): the work of a loop slot with no model, so the smoke proves
// the loop's plumbing (claim, branch, publish, review, integrate, done) against Officium Local.
// stub-agent.mjs runs it as the session's worker (STUB_AGENT_WORKER) in the slot's worktree.
//
//   a Review card some other machine authored  -> claim, integrate, approve, done
//   else a To do card                          -> claim, build, move to Review, publish, done
//   else                                       -> idle
//
// The board is Officium Local's REST API, from .harness/config/backlog.json (apiUrl, project.id).
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';

const CLI = ['.harness/skills/autoloop/scripts/autoloop.mjs'];
const machine = process.env.AUTOLOOP_MACHINE ?? 'stub-machine';
const backlog = JSON.parse(readFileSync('.harness/config/backlog.json', 'utf8'));
const base = `${backlog.apiUrl}/officium/v1/projects/${backlog.project.id}`;
const headers = {
  'Content-Type': 'application/json',
  ...(process.env.OFFICIUM_LOCAL_TOKEN ? { Authorization: `Bearer ${process.env.OFFICIUM_LOCAL_TOKEN}` } : {}),
};

const log = (m) => console.log(`[stub-worker ${machine}] ${m}`);
const run = (cmd, args) => spawnSync(cmd, args, { encoding: 'utf8' });
const loop = (...args) => run('node', [...CLI, ...args]);
const git = (...args) => run('git', args);

async function api(method, path, body) {
  const res = await fetch(`${base}${path}`, { method, headers, body: body ? JSON.stringify(body) : undefined });
  if (!res.ok) throw new Error(`${method} ${path} -> ${res.status} ${await res.text()}`);
  return res.json();
}
const cards = async (status) => (await api('GET', '/cards')).items.filter((c) => c.status === status);
const move = (card, status, extra = {}) =>
  api('POST', `/cards/${card.id}/move`, { expectedVersion: card.version, status, position: 0, ...extra });

/** The machine that authored wt/<key>: the stub's commit message names it. */
function author(key) {
  git('fetch', '-q', 'origin', `wt/${key}`);
  return /machine: (\S+)/.exec(git('log', '-1', '--format=%B', `origin/wt/${key}`).stdout)?.[1];
}

async function review() {
  for (const card of await cards('review')) {
    const by = author(card.key);
    if (!by || by === machine) continue;
    if (loop('claim', card.key).status !== 0) continue;
    log(`reviewing ${card.key}, built by ${by}`);
    for (const step of ['merge', 'push']) {
      const r = loop('integrate', card.key, step);
      if (r.status !== 0) throw new Error(`integrate ${card.key} ${step}: ${r.stdout}${r.stderr}`);
    }
    await move(card, 'deploy', {
      qualityScorecard: { architecture: 'clean', clean_code: 'clean', testing_rigor: 'clean', runtime_guardrails: 'clean', role: card.eligibleRoles?.[0] ?? 'code-reviewer' },
    });
    return true;
  }
  return false;
}

async function author_() {
  for (const card of await cards('todo')) {
    if (loop('claim', card.key).status !== 0) continue;
    log(`building ${card.key}`);
    const begun = loop('begin', card.key);
    if (begun.status !== 0) throw new Error(`begin ${card.key}: ${begun.stdout}${begun.stderr}`);
    writeFileSync(`${card.key}.txt`, `${card.title}\n`);
    git('add', `${card.key}.txt`);
    git('-c', 'user.name=stub', '-c', 'user.email=stub@example.invalid', 'commit', '-qm', `feat: ${card.title} (${card.key})\n\nmachine: ${machine}`);
    const doing = await move(card, 'doing');
    await move(doing, 'review');
    const pub = loop('publish', card.key);
    if (pub.status !== 0) throw new Error(`publish ${card.key}: ${pub.stdout}${pub.stderr}`);
    return true;
  }
  return false;
}

try {
  if (await review()) loop('done');
  else if (await author_()) loop('done');
  else loop('idle', '--reason', 'stub worker: no card to author or review');
} catch (e) {
  console.error(`[stub-worker ${machine}] ${e.message}`);
  process.exitCode = 1;
}
