"""tools/fluxor_sync.py: a Windows pull of a WSL project runs inside the distro (card://JAVA-2748).

Windows Python reads a WSL tree over 9P, one round trip per stat, open and read: 7 s for an up-to-date pull on an
idle machine, 201 s while the loop tests. The writer hands the pull to the distro, and runs it here when it cannot.
Run: python3 -m unittest tools.tests.test_fluxor_sync_wsl_pull
"""
from __future__ import annotations

import io
import json
import os
import runpy
import subprocess
import sys
import tempfile
import unittest
from contextlib import redirect_stderr, redirect_stdout
from pathlib import Path
from unittest import mock

REPO = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(REPO / "tools"))
import fluxor_sync  # noqa: E402

ROOT = Path(r"\\wsl.localhost\Ubuntu\home\me\project")
WRITER = r"\\wsl.localhost\Ubuntu\home\me\project\.harness\bin\fluxor-sync.py"
CONFIG = str(REPO / "fixture-token-store")


class FakeRun:
    """subprocess.run as wsl.exe would answer it, recording what it was asked."""

    def __init__(self, code: int = 0, out: bytes = b"", err: bytes = b"", raises: Exception | None = None):
        self.code, self.out, self.err, self.raises = code, out, err, raises
        self.calls: list[tuple[list[str], dict]] = []

    def __call__(self, command, **kwargs):
        self.calls.append((command, kwargs))
        if self.raises:
            raise self.raises
        return subprocess.CompletedProcess(command, self.code, self.out, self.err)


