"""market/hooks/officium-refactor-tests: a refactor card does not go to review with an existing test
modified, deleted or renamed by its own commits.

Runs the hook's scripts on crafted payloads inside a throwaway git project that carries a backlog
config, the backlog skill's card_refs.py and refactor_tests.py, and a session transcript. The `.ps1`
twin runs the same cases where `pwsh` is on PATH, and is skipped otherwise.
Run: python3 -m unittest discover -s tools/tests
"""
from __future__ import annotations

import json
import os
import shutil
import subprocess
import tempfile
import unittest
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]
HOOK = REPO / "market" / "hooks" / "officium-refactor-tests"
SCRIPTS = REPO / "skills" / "backlog" / "scripts"
CARD_ID = "08855ab9-90cb-4350-bedf-170e2b7599db"
OTHER_ID = "11111111-2222-3333-4444-555555555555"
KEY = "JAVA-7"
TEST_FILE = "src/a.test.ts"


def git(cwd: Path, *args: str) -> str:
    return subprocess.run(["git", *args], cwd=cwd, check=True, capture_output=True, text=True).stdout


class Project:
    """A git project with the backlog config, the two scripts and a transcript."""

    def __init__(self, root: Path, config: dict | None = None) -> None:
        self.root = root
        (root / ".harness" / "config").mkdir(parents=True)
        if config is not False:
            config = config or {"provider": "officium", "mcpServer": "officium", "keyPrefix": "JAVA"}
            (root / ".harness" / "config" / "backlog.json").write_text(json.dumps(config), encoding="utf-8")
        scripts = root / ".harness" / "skills" / "backlog" / "scripts"
        scripts.mkdir(parents=True)
        for name in ("card_refs.py", "refactor_tests.py"):
            shutil.copy(SCRIPTS / name, scripts / name)
        (root / "src").mkdir()
        git(root, "init", "-q")
        git(root, "config", "user.email", "test@example.com")
        git(root, "config", "user.name", "test")
        self.write("src/a.ts", "export const a = 1\n")
        self.write(TEST_FILE, "test('a', () => {})\n")
        self.commit("base")
        self.transcript = root / "transcript.jsonl"
        self.transcript.write_text("", encoding="utf-8")

    def write(self, path: str, text: str) -> None:
        target = self.root / path
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(text, encoding="utf-8")

    def commit(self, subject: str) -> None:
        git(self.root, "add", "-A", "--", "src")
        git(self.root, "-c", "core.hooksPath=/dev/null", "commit", "-q", "-m", subject, "--allow-empty")

    def remember(self, *lines: str) -> None:
        with self.transcript.open("a", encoding="utf-8") as f:
            for line in lines:
                f.write(line + "\n")


def card_answer(card_id: str, key: str, category: str, escaped: bool = True) -> str:
    """A transcript line carrying an Officium card, as Claude Code writes it: the MCP answer is a
    JSON string inside the line, and mcpMeta repeats it as an object."""
    card = {"id": card_id, "projectId": "11111111-2222-4333-8444-555555555555", "key": key,
            "category": category, "status": "doing"}
    if escaped:
        return json.dumps({"type": "user", "content": json.dumps(card, separators=(",", ":"))}, separators=(",", ":"))
    return json.dumps({"type": "user", "mcpMeta": {"structuredContent": card}}, separators=(",", ":"))


def move(status: str = "review", card_id: str = CARD_ID, operation: str = "cards.move",
         tool: str = "mcp__officium__query", **extra) -> dict:
    params = {"projectId": "11111111-2222-4333-8444-555555555555", "cardId": card_id, "status": status,
              "position": 0, "expectedVersion": 3, **extra}
    return {"tool_name": tool, "tool_input": {"operation": operation, "params": params}}


def checkpoint(state: str = "completed", card_id: str = CARD_ID, **extra) -> dict:
    params = {"projectId": "11111111-2222-4333-8444-555555555555", "cardId": card_id, "state": state, **extra}
    return {"tool_name": "mcp__officium__query", "tool_input": {"operation": "cards.setCheckpoint", "params": params}}


