"""`python javadaba-local.pyz setup|doctor`. Setup never answers the hook-consent question itself."""
from __future__ import annotations

import argparse
import shlex
import shutil
import sys
from pathlib import Path

from . import checks, steps
from .ask import NoTerminal, ask as ask_terminal
from .mcp import McpClient


def urls(opts: steps.Options) -> dict:
    return {
        "Officium": {"ready": f"http://127.0.0.1:{opts.officium_port}/q/health/ready", "service": "officium-api",
                     "mcp": steps.OFFICIUM_MCP.format(port=opts.officium_port)},
        "Fluxor": {"ready": f"http://127.0.0.1:{opts.fluxor_port}/q/health/ready", "service": "fluxor-api",
                   "mcp": steps.FLUXOR_MCP.format(port=opts.fluxor_port)},
    }


def run_setup(opts: steps.Options, runner=checks.run, ask=ask_terminal) -> int:
    problems = steps.preflight(runner)
    if problems:
        print("setup cannot start:\n  " + "\n  ".join(problems))
        return 1
    lines = steps.plan(opts, shutil.which("claude") is not None, shutil.which("codex") is not None)
    try:
        accepted = steps.confirm(lines, opts.yes, ask)
    except NoTerminal as exc:
        print(f"setup: {exc}. Nothing was changed.")
        return 1
    if not accepted:
        print("Nothing was changed.")
        return 0
    env = steps.write_env(opts.install_dir / ".env", opts)
    steps.compose_up(opts, runner)
    where = urls(opts)
    steps.wait_ready({n: u["ready"] for n, u in where.items()})
    officium = McpClient(where["Officium"]["mcp"], env["OFFICIUM_LOCAL_TOKEN"])
    fluxor = McpClient(where["Fluxor"]["mcp"], env["FLUXOR_LOCAL_TOKEN"])
    steps.ensure_project(officium, opts.name, opts.prefix)
    detail = steps.ensure_harness_project(fluxor, opts.name)
    steps.apply_preset(fluxor, detail)
    for command in steps.bootstrap_commands(fluxor, detail["project"]["id"]):
        code, out = runner(shlex.split(command), timeout=300, cwd=opts.repo)
        if code != 0:
            print(f"a harness step failed ({command}):\n{out[-400:]}")
            return 1
    for command in steps.mcp_registrations(env, opts):
        print("register: " + " ".join(command[:6]) + " ... (token in " + str(opts.install_dir / ".env") + ")")
        runner(command) if shutil.which("claude") else None
    steps.codex_register(env, opts, Path.home() / ".codex")
    steps.record_tool(opts.repo, Path(sys.argv[0]).resolve() if Path(sys.argv[0]).is_file() else None)
    print(f"Board: http://127.0.0.1:{opts.board_port}\nHooks are NOT approved yet. Review them with "
          "`fluxor-sync approve`, then approve what you accept.")
    return 0


def run_doctor(opts: steps.Options, root: Path) -> int:
    env = steps.read_env(opts.install_dir / ".env")
    where = urls(opts)
    found = (checks.docker_check() + checks.port_checks() + checks.api_checks(where, {"Officium": env.get("OFFICIUM_LOCAL_TOKEN", ""),
                                                  "Fluxor": env.get("FLUXOR_LOCAL_TOKEN", "")})
             + checks.harness_checks(root) + checks.writer_checks(root, opts.fluxor_port) + checks.shell_check())
    text, code = checks.report(found)
    print(text)
    return code


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="javadaba-local")
    parser.add_argument("command", choices=["setup", "doctor"])
    parser.add_argument("--yes", action="store_true", help="accept the listed steps (never approves hooks)")
    parser.add_argument("--dir", default=str(Path.home() / ".javadaba-local"))
    parser.add_argument("--repo", default=".")
    parser.add_argument("--name", default="my-project")
    parser.add_argument("--prefix", default="MY")
    args = parser.parse_args(argv)
    opts = steps.Options(Path(args.dir), Path(args.repo).resolve(), args.name, args.prefix, args.yes)
    return run_setup(opts) if args.command == "setup" else run_doctor(opts, opts.repo)


def cli() -> None:
    """The zipapp entry calls this bare, so the exit code has to be raised here."""
    sys.exit(main())


if __name__ == "__main__":
    cli()