class WslPullTest(unittest.TestCase):
    def setUp(self):
        clean = {k: v for k, v in os.environ.items() if k not in
                 ("FLUXOR_NO_WSL", "FLUXOR_HARNESS_DIR", "AUTOLOOP_SLOT", "FLUXOR_SERVER", "WSLENV")}
        self.enterContext(mock.patch.dict(os.environ, {**clean, "FLUXOR_CONFIG_DIR": CONFIG}, clear=True))
        self.enterContext(mock.patch.object(fluxor_sync, "escapes", return_value=False))
        self.enterContext(mock.patch.object(fluxor_sync, "read_config", return_value={}))

    def pull(self, run: FakeRun, root: Path = ROOT, writer: str = WRITER, windows: bool = True):
        out, err = io.StringIO(), io.StringIO()
        with redirect_stdout(out), redirect_stderr(err):
            code = fluxor_sync.wsl_pull(root, ["pull", "--print-packs"], run, windows, writer)
        return code, out.getvalue(), err.getvalue()

    def test_a_windows_pull_of_a_wsl_project_runs_the_project_writer_inside_its_distro(self):
        run = FakeRun(out=b"fluxor-sync: up to date (revision 82)\n")
        code, out, _ = self.pull(run)
        self.assertEqual(code, 0)
        self.assertEqual(out, "fluxor-sync: up to date (revision 82)\n")
        command, kwargs = run.calls[0]
        self.assertEqual(command, ["wsl.exe", "-d", "Ubuntu", "--cd", "/home/me/project", "--exec", "python3",
                                   "/home/me/project/.harness/bin/fluxor-sync.py", "--root", "/home/me/project",
                                   "pull", "--print-packs"])
        self.assertIs(kwargs["stdin"], subprocess.DEVNULL)
        self.assertEqual(kwargs["timeout"], fluxor_sync.WSL_PULL_TIMEOUT)

    def test_the_child_authenticates_with_the_windows_token_store_and_keeps_the_callers_wslenv(self):
        os.environ.update({"WSLENV": "USERPROFILE/p", "AUTOLOOP_SLOT": "3"})
        run = FakeRun()
        self.pull(run)
        env = run.calls[0][1]["env"]
        self.assertEqual(env["FLUXOR_CONFIG_DIR"], CONFIG)
        self.assertEqual(env["WSLENV"], "USERPROFILE/p:FLUXOR_CONFIG_DIR/p:FLUXOR_NO_WSL:FLUXOR_WSL_CHILD:AUTOLOOP_SLOT")
        self.assertEqual(env["FLUXOR_NO_WSL"], "1")
        self.assertEqual(env["AUTOLOOP_SLOT"], "3")

    def test_the_child_token_store_is_relative_to_the_windows_callers_directory(self):
        caller = Path(self.enterContext(tempfile.TemporaryDirectory())).resolve()
        self.addCleanup(os.chdir, Path.cwd())
        os.chdir(caller)
        with mock.patch.dict(os.environ, {"FLUXOR_CONFIG_DIR": "relative token store"}):
            run = FakeRun()
            self.assertEqual(self.pull(run), (0, "", ""))
        env = run.calls[0][1]["env"]
        self.assertEqual(env["FLUXOR_CONFIG_DIR"], str(caller / "relative token store"))
        self.assertIn("FLUXOR_CONFIG_DIR/p", env["WSLENV"].split(":"))

    def test_the_writers_own_failure_is_its_answer_with_its_exit_code(self):
        error = "fluxor-sync: no device token on this machine\n"
        run = FakeRun(code=1, err=(error + fluxor_sync.WSL_PULL_COMPLETE).encode())
        code, out, err = self.pull(run)
        self.assertEqual(code, 1)
        self.assertEqual(err, error)

    def test_a_wsl_that_cannot_run_the_writer_leaves_the_pull_to_this_process(self):
        cases = {
            "no wsl.exe": FakeRun(raises=FileNotFoundError("wsl.exe")),
            "a hung wsl": FakeRun(raises=subprocess.TimeoutExpired("wsl.exe", 90)),
            "no python3": FakeRun(code=1, err=b"execvpe(python3) failed: No such file or directory\n"),
            "no distro": FakeRun(code=4294967295, out="There is no distribution".encode("utf-16-le")),
            "a crash": FakeRun(code=1, err=b'Traceback:\n  File "/home/me/project/.harness/bin/fluxor-sync.py"\n'),
        }
        for name, run in cases.items():
            with self.subTest(name):
                code, out, err = self.pull(run)
                self.assertIsNone(code)
                self.assertEqual(out + err, "", "nothing of a failed hand-off reaches the session")

    def test_no_hand_off_off_windows_off_a_share_across_distros_or_when_turned_off(self):
        self.assertIsNone(self.pull(FakeRun(), windows=False)[0])
        self.assertIsNone(self.pull(FakeRun(), root=Path(r"C:\work\project"))[0])
        self.assertIsNone(self.pull(FakeRun(), writer=r"C:\Users\me\.config\fluxor\bin\fluxor-sync.py")[0])
        self.assertIsNone(self.pull(FakeRun(), writer=r"\\wsl$\Debian\home\me\fluxor-sync.py")[0])
        with mock.patch.dict(os.environ, {"FLUXOR_NO_WSL": "1"}):
            run = FakeRun()
            self.assertIsNone(self.pull(run)[0])
            self.assertEqual(run.calls, [])

    def test_the_legacy_wsl_dollar_share_and_its_case_are_the_same_distro(self):
        run = FakeRun()
        self.pull(run, root=Path(r"\\wsl$\Ubuntu\home\me\project"), writer=WRITER.replace("Ubuntu", "ubuntu"))
        self.assertEqual(run.calls[0][0][:3], ["wsl.exe", "-d", "Ubuntu"])


