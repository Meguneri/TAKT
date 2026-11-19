/* Chat sound playback and Web Audio fallback. */
(() => {
'use strict';

window.TaktChatSounds = ({ packagedDesktop, packagedMac, getSoundsEnabled }) => {
  let audioContext = null;
  let audioMaster = null;
  let audioUnlocked = false;

  const unlockSounds = () => {
    audioUnlocked = true;
    if (!getSoundsEnabled()) return;
    try {
      audioContext ||= new (window.AudioContext || window.webkitAudioContext)();
      if (audioContext.state === 'suspended') void audioContext.resume();
    } catch { audioContext = null; }
  };

  const soundOutput = () => {
    if (!audioContext) return null;
    if (audioMaster?.context === audioContext) return audioMaster.node;
    const compressor = audioContext.createDynamicsCompressor?.();
    if (!compressor) return audioContext.destination;
    compressor.threshold.value = -24;
    compressor.knee.value = 18;
    compressor.ratio.value = 2.5;
    compressor.attack.value = .012;
    compressor.release.value = .28;
    compressor.connect(audioContext.destination);
    audioMaster = { context: audioContext, node: compressor };
    return compressor;
  };

  const playSound = (kind, classicFallback = false) => {
    // Native playback is primary; its fallback must also work behind a game.
    const backgroundIncoming = packagedDesktop && kind === 'incoming';
    if (!getSoundsEnabled() || !audioUnlocked || (document.hidden && kind !== 'call' && !backgroundIncoming)) return;
    const tones = globalThis.TaktNotificationSounds;
    if (kind === 'incoming' && !classicFallback && tones && !['classic', 'system'].includes(tones.selected())) {
      void tones.play().catch(error => { if (error?.name !== 'AbortError' && getSoundsEnabled()) playSound(kind, true); });
      return;
    }
    unlockSounds();
    if (!audioContext) return;
    const now = audioContext.currentTime;
    const output = soundOutput();
    if (!output) return;
    const incomingScale = /Android|iPhone|iPad/i.test(globalThis.navigator?.userAgent || '') ? 1 : .32;
    const incomingVolumes = (packagedMac ? [.42, .30] : packagedDesktop ? [.22, .16] : [.105, .075]).map(volume => volume * incomingScale);
    const sentVolumes = packagedMac ? [.42, .30] : [.026, .018];
    const notes = kind === 'call'
      ? [[440, 0, .17, .28], [587.33, .19, .24, .32]]
      : kind === 'sent'
        ? [[392, 0, .14, sentVolumes[0]], [523.25, .035, .17, sentVolumes[1]]]
        : [[523.25, 0, .32, incomingVolumes[0]], [659.25, .085, .38, incomingVolumes[1]]];
    const toneFilter = kind === 'call' ? null : audioContext.createBiquadFilter?.();
    if (toneFilter) {
      toneFilter.type = 'lowpass';
      toneFilter.Q.value = .55;
      toneFilter.frequency.setValueAtTime(kind === 'sent' ? 1250 : 1850, now);
      toneFilter.frequency.exponentialRampToValueAtTime(kind === 'sent' ? 760 : 1050, now + .42);
      toneFilter.connect(output);
    }
    for (const [frequency, delay, duration, volume] of notes) {
      const oscillator = audioContext.createOscillator();
      const gain = audioContext.createGain();
      oscillator.type = kind === 'sent' ? 'triangle' : 'sine'; oscillator.frequency.value = frequency;
      gain.gain.setValueAtTime(.0001, now + delay);
      gain.gain.exponentialRampToValueAtTime(volume, now + delay + (kind === 'incoming' ? .045 : .024));
      gain.gain.exponentialRampToValueAtTime(.0001, now + delay + duration);
      oscillator.connect(gain).connect(toneFilter || output);
      oscillator.start(now + delay); oscillator.stop(now + delay + duration + .03);
    }
  };

  return { unlockSounds, playSound };
};
})();
