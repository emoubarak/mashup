"""Synthetic songs for the tests and the screenshot: drums, chords and a gated melody, generated from sine waves and
noise. The melody (the "vocals") is written out of phase between left and right, the rest in phase, so that
stub_separator.py can split a song exactly without a model."""
import numpy as np
import soundfile as sf

SR = 44100


def hz(midi):
    return 440.0 * 2 ** ((midi - 69) / 12)


def tone(midi, dur, harmonics=(1.0, 0.4, 0.2)):
    t = np.arange(int(dur * SR)) / SR
    y = sum(a * np.sin(2 * np.pi * hz(midi) * (i + 1) * t) for i, a in enumerate(harmonics))
    ramp = np.minimum(1, np.minimum(t / 0.008, (dur - t) / 0.03).clip(0))
    return y * ramp


def add(dest, at, sound):
    a = int(at * SR)
    n = min(len(sound), len(dest) - a)
    if n > 0:
        dest[a:a + n] += sound[:n]


def song(path, bpm, tonic, bars=32, seed=1):
    """A major-key song: tonic is a MIDI note (60 = C). Vocals enter at bar 4 and stop 4 bars before the end."""
    rng = np.random.default_rng(seed)
    beat = 60 / bpm
    n = int(bars * 4 * beat * SR)
    band, voice = np.zeros(n), np.zeros(n)
    t = np.arange(int(0.18 * SR)) / SR
    kick = np.sin(2 * np.pi * (55 + 60 * np.exp(-t / 0.02)) * t) * np.exp(-t / 0.06)
    snare = rng.standard_normal(len(t)) * np.exp(-t / 0.04)
    hat = np.diff(rng.standard_normal(int(0.03 * SR) + 1)) * np.exp(-np.arange(int(0.03 * SR)) / SR / 0.008)
    chords = [(0, 4, 7), (5, 9, 12), (7, 11, 14), (0, 4, 7)]     # I IV V I, one per bar
    scale = [0, 2, 4, 5, 7, 9, 11, 12]
    phrase = [0, 2, 4, 2, 7, 4, 2, 0]
    for bar in range(bars):
        t0 = bar * 4 * beat
        chord = chords[bar % 4]
        for note in chord:
            add(band, t0, 0.07 * tone(tonic + note, 4 * beat))
        add(band, t0, 0.18 * tone(tonic - 24 + chord[0], 2 * beat))
        for b in range(4):
            add(band, t0 + b * beat, 0.7 * kick if b in (0,) else (0.35 * snare if b == 2 else 0.0 * kick))
            for half in (0, 0.5):
                add(band, t0 + (b + half) * beat, 0.08 * hat)
        if 4 <= bar < bars - 4 and bar % 4 != 3:
            for i in range(6):
                step = phrase[(bar + i) % len(phrase)]
                add(voice, t0 + i * beat / 2, 0.22 * tone(tonic + 12 + scale[step % len(scale)], beat * 0.4))
    stereo = np.stack([band + voice, band - voice], 1)
    sf.write(str(path), stereo * min(1.0, 0.9 / np.abs(stereo).max()), SR, subtype="PCM_16")
    return path
