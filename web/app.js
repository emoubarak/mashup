"use strict";
// Mashup page: archive (sidebar) + one mashup (live mix in Web Audio, export rendered by the same graph).
const $ = s => document.querySelector(s);
const api = async (path, opt = {}) => {
  const r = await fetch(path, opt);
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`);
  return j;
};
const fmt = s => { s = Math.max(0, s); return `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`; };
const dbToGain = db => Math.pow(10, db / 20);
const NOTE = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];

const DEFAULTS = {
  vocal_db: -1.5, instru_db: 0, beat_low_cut: 20, beat_high_cut: 20000, low_cut: 120, haze: 12000, presence: 2,
  reverb_mix: 0.18, reverb_size: 2.2, reverb_tone: 0.45, predelay: 30,
  echo_mix: 0.08, echo_feedback: 0.25, nudge_ms: 0, nudge_beats: 0, nudge_bars: 0, vocal_bars: 0, loop_bars: null, loop_bar: null, fade_bars: 2,
  comp: 0.35, sibilance: -2, gate: 0.5, duck: 3,
  // the beat's own space, off by default
  b_reverb_mix: 0, b_reverb_size: 1.6, b_reverb_tone: 0.45, b_predelay: 0, b_echo_mix: 0, b_echo_feedback: 0.25,
};
const PRESETS = {
  Clean:    { low_cut: 90, haze: 16000, presence: 2, comp: 0.3, sibilance: -2, reverb_mix: 0.08, reverb_size: 1.2, reverb_tone: 0.55, predelay: 15, echo_mix: 0, echo_feedback: 0.2 },
  Balanced: { low_cut: 120, haze: 12000, presence: 2, comp: 0.35, sibilance: -2, reverb_mix: 0.18, reverb_size: 2.2, reverb_tone: 0.45, predelay: 30, echo_mix: 0.08, echo_feedback: 0.25 },
  Dreamy:   { low_cut: 150, haze: 8500, presence: 0, comp: 0.45, sibilance: -3, reverb_mix: 0.32, reverb_size: 3.4, reverb_tone: 0.3, predelay: 45, echo_mix: 0.16, echo_feedback: 0.35 },
};
// One control per row: key, label, min, max, step, unit, formatter. Groups become cards; `cls` sizes the card.
const pct = v => `${Math.round(v * 100)} %`, khz = v => v >= 19900 ? "Off" : `${(v / 1000).toFixed(1)} kHz`;
const GROUPS = [
  { title: "Line-up", id: "lineup", cls: "w2", step: true, ctl: [   // where the beat sits under the vocals
    ["vocal_bars", "Vocals", -16, 16, 1, "bars", null, "Moves the vocals by whole bars, the beat stays: later leaves more beat before they come in, earlier skips their start"],
    ["nudge_bars", "Beat", -16, 16, 1, "bars", null, "Moves the beat by whole bars under the vocals: which bar of the beat starts under the first sung line"],
    ["nudge_beats", "Nudge", -3, 3, 1, "beats", null, "Moves the beat by whole beats"],
    ["nudge_ms", "Fine", -500, 500, 1, "ms", null, "Moves the beat by milliseconds, for a tight groove"],
  ]},
  { title: "Loop", id: "loop", cls: "w4", step: true, ctl: [
    ["loop_bars", "Length", 1, 16, 1, "bars"],
    ["loop_bar", "Start", 0, 64, 1, "", v => `bar ${v + 1}`],
    ["fade_bars", "Fade out", 0, 8, 1, "bars"],
  ]},
  { title: "Tempo & key", id: "tempo", cls: "w6", ctl: [] },
  { title: "Beat", cls: "w3", ctl: [   // the beat has its own settings: presets and vocal effects never touch it
    ["instru_db", "Level", -18, 6, 0.5, "dB"],
    ["duck", "Duck", 0, 9, 0.5, "", v => v ? `-${v} dB` : "Off", "Dips the beat's mids while the vocals sing"],
    ["beat_low_cut", "Low cut", 20, 300, 5, "", v => v <= 20 ? "Off" : `${v} Hz`],
    ["beat_high_cut", "High cut", 2000, 20000, 100, "", khz],
  ]},
  { title: "Vocals", cls: "w3", ctl: [
    ["vocal_db", "Level", -12, 12, 0.5, "dB"],
    ["comp", "Compression", 0, 1, 0.01, "", v => v ? pct(v) : "Off", "Evens out loud and quiet words"],
    ["gate", "Gap cleanup", 0, 1, 0.01, "", v => v ? pct(v) : "Off", "Silences the leftover beat between sung lines"],
    ["low_cut", "Low cut", 20, 400, 5, "Hz"],
    ["haze", "Haze", 3000, 20000, 100, "", khz, "Softens the top end"],
    ["presence", "Presence", -6, 6, 0.5, "dB", null, "Brings the words forward (3 kHz)"],
    ["sibilance", "Sibilance", -10, 0, 0.5, "", v => v ? `${v} dB` : "Off", "Tames harsh S sounds (7 kHz)"],
  ]},
  // reverb and echo, one set per track
  { title: "Space", id: "space", cls: "w6", cols: [
    { title: "Beat", ctl: spaceCtl("b_", "keeps the hits sharp") },
    { title: "Vocals", ctl: spaceCtl("", "keeps the words clear") },
  ]},
];
function spaceCtl(x, pre) {
  return [
    [`${x}reverb_mix`, "Reverb", 0, 0.8, 0.01, "", pct],
    [`${x}reverb_size`, "Length", 0.4, 6, 0.1, "s", null, "How long the reverb tail rings"],
    [`${x}reverb_tone`, "Brightness", 0, 1, 0.01, "", pct],
    [`${x}predelay`, "Pre-delay", 0, 150, 1, "", v => `${v} ms`, `Gap before the reverb starts: ${pre}`],
    [`${x}echo_mix`, "Echo", 0, 0.6, 0.01, "", pct, "Ping-pong on the dotted eighth"],
    [`${x}echo_feedback`, "Repeats", 0, 0.7, 0.01, "", pct, "How long the echo keeps repeating"],
  ];
}
// what was meant: 12000 or 12 (kHz); 6 or -6 for a cut that only goes down
function asKhz(n) { return n >= 100 ? n / 1000 : n; }
function asCut(n) { return -Math.abs(n); }
const EDIT_PCT = ["reverb_mix", "reverb_tone", "echo_mix", "echo_feedback"];
// an export saved without these effects had them off: "Use settings" puts it back as it was
const NEW_OFF = { comp: 0, gate: 0, duck: 0, sibilance: 0 };
const TIMING_KEYS = ["loop_bars", "loop_bar", "nudge_ms", "nudge_beats", "nudge_bars", "vocal_bars", "fade_bars"];
// Typed values: what the field shows is in display units (35 %, 12.0 kHz, bar 5, -3 dB of duck)
const EDIT = { comp: { k: 100 }, gate: { k: 100 }, haze: { k: 0.001, fix: asKhz }, beat_high_cut: { k: 0.001, fix: asKhz }, duck: { k: -1, fix: asCut }, sibilance: { fix: asCut }, loop_bar: { o: 1 },
  ...Object.fromEntries(EDIT_PCT.flatMap(k => [[k, { k: 100 }], [`b_${k}`, { k: 100 }]])) };

const PRESET_KEYS = Object.keys(PRESETS.Clean);
let custom = {};   // own presets, shared by every mashup (server: presets.json in the data folder)
const allPresets = () => ({ ...PRESETS, ...custom });
const isOn = ps => Object.entries(ps).every(([k, v]) => Math.abs(cur.params[k] - v) < 1e-6);
let projects = [], cur = null, poll = null;
const st = { mute: { v: false, i: false }, ctx: null, vocal: null, instru: null, peaks: null, nodes: null, playing: false, t0: 0, off: 0, raf: 0, loaded: null };

// ---------- sources ----------
// An uploaded source is stored as "upload:<random>__<file name>": the form shows the file name only.
const sourceLabel = s => s?.startsWith("upload:") ? s.slice(s.indexOf("__") + 2) : s || "";
// What the server should get for one song: a chosen file (uploaded first) wins over the text field;
// a field left as it was keeps the current source.
async function sourceOf(form, part, current) {
  const file = form[`${part}_file`].files[0], text = form[part === "voice" ? "voice_url" : "instru_url"].value.trim();
  if (file) return (await api(`/api/uploads?name=${encodeURIComponent(file.name)}`, { method: "POST", body: file })).source;
  return current && text === sourceLabel(current) ? current : text;
}

// ---------- archive ----------
async function loadList() {
  projects = await api("/api/projects");
  const nav = $("#list");
  nav.innerHTML = "";
  for (const p of projects) {
    const a = document.createElement("a");
    a.href = `#${p.id}`;
    a.className = "pitem" + (cur && cur.id === p.id ? " on" : "");
    if (cur && cur.id === p.id) a.setAttribute("aria-current", "page");
    const s = statusOf(p);
    a.innerHTML = `<span class="pname"></span><span class="pmeta">${s.cls === "ok-pill" ? "" : `<span class="pill ${s.cls}">${s.label}</span>`}
      <span class="mut">${new Date(p.created * 1000).toLocaleDateString("en-GB", { day: "numeric", month: "short" })}</span>
      ${p.renders?.length ? `<span class="mut">${p.renders.length} export${p.renders.length > 1 ? "s" : ""}</span>` : ""}</span>`;
    a.querySelector(".pname").textContent = p.name;
    nav.append(a);
  }
  $("#empty").hidden = projects.length > 0 || !!cur;
  if (!projects.length) nav.innerHTML = `<p class="mut side-empty">Your mashups will be listed here.</p>`;
}
const STEP_LABEL = { queued: "Waiting", download: "Downloading", separate: "Isolating vocals", analyse: "Finding tempo & key", stretch: "Matching vocals" };
function statusOf(p) {
  if (p.status === "ready") return { cls: "ok-pill", label: "Ready" };
  if (p.status === "error") return { cls: "bad-pill", label: "Failed" };
  return { cls: "run-pill", label: STEP_LABEL[p.step] || "Preparing" };
}

