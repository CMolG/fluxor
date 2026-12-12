#!/usr/bin/env node
// context-board: a read-only view of the backlog for a Codex worker, through the app-server's own authenticated
// MCP client without an AI turn. Board operations are read-only. --snapshot and --out write local evidence.
//
//   context-board index                      compact families -> suffixes of every operation `discover` lists
//   context-board search <intent...>         the operations whose key or summary match every word
//   context-board schema <operation>         one operation's exact schema, from `discover` scoped with that filter
//   context-board card <KEY> plan|review|changes|full [cursor] [--out <file>] [--snapshot]
//   context-board ready [KEY]                ready true|false|null + state; KEY defaults to $AUTOLOOP_CARD
//   context-board next                       the backlog's next card (cards.next, read-only)
//   context-board skills                     {skills:[name, manifest path, enabled]}
//
// Options: --cwd <dir> (default: the current directory), --timeout <ms> (default 20000).
// Exit: 0 answered, 2 usage, 3 `ready` could not be decided (indeterminate), 1 any other failure.
import { handoffQuery } from './lib/handoff-board.mjs';
import {
  BoardError, DEFAULT_TIMEOUT_MS, changesView, fullToFile, fullView, getCard, indexOf, openBoard, planView, readiness, reviewView, schemaOf, searchOf, snapshotFile,
} from './lib/context-board.mjs';

const VIEWS = { plan: planView, review: reviewView, changes: changesView, full: fullView };
const FLAGS = new Set(['--snapshot']);

function parse(argv) {
  const rest = [];
  const opts = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--cwd' || a === '--timeout' || a === '--out') opts[a.slice(2)] = argv[++i];
    else if (FLAGS.has(a)) opts[a.slice(2)] = true;
    else rest.push(a);
  }
  return { rest, opts };
}

const usage = (message) => {
  throw new BoardError(message, { code: 'usage' });
};

export async function run(argv, { open, env = process.env, out = (s) => process.stdout.write(`${s}\n`) } = {}) {
  const { rest, opts } = parse(argv);
  const [command, ...args] = rest;
  const cwd = opts.cwd ?? process.cwd();
  const timeoutMs = Number(opts.timeout ?? DEFAULT_TIMEOUT_MS);
  if (!command) usage('command required: index | search | schema | card | ready | next | skills');
  const need = (n, what) => args.length < n && usage(`${command} needs ${what}`);
  if (command === 'search') need(1, 'an intent');
  if (command === 'schema') need(1, 'an operation');
  if (command === 'ready' && !args[0] && !env.AUTOLOOP_CARD) usage('ready needs a key (or AUTOLOOP_CARD)');
  if (command === 'card') {
    need(2, '<KEY> plan|review|changes|full');
    if (!VIEWS[args[1]]) usage(`unknown view ${args[1]}: plan | review | changes | full`);
  }
  if (!['index', 'search', 'schema', 'card', 'ready', 'handoff', 'next', 'skills'].includes(command)) usage(`unknown command ${command}`);

  const { board, close } = await openBoard({ cwd, timeoutMs, env, ...(open ? { open } : {}) });
  try {
    let result;
    let code = 0;
    if (command === 'index') result = indexOf(await board.discover());
    else if (command === 'search') result = searchOf(await board.discover(), args.join(' '));
    else if (command === 'schema') result = schemaOf(await board.discover(args[0]), args[0]);
    else if (command === 'skills') result = { skills: await board.skills() };
    else if (command === 'next') result = await board.query('cards.next', {});
    else if (command === 'handoff') result = await board.query('cards.search', handoffQuery((args[0] ?? env.AUTOLOOP_CARDS ?? '').split(',')));
    else if (command === 'ready') {
      result = await readiness(board, args[0] ?? env.AUTOLOOP_CARD);
      if (result.ready === null) code = 3;
    } else {
      const card = await getCard(board, args[0]);
      if (args[1] === 'full' && opts.out) result = fullToFile(card, opts.out, cwd);
      else if (args[1] === 'changes') result = changesView(card, args[2], { snapshot: opts.snapshot ? snapshotFile(card, cwd, env) : null });
      else result = VIEWS[args[1]](card, args[2]);
    }
    out(JSON.stringify(result));
    return code;
  } finally {
    close();
  }
}

if (import.meta.url === new URL(process.argv[1], 'file://').href || process.argv[1]?.endsWith('context-board.mjs')) {
  run(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (error) => {
      process.stderr.write(`context-board: ${error.message}\n`);
      process.exit(error instanceof BoardError && error.code === 'usage' ? 2 : error.code === 'denied' ? 2 : 1);
    },
  );
}
