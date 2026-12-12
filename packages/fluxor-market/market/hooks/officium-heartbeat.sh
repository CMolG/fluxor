#!/usr/bin/env bash
# preTool (every tool) -- Officium heartbeat: keeps the card an agent works lit on Officium's board,
# at zero model tokens.
#
# A card stays lit only while something beats for it. Without this hook every beat is a
# `cards.reportStatus` the MODEL has to decide to send: a turn and its tokens each time, and never
# during a long command it cannot interrupt, so a healthy 8-minute test run looks like a dead
# session. So the harness beats instead:
#   - one status line from the tool call (a shell call's description, the file being edited...), at
#     most one per OFFICIUM_HEARTBEAT_INTERVAL seconds (default 10), however many tools run;
#   - a shell call also starts a ticker that re-beats "<description>, 3m12s" every
#     OFFICIUM_HEARTBEAT_TICK seconds (default 30) until officium-heartbeat-done stops it on the
#     call's postTool, and that gives up on its own after 11 minutes;
#   - a shell call that goes to the background returns at once, so its postTool records the task id
#     in the ticker's file instead, and the ticker keeps beating while the agent waits, for up to
#     OFFICIUM_HEARTBEAT_BG_MAX seconds (default 7200). officium-heartbeat-done-prompt stops it when
#     the task's notification arrives, and officium-heartbeat-done-stop when a turn ends with the
#     task no longer running;
#   - a ticker also stops on its own, within one tick, once the client process that started it (the
#     CLAUDE_PID the hook inherits) is gone: a recycled or killed session never runs a postTool.
#     A failed call does not run PostToolUse either: officium-heartbeat-done-failure stops it.
# Each beat names the cards THIS client session lit (JAVA-1811: the hook sees both Claude Code's
# session_id and its Officium MCP calls), so the server renews only those: a finished session's card
# lapses even while a later session on the same machine keeps beating. Before the session's first
# Officium call it names none and the server renews every card of the machine, as it always did. The
# server starts activity only under a loop slot's lease (JAVA-2626, JAVA-2652): every action beat
# names AUTOLOOP_PICK as `start`, and the server resolves its checkpoint when next-run leased it to
# this machine. Each beat also carries the model and effort of the transcript's last assistant line,
# read in the background send, never on the tool's path.
#
# Installing it is the opt-in. Token: OFFICIUM_HEARTBEAT_TOKEN, or the file
# OFFICIUM_HEARTBEAT_TOKEN_FILE (default ~/.config/officium/heartbeat-token), created under
# Officium's "Connect an agent". With no token it says so once per session and sends nothing.
# Machine: OFFICIUM_MACHINE, else COMPUTERNAME, else hostname. API: OFFICIUM_API_URL, else `apiUrl` in
# <harness>/config/backlog.json, else https://javadaba.com/api. It never blocks a tool: the request is detached.
#
# Builtins only on the common path, and no jq: Git Bash on Windows has no jq and forks slowly
# (~0.3 s per call), and this runs on every tool. The fields it reads are JSON strings taken
# verbatim, still escaped, and sent back inside JSON as they came. State lives in a per-user 0700
# folder, and the token reaches curl through --config on stdin, never through its argv.

umask 077

token="${OFFICIUM_HEARTBEAT_TOKEN:-}"
token_file="${OFFICIUM_HEARTBEAT_TOKEN_FILE:-$HOME/.config/officium/heartbeat-token}"
[ -n "$token" ] || { [ -r "$token_file" ] && read -r token <"$token_file"; }
token="${token//[[:space:]]/}"

IFS= read -r -d '' payload
# get <field> <var>: the first `"field": "..."` string in the payload into <var>, still escaped. A
# key quoted inside another string cannot match, because there its quotes are escaped.
get() {
  local re="\"$1\"[[:space:]]*:[[:space:]]*\"(([^\"\\\\]|\\\\.)*)\""
  if [[ $payload =~ $re ]]; then printf -v "$2" '%s' "${BASH_REMATCH[1]}"; else printf -v "$2" ''; fi
}

get tool_name tool
get session_id session
get tool_use_id call
get transcript_path transcript
session="${session//[^A-Za-z0-9_-]/}"
call="${call//[^A-Za-z0-9_-]/}"
transcript="${transcript//\\\\//}"   # a Windows path comes JSON-escaped: C:\\Users -> C:/Users

state="${XDG_RUNTIME_DIR:-$HOME/.cache}/officium/heartbeat"
[ -d "$state" ] || mkdir -p "$state" 2>/dev/null || exit 0
case "$OSTYPE" in msys*|cygwin*) ;; *) [ -O "$state" ] && chmod 700 "$state" 2>/dev/null || exit 0 ;; esac

