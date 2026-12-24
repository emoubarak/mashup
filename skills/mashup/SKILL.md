---
name: mashup
description: Put the vocals of one song on the beat of another on Linux, matched in tempo and key, and mix it in a web page. Use to make or prepare a mashup from two audio files or links, or to install and diagnose mashup.
---

# mashup

- Is it set up: `mashup doctor --json`, then `mashup status --json`.
- Install: `uv sync` in the clone, `mashup install` (config and unit), `mashup install --enable` (starts it).
- Page: `mashup serve`, then http://127.0.0.1:8540.
- From the shell: `mashup new VOCALS BEAT` prints the id; `mashup prepare ID --from stretch --semitones 2`.

Only process audio the user has the rights to. Do not turn on browser cookies without the user asking.
