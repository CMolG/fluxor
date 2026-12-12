"""The one question setup asks. It reads the terminal, not stdin: under `curl ... | sh` stdin is the script."""
from __future__ import annotations

import os
import sys


class NoTerminal(Exception):
    """There is nobody to ask: no terminal is attached."""


def _tty_line(prompt: str) -> str:
    device = "CONIN$" if os.name == "nt" else "/dev/tty"
    try:
        with open(device, "r") as tty:
            sys.stdout.write(prompt)
            sys.stdout.flush()
            return tty.readline()
    except OSError as exc:
        raise NoTerminal("no terminal to ask on; run again with --yes to accept the listed steps") from exc


def ask(prompt: str) -> str:
    """The answer from the terminal; stdin only when it is itself a terminal or the only source in tests."""
    if sys.stdin.isatty():
        return input(prompt)
    return _tty_line(prompt)
