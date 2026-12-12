#!/usr/bin/env bash
# End-to-end smoke test of Fluxor Local, against the real containers:
#   db + api up -> MCP initialize / tools/list -> create a project -> select two base-market items
#   -> fluxor-sync init + pull in a throwaway git repo -> publish an own item -> select it -> pull
#   -> dropped routes answer feature_unavailable_in_local -> token mode (401 / 200 / enrollment).
#
#   scripts/smoke.sh                      # demo repo in a temp dir, containers removed at the end
#   DEMO_REPO=/some/dir scripts/smoke.sh  # keep the demo repo there (it is recreated)
#   KEEP=1 scripts/smoke.sh               # leave the containers running
# Needs docker (compose v2), python3, git and curl.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd -P)"
export COMPOSE_PROJECT_NAME="${COMPOSE_PROJECT_NAME:-fluxor-local-dev}"
export FLUXOR_API_PORT="${FLUXOR_API_PORT:-28191}"
export FLUXOR_DB_PORT="${FLUXOR_DB_PORT:-25434}"
export FLUXOR_LOCAL_TOKEN=""
API="http://127.0.0.1:${FLUXOR_API_PORT}/api"
BODY="$(mktemp)"
DEMO="${DEMO_REPO:-$(mktemp -d)/demo-repo}"
COMPOSE=(docker compose -f "$ROOT/docker-compose.yml")

say() { printf '\n== %s\n' "$*"; }
fail() { printf 'SMOKE FAILED: %s\n' "$*" >&2; exit 1; }

STARTED=0
cleanup() {
  # Only a stack this run started is ever removed: down -v deletes the database volume.
  if [ "$STARTED" = "1" ] && [ "${KEEP:-0}" != "1" ]; then
    "${COMPOSE[@]}" down -v --remove-orphans >/dev/null 2>&1 || true
  fi
}
trap cleanup EXIT

wait_ready() {
  for _ in $(seq 1 90); do
    if curl -sf "http://127.0.0.1:${FLUXOR_API_PORT}/q/health/ready" >/dev/null 2>&1; then return 0; fi
    sleep 2
  done
  "${COMPOSE[@]}" logs api | tail -40
  fail "the API did not become ready"
}

# mcp <token-or-empty> <json-rpc body>: prints the response body.
mcp() {
  local token="$1" body="$2" auth=()
  [ -n "$token" ] && auth=(-H "Authorization: Bearer $token")
  curl -s -X POST "$API/fluxor/mcp" -H 'Content-Type: application/json' ${auth[@]+"${auth[@]}"} -d "$body"
}

# query <operation> <params-json>: runs one Fluxor operation over MCP and prints its JSON result.
query() {
  local body
  body=$(python3 -c 'import json,sys; print(json.dumps({"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"query","arguments":{"operation":sys.argv[1],"params":json.loads(sys.argv[2])}}}))' "$1" "$2")
  mcp "${MCP_TOKEN:-}" "$body" | python3 -c '
import json, sys
reply = json.load(sys.stdin)
result = reply["result"]
if result.get("isError"):
    sys.exit("operation failed: " + json.dumps(result)[:600])
content = result.get("structuredContent")
if content is None:
    content = json.loads(result["content"][0]["text"])
print(json.dumps(content))'
}

jget() { python3 -c 'import json,sys; d=json.load(sys.stdin); print(eval(sys.argv[1]))' "$1"; }

say "1. start the database and the API"
if [ -n "$("${COMPOSE[@]}" ps -q 2>/dev/null)" ]; then
  fail "a stack named $COMPOSE_PROJECT_NAME is already running and this smoke did not start it; set COMPOSE_PROJECT_NAME to a new name (and leave your own stack alone)"
fi
STARTED=1
# FLUXOR_NO_BUILD=1 runs the images compose pulls (the released ones) instead of building them.
if [ -n "${FLUXOR_NO_BUILD:-}" ]; then "${COMPOSE[@]}" up -d; else "${COMPOSE[@]}" up -d --build; fi
wait_ready

