"""javadaba_local against a fake MCP server. Run: python3 -m unittest discover -s local/tests"""
from __future__ import annotations

import json
import sys
import shutil
import tempfile
import threading
import unittest
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from javadaba_local import __main__ as cli, checks, steps  # noqa: E402
from javadaba_local.mcp import McpClient, McpError  # noqa: E402


class Fake:
    """An in-memory Local server: records every operation it was asked to run."""

    def __init__(self, token: str = ""):
        self.token, self.calls, self.projects, self.harness = token, [], [], []

    def handle(self, op: str, params: dict):
        self.calls.append(op)
        if op == "projects.list":
            return self.projects
        if op == "projects.create":
            self.projects.append({"id": "p1", "name": params["name"]})
            return {"id": "p1"}
        if op == "harness.projects":
            return self.harness
        if op == "harness.project.create":
            self.harness.append({"id": "h1", "name": params["name"], "items": []})
            return {"id": "h1"}
        if op == "harness.project":
            found = next(p for p in self.harness if p["id"] == params["projectId"])
            return {"project": {"id": found["id"], "revision": 1}, "items": found["items"]}
        if op == "harness.preset.apply":
            self.harness[0]["items"].append({"key": "backlog"})
            return {}
        if op == "harness.bootstrap":
            return {"commands": ["echo pulled"]}
        raise AssertionError(op)


def serve(fake: Fake):
    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *_):
            pass

        def do_POST(self):
            body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
            if fake.token and self.headers.get("Authorization") != f"Bearer {fake.token}":
                self.send_response(401)
                self.end_headers()
                return
            result = {}
            if body["method"] == "tools/call":
                args = body["params"]["arguments"]
                text = json.dumps(fake.handle(args["operation"], args["params"]))
                result = {"content": [{"type": "text", "text": text}]}
            data = json.dumps({"jsonrpc": "2.0", "id": body["id"], "result": result}).encode()
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.end_headers()
            self.wfile.write(data)

    server = HTTPServer(("127.0.0.1", 0), Handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    return server, f"http://127.0.0.1:{server.server_port}/mcp"


class SetupSteps(unittest.TestCase):
    def setUp(self):
        self.fake = Fake()
        self.server, self.url = serve(self.fake)
        self.addCleanup(self.server.shutdown)

    def test_a_rerun_creates_nothing_twice(self):
        client = McpClient(self.url)
        for _ in range(2):
            steps.ensure_project(client, "demo", "DM")
            detail = steps.ensure_harness_project(client, "demo")
            steps.apply_preset(client, detail)
        self.assertEqual(1, self.fake.calls.count("projects.create"))
        self.assertEqual(1, self.fake.calls.count("harness.project.create"))
        self.assertEqual(1, self.fake.calls.count("harness.preset.apply"))

    def test_bootstrap_commands_come_from_the_server(self):
        self.assertEqual(["echo pulled"], steps.bootstrap_commands(McpClient(self.url), "h1"))

    def test_a_wrong_token_is_a_named_error(self):
        fake = Fake("secret")
        server, url = serve(fake)
        self.addCleanup(server.shutdown)
        with self.assertRaises(McpError) as caught:
            McpClient(url, "wrong").call("projects.list")
        self.assertIn("401", str(caught.exception))

    def test_unreachable_server_is_named(self):
        with self.assertRaises(McpError):
            McpClient("http://127.0.0.1:1/mcp", timeout=1).call("projects.list")


class SetupSafety(unittest.TestCase):
    def opts(self, **kw):
        tmp = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, tmp, True)
        return steps.Options(tmp / "install", tmp / "repo", **kw)

    def test_no_answer_means_zero_writes(self):
        opts = self.opts()
        ran = []

        def runner(args, timeout=20.0, cwd=None):
            ran.append(args)
            return 0, ""
        code = cli.run_setup(opts, runner, ask=lambda _: "n")
        self.assertEqual(0, code)
        self.assertFalse((opts.install_dir / ".env").exists())
        self.assertTrue(all(a[:2] in (["docker", "info"], ["docker", "compose"]) for a in ran))
        self.assertFalse(any("up" in a for a in ran))

    def test_yes_never_consents_hooks(self):
        opts = self.opts(yes=True)
        self.assertTrue(steps.confirm(["x"], True))
        self.assertNotIn("--consented", " ".join(steps.plan(opts, True, True)))
        self.assertNotIn("--consented", Path(cli.__file__).read_text().replace("never consents", ""))

    def test_env_keeps_its_secrets_on_rerun(self):
        opts = self.opts()
        path = opts.install_dir / ".env"
        first = steps.write_env(path, opts)
        second = steps.write_env(path, opts)
        self.assertEqual(first["OFFICIUM_LOCAL_TOKEN"], second["OFFICIUM_LOCAL_TOKEN"])
        self.assertEqual(0o600, path.stat().st_mode & 0o777)


class Doctor(unittest.TestCase):
    def test_a_foreign_compose_project_is_named_with_its_fix(self):
        runner = lambda args, timeout=20.0: (0, "other-stack")  # noqa: E731
        found = checks.port_checks(probe=lambda p: p == 8190, runner=runner)
        bad = [c for c in found if not c.ok]
        self.assertEqual(1, len(bad))
        self.assertIn("docker compose -p other-stack down", bad[0].fix)

    def test_our_own_stack_on_a_port_is_fine(self):
        runner = lambda args, timeout=20.0: (0, checks.PROJECT)  # noqa: E731
        self.assertTrue(all(c.ok for c in checks.port_checks(probe=lambda p: True, runner=runner)))

    def test_docker_down_says_how_to_start_it(self):
        found = checks.docker_check(lambda args, timeout=20.0: (1, ""))
        self.assertFalse(found[0].ok)
        self.assertIn("start Docker", found[0].fix)

    def test_windows_needs_git_bash_not_wsl(self):
        self.assertFalse(checks.shell_check("win32", which=lambda _: None)[0].ok)

    def test_report_exit_code_follows_failures(self):
        self.assertEqual(1, checks.report([checks.Check("a", False, "fix it")])[1])
        self.assertEqual(0, checks.report([checks.Check("a", True)])[1])


if __name__ == "__main__":
    unittest.main()
