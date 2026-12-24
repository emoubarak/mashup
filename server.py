"""Mashup page: the list of mashups and their live settings. No authentication: keep it on 127.0.0.1.

Environment: HOST (127.0.0.1), PORT (8540), and the variables of mashup.py.

GET  /api/projects                 list
POST /api/uploads?name=<file>      body: audio file -> {source}
POST /api/projects                 {voice_url, instru_url, name?} -> prepared in the background
GET  /api/projects/<id>            project
GET  /api/presets  PUT|DELETE /api/presets/<name>   own presets (vocal tone, reverb, echo)
PUT  /api/projects/<id>            {name?, params?, voice_url?, instru_url? (failed mashups only)}
POST /api/projects/<id>/retry      run again from the failed step
POST /api/projects/<id>/reprocess  {semitones, tempo, beat_speed, beat_semitones} -> redo vocals and beat
POST /api/projects/<id>/render     body: WAV rendered by the page -> archived MP3 (-14 LUFS)
DELETE /api/projects/<id>/renders/<file>
DELETE /api/projects/<id>
GET  /files/<id>/<file>            audio
"""
import json, os, re, shutil, subprocess, sys, threading, time, uuid
from http.server import ThreadingHTTPServer, BaseHTTPRequestHandler
from pathlib import Path
from urllib.parse import parse_qs, unquote, urlsplit

sys.path.insert(0, str(Path(__file__).resolve().parent))
import mashup as M

WEB = M.ROOT / "web"
LOCK = threading.Lock()   # one preparation at a time (separation takes the whole GPU or CPU)
TYPES = {".flac": "audio/flac", ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8",
         ".css": "text/css; charset=utf-8", ".wav": "audio/wav", ".mp3": "audio/mpeg", ".woff2": "font/woff2",
         ".json": "application/json", ".webmanifest": "application/manifest+json", ".svg": "image/svg+xml",
         ".png": "image/png"}


def hub_origins():
    """Dashboards allowed to frame the page and set its theme: HUB_ORIGIN, one or several http(s) origins."""
    return [o.rstrip("/") for o in re.split(r"[\s,]+", os.environ.get("HUB_ORIGIN") or "")
            if re.fullmatch(r"https?://[A-Za-z0-9.\-\[\]:]+/?", o)]


def csp():
    return " ".join(["frame-ancestors 'self'", *hub_origins()])


ID = re.compile(r"^[0-9]{8}-[0-9]{6}$")
UPLOAD_EXT = {".wav", ".mp3", ".flac", ".m4a", ".mp4", ".ogg", ".opus", ".aac", ".webm", ".mka", ".aif", ".aiff"}
UPLOAD = re.compile(r"^upload:([0-9a-f]{32}__[^/\\]+)$")


def uploads():
    return M.DATA / ".uploads"


def start(pid, step="download"):
    def job():
        with LOCK:
            try:
                M.prepare(pid, step)
            except Exception as e:
                print(f"[mashup] {pid}: {e}", file=sys.stderr)

    p = M.read(pid)
    M.set_state(p, "queued" if LOCK.locked() else step)
    threading.Thread(target=job, daemon=True).start()


def resume_interrupted():
    """At startup: a preparation cut by a restart goes on from its step."""
    for f in sorted(M.DATA.glob("*/project.json")):
        p = json.loads(f.read_text())
        if p.get("status") == "running" or p.get("step") == "queued":
            start(p["id"], p["step"] if p["step"] in M.STEPS else "download")


def projects():
    out = []
    for f in sorted(M.DATA.glob("*/project.json"), reverse=True):
        try:
            out.append(json.loads(f.read_text()))
        except (OSError, ValueError):
            pass
    return out


def presets_file():
    return M.DATA / "presets.json"   # shared by every mashup


def presets():
    try:
        return json.loads(presets_file().read_text())
    except (OSError, ValueError):
        return {}


def preset_name(u):
    n = unquote(u).strip()[:40]
    return n if n and not n.startswith(".") else None


def valid_source(s):
    """What the HTTP API accepts: a web link or a file just uploaded. Never a path on the server."""
    if M.LINK.match(s):
        return True
    m = UPLOAD.match(s)
    return bool(m) and (uploads() / m[1]).is_file()