say "2. MCP: initialize, tools/list"
mcp "" '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-03-26","capabilities":{},"clientInfo":{"name":"smoke","version":"1"}}}' \
  | python3 -c 'import json,sys; r=json.load(sys.stdin)["result"]; print("server:", r["serverInfo"]); print("instructions:", r["instructions"][:120].replace("\n"," "), "...")'
mcp "" '{"jsonrpc":"2.0","id":2,"method":"tools/list"}' \
  | python3 -c 'import json,sys; print("tools:", [t["name"] for t in json.load(sys.stdin)["result"]["tools"]])'
echo "operations (discover):"
mcp "" '{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"discover","arguments":{}}}' | python3 -c '
import json, sys
result = json.load(sys.stdin)["result"]
content = result.get("structuredContent") or json.loads(result["content"][0]["text"])
ops = content if isinstance(content, list) else content.get("operations", content)
print("  ", ", ".join(o["key"] for o in ops))'

say "3. create a project and select two base-market items"
PROJECT=$(query harness.project.create '{"name":"demo-repo"}' | jget 'd["id"]')
echo "project: $PROJECT"
query harness.catalog '{}' | python3 -c 'import json,sys; d=json.load(sys.stdin); d=d if isinstance(d,list) else d.get("items",d); print("catalog items:", len(d))'
UPDATED=$(query harness.project.update "{\"projectId\":\"$PROJECT\",\"expectedRevision\":0,\"put\":[{\"key\":\"atoms\"},{\"key\":\"review-harness\"}]}")
echo "$UPDATED" | python3 -c 'import json,sys; d=json.load(sys.stdin); print("revision:", d["project"]["revision"], "items:", [i["key"] for i in d["items"]])'

say "3b. the sync plane refuses a request with no device token"
code=$(curl -s -o /dev/null -w '%{http_code}' "$API/fluxor/v1/sync/harness/projects")
[ "$code" = 401 ] || fail "sync without a device token answered $code, expected 401"
echo "  GET /fluxor/v1/sync/harness/projects with no token -> $code"

say "4. the writer, from the server"
rm -rf "$DEMO"; mkdir -p "$DEMO/.harness/bin"
git -C "$DEMO" init -q
curl -sf "$API/fluxor/v1/writer/fluxor-sync.py" -o "$DEMO/.harness/bin/fluxor-sync.py"
SYNC_HOME="$(mktemp -d)"   # this machine's device-token store (~/.config/fluxor) stays out of the real one
SYNC=(env HOME="$SYNC_HOME" python3 "$DEMO/.harness/bin/fluxor-sync.py" --root "$DEMO")

say "5. fluxor-sync init (fixed local enrollment code) + pull"
"${SYNC[@]}" init --server "$API" --enroll local --project "$PROJECT" --storage local
echo "-- .harness after the pull:"
(cd "$DEMO" && find .harness -maxdepth 3 -not -path '.harness/bin*' | sort | head -40)
test -f "$DEMO/.harness/skills/atoms/SKILL.md" || fail "the atoms skill did not land in .harness/skills/atoms"
test -f "$DEMO/.harness/skills/review-harness/SKILL.md" || fail "the review-harness skill did not land"
"${SYNC[@]}" status

say "5b. the officium preset wires a repository to Officium Local, never to the Cloud"
OFFICIUM_LOCAL_API="${OFFICIUM_LOCAL_API:-http://127.0.0.1:8190}"
if ! curl -sf -m 5 "$OFFICIUM_LOCAL_API/officium/v1/projects" >/dev/null 2>&1; then
  echo "SKIP 5b: Officium Local does not answer at $OFFICIUM_LOCAL_API (start it with its own scripts/smoke.sh KEEP=1 or docker compose up, then run this again). Nothing was stopped or deleted."
