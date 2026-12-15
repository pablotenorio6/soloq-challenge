"""Runs the node tests of the web code (tests/web/*.test.mjs). No network."""
from __future__ import annotations

import shutil
import subprocess
import unittest
from pathlib import Path

WEB = Path(__file__).resolve().parent / "web"


@unittest.skipUnless(shutil.which("node"), "node not found")
class WebTest(unittest.TestCase):
    def test_node_suites(self) -> None:
        for path in sorted(WEB.glob("*.test.mjs")):
            with self.subTest(path.name):
                result = subprocess.run(["node", "--test", str(path)], capture_output=True, text=True,
                                        encoding="utf-8", timeout=120, check=False)
                self.assertEqual(result.returncode, 0, result.stdout + result.stderr)


if __name__ == "__main__":
    unittest.main()
