#!/usr/bin/env bash
# Stop: the Officium session report (card://JAVA-1736, from JAVA-245, officium-api.md section 8.4).
#
# Runs the backlog skill's officium-usage.mjs (../skills/backlog/scripts, found from this script), which
# reads this session's transcript and reports its tracks to Officium: the cards worked, and the model,
# effort and tokens of each stretch and each subagent. Counts, models and times only: never a prompt, a
# reply or a tool's input or output. Consenting to the hook is the opt-in. Token and machine as the
# officium-heartbeat hook (OFFICIUM_HEARTBEAT_TOKEN or ~/.config/officium/heartbeat-token; OFFICIUM_MACHINE,
# COMPUTERNAME, hostname), resolved here so node does not start for a session that cannot report.
# Synchronous on purpose: the last Stop of a session is the report that stands. It never blocks
# stopping: whatever happens, it exits 0.

token="${OFFICIUM_HEARTBEAT_TOKEN:-}"
token_file="${OFFICIUM_HEARTBEAT_TOKEN_FILE:-$HOME/.config/officium/heartbeat-token}"
[ -n "$token" ] || { [ -r "$token_file" ] && read -r token <"$token_file"; }
token="${token//[[:space:]]/}"
if [ -z "$token" ]; then
  # No token: say so once per session, with the same marker, in the same per-user 0700 folder, as the
  # heartbeat hook, so a day of unreported time and tokens is not silent (JAVA-584).
  IFS= read -r -d '' payload
  session=""
  [[ $payload =~ \"session_id\"[[:space:]]*:[[:space:]]*\"([^\"]*)\" ]] && session="${BASH_REMATCH[1]//[^A-Za-z0-9_-]/}"
  state="${XDG_RUNTIME_DIR:-$HOME/.cache}/officium/heartbeat"
  [ -d "$state" ] || (umask 077; mkdir -p "$state") 2>/dev/null || exit 0
  # JAVA-606: only a folder this user owns is trusted, and it is closed to everyone else.
  case "$OSTYPE" in msys*|cygwin*) ;; *) [ -O "$state" ] && chmod 700 "$state" 2>/dev/null || exit 0 ;; esac
  set -C
  if { : >"$state/${session:-none}.notoken"; } 2>/dev/null; then
    printf '%s\n' '{"systemMessage":"Officium session report has no token: the time and tokens of this session are not reported. Create one in Officium (Connect an agent) and save it to ~/.config/officium/heartbeat-token, or set OFFICIUM_HEARTBEAT_TOKEN."}'
  fi
  exit 0
fi
command -v node >/dev/null 2>&1 || exit 0

machine="${OFFICIUM_MACHINE:-${COMPUTERNAME:-$(hostname 2>/dev/null)}}"
OFFICIUM_USAGE_TOKEN="$token" OFFICIUM_MACHINE="$machine" \
  node "$(dirname "${BASH_SOURCE[0]}")/../skills/backlog/scripts/officium-usage.mjs" >/dev/null 2>&1
exit 0
