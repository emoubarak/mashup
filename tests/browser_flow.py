"""Clicks through the page in headless Chrome (DevTools protocol) on synthetic songs: upload, playback, live
settings, presets, export, tempo and pitch changes. Starts its own server on a free port with a temporary data folder.

    python tests/browser_flow.py [--screenshot docs/screenshot.png]

Needs Chrome or Chromium, ffmpeg, rubberband and the websockets package."""
import asyncio, base64, json, os, shlex, shutil, socket, subprocess, sys, tempfile, time, urllib.request
from pathlib import Path
import websockets

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import synth

CHROME = next(filter(None, map(shutil.which, ("google-chrome", "chromium-browser", "chromium", "brave-browser"))), None)
ok, failed = {}, []


def check(label, passed, detail=""):
    ok[label] = bool(passed)
    print(f"{'ok  ' if passed else 'FAIL'} {label} {detail}", flush=True)
    if not passed:
        failed.append(label)


def free_port():
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def get_json(url):
    for _ in range(100):
        try:
            return json.load(urllib.request.urlopen(url))
        except OSError:
            time.sleep(0.2)
    raise RuntimeError(f"no answer from {url}")


async def flow(url, devtools, tmp, voice, beat, screenshot, shots):
    tabs = get_json(f"http://127.0.0.1:{devtools}/json")
    ws_url = next(t for t in tabs if t["type"] == "page")["webSocketDebuggerUrl"]
    async with websockets.connect(ws_url, max_size=2 ** 26) as ws:
        n, errors = 0, []

        async def cmd(method, **params):
            nonlocal n
            n += 1
            i = n
            await ws.send(json.dumps({"id": i, "method": method, "params": params}))
            while True:
                r = json.loads(await ws.recv())
                if r.get("method") == "Runtime.exceptionThrown":
                    errors.append(r["params"]["exceptionDetails"].get("exception", {}).get("description"))
                if r.get("method") == "Runtime.consoleAPICalled" and r["params"]["type"] == "error":
                    errors.append(str(r["params"]["args"]))
                if r.get("id") == i:
                    return r.get("result", {})

        async def js(expression, wait=False):
            r = await cmd("Runtime.evaluate", expression=expression, awaitPromise=wait, returnByValue=True)
            return r.get("result", {}).get("value")

        async def until(expression, seconds=60):
            for _ in range(int(seconds * 4)):
                if await js(expression):
                    return True
                await asyncio.sleep(0.25)
            return False

        async def slide(key, value):
            await js(f"var i=document.querySelector('[data-k={key}]'); i.value={value}; i.dispatchEvent(new Event('input'))")

        async def type_value(key, text, press="Enter"):
            await js(f"var f=document.querySelector('[data-k={key}]').closest('.ctl').querySelector('.val'); f.focus(); "
                     f"f.value={json.dumps(text)}; f.dispatchEvent(new KeyboardEvent('keydown',{{key:'{press}',bubbles:true}}))")

        async def type_field(field, expression):
            await js(f"var f=document.querySelector('{field}'); f.focus(); f.value={expression}; "
                     "f.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true}))")

        await cmd("Runtime.enable")
        await cmd("Page.enable")
        await cmd("Emulation.setDeviceMetricsOverride", width=1440, height=1000, deviceScaleFactor=1, mobile=False)
        await cmd("Emulation.setEmulatedMedia", features=[{"name": "prefers-color-scheme", "value": "dark"}])
        await cmd("Page.navigate", url=url)
        await until("!!document.querySelector('#btn-new') && !document.querySelector('#empty').hidden", 15)

        async def choose(form, field, path):
            root = (await cmd("DOM.getDocument"))["root"]["nodeId"]
            node = (await cmd("DOM.querySelector", nodeId=root, selector=f"{form} input[name={field}]"))["nodeId"]
            await cmd("DOM.setFileInputFiles", nodeId=node, files=[str(path)])

        async def shot(name):
            if shots:
                png = (await cmd("Page.captureScreenshot", format="png"))["data"]
                (Path(shots) / name).write_bytes(base64.b64decode(png))

        # a file that is not audio fails; replace it from the failed card
        broken = tmp / "broken.wav"
        broken.write_bytes(b"not audio")
        await js("document.querySelector('#btn-new').click()")
        await asyncio.sleep(0.4)
        await choose("#form-new", "voice_file", broken)
        await choose("#form-new", "instru_file", beat)
        await shot("new-dialog.png")
        await js("document.querySelector('#form-new').requestSubmit()")
        check("broken file is reported", await until("cur && cur.status === 'error'", 60))
        check("file name shown, not the upload id",
              await js("document.querySelector('#form-fix').voice_url.value === 'broken.wav'"))
        await asyncio.sleep(0.4)
        await shot("failed-card.png")
        await choose("#form-fix", "voice_file", voice)
        await js("document.querySelector('#form-fix').requestSubmit()")
        check("replaced file, retried", await until("cur.status === 'ready'", 300))
        await js("document.querySelector('#btn-delete').click()")
        await asyncio.sleep(0.3)
        await js("document.querySelector('#dlg-confirm button[value=ok]').click()")
        await until("document.querySelectorAll('.pitem').length === 0", 5)

        # create a mashup from two local files through the dialog
        await js("document.querySelector('#btn-new').click()")
        for field, path in (("voice_file", voice), ("instru_file", beat)):
            await choose("#form-new", field, path)
        await js("var f=document.querySelector('#form-new'); f.name.value='Synthetic demo'; f.requestSubmit()")
        check("upload and prepare", await until("cur && cur.status === 'ready'", 300))
        check("audio loaded", await until("!document.querySelector('#btn-play').disabled && "
                                          "document.querySelector('#t-end').textContent !== '0:00'", 90))

        await js("document.querySelector('#btn-play').click()")
        await asyncio.sleep(2.5)
        check("playback advances", await js("st.playing && now() > 1.5"))
        check("pause icon shown", await js("document.querySelector('#ic-pause').getBoundingClientRect().width > 0"))
        await slide("reverb_mix", 0.4)
        await asyncio.sleep(0.3)
        check("live setting", await js("document.querySelector('[data-k=reverb_mix]').closest('.ctl').querySelector('.val').value") == "40 %")

        nudge = "document.querySelector('[data-k=nudge_beats]').closest('.ctl')"
        await js(f"var r={nudge}; r.querySelector('[data-n=\"1\"]').click()")
        check("step button", await js("cur.params.nudge_beats") == 1)
        await js(f"{nudge}.querySelector('.rst').click()")
        check("reset button", await js("cur.params.nudge_beats") == 0)
        await js("setMany({nudge_bars: 2, nudge_beats: 3})")
        await js(f"{nudge}.querySelector('[data-n=\"1\"]').click()")
        check("beats carry into bars", await js("[cur.params.nudge_bars, cur.params.nudge_beats]") == [3, 0])
        await js("setMany({nudge_bars: 0, nudge_beats: 0})")

        await type_value("reverb_mix", "25,5 %")
        check("typed value with comma and unit", abs(await js("cur.params.reverb_mix") - 0.26) < 0.011)
        await type_value("reverb_mix", "70", "Escape")
        check("Escape cancels", await js("cur.params.reverb_mix") < 0.3)
        await type_value("beat_low_cut", "off")
        check("typed off", await js("cur.params.beat_low_cut") == 20)
        await type_value("duck", "-6 dB")
        check("typed duck", await js("cur.params.duck") == 6)
        await type_value("reverb_mix", "abc")
        check("invalid input flagged", await js("document.activeElement.getAttribute('aria-invalid')") == "true")
        await js("document.activeElement.blur()")
        await type_value("haze", "12000 Hz")
        check("Hz accepted as kHz", await js("cur.params.haze") == 12000)

        before = await js("duration()")
        await type_value("vocal_bars", "+2")
        await asyncio.sleep(0.5)
        check("vocals moved by 2 bars", await js(f"Math.abs(duration() - {before} - 2*timing().barI) < 1e-6 && st.playing"))
        await js("document.querySelector('[data-k=vocal_bars]').closest('.ctl').querySelector('.rst').click()")

        await js("document.querySelector('#mutes [data-m=v]').click()")
        await asyncio.sleep(0.3)
        check("solo vocals", await js("st.nodes.iMute.gain.value < 0.01 && st.nodes.vMute.gain.value > 0.99"))
        await js("document.querySelector('#mutes [data-m=v]').click()")
        check("solo off", await js("!st.mute.v && !st.mute.i"))

        for key, value in (("comp", 0.6), ("gate", 0.8), ("sibilance", -4), ("b_reverb_mix", 0.3), ("b_echo_mix", 0.2)):
            await slide(key, value)
        await asyncio.sleep(0.4)
        check("vocal envelope", await js("st.env.gate.some(x => x < 0.5) && st.env.gate.some(x => x > 0.5)"))
        check("separate beat reverb and echo", await js("st.nodes.sp.b_.rvSend.gain.value > 0.28 && "
              "st.nodes.sp.b_.ecSend.gain.value > 0.18 && st.nodes.sp[''].rvSend.gain.value < 0.28"))

        await js("var o=document.querySelector('#overview'), r=o.getBoundingClientRect(); o.dispatchEvent(new PointerEvent("
                 "'pointerdown',{clientX:r.left+r.width*0.5, clientY:r.top+10, pointerId:1, bubbles:true})); "
                 "o.dispatchEvent(new PointerEvent('pointerup',{pointerId:1}))")
        check("loop picked on the overview", await js("cur.params.loop_bar > 8"))
        await js("document.querySelector('#btn-entry').click()")
        await asyncio.sleep(1.5)
        check("play from first line", await js("st.playing && Math.abs(now() - entryTime() - 1.5) < 0.6"))
        await slide("loop_bars", 4)
        await asyncio.sleep(1)
        check("loop length changed while playing", await js("cur.params.loop_bars === 4 && st.playing"))
        await js("stop(); document.querySelector('#btn-reset').click()")

        await slide("reverb_mix", 0.27)
        await js("document.querySelector('#btn-save-preset').click()")
        await asyncio.sleep(0.3)
        await js("var f=document.querySelector('#form-preset'); f.name.value='Flow test'; f.requestSubmit()")
        mine = "[...document.querySelectorAll('#presets button')].find(b=>b.textContent==='Flow test')"
        check("preset saved", await until(f"!!{mine} && {mine}.classList.contains('on')", 5))
        await js("document.querySelector('#presets button:nth-child(2)').click()")
        await js(f"{mine}.click()")
        check("preset applied", await js("cur.params.reverb_mix") == 0.27)
        await js("document.querySelector('#btn-del-preset').click()")
        await asyncio.sleep(0.3)
        await js("document.querySelector('#dlg-confirm button[value=ok]').click()")
        check("preset deleted", await until(f"!{mine}", 5))
        await js("document.querySelector('#presets button:nth-child(2)').click()")

        downloads = tmp / "downloads"
        downloads.mkdir()
        await cmd("Browser.setDownloadBehavior", behavior="allow", downloadPath=str(downloads))
        await js("document.querySelector('#btn-export').click()")
        check("export", await until("document.querySelector('#r-count').textContent === '1'", 240))
        for _ in range(60):
            mp3s = list(downloads.glob("*.mp3"))
            if mp3s:
                break
            await asyncio.sleep(0.25)
        check("MP3 downloaded", mp3s)
        if mp3s:
            r = subprocess.run(["ffmpeg", "-hide_banner", "-nostats", "-i", str(mp3s[0]), "-af",
                                "loudnorm=print_format=json", "-f", "null", "-"], capture_output=True, text=True)
            j = json.loads(r.stderr[r.stderr.rindex("{"):r.stderr.rindex("}") + 1])
            lufs, peak = float(j["input_i"]), float(j["input_tp"])
            check("export loudness", abs(lufs + 14) < 1.5 and peak <= -0.5, f"({lufs} LUFS, {peak} dBTP)")

        if screenshot:
            await js("document.querySelector('#toast').hidden = true; st.off = 30; tick(); scrollTo(0, 0); document.activeElement.blur()")
            await asyncio.sleep(1)
            png = (await cmd("Page.captureScreenshot", format="png"))["data"]
            Path(screenshot).write_bytes(base64.b64decode(png))

        await type_field("#ft-bpm", "'95,5'")
        check("typed final tempo", await js("document.querySelector('#ft-bpm').value === '95.5 BPM' && "
                                            "!document.querySelector('#apply-row').hidden"))
        semi, beat_semi = await js("cur.process.semitones"), await js("beatSemi()")
        await js("play(10)", True)
        await asyncio.sleep(1)
        await type_field("#bsemi", "String(beatSemi()+1)")
        await asyncio.sleep(0.2)
        check("beat pitch +1, vocals follow", await js(f"Math.abs(beatSemi() - {beat_semi} - 1) < 0.001 && "
                                                       f"Math.abs(st.semi - {semi} - 1) < 0.001"))
        check("live pitch preview", await js("st.playing && st.nodes.bShift.parameters.get('semitones').value === 1"))
        await js("stop(); [...document.querySelectorAll('#ft-mode button')].find(b => b.textContent === 'Best quality').click()")
        await js("document.querySelector('#btn-apply-pitch').click()")
        check("tracks reworked", await until("cur.status === 'ready' && cur.process.done && "
              "Math.abs(cur.process.done.beat_speed - 1 / Math.sqrt(cur.process.tempo)) < 0.001", 300))
        check("new audio loaded", await until("st.loaded === audioKey() && !!st.instru", 90))
        await js("document.querySelector('#btn-play').click()")
        await asyncio.sleep(2)
        check("plays after the change", await js("st.playing && now() > 0.5"))
        await js("stop()")
        await js("document.querySelector('#btn-delete').click()")
        await asyncio.sleep(0.3)
        await js("document.querySelector('#dlg-confirm button[value=ok]').click()")
        check("mashup deleted", await until("document.querySelectorAll('.pitem').length === 0", 5))
        check("no JavaScript errors", not errors, errors or "")


