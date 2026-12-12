"""tools/fluxor_sync.py with a harness folder of the project's choosing (card://JAVA-2194): the
resolver (`FLUXOR_HARNESS_DIR`, then `.fluxor.local.json`, then `.harness`) and a whole pull into
`harness/` with Fluxor's own state in `harness.local/`, where no `.harness/` ever appears.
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
from unittest import mock

import test_fluxor_sync as base
from test_fluxor_sync import CODE, PROJECT, fluxor_sync

GIT = shutil.which("git")


def reset_layout():
    fluxor_sync._layout[:] = [fluxor_sync.DEFAULT_DIR] * 2


class Resolver(unittest.TestCase):
    def setUp(self):
        self.root = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.root, True)
        patcher = mock.patch.dict(os.environ)
        patcher.start()
        os.environ.pop("FLUXOR_HARNESS_DIR", None)
        self.addCleanup(patcher.stop)
        self.addCleanup(reset_layout)

    def point(self, **config):
        (self.root / ".fluxor.local.json").write_text(json.dumps(config))

    def layout(self):
        return fluxor_sync.harness_layout(self.root)

    def test_nothing_set_is_the_default_and_the_mapping_is_the_identity(self):
        self.assertEqual(self.layout(), (".harness", ".harness"))
        fluxor_sync.use_layout(self.root)
        self.assertEqual(fluxor_sync.phys(".harness/rules/a.md"), ".harness/rules/a.md")
        self.assertEqual(fluxor_sync.phys(".claude/rules/a.md"), ".claude/rules/a.md")

    def test_an_empty_variable_counts_as_unset(self):
        os.environ["FLUXOR_HARNESS_DIR"] = ""
        self.assertEqual(self.layout(), (".harness", ".harness"))

    def test_the_file_alone_and_the_local_folder_defaults_to_the_harness_folder(self):
        self.point(harnessDir="harness")
        self.assertEqual(self.layout(), ("harness", "harness"))
        self.point(harnessDir="harness", localDir="harness.local")
        self.assertEqual(self.layout(), ("harness", "harness.local"))

    def test_local_dir_alone_keeps_the_default_harness_folder(self):
        self.point(localDir="harness.local")
        self.assertEqual(self.layout(), (".harness", "harness.local"))

    def test_the_variable_beats_the_file(self):
        self.point(harnessDir="from-file", localDir="state")
        os.environ["FLUXOR_HARNESS_DIR"] = "from-env"
        self.assertEqual(self.layout(), ("from-env", "state"))

    def test_state_files_map_to_the_local_folder_and_the_rest_to_the_harness_folder(self):
        self.point(harnessDir="harness", localDir="harness.local")
        fluxor_sync.use_layout(self.root)
        self.assertEqual(fluxor_sync.phys(".harness/fluxor.json"), "harness.local/fluxor.json")
        self.assertEqual(fluxor_sync.phys(".harness/harness.lock.json"), "harness.local/harness.lock.json")
        self.assertEqual(fluxor_sync.phys(".harness/bin/fluxor-sync.py"), "harness.local/bin/fluxor-sync.py")
        self.assertEqual(fluxor_sync.phys(".harness/packs/p/core.md"), "harness.local/packs/p/core.md")
        self.assertEqual(fluxor_sync.phys(".harness/rules/a.md"), "harness/rules/a.md")
        self.assertEqual(fluxor_sync.phys(".harness/hooks/g.sh"), "harness/hooks/g.sh")
        self.assertEqual(fluxor_sync.phys("AGENTS.md"), "AGENTS.md")

    def test_a_bad_path_is_an_error_naming_where_it_came_from_never_a_silent_default(self):
        for bad in ("/etc", "../x", "a/../../x", ".git", ".git/hooks", "C:/x", "a\\b", "", 5):
            self.point(harnessDir=bad)
            with self.assertRaises(fluxor_sync.SyncError, msg=repr(bad)) as raised:
                self.layout()
            self.assertIn(".fluxor.local.json", str(raised.exception))
        os.environ["FLUXOR_HARNESS_DIR"] = "../x"
        with self.assertRaises(fluxor_sync.SyncError) as raised:
            self.layout()
        self.assertIn("FLUXOR_HARNESS_DIR", str(raised.exception))

    def test_a_malformed_or_wrongly_typed_file_is_an_error(self):
        (self.root / ".fluxor.local.json").write_text("{nope")
        with self.assertRaises(fluxor_sync.SyncError):
            self.layout()
        (self.root / ".fluxor.local.json").write_text("[]")
        with self.assertRaises(fluxor_sync.SyncError):
            self.layout()
        self.point(localDir=7)
        with self.assertRaises(fluxor_sync.SyncError):
            self.layout()

    @unittest.skipIf(os.name == "nt", "symlinks need privileges on Windows")
    def test_a_folder_that_is_a_symlink_out_of_the_project_is_refused(self):
        outside = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, outside, True)
        (self.root / "harness").symlink_to(outside)
        self.point(harnessDir="harness")
        with self.assertRaises(fluxor_sync.SyncError):
            self.layout()


@unittest.skipUnless(GIT, "needs git, whose exclude file the split layout fills")
class SplitLayout(unittest.TestCase):
    run_sync = base.Sync.run_sync
    read = base.Sync.read

    def setUp(self):
        base.Sync.setUp(self)
        self.addCleanup(reset_layout)
        subprocess.run([GIT, "init", "-q"], cwd=self.root, check=True)
        (self.root / ".fluxor.local.json").write_text(
            json.dumps({"harnessDir": "harness", "localDir": "harness.local"}))
        self.fluxor.hook("guard", "preTool", sh="#!/bin/sh\necho guard\n", tools="shell")
        self.fluxor.wiring(always=("english", "guard"))

    def init(self):
        code, out = self.run_sync("init", "--enroll", CODE, "--project", PROJECT, "--server", self.url)
        self.assertEqual(code, 0, out)
        return out

    def test_init_and_pull_write_into_the_harness_folder_and_never_create_dot_harness(self):
        self.init()

        self.assertEqual(self.read("harness/rules/english.md"), "Write everything in American English.\n")
        self.assertTrue((self.root / "harness/skills/research/SKILL.md").is_file())
        self.assertEqual(json.loads(self.read("harness.local/fluxor.json"))["projectId"], PROJECT)
        self.assertTrue((self.root / "harness.local/harness.lock.json").is_file())
        self.assertTrue((self.root / "harness.local/bin/fluxor-sync.py").is_file())
        self.assertFalse((self.root / ".harness").exists())
        self.assertIn("@harness.local/agents.md", self.read("AGENTS.md"))
        self.assertIn("@../harness/rules/english.md", self.read("harness.local/agents.md"))
        code, out = self.run_sync("pull")
        self.assertEqual(code, 0, out)
        self.assertFalse((self.root / ".harness").exists())

    def test_the_state_folder_and_the_pointer_are_excluded_from_git_and_the_harness_folder_is_not(self):
        self.init()

        exclude = (self.root / ".git/info/exclude").read_text()
        self.assertIn("/harness.local/*\n", exclude)
        self.assertIn("/.fluxor.local.json\n", exclude)
        self.assertNotIn("/harness/", exclude)
        status = subprocess.run([GIT, "status", "--porcelain", "-uall"], cwd=self.root, capture_output=True,
                                text=True, check=True).stdout
        self.assertIn("harness/rules/english.md", status)
        self.assertNotIn("harness.local", status)

    def test_an_approved_hook_runs_from_the_harness_folder_with_its_location_in_the_environment(self):
        self.init()
        code, out = self.run_sync("approve", "--consented", "guard")
        self.assertEqual(code, 0, out)

        local = json.dumps(json.loads(self.read(".claude/settings.local.json"))["hooks"]["PreToolUse"])
        self.assertIn('HARNESS_DIR=\\"$CLAUDE_PROJECT_DIR/harness\\" ', local)
        self.assertIn("harness/hooks/guard.sh", local)
        self.assertNotIn(".harness/", local)
        self.assertFalse((self.root / ".harness").exists())

    def test_declining_writes_the_decline_into_the_local_folder(self):
        code, out = self.run_sync("decline")
        self.assertEqual(code, 0, out)

        self.assertEqual(json.loads(self.read("harness.local/fluxor.json")), {"declined": True})
        self.assertFalse((self.root / ".harness").exists())

    def test_init_with_the_variable_records_the_pointer_file(self):
        (self.root / ".fluxor.local.json").unlink()
        with mock.patch.dict(os.environ, {"FLUXOR_HARNESS_DIR": "harness"}):
            self.init()
        self.assertEqual(json.loads(self.read(".fluxor.local.json")), {"harnessDir": "harness"})
        self.assertTrue((self.root / "harness/rules/english.md").is_file())
        self.assertFalse((self.root / ".harness").exists())
