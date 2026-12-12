#!/bin/sh
# Two-product smoke: setup --yes against the released (or locally tagged) images, then doctor.
# It owns its install dir and compose project; it NEVER runs `down -v` on a name a person uses.
#   LOCAL_VERSION=<tag> sh local/smoke.sh
set -eu
HERE="$(cd "$(dirname "$0")" && pwd)"
DIR="$(mktemp -d)"
REPO="$(mktemp -d)"
PYZ="$DIR/javadaba-local.pyz"
export JAVADABA_LOCAL_PROJECT=javadaba-local-smoke
cleanup() { docker compose -p javadaba-local-smoke -f "$DIR/docker-compose.yml" --env-file "$DIR/.env" down -v >/dev/null 2>&1 || true; rm -rf "$DIR" "$REPO"; }
trap cleanup EXIT

cp "$HERE/docker-compose.yml" "$DIR/docker-compose.yml"
python3 -m zipapp "$HERE" --main "javadaba_local.__main__:cli" -o "$PYZ"
git -C "$REPO" init -q
python3 "$PYZ" setup --yes --dir "$DIR" --repo "$REPO" --name smoke --prefix SM

echo "smoke: doctor on the healthy install: only the hooks wait, because setup never consents for the person"
out="$(python3 "$PYZ" doctor --dir "$DIR" --repo "$REPO" 2>&1)" && { echo "doctor passed with the hooks unconsented"; exit 1; }
echo "$out"
[ "$(echo "$out" | grep -c '^FAIL')" = 1 ] && echo "$out" | grep -q '^FAIL hooks are consented' || { echo "doctor failed on something else"; exit 1; }

echo "smoke: with fluxor-api stopped, doctor must fail and name it"
docker compose -p javadaba-local-smoke -f "$DIR/docker-compose.yml" --env-file "$DIR/.env" stop fluxor-api
if out="$(python3 "$PYZ" doctor --dir "$DIR" --repo "$REPO" 2>&1)"; then echo "doctor passed with fluxor-api stopped"; exit 1; fi
echo "$out" | grep -qi fluxor || { echo "doctor did not name fluxor: $out"; exit 1; }
echo "smoke: ok"