if [ -z "$token" ]; then
  # The marker officium-usage checks too, so a session hears it once, from whichever hook runs first.
  set -C
  if { : >"$state/${session:-none}.notoken"; } 2>/dev/null; then
    printf '%s\n' '{"systemMessage":"Officium heartbeat is installed but has no token: the card can lapse and no time gets reported. Create one in Officium (Connect an agent) and save it to ~/.config/officium/heartbeat-token, or set OFFICIUM_HEARTBEAT_TOKEN."}'
  fi
  exit 0
fi

cards="$state/${session:-none}.cards"
order="$state/${session:-none}.order"
# The loop slot's unit, as the autoloop supervisor hands it to the session (JAVA-2626).
pick="${AUTOLOOP_PICK//[^A-Za-z0-9@-]/}"

# A spend cap stop (card://JAVA-2157): the server's last beat answered with an order for a card this
# session lit, and send() wrote it here. The run stops at its next tool, Officium's own calls excepted
# so the agent can still say where it stopped; a raise lifts it on the next beat, which removes the file.
if [ -r "$order" ] && [ "${tool#mcp__officium__}" = "$tool" ]; then
  read -r o_card o_spent o_cap o_unit <"$order"
  printf 'Spend cap reached on %s: %s of %s (%s). Stop now: leave the work as it is, do not start another tool call, and end the turn. The card asks its person (raise, replan or reject); the loop resumes it after a raise.\n' \
    "$o_card" "$o_spent" "$o_cap" "$o_unit" >&2
  # The loop's supervisor sees the stop through this marker and frees the slot (JAVA-2157).
  [ -n "${CLAUDE_PROJECT_DIR:-}" ] && [ -d "$CLAUDE_PROJECT_DIR/.claude" ] && : >"$CLAUDE_PROJECT_DIR/.claude/autoloop.held"
  exit 2
fi

# lit <add|remove> <card>: this client session's list of the cards it lit, one id or key per line.
lit() {
  local line kept=""
  while IFS= read -r line; do
    [ -z "$line" ] || [ "$line" = "$2" ] || kept="$kept$line"$'\n'
  done <"$cards" 2>/dev/null
  [ "$1" = add ] && kept="$kept$2"$'\n'
  printf '%s' "$kept" >"$cards"
}

# An Officium call: its own MCP write already renews the card, and it says which cards THIS client
# session works (JAVA-1811). The file's existence means "this client speaks Officium's MCP", so a beat
# carries a (possibly empty) list; any other Officium call only creates it.
case "$tool" in
  '') exit 0 ;;
  mcp__officium__discover) exit 0 ;;
  mcp__officium__*)
    # Two shapes (JAVA-1850): the dispatcher's `query` carries the key in `operation`; the `tools` and
    # `core` surfaces name the tool after the key (`cards_move` for `cards.move`) and pass its params.
    if [ "$tool" = mcp__officium__query ]; then get operation op; else op="${tool#mcp__officium__}"; op="${op/_/.}"; fi
    get cardId card
    [ -n "$card" ] || get key card
    card="${card//[^A-Za-z0-9-]/}"
    [ -e "$cards" ] || : >"$cards"
    if [ -n "$card" ]; then
      case "$op" in
        cards.reportStatus) lit add "$card" ;;
        cards.setActivelyWorking)
          if [[ $payload =~ \"activelyWorking\"[[:space:]]*:[[:space:]]*true ]]; then lit add "$card"; else lit remove "$card"; fi ;;
        cards.move)
          if [[ $payload =~ \"status\"[[:space:]]*:[[:space:]]*\"doing\" ]]; then lit add "$card"; else lit remove "$card"; fi ;;
        cards.setRunState)
          if [[ $payload =~ \"(runState|state)\"[[:space:]]*:[[:space:]]*\"running\" ]]; then lit add "$card"; else lit remove "$card"; fi ;;
        cards.setCheckpoint)
          if [[ $payload =~ \"state\"[[:space:]]*:[[:space:]]*\"in_progress\" ]]; then lit add "$card"; fi ;;
      esac
    fi
    exit 0 ;;
esac

get description description
get file_path file
[ -n "$file" ] || get notebook_path file
file="${file##*[/\\]}"
case "$tool" in
  Bash|PowerShell|shell|exec_command) text="${description:-Running a command}" ;;
  Edit|MultiEdit|Write|NotebookEdit|apply_patch) text="Editing ${file:-files}" ;;
  Read) text="Reading $file" ;;
  Grep|Glob) text="Searching the code" ;;
  Agent|Task) text="Delegating: ${description:-a subtask}" ;;
  WebFetch|WebSearch) text="Researching on the web" ;;
  *) text="Using $tool" ;;
esac
text="${text:0:200}"
while [ "${text: -1}" = "\\" ]; do text="${text:0:${#text}-1}"; done   # never end on half an escape

