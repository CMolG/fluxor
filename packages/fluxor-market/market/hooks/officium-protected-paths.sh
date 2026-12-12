#!/usr/bin/env bash
# preTool (edit tools) -- warns, never blocks, when an agent is about to edit a path the project's Officium
# protected-paths list covers (card://JAVA-2159). The server is the one judge: this hook only reads the list it
# publishes (`GET /officium/v1/projects/<id>/protected-paths`, each entry's glob already compiled to an anchored
# regex) and tests the one path against it, so the agent learns BEFORE writing that the integration will hold the
# card for a person. It adds a line of context and exits 0 on every path.
#
# The list is cached per machine for OFFICIUM_PROTECTED_PATHS_TTL seconds (default 300), as `regex<TAB>reason`
# lines under ${XDG_CACHE_HOME:-~/.cache}/officium/. Token: OFFICIUM_HEARTBEAT_TOKEN or its file, as the heartbeat
# reads it; API: OFFICIUM_API_URL, else `apiUrl` in <harness>/config/backlog.json, else production; project id:
# `project.id` in that config. Off, no token, no network, no list: silent. Bash builtins plus curl, no jq.

IFS= read -r -d '' payload

get() {
  local re="\"$1\"[[:space:]]*:[[:space:]]*\"(([^\"\\\\]|\\\\.)*)\""
  if [[ $payload =~ $re ]]; then printf -v "$2" '%s' "${BASH_REMATCH[1]}"; else printf -v "$2" ''; fi
}

get tool_name tool
case "$tool" in Edit | Write | MultiEdit | NotebookEdit) ;; *) exit 0 ;; esac
get file_path file
[ -n "$file" ] || get notebook_path file
[ -n "$file" ] || exit 0
file="${file//\\\\//}"
get cwd cwd
cwd="${cwd//\\\\//}"
root="${CLAUDE_PROJECT_DIR:-}"
[ -n "$root" ] || root="$(git -C "${cwd:-.}" rev-parse --show-toplevel 2>/dev/null)"
root="${root//\\//}"
[ -n "$root" ] || exit 0
rel="${file#"$root"/}"
[ "$rel" != "$file" ] || exit 0   # outside the project: not a project path

harness="${HARNESS_DIR:-.harness}"
case "$harness" in /*|[A-Za-z]:*) ;; *) harness="$root/$harness" ;; esac
config="$harness/config/backlog.json"
[ -r "$config" ] || exit 0
cfg="$(tr -d '\r\n' <"$config")"
re='"project"[[:space:]]*:[[:space:]]*\{[^}]*"id"[[:space:]]*:[[:space:]]*"([0-9A-Fa-f-]{36})"'
[[ $cfg =~ $re ]] || exit 0
project="${BASH_REMATCH[1]}"

token="${OFFICIUM_HEARTBEAT_TOKEN:-}"
if [ -z "$token" ]; then
  tf="${OFFICIUM_HEARTBEAT_TOKEN_FILE:-$HOME/.config/officium/heartbeat-token}"
  [ -r "$tf" ] && IFS= read -r token <"$tf"
fi
token="${token//[[:space:]]/}"
[ -n "$token" ] || exit 0

api="${OFFICIUM_API_URL:-}"
re='"apiUrl"[[:space:]]*:[[:space:]]*"(https?://[^"[:space:]]+)"'
[ -n "$api" ] || { [[ $cfg =~ $re ]] && api="${BASH_REMATCH[1]}"; }
case "$api" in "" | *\\* | *\"* | *\'*) api='https://javadaba.com/api' ;; esac

cache_dir="${XDG_CACHE_HOME:-$HOME/.cache}/officium"
cache="$cache_dir/protected-paths-$project"
ttl="${OFFICIUM_PROTECTED_PATHS_TTL:-300}"
now="$(date +%s)"
fresh=0
if [ -r "$cache" ]; then
  IFS= read -r stamp <"$cache"
  [[ $stamp =~ ^#[0-9]+$ ]] && (( now - ${stamp#\#} < ttl )) && fresh=1
fi

if [ "$fresh" = 0 ]; then
  answer="$(printf 'header = "Authorization: Bearer %s"\n' "$token" \
    | curl -s --max-time 3 --config - "${api%/}/officium/v1/projects/$project/protected-paths" 2>/dev/null)" || answer=""
  mkdir -p "$cache_dir" 2>/dev/null
  if [[ $answer == *'"entries"'* ]]; then
    {
      printf '#%s\n' "$now"
      enabled='"enabled"[[:space:]]*:[[:space:]]*true'
      if [[ $answer =~ $enabled ]]; then
        entry='"reason"[[:space:]]*:[[:space:]]*"(([^"\\]|\\.)*)"[[:space:]]*,[[:space:]]*"regex"[[:space:]]*:[[:space:]]*"(([^"\\]|\\.)*)"'
        rest="$answer"
        while [[ $rest =~ $entry ]]; do
          r="${BASH_REMATCH[1]}"; x="${BASH_REMATCH[3]}"
          rest="${rest#*"${BASH_REMATCH[0]}"}"
          x="${x//\\\\/\\}"; x="${x//\\\"/\"}"; r="${r//\\\"/\"}"; r="${r//$'\t'/ }"
          printf '%s\t%s\n' "$x" "$r"
        done
      fi
    } >"$cache.tmp" 2>/dev/null && mv -f "$cache.tmp" "$cache" 2>/dev/null
  elif [ ! -r "$cache" ]; then
    exit 0
  fi
fi
[ -r "$cache" ] || exit 0

while IFS=$'\t' read -r x r; do
  [ -n "$x" ] && [[ ${x:0:1} != '#' ]] || continue
  if [[ $rel =~ $x ]]; then
    msg="officium-protected-paths: ${rel} is on this project's protected paths (${r}). The integration will hold the card for a person to allow it or send it back; say so on the card, and keep the change as small as it can be."
    msg="${msg//\\/\\\\}"; msg="${msg//\"/\\\"}"
    printf '{"hookSpecificOutput":{"hookEventName":"PreToolUse","additionalContext":"%s"}}\n' "$msg"
    exit 0
  fi
done <"$cache"
exit 0
