#!/usr/bin/env bash
# preTool (every tool) -- refuses an agent's move of a `refactor` Officium card to review while the
# card's commits change a test that existed before the card.
#
# The `refactor` category's contract says the existing tests are the proof that behavior stayed
# identical, so none of them is modified, deleted or renamed. Officium's server cannot check it,
# because it has no git; this hook can, on the machine that has the code. It acts only on
# `cards.move` to `review` or `cards.setCheckpoint` `completed` through `mcp__<mcpServer>__query` (the server name from
# <harness>/config/backlog.json, default officium); every other call leaves at once, on bash
# builtins.
#
# The card comes from the call's params (`cardKey`, `key` or `cardId`). The category and the key
# come from the session's transcript, which `<harness>/skills/backlog/scripts/refactor_tests.py
# check` reads: the last Officium answer about the card that carries a category. With a changed
# test left, exit 2 with each file and the fix on stderr. Nothing leaves the machine.
#
# It fails open: no project, no config, no script, no python, no card, or an answer it cannot read,
# and the move goes through without a word. A guardrail that breaks must not block the board.

IFS= read -r -d '' payload

# get <field> <var>: the first `"field": "..."` string in the payload into <var>, still escaped.
get() {
  local re="\"$1\"[[:space:]]*:[[:space:]]*\"(([^\"\\\\]|\\\\.)*)\""
  if [[ $payload =~ $re ]]; then printf -v "$2" '%s' "${BASH_REMATCH[1]}"; else printf -v "$2" ''; fi
}

get tool_name tool
case "$tool" in mcp__*__query) ;; *) exit 0 ;; esac
get operation operation
# A card reaches review by `cards.move` to review or, in an epic sweep (which never calls
# `cards.move`), by `cards.setCheckpoint` with state completed.
case "$operation" in
  cards.move) get status status; [ "$status" = "review" ] || exit 0 ;;
  cards.setCheckpoint) get state state; [ "$state" = "completed" ] || exit 0 ;;
  *) exit 0 ;;
esac

get cwd cwd
cwd="${cwd//\\\\//}"   # a Windows path comes JSON-escaped: C:\\Users -> C:/Users
root="${CLAUDE_PROJECT_DIR:-}"
[ -n "$root" ] || root="$(git -C "${cwd:-.}" rev-parse --show-toplevel 2>/dev/null)"
[ -n "$root" ] && [ -d "$root" ] || exit 0
harness="${HARNESS_DIR:-.harness}"
case "$harness" in /*|[A-Za-z]:*) ;; *) harness="$root/$harness" ;; esac
config="$harness/config/backlog.json"
script="$harness/skills/backlog/scripts/refactor_tests.py"
[ -r "$config" ] && [ -r "$script" ] || exit 0

server=officium
re='"mcpServer"[[:space:]]*:[[:space:]]*"([A-Za-z0-9_.-]+)"'
[[ $(<"$config") =~ $re ]] && server="${BASH_REMATCH[1]}"
[ "$tool" = "mcp__${server}__query" ] || exit 0

card=""
for field in cardKey key cardId; do
  get "$field" card
  [[ $card =~ ^([A-Z][A-Z0-9]*-[0-9]+|[0-9A-Fa-f-]{8,64})$ ]] && break
  card=""
done
[ -n "$card" ] || exit 0
get transcript_path transcript
transcript="${transcript//\\\\//}"
[ -n "$transcript" ] && [ -r "$transcript" ] || exit 0

# python3 first; on Windows it is often the Store's placeholder, which fails, so then python.
py=""
for candidate in python3 python; do
  if "$candidate" -c pass >/dev/null 2>&1; then py="$candidate"; break; fi
done
[ -n "$py" ] || exit 0

message="$(cd "$root" && CLAUDE_PROJECT_DIR="$root" "$py" "$script" check --card "$card" --transcript "$transcript" --hook 2>/dev/null)"
[ $? -eq 2 ] || exit 0
printf '%s\n' "$message" >&2
exit 2
