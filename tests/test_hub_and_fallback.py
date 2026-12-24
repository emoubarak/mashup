"""Optional dashboard embedding (HUB_ORIGIN) and second separation command."""
import os
import shlex
import sys
import tempfile
import threading
import unittest
import urllib.request
from http.server import ThreadingHTTPServer
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import mashup as M
import server


class Hub(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.srv = ThreadingHTTPServer(("127.0.0.1", 0), server.Handler)
        threading.Thread(target=cls.srv.serve_forever, daemon=True).start()

    @classmethod
    def tearDownClass(cls):
        cls.srv.shutdown()
        cls.srv.server_close()

    def page(self, path="/"):
        with urllib.request.urlopen(f"http://127.0.0.1:{self.srv.server_port}{path}") as r:
            return r.headers["Content-Security-Policy"], r.read().decode()

    def test_standalone_by_default(self):
        with mock.patch.dict(os.environ, {"HUB_ORIGIN": ""}):
            csp, html = self.page()
        self.assertEqual(csp, "frame-ancestors 'self'")
        self.assertNotIn('name="hub-origin"', html)

    def test_configured_dashboard(self):
        with mock.patch.dict(os.environ, {"HUB_ORIGIN": "https://dash.example.com/ nonsense;x"}):
            for path in ("/", "/index.html"):
                csp, html = self.page(path)
                self.assertEqual(csp, "frame-ancestors 'self' https://dash.example.com")
                self.assertIn('<meta name="hub-origin" content="https://dash.example.com">', html)


class Fallback(unittest.TestCase):
    WRITE = "import sys,pathlib; [pathlib.Path(sys.argv[1], n).write_text('x') for n in ('vocals.wav', 'instrumental.wav')]"

    def test_second_command_runs_when_the_first_fails(self):
        good = f"{shlex.quote(sys.executable)} -c {shlex.quote(self.WRITE)} {{outdir}}"
        with tempfile.TemporaryDirectory() as d:
            for first in ("no-such-separator", f"{shlex.quote(sys.executable)} -c pass"):
                with mock.patch.dict(os.environ, {"MASHUP_SEPARATOR": first, "MASHUP_SEPARATOR_FALLBACK": good}):
                    M.separate(Path(d, "in.wav"), Path(d, "out"))
                self.assertTrue(Path(d, "out", "vocals.wav").is_file())
            with mock.patch.dict(os.environ, {"MASHUP_SEPARATOR": "no-such-separator", "MASHUP_SEPARATOR_FALLBACK": ""}):
                self.assertRaises(RuntimeError, M.separate, Path(d, "in.wav"), Path(d, "out"))


if __name__ == "__main__":
    unittest.main()