// ---------- one mashup ----------
// older mashups could shift by ±32 beats: whole bars carry into the bar shift (same sound, clearer numbers)
function normNudge(p) {
  if (Math.abs(p.nudge_beats) <= 3 && Math.abs(p.nudge_ms) <= 500) return false;
  const t = p.nudge_bars * 4 + p.nudge_beats, b = Math.max(-16, Math.min(16, Math.trunc(t / 4)));
  p.nudge_bars = b; p.nudge_beats = Math.max(-3, Math.min(3, t - b * 4)); p.nudge_ms = Math.max(-500, Math.min(500, p.nudge_ms));
  return true;
}
async function openProject(id) {
  stop(); stopPreview();
  st.peaks = st.ipeaks = st.env = null;   // never draw the previous mashup's audio while this one loads
  if (!id) {
    cur = null; $("#project").hidden = true; document.body.classList.remove("detail"); await loadList();
    // on a wide screen the latest mashup opens by itself; on a phone the list is the home screen
    if (projects.length && matchMedia("(min-width: 761px)").matches) history.replaceState(null, "", `#${projects[0].id}`), openProject(projects[0].id);
    return;
  }
  try { cur = await api(`/api/projects/${id}`); }
  catch { cur = null; location.hash = ""; return; }
  cur.params = { ...DEFAULTS, ...(cur.params || {}) };
  if (normNudge(cur.params)) api(`/api/projects/${cur.id}`, { method: "PUT", body: JSON.stringify({ params: cur.params }) }).catch(() => {});
  document.body.classList.add("detail");
  $("#empty").hidden = true;
  $("#project").hidden = false;
  render();
  await loadList();
  if (cur.status === "ready") loadAudio();
  else watch();
}

function watch() {
  clearTimeout(poll);
  poll = setTimeout(async () => {
    if (!cur) return;
    const p = await api(`/api/projects/${cur.id}`).catch(() => null);
    if (!p || !cur || p.id !== cur.id) return;
    const was = cur.status;
    cur = { ...p, params: { ...DEFAULTS, ...cur.params } };
    render();
    loadList();
    if (p.status === "ready") { if (was !== "ready" || st.loaded !== audioKey()) loadAudio(); }
    else if (p.status !== "error") watch();
  }, 1500);
}

function render() {
  const p = cur;
  const name = $("#p-name");
  if (document.activeElement !== name) name.value = p.name;
  const s = statusOf(p);
  const pill = $("#p-status");
  pill.className = `pill ${s.cls}`;
  pill.textContent = s.label;
  pill.hidden = s.cls === "ok-pill";   // ready is the normal state: only preparing or failed stands out
  // chips: what the analysis found
  const c = $("#p-chips");
  c.innerHTML = "";
  const chip = (label, val, title) => { const e = document.createElement("span"); e.className = "chip"; e.title = title; e.innerHTML = `<span class="mut">${label}</span> <b class="num"></b>`; e.querySelector("b").textContent = val; c.append(e); };
  if (p.voice?.bpm && p.instru?.bpm) {
    const vb = p.voice.bpm, ib = p.instru.bpm, r = p.process?.tempo || 1, b = p.process?.beat_speed || 1;
    const pc = x => `${x > 1 ? "+" : "−"}${Math.abs((x - 1) * 100).toFixed(0)} %`;
    chip("Tempo", `${(vb * r * b).toFixed(1)} BPM`, `Vocals ${vb.toFixed(1)} BPM (${pc(r * b)}), beat ${ib.toFixed(1)} BPM (${b === 1 ? "untouched" : pc(b)})`);
    const sh = p.process?.semitones ?? 0;
    const bsh = p.process?.done?.beat_semitones ?? 0, ks = bsh ? keysAfter(sh, bsh) : null;
    chip("Key", `${p.voice.key.name} → ${ks ? ks.b.name : p.instru.key.name}`,
      `Vocals shifted ${semiTxt(sh)}${bsh ? `, beat shifted ${semiTxt(bsh)}` : " to the beat's key"}${p.instru.key.tuning_cents ? ` (beat tuned ${Math.round(p.instru.key.tuning_cents)} cents off A440)` : ""}`);
  }
  if (p.voice?.title) chip("Vocals", p.voice.title, p.voice.title);
  if (p.instru?.title) chip("Beat", p.instru.title, p.instru.title);
  // states
  $("#p-error").hidden = p.status !== "error";
  if (p.status === "error") {
    $("#p-error-step").textContent = `Step: ${STEP_LABEL[p.step] || p.step}`; $("#p-error-text").textContent = p.error || "";
    const f = $("#form-fix");
    if (!f.contains(document.activeElement)) { f.voice_url.value = sourceLabel(p.voice?.url); f.instru_url.value = sourceLabel(p.instru?.url); }
  }
  const preparing = p.status !== "ready" && p.status !== "error";
  $("#p-prep").hidden = !preparing;
  if (preparing) {
    const order = ["download", "separate", "analyse", "stretch"];
    const i = order.indexOf(p.step);
    $("#p-steps").innerHTML = order.map((k, j) => `<li class="${j < i ? "done" : j === i ? "now" : ""}">${STEP_LABEL[k]}</li>`).join("");
  }
  $("#p-ready").hidden = p.status !== "ready" && !(p.process?.done && p.step === "stretch");
  if (!$("#p-ready").hidden) { buildControls(); renderRenders(); }
}

