"""Mashup engine: the vocals of one song on the beat of another, at the beat's tempo and in its key.

    python mashup.py new <vocals_source> <beat_source>     create a project and prepare it
    python mashup.py prepare <id> [--semitones N] [--from STEP]

A source is a local audio file or a web link that yt-dlp can read.

Steps (one project = <data>/<id>/project.json):
  download   copy or download both songs, convert to 44.1 kHz stereo WAV
  separate   vocals / instrumental with an external separator (default: audio.cpp, Mel-Band RoFormer)
  analyse    tempo, exact 4-bar period, key, first beat of the bar, start and end of the vocals
  stretch    vocals slowed or sped up to the beat's tempo and transposed (Rubber Band R3, formants kept)
The mix (levels, reverb, echo, loop, alignment) is set live in the page and is not baked in here.

Environment:
  MASHUP_DATA                  project folder (default: ./data)
  MASHUP_SEPARATOR             separator command; {input}, {outdir} and {model} are replaced.
                               It must write vocals.wav and instrumental.wav in {outdir}.
  MASHUP_MODEL                 model file for the default separator
  MASHUP_SEPARATOR_FALLBACK    second separation command, tried when the first one gives no stems
  MASHUP_COOKIES_FROM_BROWSER  value for yt-dlp --cookies-from-browser (default: unset, no cookies)
The same settings can be written in config.toml (see settings.py); a variable wins over the file.
"""
import json, os, re, shlex, shutil, subprocess, sys, time
from pathlib import Path
import numpy as np
import settings

settings.apply()                      # config.toml, before anything reads the environment

ROOT = Path(__file__).resolve().parent
DATA = Path(os.environ.get("MASHUP_DATA") or ROOT / "data").expanduser().resolve()
SR = 44100
SEPARATOR = ("audiocpp_cli --task sep --family mel_band_roformer --model {model} "
             "--audio {input} --out-dir {outdir} --backend cpu --threads 8")
MODEL = "~/.cache/mashup/mel-band-roformer-f16.gguf"
NOTES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"]
STEPS = ["download", "separate", "analyse", "stretch"]
LINK = re.compile(r"^https?://\S+$")
# containers accepted as input; also stops ffmpeg from following playlist formats hidden in an upload
FORMATS = "wav,mp3,flac,mov,mp4,m4a,ogg,matroska,webm,aac,aiff"


def read(pid):
    return json.loads((DATA / pid / "project.json").read_text())


def write(p):
    d = DATA / p["id"]
    tmp = d / "project.json.tmp"
    tmp.write_text(json.dumps(p, ensure_ascii=False, indent=1))
    tmp.replace(d / "project.json")


def set_state(p, step, status="running", error=None):
    p["step"], p["status"], p["error"] = step, status, error
    p["updated"] = time.time()
    write(p)


def run(cmd, **kw):
    r = subprocess.run(cmd, capture_output=True, text=True, **kw)
    if r.returncode:
        raise RuntimeError(f"{Path(cmd[0]).name}: {(r.stderr or r.stdout)[-600:]}")
    return r


# ---------- download ----------
def to_wav(src, dest):
    run(["ffmpeg", "-v", "error", "-y", "-protocol_whitelist", "file", "-format_whitelist", FORMATS,
         "-i", str(src), "-vn", "-ac", "2", "-ar", str(SR), str(dest)])


def ytdlp_command(url, outdir):
    browser = os.environ.get("MASHUP_COOKIES_FROM_BROWSER")
    cookies = ["--cookies-from-browser", browser] if browser else []
    url = re.sub(r"&(list|start_radio|index)=[^&]*", "", url)
    return ["yt-dlp", "-q", "--no-playlist", "--limit-rate", "3M", *cookies, "-x", "--audio-format", "wav",
            "--print", "after_move:title", "-o", str(outdir / "src.%(ext)s"), "--", url]


