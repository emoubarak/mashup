"""Stands in for the separation model on the synthetic songs: vocals = (L - R) / 2, instrumental = (L + R) / 2.
    python stub_separator.py <input.wav> <outdir>"""
import sys
from pathlib import Path
import numpy as np
import soundfile as sf

y, sr = sf.read(sys.argv[1], always_2d=True)
out = Path(sys.argv[2])
for name, mono in (("vocals", (y[:, 0] - y[:, 1]) / 2), ("instrumental", (y[:, 0] + y[:, 1]) / 2)):
    sf.write(str(out / f"{name}.wav"), np.stack([mono, mono], 1), sr, subtype="PCM_16")