def claim(source, pid):
    """Move an upload into its project folder, so a retry finds it and deleting the mashup deletes it."""
    m = UPLOAD.match(source)
    if m and (uploads() / m[1]).is_file():
        if not (M.DATA / pid / m[1]).exists():
            os.link(uploads() / m[1], M.DATA / pid / m[1])
    return source


def normalise(wav, mp3):
    """-14 LUFS in two passes: the first measures, the second applies a fixed gain (linear=true) rather than a
    dynamic compression that would make the mix pump; true peak under -1 dBTP."""
    target = "I=-14:TP=-1:LRA=20"
    m = subprocess.run(["ffmpeg", "-hide_banner", "-nostats", "-i", str(wav),
                        "-af", f"loudnorm={target}:print_format=json", "-f", "null", "-"], capture_output=True, text=True)
    af = f"loudnorm={target}"
    try:
        j = json.loads(m.stderr[m.stderr.rindex("{"):m.stderr.rindex("}") + 1])
        af += (f":measured_I={j['input_i']}:measured_TP={j['input_tp']}:measured_LRA={j['input_lra']}"
               f":measured_thresh={j['input_thresh']}:offset={j['target_offset']}:linear=true")
    except (ValueError, KeyError):
        pass   # unreadable measurement: single pass
    return subprocess.run(["ffmpeg", "-v", "error", "-y", "-i", str(wav), "-af", af, "-ar", "44100",
                           "-b:a", "320k", str(mp3)], capture_output=True, text=True)