def fetch(source, dest, project_dir):
    """source (web link, "upload:<file in the project folder>" or local path) -> dest (WAV). Returns the title."""
    if LINK.match(source):
        tmp = dest.with_suffix(".dl")
        shutil.rmtree(tmp, ignore_errors=True)   # leftovers of another link must not be reused
        tmp.mkdir()
        r = run(ytdlp_command(source, tmp))
        title = r.stdout.strip().splitlines()[-1] if r.stdout.strip() else source
        to_wav(tmp / "src.wav", dest)
        shutil.rmtree(tmp)
        return title
    if source.startswith("upload:"):
        path = project_dir / Path(source[7:]).name
        title = Path(path.name.split("__", 1)[-1]).stem
    else:
        path = Path(source)
        title = path.stem
    if not path.is_file():
        raise RuntimeError(f"Audio file not found: {path.name}")
    to_wav(path, dest)
    return title


# ---------- separate ----------
def separator_command(wav, out, template=None):
    model = str(Path(os.environ.get("MASHUP_MODEL") or MODEL).expanduser())
    values = {"{input}": str(wav), "{outdir}": str(out), "{model}": model}
    cmd = []
    for token in shlex.split(template or os.environ.get("MASHUP_SEPARATOR") or SEPARATOR):
        for k, v in values.items():
            token = token.replace(k, v)
        cmd.append(token)
    return cmd


def separate(wav, out):
    """Runs MASHUP_SEPARATOR, then MASHUP_SEPARATOR_FALLBACK if it is set and the first one gave no stems
    (for example the graphics card first, the processor if the card is busy)."""
    out.mkdir(exist_ok=True)
    stems = [out / "vocals.wav", out / "instrumental.wav"]
    templates = [None, os.environ.get("MASHUP_SEPARATOR_FALLBACK")]
    templates = templates if templates[1] else templates[:1]
    for n, template in enumerate(templates, 1):
        for f in stems:      # stems of an earlier source or attempt must never pass for the result of this one
            f.unlink(missing_ok=True)
        try:
            cmd = separator_command(wav, out, template)
            if not shutil.which(cmd[0]):
                raise RuntimeError(f"Separator not found: {cmd[0]}. Install audio.cpp or set MASHUP_SEPARATOR.")
            run(cmd)
            if not all(f.is_file() for f in stems):
                raise RuntimeError("The separator did not write vocals.wav and instrumental.wav")
            return
        except (RuntimeError, OSError) as e:
            if n == len(templates):
                raise
            print(f"separator failed, trying the fallback: {e}", file=sys.stderr)


# ---------- analyse ----------
def load(path, sr=22050):
    import librosa
    y, _ = librosa.load(str(path), sr=sr, mono=True)
    return y


def tempo(y, sr=22050):
    """Tempo whose bar really repeats. Candidates: peaks of a Fourier tempogram over the whole song (plus their
    doubles, halves and ternary ratios); the winner is the one whose 4 bars look most alike (bass below 400 Hz and
    chroma). Slowed or ternary songs can fool a plain beat tracker into picking a subdivision."""
    import librosa
    hop = 128
    o = librosa.onset.onset_strength(y=y, sr=sr, hop_length=hop)
    t = np.arange(len(o)) * hop / sr
    o = o - o.mean()
    bpms = np.arange(45, 200, 0.1)
    c = np.array([abs(np.sum(o * np.exp(2j * np.pi * t * b / 60))) for b in bpms])
    peaks = []
    for i in np.argsort(c)[::-1]:
        if all(abs(bpms[i] - p) > 2 for p in peaks):
            peaks.append(float(bpms[i]))
        if len(peaks) == 10:
            break
    cands = sorted({round(x, 1) for p in peaks for x in (p, p * 2, p / 2, p * 2 / 3, p * 3 / 2, p * 3 / 4, p * 4 / 3)
                    if 50 <= x <= 190})
    S = np.log1p(np.abs(librosa.stft(y, n_fft=2048, hop_length=hop))[: int(400 / sr * 2048)])
    C = librosa.feature.chroma_stft(S=np.abs(librosa.stft(y, n_fft=4096, hop_length=hop)), sr=sr)
    fr, n = sr / hop, S.shape[1]

    def autocorr(M, L):
        a, b = M[:, : n - L], M[:, L:]
        return float(np.sum(a * b) / np.sqrt(np.sum(a * a) * np.sum(b * b)))

    scores = []
    for bpm in cands:
        P = 16 * 60 / bpm
        if P * fr * 1.01 >= n / 2:
            continue
        best = max(((autocorr(S, L) + autocorr(C, L)) / 2, L / fr)
                   for L in range(int(P * .99 * fr), int(P * 1.01 * fr) + 1))
        if not any(abs(best[1] / 4 - b) < 0.002 for _, _, b in scores):
            scores.append((best[0], bpm, best[1] / 4))
    if not scores:
        raise RuntimeError("Song too short to find its tempo")
    scores.sort(reverse=True)
    # within 0.01, two tempos are equivalent (the double repeats too): keep the one closest to 100 BPM
    close = [x for x in scores if x[0] >= scores[0][0] - 0.01]
    score, bpm, bar = min(close, key=lambda x: abs(np.log(240 / x[2] / 100)))
    return {"bpm": round(4 * 60 / bar, 3), "bar": bar, "confidence": round(score, 3),
            "candidates": [{"bpm": round(4 * 60 / b, 2), "score": round(s, 3)} for s, _, b in scores[:6]]}


