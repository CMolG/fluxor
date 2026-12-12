#!/bin/sh
# Installs Officium Local and Fluxor Local together: downloads the compose file and the setup tool
# from one release, then runs `setup`, which lists every write and asks once before making any.
# Usage: curl -fsSL https://github.com/CMolG/<repo>/releases/latest/download/install.sh | sh
set -eu

REPO="${JAVADABA_LOCAL_REPO:-CMolG/officium}"
BASE="${JAVADABA_LOCAL_BASE:-https://github.com/$REPO/releases/latest/download}"
DIR="${JAVADABA_LOCAL_DIR:-$HOME/.javadaba-local}"

fail() { printf 'install: %s\n' "$1" >&2; exit 1; }

command -v docker >/dev/null 2>&1 || fail "Docker is missing. Install Docker Desktop (macOS: brew install --cask docker) or Docker Engine (Linux: https://docs.docker.com/engine/install/), then run this again."
docker compose version >/dev/null 2>&1 || fail "Docker Compose v2 is missing. See https://docs.docker.com/compose/install/."
PY=""
for candidate in python3 python; do
  if command -v "$candidate" >/dev/null 2>&1 && "$candidate" -c 'import sys; sys.exit(sys.version_info < (3, 9))' 2>/dev/null; then PY="$candidate"; break; fi
done
[ -n "$PY" ] || fail "Python 3.9 or newer is missing. Install it (macOS: brew install python; Debian or Ubuntu: apt install python3 as an administrator), then run this again."

mkdir -p "$DIR"
printf 'install: downloading into %s (nothing outside it changes until setup asks)\n' "$DIR"
curl -fsSL "$BASE/docker-compose.yml" -o "$DIR/docker-compose.yml"
curl -fsSL "$BASE/javadaba-local.pyz" -o "$DIR/javadaba-local.pyz"
exec "$PY" "$DIR/javadaba-local.pyz" setup --dir "$DIR" "$@"
