"""`setup`: every write is listed first, one yes covers the list, and a re-run creates nothing twice."""
from __future__ import annotations

import json
import os
import secrets
import time
from dataclasses import dataclass, field
from pathlib import Path

from .checks import PROJECT, docker_check, ready, run
from .mcp import McpClient, items

OFFICIUM_MCP = "http://127.0.0.1:{port}/officium/mcp"
FLUXOR_MCP = "http://127.0.0.1:{port}/api/fluxor/mcp"


@dataclass
class Options:
    install_dir: Path
    repo: Path
    name: str = "my-project"
    prefix: str = "MY"
    yes: bool = False
    officium_port: int = 8190
    board_port: int = 3190
    fluxor_port: int = 18191
    log: list = field(default_factory=list)

    def say(self, line: str) -> None:
        self.log.append(line)
        print(line)


def plan(opts: Options, has_claude: bool, has_codex: bool) -> list[str]:
    lines = [
        f"write {opts.install_dir / '.env'} with generated tokens (owner-only permissions)",
        f"start the containers: docker compose -p {PROJECT} up -d (Officium on {opts.officium_port}, Fluxor on {opts.fluxor_port})",
        f"create the Officium project '{opts.name}' ({opts.prefix}) if it does not exist",
        f"create the Fluxor harness project '{opts.name}' and apply the officium preset",
        f"pull the harness into {opts.repo}",
    ]
    lines.append("register both MCP servers in Claude Code" if has_claude else "print the two `claude mcp add` lines (claude is not on PATH)")
    if has_codex:
        lines.append("register both MCP servers in ~/.codex/config.toml")
    return lines


def confirm(lines: list[str], yes: bool, ask=input) -> bool:
    print("setup will do exactly this:")
    for i, line in enumerate(lines, 1):
        print(f"  {i}. {line}")
    if yes:
        return True
    return ask("Go ahead? [y/N] ").strip().lower() in ("y", "yes")


def read_env(path: Path) -> dict:
    if not path.exists():
        return {}
    pairs = (line.split("=", 1) for line in path.read_text().splitlines() if "=" in line and not line.startswith("#"))
    return {k.strip(): v.strip() for k, v in pairs}


def write_env(path: Path, opts: Options) -> dict:
    """Keeps the secrets of an existing .env, so a re-run never locks the person out of their data."""
    env = read_env(path)
    env.setdefault("LOCAL_DB_PASSWORD", secrets.token_urlsafe(18))
    env.setdefault("OFFICIUM_LOCAL_TOKEN", secrets.token_urlsafe(24))
    env.setdefault("FLUXOR_LOCAL_TOKEN", secrets.token_urlsafe(24))
    env.update(OFFICIUM_API_PORT=str(opts.officium_port), OFFICIUM_WEB_PORT=str(opts.board_port),
               FLUXOR_API_PORT=str(opts.fluxor_port))
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text("".join(f"{k}={v}\n" for k, v in env.items()))
    os.chmod(path, 0o600)
    return env


def compose_up(opts: Options, runner=run) -> None:
    code, out = runner(["docker", "compose", "-p", PROJECT, "--env-file", str(opts.install_dir / ".env"),
                        "-f", str(opts.install_dir / "docker-compose.yml"), "up", "-d"], timeout=900)
    if code != 0:
        raise RuntimeError(f"docker compose up failed:\n{out[-600:]}")


def wait_ready(urls: dict, ceiling: float = 600, probe=ready, sleep=time.sleep, now=time.monotonic) -> None:
    """Waits for each service; on the ceiling it names the one that is stuck."""
    deadline = now() + ceiling
    pending = dict(urls)
    while pending:
        pending = {name: url for name, url in pending.items() if not probe(url)}
        if pending and now() > deadline:
            raise RuntimeError(f"still not ready after {int(ceiling)}s: {', '.join(pending)}")
        if pending:
            sleep(3)


def ensure_project(client: McpClient, name: str, prefix: str) -> str:
    """The id of the Officium project called `name`, created once."""
    for project in items(client.call("projects.list")):
        if project.get("name") == name:
            return project["id"]
    return client.call("projects.create", {"name": name, "keyPrefix": prefix})["id"]


def ensure_harness_project(client: McpClient, name: str) -> dict:
    for project in items(client.call("harness.projects")):
        if project.get("name") == name:
            return client.call("harness.project", {"projectId": project["id"]})
    created = client.call("harness.project.create", {"name": name})
    return client.call("harness.project", {"projectId": created["id"]})


def apply_preset(client: McpClient, detail: dict, key: str = "officium") -> None:
    keys = {item.get("key") for item in detail.get("items", [])}
    if "backlog" in keys:
        return
    project = detail["project"]
    client.call("harness.preset.apply", {"projectId": project["id"], "key": key,
                                         "expectedRevision": project.get("revision", 0)})


def bootstrap_commands(client: McpClient, project_id: str) -> list[str]:
    answer = client.call("harness.bootstrap", {"projectId": project_id})
    commands = answer.get("commands", []) if isinstance(answer, dict) else answer
    return [c if isinstance(c, str) else c.get("command", "") for c in commands]


def mcp_registrations(env: dict, opts: Options) -> list[list[str]]:
    def add(name: str, url: str, token: str) -> list[str]:
        return ["claude", "mcp", "add", "--transport", "http", name, url, "--header", f"Authorization: Bearer {token}"]
    return [add("officium-local", OFFICIUM_MCP.format(port=opts.officium_port), env["OFFICIUM_LOCAL_TOKEN"]),
            add("fluxor-local", FLUXOR_MCP.format(port=opts.fluxor_port), env["FLUXOR_LOCAL_TOKEN"])]


def preflight(runner=run) -> list[str]:
    return [c.fix for c in docker_check(runner) if not c.ok]


def record_tool(repo: Path, tool: Path | None) -> None:
    """Writes `localTool` into the repository's fluxor.json, which is where `fluxor-sync setup|doctor` look."""
    config = repo / ".harness" / "fluxor.json"
    if tool is None or not config.is_file():
        return
    data = json.loads(config.read_text(encoding="utf-8"))
    data["localTool"] = str(tool)
    config.write_text(json.dumps(data, indent=2) + "\n", encoding="utf-8")


def codex_block(env: dict, opts: Options) -> str:
    return (f'\n[mcp_servers.officium-local]\nurl = "{OFFICIUM_MCP.format(port=opts.officium_port)}"\n'
            f'http_headers = {{ Authorization = "Bearer {env["OFFICIUM_LOCAL_TOKEN"]}" }}\n'
            f'\n[mcp_servers.fluxor-local]\nurl = "{FLUXOR_MCP.format(port=opts.fluxor_port)}"\n'
            f'http_headers = {{ Authorization = "Bearer {env["FLUXOR_LOCAL_TOKEN"]}" }}\n')


def codex_register(env: dict, opts: Options, codex_dir: Path) -> bool:
    """Appends both servers to ~/.codex/config.toml once (the plan listed it, so the yes covered it)."""
    if not codex_dir.is_dir():
        return False
    config = codex_dir / "config.toml"
    text = config.read_text(encoding="utf-8") if config.is_file() else ""
    if "mcp_servers.officium-local" in text:
        return False
    config.write_text(text + codex_block(env, opts), encoding="utf-8")
    os.chmod(config, 0o600)
    return True
