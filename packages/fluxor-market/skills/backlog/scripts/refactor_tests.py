#!/usr/bin/env python3
"""A refactor card does not go to review with an existing test modified.

  refactor_tests.py check --card KEY|ID --transcript PATH [--hook]

The `refactor` category's contract says the existing tests are the proof that behavior stayed
identical, so none of them is modified, deleted or renamed to get there. Officium's server has no
git and cannot check it; this can, on the machine that has the code.

  1. The category comes from the session transcript: the LAST Officium answer about the card that
     carries a `category` field (cards.get and cards.unit do; short answers do not). Not `refactor`,
     or not found: nothing is flagged.
  2. The card's commits are the ones on HEAD whose subject names its key, merges left out (a merge
     carries the key and every file it brought in). The base is the parent of the oldest one.
  3. A test file that exists at the base, that one of those commits modifies, deletes, retypes or
     renames, and that HEAD still has different from the base, is flagged. Adding a test is
     allowed, so is editing one the card added, and so is restoring one the card touched.

Without `--hook` it prints JSON `{key, category, base, files: [{path, status}]}`. With `--hook` it
prints nothing and exits 0 unless a test is flagged: then the message for stderr goes to stdout and
the exit is 2, the code a preTool hook refuses with. Any other failure exits 0: a guardrail that
breaks must not block the board. Reads only; writes nothing.
"""
from __future__ import annotations

import argparse
import fnmatch
import json
import re
import subprocess
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from card_refs import key_pattern, load_config, project_root  # noqa: E402

TEST_DIRS = {"test", "tests", "__tests__"}
TEST_NAMES = ("*.test.*", "*.spec.*", "test_*.py", "*_test.py", "*_test.go", "*Test.java", "*Tests.java", "*IT.java")
CHANGES = {"M": "modified", "D": "deleted", "T": "retyped", "R": "renamed"}


def is_test_path(path: str) -> bool:
    parts = path.split("/")
    return any(p in TEST_DIRS for p in parts[:-1]) or any(fnmatch.fnmatch(parts[-1], n) for n in TEST_NAMES)


def git(root: Path, *args: str) -> subprocess.CompletedProcess:
    return subprocess.run(["git", "-c", f"safe.directory={root}", "-C", str(root), *args],
                          capture_output=True, text=True, encoding="utf-8", errors="replace")


def nested(value):
    """Every dict inside a JSON value, decoding the strings that are JSON themselves: an MCP answer
    reaches the transcript as a string inside the line, or as an object under mcpMeta."""
    if isinstance(value, str):
        text = value.strip()
        if text[:1] in "{[":
            try:
                yield from nested(json.loads(text))
            except ValueError:
                pass
    elif isinstance(value, dict):
        yield value
        for item in value.values():
            yield from nested(item)
    elif isinstance(value, list):
        for item in value:
            yield from nested(item)


def card_answer(transcript: Path, card: str) -> dict | None:
    """The last Officium answer about the card (by id or key) that carries a category."""
    found = None
    for line in transcript.read_text(encoding="utf-8", errors="replace").splitlines():
        if card not in line.replace("\\", ""):
            continue
        try:
            record = json.loads(line)
        except ValueError:
            continue
        for node in nested(record):
            if node.get("category") and card in (node.get("id"), node.get("key")):
                found = node
    return found


def card_commits(root: Path, key: str, config: dict) -> list[str]:
    regex = re.compile(rf"\b{re.escape(key)}(?:[^0-9]|$)")
    out = git(root, "log", "--no-merges", "--reverse", "--format=%H%x00%s%x00%b%x1e", "HEAD")
    if out.returncode != 0:
        return []
    subject_only = config.get("codeReferences", {}).get("commitKey") == "subject"
    commits = []
    for record in out.stdout.split("\x1e"):
        sha, _, rest = record.strip("\n").partition("\x00")
        subject, _, body = rest.partition("\x00")
        if sha and regex.search(subject if subject_only else f"{subject}\n{body}"):
            commits.append(sha)
    return commits


def changed(root: Path, commit: str) -> list[tuple[str, str]]:
    """(status, path judged) per changed file; a rename is judged on its OLD path."""
    out = git(root, "diff-tree", "-r", "-M", "--no-commit-id", "--name-status", "-z", commit)
    tokens = out.stdout.split("\x00") if out.returncode == 0 else []
    pairs, i = [], 0
    while i < len(tokens) and tokens[i]:
        status = tokens[i][0]
        pairs.append((status, tokens[i + 1]))
        i += 3 if status in "RC" else 2
    return pairs


def flagged(root: Path, key: str, config: dict) -> tuple[str | None, list[dict]]:
    commits = card_commits(root, key, config)
    if not commits:
        return None, []
    parent = git(root, "rev-parse", "--verify", "-q", f"{commits[0]}^")
    if parent.returncode != 0:
        return None, []
    base = parent.stdout.strip()
    files: dict[str, str] = {}
    for commit in commits:
        for status, path in changed(root, commit):
            if status not in CHANGES or path in files or not is_test_path(path):
                continue
            if git(root, "cat-file", "-e", f"{base}:{path}").returncode == 0:
                files[path] = CHANGES[status]
    # Net change: a test the card touched and later restored is as it was, so it is not flagged.
    files = {p: s for p, s in files.items() if git(root, "diff", "--quiet", base, "HEAD", "--", p).returncode != 0}
    return base, [{"path": p, "status": s} for p, s in files.items()]


def message(key: str, base: str, files: list[dict]) -> str:
    lines = [f"officium-refactor-tests: {key} is a refactor, and its commits change tests that existed before it, "
             "so it does not go to review yet:"]
    lines += [f"  {f['path']} ({f['status']})" for f in files]
    lines += [
        "A refactor's existing tests are the proof that behavior stayed identical: none of them is modified.",
        f"Restore each one (git checkout {base[:12]} -- <file>) and commit, then move the card again.",
        "If the behavior really changes, the card is not a refactor: reclassify it (cards.update category).",
    ]
    return "\n".join(lines)


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    sub = parser.add_subparsers(dest="command", required=True)
    p = sub.add_parser("check", help="the existing tests a refactor card's commits changed")
    p.add_argument("--card", required=True, help="the card's key or its id")
    p.add_argument("--transcript", required=True)
    p.add_argument("--hook", action="store_true", help="silent unless refused; exit 2 with the message on stdout")
    args = parser.parse_args(argv)

    try:
        root = project_root()
        config = load_config(root)
        answer = card_answer(Path(args.transcript), args.card)
        category = answer.get("category") if answer else None
        key = answer.get("key") if answer else None
        if category != "refactor" or not re.fullmatch(key_pattern(config), key or ""):
            base, files = None, []
        else:
            base, files = flagged(root, key, config)
    except (OSError, SystemExit):
        return 0
    if args.hook:
        if not files:
            return 0
        print(message(key, base, files))
        return 2
    print(json.dumps({"key": key, "category": category, "base": base, "files": files}, indent=2))
    return 0


if __name__ == "__main__":
    sys.exit(main())