class Runner:
    command: list[str] = []

    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.tmp, True)
        self.project = Project(self.tmp / "project")

    def tearDown(self):
        shutil.rmtree(self.tmp, ignore_errors=True)

    def run_hook(self, payload: dict, project: Project | None = None, env_root: bool = True,
                 cwd: Path | None = None) -> subprocess.CompletedProcess:
        project = project or self.project
        payload = {"session_id": "s1", "hook_event_name": "PreToolUse", "cwd": str(cwd or project.root),
                   "transcript_path": str(project.transcript), "tool_use_id": "t1", **payload}
        env = {k: v for k, v in os.environ.items() if k not in ("CLAUDE_PROJECT_DIR", "HARNESS_DIR")}
        if env_root:
            env["CLAUDE_PROJECT_DIR"] = str(project.root)
        return subprocess.run(self.command, input=json.dumps(payload), capture_output=True, text=True,
                              cwd=cwd or project.root, env=env, timeout=60)

    def refactor(self, category: str = "refactor") -> None:
        self.project.remember(card_answer(CARD_ID, KEY, category))

    def assert_blocked(self, result: subprocess.CompletedProcess, path: str = TEST_FILE, status: str = "modified") -> None:
        self.assertEqual(result.returncode, 2, result.stderr + result.stdout)
        self.assertIn(KEY, result.stderr)
        self.assertIn(f"{path} ({status})", result.stderr)
        self.assertIn("reclassify", result.stderr)

    def assert_passes(self, result: subprocess.CompletedProcess) -> None:
        self.assertEqual(result.returncode, 0, result.stderr + result.stdout)
        self.assertEqual(result.stderr.strip(), "")
        self.assertEqual(result.stdout.strip(), "")

    # --- the block, and what lifts it

    def test_a_refactor_that_modifies_an_existing_test_is_blocked(self):
        self.project.write("src/a.ts", "export const a = 2\n")
        self.project.write(TEST_FILE, "test('a', () => { expect(1).toBe(1) })\n")
        self.project.commit(f"refactor(x): reshape a ({KEY})")
        self.refactor()
        self.assert_blocked(self.run_hook(move()))

    def test_a_deleted_existing_test_is_blocked(self):
        (self.project.root / TEST_FILE).unlink()
        self.project.commit(f"refactor(x): drop a test ({KEY})")
        self.refactor()
        self.assert_blocked(self.run_hook(move()), status="deleted")

    def test_a_renamed_existing_test_is_blocked(self):
        git(self.project.root, "mv", TEST_FILE, "src/b.test.ts")
        self.project.commit(f"refactor(x): rename a test ({KEY})")
        self.refactor()
        self.assert_blocked(self.run_hook(move()), status="renamed")

    def test_a_modification_in_a_later_commit_of_the_card_is_blocked(self):
        self.project.write("src/a.ts", "export const a = 2\n")
        self.project.commit(f"refactor(x): reshape a ({KEY})")
        self.project.write(TEST_FILE, "test('renamed', () => {})\n")
        self.project.commit(f"refactor(x): follow up ({KEY})")
        self.refactor()
        self.assert_blocked(self.run_hook(move()))

    def test_it_passes_once_the_test_is_restored(self):
        self.project.write(TEST_FILE, "changed\n")
        self.project.commit(f"refactor(x): reshape a ({KEY})")
        git(self.project.root, "checkout", "HEAD~1", "--", TEST_FILE)
        self.project.commit(f"refactor(x): restore the test ({KEY})")
        self.refactor()
        self.assert_passes(self.run_hook(move()))

    def test_adding_a_test_and_editing_the_cards_own_test_pass(self):
        self.project.write("src/new.test.ts", "test('new', () => {})\n")
        self.project.commit(f"refactor(x): add a test ({KEY})")
        self.project.write("src/new.test.ts", "test('new', () => { expect(1).toBe(1) })\n")
        self.project.commit(f"refactor(x): grow it ({KEY})")
        self.refactor()
        self.assert_passes(self.run_hook(move()))

    def test_a_change_to_production_code_only_passes(self):
        self.project.write("src/a.ts", "export const a = 2\n")
        self.project.commit(f"refactor(x): reshape a ({KEY})")
        self.refactor()
        self.assert_passes(self.run_hook(move()))

    def test_another_cards_commit_and_a_merge_do_not_count(self):
        self.project.write(TEST_FILE, "another card\n")
        self.project.commit("fix(x): another card (JAVA-70)")
        self.project.write("src/a.ts", "export const a = 2\n")
        self.project.commit(f"refactor(x): reshape a ({KEY})")
        self.refactor()
        self.assert_passes(self.run_hook(move()))

    # --- only a refactor, and only an Officium move to review

    def test_other_categories_pass(self):
        self.project.write(TEST_FILE, "changed\n")
        self.project.commit(f"fix(x): change the test ({KEY})")
        self.refactor("bug")
        self.assert_passes(self.run_hook(move()))

    def test_no_category_in_the_transcript_passes(self):
        self.project.write(TEST_FILE, "changed\n")
        self.project.commit(f"refactor(x): change the test ({KEY})")
        self.assert_passes(self.run_hook(move()))

    def test_the_last_category_wins(self):
        self.project.write(TEST_FILE, "changed\n")
        self.project.commit(f"refactor(x): change the test ({KEY})")
        self.project.remember(card_answer(CARD_ID, KEY, "refactor"), card_answer(CARD_ID, KEY, "bug", escaped=False))
        self.assert_passes(self.run_hook(move()))

    def test_other_operations_statuses_and_tools_pass(self):
        self.project.write(TEST_FILE, "changed\n")
        self.project.commit(f"refactor(x): change the test ({KEY})")
        self.refactor()
        self.assert_passes(self.run_hook(move(status="doing")))
        self.assert_passes(self.run_hook(move(operation="cards.update")))
        self.assert_passes(self.run_hook(move(tool="mcp__other__query")))
        self.assert_passes(self.run_hook({"tool_name": "Bash", "tool_input": {"command": "cards.move review"}}))

    def test_a_completed_checkpoint_is_the_sweeps_move_to_review(self):
        self.project.write(TEST_FILE, "changed\n")
        self.project.commit(f"refactor(x): change the test ({KEY})")
        self.refactor()
        self.assert_blocked(self.run_hook(checkpoint("completed", note="done")))

    def test_a_checkpoint_that_is_not_completed_passes(self):
        self.project.write(TEST_FILE, "changed\n")
        self.project.commit(f"refactor(x): change the test ({KEY})")
        self.refactor()
        self.assert_passes(self.run_hook(checkpoint("in_progress")))

    def test_a_completed_checkpoint_of_another_category_passes(self):
        self.project.write(TEST_FILE, "changed\n")
        self.project.commit(f"fix(x): change the test ({KEY})")
        self.refactor("feature")
        self.assert_passes(self.run_hook(checkpoint("completed")))

    def test_the_server_name_comes_from_the_config(self):
        project = Project(self.tmp / "custom", {"mcpServer": "tracker", "keyPrefix": "JAVA"})
        project.write(TEST_FILE, "changed\n")
        project.commit(f"refactor(x): change the test ({KEY})")
        project.remember(card_answer(CARD_ID, KEY, "refactor"))
        self.assert_blocked(self.run_hook(move(tool="mcp__tracker__query"), project))
        self.assert_passes(self.run_hook(move(), project))

    def test_the_card_can_come_in_the_params(self):
        self.project.write(TEST_FILE, "changed\n")
        self.project.commit(f"refactor(x): change the test ({KEY})")
        self.project.remember(card_answer(OTHER_ID, KEY, "refactor"))
        self.assert_blocked(self.run_hook(move(card_id=OTHER_ID, cardKey=KEY)))

    # --- it fails open

    def test_no_config_passes(self):
        project = Project(self.tmp / "bare", config=False)
        project.write(TEST_FILE, "changed\n")
        project.commit(f"refactor(x): change the test ({KEY})")
        project.remember(card_answer(CARD_ID, KEY, "refactor"))
        self.assert_passes(self.run_hook(move(), project))

    def test_no_script_passes(self):
        self.project.write(TEST_FILE, "changed\n")
        self.project.commit(f"refactor(x): change the test ({KEY})")
        self.refactor()
        shutil.rmtree(self.project.root / ".harness" / "skills")
        self.assert_passes(self.run_hook(move()))

    def test_no_commits_for_the_card_passes(self):
        self.refactor()
        self.assert_passes(self.run_hook(move()))

    def test_no_project_passes(self):
        outside = self.tmp / "outside"
        outside.mkdir()
        self.project.write(TEST_FILE, "changed\n")
        self.project.commit(f"refactor(x): change the test ({KEY})")
        self.refactor()
        self.assert_passes(self.run_hook(move(), env_root=False, cwd=outside))

    def test_the_project_root_comes_from_git_without_the_variable(self):
        self.project.write(TEST_FILE, "changed\n")
        self.project.commit(f"refactor(x): change the test ({KEY})")
        self.refactor()
        self.assert_blocked(self.run_hook(move(), env_root=False, cwd=self.project.root / "src"))