// ---------- controls ----------
function defOf(key) {
  if (key === "loop_bar") return cur?.instru?.loop_bar ?? 0;
  if (key === "loop_bars") return 8;
  return DEFAULTS[key];
}
function ctlMax(key) {
  if (key === "loop_bar" && cur?.instru?.bar) return Math.max(0, Math.floor((cur.instru.duration - cur.instru.phase) / cur.instru.bar) - (cur.params.loop_bars || 8));   // bar counts don't change with speed
  return null;
}
function buildControls() {
  const box = $("#controls");
  const p = cur.params;
  if (p.loop_bars == null) p.loop_bars = 8;
  if (p.loop_bar == null) p.loop_bar = cur.instru?.loop_bar ?? 0;
  if (box.dataset.for !== cur.id) {
    box.dataset.for = cur.id;
    box.innerHTML = "";
    for (const g of GROUPS) {
      const card = document.createElement("section");
      card.className = `card ctl-card ${g.cls || ""}`;
      if (g.id) card.id = `card-${g.id}`;
      card.setAttribute("aria-label", g.title);
      card.innerHTML = `<h3>${g.title}</h3>`;
      if (g.id === "lineup") {
        card.querySelector("h3").insertAdjacentHTML("afterend", `<p class="card-sub mut" id="lineup-sum"></p>`);
        card.insertAdjacentHTML("beforeend", `<button class="btn mini from-entry" type="button" id="btn-entry" title="Plays from one bar before the first sung line: change Bars while it plays">${ICON_PLAY}From first line</button>`);
        card.querySelector("#btn-entry").addEventListener("click", () => play(entryTime()));
      }
      if (g.id === "loop") card.insertAdjacentHTML("beforeend", `<div class="overview" id="overview" title="Click a bar to loop from there"><canvas id="ov-c"></canvas></div><div class="ctl-cols" id="loop-ctl"></div>`);
      if (g.cols) card.insertAdjacentHTML("beforeend", `<div class="ctl-cols sub-cols">${g.cols.map(c => `<div><h4>${c.title}</h4></div>`).join("")}</div>`);
      const rows = g.cols ? g.cols.flatMap((c, j) => c.ctl.map(r => [r, card.querySelectorAll(".sub-cols > div")[j], c.title])) : g.ctl.map(r => [r, g.id === "loop" ? card.querySelector("#loop-ctl") : card, ""]);
      for (const [[key, label, min, max, step, unit, f, hint], host, sub] of rows) {
        const row = document.createElement("div");
        row.className = "ctl" + (g.step ? " step" : "");
        const id = `c-${key}`;
        const nb = (d, t) => g.step ? `<button class="btn mini nb" type="button" data-n="${d}" aria-label="${t} ${label.toLowerCase()}">${d < 0 ? "−" : "+"}</button>` : "";
        row.innerHTML = `<label class="ctl-l" for="${id}">${label}</label>${nb(-1, "Lower")}<input id="${id}" type="range" min="${min}" max="${max}" step="${step}" data-k="${key}">${nb(1, "Raise")}<span class="vbox"><button type="button" class="rst" title="Back to default" aria-label="${sub ? sub + " " : ""}${label}: back to default" hidden>${ICON_RESET}</button><input type="text" class="val num" inputmode="decimal" autocomplete="off" spellcheck="false" aria-label="${sub ? sub + " " : ""}${label}, type a value" title="Type a value (Enter), Esc cancels, ↑ ↓ step"></span>`;
        if (hint) {   // hover on a computer; on a phone, tapping the name shows it
          const l = row.querySelector("label"); l.title = hint; l.classList.add("has-hint");
          l.addEventListener("click", () => { if (matchMedia("(hover: none)").matches) toast(`${label}: ${hint}`); });
        }
        const inp = row.querySelector("input[type=range]"), out = row.querySelector(".val"), rst = row.querySelector(".rst");
        const txt = v => {
          const u = Math.abs(v) === 1 && /^(bars|beats)$/.test(unit) ? unit.slice(0, -1) : unit;   // 1 bar, 2 bars
          return f ? f(v) : `${v > 0 && /dB|ms|bars|beats/.test(unit) && key !== "loop_bars" && key !== "fade_bars" ? "+" : ""}${v} ${u}`.trim();
        };
        const ed = EDIT[key] || {}, k = ed.k || 1, o = ed.o || 0, dec = Math.max(0, -Math.floor(Math.log10(Math.abs(step * k)) + 1e-9));
        // "Off" typed: the end of the range that shows Off
        const offVal = f && f(min) === "Off" ? (min + o) * k : f && f(max) === "Off" ? (max + o) * k : null;
        const fld = numField(out, {
          text: () => txt(+inp.value),
          edit: () => +((+inp.value + o) * k).toFixed(dec),
          put: (n, typed) => {
            if (typed && ed.fix) n = ed.fix(n);
            if (key === "nudge_beats") return shiftBeats(Math.round(n) - cur.params.nudge_beats);   // past ±3: carries into bars
            const raw = n / k - o, lo = +inp.min, hi = +inp.max;
            if (typed && n !== offVal && (raw < lo - 1e-9 || raw > hi + 1e-9)) toast(`${label} goes from ${txt(lo)} to ${txt(hi)}`);
            put(snap(raw, lo, hi, step));
          },
          step: Math.abs(step * k), off: offVal,
        });
        const show = () => {
          const v = +inp.value, d = defOf(key), changed = d != null && Math.abs(v - d) > 1e-9;
          fld.refresh(); out.classList.toggle("changed", changed); rst.hidden = !changed;
        };
        const put = v => { inp.value = v; set(key, +inp.value); show(); };
        inp.addEventListener("input", () => { set(key, +inp.value); show(); });
        inp.addEventListener("dblclick", () => put(defOf(key)));
        rst.addEventListener("click", () => { put(defOf(key)); inp.focus({ preventScroll: true }); });   // the button hides: focus goes to the slider
        row.addEventListener("click", e => {
          const b = e.target.closest("[data-n]"); if (!b) return;
          if (key === "nudge_beats") return shiftBeats(+b.dataset.n);   // past ±3 beats the shift carries into bars
          put(+inp.value + +b.dataset.n * step);
        });
        host.append(row);
        row._show = show;
      }
      if (g.id === "tempo") buildTempo(card);
      box.append(card);
    }
    box.querySelector("#overview").addEventListener("pointerdown", pickLoop);
    st.semi = null; st.tempo = null; st.beat = null; st.bsemi = null;
  }
  for (const inp of box.querySelectorAll("input[type=range]")) {
    const k = inp.dataset.k, mx = ctlMax(k);
    if (mx != null) inp.max = mx;
    inp.value = p[k];
    inp.closest(".ctl")._show();
  }
  showSemi();
  lineupSum();
  renderPresets();
  drawOverview();
}
function snap(v, min, max, step) {
  v = Math.max(min, Math.min(max, v));
  const n = Math.round((v - min) / step) * step + min, d = Math.max(0, -Math.floor(Math.log10(step) + 1e-9));
  return +Math.max(min, Math.min(max, n)).toFixed(d + 2);
}
// "12,5", "+3", "-2 dB", "120 bpm", "off", "bar 5": the number that was meant (NaN if none)
function parseNum(s, off) {
  s = String(s).trim().toLowerCase().replace(/[−–]/g, "-").replace(",", ".").replace(/^[a-z ]+(?=[-+.\d])/, "");
  if (/^(off|none)$/.test(s)) return off ?? NaN;
  const m = s.match(/^[-+]?(\d+\.?\d*|\.\d+)/); return m ? parseFloat(m[0]) : NaN;
}
// A value shown as text that can be typed over: focus shows the bare number, Enter or leaving takes it, Esc cancels,
// ↑ ↓ step. o: text() shown at rest, edit() number shown while typing, put(n) applies a typed number, step, off.
function numField(inp, o) {
  let esc = false;
  const refresh = () => { if (document.activeElement !== inp) { inp.value = o.text(); inp.removeAttribute("aria-invalid"); } };
  const take = () => {
    const s = inp.value.trim();
    if (s === String(o.edit())) return true;
    const n = parseNum(s, o.off);
    if (!Number.isFinite(n)) { inp.setAttribute("aria-invalid", "true"); return false; }
    inp.removeAttribute("aria-invalid"); o.put(n, true); return true;
  };
  inp.addEventListener("focus", () => { esc = false; inp.value = o.edit(); inp.select(); });
  inp.addEventListener("blur", () => { if (!esc) take(); refresh(); });
  inp.addEventListener("keydown", e => {
    if (e.key === "Enter") { e.preventDefault(); if (take()) { esc = true; inp.blur(); inp.value = o.text(); } }
    else if (e.key === "Escape") { e.preventDefault(); esc = true; inp.blur(); inp.value = o.text(); inp.removeAttribute("aria-invalid"); }
    else if (e.key === "ArrowUp" || e.key === "ArrowDown") {
      e.preventDefault(); if (!take()) return;
      o.put(+(o.edit() + (e.key === "ArrowUp" ? o.step : -o.step)).toFixed(4)); inp.value = o.edit(); inp.select();
    }
  });
  refresh();
  return { refresh };
}
// Beats carry into bars: +1 beat at +3 beats is +1 bar, 0 beats
function shiftBeats(d) {
  const p = cur.params, total = p.nudge_bars * 4 + p.nudge_beats + d;
  const bars = Math.max(-16, Math.min(16, Math.trunc(total / 4)));
  setMany({ nudge_bars: bars, nudge_beats: Math.max(-3, Math.min(3, total - bars * 4)) });
}
function setMany(o) {
  for (const [k, v] of Object.entries(o)) { cur.params[k] = v; const i = document.querySelector(`[data-k="${k}"]`); if (i) { i.value = v; i.closest(".ctl")._show(); } }
  live(Object.keys(o)[0]); save(); lineupSum(); drawOverview();
}
function lineupSum() {
  const el = $("#lineup-sum"); if (!el || !cur.instru?.bar) return;
  const p = cur.params, s = rendered().s, beat = cur.instru.bar / s / 4;
  const sec = p.nudge_bars * beat * 4 + p.nudge_beats * beat + p.nudge_ms / 1000;
  const vb = p.vocal_bars || 0, parts = [];
  if (vb) parts.push(`Vocals ${vb > 0 ? "later" : "earlier"} by ${Math.abs(vb)} bar${Math.abs(vb) === 1 ? "" : "s"}`);
  if (Math.abs(sec) >= 0.0005) parts.push(`Beat ${sec > 0 ? "later" : "earlier"} by ${Math.abs(sec).toFixed(2)} s`);
  el.textContent = parts.length ? parts.join(" · ") : "As detected";
}
function buildTempo(card) {
  card.insertAdjacentHTML("beforeend", `<div class="tempo-cols">
    <div class="ctl pitch"><span class="ctl-l">Vocal tempo</span><div class="seg" id="speed" role="group" aria-label="Vocal tempo"></div></div>
    <div class="ctl pitch ft"><label class="ctl-l" for="ft-bpm">Final tempo</label><div class="ft-box"><div class="stepper"><button class="btn mini" type="button" data-b="-1" aria-label="1 BPM slower">−</button><input type="text" class="val sv num" id="ft-bpm" inputmode="decimal" autocomplete="off" spellcheck="false" title="Type a tempo in BPM (Enter)"><button class="btn mini" type="button" data-b="1" aria-label="1 BPM faster">+</button></div><div class="seg" id="ft-mode" role="group" aria-label="Who changes speed"></div><span class="ft-info mut num" id="ft-info"></span></div></div>
    <div class="ctl pitch"><label class="ctl-l" for="semi">Vocal pitch</label><div class="ft-box"><div class="stepper"><button class="btn mini" type="button" data-d="-1" aria-label="Vocals one semitone lower">−</button><input type="text" class="val sv num" id="semi" inputmode="decimal" autocomplete="off" spellcheck="false" title="Type semitones, decimals for fine tuning (-0.3)"><button class="btn mini" type="button" data-d="1" aria-label="Vocals one semitone higher">+</button></div><span class="key-n" id="semi-key"></span></div></div>
    <div class="ctl pitch"><label class="ctl-l" for="bsemi">Beat pitch</label><div class="ft-box"><div class="stepper"><button class="btn mini" type="button" data-bd="-1" aria-label="Beat one semitone lower">−</button><input type="text" class="val sv num" id="bsemi" inputmode="decimal" autocomplete="off" spellcheck="false" title="Type semitones, decimals for fine tuning (-0.3)"><button class="btn mini" type="button" data-bd="1" aria-label="Beat one semitone higher">+</button></div><span class="key-n" id="bsemi-key"></span><label class="chk" title="When the beat moves, the vocals move with it and stay in key"><input type="checkbox" id="follow" checked>Vocals follow</label></div></div>
  </div>
  <div class="apply-row" id="apply-row" hidden><span class="mut" id="apply-what"></span><button class="btn pri" type="button" id="btn-apply-pitch" title="The pitch is previewed live; tempo changes are heard once applied (about a minute)">Apply</button></div>`);
  const setBpm = (bpm, typed) => { const ib = cur.instru.bpm; if (typed && (bpm < ib / 2 - 0.05 || bpm > ib * 2 + 0.05)) toast(`Final tempo goes from ${(ib / 2).toFixed(1)} to ${(ib * 2).toFixed(1)} BPM`); st.beat = Math.max(0.5, Math.min(2, Math.round(bpm / ib * 1e4) / 1e4)); showSemi(); };
  const limit = (n, typed) => { if (typed && Math.abs(n) > 12) toast("Pitch goes from -12 to +12 semitones"); };
  const setSemi = (n, typed) => { limit(n, typed); st.semi = clampSemi(n); showSemi(); previewPitch(); };
  const setBeatSemi = (n, typed) => {
    limit(n, typed);
    const old = beatSemi(); let nb = clampSemi(n);
    if (card.querySelector("#follow").checked) {   // the vocals keep their distance: the beat stops where they reach ±12
      const v = st.semi ?? cur.process.semitones, nv = clampSemi(v + nb - old);
      if (Math.abs(nv - v - (nb - old)) > 1e-6) { nb = clampSemi(old + nv - v); toast("Stopped there: the vocals reached their ±12 limit"); }
      st.semi = nv;
    }
    st.bsemi = nb; showSemi(); previewPitch();
  };
  const sign = v => `${v > 0 ? "+" : ""}${v}`;
  st.fields = [
    numField(card.querySelector("#ft-bpm"), { text: () => `${(cur.instru.bpm * beatSpeed()).toFixed(1)} BPM`, edit: () => +(cur.instru.bpm * beatSpeed()).toFixed(1), put: setBpm, step: 1 }),
    numField(card.querySelector("#semi"), { text: () => semiTxt(st.semi ?? cur.process.semitones), edit: () => +(st.semi ?? cur.process.semitones).toFixed(2), put: setSemi, step: 1 }),
    numField(card.querySelector("#bsemi"), { text: () => semiTxt(beatSemi()), edit: () => +beatSemi().toFixed(2), put: setBeatSemi, step: 1 }),
  ];
  card.addEventListener("click", e => {
    const t = e.target.closest("[data-t]"), b = e.target.closest("[data-b]"), m = e.target.closest("[data-s]"), d = e.target.closest("[data-d]"), bd = e.target.closest("[data-bd]");
    if (t) { st.tempo = +t.dataset.t; showSemi(); }
    if (b) setBpm(Math.round(cur.instru.bpm * beatSpeed() + +b.dataset.b));
    if (m) { st.beat = +m.dataset.s; showSemi(); }
    if (d) setSemi((st.semi ?? cur.process.semitones) + +d.dataset.d);
    if (bd) setBeatSemi(beatSemi() + +bd.dataset.bd);
    if (e.target.id === "btn-apply-pitch") reprocess();
  });
}
const clampSemi = n => Math.max(-12, Math.min(12, Math.round(n * 100) / 100));
function beatSemi() { return st.bsemi ?? cur.process?.beat_semitones ?? 0; }
function renderPresets() {
  const pr = $("#presets");
  pr.innerHTML = "";
  let active = null;
  for (const [name, ps] of Object.entries(allPresets())) {
    const b = document.createElement("button");
    b.type = "button"; b.textContent = name;
    const on = isOn(ps); if (on) active = name;
    b.className = (on ? "on" : "") + (name in custom ? " mine" : ""); b.setAttribute("aria-pressed", on);
    if (name in custom) b.title = "Your preset";
    b.onclick = () => { Object.assign(cur.params, ps); applyAll(); buildControls(); save(); };
    pr.append(b);
  }
  const del = $("#btn-del-preset");
  del.hidden = !(active && active in custom);
  del.dataset.name = active || "";
  del.textContent = active && active in custom ? `Delete “${active}”` : "Delete preset";
}
function previewSemi() { return st.semi == null || !cur?.process ? 0 : Math.max(-12, Math.min(12, st.semi - cur.process.semitones)); }
function previewBeat() { return st.bsemi == null || !cur?.process ? 0 : Math.max(-12, Math.min(12, st.bsemi - (cur.process.beat_semitones ?? 0))); }
// the shifter answers ~25 ms late: the side that is not shifted waits as much (both shifted: neither waits)
function previewDelays() { const v = !!previewSemi(), b = !!previewBeat(); return { v: b && !v ? 0.025 : 0, i: v && !b ? 0.025 : 0, g: v || b ? 0.025 : 0 }; }
async function withPitch(ctx) { if (!ctx.__pitch) { try { await ctx.audioWorklet.addModule("pitch.js"); ctx.__pitch = true; } catch {} } return ctx; }
function previewPitch() {
  const N = st.nodes; if (!N || !N.shift) return;
  const t = st.ctx.currentTime, dl = previewDelays();
  N.shift.parameters.get("semitones").setValueAtTime(previewSemi(), t);
  N.bShift.parameters.get("semitones").setValueAtTime(previewBeat(), t);
  N.iDelay.delayTime.setValueAtTime(dl.i, t); N.vDelay.delayTime.setValueAtTime(dl.v, t); N.gDelay.delayTime.setValueAtTime(dl.g, t);
}
function semiTxt(v) { v = Math.round(v * 100) / 100; return `${v > 0 ? "+" : ""}${v} semitone${Math.abs(v) === 1 ? "" : "s"}`; }
// Keys after shifting, named in the beat's own tuning (a slowed or detuned beat sits between two notes).
// rel: the relative major, to tell whether vocals and beat share a key.
function keysAfter(vs, bs) {
  const kv = cur.voice?.key, ki = cur.instru?.key; if (!kv || !ki) return null;
  const B = (ki.tuning_cents || 0) / 100 + bs, frac = B - Math.round(B);
  const vt = Math.round(kv.tonic + (kv.tuning_cents || 0) / 100 + vs - frac), bt = ki.tonic + Math.round(B);
  const k = (t, m) => ({ name: `${NOTE[(t % 12 + 12) % 12]} ${m === "min" ? "minor" : "major"}`, rel: ((t + (m === "min" ? 3 : 0)) % 12 + 12) % 12 });
  return { v: k(vt, kv.mode), b: k(bt, ki.mode) };
}
function showSemi() {
  const base = cur.process?.semitones ?? 0, v = st.semi ?? base, bv = beatSemi();
  if (!$("#semi")) return;
  for (const f of st.fields || []) f.refresh();
  const ks = keysAfter(v, bv), vk = $("#semi-key"), bk = $("#bsemi-key");
  vk.textContent = ks ? ks.v.name : ""; bk.textContent = ks ? ks.b.name : "";
  // same key; a fifth apart (next on the wheel of keys, usually works); anything else clashes
  const gap = ks ? (ks.v.rel - ks.b.rel + 12) % 12 : 0, near = gap === 5 || gap === 7, off = gap && !near;
  vk.classList.toggle("off", !!off); vk.classList.toggle("near", near);
  vk.title = off ? `Not in the beat's key (${ks.b.name}): likely to clash` : near ? `A fifth from the beat's key (${ks.b.name}): usually works` : "Same key as the beat";
  bk.title = "Key the beat lands in";
  const tb = cur.process?.tempo, tv = st.tempo ?? tb, sp = $("#speed");
  sp.innerHTML = "";
  for (const t of cur.process?.tempo_choices || [tb]) {
    const b = document.createElement("button");
    b.type = "button"; b.dataset.t = t; b.className = Math.abs(t - tv) < 1e-6 ? "on" : "";
    b.setAttribute("aria-pressed", b.className === "on");
    b.textContent = `${(cur.voice.bpm * t).toFixed(0)} BPM`;
    b.title = `Vocals ${t > 1 ? "sped up" : "slowed"} by ${Math.abs((t - 1) * 100).toFixed(0)} %`;
    sp.append(b);
  }
  // final tempo: beat speed s, vocals at tv × s; "best quality" stretches both by the same amount
  const ib = cur.instru.bpm, s = beatSpeed(), vr = tv * s;
  const pc = x => Math.abs(x - 1) < 0.005 ? "as is" : `${x > 1 ? "+" : "−"}${Math.abs((x - 1) * 100).toFixed(0)} %`;
  $("#ft-info").textContent = `Beat ${pc(s)} · Vocals ${pc(vr)}`;
  const modes = [["Beat as is", 1, "The beat keeps its speed: only the vocals change"], ["Best quality", 1 / Math.sqrt(tv), "Both stretched by the same amount: the least damage to each"], ["Vocals as is", 1 / tv, "The vocals keep their speed: only the beat changes"]];
  const fm = $("#ft-mode"); fm.innerHTML = "";
  for (const [label, x, title] of modes) {
    if (x < 0.5 || x > 2) continue;
    const b = document.createElement("button");
    b.type = "button"; b.dataset.s = x; b.textContent = label; b.title = title;
    b.className = Math.abs(x - s) < 0.002 ? "on" : ""; b.setAttribute("aria-pressed", b.className === "on");
    fm.append(b);
  }
  const bs = cur.process?.beat_speed ?? 1, what = [];
  if (Math.abs(v - base) > 1e-6) what.push("vocal pitch");
  if (Math.abs(bv - (cur.process?.beat_semitones ?? 0)) > 1e-6) what.push("beat pitch");
  if (Math.abs(tv - tb) > 1e-6) what.push("vocal tempo");
  if (Math.abs(s - bs) > 1e-6) what.push("final tempo");
  $("#apply-row").hidden = !what.length;
  $("#apply-what").textContent = what.length ? `Changed: ${what.join(", ")}${!isSecureContext && what.some(w => /pitch/.test(w)) ? " (pitch is heard once applied: live preview needs the https address)" : ""}` : "";
}
function beatSpeed() { return st.beat ?? cur.process?.beat_speed ?? 1; }
async function reprocess() {
  stop();
  try { cur = { ...(await api(`/api/projects/${cur.id}/reprocess`, { method: "POST", body: JSON.stringify({ semitones: st.semi ?? cur.process.semitones, tempo: st.tempo ?? cur.process.tempo, beat_speed: beatSpeed(), beat_semitones: beatSemi() }) })), params: cur.params }; }
  catch (e) { return toast(e.message, true); }
  st.semi = null; st.tempo = null; st.beat = null; st.bsemi = null; st.loaded = null;
  render(); toast("Reworking the tracks… about a minute.");
  watch();
}

