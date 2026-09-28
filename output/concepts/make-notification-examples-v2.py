"""Original, non-melodic incoming-message notification sketches."""

from math import exp, pi, sin, tanh
from pathlib import Path
from random import Random
import struct
import wave


RATE = 44_100
OUT = Path(__file__).resolve().parent


def rounded_tap(phase, pitch=440.0):
    if phase < 0:
        return 0.0
    body = sin(2 * pi * pitch * (1 - exp(-10 * phase)) / 10)
    return body * (1 - exp(-phase / 0.002)) * exp(-phase / 0.054)


def airy_pop(phase):
    if phase < 0:
        return 0.0
    chirp = sin(2 * pi * 690 * (1 - exp(-8 * phase)) / 8)
    return chirp * (1 - exp(-phase / 0.006)) * exp(-phase / 0.085)


def make_audio(filename, length, voice):
    rng = Random(28)
    lowpass = 0.0
    samples = []
    for index in range(int(length * RATE)):
        t = index / RATE
        noise = rng.uniform(-1, 1)
        lowpass = 0.84 * lowpass + 0.16 * noise
        snap = (noise - lowpass) * exp(-t / 0.007)
        samples.append(tanh(voice(t, snap)))
    peak = max(abs(sample) for sample in samples)
    pcm = b"".join(struct.pack("<h", round(sample * 0.58 / peak * 32767)) for sample in samples)
    with wave.open(str(OUT / filename), "wb") as audio:
        audio.setnchannels(1)
        audio.setsampwidth(2)
        audio.setframerate(RATE)
        audio.writeframes(pcm)


make_audio("takt-v2-a-soft-tap.wav", 0.23,
           lambda t, snap: rounded_tap(t, 420) + 0.16 * snap)
make_audio("takt-v2-b-double-tick.wav", 0.28,
           lambda t, snap: rounded_tap(t, 510) + 0.60 * rounded_tap(t - 0.082, 390) + 0.10 * snap)
make_audio("takt-v2-c-soft-pop.wav", 0.29,
           lambda t, snap: airy_pop(t) + 0.10 * snap)
