"""Engine and HTTP API on synthetic songs, offline, without the separation model (see stub_separator.py)."""
import json, os, shlex, shutil, sys, tempfile, threading, time, unittest, urllib.error, urllib.request
from http.server import ThreadingHTTPServer
from pathlib import Path
from unittest import mock

HERE = Path(__file__).resolve().parent
sys.path[:0] = [str(HERE), str(HERE.parent)]
import mashup as M
import server as S
import synth

TOOLS = all(shutil.which(t) for t in ("ffmpeg", "rubberband"))
NO_TOOLS = "ffmpeg and rubberband are not both installed"
STUB = f"{shlex.quote(sys.executable)} {shlex.quote(str(HERE / 'stub_separator.py'))} {{input}} {{outdir}}"


class Commands(unittest.TestCase):
    def test_no_browser_cookies_by_default(self):
        with mock.patch.dict(os.environ):
            os.environ.pop("MASHUP_COOKIES_FROM_BROWSER", None)
            self.assertNotIn("--cookies-from-browser", M.ytdlp_command("https://example.org/a", Path("x")))

    def test_browser_cookies_on_request(self):
        with mock.patch.dict(os.environ, {"MASHUP_COOKIES_FROM_BROWSER": "firefox"}):
            cmd = M.ytdlp_command("https://example.org/a", Path("x"))
        self.assertEqual(cmd[cmd.index("--cookies-from-browser") + 1], "firefox")

    def test_separator_template_keeps_paths_with_spaces_whole(self):
        with mock.patch.dict(os.environ, {"MASHUP_SEPARATOR": "sep --in {input} --out={outdir}"}):
            cmd = M.separator_command(Path("/a b/in.wav"), Path("/a b/out"))
        self.assertEqual(cmd, ["sep", "--in", "/a b/in.wav", "--out=/a b/out"])

    def test_key_shift(self):
        c_major, a_minor, d_major = ({"tonic": 0, "mode": "maj"}, {"tonic": 9, "mode": "min"}, {"tonic": 2, "mode": "maj"})
        self.assertEqual(M.shift(a_minor, c_major), 0)        # relative keys: nothing to move
        self.assertEqual(M.shift(c_major, d_major), 2)
        self.assertEqual(M.shift(d_major, c_major), -2)

    def test_api_refuses_server_paths(self):
        self.assertFalse(S.valid_source(__file__))
        self.assertFalse(S.valid_source("upload:../../etc/hostname"))
        self.assertTrue(S.valid_source("https://example.org/song"))


