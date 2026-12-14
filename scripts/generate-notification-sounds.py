"""Original Takt notification tones. Deterministic PCM, no samples/dependencies.

Run from any directory. Keep v1 files immutable once shipped: Android channels
and browser caches retain their sound URI across updates.
"""
import math
import struct
import wave
from pathlib import Path

RATE = 44100
ROOT = Path(__file__).resolve().parent.parent
OUTPUT = ROOT / 'static' / 'sounds'


def classic():
    samples, filtered = [], 0.0
    for index in range(int(RATE * .52)):
        time, sample = index / RATE, 0.0
        for frequency, delay, duration, volume in [(523.25, 0, .32, .22), (659.25, .085, .38, .16)]:
            local = time - delay
            if not 0 <= local < duration:
                continue
            gain = (.0001 * (volume / .0001) ** (local / .045) if local < .045
                    else volume * (.0001 / volume) ** ((local - .045) / (duration - .045)))
            sample += math.sin(math.tau * frequency * local) * gain
        cutoff = 1850 * (1050 / 1850) ** min(time / .42, 1)
        filtered += (1 - math.exp(-math.tau * cutoff / RATE)) * (sample - filtered)
        samples.append(max(-.94, min(.94, filtered * 4)))
    return samples


def tone(duration, notes, harmonics, attack=.006, decay=7, sweep=0, echo=0):
    samples = [0.0] * int(duration * RATE)
    for frequency, delay, length, level in notes:
        for i in range(int(length * RATE)):
            t = i / RATE
            envelope = (1 - math.exp(-t / attack)) * math.exp(-decay * t / length)
            # Smooth last 45 ms to exact silence, even for the warm longer tail.
            envelope *= .5 - .5 * math.cos(math.pi * min(1, (length - t) / .045))
            phase = math.tau * frequency * (t + sweep * .018 * (1 - math.exp(-t / .018)))
            sample = sum(weight * math.sin(partial * phase) * math.exp(-damping * t)
                         for partial, weight, damping in harmonics) * envelope * level
            at = int(delay * RATE) + i
            if at < len(samples):
                samples[at] += sample
            reflected = at + int(.047 * RATE)
            if echo and reflected < len(samples):
                samples[reflected] += sample * echo
    peak = max(abs(v) for v in samples)
    # Headroom is intentional: no limiter, clipped peaks or normalized noise.
    return [v * .82 / peak for v in samples]


def render():
    # Keep the 125 ms spacing and faint detuned overtone from the aurora
    # sketch. Give the last note a short, soft release for notifications.
    chime = [(1, 1, 0), (2.01, .135, 10)]
    return {
        'classic': classic(),
        'drop': tone(.36, [(760, 0, .29, 1)], [(1, 1, 0), (2, .18, 22)], sweep=.9, decay=6),
        'crystal': tone(.69, [(1046.5, 0, .48, 1), (1568, .105, .50, .65)],
                        [(1, 1, 0), (2.76, .16, 15), (4.07, .035, 25)], decay=5, echo=.10),
        'velvet': tone(.58, [(392, 0, .47, 1), (587.33, .09, .43, .48)],
                       [(1, 1, 0), (2, .28, 12), (3, .06, 18)], attack=.012, decay=5),
        'orbit': tone(.66, [(659.25, 0, .43, 1), (987.77, .13, .43, .65)],
                      [(1, 1, 0), (1.5, .16, 8), (2, .08, 14)], sweep=-.22, attack=.018, decay=4, echo=.12),
        'pulse': tone(.57, [(880, 0, .22, 1), (880, .14, .22, .85), (1174.66, .28, .24, .85)],
                      [(1, 1, 0), (2, .26, 12), (3, .08, 20)], decay=4),
        'north': tone(.64, [(587.33, 0, .39, 1), (880, .125, .39, .88), (1174.66, .25, .39, .61)],
                      chime, attack=.011, decay=4.9),
        'dew': tone(.47, [(1318.51, 0, .29, .78), (880, .125, .345, 1)],
                    chime, attack=.009, decay=5.3),
        'dusk': tone(.67, [(392, 0, .42, 1), (493.88, .125, .42, .82), (659.25, .25, .42, .70)],
                     chime, attack=.017, decay=4.5),
        'spark': tone(.32, [(698.46, 0, .29, 1)], [(1, 1, 0), (1.5, .19, 21), (3, .05, 32)],
                      attack=.009, decay=5.8, sweep=.055),
    }


if __name__ == '__main__':
    OUTPUT.mkdir(parents=True, exist_ok=True)
    for name, samples in render().items():
        path = OUTPUT / f'{name}-v1.wav'
        with wave.open(str(path), 'wb') as output:
            output.setparams((1, 2, RATE, 0, 'NONE', 'not compressed'))
            output.writeframes(b''.join(struct.pack('<h', int(value * 32767)) for value in samples))
        print(f'{name}: {len(samples) / RATE:.2f}s, {path.stat().st_size} bytes')