def grid(y, beat, sr=22050, bars=4):
    """Phase of the beat grid, window by window (windows of `bars` bars): [(start, grid offset in s within
    [0, beat), strength)]. Used to refine the tempo and to follow jumps."""
    import librosa
    hop = 128
    o = librosa.onset.onset_strength(y=y, sr=sr, hop_length=hop)
    t = np.arange(len(o)) * hop / sr
    W = bars * 4 * beat
    out = []
    for a in np.arange(0, t[-1] - W / 2, W):
        m = (t >= a) & (t < a + W)
        z = np.sum(o[m] * np.exp(2j * np.pi * t[m] / beat))
        out.append((float(a), float((-np.angle(z) / (2 * np.pi) * beat) % beat), float(abs(z) / max(m.sum(), 1))))
    return out


def unwrap(vals, beat):
    """Grid offsets made continuous (no jump of +/- one beat between two windows)."""
    r = [vals[0]]
    for v in vals[1:]:
        d = (v - r[-1] + beat / 2) % beat - beat / 2
        r.append(r[-1] + d)
    return np.array(r)


def refine(y, bar, sr=22050):
    """Exact tempo over the whole song: the grid must not drift from one window to the next (median of the slopes,
    insensitive to an isolated jump). Two passes."""
    for _ in range(2):
        beat = bar / 4
        g = [w for w in grid(y, beat, sr) if w[2] > 0]
        strong = [w for w in g if w[2] >= 0.3 * np.median([x[2] for x in g])]
        if len(strong) < 4:
            return bar
        off = unwrap([w[1] for w in strong], beat)
        slopes = np.diff(off) / np.diff([w[0] for w in strong])
        bar = bar * (1 - float(np.median(slopes)))   # a grid moving backwards means longer beats
    return bar


def sections(y, bar, sr=22050, threshold=0.06):
    """Jumps of the grid in the vocal song (a shortened bar, a shifted break): [{at, shift}] in seconds of the
    original song, shift relative to the first section (positive: the beats now fall later). A jump counts if it exceeds `threshold` and the next window
    confirms it (an isolated window, such as a break without drums, does not)."""
    beat = bar / 4
    g = grid(y, beat, sr)
    med = np.median([w[2] for w in g])
    g = [w for w in g if w[2] >= 0.3 * med]
    if len(g) < 3:
        return []

    def wrap(d):
        return (d + beat / 2) % beat - beat / 2

    off = [w[1] for w in g]
    cur = off[1] if len(off) > 2 else off[0]
    cur = cur + float(np.median([wrap(o - cur) for o in off[:4]]))
    total, out = 0.0, []
    for i in range(len(off) - 1):
        d, d2 = wrap(off[i] - cur), wrap(off[i + 1] - cur)
        if abs(d) > threshold and abs(d2 - d) < 0.04:
            step = (d + d2) / 2
            cur += step
            total += step
            at = jump_start(y, beat, g[i - 1][0] if i else 0, g[i][0] + 16 * beat, cur, sr)
            out.append({"at": round(at, 3), "shift": round(-total, 4)})   # grid offsets run opposite to time
    return out


