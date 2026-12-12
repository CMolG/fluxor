"""`doctor`: each check answers {name, ok, fix}; a red one names the command that mends it."""
from __future__ import annotations

import hashlib
import json
import os
import shutil
import socket
import subprocess
import sys
import urllib.error
import urllib.request
from dataclasses import dataclass
from pathlib import Path

from .mcp import McpClient, McpError

PORTS = {"Officium API": 8190, "Officium board": 3190, "Fluxor API": 18191}
PROJECT = os.environ.get("JAVADABA_LOCAL_PROJECT", "javadaba-local")  # the smoke sets its own


@dataclass
class Check:
    name: str
    ok: bool
    fix: str = ""


def run(args: list[str], timeout: float = 20.0, cwd=None) -> tuple[int, str]:
    try:
        done = subprocess.run(args, capture_output=True, text=True, timeout=timeout, cwd=cwd)
    except (OSError, subprocess.SubprocessError) as exc:
        return 127, str(exc)
    return done.returncode, (done.stdout + done.stderr).strip()


def port_open(port: int) -> bool:
    with socket.socket() as probe:
        probe.settimeout(0.5)
        return probe.connect_ex(("127.0.0.1", port)) == 0


def docker_check(runner=run) -> list[Check]:
    code, _ = runner(["docker", "info"])
    if code != 0:
        return [Check("Docker is running", False, "start Docker Desktop (or `sudo systemctl start docker`), then run doctor again")]
    code, _ = runner(["docker", "compose", "version"])
    return [Check("Docker is running", True), Check("Docker Compose v2", code == 0,
            "install the Compose plugin: https://docs.docker.com/compose/install/")]


def holder(port: int, runner=run) -> str:
    """The compose project that publishes `port`, or "" when something else (or nothing) does."""
    _, out = runner(["docker", "ps", "--filter", f"publish={port}", "--format", '{{.Label "com.docker.compose.project"}}'])
    return out.splitlines()[0].strip() if out.strip() else ""


def port_checks(probe=port_open, runner=run) -> list[Check]:
    checks = []
    for name, port in PORTS.items():
        if not probe(port):
            checks.append(Check(f"port {port} ({name}) is free", True))
            continue
        owner = holder(port, runner)
        if owner == PROJECT:
            checks.append(Check(f"port {port} ({name}) is ours", True))
        elif owner:
            checks.append(Check(f"port {port} ({name}) is free", False,
                                f"another compose project holds it: `docker compose -p {owner} down`"))
        else:
            checks.append(Check(f"port {port} ({name}) is free", False,
                                f"something holds port {port}: stop it, or set its *_PORT in .env"))
    return checks


def ready(url: str) -> bool:
    try:
        with urllib.request.urlopen(url, timeout=3) as response:
            return response.status == 200
    except (urllib.error.URLError, OSError):
        return False


def api_checks(urls: dict, tokens: dict | None = None, probe=ready) -> list[Check]:
    checks = []
    for name, base in urls.items():
        up = probe(base["ready"])
        checks.append(Check(f"{name} is ready", up, f"`docker compose -p {PROJECT} logs {base['service']}`"))
        if not up:
            checks.append(Check(f"{name} MCP answers", False, f"fix {name} first"))
            continue
        try:
            McpClient(base["mcp"], (tokens or {}).get(name, "")).initialize()
            checks.append(Check(f"{name} MCP answers", True))
        except McpError as exc:
            checks.append(Check(f"{name} MCP answers", False, f"{exc}"))
    return checks


def harness_checks(root: Path, runner=run) -> list[Check]:
    """The pulled harness and the hooks still waiting for the person's consent (`fluxor-sync status`)."""
    if not (root / ".harness" / "harness.json").exists() and not (root / ".harness" / "fluxor.json").exists():
        return [Check("the harness is pulled here", False, "run `python javadaba-local.pyz setup` in this repository")]
    sync = root / ".harness" / "bin" / "fluxor-sync.py"
    if not sync.exists():
        return [Check("the harness is pulled here", True), Check("hooks are consented", False, "run `fluxor-sync pull`")]
    _, out = runner([sys.executable, str(sync), "--root", str(root), "status", "--offline"])
    waiting = "waiting for" in out.lower() or "not consented" in out.lower()
    return [Check("the harness is pulled here", True),
            Check("hooks are consented", not waiting, "ask to approve them: `fluxor-sync approve` lists what to say yes to")]


def shell_check(platform: str = sys.platform, which=shutil.which) -> list[Check]:
    if platform != "win32":
        return [Check("a POSIX shell for the hooks", which("bash") is not None, "install bash")]
    git_bash = which("git")
    ok = bool(git_bash) and Path(git_bash).parent.parent.joinpath("bin", "bash.exe").exists()
    return [Check("Git Bash for the hooks (not WSL's bash)", ok, "install Git for Windows: winget install Git.Git")]


def writer_sha_check(local_sha: str, server_sha: str) -> Check:
    return Check("fluxor-sync matches the Local Fluxor's", local_sha == server_sha,
                 "run `fluxor-sync pull` so the writer is the one this server serves")


def writer_checks(root: Path, fluxor_port: int, fetch=None) -> list[Check]:
    """Compares the pulled writer with the one the Local Fluxor serves; skipped until a harness is pulled."""
    local = root / ".harness" / "bin" / "fluxor-sync.py"
    if not local.is_file():
        return []
    url = f"http://127.0.0.1:{fluxor_port}/api/fluxor/v1/writer/fluxor-sync.py"
    try:
        served = (fetch or _fetch)(url)
    except (urllib.error.URLError, OSError):
        return [Check("fluxor-sync matches the Local Fluxor's", False, "the Local Fluxor did not serve its writer: fix Fluxor first")]
    return [writer_sha_check(hashlib.sha256(local.read_bytes()).hexdigest(), hashlib.sha256(served).hexdigest())]


def _fetch(url: str) -> bytes:
    with urllib.request.urlopen(url, timeout=5) as response:
        return response.read()


def report(checks: list[Check]) -> tuple[str, int]:
    lines = [("ok   " if c.ok else "FAIL ") + c.name + ("" if c.ok else f"\n     fix: {c.fix}") for c in checks]
    return "\n".join(lines), 0 if all(c.ok for c in checks) else 1


def json_of(checks: list[Check]) -> str:
    return json.dumps([c.__dict__ for c in checks])
