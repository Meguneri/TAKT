use std::sync::OnceLock;
use windows_sys::Win32::Media::Audio::{PlaySoundW, SND_ASYNC, SND_MEMORY, SND_NODEFAULT};
use windows_sys::Win32::UI::Shell::{SHQueryUserNotificationState, QUNS_ACCEPTS_NOTIFICATIONS};

// The same C5/E5 pair and envelopes as the louder Windows in-app tone.
// Memory remains alive for asynchronous WinMM playback; no temporary sound files.
static INCOMING: OnceLock<Vec<u8>> = OnceLock::new();

fn incoming_wave() -> Vec<u8> {
    let rate = 44_100_u32;
    let count = (rate as f64 * 0.52) as u32;
    let mut wave = Vec::with_capacity(44 + count as usize * 2);
    wave.extend_from_slice(b"RIFF");
    wave.extend_from_slice(&(36 + count * 2).to_le_bytes());
    wave.extend_from_slice(b"WAVEfmt \x10\0\0\0\x01\0\x01\0");
    wave.extend_from_slice(&rate.to_le_bytes());
    wave.extend_from_slice(&(rate * 2).to_le_bytes());
    wave.extend_from_slice(b"\x02\0\x10\0data");
    wave.extend_from_slice(&(count * 2).to_le_bytes());
    let mut filtered = 0.0_f64;
    for index in 0..count {
        let time = index as f64 / rate as f64;
        let mut sample = 0.0;
        for (frequency, delay, duration, volume) in [(523.25_f64, 0.0, 0.32, 0.22_f64), (659.25, 0.085, 0.38, 0.16)] {
            let local = time - delay;
            if !(0.0..duration).contains(&local) { continue; }
            let gain = if local < 0.045 { 0.0001 * (volume / 0.0001).powf(local / 0.045) }
                else { volume * (0.0001 / volume).powf((local - 0.045) / (duration - 0.045)) };
            sample += (std::f64::consts::TAU * frequency * local).sin() * gain;
        }
        let cutoff = 1850.0_f64 * (1050.0_f64 / 1850.0).powf((time / 0.42).min(1.0));
        let alpha = 1.0 - (-std::f64::consts::TAU * cutoff / rate as f64).exp();
        filtered += alpha * (sample - filtered);
        wave.extend_from_slice(&((filtered * i16::MAX as f64) as i16).to_le_bytes());
    }
    wave
}

pub fn play() {
    let mut state = 0;
    // Respect presentation/quiet modes rather than sounding behind a suppressed toast.
    if unsafe { SHQueryUserNotificationState(&mut state) } < 0 || state != QUNS_ACCEPTS_NOTIFICATIONS { return; }
    let wave = INCOMING.get_or_init(incoming_wave);
    // Keep the tone in Takt's own audio session. SND_SYSTEM routes it through
    // Windows' separately-muted "System Sounds" mixer and can make a visible
    // toast completely silent even while application audio is enabled.
    // SND_NODEFAULT still prevents Windows' default chime if playback fails.
    unsafe { PlaySoundW(wave.as_ptr().cast(), std::ptr::null_mut(), SND_MEMORY | SND_ASYNC | SND_NODEFAULT); }
}

#[cfg(test)]
mod tests {
    #[test]
    fn incoming_tone_is_an_audible_complete_pcm_wave() {
        let wave = super::incoming_wave();
        assert_eq!(&wave[..4], b"RIFF");
        assert_eq!(&wave[8..12], b"WAVE");
        assert_eq!(u32::from_le_bytes(wave[40..44].try_into().unwrap()) as usize, wave.len() - 44);
        let samples: Vec<_> = wave[44..].chunks_exact(2).map(|b| i16::from_le_bytes([b[0], b[1]])).collect();
        let peak = samples.iter().map(|v| v.unsigned_abs()).max().unwrap();
        assert!((6000..15000).contains(&peak));
        assert_eq!(*samples.first().unwrap(), 0);
        assert!(samples.last().unwrap().abs() < 2);
    }
}