def jump_start(y, beat, a, b, new, sr=22050):
    """First bar of [a, b] already on the new grid: where the loop has to jump."""
    import librosa
    hop = 128
    seg = y[int(a * sr):int(b * sr)]
    o = librosa.onset.onset_strength(y=seg, sr=sr, hop_length=hop)
    t = np.arange(len(o)) * hop / sr + a
    for m0 in np.arange(a, b - 4 * beat + 1e-6, 4 * beat):
        m = (t >= m0) & (t < m0 + 4 * beat)
        z = np.sum(o[m] * np.exp(2j * np.pi * t[m] / beat))
        d = (-np.angle(z) / (2 * np.pi) * beat) % beat - new
        if abs((d + beat / 2) % beat - beat / 2) < 0.04:
            return float(m0)
    return float(b - 16 * beat)


def key(y, sr=22050):
    import librosa
    MAJ = np.array([6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88])
    MIN = np.array([6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17])
    c = librosa.feature.chroma_cqt(y=y, sr=sr).mean(1)
    ranked = sorted(((np.corrcoef(np.roll(P, k), c)[0, 1], k, m)
                     for P, m in ((MAJ, "maj"), (MIN, "min")) for k in range(12)), reverse=True)
    s, k, m = ranked[0]
    tuning = float(librosa.estimate_tuning(y=y, sr=sr))   # in semitones, within +/- 0.5
    return {"tonic": int(k), "mode": m, "name": f"{NOTES[k]} {'major' if m == 'maj' else 'minor'}",
            "confidence": round(float(s), 3), "tuning_cents": round(tuning * 100, 1)}


