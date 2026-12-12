#!/usr/bin/env bash
# PostToolUse: the Officium session report, mid-run (JAVA-2157), so a spend cap sees the spend before the Stop,
# and at every completed checkpoint (JAVA-2603), so a session's usage survives it dying before its Stop.
#
# Runs the same reader as officium-usage (officium-usage.mjs, in ../skills/backlog/scripts), which posts the whole
# session, numbered; the server keeps the highest number, so a repeat is idempotent and a late one is stale.
# Builtins only until it is sure node must start: a `cards.setCheckpoint` call completing a checkpoint, or the
# heartbeat's last answer having written `<session>.report` (a cap is in force for a card this session lit; no
# such file means no cap, so nothing starts). The cap's reports run at most once per OFFICIUM_USAGE_INTERVAL
# (60 s) per session. Never blocks a tool: whatever happens, it exits 0.

IFS= read -r -d '' payload
session=""
[[ $payload =~ \"session_id\"[[:space:]]*:[[:space:]]*\"([^\"]*)\" ]] && session="${BASH_REMATCH[1]//[^A-Za-z0-9_-]/}"
state="${XDG_RUNTIME_DIR:-$HOME/.cache}/officium/heartbeat"
# A completed checkpoint is reported at once, cap or no cap: the session's report is sequenced and cumulative,
# so a later one always supersedes it, and a session that dies after its checkpoint still leaves its usage.
checkpoint=""
if [[ $payload =~ cards[._]setCheckpoint ]] && [[ $payload =~ \"state\"[[:space:]]*:[[:space:]]*\"completed\" ]]; then
  checkpoint=1
fi
[ -n "$checkpoint" ] || [ -e "$state/${session:-none}.report" ] || exit 0

if [ -z "$checkpoint" ]; then
  interval="${OFFICIUM_USAGE_INTERVAL:-60}"
  slot=$(( $(date +%s) / interval ))
  mark="$state/${session:-none}.$slot.usage"
  set -C
  { : >"$mark"; } 2>/dev/null || exit 0
  set +C
  for f in "$state/${session:-none}".*.usage; do [ "$f" = "$mark" ] || rm -f "$f"; done
fi

token="${OFFICIUM_HEARTBEAT_TOKEN:-}"
token_file="${OFFICIUM_HEARTBEAT_TOKEN_FILE:-$HOME/.config/officium/heartbeat-token}"
[ -n "$token" ] || { [ -r "$token_file" ] && read -r token <"$token_file"; }
token="${token//[[:space:]]/}"
[ -n "$token" ] || exit 0
command -v node >/dev/null 2>&1 || exit 0

machine="${OFFICIUM_MACHINE:-${COMPUTERNAME:-$(hostname 2>/dev/null)}}"
# The reader finds its session in the payload's transcript like the Stop hook: same stdin.
printf '%s' "$payload" | OFFICIUM_USAGE_TOKEN="$token" OFFICIUM_MACHINE="$machine" \
  node "$(dirname "${BASH_SOURCE[0]}")/../skills/backlog/scripts/officium-usage.mjs" >/dev/null 2>&1
exit 0