@unittest.skipUnless(TOOLS, NO_TOOLS)
class Pipeline(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp = Path(tempfile.mkdtemp())
        cls.voice = synth.song(cls.tmp / "demo vocals.wav", 90, 60)          # C major
        cls.beat = synth.song(cls.tmp / "demo beat.wav", 100, 62, seed=2)    # D major
        cls.patches = [mock.patch.object(M, "DATA", cls.tmp / "data"),
                       mock.patch.dict(os.environ, {"MASHUP_SEPARATOR": STUB})]
        for p in cls.patches:
            p.start()
        M.DATA.mkdir()
        cls.httpd = ThreadingHTTPServer(("127.0.0.1", 0), S.Handler)
        threading.Thread(target=cls.httpd.serve_forever, daemon=True).start()
        cls.url = f"http://127.0.0.1:{cls.httpd.server_port}"

    @classmethod
    def tearDownClass(cls):
        cls.httpd.shutdown()
        cls.httpd.server_close()
        for p in cls.patches:
            p.stop()
        shutil.rmtree(cls.tmp)

    def call(self, method, path, body=None, headers=None):
        if isinstance(body, dict):
            body = json.dumps(body).encode()
        req = urllib.request.Request(self.url + path, data=body, method=method, headers=headers or {})
        try:
            with urllib.request.urlopen(req) as r:
                status, data, info = r.status, r.read(), r.headers
        except urllib.error.HTTPError as e:
            status, data, info = e.code, e.read(), e.headers
        return status, (json.loads(data) if info["Content-Type"] == "application/json" else data)

    def wait(self, pid):
        for _ in range(1200):
            p = self.call("GET", f"/api/projects/{pid}")[1]
            if p.get("status") in ("ready", "error"):
                return p
            time.sleep(0.25)
        self.fail("preparation did not finish")

    def upload(self, path):
        status, r = self.call("POST", f"/api/uploads?name={urllib.request.quote(path.name)}", path.read_bytes())
        self.assertEqual(status, 201, r)
        return r["source"]

    def test_command_line_takes_local_files(self):
        M.main(["new", str(self.voice), str(self.beat)])
        p = max((json.loads(f.read_text()) for f in M.DATA.glob("*/project.json")), key=lambda p: p["created"])
        self.assertEqual(p["status"], "ready", p.get("error"))
        self.assertAlmostEqual(p["voice"]["bpm"], 90, delta=0.3)
        self.assertAlmostEqual(p["instru"]["bpm"], 100, delta=0.3)
        self.assertEqual(p["voice"]["key"]["name"], "C major")
        self.assertEqual(p["instru"]["key"]["name"], "D major")
        self.assertAlmostEqual(p["process"]["tempo"], 100 / 90, delta=0.01)
        self.assertAlmostEqual(p["process"]["semitones"], 2, delta=0.2)
        self.assertEqual(p["name"], "demo vocals × demo beat")

    def test_upload_prepare_mix_export_delete(self):
        sources = {"voice_url": self.upload(self.voice), "instru_url": self.upload(self.beat)}
        status, p = self.call("POST", "/api/projects", sources)
        self.assertEqual(status, 201, p)
        pid = p["id"]
        p = self.wait(pid)
        self.assertEqual(p["status"], "ready", p.get("error"))
        self.assertEqual(p["voice"]["title"], "demo vocals")
        self.assertEqual(list(S.uploads().iterdir()), [])
        req = urllib.request.Request(f"{self.url}/files/{pid}/vocal.flac", headers={"Range": "bytes=0-3"})
        with urllib.request.urlopen(req) as r:
            self.assertEqual((r.status, r.read()), (206, b"fLaC"))
        self.assertEqual(self.call("PUT", f"/api/projects/{pid}", {"params": {"duck": 6}})[1]["params"]["duck"], 6)
        self.assertEqual(self.call("PUT", f"/api/projects/{pid}", {"voice_url": "https://example.org/x"})[0], 409)
        self.assertEqual(self.call("PUT", "/api/presets/Mine", {"params": {"haze": 9000}})[1], {"Mine": {"haze": 9000.0}})
        self.assertEqual(self.call("DELETE", "/api/presets/Mine")[1], {})
        status, p = self.call("POST", f"/api/projects/{pid}/render", (M.DATA / pid / "beat.wav").read_bytes())
        self.assertEqual(status, 201, p)
        mp3 = p["renders"][0]["file"]
        self.assertGreater((M.DATA / pid / mp3).stat().st_size, 1000)
        self.assertEqual(self.call("DELETE", f"/api/projects/{pid}/{mp3}")[1]["renders"], [])
        self.assertEqual(self.call("POST", f"/api/projects/{pid}/reprocess", {"beat_speed": 5})[0], 400)
        self.assertEqual(self.call("POST", f"/api/projects/{pid}/reprocess", {"beat_speed": 1.05})[0], 202)
        self.assertEqual(self.wait(pid)["process"]["done"]["beat_speed"], 1.05)
        self.assertEqual(self.call("DELETE", f"/api/projects/{pid}")[0], 200)
        self.assertFalse((M.DATA / pid).exists())

    def test_failed_separation_then_new_source(self):
        with mock.patch.dict(os.environ, {"MASHUP_SEPARATOR": "no-such-separator {input}"}):
            sources = {"voice_url": self.upload(self.voice), "instru_url": self.upload(self.beat)}
            pid = self.call("POST", "/api/projects", sources)[1]["id"]
            p = self.wait(pid)
        self.assertEqual((p["status"], p["step"]), ("error", "separate"))
        self.assertIn("Separator not found", p["error"])
        status, p = self.call("PUT", f"/api/projects/{pid}", {"voice_url": self.upload(self.beat)})
        self.assertEqual((status, p["step"]), (200, "download"))   # the new file must be fetched again
        self.call("POST", f"/api/projects/{pid}/retry")
        p = self.wait(pid)
        self.assertEqual(p["status"], "ready", p.get("error"))
        self.assertEqual(p["voice"]["title"], "demo beat")

    def test_bad_requests(self):
        self.assertEqual(self.call("POST", "/api/projects", {"voice_url": str(self.voice), "instru_url": "x"})[0], 400)
        self.assertEqual(self.call("POST", "/api/uploads?name=a.sh", b"x")[0], 400)
        self.assertEqual(self.call("POST", "/api/projects", {}, {"Origin": "https://example.org"})[0], 403)
        self.assertEqual(self.call("GET", "/api/projects/20000101-000000")[0], 404)
        self.assertNotIn(b"def ", self.call("GET", "/../mashup.py")[1])

    def test_every_accepted_format_converts(self):
        for ext in sorted(S.UPLOAD_EXT):
            with self.subTest(ext):
                src = self.tmp / f"clip{ext}"
                codec = ["-c:a", "libopus"] if ext in (".webm", ".opus", ".mka") else []
                M.run(["ffmpeg", "-v", "error", "-y", "-t", "2", "-i", str(self.voice), *codec, str(src)])
                M.to_wav(src, self.tmp / "clip-out.wav")
                self.assertGreater((self.tmp / "clip-out.wav").stat().st_size, 100000)

    def test_grid_jump(self):
        import numpy as np
        sr, beat = 22050, 0.6
        click = np.exp(-np.arange(400) / 60) * np.sin(2 * np.pi * 1000 * np.arange(400) / sr)

        def clicks(times):
            y = np.zeros(int((times[-1] + 1) * sr))
            for t in times:
                a = int(t * sr)
                y[a:a + 400] = click
            return y

        steady = [i * beat for i in range(128)]
        self.assertEqual(M.sections(clicks(steady), 4 * beat), [])
        late = [t + (0.15 if i >= 64 else 0) for i, t in enumerate(steady)]   # a break shifts the second half
        jumps = M.sections(clicks(late), 4 * beat)
        self.assertEqual(len(jumps), 1, jumps)
        self.assertAlmostEqual(jumps[0]["shift"], 0.15, delta=0.03)
        self.assertAlmostEqual(jumps[0]["at"], 64 * beat, delta=8 * beat)

    def test_playlist_disguised_as_audio_is_refused(self):
        fake = self.tmp / "list.mp3"
        fake.write_text("#EXTM3U\n#EXTINF:10,\ndemo beat.wav\n#EXT-X-ENDLIST\n")
        with self.assertRaises(RuntimeError):
            M.to_wav(fake, self.tmp / "out.wav")


if __name__ == "__main__":
    unittest.main()
