#!/usr/bin/env bash
# postTool (every tool) -- micro-sweeps (JAVA-2613): in a loop session launched with AUTOLOOP_MICRO_SWEEP, after a
# completed `cards.setCheckpoint`, the autoloop skill's micro-sweep.mjs reads the session's transcript and, once it
# built enough checkpoints or its context grew enough, writes the relaunch marker for the same run and answers
# {"continue": false}: the session stops at this checkpoint boundary and the supervisor restarts the sweep on its
# claim. This script only decides, on bash builtins, whether the call is that one, so every other call leaves at once.
#
# It fails open: no loop, no node, or anything it cannot read, and the session works on.

[ -n "$AUTOLOOP_MICRO_SWEEP" ] || exit 0
IFS= read -r -d '' payload

case "$payload" in
  *cards.setCheckpoint*|*cards_setCheckpoint*) ;;
  *) exit 0 ;;
esac
completed='"state"[[:space:]]*:[[:space:]]*"completed"'
[[ $payload =~ $completed ]] || exit 0
command -v node >/dev/null 2>&1 || exit 0

hook="$(dirname "${BASH_SOURCE[0]}")/../skills/autoloop/scripts/micro-sweep.mjs"
[ -r "$hook" ] || exit 0
printf '%s' "$payload" | node "$hook"
exit 0