else
  KEY_PREFIX="S$(python3 -c 'import random,string;print("".join(random.choices(string.ascii_uppercase,k=2)))')"   # a reused Local keeps earlier boards
  BOARD=$(curl -sf -X POST "$OFFICIUM_LOCAL_API/officium/v1/projects" -H 'Content-Type: application/json' \
    -d "{\"name\":\"smoke-board\",\"keyPrefix\":\"$KEY_PREFIX\"}" | jget 'd["id"]')
  echo "board project: $BOARD"
  curl -sf -X POST "$OFFICIUM_LOCAL_API/officium/v1/projects/$BOARD/cards" -H 'Content-Type: application/json' \
    -d '{"title":"Smoke card"}' >/dev/null || fail "could not create a card on the Local board"
  WIRED=$(query harness.project.create '{"name":"demo-officium"}' | jget 'd["id"]')
  query harness.preset.apply "{\"projectId\":\"$WIRED\",\"key\":\"officium\",\"expectedRevision\":0,\"officiumProjectId\":\"$BOARD\"}" >/dev/null \
    || fail "harness.preset.apply officium failed"
  WIRED_REPO="$(mktemp -d)/wired-repo"
  mkdir -p "$WIRED_REPO/.harness/bin"; git -C "$WIRED_REPO" init -q
  cp "$DEMO/.harness/bin/fluxor-sync.py" "$WIRED_REPO/.harness/bin/"
  WIRED_SYNC=(env HOME="$SYNC_HOME" python3 "$WIRED_REPO/.harness/bin/fluxor-sync.py" --root "$WIRED_REPO")
  "${WIRED_SYNC[@]}" init --server "$API" --enroll local --project "$WIRED" --storage local
  # Skills and hooks keep the Cloud URL as their documented fallback when no apiUrl is set; what must never name it is the wiring: config and the client's settings. The asserts below prove the wired config wins.
  if grep -rIl "javadaba.com" "$WIRED_REPO/.harness/config" "$WIRED_REPO/.claude" 2>/dev/null | head -5 | grep .; then
    fail "the Local officium preset still names javadaba.com (files above)"
  fi
  CONFIG="$WIRED_REPO/.harness/config/backlog.json"
  [ "$(jget 'd["project"]["id"]' < "$CONFIG")" = "$BOARD" ] || fail "backlog.json project.id is not the board id $BOARD"
  [ "$(jget 'd["apiUrl"]' < "$CONFIG")" = "http://127.0.0.1:8190" ] || fail "backlog.json apiUrl is not Officium Local's"
  HOOK="$WIRED_REPO/.harness/hooks/backlog-session-start.sh"
  [ -f "$HOOK" ] && { env -u OFFICIUM_API_URL -u OFFICIUM_TOKEN HARNESS_DIR="$WIRED_REPO/.harness" bash "$HOOK" | grep -q "$BOARD" \
    || fail "the session-start hook did not print the board id"; }
  curl -sf "$OFFICIUM_LOCAL_API/officium/v1/projects/$BOARD/cards" | grep -q "Smoke card" || fail "the seeded card is not on the Local board"
  echo "officium preset wired to Local: project.id=$BOARD, no javadaba.com anywhere"

  say "5c. autoloop on Local: two stub slots build, review and integrate two cards (no model)"
  if ! command -v node >/dev/null 2>&1; then
    echo "SKIP 5c: node is not installed (the autoloop skill is Node)."
  else
    LOOP="$WIRED_REPO/.harness/skills/autoloop/scripts/autoloop.mjs"
    [ -f "$LOOP" ] || fail "the officium preset did not install the autoloop skill"
    LOOP_TMP="$(mktemp -d)"
    HEARTBEAT_SETUP="$WIRED_REPO/.harness/skills/backlog/scripts/officium-heartbeat-setup.mjs"
    LOOP_ENV=(env STUB_AGENT_DIR="$LOOP_TMP/agents" CLAUDE_CONFIG_DIR="$LOOP_TMP/claude" \
      OFFICIUM_HEARTBEAT_TOKEN_FILE="$LOOP_TMP/heartbeat-token" \
      STUB_AGENT_WORKER="node $ROOT/scripts/stub-worker.mjs")
    stop_loop() { (cd "$WIRED_REPO" && "${LOOP_ENV[@]}" node "$LOOP" stop >/dev/null 2>&1) || true; }
    trap 'stop_loop; cleanup' EXIT
    for title in "Loop card one" "Loop card two"; do
      curl -sf -X POST "$OFFICIUM_LOCAL_API/officium/v1/projects/$BOARD/cards" -H 'Content-Type: application/json' \
        -d "{\"title\":\"$title\",\"status\":\"todo\",\"executor\":\"ai\",\"category\":\"documentation\"}" >/dev/null \
        || fail "could not create '$title' on the Local board"
    done
    # A remote to integrate into, and the config a person would have: the stub as `claude`, short polls.
    git init -q --bare "$LOOP_TMP/remote.git"
    python3 - "$CONFIG" "$WIRED_REPO/.harness/config/autoloop.json" "$ROOT/scripts/stub-agent.mjs" "$LOOP_TMP" "$KEY_PREFIX" "$WIRED_REPO" <<'PY'
