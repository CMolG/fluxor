#!/usr/bin/env bash
# preTool (every tool) -- the pre-review integration gate (JAVA-2605): an agent's move of an Officium card into
# Review, by `cards.move {status: review}` or `cards.setCheckpoint {state: completed}`, first merges the checkpoint
# commit with the freshly fetched control branch and runs the project's checks on the merged tree. A conflict or a
# red check is refused (exit 2) with the files and the output, so the same session fixes it and the card keeps its
# state. The work is the backlog skill's officium-integration-gate.mjs; this script only decides, on bash builtins,
# whether the call is one of those two, so every other tool call leaves at once.
#
# It fails open: no node, no project, or anything it cannot read, and the call goes through.

IFS= read -r -d '' payload

case "$payload" in
  *cards.move*|*cards_move*|*cards.setCheckpoint*|*cards_setCheckpoint*) ;;
  *) exit 0 ;;
esac
review='"status"[[:space:]]*:[[:space:]]*"review"'
completed='"state"[[:space:]]*:[[:space:]]*"completed"'
[[ $payload =~ $review ]] || [[ $payload =~ $completed ]] || exit 0
command -v node >/dev/null 2>&1 || exit 0

gate="$(dirname "${BASH_SOURCE[0]}")/../skills/backlog/scripts/officium-integration-gate.mjs"
[ -r "$gate" ] || exit 0
printf '%s' "$payload" | node "$gate"
code=$?
[ "$code" -eq 2 ] && exit 2
exit 0
