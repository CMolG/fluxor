#!/usr/bin/env bash
# Only loop reports pay the cost of the verifier. Its digest is part of this hook approval.
[ -n "${AUTOLOOP_SLOT:-}" ] || exit 0
IFS= read -r -d '' payload
case "$payload" in
  *cards.move*|*cards_move*|*cards.comment*|*cards_comment*|*cards.setCheckpoint*|*cards_setCheckpoint*) ;;
  *) exit 0 ;;
esac
if ! command -v node >/dev/null 2>&1; then
  shopt -s nocasematch
  if [[ $payload == *'checks run:'* && $payload =~ \|[[:space:]]*pass ]] || [[ $payload =~ cards[._]move && $payload =~ \"status\"[[:space:]]*:[[:space:]]*\"review\" ]]; then
    echo 'Node.js is required to verify a passing report.' >&2
    exit 2
  fi
  exit 0
fi
check="$(dirname "${BASH_SOURCE[0]}")/../skills/backlog/scripts/officium-claims-check.mjs"
printf '%s' "$payload" | node -e '
const fs = require("node:fs"), crypto = require("node:crypto");
const [file, digest] = process.argv.slice(1);
let bytes;
try { bytes = Buffer.from(fs.readFileSync(file, "utf8").replace(/\r\n/g, "\n")); } catch {}
if (!bytes || crypto.createHash("sha256").update(bytes).digest("hex") !== digest) {
  const raw = fs.readFileSync(0, "utf8");
  if ((/Checks run:/i.test(raw) && /\|\s*pass/i.test(raw)) || (/cards[._]move/.test(raw) && /"status"\s*:\s*"review"/.test(raw))) {
    console.error("The verified claims checker is missing or outdated. Update the backlog skill and retry this report.");
    process.exitCode = 2;
  }
} else {
  import("data:text/javascript;base64," + bytes.toString("base64")).then((module) => module.runHook()).catch(() => {
    console.error("Could not verify this report against the local evidence."); process.exitCode = 2;
  });
}
' "$check" a17584c34e68663364217c178a261f118cc4e2fb27d0aa11cf8cb927d530ff2e
exit $?