def main():
    if not CHROME:
        sys.exit("SKIP: no Chrome or Chromium found")
    screenshot = sys.argv[sys.argv.index("--screenshot") + 1] if "--screenshot" in sys.argv else None
    shots = sys.argv[sys.argv.index("--shots") + 1] if "--shots" in sys.argv else None   # the two forms
    tmp = Path(tempfile.mkdtemp())
    voice = synth.song(tmp / "synth vocals 90 BPM.wav", 90, 60)
    beat = synth.song(tmp / "synth beat 100 BPM.wav", 100, 62, seed=2)
    port, devtools = free_port(), free_port()
    stub = f"{shlex.quote(sys.executable)} {shlex.quote(str(HERE / 'stub_separator.py'))} {{input}} {{outdir}}"
    env = {**os.environ, "HOST": "127.0.0.1", "PORT": str(port), "MASHUP_DATA": str(tmp / "data"), "MASHUP_SEPARATOR": stub}
    quiet = {"stdout": subprocess.DEVNULL, "stderr": subprocess.DEVNULL}
    server = subprocess.Popen([sys.executable, str(HERE.parent / "server.py")], env=env, **quiet)
    chrome = subprocess.Popen([CHROME, "--headless=new", f"--remote-debugging-port={devtools}",
                               f"--user-data-dir={tmp / 'chrome'}", "--autoplay-policy=no-user-gesture-required",
                               "--mute-audio", "--no-first-run", "about:blank"], **quiet)
    try:
        url = f"http://127.0.0.1:{port}/"
        get_json(url + "api/projects")
        asyncio.run(flow(url, devtools, tmp, voice, beat, screenshot, shots))
    finally:
        for p in (chrome, server):
            p.terminate()
            p.wait(timeout=10)
        shutil.rmtree(tmp, ignore_errors=True)
    print(f"{len(ok) - len(failed)}/{len(ok)} checks passed")
    if failed:
        sys.exit("FAILED: " + ", ".join(failed))


main()