let saveT = 0, presetT = 0;
function save() {
  clearTimeout(saveT);
  saveT = setTimeout(() => api(`/api/projects/${cur.id}`, { method: "PUT", body: JSON.stringify({ params: cur.params }) }).catch(e => toast(`Not saved: ${e.message}`, true)), 600);
}
function set(k, v) {
  cur.params[k] = v;
  if (k === "loop_bars") { const i = document.querySelector('[data-k="loop_bar"]'); const mx = ctlMax("loop_bar"); i.max = mx; if (cur.params.loop_bar > mx) { cur.params.loop_bar = mx; i.value = mx; i.closest(".ctl")._show(); } }
  live(k);
  if (k.startsWith("nudge") || k === "vocal_bars") lineupSum();
  if (k === "loop_bar" || k === "loop_bars") drawOverview();
  save();
  clearTimeout(presetT);
  presetT = setTimeout(renderPresets, 50);
}

// ---------- audio ----------
const audioKey = () => `${cur.id}:${JSON.stringify(cur.process?.done || {})}`;
async function loadAudio() {
  const key = audioKey();
  if (st.loaded === key) { drawWave(); return; }
  $("#loading").hidden = false; $("#btn-play").disabled = true; $("#btn-export").disabled = true;
  try {
    st.ctx = st.ctx || new AudioContext({ sampleRate: 44100 });
    // a phone on mobile data can drop a long download: three tries before giving up
    const get = async f => {
      for (let n = 1; ; n++) {
        try {
          const r = await fetch(`/files/${cur.id}/${f}?v=${encodeURIComponent(key)}`);
          if (r.status === 404) throw new Error("HTTP 404");
          if (!r.ok) throw new Error(`HTTP ${r.status}`);
          return await st.ctx.decodeAudioData(await r.arrayBuffer());
        } catch (e) { if (n >= 3 || audioKey() !== key || /404/.test(e.message)) throw e; await new Promise(ok => setTimeout(ok, 1500 * n)); }
      }
    };
    const ext = cur.process?.done?.flac ? "flac" : "wav";   // FLAC: half the download, same samples
    const bf = cur.process?.done?.beat ? "beat" : "instru";
    const both = x => Promise.all([get(`vocal.${x}`), get(`${bf}.${x}`)]);
    const [v, i] = await both(ext).catch(e => { if (ext === "flac" && /404/.test(e.message)) return both("wav"); throw e; });
    if (audioKey() !== key) return;
    st.vocal = v; st.instru = i; st.loaded = key; st.off = 0; st.loopKey = null;
    st.peaks = peaks(v); st.ipeaks = peaksAt(i, 100); st.env = vocalEnv(v); st.envBuf = null;
    drawWave(); drawOverview();
    $("#t-end").textContent = fmt(duration());
  } catch (e) { st.loadErr = true; toast(`Audio not loaded (${e.message}). Press play to try again.`, true); }
  finally { $("#loading").hidden = true; $("#btn-play").disabled = false; $("#btn-export").disabled = false; }
}