class WslPullCliTest(unittest.TestCase):
    def setUp(self):
        clean = {k: v for k, v in os.environ.items() if not k.startswith("FLUXOR_")}
        self.enterContext(mock.patch.dict(os.environ, {**clean, "FLUXOR_CONFIG_DIR": CONFIG}, clear=True))
        self.root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.addCleanup(fluxor_sync.use_layout, self.root)
        self.enterContext(mock.patch.object(fluxor_sync, "wsl_share", return_value=("Ubuntu", "/project")))
        self.parent_pull = self.enterContext(mock.patch.object(fluxor_sync, "pull", return_value=0))

    def cli(self, launch):
        delegate = fluxor_sync.wsl_pull
        out, err = io.StringIO(), io.StringIO()
        with mock.patch.object(fluxor_sync, "wsl_pull",
                               side_effect=lambda root, args: delegate(root, args, launch, windows=True)), \
                redirect_stdout(out), redirect_stderr(err):
            code = fluxor_sync.main(["--root", str(self.root), "pull", "--print-packs"])
        return code, out.getvalue(), err.getvalue()

    def test_effective_loopback_server_stays_in_windows(self):
        config = self.root / fluxor_sync.CONFIG
        config.parent.mkdir()
        cases = [("http://127.0.0.1:8088/api", ""),
                 ("https://example.test/api", "http://[::1]:8088/api"),
                 ("http://127.0.0.1:8088/api", "https://example.test/api"),
                 ("http://localhost.:8088/api", "")]
        for configured, override in cases:
            with self.subTest(configured=configured, override=override), \
                    mock.patch.dict(os.environ, {"FLUXOR_SERVER": override}):
                config.write_text(json.dumps({"server": configured}), encoding="utf-8")
                launch = FakeRun()
                self.parent_pull.reset_mock()
                self.assertEqual(self.cli(launch), (0, "", ""))
                if override.startswith("https:"):
                    self.assertEqual(len(launch.calls), 1)
                    self.parent_pull.assert_not_called()
                else:
                    self.assertEqual(len(launch.calls), 0)
                    self.parent_pull.assert_called_once_with(self.root.resolve(), False, False, True)

    def test_relative_harness_override_reaches_the_child_without_path_translation(self):
        with mock.patch.dict(os.environ, {"FLUXOR_HARNESS_DIR": "custom/harness", "WSLENV": "FLUXOR_HARNESS_DIR/p"}):
            launch = FakeRun()
            self.assertEqual(self.cli(launch), (0, "", ""))
        self.parent_pull.assert_not_called()
        env = launch.calls[0][1]["env"]
        self.assertIn("FLUXOR_HARNESS_DIR", env["WSLENV"].split(":"))
        self.assertNotIn("FLUXOR_HARNESS_DIR/p", env["WSLENV"].split(":"))
        self.assertEqual(env["FLUXOR_HARNESS_DIR"], "custom/harness")

    def test_a_crash_after_a_status_line_falls_back_once_and_discards_child_output(self):
        launch = FakeRun(code=1, out=b"fluxor-sync: up to date (revision 82)\n",
                         err=b"Traceback (most recent call last):\nOSError: machine copy failed\n")
        self.assertEqual(self.cli(launch), (0, "", ""))
        self.assertEqual(len(launch.calls), 1)
        self.parent_pull.assert_called_once_with(self.root.resolve(), False, False, True)

    def test_child_entry_point_marks_a_handled_pull_failure_and_parent_forwards_it(self):
        writer = fluxor_sync.__file__

        def launch(_command, *, env, **_kwargs):
            out, err = io.StringIO(), io.StringIO()
            with mock.patch.dict(os.environ, env, clear=True), \
                    mock.patch.object(sys, "argv", [writer, "--root", str(self.root), "pull"]), \
                    redirect_stdout(out), redirect_stderr(err), self.assertRaises(SystemExit) as exit_info:
                runpy.run_path(writer, run_name="__main__")
            return subprocess.CompletedProcess(_command, exit_info.exception.code,
                                               out.getvalue().encode(), err.getvalue().encode())

        code, out, err = self.cli(launch)
        self.assertEqual(code, 1)
        self.assertEqual(out, "")
        self.assertEqual(err, "fluxor-sync: .harness/fluxor.json names no project: run `fluxor-sync init` first\n")
        self.parent_pull.assert_not_called()


if __name__ == "__main__":
    unittest.main()