machine="${OFFICIUM_MACHINE:-${COMPUTERNAME:-$(hostname 2>/dev/null)}}"
machine="${machine//[\"\\]/}"
[ -n "$machine" ] || exit 0
api="${OFFICIUM_API_URL:-}"
_h="${HARNESS_DIR:-}"
[ -n "$_h" ] || _h="${CLAUDE_PROJECT_DIR:-$(git rev-parse --show-toplevel 2>/dev/null || pwd)}/.harness"
if [ -z "$api" ]; then   # apiUrl in <harness>/config/backlog.json, else production
  _re='"apiUrl"[[:space:]]*:[[:space:]]*"(https?://[^"[:space:]]+)"'
  [ -r "$_h/config/backlog.json" ] && [[ $(tr -d '\r\n' <"$_h/config/backlog.json") =~ $_re ]] && api="${BASH_REMATCH[1]}"
fi
case "$api" in "" | *\\* | *\"* | *\'*) api='https://javadaba.com/api' ;; esac
url="${api%/}/officium/v1/heartbeat"
interval="${OFFICIUM_HEARTBEAT_INTERVAL:-10}"

# runs_on: the model and effort of the transcript's last assistant line, as extra JSON fields. Only a
# `"model":"` or `"effort":"` with bare quotes matches -- inside a string their quotes are escaped --
# and `<synthetic>` never does. Two forks, which is why only the background send calls it.
runs_on() {
  [ -n "$transcript" ] && [ -r "$transcript" ] || return 0
  local found line model="" effort=""
  found=$(tail -c 262144 "$transcript" 2>/dev/null | grep -oE '"(model|effort)":"[A-Za-z0-9._-]{1,100}"')
  while IFS= read -r line; do
    case "$line" in
      '"model":'*) model="${line:9:${#line}-10}" ;;
      '"effort":'*) effort="${line:10:${#line}-11}" ;;
    esac
  done <<<"$found"
  [ -z "$model" ] || printf ',"model":"%s"' "$model"
  [ -z "$effort" ] || printf ',"effort":"%s"' "${effort:0:20}"
}

# harness_json: the revision of the harness this session runs under (JAVA-2193): the lock's top-level
# `"snapshot"` hex, which sits in its first lines. No lock, or no hex there, omits the field.
harness_json() {
  [ -r "$_h/harness.lock.json" ] || return 0
  local head
  head=$(head -n 8 "$_h/harness.lock.json" 2>/dev/null | tr -d '\r\n')
  [[ $head =~ \"snapshot\"[[:space:]]*:[[:space:]]*\"([0-9a-fA-F]{1,128})\" ]] && printf ',"harness":"%s"' "${BASH_REMATCH[1]}"
}

# card://JAVA-2652: retain the leased unit on every beat. The server selects the eligible child;
# its response replaces stale/completed child references, including on a resumed session's first tool.
cards_json() {
  local line list=""
  if [ -e "$cards" ]; then
    while IFS= read -r line; do
      [ -z "$line" ] || list="$list${list:+,}\"$line\""
    done <"$cards" 2>/dev/null
  elif [ -z "$pick" ]; then
    return 0
  fi
  if [ -z "$list" ] && [ -n "$pick" ]; then
    printf ',"cards":["%s"],"start":"%s"' "$pick" "$pick"
    return 0
  fi
  printf ',"cards":[%s]' "$list"
  [ -z "$pick" ] || printf ',"start":"%s"' "$pick"
}

# capabilities_json: the capability ids this machine reported ready (JAVA-1839), one per line in
# <state>/capabilities.ready, which skills/backlog capability-readiness.mjs writes. No file omits the
# field; the server keeps whatever it last heard.
capabilities_json() {
  [ -r "$state/capabilities.ready" ] || return 0
  local line list=""
  while IFS= read -r line; do
    line="${line//[^A-Za-z0-9._-]/}"
    [ -z "$line" ] || list="$list${list:+,}\"$line\""
  done <"$state/capabilities.ready" 2>/dev/null
  printf ',"capabilities":[%s]' "$list"
}

# gone <pid>: true only when the client process is positively gone. Under msys/cygwin CLAUDE_PID is a
# Windows pid that kill cannot see, so it reads the WINPID column of `ps -W`; if that lists nothing,
# the process is taken as alive.
gone() {
  case "$OSTYPE" in
    msys*|cygwin*)
      local line listed="" w
      while IFS= read -r line; do
        listed=1
        read -r _ _ _ w _ <<<"$line"
        [ "$w" = "$1" ] && return 1
      done < <(ps -W 2>/dev/null)
      [ -n "$listed" ] ;;
    *) ! kill -0 "$1" 2>/dev/null ;;
  esac
}