// What the loaded files really are: vocals stretched by r (voice tempo × beat speed), beat by s.
function rendered() {
  const d = cur.process?.done || {}, s = d.beat ? (d.beat_speed || 1) : 1;
  return { s, r: (d.tempo ?? cur.process.tempo) * s };
}
// the beat's analysis in the stretched beat's seconds
function beatInfo() {
  const i = cur.instru, { s } = rendered();
  return { ...i, bar: i.bar / s, phase: i.phase / s, duration: i.duration / s, bpm: i.bpm * s };
}
// Timeline: output time t = time in the stretched vocal file. Bars of the beat.
function timing() {
  const p = cur.params, v = cur.voice, i = beatInfo(), r = rendered().r;
  const barI = i.bar;
  const entry = Math.round((v.vocal_start - v.phase) / v.bar);         // the bar where the vocals come in
  const origin = (v.phase + entry * v.bar) / r + p.nudge_ms / 1000 + (p.nudge_beats || 0) * barI / 4 + p.nudge_bars * barI;
  const loopStart = i.phase + p.loop_bar * barI, loopLen = p.loop_bars * barI;
  // vocals moved by whole bars of the beat (the beat stays): they play from output time vOff (negative: their start is skipped)
  const vOff = (p.vocal_bars || 0) * barI;
  const endBar = Math.ceil((v.vocal_end - v.phase) / v.bar);
  const end = Math.max(barI, Math.min(st.vocal.duration, (v.phase + endBar * v.bar) / r) + vOff + p.fade_bars * barI);
  // jumps of the vocal song's grid (a shortened bar, a shifted break): the loop jumps with it from that point
  let first = origin; const segs = [];
  for (const x of v.sections || []) { const at = x.at / r + vOff; if (at <= 0) first = origin + x.shift / r; else segs.push({ at, origin: origin + x.shift / r }); }
  segs.unshift({ at: 0, origin: first });
  return { barI, origin, loopStart, loopLen, end, segs, vOff };
}
const duration = () => timing().end;
// one bar before the vocals come in (output time): where to listen while lining up the phrase
function entryTime() { const v = cur.voice, r = rendered().r, e = Math.round((v.vocal_start - v.phase) / v.bar), tm = timing(); return Math.max(0, (v.phase + e * v.bar) / r + tm.vOff - tm.barI); }

function loopBuffer(ctx) {
  // the chosen bars, with a 40 ms crossfade from just before the loop start so the seam is seamless
  const tm = timing(), src = st.instru, sr = src.sampleRate;
  const s0 = Math.round(tm.loopStart * sr), L = Math.round(tm.loopLen * sr), xf = Math.round(0.04 * sr);
  const b = ctx.createBuffer(2, L, sr);
  for (let c = 0; c < 2; c++) {
    const x = src.getChannelData(Math.min(c, src.numberOfChannels - 1)), y = b.getChannelData(c);
    for (let n = 0; n < L; n++) y[n] = x[s0 + n] || 0;
    for (let n = 0; n < xf; n++) { const a = n / xf, k = L - xf + n; y[k] = (x[s0 + k] || 0) * (1 - a) + (x[s0 - xf + n] || 0) * a; }
  }
  return b;
}

function impulse(ctx, size, tone) {
  const p = { reverb_size: size, reverb_tone: tone };
  // dark noise tail: -60 dB after `reverb_size` seconds, brightness = low-pass of the tail
  const sr = ctx.sampleRate, n = Math.round(p.reverb_size * 1.2 * sr), b = ctx.createBuffer(2, n, sr);
  const fc = 1500 * Math.pow(10, p.reverb_tone * 1.0), a = Math.exp(-2 * Math.PI * fc / sr);
  let seed = 12345;
  const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x3fffffff) - 1;
  for (let c = 0; c < 2; c++) {
    const y = b.getChannelData(c); let lp = 0, e = 0;
    for (let i = 0; i < n; i++) {
      lp = a * lp + (1 - a) * rnd();
      y[i] = lp * Math.exp(-6.9 * i / sr / p.reverb_size) * Math.min(1, i / (0.004 * sr));
      e += y[i] * y[i];
    }
    const g = 1 / Math.sqrt(e / 8); for (let i = 0; i < n; i++) y[i] *= g;
  }
  return b;
}

// Vocal activity, 200 frames/s, from the stretched vocals: drives the gap cleanup (gate) and the beat's ducking.
function vocalEnv(buf) {
  const R = 200, hop = Math.round(buf.sampleRate / R), n = Math.floor(buf.length / hop);
  const L = buf.getChannelData(0), Rc = buf.getChannelData(Math.min(1, buf.numberOfChannels - 1)), db = new Float32Array(n);
  for (let i = 0; i < n; i++) { let e = 0; for (let j = i * hop, k = j + hop; j < k; j += 2) e += L[j] * L[j] + Rc[j] * Rc[j]; db[i] = 10 * Math.log10(e / hop + 1e-12); }
  const peak = [...db].sort((a, b) => a - b)[Math.floor(n * 0.99)] || 0;
  // gate: open above peak − 34 dB, held 120 ms, opens 15 ms early, closes over 120 ms
  const gate = new Float32Array(n), duck = new Float32Array(n);
  let hold = 0;
  for (let i = 0; i < n; i++) { if (db[Math.min(n - 1, i + 3)] > peak - 34) hold = 24; gate[i] = hold-- > 0 ? 1 : 0; }
  smooth(gate, R, 0.004, 0.12);
  for (let i = 0; i < n; i++) duck[i] = Math.max(0, Math.min(1, (db[i] - (peak - 30)) / 14));
  smooth(duck, R, 0.03, 0.35);
  return { R, gate, duck };
}
function smooth(a, R, att, rel) {
  const ka = Math.exp(-1 / (att * R)), kr = Math.exp(-1 / (rel * R)); let y = 0;
  for (let i = 0; i < a.length; i++) { const k = a[i] > y ? ka : kr; y = k * y + (1 - k) * a[i]; a[i] = y; }
}
// envelope -> audio-rate control signal (3 kHz buffer): gate − 1 (0 open, −1 shut) and −duck
function envBuffers(ctx) {
  if (st.envBuf?.ctx === ctx && st.envBuf.key === st.loaded) return st.envBuf;
  const E = st.env, sr = 3000, n = Math.ceil(st.vocal.duration * sr) + 1, g = ctx.createBuffer(1, n, sr), d = ctx.createBuffer(1, n, sr);
  const G = g.getChannelData(0), D = d.getChannelData(0), m = E.gate.length - 1;
  for (let i = 0; i < n; i++) { const x = Math.min(m, i / sr * E.R), i0 = Math.floor(x), f = x - i0, i1 = Math.min(m, i0 + 1);
    G[i] = E.gate[i0] + (E.gate[i1] - E.gate[i0]) * f - 1; D[i] = -(E.duck[i0] + (E.duck[i1] - E.duck[i0]) * f); }
  const out = { ctx, key: st.loaded, gate: g, duck: d };
  if (ctx === st.ctx) st.envBuf = out;
  return out;
}
const compOf = c => ({ thr: -30 * c, ratio: 1 + 5 * c, make: dbToGain(30 * c * (1 - 1 / (1 + 5 * c)) * 0.45) });
const duckLin = db => 1 - dbToGain(-db / 3);   // broadband part of the duck: a third of the mid dip

