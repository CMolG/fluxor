"""The review's defects of card://JAVA-2148, each pinned: the pipe, the tokens, localTool, doctor as a whole."""
from __future__ import annotations

import json
import subprocess
import sys
import shutil
import tempfile
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
sys.path.insert(0, str(Path(__file__).resolve().parent))

from javadaba_local import __main__ as cli, checks, steps  # noqa: E402
from javadaba_local.mcp import McpError  # noqa: E402
from test_setup import Fake, serve  # noqa: E402

LOCAL = Path(__file__).resolve().parents[1]


class PipedInstall(unittest.TestCase):
    def test_a_piped_stdin_never_raises_eoferror(self):
        """`curl ... | sh` leaves stdin at EOF: the question must come from the terminal or fail in one line."""
        code = "from javadaba_local.ask import ask, NoTerminal\ntry:\n    ask('?')\nexcept NoTerminal as e:\n    print('NOTERM', e)\n"
        done = subprocess.run([sys.executable, "-c", code], cwd=LOCAL, stdin=subprocess.DEVNULL, capture_output=True,
                              text=True, start_new_session=True, timeout=30)
        self.assertNotIn("EOFError", done.stderr)
        self.assertIn("NOTERM", done.stdout)
        self.assertIn("--yes", done.stdout)

    def test_setup_without_a_terminal_changes_nothing_and_names_yes(self):
        tmp = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, tmp, True)
        opts = steps.Options(tmp / "install", tmp / "repo")
        ok = lambda args, timeout=20.0: (0, "")  # noqa: E731

        def no_terminal(_):
            raise cli.NoTerminal("no terminal to ask on; run again with --yes")
        self.assertEqual(1, cli.run_setup(opts, ok, ask=no_terminal))
        self.assertFalse((opts.install_dir / ".env").exists())


class TokenPerServer(unittest.TestCase):
    def test_each_server_gets_its_own_token(self):
        servers = {}
        for name in ("Officium", "Fluxor"):
            fake = Fake(f"token-{name}")
            server, url = serve(fake)
            self.addCleanup(server.shutdown)
            servers[name] = {"ready": url, "service": name, "mcp": url}
        tokens = {"Officium": "token-Officium", "Fluxor": "token-Fluxor"}
        self.assertTrue(all(c.ok for c in checks.api_checks(servers, tokens, probe=lambda _: True)))
        swapped = {"Officium": "token-Fluxor", "Fluxor": "token-Officium"}
        self.assertFalse(any(c.ok for c in checks.api_checks(servers, swapped, probe=lambda _: True) if "MCP" in c.name))


class RecordedTool(unittest.TestCase):
    def test_setup_records_the_tool_where_fluxor_sync_looks(self):
        repo = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, repo, True)
        (repo / ".harness").mkdir()
        (repo / ".harness" / "fluxor.json").write_text(json.dumps({"projectId": "x"}))
        tool = repo / "javadaba-local.pyz"
        tool.write_text("")
        steps.record_tool(repo, tool)
        config = json.loads((repo / ".harness" / "fluxor.json").read_text())
        self.assertEqual(str(tool), config["localTool"])
        self.assertEqual("x", config["projectId"])

    def test_fluxor_sync_dispatch_finds_the_recorded_tool(self):
        sync = Path(__file__).resolve().parents[6] / "packages/fluxor-market/tools/fluxor_sync.py"
        if not sync.is_file():
            self.skipTest("runs from the monorepo only")
        repo = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, repo, True)
        (repo / ".harness").mkdir()
        out = repo / "out.txt"
        tool = repo / "tool.py"
        tool.write_text(f"import sys, pathlib\npathlib.Path({str(out)!r}).write_text(sys.argv[1])\n")
        (repo / ".harness" / "fluxor.json").write_text(json.dumps({}))
        steps.record_tool(repo, tool)
        env = {k: v for k, v in __import__("os").environ.items() if k != "JAVADABA_LOCAL_PYZ"}
        done = subprocess.run([sys.executable, str(sync), "--root", str(repo), "doctor"], capture_output=True, text=True,
                              env=env, timeout=60)
        self.assertEqual(0, done.returncode, done.stderr)
        self.assertEqual("doctor", out.read_text())


class CodexAndWriter(unittest.TestCase):
    def test_codex_gets_both_servers_once(self):
        tmp = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, tmp, True)
        opts = steps.Options(tmp / "i", tmp / "r")
        env = {"OFFICIUM_LOCAL_TOKEN": "a", "FLUXOR_LOCAL_TOKEN": "b"}
        codex = tmp / ".codex"
        self.assertFalse(steps.codex_register(env, opts, codex))
        codex.mkdir()
        self.assertTrue(steps.codex_register(env, opts, codex))
        self.assertFalse(steps.codex_register(env, opts, codex))
        text = (codex / "config.toml").read_text()
        self.assertIn("officium-local", text)
        self.assertIn("fluxor-local", text)
        self.assertEqual(1, text.count("[mcp_servers.fluxor-local]"))

    def test_writer_check_runs_and_compares_the_served_writer(self):
        root = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, root, True)
        (root / ".harness" / "bin").mkdir(parents=True)
        (root / ".harness" / "bin" / "fluxor-sync.py").write_bytes(b"same")
        self.assertTrue(checks.writer_checks(root, 1, fetch=lambda _: b"same")[0].ok)
        self.assertFalse(checks.writer_checks(root, 1, fetch=lambda _: b"other")[0].ok)


class DoctorAsAWhole(unittest.TestCase):
    """The three acceptance cases, each through run_doctor: a red check means a non-zero exit."""

    def run_doctor(self, **overrides):
        tmp = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, tmp, True)
        opts = steps.Options(tmp / "i", tmp / "r")
        green = {"docker_check": [checks.Check("Docker", True)], "port_checks": [checks.Check("ports", True)],
                 "api_checks": [checks.Check("APIs", True)], "harness_checks": [checks.Check("hooks are consented", True)],
                 "writer_checks": [], "shell_check": [checks.Check("shell", True)]}
        green.update(overrides)
        patches = [mock.patch.object(checks, name, return_value=value) for name, value in green.items()]
        for patch in patches:
            patch.start()
            self.addCleanup(patch.stop)
        with mock.patch("builtins.print"):
            return cli.run_doctor(opts, tmp / "r")

    def test_healthy_is_zero(self):
        self.assertEqual(0, self.run_doctor())

    def test_docker_stopped_is_non_zero(self):
        self.assertEqual(1, self.run_doctor(docker_check=[checks.Check("Docker is running", False, "start it")]))

    def test_a_port_taken_is_non_zero(self):
        self.assertEqual(1, self.run_doctor(port_checks=[checks.Check("port 8190 is free", False, "stop it")]))

    def test_a_hook_not_consented_is_non_zero(self):
        self.assertEqual(1, self.run_doctor(harness_checks=[checks.Check("hooks are consented", False, "approve")]))


if __name__ == "__main__":
    unittest.main()
