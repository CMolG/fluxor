#!/usr/bin/env node
// A stand-in for `claude` that the autoloop supervisor can drive without a model (JAVA-2150): the
// smoke names it in `.harness/config/autoloop.json` (`claude.command`), so production code gains no
// test path. It answers the four calls the supervisor makes:
//   agents --json            the background sessions, as `claude agents --json` lists them
//   [flags] --bg -n NAME P   starts a session: prints `backgrounded · <id>` and runs the worker
//   stop ID | rm ID          ends / forgets a session
// The session's work is the command in STUB_AGENT_WORKER, run in the session's cwd with the slot's
// settings env (SLOT, MACHINE...) and the prompt in STUB_AGENT_PROMPT. When it exits the session
// reads `idle`. State lives in STUB_AGENT_DIR (default: the OS temp dir).
// stub-agent.mjs --worker ID is the detached process that does that; it is not for people.
import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const dir = () => process.env.STUB_AGENT_DIR || join(tmpdir(), 'stub-agent');
const file = () => join(dir(), 'agents.json');
const configDir = () => process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude');

const load = () => {
  try {
    return JSON.parse(readFileSync(file(), 'utf8'));
  } catch {
    return [];
  }
};
const save = (agents) => {
  mkdirSync(dir(), { recursive: true });
  writeFileSync(file(), JSON.stringify(agents));
};
const update = (id, patch) => save(load().map((a) => (a.id === id ? { ...a, ...patch } : a)));

/** Where the supervisor looks for a session's activity: the transcript of its cwd. */
const transcript = (agent) =>
  join(configDir(), 'projects', agent.cwd.replace(/[^A-Za-z0-9]/g, '-'), `${agent.sessionId}.jsonl`);

function touch(agent) {
  const path = transcript(agent);
  mkdirSync(join(path, '..'), { recursive: true });
  if (existsSync(path)) utimesSync(path, new Date(), new Date());
  else writeFileSync(path, '');
}

/** The settings file the supervisor passes with `--settings`: its `env` is the slot's variables. */
function settingsEnv(args) {
  const at = args.indexOf('--settings');
  try {
    return at >= 0 ? JSON.parse(readFileSync(args[at + 1], 'utf8')).env ?? {} : {};
  } catch {
    return {};
  }
}

export function start(args, cwd = process.cwd()) {
  const nameAt = args.indexOf('-n');
  const id = randomBytes(4).toString('hex');
  const agent = {
    id,
    kind: 'background',
    name: nameAt >= 0 ? args[nameAt + 1] : id,
    cwd,
    startedAt: Date.now(),
    status: 'busy',
    sessionId: `${id}-0000-4000-8000-000000000000`,
  };
  save([...load(), agent]);
  touch(agent);
  if (process.env.STUB_AGENT_HOLD) return `backgrounded · ${id}`; // a test runs the worker itself
  const log = openSync(join(dir(), `${id}.log`), 'a'); // what the worker prints: the one place to look when a slot does nothing
  const child = spawn(process.execPath, [fileURLToPath(import.meta.url), '--worker', id], {
    cwd,
    detached: true,
    stdio: ['ignore', log, log],
    env: { ...process.env, ...settingsEnv(args), STUB_AGENT_PROMPT: args.at(-1) },
    windowsHide: true,
  });
  child.unref();
  closeSync(log);
  return `backgrounded · ${id}`;
}

function worker(id) {
  const agent = load().find((a) => a.id === id);
  const command = process.env.STUB_AGENT_WORKER;
  if (!agent) return;
  const ran = command ? spawnSync(command, { cwd: agent.cwd, shell: true, stdio: 'inherit', env: process.env }) : { status: 0 };
  touch(agent);
  update(id, { status: 'idle', exitCode: ran.status });
}

const [verb, ...rest] = process.argv.slice(2);
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  if (verb === '--worker') worker(rest[0]);
  else if (verb === 'agents') console.log(JSON.stringify(load()));
  else if (verb === 'stop') update(rest[0], { status: 'idle' });
  else if (verb === 'rm') save(load().filter((a) => a.id !== rest[0]));
  else if (process.argv.includes('--bg')) console.log(start(process.argv.slice(2)));
  else {
    console.error(`stub-agent: unsupported call: ${process.argv.slice(2).join(' ')}`);
    process.exitCode = 2;
  }
}
