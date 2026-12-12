// The final-reply poster's side of the supervisor. A provider whose launcher carries
// `postsFinalReply: true` leaves its role's final reply in a file instead of posting it itself; the project's
// `finalReply.command` posts it as the card's one comment and makes the card's move. The skill stays tracker-agnostic:
// the command is the project's (the backlog skill's `officium-final-reply.mjs` on Officium), and its contract is
//   <command> --count <KEY>                                   -> {"comments": n}
//   <command> <KEY> <reply> <stream> <exit> <killed 0|1> <n>  -> {"outcome": word, ...}
// Pure but for `deps.runLiaison`; the supervisor calls these three and no more.

import { quote } from './shell-quote.mjs';

const KEY = /^[A-Za-z][A-Za-z0-9]*-\d+(@review)?$/; // an epic's in-flight review is a unit too
const json = (stdout) => {
  try {
    return JSON.parse(String(stdout ?? '').trim().split(/\r?\n/).pop());
  } catch {
    return null;
  }
};

/** The refusal for a flagged provider with no command, else null. */
export const needsPoster = (deps, config, provider) =>
  deps.postsFinalReply?.(provider) && !config.finalReply?.command
    ? `provider ${provider} posts its final reply and finalReply.command is not set`
    : null;

/**
 * Before a flagged launch: `{track}` (the card and its comment count, kept on the slot), `{}` when the launch is not
 * flagged or no card is known, or `{skip}` when the count failed: this poll launches nothing, the next one asks again.
 */
export async function beforeLaunch(deps, config, slot, env, provider) {
  if (!deps.postsFinalReply?.(provider)) return {};
  const card = slot.card ?? env.AUTOLOOP_CARD;
  if (!KEY.test(card ?? '')) return {};
  const out = await deps.runLiaison(`${config.finalReply.command} --count ${card}`, env);
  const comments = json(out?.stdout)?.comments;
  if (!Number.isInteger(comments)) return { skip: `slot ${slot.n}: comment count for ${card} failed (${out?.error ?? 'bad output'}); launch skipped` };
  return { track: { card, comments } };
}

/** Once the run ended: posts its reply. Returns the log line, or null when the launcher has no ended run to report. */
export async function afterRun(deps, config, slot, env) {
  const track = slot.finalReply;
  const provider = slot.run?.provider;
  if (!track || !slot.id || !deps.postsFinalReply?.(provider)) return null;
  const ended = deps.finalResult?.(slot.id, provider);
  if (!ended) return null;
  const args = [track.card, ended.replyFile, ended.streamFile, ended.exitCode ?? 1, ended.killed ? 1 : 0, track.comments].map(quote).join(' ');
  const out = await deps.runLiaison(`${config.finalReply.command} ${args}`, env);
  const outcome = json(out?.stdout)?.outcome;
  return `slot ${slot.n}: final reply ${outcome ?? `failed (${out?.error ?? 'bad output'})`}`;
}
