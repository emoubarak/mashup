<div align="center">

# mashup

**Put one song's vocals onto another song's beat, matched automatically in tempo and key, then fine-tune and export in your browser without a DAW.**

[![License: MIT](https://img.shields.io/badge/license-MIT-3a9bff)](LICENSE)
![Python + Browser](https://img.shields.io/badge/audio-FFmpeg%20%C2%B7%20Rubberband%20%C2%B7%20Web-30d158)

<p>
  <a href="#install">Quick Start</a>
</p>

<img src="docs/screenshot.png" alt="Mashup browser mixing page on two synthetic songs" width="90%">

</div>

---

- **Automated stem prep:** separates vocals, detects BPM, musical key, and downbeat, then time-stretches and transposes to match.
- **Live browser mixing:** tweak alignment, loop points, levels, ducking, and reverb in real time.
- **Release-ready export:** exports 320 kbps MP3 normalized to -14 LUFS.

> **Rights notice:** Only process audio you have the rights to.

## Install

```sh
git clone https://github.com/emoubarak/mashup.git && cd mashup
uv sync                                   # or: python3 -m venv .venv && .venv/bin/pip install -r requirements.txt
mkdir -p ~/.local/bin
ln -s "$PWD/mashup" ~/.local/bin/mashup
mashup install                            # config and user unit; `--enable` starts it
mkdir -p ~/.cache/mashup   # put mel-band-roformer-f16.gguf here, or set MASHUP_MODEL
mashup doctor
```

Before the separation engine is installed, `doctor` says what is missing (end of its output):

```
[ok] ffmpeg: /usr/bin/ffmpeg
[ok] rubberband: /usr/bin/rubberband
[ok] yt-dlp: /usr/bin/yt-dlp
[warning] separator: not found: audiocpp_cli (set MASHUP_SEPARATOR or install audio.cpp)
```

### Requirements

- Linux (the engine uses `fcntl` file locks).
- Python 3.12, `ffmpeg`, and the Rubber Band command line tool `rubberband` (version 3 or later, for the `-3` engine).
  Fedora: `sudo dnf install ffmpeg rubberband`. Ubuntu: `sudo apt install ffmpeg rubberband-cli`.
- A separation engine. The default is [audio.cpp](https://github.com/0xShug0/audio.cpp) (`audiocpp_cli` on the
  `PATH`) with the Mel-Band RoFormer model
  [`mel-band-roformer-f16.gguf`](https://huggingface.co/audio-cpp/audio.cpp-gguf/tree/main/Mel-Band-RoFormer-GGUF).
  Neither is included here.
- `yt-dlp` for web links only.
- A current browser.

## Use

```sh
mashup serve                          # http://127.0.0.1:8540
```

"New mashup", then a link or a file for each song. Or from the command line:

```sh
mashup new vocals-song.wav beat-song.wav
mashup prepare <id> --from stretch --semitones 2
```

## Features

- Two sources per mashup: a local audio file (upload or command line) or a web link read by `yt-dlp`.
- Vocals and instrumental separated by an external model; tempo, key, first beat of the bar and jumps of the vocal
  song's beat grid detected; vocals stretched and transposed with Rubber Band.
- The instrumental is looped under the vocals. Pick the loop on a drawing of the whole beat.
- Alignment by bars, beats and milliseconds.
- Live mix in Web Audio: levels, ducking, compression, gap cleanup, filters, separate reverb and echo for vocals and
  beat, presets.
- Change the final tempo or the pitch of either track, with a live pitch preview.
- MP3 export at 320 kb/s, loudness-normalised to -14 LUFS, kept with its settings.

## Configuration

`~/.config/mashup/config.toml` (`MASHUP_HOME` moves the folder, `MASHUP_CONFIG` names the file) holds `host`, `port`, `data`, `model`, `separator`, `separator_fallback`, `hub_origin`, `cookies_from_browser`. The environment variables below win over it.

| Variable | Default | Purpose |
|---|---|---|
| `HOST`, `PORT` | `127.0.0.1`, `8540` | where the page listens |
| `MASHUP_DATA` | `./data` | songs, stems, mashups, exports, presets |
| `MASHUP_MODEL` | `~/.cache/mashup/mel-band-roformer-f16.gguf` | separation model |
| `MASHUP_SEPARATOR` | `audiocpp_cli ... --backend cpu --threads 8` | separation command |
| `MASHUP_SEPARATOR_FALLBACK` | unset | second command, tried when the first one gives no stems |
| `HUB_ORIGIN` | unset | origin of a dashboard allowed to show the page in a frame and set its theme |
| `MASHUP_COOKIES_FROM_BROWSER` | unset | passed to `yt-dlp --cookies-from-browser` (for example `firefox`) |

`MASHUP_SEPARATOR` is a command in which `{input}`, `{outdir}` and `{model}` are replaced. It must write `vocals.wav`
and `instrumental.wav` in `{outdir}`. With a CUDA build of audio.cpp:

```sh
export MASHUP_SEPARATOR="audiocpp_cli --task sep --family mel_band_roformer --model {model} --audio {input} --out-dir {outdir} --backend cuda"
```

With `HUB_ORIGIN` (for example `https://dash.example.com`; several are separated by spaces) the framed page hides
its title, sends `{hub: "ready"}` to the parent and applies `{hub: "theme", theme: "light" | "dark" | null}` messages
from that origin. Unset, only the page itself may frame it.

Browser cookies are off by default. Turning them on lets `yt-dlp` act as your logged-in account.

## Scope

- Owns: preparing two songs (separation, tempo, key, stretch), mixing them in a web page, MP3 export.
- Does not: provide songs or the separation model, pick the bar where the loop starts, export video, authenticate users.

## Data sources

External pages checked 2026-12-24.

- Your songs: local files (upload or command line).
- Web links: `yt-dlp`, an unofficial downloader. The [YouTube Data API](https://developers.google.com/youtube/v3/docs) has no method that returns video or audio. The [YouTube Terms of Service](https://www.youtube.com/t/terms) forbid downloading and automated access unless the service or YouTube permits it. Other sites have their own terms.
- Browser cookies (off by default): read by `yt-dlp` from your browser. The [yt-dlp wiki](https://github.com/yt-dlp/yt-dlp/wiki/Extractors) warns that an account used this way with YouTube can be banned.
- Separation model: a [Hugging Face file](https://huggingface.co/audio-cpp/audio.cpp-gguf/tree/main/Mel-Band-RoFormer-GGUF) that you download yourself.

## Works with

- Works with `yt-dlp` if present, for web links; without it, use local audio files.
- Works with a CUDA build of audio.cpp or another separator if `MASHUP_SEPARATOR` names it; without it, the default command runs on the CPU.
- Works inside a dashboard frame if `HUB_ORIGIN` is set; without it, only the page itself may frame it.

## Tests

```sh
.venv/bin/python -m unittest discover -s tests -v
```

The tests generate two songs from sine waves and noise, with a known tempo and key, and replace the model with
`tests/stub_separator.py`. They cover tempo, key and grid jump detection, the accepted file formats, the command line, the HTTP API, uploads and the refusal of bad
requests. They need `ffmpeg` and `rubberband` (skipped with a reason otherwise) and no network. GitHub Actions runs them.

The page has its own run in headless Chrome, not part of CI:

```sh
.venv/bin/pip install websockets
.venv/bin/python tests/browser_flow.py --screenshot docs/screenshot.png
```

The separation model itself is not covered by any automated test.

## How it works

| Step | Method |
|---|---|
| Tempo | candidates from a Fourier tempogram, kept when 4 bars repeat best (bass and chroma), then refined so the beat grid does not drift over the song |
| Grid jumps | the vocal song is followed window by window; a confirmed offset (a short bar, a shifted break) makes the loop jump with it |
| First beat | kick on 1 and snare on 3, or on 2 and 4; chord changes when there are no clear drums |
| Key | Krumhansl profiles on the chroma of the instrumental, tuning offset included |
| Stretch and pitch | Rubber Band R3, formants kept for the vocals |

## Design choices

- **Mix in the browser, render offline with the same graph.** A setting is heard at once and the export matches what
  was played. The cost: the browser holds both songs decoded in memory, and export needs the page open.
- **Stretching on the server.** Rubber Band is slower than a live effect, so pitch has a lighter preview in an
  `AudioWorklet` until "Apply" renders it.
- **Standard library HTTP server, plain JavaScript.** No build step. Each mashup is a folder with a `project.json`.
- **External separator.** The model and its runtime stay out of the repository and can be swapped by one variable.
- **One preparation at a time**, because separation uses the whole GPU or CPU.

## Known limits

- **No authentication.** Anyone who reaches the port can add, read and delete mashups, and make the server fetch
  links. Keep it on `127.0.0.1`, or behind something that authenticates. Requests from other web origins are refused.
- Which bar of the vocals should start the loop is not detected. Set it by ear with "Line-up".
- Tempo detection assumes 4 beats per bar and a song long enough to compare 4-bar blocks.
- The pitch preview needs a secure context (`localhost` or HTTPS) and sounds worse than the applied result.
- The -1 dBTP ceiling is applied before MP3 encoding, so the decoded file can peak slightly above it.
- Downloading from a site may be against its terms of service.

## License

MIT, see [LICENSE](LICENSE). The bundled Inter font is under the SIL Open Font License
([web/fonts/OFL.txt](web/fonts/OFL.txt)).