function graph(ctx, startAt, offset, liveMix) {
  // the same graph plays live and renders the export (liveMix: the Vocals / Beat mutes, never exported)
  const p = cur.params, tm = timing(), N = {};
  const beat = tm.barI / 4;
  N.master = ctx.createGain();
  N.limiter = ctx.createDynamicsCompressor();
  N.limiter.threshold.value = -1; N.limiter.knee.value = 0; N.limiter.ratio.value = 20; N.limiter.attack.value = 0.003; N.limiter.release.value = 0.12;
  N.master.connect(N.limiter).connect(ctx.destination);
  const env = envBuffers(ctx), envSrc = buf => { const s = ctx.createBufferSource(); s.buffer = buf; return s; };
  // beat: level, cuts, then the duck (mid dip + a little broadband) driven by the vocals
  N.iGain = ctx.createGain(); N.iGain.gain.value = dbToGain(p.instru_db ?? 0);
  N.iHp = ctx.createBiquadFilter(); N.iHp.type = "highpass"; N.iHp.Q.value = 0.7; N.iHp.frequency.value = p.beat_low_cut ?? 20;
  N.iLp = ctx.createBiquadFilter(); N.iLp.type = "lowpass"; N.iLp.Q.value = 0.7; N.iLp.frequency.value = Math.min(p.beat_high_cut ?? 20000, 20000);
  N.iEq = ctx.createBiquadFilter(); N.iEq.type = "peaking"; N.iEq.frequency.value = 1800; N.iEq.Q.value = 0.7; N.iEq.gain.value = 0;
  N.iDuck = ctx.createGain(); N.iDuck.gain.value = 1;
  N.iMute = ctx.createGain(); N.iMute.gain.value = liveMix && st.mute.i ? 0 : 1;
  N.dSrc = envSrc(env.duck);
  N.dEq = ctx.createGain(); N.dEq.gain.value = p.duck; N.dSrc.connect(N.dEq).connect(N.iEq.gain);
  N.dLin = ctx.createGain(); N.dLin.gain.value = duckLin(p.duck); N.dSrc.connect(N.dLin).connect(N.iDuck.gain);
  // live pitch preview of a not-yet-applied shift (vocals and/or beat), ~25 ms late: the other side waits as much
  const dSemi = previewSemi(), dl = previewDelays();
  N.iDelay = ctx.createDelay(0.1); N.iDelay.delayTime.value = dl.i;
  N.vDelay = ctx.createDelay(0.1); N.vDelay.delayTime.value = dl.v;
  let iOut = N.iMute;
  if (ctx.__pitch) { N.bShift = new AudioWorkletNode(ctx, "pitch-shift", { outputChannelCount: [2] }); N.bShift.parameters.get("semitones").value = previewBeat(); iOut = N.iMute.connect(N.bShift); }
  N.iGain.connect(N.iHp).connect(N.iLp).connect(N.iEq).connect(N.iDuck).connect(N.iMute);
  iOut.connect(N.iDelay).connect(N.master);
  // one looping source per section of the grid, 15 ms crossfade where the loop jumps
  const lb = loopBuffer(ctx), xf = 0.015;
  N.iSrcs = [];
  tm.segs.forEach((sg, k) => {
    const a = sg.at, b = k + 1 < tm.segs.length ? tm.segs[k + 1].at : Infinity;
    if (b <= offset) return;
    const from = Math.max(a, offset), when = startAt + (from - offset);
    const src = ctx.createBufferSource(); src.buffer = lb; src.loop = true;
    const g = ctx.createGain(); src.connect(g).connect(N.iGain);
    g.gain.setValueAtTime(from > offset ? 0 : 1, when);
    if (from > offset) g.gain.linearRampToValueAtTime(1, when + xf);
    src.start(when, ((from - sg.origin) % tm.loopLen + tm.loopLen) % tm.loopLen);
    if (b < Infinity) { const stopAt = startAt + (b - offset); g.gain.setValueAtTime(1, stopAt); g.gain.linearRampToValueAtTime(0, stopAt + xf); src.stop(stopAt + xf + 0.01); }
    N.iSrcs.push(src);
  });
  // vocals: cuts, presence, sibilance, compression, gap cleanup, level
  N.vSrc = ctx.createBufferSource(); N.vSrc.buffer = st.vocal;
  N.hp = ctx.createBiquadFilter(); N.hp.type = "highpass"; N.hp.Q.value = 0.7; N.hp.frequency.value = p.low_cut;
  N.lp = ctx.createBiquadFilter(); N.lp.type = "lowpass"; N.lp.Q.value = 0.5; N.lp.frequency.value = Math.min(p.haze, 20000);
  N.pres = ctx.createBiquadFilter(); N.pres.type = "peaking"; N.pres.frequency.value = 3200; N.pres.Q.value = 0.8; N.pres.gain.value = p.presence;
  N.sib = ctx.createBiquadFilter(); N.sib.type = "peaking"; N.sib.frequency.value = 7000; N.sib.Q.value = 1.6; N.sib.gain.value = p.sibilance;
  const c = compOf(p.comp);
  N.comp = ctx.createDynamicsCompressor(); N.comp.threshold.value = c.thr; N.comp.ratio.value = c.ratio; N.comp.knee.value = 8; N.comp.attack.value = 0.005; N.comp.release.value = 0.14;
  N.make = ctx.createGain(); N.make.gain.value = c.make;
  N.vGate = ctx.createGain(); N.vGate.gain.value = 1;
  N.gSrc = envSrc(env.gate); N.gAmt = ctx.createGain(); N.gAmt.gain.value = p.gate; N.gDelay = ctx.createDelay(0.1); N.gDelay.delayTime.value = dl.g; N.gSrc.connect(N.gDelay).connect(N.gAmt).connect(N.vGate.gain);
  N.vMute = ctx.createGain(); N.vMute.gain.value = liveMix && st.mute.v ? 0 : 1;
  N.vGain = ctx.createGain(); N.vGain.gain.value = dbToGain(p.vocal_db);
  let vIn = N.vSrc;
  if (ctx.__pitch) { N.shift = new AudioWorkletNode(ctx, "pitch-shift", { outputChannelCount: [2] }); N.shift.parameters.get("semitones").value = dSemi; N.vSrc.connect(N.shift); vIn = N.shift; }
  vIn.connect(N.vDelay).connect(N.hp).connect(N.lp).connect(N.pres).connect(N.sib).connect(N.comp).connect(N.make).connect(N.vGate).connect(N.vMute).connect(N.vGain).connect(N.master);
  // space: reverb and echo sends of each track, after its level and solo (a muted track sends nothing)
  N.sp = { "": spaceSends(ctx, N.master, N.vGain, p, "", beat) };
  N.sp.b_ = spaceSends(ctx, N.master, iOut, p, "b_", beat);
  // start + fade out on the last bars
  const end = tm.end;
  // vocals and their envelopes (gap cleanup, duck) start together, moved by vOff
  const vt = offset - tm.vOff;
  if (vt < st.vocal.duration) for (const x of [N.vSrc, N.gSrc, N.dSrc]) x.start(startAt + Math.max(0, -vt), Math.max(0, vt));
  N.vStart = { when: startAt + Math.max(0, -vt), at: Math.max(0, vt) };
  const fadeStart = end - p.fade_bars * tm.barI;
  const g = N.master.gain, now = startAt;
  g.setValueAtTime(offset >= fadeStart ? Math.max(0, (end - offset) / Math.max(0.01, end - fadeStart)) : 1, now);
  if (offset < fadeStart) g.setValueAtTime(1, now + fadeStart - offset);
  g.linearRampToValueAtTime(0, now + Math.max(0.01, end - offset));
  for (const x of N.iSrcs) try { x.stop(now + Math.max(0.01, end - offset) + 0.05); } catch {}
  return N;
}

// reverb (dry stays at full level: the reverb only adds) + ping-pong echo on the dotted eighth of the beat
function spaceSends(ctx, master, from, p, x, beat) {
  const S = {}, k = n => p[x + n];
  S.rvSend = ctx.createGain(); S.rvSend.gain.value = k("reverb_mix");
  S.pre = ctx.createDelay(1); S.pre.delayTime.value = k("predelay") / 1000;
  S.conv = ctx.createConvolver(); S.conv.normalize = false; S.conv.buffer = impulse(ctx, k("reverb_size"), k("reverb_tone"));
  from.connect(S.rvSend).connect(S.pre).connect(S.conv).connect(master);
  S.ecSend = ctx.createGain(); S.ecSend.gain.value = k("echo_mix");
  S.ecBp = ctx.createBiquadFilter(); S.ecBp.type = "bandpass"; S.ecBp.frequency.value = 1400; S.ecBp.Q.value = 0.6;
  S.dL = ctx.createDelay(2); S.dL.delayTime.value = beat * 0.75;
  S.dR = ctx.createDelay(2); S.dR.delayTime.value = beat * 0.75;
  S.fb = ctx.createGain(); S.fb.gain.value = k("echo_feedback");
  const pl = ctx.createStereoPanner(), pr = ctx.createStereoPanner(); pl.pan.value = -0.7; pr.pan.value = 0.7;
  from.connect(S.ecSend).connect(S.ecBp).connect(S.dL);
  S.dL.connect(pl).connect(master); S.dL.connect(S.dR); S.dR.connect(pr).connect(master); S.dR.connect(S.fb).connect(S.dL);
  return S;
}
const irT = {};   // one timer per track: a preset changes length and brightness together
function live(k) {
  if (TIMING_KEYS.includes(k)) {
    if (!st.vocal) return;
    $("#t-end").textContent = fmt(duration());
    drawWave();
    if (st.playing) { const t = now(); stop(true); play(t); }
    return;
  }
  const N = st.nodes; if (!N) return;
  const p = cur.params, t = st.ctx.currentTime, tc = 0.03;
  const map = { vocal_db: [N.vGain.gain, dbToGain(p.vocal_db)], instru_db: [N.iGain.gain, dbToGain(p.instru_db)],
    beat_low_cut: [N.iHp.frequency, p.beat_low_cut], beat_high_cut: [N.iLp.frequency, Math.min(p.beat_high_cut, 20000)], low_cut: [N.hp.frequency, p.low_cut],
    haze: [N.lp.frequency, Math.min(p.haze, 20000)], presence: [N.pres.gain, p.presence],
    sibilance: [N.sib.gain, p.sibilance], gate: [N.gAmt.gain, p.gate], duck: [N.dEq.gain, p.duck] };
  for (const x of ["", "b_"]) {
    const S = N.sp[x];
    Object.assign(map, { [`${x}reverb_mix`]: [S.rvSend.gain, p[`${x}reverb_mix`]], [`${x}predelay`]: [S.pre.delayTime, p[`${x}predelay`] / 1000],
      [`${x}echo_mix`]: [S.ecSend.gain, p[`${x}echo_mix`]], [`${x}echo_feedback`]: [S.fb.gain, p[`${x}echo_feedback`]] });
  }
  if (map[k]) map[k][0].setTargetAtTime(map[k][1], t, tc);
  if (k === "duck") N.dLin.gain.setTargetAtTime(duckLin(p.duck), t, tc);
  if (k === "comp") { const c = compOf(p.comp); N.comp.threshold.setTargetAtTime(c.thr, t, tc); N.comp.ratio.setTargetAtTime(c.ratio, t, tc); N.make.gain.setTargetAtTime(c.make, t, tc); }
  const m = k.match(/^(b_)?reverb_(size|tone)$/);
  if (m) { const x = m[1] || ""; clearTimeout(irT[x]); irT[x] = setTimeout(() => { if (st.nodes) st.nodes.sp[x].conv.buffer = impulse(st.ctx, cur.params[`${x}reverb_size`], cur.params[`${x}reverb_tone`]); }, 120); }
}
function applyAll() { for (const k of Object.keys(DEFAULTS)) if (!TIMING_KEYS.includes(k)) live(k); }

function now() { return st.playing ? st.off + (st.ctx.currentTime - st.t0) : st.off; }
async function play(from) {
  if (st.playing && from != null) stop(true);
  if (st.ctx) st.ctx.resume();   // inside the tap: phones only unlock audio during a user gesture
  if (st.loaded !== audioKey()) { st.loadErr = false; await loadAudio(); if (st.loaded !== audioKey()) return; }
  await st.ctx.resume(); await withPitch(st.ctx);
  st.off = from ?? st.off;
  if (st.off >= duration() - 0.05) st.off = 0;
  st.t0 = st.ctx.currentTime + 0.03;
  stopPreview();
  st.nodes = graph(st.ctx, st.t0, st.off, true);
  st.playing = true;
  playIcon();
  tick();
}
function stop(keep) {
  if (st.playing) st.off = now();
  if (st.nodes) { for (const x of [st.nodes.vSrc, st.nodes.gSrc, st.nodes.dSrc, ...st.nodes.iSrcs]) try { x.stop(); } catch {} st.nodes.master.disconnect(); st.nodes.limiter.disconnect(); }
  st.nodes = null; st.playing = false;
  cancelAnimationFrame(st.raf);
  if (!keep) playIcon();
}
function playIcon() {
  $("#ic-play").toggleAttribute("hidden", st.playing); $("#ic-pause").toggleAttribute("hidden", !st.playing);   // SVG: no .hidden property
  $("#btn-play").setAttribute("aria-label", st.playing ? "Pause" : "Play");
}
function tick() {
  const t = now(), d = duration();
  if (t >= d) { stop(); st.off = 0; }
  $("#t-now").textContent = fmt(Math.min(t, d));
  $("#playhead").style.transform = `translateX(${(Math.min(t, d) / d) * $("#wave").clientWidth}px)`;
  $("#wave").setAttribute("aria-valuenow", Math.round(t));
  $("#wave").setAttribute("aria-valuetext", fmt(t));
  if (st.playing) st.raf = requestAnimationFrame(tick);
}

