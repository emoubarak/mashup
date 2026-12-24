"""The common verbs in a throwaway HOME with a fake systemctl, and config.toml."""
import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))
import settings  # noqa: E402


class Cli(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.home = Path(self.tmp.name)
        fake = self.home / "fake"
        fake.mkdir()
        self.log = self.home / "calls"
        (fake / "systemctl").write_text(f'#!/bin/sh\necho "systemctl $*" >> "{self.log}"\n')
        (fake / "systemctl").chmod(0o755)
        self.env = {k: v for k, v in os.environ.items() if not k.startswith(("XDG_", "MASHUP_"))}
        self.env.update(HOME=str(self.home), PATH=f"{fake}{os.pathsep}{self.env['PATH']}")

    def tearDown(self):
        self.tmp.cleanup()

    def run_tool(self, *args):
        return subprocess.run([sys.executable, str(ROOT / "mashup"), *args], capture_output=True, text=True,
                              env=self.env)

    def test_install_starts_nothing_and_keeps_an_edited_unit(self):
        self.assertEqual(self.run_tool("install").returncode, 0)
        self.assertEqual(self.log.read_text().splitlines(), ["systemctl --user daemon-reload"])
        unit = self.home / ".config/systemd/user/mashup.service"
        unit.write_text("mine\n")
        self.run_tool("install")
        self.run_tool("uninstall")
        self.assertEqual(unit.read_text(), "mine\n")

    def test_json_outputs(self):
        self.assertIn("name", json.loads(self.run_tool("doctor", "--json").stdout)[0])
        self.assertEqual(json.loads(self.run_tool("status", "--json").stdout)["tool"], "mashup")

    def test_a_set_variable_wins_over_the_file(self):
        path = self.home / "config.toml"
        path.write_text('port = 9000\nseparator = "sep {input} {outdir}"\n')
        environ = {"PORT": "1234"}
        os.environ["MASHUP_CONFIG"] = str(path)
        try:
            settings.apply(environ)
        finally:
            del os.environ["MASHUP_CONFIG"]
        self.assertEqual(environ, {"PORT": "1234", "MASHUP_SEPARATOR": "sep {input} {outdir}"})


if __name__ == "__main__":
    unittest.main()