@unittest.skipUnless(shutil.which("bash"), "bash is not on PATH")
class Bash(Runner, unittest.TestCase):
    command = ["bash", str(HOOK.with_suffix(".sh"))]


@unittest.skipUnless(shutil.which("pwsh"), "pwsh is not on PATH: the .ps1 twin is not exercised here")
class PowerShell(Runner, unittest.TestCase):
    command = ["pwsh", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", str(HOOK.with_suffix(".ps1"))]


class Script(unittest.TestCase):
    def test_the_report_lists_the_card_its_base_and_the_files(self):
        tmp = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, tmp, True)
        project = Project(tmp / "project")
        project.write(TEST_FILE, "changed\n")
        project.commit(f"refactor(x): change the test ({KEY})")
        project.remember(card_answer(CARD_ID, KEY, "refactor"))
        env = {**os.environ, "CLAUDE_PROJECT_DIR": str(project.root)}
        out = subprocess.run(["python3", str(project.root / ".harness/skills/backlog/scripts/refactor_tests.py"), "check",
                              "--card", KEY, "--transcript", str(project.transcript)],
                             capture_output=True, text=True, cwd=project.root, env=env, timeout=60)
        report = json.loads(out.stdout)
        self.assertEqual((report["key"], report["category"]), (KEY, "refactor"))
        self.assertEqual(report["files"], [{"path": TEST_FILE, "status": "modified"}])
        self.assertEqual(report["base"], git(project.root, "rev-parse", "HEAD~1").strip())


