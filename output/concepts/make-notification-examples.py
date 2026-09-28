"""Generate three original, short message-notification sound concepts."""

from math import exp, pi, sin, tanh
from pathlib import Path
import struct
import wave


RATE = 44_100
OUT = Path(__file__).resolve().parent


def note(t, start, frequency, duration, brightness=0.18):
    phase = t - start
    if phase < 0 or phase >= duration:
        return 0.0
    attack = min(1.0, phase / 0.009)
    release = min(1.0, (duration - phase) / 0.045)
    envelope = attack * release * exp(-2.7 * phase / duration)
    fundamental = sin(2 * pi * frequency * phase)
    overtone = brightness * sin(2 * pi * frequency * 2.01 * phase)
    return envelope * (fundamental + overtone)


CONCEPTS = {
    "takt-sound-a-soft-pair.wav": (0.43, [(0.0, 587.3, 0.25, 0.11), (0.12, 784.0, 0.27, 0.10)]),
    "takt-sound-b-clear-pulse.wav": (0.39, [(0.0, 880.0, 0.22, 0.25), (0.10, 1174.7, 0.24, 0.19)]),
    "takt-sound-c-warm-chime.wav": (0.52, [(0.0, 392.0, 0.28, 0.08), (0.13, 587.3, 0.31, 0.12), (0.23, 784.0, 0.27, 0.08)]),
}


for filename, (length, notes) in CONCEPTS.items():
    samples = []
    for index in range(int(length * RATE)):
        t = index / RATE
        value = sum(note(t, *spec) for spec in notes)
        samples.append(tanh(value * 0.85))
    peak = max(abs(sample) for sample in samples)
    scale = 0.62 / peak
    pcm = b"".join(struct.pack("<h", round(sample * scale * 32767)) for sample in samples)
    with wave.open(str(OUT / filename), "wb") as audio:
        audio.setnchannels(1)
        audio.setsampwidth(2)
        audio.setframerate(RATE)
        audio.writeframes(pcm)