def guard(f):
    """Invalid request or missing project: a JSON answer rather than a dropped connection."""
    def g(self):
        try:
            if self.command != "GET" and not self.same_origin():
                return self.send(403, {"error": "Cross-origin request refused"})
            return f(self)
        except FileNotFoundError:
            return self.send(404, {"error": "This mashup no longer exists"})
        except (ValueError, KeyError, TypeError) as e:
            return self.send(400, {"error": f"Bad request: {e}"})
        except Exception as e:
            return self.send(500, {"error": str(e)[-300:]})
    return g


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *a):
        pass

    def same_origin(self):
        """Another web page open in the browser must not be able to drive this server."""
        origin = self.headers.get("Origin")
        return not origin or urlsplit(origin).netloc == self.headers.get("Host")

    def send(self, code, body, ctype="application/json"):
        if not isinstance(body, bytes):
            body = json.dumps(body, ensure_ascii=False).encode()
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Security-Policy", csp())
        self.end_headers()
        self.wfile.write(body)

    def body(self):
        n = int(self.headers.get("Content-Length") or 0)
        return self.rfile.read(n) if n else b""

    def page(self):
        """index.html, told which dashboard may frame it (read by hub.js)."""
        html = (WEB / "index.html").read_text()
        hubs = " ".join(hub_origins())
        if hubs:
            html = html.replace("<head>", f'<head>\n<meta name="hub-origin" content="{hubs}">', 1)
        return self.send(200, html.encode(), TYPES[".html"])

    def file(self, path):
        if not path.is_file():
            return self.send(404, {"error": "not found"})
        size = path.stat().st_size
        rng = re.match(r"bytes=(\d*)-(\d*)", self.headers.get("Range") or "")
        partial = bool(rng and (rng[1] or rng[2]))
        a, b = 0, size - 1
        if partial:
            a = int(rng[1]) if rng[1] else max(0, size - int(rng[2]))
            b = min(int(rng[2]), size - 1) if rng[1] and rng[2] else size - 1
        self.send_response(206 if partial else 200)
        self.send_header("Content-Type", TYPES.get(path.suffix, "application/octet-stream"))
        self.send_header("Accept-Ranges", "bytes")
        self.send_header("Content-Security-Policy", csp())
        self.send_header("Content-Length", str(max(0, b - a + 1)))
        if partial:
            self.send_header("Content-Range", f"bytes {a}-{b}/{size}")
        cache = "no-cache" if path.suffix in (".html", ".js", ".css") else "max-age=60"
        if path.stem in ("vocal", "instru", "beat") and "v=" in urlsplit(self.path).query:
            cache = "public, max-age=31536000, immutable"   # ?v= changes with the audio
        self.send_header("Cache-Control", cache)
        self.end_headers()
        with open(path, "rb") as f:
            f.seek(a)
            left = b - a + 1
            while left > 0:
                block = f.read(min(1 << 20, left))
                if not block:
                    break
                self.wfile.write(block)
                left -= len(block)

    @guard
    def do_GET(self):
        u = self.path.split("?")[0]
        if u == "/api/projects":
            return self.send(200, projects())
        if u == "/api/presets":
            return self.send(200, presets())
        m = re.match(r"^/api/projects/([^/]+)$", u)
        if m and ID.match(m[1]):
            return self.send(200, M.read(m[1]))
        m = re.match(r"^/files/([^/]+)/((?:renders/)?[\w.\- ]+)$", u)
        if m and ID.match(m[1]):
            return self.file(M.DATA / m[1] / m[2])
        f = (WEB / (u.lstrip("/") or "index.html")).resolve()
        if WEB in f.parents and f.is_file() and f != WEB / "index.html":
            return self.file(f)
        return self.page()

    def upload(self):
        name = parse_qs(urlsplit(self.path).query).get("name", [""])[0]
        name = re.sub(r"[^\w.\- ]+", "_", Path(name).name)[-120:].lstrip(".")
        if Path(name).suffix.lower() not in UPLOAD_EXT:
            return self.send(400, {"error": "Choose an audio file (WAV, MP3, FLAC, M4A, OGG, AAC, WebM or AIFF)"})
        left = int(self.headers.get("Content-Length") or 0)
        if left <= 0:
            return self.send(400, {"error": "Empty file"})
        uploads().mkdir(parents=True, exist_ok=True)
        dest = uploads() / f"{uuid.uuid4().hex}__{name}"
        with open(dest, "wb") as out:
            while left > 0:
                block = self.rfile.read(min(1 << 20, left))
                if not block:
                    break
                out.write(block)
                left -= len(block)
        if left:
            dest.unlink()
            return self.send(400, {"error": "Upload interrupted"})
        return self.send(201, {"source": f"upload:{dest.name}"})

    @guard
    def do_POST(self):
        u = self.path.split("?")[0]
        if u == "/api/uploads":
            return self.upload()
        if u == "/api/projects":
            d = json.loads(self.body() or b"{}")
            sources = [str(d.get(k) or "").strip() for k in ("voice_url", "instru_url")]
            if not all(valid_source(s) for s in sources):
                return self.send(400, {"error": "Give a web link (https://…) or choose a file, for each song"})
            pid = M.new(sources[0], sources[1], (d.get("name") or "").strip() or None)
            for s in sources:
                claim(s, pid)
            for s in set(sources):
                if m := UPLOAD.match(s):
                    (uploads() / m[1]).unlink(missing_ok=True)
            start(pid)
            return self.send(201, M.read(pid))
        m = re.match(r"^/api/projects/([^/]+)/(reprocess|retry|render)$", u)
        if not (m and ID.match(m[1])):
            return self.send(404, {"error": "not found"})
        pid, action = m[1], m[2]
        p = M.read(pid)
        if action == "reprocess":
            d = json.loads(self.body() or b"{}")
            pr = p.setdefault("process", {})
            if "semitones" in d:
                pr["semitones_override"] = pr["semitones"] = round(float(d["semitones"]), 2)
            if "tempo" in d:
                t = round(float(d["tempo"]), 6)
                if t not in pr.get("tempo_choices", []):
                    return self.send(400, {"error": "Unknown speed"})
                pr["tempo_override"] = pr["tempo"] = t
            if "beat_speed" in d:
                b = round(float(d["beat_speed"]), 4)
                if not 0.5 <= b <= 2:
                    return self.send(400, {"error": "Beat speed must stay between ×0.5 and ×2"})
                pr["beat_speed"] = b
            if "beat_semitones" in d:
                bs = round(float(d["beat_semitones"]), 2)
                if not -12 <= bs <= 12:
                    return self.send(400, {"error": "Beat pitch must stay between -12 and +12 semitones"})
                pr["beat_semitones"] = bs
            if not ({"semitones", "tempo", "beat_speed", "beat_semitones"} & d.keys()):
                return self.send(400, {"error": "Nothing to change"})
            M.write(p)
            start(pid, "stretch")
            return self.send(202, M.read(pid))
        if action == "retry":
            start(pid, p.get("step") if p.get("step") in M.STEPS else "download")
            return self.send(202, M.read(pid))
        # render: WAV from the page -> normalised 320k MP3, archived with its settings
        d = M.DATA / pid / "renders"
        d.mkdir(exist_ok=True)
        name = time.strftime("%Y%m%d-%H%M%S")
        wav, mp3 = d / f"{name}.wav", d / f"{name}.mp3"
        wav.write_bytes(self.body())
        r = normalise(wav, mp3)
        wav.unlink()
        if r.returncode:
            return self.send(500, {"error": r.stderr[-400:]})
        p = M.read(pid)
        p.setdefault("renders", []).insert(0, {"file": f"renders/{name}.mp3", "created": time.time(),
                                               "params": p.get("params"), "size": mp3.stat().st_size})
        M.write(p)
        return self.send(201, p)

    @guard
    def do_PUT(self):
        m = re.match(r"^/api/presets/([^/]+)$", self.path.split("?")[0])
        if m and preset_name(m[1]):
            d = json.loads(self.body() or b"{}")
            ps = presets()
            ps[preset_name(m[1])] = {k: float(v) for k, v in (d.get("params") or {}).items()
                                     if isinstance(v, (int, float))}
            M.DATA.mkdir(parents=True, exist_ok=True)
            presets_file().write_text(json.dumps(ps, ensure_ascii=False, indent=1))
            return self.send(200, ps)
        m = re.match(r"^/api/projects/([^/]+)$", self.path.split("?")[0])
        if not (m and ID.match(m[1])):
            return self.send(404, {"error": "not found"})
        d = json.loads(self.body() or b"{}")
        p = M.read(m[1])
        if "name" in d:
            p["name"], p["name_set"] = str(d["name"])[:200], True
        for k, part in (("voice_url", "voice"), ("instru_url", "instru")):   # source fixed on a failed mashup
            if k not in d:
                continue
            s = str(d[k]).strip()
            if p.get("status") != "error":
                return self.send(409, {"error": "Sources can only change on a failed mashup"})
            if s == p[part].get("url"):
                continue
            if not valid_source(s):
                return self.send(400, {"error": "Paste a web link (https://…) or choose a file"})
            claim(s, m[1])
            if u := UPLOAD.match(s):
                (uploads() / u[1]).unlink(missing_ok=True)
            p[part] = {"url": s}
            p["step"] = "download"   # a new source has to be fetched again
        if isinstance(d.get("params"), dict):
            p["params"] = {**p.get("params", {}), **d["params"]}
        M.write(p)
        return self.send(200, p)

    @guard
    def do_DELETE(self):
        u = self.path.split("?")[0]
        m = re.match(r"^/api/presets/([^/]+)$", u)
        if m and preset_name(m[1]):
            ps = presets()
            ps.pop(preset_name(m[1]), None)
            M.DATA.mkdir(parents=True, exist_ok=True)
            presets_file().write_text(json.dumps(ps, ensure_ascii=False, indent=1))
            return self.send(200, ps)
        m = re.match(r"^/api/projects/([^/]+)/renders/([\w.\-]+\.mp3)$", u)
        if m and ID.match(m[1]):
            p = M.read(m[1])
            p["renders"] = [r for r in p.get("renders", []) if r["file"] != f"renders/{m[2]}"]
            (M.DATA / m[1] / "renders" / m[2]).unlink(missing_ok=True)
            M.write(p)
            return self.send(200, p)
        m = re.match(r"^/api/projects/([^/]+)$", u)
        if m and ID.match(m[1]):
            shutil.rmtree(M.DATA / m[1])
            return self.send(200, {"ok": True})
        return self.send(404, {"error": "not found"})


def main():
    M.DATA.mkdir(parents=True, exist_ok=True)
    shutil.rmtree(uploads(), ignore_errors=True)   # uploads never attached to a mashup
    resume_interrupted()
    host, port = os.environ.get("HOST", "127.0.0.1"), int(os.environ.get("PORT", "8540"))
    print(f"Mashup: http://{host}:{port}", flush=True)
    ThreadingHTTPServer((host, port), Handler).serve_forever()


if __name__ == "__main__":
    main()
