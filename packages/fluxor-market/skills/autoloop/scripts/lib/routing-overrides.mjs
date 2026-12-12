// Local overrides of a routing lockfile on this machine. A canonical lockfile is never copied per user: when the
// tracker routes a run to a model this machine cannot run (its provider is not launchable here, or no key for it), the
// machine asks its tracker once for the overrides of that lockfile given what it can run, caches them keyed by
// (the lockfile's matrix hash, this inventory's hash), and recomputes only when either changes.
//
// What the machine can run (its inventory): the providers it launches (`launchableProviders`), the providers whose
// key is present in the environment (by name only, never a value), and the models of local runtimes that answer
// (Ollama, LM Studio, vLLM), with their speed measured on this hardware when `measure` is on. Pure but for the
// injected `fetchImpl`, `readJson`, `writeJson` and `runLiaison`.
import { createHash } from 'node:crypto';

/** Environment variables whose presence says a provider's key is configured (the name only is read). */
export const PROVIDER_KEYS = { OPENAI_API_KEY: 'codex', ANTHROPIC_API_KEY: 'claude-code' };

/** Local runtimes and where each lists its models. */
export const RUNTIMES = [
  { runtime: 'ollama', url: 'http://127.0.0.1:11434/api/tags', models: (b) => (b?.models ?? []).map((m) => m.name) },
  { runtime: 'lmstudio', url: 'http://127.0.0.1:1234/v1/models', models: (b) => (b?.data ?? []).map((m) => m.id) },
  { runtime: 'vllm', url: 'http://127.0.0.1:8000/v1/models', models: (b) => (b?.data ?? []).map((m) => m.id) },
];

const MODEL_ID = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/;

/** Ollama's own speed on this machine: one short generation, output tokens over the time it took. */
async function measureOllama(fetchImpl, model) {
  const res = await fetchImpl('http://127.0.0.1:11434/api/generate', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ model, prompt: 'Reply with OK.', stream: false, options: { num_predict: 32 } }),
    signal: AbortSignal.timeout(60_000),
  });
  const b = await res.json();
  const tps = b.eval_count && b.eval_duration ? b.eval_count / (b.eval_duration / 1e9) : null;
  const ttftMs = b.prompt_eval_duration ? b.prompt_eval_duration / 1e6 + (b.load_duration ?? 0) / 1e6 : null;
  return { tps, ttftMs };
}

/** What this machine can run. Local models carry no quality of their own here: the tracker asks the registry. */
export async function discover({ config = {}, env = {}, fetchImpl = fetch, measure = false } = {}) {
  const providers = new Set(config.launchableProviders ?? ['claude-code']);
  for (const [name, provider] of Object.entries(PROVIDER_KEYS)) if (env[name]) providers.add(provider);
  const local = [];
  for (const { runtime, url, models } of RUNTIMES) {
    let ids = [];
    try {
      const res = await fetchImpl(url, { signal: AbortSignal.timeout(2_000) });
      if (res.ok) ids = models(await res.json()).filter((id) => typeof id === 'string' && MODEL_ID.test(id));
    } catch {
      continue; // not running here
    }
    for (const id of ids) {
      let speed = { tps: 20, ttftMs: 1_000 };
      if (measure && runtime === 'ollama') {
        try {
          const m = await measureOllama(fetchImpl, id);
          if (m.tps > 0) speed = { tps: m.tps, ttftMs: m.ttftMs ?? speed.ttftMs };
        } catch {
          /* unmeasured: the conservative default */
        }
      }
      local.push({ id, runtime, qCode: 0.5, qTool: 0.5, qReason: 0.5, ...speed, strictJson: false, tools: true, maxContext: 32_000, promptCaching: false });
    }
  }
  return { providers: [...providers].sort(), local: local.sort((a, b) => a.id.localeCompare(b.id)) };
}

/** The inventory's own hash: providers, and each local model with its speed rounded (noise is not a change). */
export function inventoryHash(inventory) {
  const canonical = JSON.stringify({
    providers: [...inventory.providers].sort(),
    local: inventory.local.map((m) => [m.id, m.runtime, Math.round(m.tps), Math.round(m.ttftMs / 50) * 50]).sort(),
  });
  return `sha256:${createHash('sha256').update(canonical).digest('hex')}`;
}

/** Whether this machine runs `run` as routed: its provider launches here, or its key is configured. */
export const runsHere = (run, inventory) => inventory.providers.includes(run.provider ?? 'claude-code');

/**
 * The run this machine starts: the routed run when it runs here, else the override the cached manifest names (asked
 * of the tracker when the cache does not hold this (matrix, inventory) pair). The run says `override: true` and keeps
 * the lockfile's target in `routing`, so its trace never counts toward the canonical profile's SLA.
 */
export async function applyOverrides(run, { inventory, cache, saveCache, fetchOverrides }) {
  if (!run?.routing || runsHere(run, inventory)) return run;
  const key = { matrixHash: run.routing.matrixHash, inventoryHash: inventoryHash(inventory) };
  let manifest = cache && cache.matrixHash === key.matrixHash && cache.inventoryHash === key.inventoryHash ? cache.overrides : null;
  if (!manifest) {
    manifest = await fetchOverrides(inventory);
    if (manifest) saveCache({ ...key, overrides: manifest });
  }
  const cell = manifest?.cells?.[run.routing.cell];
  if (!cell?.executed) return { ...run, override: true, blocked: cell?.blockedBecause ?? 'no override for this cell' };
  const provider = cell.executed === run.routing.targetModel ? run.provider : providerOf(cell.executed, inventory);
  return { ...run, model: cell.executed, ...(provider ? { provider } : {}), override: true, ...(cell.degradedQuality ? { degradedQuality: true } : {}) };
}

/**
 * The supervisor's step: a picked run the tracker routed, overridden for this machine when it cannot run it here,
 * with the manifest cached in `<stateDir>/routing-overrides.json`. `routingOverrides.command` is run with
 * AUTOLOOP_INVENTORY (the inventory as JSON) and prints the overrides JSON. A blocked cell leaves no run.
 */
export async function overrideForMachine(ctx, deps, run) {
  const command = ctx.config.routingOverrides?.command;
  if (!run?.routing || !command) return run;
  const inventory = await (deps.discoverInventory ?? discover)({ config: ctx.config, env: process.env, measure: ctx.config.routingOverrides?.measure === true });
  const file = ctx.fs(`${ctx.stateDir}/routing-overrides.json`);
  const out = await applyOverrides(run, {
    inventory,
    cache: deps.readJson?.(file) ?? null,
    saveCache: (c) => deps.writeJson?.(file, c),
    fetchOverrides: async (inv) => {
      const r = await deps.runLiaison(command, { AUTOLOOP_INVENTORY: JSON.stringify(inv) });
      try {
        return JSON.parse(String(r?.stdout ?? '').trim().split(/\r?\n/).pop());
      } catch {
        return null;
      }
    },
  });
  if (out.blocked) {
    deps.log?.(`routing: ${run.routing.cell} cannot run on this machine: ${out.blocked}`);
    return null;
  }
  return out;
}

/** A local model runs on the `local` provider; anything else keeps the provider the manifest implies. */
function providerOf(model, inventory) {
  return inventory.local.some((m) => m.id === model) ? 'local' : null;
}