// ---------- waveform ----------
function peaks(v) {
  const n = 1200, x = v.getChannelData(0), step = Math.floor(x.length / n), out = new Float32Array(n);
  for (let i = 0; i < n; i++) { let m = 0; for (let j = i * step; j < (i + 1) * step; j += 16) m = Math.max(m, Math.abs(x[j])); out[i] = m; }
  const mx = Math.max(...out) || 1; return out.map(a => a / mx);
}
function peaksAt(b, rate) {   // max per 1/rate s, normalised
  const x = b.getChannelData(0), hop = Math.round(b.sampleRate / rate), n = Math.floor(x.length / hop), out = new Float32Array(n);
  for (let i = 0; i < n; i++) { let m = 0; for (let j = i * hop, k = j + hop; j < k; j += 8) m = Math.max(m, Math.abs(x[j])); out[i] = m; }
  let mx = 0; for (const a of out) mx = Math.max(mx, a); return out.map(a => a / (mx || 1));
}
const css = k => getComputedStyle(document.body).getPropertyValue(k).trim();
function canvas2d(c) {
  const w = c.clientWidth, h = c.clientHeight, dpr = devicePixelRatio || 1;
  c.width = Math.round(w * dpr); c.height = Math.round(h * dpr);
  const g = c.getContext("2d"); g.scale(dpr, dpr); return { g, w, h };
}
// Two lanes on one timeline: the vocals on top, the looped beat below; loop seams in accent, bars faint.
function drawWave() {
  if (!st.peaks || !cur || st.loaded !== audioKey()) return;
  const { g, w, h } = canvas2d($("#wave-c")), d = duration(), tm = timing(), vd = st.vocal.duration;
  const top = h * 0.56, gap = 3, acc = css("--acc"), mut = css("--mut");
  // bars, then loop seams
  // bar ticks in the beat lane only; seams of the loop across both lanes
  g.fillStyle = css("--line2");
  if (w / (d / tm.barI) >= 6) tm.segs.forEach((sg, k) => {
    const b = k + 1 < tm.segs.length ? tm.segs[k + 1].at : d;
    for (let t = sg.origin - Math.ceil((sg.origin - sg.at) / tm.barI) * tm.barI; t < b; t += tm.barI) if (t >= sg.at && t > 0) g.fillRect((t / d) * w, top, 1, h - top);
  });
  g.fillStyle = acc; g.globalAlpha = 0.55;
  tm.segs.forEach((sg, k) => {
    const b = k + 1 < tm.segs.length ? tm.segs[k + 1].at : d;
    for (let t = sg.origin - Math.ceil((sg.origin - sg.at) / tm.loopLen) * tm.loopLen; t < b; t += tm.loopLen) if (t >= sg.at && t > 0) g.fillRect((t / d) * w - 0.5, 0, 1.5, h);
  });
  // vocals
  g.globalAlpha = 1;
  const n = st.peaks.length;
  for (let x = 0; x < w; x++) {
    const t = x / w * d - tm.vOff; if (t < 0) continue; if (t > vd) break;
    const a = st.peaks[Math.min(n - 1, Math.floor(t / vd * n))] * (top - gap - 4);
    g.globalAlpha = st.mute.v ? 0.2 : 0.9; g.fillStyle = acc;
    g.fillRect(x, (top - gap) / 2 - a / 2, 1, Math.max(1, a));
  }
  // beat lane: what the loop plays at each moment
  const ip = st.ipeaks, R = 100, lane = h - top - 2;
  g.fillStyle = mut;
  for (let x = 0; x < w; x++) {
    const t = x / w * d; let sg = tm.segs[0];
    for (const s_ of tm.segs) if (s_.at <= t) sg = s_;
    const pos = tm.loopStart + (((t - sg.origin) % tm.loopLen) + tm.loopLen) % tm.loopLen;
    const a = (ip[Math.min(ip.length - 1, Math.floor(pos * R))] || 0) * (lane - 2);
    g.globalAlpha = st.mute.i ? 0.15 : 0.55;
    g.fillRect(x, top + lane / 2 - a / 2 + 1, 1, Math.max(1, a));
  }
  g.globalAlpha = 1;
  tick();
}
// The whole beat with the looped bars lit: click a bar to loop from there
function drawOverview() {
  const c = $("#ov-c"); if (!c || !st.ipeaks || st.loaded !== audioKey() || !cur?.instru?.bar) return;
  const { g, w, h } = canvas2d(c), i = beatInfo(), ip = st.ipeaks, D = ip.length / 100, p = cur.params;
  const x0 = (i.phase + p.loop_bar * i.bar) / D * w, x1 = (i.phase + (p.loop_bar + p.loop_bars) * i.bar) / D * w;
  g.fillStyle = css("--accsoft"); g.fillRect(x0, 0, x1 - x0, h);
  g.fillStyle = css("--line2");
  for (let k = 0, t = i.phase; t < D; k++, t += i.bar) if (k % 4 === 0) g.fillRect(t / D * w, k % 16 === 0 ? 0 : h - 6, 1, k % 16 === 0 ? h : 6);
  g.font = `600 10px ${css("--font")}`; g.fillStyle = css("--mut");
  for (let k = 0, t = i.phase; t < D; k += 16, t += 16 * i.bar) g.fillText(String(k + 1), t / D * w + 3, 11);
  for (let x = 0; x < w; x++) {
    const a0 = Math.floor(x / w * ip.length), a1 = Math.max(a0 + 1, Math.floor((x + 1) / w * ip.length)); let m = 0;
    for (let j = a0; j < a1; j++) m = Math.max(m, ip[j]);
    const inLoop = x >= x0 && x < x1, a = m * (h - 18);
    g.fillStyle = inLoop ? css("--acc") : css("--mut"); g.globalAlpha = inLoop ? 0.95 : 0.45;
    g.fillRect(x, 14 + (h - 14) / 2 - a / 2, 1, Math.max(1, a));
  }
  g.globalAlpha = 1;
  $("#overview").setAttribute("aria-label", `Loop: bars ${p.loop_bar + 1} to ${p.loop_bar + p.loop_bars}`);
}
function pickLoop(e) {
  if (!st.ipeaks || st.loaded !== audioKey()) return;   // the beat is still loading
  const el = $("#overview"), i = beatInfo(), D = st.ipeaks.length / 100;
  const at = ev => {
    const r = el.getBoundingClientRect(), t = (ev.clientX - r.left) / r.width * D;
    const mx = ctlMax("loop_bar") ?? 64, bar = Math.max(0, Math.min(mx, Math.floor((t - i.phase) / i.bar)));
    if (bar !== cur.params.loop_bar) setMany({ loop_bar: bar });
    drawOverview();
  };
  el.setPointerCapture(e.pointerId); at(e);
  const mv = ev => at(ev), up = () => { for (const [t, f] of [["pointermove", mv], ["pointerup", up], ["pointercancel", up]]) el.removeEventListener(t, f); };
  el.addEventListener("pointermove", mv); el.addEventListener("pointerup", up); el.addEventListener("pointercancel", up);
}
function seekFromEvent(e) {
  const r = $("#wave").getBoundingClientRect();
  const t = Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)) * duration();
  if (st.playing) { stop(true); play(t); } else { st.off = t; tick(); }
}

// ---------- export ----------
async function exportMp3() {
  const btn = $("#btn-export");
  btn.disabled = true; const label = btn.innerHTML; btn.textContent = "Rendering…";
  try {
    const d = duration(), ctx = new OfflineAudioContext(2, Math.ceil(d * 44100), 44100);
    await withPitch(ctx); graph(ctx, 0, 0, false);   // a pitch not yet applied is exported as previewed
    const buf = await ctx.startRendering();
    btn.textContent = "Saving…";
    cur = { ...(await api(`/api/projects/${cur.id}/render`, { method: "POST", headers: { "Content-Type": "audio/wav" }, body: wav(buf) })), params: cur.params };
    renderRenders(); loadList();
    const r = cur.renders[0], a = document.createElement("a");
    a.href = `/files/${cur.id}/${r.file}`; a.download = fileName(r); document.body.append(a); a.click(); a.remove();
    toast("Exported and downloaded. It is also kept under Exports.");
  } catch (e) { toast(`Export failed: ${e.message}`, true); }
  finally { btn.disabled = false; btn.innerHTML = label; }
}
function wav(buf) {
  const n = buf.length, ch = 2, out = new DataView(new ArrayBuffer(44 + n * ch * 2));
  const w = (o, s) => [...s].forEach((c, i) => out.setUint8(o + i, c.charCodeAt(0)));
  w(0, "RIFF"); out.setUint32(4, 36 + n * ch * 2, true); w(8, "WAVEfmt "); out.setUint32(16, 16, true); out.setUint16(20, 1, true);
  out.setUint16(22, ch, true); out.setUint32(24, 44100, true); out.setUint32(28, 44100 * ch * 2, true); out.setUint16(32, ch * 2, true);
  out.setUint16(34, 16, true); w(36, "data"); out.setUint32(40, n * ch * 2, true);
  const L = buf.getChannelData(0), R = buf.getChannelData(1);
  // the limiter is not a brick wall: scale the peak under full scale instead of clipping (the server sets the loudness after)
  let pk = 0; for (let i = 0; i < n; i++) pk = Math.max(pk, Math.abs(L[i]), Math.abs(R[i]));
  const k = pk > 0.98 ? 0.98 / pk : 1;
  for (let i = 0, o = 44; i < n; i++, o += 4) {
    out.setInt16(o, Math.max(-1, Math.min(1, L[i] * k)) * 32767, true); out.setInt16(o + 2, Math.max(-1, Math.min(1, R[i] * k)) * 32767, true);
  }
  return out.buffer;
}
function fileName(r) { return `${cur.name.replace(/[\\/:*?"<>|]+/g, " ").trim()} (${r.file.slice(8, 23)}).mp3`; }
// Exports: one shared player, a row each (play, when, length, the settings it was made with)
const prev = { a: new Audio(), file: null };
prev.a.preload = "none";
function stopPreview() { prev.a.pause(); prev.file = null; for (const b of document.querySelectorAll(".r-play")) setRowIcon(b, false); }
function setRowIcon(b, on) { b.innerHTML = on ? ICON_PAUSE : ICON_PLAY; b.setAttribute("aria-label", on ? "Pause this export" : "Play this export"); b.closest(".r-row")?.classList.toggle("playing", on); }
const ICON_PLAY = `<svg width="14" height="14" viewBox="0 0 18 18" aria-hidden="true"><path d="M5 3l10 6-10 6z" fill="currentColor"/></svg>`;
const ICON_RESET = `<svg width="13" height="13" viewBox="0 0 14 14" aria-hidden="true"><path d="M2.5 7a4.5 4.5 0 1 0 1.4-3.3M2.5 1.8v2.4h2.4" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
const ICON_PAUSE = `<svg width="14" height="14" viewBox="0 0 18 18" aria-hidden="true"><path d="M4 3h3.5v12H4zM10.5 3H14v12h-3.5z" fill="currentColor"/></svg>`;
prev.a.addEventListener("timeupdate", () => {
  const row = document.querySelector(`.r-row[data-file="${prev.file}"]`); if (!row || !prev.a.duration) return;
  row.querySelector(".r-bar i").style.transform = `scaleX(${prev.a.currentTime / prev.a.duration})`;
  row.querySelector(".r-len").textContent = `${fmt(prev.a.currentTime)} / ${fmt(prev.a.duration)}`;
});
prev.a.addEventListener("ended", stopPreview);
function renderRenders() {
  const list = $("#r-list"), rs = cur.renders || [];
  $("#r-count").textContent = rs.length;
  list.innerHTML = rs.length ? "" : `<p class="mut r-empty">Exports land here, each with the settings it was made with.</p>`;
  for (const r of rs) {
    const row = document.createElement("div");
    row.className = "r-row"; row.dataset.file = r.file;
    const when = new Date(r.created * 1000).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
    const fname = fileName(r), src = `/files/${cur.id}/${r.file}`;
    row.innerHTML = `<button class="btn icon r-play" type="button"></button>
      <div class="r-main"><span class="r-when num">${when}</span><span class="r-len num mut">${r.size ? fmt(r.size * 8 / 320000) : ""}</span>
      <div class="r-bar" title="Seek"><i></i></div></div>
      <button class="btn mini" type="button" data-load title="Put these settings back">Use settings</button>
      <a class="btn mini" download href="${src}">Download</a>
      <button class="btn mini ghost del" type="button" data-del aria-label="Delete the export of ${when}">Delete</button>`;
    setRowIcon(row.querySelector(".r-play"), prev.file === r.file && !prev.a.paused);
    row.querySelector("a[download]").setAttribute("download", fname);
    row.querySelector(".r-play").onclick = e => {
      if (prev.file === r.file && !prev.a.paused) return stopPreview();
      stop(); stopPreview();
      prev.file = r.file; prev.a.src = src; prev.a.play().catch(err => toast(`Can't play: ${err.message}`, true));
      setRowIcon(e.currentTarget, true);
    };
    row.querySelector(".r-bar").onclick = e => {
      if (prev.file !== r.file || !prev.a.duration) return;
      const b = e.currentTarget.getBoundingClientRect(); prev.a.currentTime = (e.clientX - b.left) / b.width * prev.a.duration;
    };
    row.querySelector("[data-load]").onclick = () => { cur.params = { ...DEFAULTS, ...NEW_OFF, ...r.params }; normNudge(cur.params); applyAll(); live("loop_bar"); buildControls(); save(); toast("Settings restored."); };
    row.querySelector("[data-del]").onclick = async () => {
      if (!(await confirmBox(`Delete the export of ${when}?`))) return;
      if (prev.file === r.file) stopPreview();
      cur = { ...(await api(`/api/projects/${cur.id}/${r.file}`, { method: "DELETE" })), params: cur.params };
      renderRenders(); loadList();
    };
    list.append(row);
  }
}

