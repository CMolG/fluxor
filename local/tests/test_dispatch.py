"""fluxor-sync setup|doctor only dispatch to the recorded javadaba-local.pyz."""
from __future__ import annotations

import importlib.util
import os
import tempfile
import unittest
from pathlib import Path

SYNC = Path(__file__).resolve().parents[6] / "packages/fluxor-market/tools/fluxor_sync.py"


def load():
    spec = importlib.util.spec_from_file_location("fluxor_sync", SYNC)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


@unittest.skipUnless(SYNC.is_file(), "runs from the monorepo only")
class Dispatch(unittest.TestCase):
    def test_no_tool_prints_the_fetch_line_and_fails(self):
        os.environ.pop("JAVADABA_LOCAL_PYZ", None)
        with tempfile.TemporaryDirectory() as root:
            self.assertEqual(load().main(["--root", root, "doctor"]), 1)

    def test_a_recorded_tool_runs_with_the_command(self):
        with tempfile.TemporaryDirectory() as root:
            tool = Path(root) / "tool.py"
            out = Path(root) / "out.txt"
            tool.write_text("import sys, pathlib\npathlib.Path(%r).write_text(' '.join(sys.argv[1:3]))\n" % str(out))
            os.environ["JAVADABA_LOCAL_PYZ"] = str(tool)
            try:
                self.assertEqual(load().main(["--root", root, "setup"]), 0)
            finally:
                os.environ.pop("JAVADABA_LOCAL_PYZ")
            self.assertEqual(out.read_text(), f"setup --repo")


if __name__ == "__main__":
    unittest.main()