# send <text>: one beat. curl reads the token and the body from its --config on stdin, quoted the
# way a config file quotes (a backslash and a double quote escaped), so neither is in its argv.
send() {
  local body
  body="$(printf '{"machine":"%s","text":"%s"%s%s%s%s}' "$machine" "$1" "$(runs_on)" "$(harness_json)" "$(capabilities_json)" "$(cards_json)")"
  body="${body//\\/\\\\}"
  printf 'header = "Authorization: Bearer %s"\nheader = "Content-Type: application/json"\ndata-binary = "%s"\n' \
    "$token" "${body//\"/\\\"}" | curl -s -o "$state/${session:-none}.answer" --max-time 2 -X POST --config - "$url"
  local answer
  answer="$(cat "$state/${session:-none}.answer" 2>/dev/null)"
  resolved_cards "$answer"
  stop_order "$answer"
}

# Only loop activity is authoritative here; an ordinary session keeps its explicitly lit cards.
resolved_cards() {
  [ -n "$pick" ] || return 0
  local re='"cards"[[:space:]]*:[[:space:]]*\[([^]]*)\]' rest key_re='"([A-Za-z0-9-]+)"'
  [[ $1 =~ $re ]] || return 0
  rest="${BASH_REMATCH[1]}"
  : >"$cards.answer.$$"
  while [[ $rest =~ $key_re ]]; do
    printf '%s\n' "${BASH_REMATCH[1]}" >>"$cards.answer.$$"
    rest="${rest#*\"${BASH_REMATCH[1]}\"}"
  done
  mv "$cards.answer.$$" "$cards"
}

# stop_order <answer>: the first of the beat's `orders` into this session's order file, or no file when
# the answer carries none (a raised cap, a project with the caps off). A failed beat answers nothing and
# leaves the file as it was.
stop_order() {
  local re='"orders":\[\{"card":"([A-Za-z0-9-]+)","command":"stop","reason":"spend-cap","spent":([0-9.eE+-]+),"cap":([0-9.eE+-]+),"unit":"([a-z-]+)"'
  # `"report":true` (a cap is in force for a lit card): officium-usage-midrun may report this session.
  if [[ $1 == *'"report":true'* ]]; then : >"$state/${session:-none}.report"; elif [[ $1 == *'"cards"'* ]]; then rm -f "$state/${session:-none}.report"; fi
  if [[ $1 =~ $re ]]; then
    printf '%s %s %s %s\n' "${BASH_REMATCH[1]}" "${BASH_REMATCH[2]}" "${BASH_REMATCH[3]}" "${BASH_REMATCH[4]}" >"$order"
  elif [[ $1 == *'"cards"'* ]]; then
    rm -f "$order"
  fi
}

# One beat per interval per session: the first hook to create this slot's file sends, every other
# one in the same slot finds it there. `set -C` makes the create atomic, so parallel tools cannot
# both win.
beat() {
  local now slot mark f won=""
  now=$(date +%s)
  slot=$((now / interval))
  mark="$state/${session:-none}.$slot.slot"
  set -C
  { : >"$mark"; } 2>/dev/null && won=1
  set +C
  [ -n "$won" ] || return 0
  for f in "$state/${session:-none}".*.slot; do [ "$f" = "$mark" ] || rm -f "$f"; done
  if [ "${OFFICIUM_HEARTBEAT_SYNC:-}" = "1" ]; then
    send "$1"
  else
    ( send "$1" ) </dev/null >/dev/null 2>&1 &
  fi
}

beat "$text"

case "$tool" in
  Bash|PowerShell|shell|exec_command) ;;
  *) exit 0 ;;
esac
[ -n "$call" ] || exit 0
ticker="$state/${session:-none}.$call.tick"
tick="${OFFICIUM_HEARTBEAT_TICK:-30}"
bg_max="${OFFICIUM_HEARTBEAT_BG_MAX:-7200}"
owner="${CLAUDE_PID:-}"
[[ $bg_max =~ ^[0-9]+$ ]] || bg_max=7200
: >"$ticker"   # before the ticker starts, which stops as soon as the file is gone
(
  started=$(date +%s)
  max=660
  while [ -f "$ticker" ]; do
    sleep "$tick"
    [ -f "$ticker" ] || break
    [[ $owner =~ ^[0-9]+$ ]] && gone "$owner" && break
    # A second line is the task id officium-heartbeat-done wrote when the call went to the background.
    task=""
    { read -r _; read -r task; } <"$ticker" 2>/dev/null
    [ -z "$task" ] || max="$bg_max"
    now=$(date +%s)
    elapsed=$((now - started))
    [ "$elapsed" -lt "$max" ] || break
    beat "$text, $((elapsed / 60))m$((elapsed % 60))s"
  done
  rm -f "$ticker"
) </dev/null >/dev/null 2>&1 &
echo "$!" >"$ticker"
exit 0