// ---------- ui plumbing ----------
let toastT = 0;
function toast(msg, bad) {
  const t = $("#toast"); t.textContent = msg; t.className = `toast ${bad ? "bad" : "ok"}`; t.hidden = false;
  clearTimeout(toastT); toastT = setTimeout(() => (t.hidden = true), bad ? 7000 : 3500);
}
function confirmBox(text) {
  const d = $("#dlg-confirm"); $("#dlg-c-text").textContent = text;
  d.returnValue = ""; d.showModal();
  return new Promise(res => d.addEventListener("close", () => res(d.returnValue === "ok"), { once: true }));
}
let newOpener = null;
function openNew(e) { newOpener = e?.currentTarget || document.activeElement; $("#new-err").hidden = true; $("#form-new").reset(); $("#dlg-new").showModal(); }
$("#btn-new").onclick = openNew;
document.addEventListener("click", e => { if (e.target.closest("[data-open-new]")) openNew(e); });
$("#btn-cancel-new").onclick = () => $("#dlg-new").close();
$("#dlg-new").addEventListener("close", () => newOpener?.focus?.());
$("#form-new").addEventListener("submit", async e => {
  e.preventDefault();
  const f = e.target, b = $("#btn-create");
  b.disabled = true; b.textContent = "Creating…";
  try {
    const body = { name: f.elements.name.value, voice_url: await sourceOf(f, "voice"), instru_url: await sourceOf(f, "instru") };
    const p = await api("/api/projects", { method: "POST", body: JSON.stringify(body) });
    $("#dlg-new").close(); location.hash = p.id;
  } catch (err) { const m = $("#new-err"); m.textContent = err.message; m.hidden = false; }
  finally { b.disabled = false; b.textContent = "Create"; }
});
$("#btn-save-preset").onclick = () => { const f = $("#form-preset"); f.reset(); const h = $("#preset-hint"); h.textContent = "Keeps the vocal tone, reverb and echo. Same name replaces it."; h.classList.remove("err-msg"); f.name.removeAttribute("aria-invalid"); const act = Object.keys(custom).find(n => isOn(custom[n])); if (act) f.name.value = act; $("#dlg-preset").showModal(); };
$("#btn-cancel-preset").onclick = () => $("#dlg-preset").close();
$("#dlg-preset").addEventListener("close", () => $("#btn-save-preset").focus());
$("#form-preset").addEventListener("submit", async e => {
  e.preventDefault();
  const name = e.target.name.value.trim(); if (!name) return;
  if (name in PRESETS || name.startsWith(".")) { const m = $("#preset-hint"); m.textContent = name in PRESETS ? `“${name}” is a built-in preset: pick another name.` : "A name can't start with a dot."; m.classList.add("err-msg"); e.target.name.setAttribute("aria-invalid", "true"); return; }
  const params = Object.fromEntries(PRESET_KEYS.map(k => [k, cur.params[k]]));
  try { custom = await api(`/api/presets/${encodeURIComponent(name)}`, { method: "PUT", body: JSON.stringify({ params }) }); }
  catch (err) { return toast(`Not saved: ${err.message}`, true); }
  $("#dlg-preset").close(); renderPresets(); toast(`Preset “${name}” saved. It is in the list on every mashup.`);
});
$("#btn-del-preset").onclick = async () => {
  const name = $("#btn-del-preset").dataset.name; if (!name) return;
  if (!(await confirmBox(`Delete the preset “${name}”? Mashups keep their settings.`))) return;
  custom = await api(`/api/presets/${encodeURIComponent(name)}`, { method: "DELETE" }); renderPresets();
};
api("/api/presets").then(p => { custom = p; if (cur?.status === "ready") renderPresets(); }).catch(() => {});
$("#btn-play").onclick = () => (st.playing ? stop() : play());
$("#btn-export").onclick = exportMp3;
$("#btn-reset").onclick = () => { const keep = { loop_bar: cur.instru.loop_bar }; cur.params = { ...DEFAULTS, ...keep, loop_bars: 8 }; applyAll(); live("loop_bar"); buildControls(); save(); };
$("#btn-retry").onclick = async () => { cur = { ...(await api(`/api/projects/${cur.id}/retry`, { method: "POST" })), params: cur.params }; render(); watch(); };
$("#form-fix").addEventListener("submit", async e => {
  e.preventDefault();
  const f = e.target, m = $("#fix-err"); m.hidden = true;
  try {
    const body = { voice_url: await sourceOf(f, "voice", cur.voice.url), instru_url: await sourceOf(f, "instru", cur.instru.url) };
    await api(`/api/projects/${cur.id}`, { method: "PUT", body: JSON.stringify(body) });
    f.voice_file.value = f.instru_file.value = "";
    cur = { ...(await api(`/api/projects/${cur.id}/retry`, { method: "POST" })), params: cur.params }; render(); watch();
  } catch (err) { m.textContent = err.message; m.hidden = false; }
});
$("#btn-back").onclick = () => (location.hash = "");
$("#btn-delete").onclick = async () => {
  if (!(await confirmBox(`Delete “${cur.name}” and its exports? This cannot be undone.`))) return;
  await api(`/api/projects/${cur.id}`, { method: "DELETE" }); location.hash = "";
};
$("#p-name").addEventListener("change", async e => {
  const v = e.target.value.trim(); if (!v) { e.target.value = cur.name; return; }
  cur = { ...(await api(`/api/projects/${cur.id}`, { method: "PUT", body: JSON.stringify({ name: v }) })), params: cur.params }; loadList();
});
$("#p-name").addEventListener("keydown", e => { if (e.key === "Enter") e.target.blur(); });
const wave = $("#wave");
let dragging = false;
wave.addEventListener("pointerdown", e => { dragging = true; wave.setPointerCapture(e.pointerId); seekFromEvent(e); });
wave.addEventListener("pointermove", e => { if (dragging && !st.playing) seekFromEvent(e); });
wave.addEventListener("pointerup", () => (dragging = false));
wave.addEventListener("keydown", e => {
  const d = { ArrowLeft: -5, ArrowRight: 5, Home: -1e9, End: 1e9 }[e.key]; if (d == null) return;
  e.preventDefault(); const t = Math.max(0, Math.min(duration(), now() + d));
  if (st.playing) { stop(true); play(t); } else { st.off = t; tick(); }
});
document.addEventListener("keydown", e => {
  if (e.code === "Space" && !e.target.closest("input,textarea,button,a,dialog,[role=slider]") && cur?.status === "ready") { e.preventDefault(); $("#btn-play").click(); }
});
addEventListener("resize", () => { drawWave(); drawOverview(); });
matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => { drawWave(); drawOverview(); });
new MutationObserver(() => { drawWave(); drawOverview(); }).observe(document.documentElement, { attributeFilter: ["data-theme"] });
// Solo: hear the vocals or the beat alone (live only: the export is always the full mix)
document.querySelector("#mutes").addEventListener("click", e => {
  const b = e.target.closest("[data-m]"); if (!b) return;
  const k = b.dataset.m, other = k === "v" ? "i" : "v";
  const solo = !st.mute[other];          // first click: solo this one; again: both back
  st.mute[k] = false; st.mute[other] = solo;
  for (const x of document.querySelectorAll("#mutes [data-m]")) { const on = !st.mute[x.dataset.m] && (solo ? x === b : false); x.classList.toggle("on", on); x.setAttribute("aria-pressed", on); }
  const N = st.nodes;
  if (N) { N.vMute.gain.setTargetAtTime(st.mute.v ? 0 : 1, st.ctx.currentTime, 0.01); N.iMute.gain.setTargetAtTime(st.mute.i ? 0 : 1, st.ctx.currentTime, 0.01); }
  drawWave();
});
addEventListener("hashchange", () => openProject(location.hash.slice(1)));
openProject(location.hash.slice(1));
