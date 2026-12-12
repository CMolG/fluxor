// The harness overrides of one trial's clone: local API, bench worktrees, no remote switch, no production MCP.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname } from 'node:path';
import { goldenDenyRules } from './golden-lib.mjs';

const read = (p) => JSON.parse(readFileSync(p, 'utf8'));
const write = (p, o) => {
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, `${JSON.stringify(o, null, 2)}\n`);
};

/** Pure: backlog.json overrides. */
export function backlogOverrides(backlog, { projectId, keyPrefix, apiUrl }) {
  return { ...backlog, apiUrl, project: { id: projectId, name: 'Benchmark' }, keyPrefix, legacyKeyPrefixes: [], machineName: 'BENCH', sprints: false };
}

/** Pure: autoloop.json overrides. `slots` comes from the run manifest. */
export function autoloopOverrides(cfg, { key, runDir, slots = 2, mcpConfigPath }) {
  const out = { ...cfg, slots, maxSlots: slots, target: `bench/${key}`, remote: 'origin', baseBranch: 'main', worktreeRoot: `${runDir}/wt`, worktreePrefix: 'bench-', machineName: 'BENCH', portOffsetStep: 1000, env: { ...cfg.env } };
  for (const k of ['liaison', 'remoteSwitch', 'preflight']) delete out[k];
  delete out.env.TURBO_CACHE_DIR;
  const args = [...(cfg.claude?.args ?? [])];
  if (!args.includes('--strict-mcp-config')) args.push('--strict-mcp-config', '--mcp-config', mcpConfigPath);
  out.claude = { ...cfg.claude, args };
  return out;
}

/** The only MCP a trial session loads: the local Officium, with its bearer. */
export const mcpConfig = (apiUrl, bearer) => ({ mcpServers: { officium: { type: 'http', url: `${apiUrl}/officium/mcp`, headers: { Authorization: `Bearer ${bearer}` } } } });

export function mkconfig({ clone, key, projectId, keyPrefix, apiUrl, runDir, bearer, slots, home = homedir() }) {
  const mcpConfigPath = `${runDir}/mcp.json`;
  write(mcpConfigPath, mcpConfig(apiUrl, bearer));
  const bp = `${clone}/.harness/config/backlog.json`;
  write(bp, backlogOverrides(read(bp), { projectId, keyPrefix, apiUrl }));
  const ap = `${clone}/.harness/config/autoloop.json`;
  write(ap, autoloopOverrides(read(ap), { key, runDir, slots, mcpConfigPath }));
  // A declined project: fluxor-sync pull is a no-op, so it cannot write the production config back.
  write(`${clone}/.harness/fluxor.json`, { declined: true });
  // No arm reads the golden set or its held-out store (JAVA-1834).
  const sp = `${clone}/.claude/settings.local.json`;
  const settings = existsSync(sp) ? read(sp) : {};
  write(sp, { ...settings, permissions: { ...settings.permissions, deny: [...new Set([...(settings.permissions?.deny ?? []), ...goldenDenyRules(home)])] } });
  return { apiUrl, target: `bench/${key}`, worktreeRoot: `${runDir}/wt`, mcpConfigPath };
}
