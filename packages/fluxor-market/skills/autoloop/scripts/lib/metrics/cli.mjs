// `autoloop.mjs metrics`: the loop's comparative metrics, per run cell (model/effort) and construction mode (an epic's
// sweep or a card built alone), read from the slots' transcripts on this machine. Costs are Claude Code's list-price
// estimate. Compare rows of the same cell and period only. Every tracker fact comes from the metrics adapter.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { aggregate } from './aggregate.mjs';
import { extract } from './extract.mjs';
import { loopFolders } from './folders.mjs';
import { render } from './render.mjs';

export const USAGE = `autoloop.mjs metrics [--from yyyy-mm-dd] [--to yyyy-mm-dd] [--transcripts <dir>]... [--json] [--help]

  --transcripts  a folder of session transcripts (*.jsonl); default: the slots' folders under ~/.claude/projects,
                 named from the config's worktreeRoot and worktreePrefix
  --json         the report as JSON instead of tables`;

const skillsDir = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..');

export function readRecords(dirs, adapter, from = null) {
  const since = from ? Date.parse(from) - 86_400_000 : 0;
  return dirs.flatMap((dir) => readdirSync(dir).filter((name) => name.endsWith('.jsonl')).map((name) => join(dir, name))
    .filter((file) => statSync(file).mtimeMs >= since)
    .map((file) => extract(readFileSync(file, 'utf8'), file, adapter))).filter(Boolean);
}

/** The adapter's path: the config's `metrics.adapter` (from the project root), else the backlog skill's, by provider. */
export function adapterPath({ config, root, provider }) {
  if (config.metrics?.adapter) return resolve(root, config.metrics.adapter);
  return join(skillsDir, 'backlog', 'scripts', `${provider}-metrics.mjs`);
}

export function parseArgs(argv) {
  const parsed = { dirs: [], from: null, to: null, help: false };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--from') parsed.from = argv[(i += 1)];
    else if (argv[i] === '--to') parsed.to = argv[(i += 1)];
    else if (argv[i] === '--transcripts') parsed.dirs.push(argv[(i += 1)]);
    else if (argv[i] === '--help' || argv[i] === '-h') parsed.help = true;
    else throw new Error(`Unknown argument: ${argv[i]}`);
  }
  return parsed;
}

/** Runs the command and returns the exit code. `provider` is the backlog's, from its config. */
export async function run({ argv, json, config, root, provider, log = console.log, err = console.error }) {
  let args;
  try {
    args = parseArgs(argv);
  } catch (error) {
    err(`${error.message}\n${USAGE}`);
    return 2;
  }
  if (args.help) {
    log(USAGE);
    return 0;
  }
  const path = adapterPath({ config, root, provider });
  if (!existsSync(path)) {
    err(`No metrics adapter at ${path}: set "metrics": {"adapter": "<path>"} in the autoloop config (references/writing-an-adapter.md in the backlog skill says what it exports).`);
    return 2;
  }
  const adapter = await import(pathToFileURL(path).href);
  const report = aggregate(readRecords(args.dirs.length ? args.dirs : loopFolders(config), adapter, args.from), args);
  log(json ? JSON.stringify(report, null, 2) : render(report));
  return 0;
}