def first_beat(y, bar, sr=22050):
    """Start of the bar: kick on 1 and snare on 3 (half time) or on 2 and 4; without clear drums, chord changes
    (chroma novelty)."""
    import librosa
    hop, nb = 128, 64
    S = np.abs(librosa.stft(y, n_fft=2048, hop_length=hop))
    freqs = librosa.fft_frequencies(sr=sr, n_fft=2048)
    t = np.arange(S.shape[1]) * hop / sr

    def fold(a, b):
        e = np.log1p(S[(freqs >= a) & (freqs < b)].sum(0))
        o = np.maximum(0, np.diff(e, prepend=e[0]))
        h = np.bincount(((t % bar) / bar * nb).astype(int) % nb, weights=o, minlength=nb)
        h = np.convolve(np.r_[h, h, h], [.25, .5, .25], "same")[nb:2 * nb]
        return h / max(h.max(), 1e-9)

    k, s = fold(30, 120), fold(1500, 5000)
    score = [k[i] + max(s[(i + nb // 2) % nb], (s[(i + nb // 4) % nb] + s[(i + 3 * nb // 4) % nb]) / 2) for i in range(nb)]
    if k.max() / max(k.mean(), 1e-9) >= 1.8:
        return round(int(np.argmax(score)) / nb * bar, 4), "drums"
    C = librosa.util.normalize(librosa.feature.chroma_cqt(y=y, sr=sr, hop_length=256), axis=0)
    nov = np.r_[0, np.sum(np.abs(np.diff(C, axis=1)), 0)]
    tc = np.arange(len(nov)) * 256 / sr
    h = np.bincount(((tc % bar) / bar * nb).astype(int) % nb, weights=nov, minlength=nb)
    h = np.convolve(np.r_[h, h, h], np.ones(3) / 3, "same")[nb:2 * nb]
    return round(int(np.argmax(h)) / nb * bar, 4), "chords"


def vocal_activity(path):
    import librosa
    y = load(path)
    r = librosa.feature.rms(y=y, hop_length=512)[0]
    t = librosa.times_like(r, sr=22050, hop_length=512)
    on = t[r > r.max() * 0.08]
    return (float(on[0]), float(on[-1])) if len(on) else (0.0, len(y) / 22050)


def default_loop(y, bar, phase, sr=22050, bars=8):
    """Loudest block of `bars` bars starting on a multiple of 4."""
    n_bars = int((len(y) / sr - phase) / bar)
    best = (-1, 0)
    for k in range(0, max(1, n_bars - bars + 1), 4):
        a, b = int((phase + k * bar) * sr), int((phase + (k + bars) * bar) * sr)
        rms = float(np.sqrt(np.mean(y[a:b] ** 2))) if b <= len(y) else -1
        if rms > best[0]:
            best = (rms, k)
    return best[1]


def shift(vocal_key, beat_key):
    """Semitones (to the cent, tuning included) that put the vocals in the beat's exact key (relative major),
    within [-6, +6). A song slowed like a record is detuned, so the tuning matters."""
    def rel(k):
        return (k["tonic"] + (3 if k["mode"] == "min" else 0)) % 12 + k.get("tuning_cents", 0) / 100

    d = (rel(beat_key) - rel(vocal_key)) % 12
    return round(d - 12 if d >= 6 else d, 2)


def analyse(p):
    d = DATA / p["id"]
    yv = load(d / "sep-voice/instrumental.wav")
    yi = load(d / "instru.wav")
    tv, ti = tempo(yv), tempo(yi)
    for t, y in ((tv, yv), (ti, yi)):
        t["bar"] = refine(y, t["bar"])
        t["bpm"] = round(4 * 60 / t["bar"], 3)
    kv, ki = key(yv), key(yi)
    phv, srcv = first_beat(yv, tv["bar"])
    phi, srci = first_beat(yi, ti["bar"])
    vs, ve = vocal_activity(d / "sep-voice/vocals.wav")
    p["voice"].update(tv, key=kv, phase=phv, phase_from=srcv, vocal_start=round(vs, 3), vocal_end=round(ve, 3),
                      sections=sections(yv, tv["bar"]))
    p["instru"].update(ti, key=ki, phase=phi, phase_from=srci, duration=round(len(yi) / 22050, 3),
                       loop_bar=default_loop(yi, ti["bar"], phi))
    ratio = tv["bar"] / ti["bar"]          # < 1: the vocals slow down
    while ratio > 1.42:
        ratio /= 2
    while ratio < 0.71:
        ratio *= 2
    choices = sorted({round(ratio, 6), round(ratio * 2 if ratio < 1 else ratio / 2, 6)}, key=lambda r: abs(np.log(r)))
    old = p.get("process", {})
    speed = old.get("tempo_override") if old.get("tempo_override") in choices else choices[0]
    p["process"] = {"tempo": speed, "tempo_choices": choices, "semitones": old.get("semitones_override", shift(kv, ki))}
    for k in ("semitones_override", "tempo_override", "beat_speed", "beat_semitones"):
        if k in old:
            p["process"][k] = old[k]


# ---------- stretch ----------
def stretch(p):
    d = DATA / p["id"]
    src = d / "sep-voice/vocals.wav"
    r, st = p["process"]["tempo"], p["process"]["semitones"]
    b = float(p["process"].get("beat_speed", 1))   # beat speed: both tracks end up at the final tempo
    bs = float(p["process"].get("beat_semitones", 0))   # beat transposition (the page moves the vocals with it)
    run(["rubberband", "-q", "-3", "-F", "--centre-focus", "-T", f"{r * b:.6f}", "-p", str(st),
         str(src), str(d / "vocal.tmp.wav")])

    # each final file is written aside then swapped in: never rewritten in place (hard links, ongoing playback)
    def place(tmp, final, *opts):
        new = final.with_suffix(".new" + final.suffix)
        run(["ffmpeg", "-v", "error", "-y", "-i", str(tmp), *opts, str(new)])
        os.replace(new, final)

    place(d / "vocal.tmp.wav", d / "vocal.wav", "-ac", "2", "-ar", str(SR))
    (d / "vocal.tmp.wav").unlink()
    # beat: stretched and transposed (no formant handling, it is not a voice) or linked as is
    (d / "beat.wav").unlink(missing_ok=True)
    if abs(b - 1) > 1e-6 or abs(bs) > 1e-6:
        run(["rubberband", "-q", "-3", "-T", f"{b:.6f}", "-p", str(bs), str(d / "instru.wav"), str(d / "beat.tmp.wav")])
        place(d / "beat.tmp.wav", d / "beat.wav", "-ac", "2", "-ar", str(SR))
        (d / "beat.tmp.wav").unlink()
    else:
        os.link(d / "instru.wav", d / "beat.wav")
    for f in ("vocal", "beat"):   # the page loads FLAC: smaller download, same samples
        place(d / f"{f}.wav", d / f"{f}.flac", "-compression_level", "8")
    p["process"]["done"] = {"tempo": r, "semitones": st, "beat_speed": b, "beat_semitones": bs, "flac": True, "beat": True}


def prepare(pid, start="download"):
    """One run at a time per mashup, between the server and the command line too (file lock)."""
    import fcntl
    d = DATA / pid
    with open(d / ".lock", "w") as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            print(f"{pid}: already being processed", file=sys.stderr)
            return
        p = read(pid)
        try:
            for step in STEPS[STEPS.index(start):]:
                set_state(p, step)
                if step == "download":
                    p["voice"]["title"] = fetch(p["voice"]["url"], d / "voice.wav", d)
                    write(p)
                    p["instru"]["title"] = fetch(p["instru"]["url"], d / "instru.wav", d)
                    if not p.get("name_set"):
                        p["name"] = f"{p['voice']['title']} × {p['instru']['title']}"
                elif step == "separate":
                    separate(d / "voice.wav", d / "sep-voice")
                elif step == "analyse":
                    analyse(p)
                elif step == "stretch":
                    stretch(p)
                write(p)
            set_state(p, "ready", "ready")
        except Exception as e:  # shown on the project card, with the step
            set_state(p, p.get("step"), "error", str(e)[-800:])
            raise


DEFAULT_PARAMS = {  # mix settings, read and written by the page
    "vocal_db": -1.5, "instru_db": 0, "low_cut": 120, "haze": 12000, "presence": 2,
    "reverb_mix": 0.18, "reverb_size": 2.2, "reverb_tone": 0.45, "predelay": 30,
    "echo_mix": 0.08, "echo_feedback": 0.25, "beat_low_cut": 20, "beat_high_cut": 20000,
    "nudge_ms": 0, "nudge_beats": 0, "nudge_bars": 0, "loop_bars": None, "loop_bar": None,
    "fade_bars": 2, "comp": 0.35, "sibilance": -2, "gate": 0.5, "duck": 3,
}


def new(vocals_source, beat_source, name=None):
    DATA.mkdir(parents=True, exist_ok=True)
    while True:
        pid = time.strftime("%Y%m%d-%H%M%S")
        try:
            (DATA / pid).mkdir()
            break
        except FileExistsError:
            time.sleep(1)
    p = {"id": pid, "created": time.time(), "name": name or "New mashup", "name_set": bool(name),
         "voice": {"url": vocals_source}, "instru": {"url": beat_source}, "params": dict(DEFAULT_PARAMS), "renders": []}
    write(p)
    return pid


def main(a):
    if a[:1] == ["new"] and len(a) == 3:
        # local paths are stored absolute so that a retry works from any folder
        sources = [s if LINK.match(s) else str(Path(s).expanduser().resolve()) for s in a[1:]]
        pid = new(*sources)
        print(pid)
        prepare(pid)
    elif a[:1] == ["prepare"] and len(a) >= 2:
        p = read(a[1])
        start = a[a.index("--from") + 1] if "--from" in a else "download"
        if "--semitones" in a:
            pr = p.setdefault("process", {})
            pr["semitones_override"] = pr["semitones"] = float(a[a.index("--semitones") + 1])
            write(p)
        prepare(a[1], start)
    else:
        sys.exit(__doc__)


if __name__ == "__main__":
    main(sys.argv[1:])