import json, sys
backlog, loop, stub, tmp, prefix, repo = sys.argv[1:]
b = json.load(open(backlog))
b["keyPrefix"] = prefix
json.dump(b, open(backlog, "w"), indent=2)
c = json.load(open(loop))
# .harness is untracked: a real slot pulls it with fluxor-sync, the smoke copies it
c.update({"worktreeRoot": tmp + "/wt", "setup": "mkdir -p .harness && cp -R " + repo + "/.harness/. .harness/", "pollSeconds": 2,
          "doneGraceSeconds": 3, "claude": {"command": stub, "args": [], "background": True}})
c["remoteSwitch"]["pollSeconds"] = 3
json.dump(c, open(loop, "w"), indent=2)
PY
    chmod +x "$ROOT/scripts/stub-agent.mjs" "$ROOT/scripts/stub-worker.mjs"
    (cd "$WIRED_REPO" && git remote add origin "$LOOP_TMP/remote.git" && git checkout -q -b main \
      && git add -A && git -c user.name=smoke -c user.email=smoke@example.invalid commit -qm "smoke: wired repo" \
      && git push -q origin main && git checkout -q -b feat/smoke-loop && git push -q origin feat/smoke-loop)
    (cd "$WIRED_REPO" && "${LOOP_ENV[@]}" node "$HEARTBEAT_SETUP") || fail "heartbeat setup failed"
    (cd "$WIRED_REPO" && "${LOOP_ENV[@]}" node "$LOOP" start 2 --target feat/smoke-loop) || fail "autoloop start failed"
    LOOP_OK=0
    for _ in $(seq 1 60); do
      DEPLOYED=$(curl -sf "$OFFICIUM_LOCAL_API/officium/v1/projects/$BOARD/cards" \
        | python3 -c 'import json,sys; print(sum(1 for c in json.load(sys.stdin)["items"] if c["title"].startswith("Loop card") and c["status"]=="deploy"))')
      [ "$DEPLOYED" = "2" ] && { LOOP_OK=1; break; }
      sleep 2
    done
    if [ "$LOOP_OK" != "1" ]; then
      tail -30 "$WIRED_REPO/.git/autoloop/supervisor.log" >&2 || true
      tail -n 20 "$WIRED_REPO"/.git/autoloop/setup-*.log "$LOOP_TMP"/agents/*.log >&2 || true
      fail "the stub loop did not take both cards to Deploy"
    fi
    git -C "$WIRED_REPO" fetch -q origin feat/smoke-loop
    [ "$(git -C "$WIRED_REPO" log --format=%s origin/feat/smoke-loop | grep -c '^feat: Loop card')" = "2" ] \
      || fail "the control branch does not carry both cards' commits"
    # A slot never reviews what it built, so two machines took part and each card was reviewed by the other one.
    LOGS=("$LOOP_TMP"/agents/*.log)
    [ "$(cat "${LOGS[@]}" | grep -o '^\[stub-worker [^]]*\]' | sort -u | wc -l)" -ge 2 ] || fail "the two cards were handled by one slot only"
    [ "$(cat "${LOGS[@]}" | grep -c 'reviewing .*, built by ')" = "2" ] || fail "each card was not reviewed by a slot other than its author"
    curl -sf "$OFFICIUM_LOCAL_API/officium/v1/projects/$BOARD/autoloop" | grep -q '"state":"running"' \
      || fail "the board does not show the loop running"
    echo "the board's Stop Autoloop button, as its REST call"
    curl -sf -X POST "$OFFICIUM_LOCAL_API/officium/v1/projects/$BOARD/autoloop/stop" >/dev/null || fail "stop was refused"
    LOOP_STOPPED=0
    for _ in $(seq 1 20); do
      curl -sf "$OFFICIUM_LOCAL_API/officium/v1/projects/$BOARD/autoloop" | grep -q '"state":"idle"' && { LOOP_STOPPED=1; break; }
      sleep 2
    done
    [ "$LOOP_STOPPED" = "1" ] || fail "the board's stop did not reach the loop"
    stop_loop
    echo "stub loop: two slots, two different authors, both cards in Deploy, stopped from the board"
  fi
fi

say "6. harness.bootstrap: the commands an agent would run"
query harness.bootstrap "{\"projectId\":\"$PROJECT\"}" | python3 -c 'import json,sys; d=json.load(sys.stdin); print("expires:", d["expiresAt"]); [print("  $", c[:150], "...") for c in d["commands"]]'

say "7. publish an own skill and select it"
SKILL_DIR="$(mktemp -d)/hello"; mkdir -p "$SKILL_DIR"
cat > "$SKILL_DIR/SKILL.md" <<'SKILL'
---
name: hello
description: Says hello. Use it when the user asks for a greeting.
---

# Hello

Greet the user in one sentence.
SKILL
"${SYNC[@]}" item publish "$SKILL_DIR" --key local.hello --kind skill --visibility private
"${SYNC[@]}" select --put local.hello
"${SYNC[@]}" pull
test -f "$DEMO/.harness/skills/local.hello/SKILL.md" || {
  (cd "$DEMO" && find .harness -name SKILL.md); fail "the published skill did not land after select + pull"; }
echo "own skill landed"

say "8. dropped routes answer feature_unavailable_in_local"
for route in "POST pairings" "GET releases" "POST ticket"; do
  set -- $route
  code=$(curl -s -o $BODY -w '%{http_code}' -X "$1" "$API/fluxor/v1/$2" -H 'Content-Type: application/json' -d '{}')
  grep -q feature_unavailable_in_local $BODY || fail "$route: no feature_unavailable_in_local"
  echo "  $route -> $code $(cat $BODY)"
done

say "9. token mode: FLUXOR_LOCAL_TOKEN=s3cret-smoke-token"
FLUXOR_LOCAL_TOKEN="s3cret-smoke-token" "${COMPOSE[@]}" up -d api
wait_ready
LIST='{"jsonrpc":"2.0","id":3,"method":"tools/list"}'
code=$(curl -s -o /dev/null -w '%{http_code}' -X POST "$API/fluxor/mcp" -H 'Content-Type: application/json' -d "$LIST")
[ "$code" = 401 ] || fail "MCP without a token answered $code, expected 401"
echo "  MCP without token -> $code"
code=$(curl -s -o /dev/null -w '%{http_code}' -X POST "$API/fluxor/mcp" -H 'Content-Type: application/json' -H 'Authorization: Bearer wrong' -d "$LIST")
[ "$code" = 401 ] || fail "MCP with a wrong token answered $code, expected 401"
echo "  MCP with a wrong token -> $code"
code=$(curl -s -o /dev/null -w '%{http_code}' -X POST "$API/fluxor/mcp" -H 'Content-Type: application/json' -H 'Authorization: Bearer s3cret-smoke-token' -d "$LIST")
[ "$code" = 200 ] || fail "MCP with the token answered $code, expected 200"
echo "  MCP with the token -> $code"
code=$(curl -s -o /dev/null -w '%{http_code}' -X POST "$API/fluxor/v1/sync/enrollments" -H 'Content-Type: application/json' -d '{"code":"local","hostname":"smoke"}')
[ "$code" = 401 ] || fail "enrollment with the open-mode code answered $code, expected 401"
echo "  enrollment with code 'local' -> $code"
code=$(curl -s -o /dev/null -w '%{http_code}' -X POST "$API/fluxor/v1/sync/enrollments" -H 'Content-Type: application/json' -d '{"code":"s3cret-smoke-token","hostname":"smoke"}')
[ "$code" = 201 ] || fail "enrollment with the token answered $code, expected 201"
echo "  enrollment with the token -> $code"

say "SMOKE PASSED"
