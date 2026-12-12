#!/usr/bin/env node
/**
 * Officium session report, the entry the `officium-usage` Stop hook (and its mid-run twin) runs
 * (card://JAVA-1736, from JAVA-245). Reads the session's own transcript (Claude Code JSONL, or a Codex rollout) from the
 * hook payload on stdin and posts the whole session to `POST /officium/v1/agent-sessions`: counts,
 * models, efforts and times, never a prompt, a reply or a tool's input or output. The same session is
 * reported at every Stop, numbered by the transcript lines read (`seq`), and the server keeps the highest
 * (JAVA-2603). `--transcript <path> --session <id>` reports a session that died before its Stop.
 *
 * Needs only Node 18+ and node: builtins. Never throws, never exits non-zero: a Stop hook that fails
 * must not keep the agent from stopping. The server is resolved like the summons: OFFICIUM_API_URL,
 * else `apiUrl` in the backlog config, else production.
 */
import { deliverUsage } from './officium-usage-delivery.mjs';
import { confirmedCard, delegatedUsage } from './officium-usage-context.mjs';
import { isMainModule } from './cli-entry.mjs';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { attendedFrom, kindFrom, parseLines, quotaFrom, seqOf, sessionReport } from './officium-usage-report.mjs';
import { codexEntries, isCodexRollout } from './officium-usage-codex.mjs';
import { officiumApi, readConfig, readToken } from './officium-summons.mjs';

export * from './officium-usage-report.mjs';
export { normalizePath, runsTests, testSpans } from './officium-usage-tests.mjs';

function readSubagents(transcriptPath) {
  const dir = transcriptPath.replace(/\.jsonl$/, '') + '/subagents';
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((name) => /^agent-.*\.jsonl$/.test(name))
    .map((name) => {
      const base = `${dir}/${name.replace(/\.jsonl$/, '')}`;
      let meta = null;
      try {
        meta = JSON.parse(readFileSync(`${base}.meta.json`, 'utf8'));
      } catch {
        // No meta: the track is still worth its tokens, under a generic name.
      }
      const text = readFileSync(`${base}.jsonl`, 'utf8');
      return { entries: parseLines(text), meta, text };
    });
}

/** The transcript's lines: a Codex rollout is read as the Claude Code lines the report takes (JAVA-2843). */
export function entriesOf(text, projectId = null) {
  const entries = parseLines(text);
  return isCodexRollout(entries) ? codexEntries(entries, { projectId }) : entries;
}

/**
 * Where the session's transcript is (JAVA-2603): the hook payload on stdin, or `--transcript <path> --session <id>`,
 * which is how the supervisor reports a session that died before its Stop, from the transcript it left.
 */
export function sessionFrom(argv, stdin) {
  const at = (flag) => (argv.indexOf(flag) >= 0 ? argv[argv.indexOf(flag) + 1] : undefined);
  const payload = at('--transcript') ? { transcript_path: at('--transcript'), session_id: at('--session') } : JSON.parse(stdin() || '{}');
  return { transcript: payload.transcript_path, session: String(payload.session_id ?? '').replace(/[^A-Za-z0-9_-]/g, '') };
}

/** The span a report covers, in ms, to pick the account's quota readings inside it. */
function spanOf(report) {
  const times = report.tracks.flatMap((track) => [Date.parse(track.startedAt), Date.parse(track.endedAt)]);
  return times.length > 0 ? { start: Math.min(...times), end: Math.max(...times) } : null;
}

export async function main(env = process.env, stdin = readFileSync(0, 'utf8'), argv = []) {
  const { transcript, session } = sessionFrom(argv, () => stdin);
  // The hooks resolve the token themselves; the supervisor's recovery run reads the machine's own (JAVA-2603).
  const token = env.OFFICIUM_USAGE_TOKEN || (argv.includes('--transcript') ? readToken(env) : null);
  if (!transcript || !session || !token || !existsSync(transcript)) return null;
  const config = readConfig(env);
  const text = readFileSync(transcript, 'utf8');
  const subagents = [...readSubagents(transcript), ...delegatedUsage(env, session)];
  const confirmed = confirmedCard(env);
  const report = sessionReport({
    main: entriesOf(text, config?.project?.id ?? null), confirmed,
    subagents,
    session,
    machine: env.OFFICIUM_MACHINE || null,
    project: config?.project?.id ?? null,
    attended: attendedFrom(env),
    kind: kindFrom(env),
    // JAVA-2603: the server keeps the highest number, so a slow mid-run report never replaces a later one.
    seq: seqOf(text, ...subagents.map((s) => s.text)) + Number(Boolean(confirmed)),
  });
  if (!report) return null;
  const span = spanOf(report);
  const quotaDir = env.OFFICIUM_QUOTA_DIR || `${env.XDG_RUNTIME_DIR || `${homedir()}/.cache`}/officium/quota`;
  report.quota = quotaFrom(quotaDir, session, span);
  return deliverUsage(env, officiumApi(env, config) + '/officium/v1/agent-sessions', token, config?.project?.id, report);
}

if (isMainModule(import.meta)) {
  const argv = process.argv.slice(2);
  const recovery = argv.includes('--transcript');
  main(process.env, recovery ? '' : readFileSync(0, 'utf8'), argv)
    .then(result => {
      if (recovery && !result) throw new Error('Missing session, transcript, credential or report.');
    })
    .catch(error => {
      // The Stop hook must stay nonblocking. A supervisor needs an observable failure.
      if (recovery) {
        console.log('Usage report failed: ' + (/^(Pending usage|Usage report) HTTP \d+$/.test(error.message) ? error.message : 'check credentials, session and connectivity'));
        process.exitCode = 1;
      }
    });
}
