#!/usr/bin/env node
// Which capabilities this machine can run right now (JAVA-1839). The heartbeat hook reads the file
// this writes and sends the ids on every beat, so Officium's capability filter can tell a card's
// agent which approaches are ready here.
//
//   capability-readiness.mjs set <id> [<id>...]   replace the list
//   capability-readiness.mjs show                 print it, one id per line
//   capability-readiness.mjs clear                forget it: beats stop naming capabilities
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const ID = /^[A-Za-z0-9._-]{1,100}$/;

export function readyFile(env = process.env) {
  const root = env.XDG_RUNTIME_DIR || join(env.HOME || homedir(), '.cache');
  return join(root, 'officium', 'heartbeat', 'capabilities.ready');
}

export function run(args, env = process.env) {
  const [command, ...ids] = args;
  const file = readyFile(env);
  if (command === 'show') return existsSync(file) ? readFileSync(file, 'utf8') : '';
  if (command === 'clear') {
    rmSync(file, { force: true });
    return '';
  }
  if (command === 'set') {
    const bad = ids.find((id) => !ID.test(id));
    if (bad) throw new Error(`"${bad}" is not a capability id: letters, digits, dot, dash and underscore only`);
    mkdirSync(join(file, '..'), { recursive: true, mode: 0o700 });
    writeFileSync(file, ids.map((id) => `${id}\n`).join(''), { mode: 0o600 });
    return '';
  }
  throw new Error('usage: capability-readiness.mjs set <id>... | show | clear');
}

if (import.meta.url === `file://${process.argv[1]}`) {
  try {
    process.stdout.write(run(process.argv.slice(2)));
  } catch (error) {
    console.error(error.message);
    process.exit(1);
  }
}