class Manifest(unittest.TestCase):
    def test_it_runs_before_every_tool_sends_nothing_and_ships_in_the_officium_preset(self):
        manifest = json.loads(HOOK.with_suffix(".json").read_text(encoding="utf-8"))
        self.assertEqual((manifest["event"], manifest["tools"], manifest["sends"]), ("preTool", ["any"], None))
        for suffix in (".sh", ".ps1", ".md"):
            self.assertTrue(HOOK.with_suffix(suffix).is_file(), suffix)
        preset = json.loads((REPO / "market" / "presets" / "officium.json").read_text(encoding="utf-8"))
        self.assertIn("officium-refactor-tests", [item["key"] for item in preset["items"]])

    def test_the_backlog_skill_and_its_officium_adapter_name_the_hook_and_both_triggers(self):
        skill = (REPO / "skills" / "backlog" / "SKILL.md").read_text(encoding="utf-8")
        adapter = (REPO / "skills" / "backlog" / "references" / "adapter-officium.md").read_text(encoding="utf-8")
        self.assertIn("officium-refactor-tests", skill)
        self.assertIn("officium-refactor-tests", adapter)
        paragraph = adapter[adapter.index("officium-refactor-tests"):].split("\n- **")[0]
        self.assertIn("cards.move", paragraph)
        self.assertIn("cards.setCheckpoint", paragraph)


if __name__ == "__main__":
    unittest.main()
